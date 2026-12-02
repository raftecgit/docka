import type { PoolClient } from 'pg';
import type { HistoryEntry } from '@docka/shared';

/**
 * Monta o histórico de um registro a partir da auditoria automática (gatilho trg_audit_row).
 * `sources`: tabelas e condição SQL que liga a linha auditada ao registro principal ($1 = id dele).
 * `columns`: coluna do banco → nome do campo na API (só esses campos aparecem).
 */
export async function auditHistory(
  db: PoolClient,
  id: string,
  sources: { table: string; entity: string; match: string }[],
  columns: Record<string, string>,
): Promise<HistoryEntry[]> {
  const where = sources.map((s) => `(a.entity_type = '${s.table}' AND ${s.match})`).join(' OR ');
  const entityOf = Object.fromEntries(sources.map((s) => [s.table, s.entity]));
  const r = await db.query(
    `SELECT a.id, a.occurred_at, a.action, a.entity_type, a.before_data, a.after_data, u.name AS actor_name
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE ${where}
      ORDER BY a.occurred_at DESC, a.id DESC
      LIMIT 300`,
    [id],
  );
  return r.rows.flatMap((row) => {
    const before = row.before_data ?? {};
    const after = row.after_data ?? {};
    const changes: HistoryEntry['changes'] = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!(k in columns)) continue;
      if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue;
      if (row.action === 'insert' && (after[k] === null || after[k] === false)) continue;
      changes.push({ field: columns[k], before: before[k] ?? null, after: after[k] ?? null });
    }
    // alteração só em campos internos (ex.: data do CRLV copiada automaticamente): não aparece
    if (row.action === 'update' && changes.length === 0) return [];
    return [{
      id: Number(row.id),
      at: new Date(row.occurred_at).toISOString(),
      action: row.action,
      entity: entityOf[row.entity_type] ?? row.entity_type,
      actorName: row.actor_name,
      changes,
    }];
  });
}

/** UPDATE … SET a=$n, b=$n+1 só com os campos presentes, usando o mapa camelCase → coluna. */
export function setClause(data: Record<string, unknown>, columns: Record<string, string>, offset: number) {
  const parts: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(data)) {
    const col = columns[k];
    if (!col || v === undefined) continue;
    vals.push(v);
    parts.push(`${col} = $${offset + vals.length}`);
  }
  return { sql: parts.join(', '), vals };
}

/** Busca sem acento e sem diferenciar maiúsculas (mesma regra da tela de empresas). */
export const FOLD = (expr: string) =>
  `translate(lower(${expr}), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn')`;
export const foldJs = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  checkValue,
  columnOf,
  type CatalogDef,
  type CatalogRecord,
  type FieldDef,
  type HistoryEntry,
  type RefKind,
  type RefOption,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { auditHistory, FOLD, foldJs } from '../common/audit-history';

/* ------------------------------------------------------------------ */
/* Validação: monta o schema zod a partir da descrição do cadastro     */
/* ------------------------------------------------------------------ */

const blank = (v: unknown) => v === undefined || v === null || v === '';

function fieldSchema(f: FieldDef): z.ZodTypeAny {
  const opt = (s: z.ZodTypeAny) =>
    z.preprocess((v) => (v === '' ? null : v), f.required ? s : s.nullable().optional()) as z.ZodTypeAny;
  const req = 'validation.required';
  switch (f.type) {
    case 'text':
    case 'textarea':
    case 'url': {
      let s = z.string({ invalid_type_error: req, required_error: req }).trim().min(1, req).max(f.max ?? 500, 'validation.tooLong');
      if (f.type === 'url') s = s.regex(/^https:\/\/\S+$/i, 'validation.url');
      const checked = f.check ? s.refine((v) => checkValue(f.check, v), `validation.${f.check}`) : s;
      // NCM é gravado só com os dígitos (0901.11.10 → 09011110)
      const base = f.check === 'ncm' ? checked.transform((v) => v.replace(/\D/g, '')) : checked;
      return z.preprocess((v) => (typeof v === 'string' ? v.trim() : v), opt(base));
    }
    case 'code':
      return z.preprocess(
        (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
        opt(z.string({ required_error: req }).min(1, req).max(f.max ?? 30, 'validation.tooLong').regex(/^[A-Z0-9][A-Z0-9._/-]*$/, 'catalog.codeFormat')),
      );
    case 'country':
      return z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v), opt(z.string().regex(/^[A-Z]{2}$/, 'validation.country')));
    case 'int':
    case 'decimal': {
      let n = z.number({ invalid_type_error: 'validation.number', required_error: req });
      if (f.type === 'int') n = n.int('validation.number');
      if (f.min !== undefined) n = n.min(f.min, 'validation.range');
      if (f.max !== undefined) n = n.max(f.max, 'validation.range');
      const scaled = f.scale !== undefined ? n.refine((x) => Math.abs(x * 10 ** f.scale! - Math.round(x * 10 ** f.scale!)) < 1e-6, 'validation.range') : n;
      return z.preprocess((v) => (typeof v === 'string' && v.trim() !== '' ? Number(v.replace(',', '.')) : v), opt(scaled));
    }
    case 'bool':
      return z.boolean({ invalid_type_error: req }).optional();
    case 'date':
      return opt(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date').refine((v) => !Number.isNaN(Date.parse(v)), 'validation.date'));
    case 'datetime':
      return opt(z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'validation.date').transform((v) => new Date(v).toISOString()));
    case 'enum':
      return opt(z.enum(f.options as [string, ...string[]], { errorMap: () => ({ message: req }) }));
    case 'ref':
      return opt(z.string().uuid(req));
    case 'multi':
      // lista ou texto separado por vírgula; vazio = nenhum
      return z.preprocess(
        (v) => (v === null || v === undefined || v === '' ? [] : typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v),
        z.array(z.enum(f.options as [string, ...string[]], { errorMap: () => ({ message: 'validation.required' }) })).max(f.options!.length).transform((a) => [...new Set(a)]),
      );
  }
}

export function buildSchema(def: CatalogDef, partial: boolean) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of def.fields) {
    if (f.name === def.version?.column) continue; // a versão é controlada pelo sistema
    // campo com valor padrão não precisa vir na criação (o padrão é aplicado ao gravar)
    const field = f.default !== undefined ? { ...f, required: false } : f;
    shape[f.name] = partial ? fieldSchema(f).optional() : fieldSchema(field);
  }
  return z.object(shape).strict();
}

/* ------------------------------------------------------------------ */
/* SQL                                                                 */
/* ------------------------------------------------------------------ */

const REF: Record<RefKind, { table: string; label: (alias: string) => string; where?: string }> = {
  facilities: { table: 'facilities', label: (a) => `${a}.code || ' · ' || ${a}.name`, where: 'active' },
  facility_areas: { table: 'facility_areas', label: (a) => `${a}.code || ' · ' || ${a}.name`, where: 'active' },
  companies: { table: 'companies', label: (a) => `COALESCE(${a}.trade_name, ${a}.legal_name)`, where: `status <> 'suspended'` },
  products: { table: 'products', label: (a) => `${a}.code || ' · ' || ${a}.name`, where: 'active' },
  wagon_types: { table: 'wagon_types', label: (a) => `${a}.code || ' · ' || ${a}.name` },
  drivers: {
    table: 'drivers',
    // "Pedro Costa · CPF 850.856.866-59" ou "Ricardo Gómez · DNI 30123456"
    label: (a) =>
      `${a}.full_name || ' · ' || ${a}.id_document_type || ' ' || CASE WHEN ${a}.id_document_type = 'CPF'
         THEN regexp_replace(${a}.id_document_number, '^(\\d{3})(\\d{3})(\\d{3})(\\d{2})$', '\\1.\\2.\\3-\\4')
         ELSE ${a}.id_document_number END`,
    where: 'deleted_at IS NULL',
  },
  vehicles: { table: 'vehicles', label: (a) => `${a}.plate` },
  storage_units: { table: 'storage_units', label: (a) => `${a}.code` },
  vessels: { table: 'vessels', label: (a) => `${a}.name || COALESCE(' · IMO ' || ${a}.imo_number, '')` },
  shipping_services: { table: 'shipping_services', label: (a) => `${a}.code || ' · ' || ${a}.name`, where: 'active' },
  quays: { table: 'facility_areas', label: (a) => `${a}.code || ' · ' || ${a}.name`, where: `area_type = 'quay'` },
  operation_types: { table: 'operation_types', label: (a) => `${a}.name || ' (' || ${a}.code || ')'` },
};

/** Expressão SQL do valor de um campo (coluna simples ou chave dentro de jsonb). */
const expr = (f: FieldDef, alias = 't') => (f.jsonKey ? `(${alias}.${columnOf(f)} ->> '${f.jsonKey}')` : `${alias}.${columnOf(f)}`);

const NAMED_TABS: Record<string, Record<string, string>> = {
  blocklist: {
    current: `t.starts_at <= now() AND (t.ends_at IS NULL OR t.ends_at > now())`,
    scheduled: `t.starts_at > now()`,
    ended: `t.ends_at IS NOT NULL AND t.ends_at <= now()`,
    all: 'true',
  },
};

function selectSql(def: CatalogDef): string {
  const stored = def.fields.filter((f) => !f.virtual);
  const cols = stored.map((f) => `${expr(f)} AS "${f.name}"`);
  const labels = stored
    .filter((f) => f.type === 'ref')
    .map((f) => {
      const r = REF[f.ref!];
      return `(SELECT ${r.label('x')} FROM ${r.table} x WHERE x.id = ${expr(f)}) AS "label:${f.name}"`;
    });
  // NCM: o texto da tabela oficial vai junto, como rótulo
  for (const f of stored.filter((x) => x.check === 'ncm')) labels.push(`(SELECT n.full_text FROM ncm_codes n WHERE n.code = ${expr(f)}) AS "label:${f.name}"`);
  const id = def.global ? `${expr(def.fields[0])} AS id` : 't.id';
  return `SELECT ${[id, ...cols, ...labels].join(', ')} FROM ${def.table} t`;
}

function toRecord(def: CatalogDef, row: Record<string, any>): CatalogRecord {
  const values: Record<string, unknown> = {};
  const labels: Record<string, string | null> = {};
  for (const f of def.fields) {
    if (f.virtual) continue;
    let v = row[f.name];
    if (v instanceof Date) v = v.toISOString();
    if ((f.type === 'decimal' || f.type === 'int') && v !== null && v !== undefined) v = Number(v);
    values[f.name] = v ?? null;
    if (f.type === 'ref' || f.check === 'ncm') labels[f.name] = row[`label:${f.name}`] ?? null;
  }
  // campo de seleção virtual (ex.: tipo do alvo do bloqueio) a partir do campo preenchido
  if (def.oneOf) {
    const hit = Object.entries(def.oneOf.fields).find(([, field]) => values[field]);
    values[def.oneOf.selector] = hit?.[0] ?? null;
  }
  return { id: String(row.id), values, labels };
}

export class CatalogEngine {
  constructor(
    private readonly db: PoolClient,
    private readonly def: CatalogDef,
  ) {}

  async list(o: { q: string; tab: string | null; facilityId: string | null; page: number; pageSize: number }) {
    const def = this.def;
    const params: unknown[] = [];
    const conds: string[] = [];
    if (o.q) {
      params.push(`%${foldJs(o.q)}%`);
      const fields = def.search.map((n) => def.fields.find((f) => f.name === n)!).filter(Boolean);
      const parts = fields.map((f) => `${FOLD(`COALESCE(${expr(f)}::text, '')`)} LIKE $${params.length}`);
      // referências entram na busca pelo rótulo (ex.: nome do motorista bloqueado)
      for (const f of def.fields.filter((x) => x.type === 'ref' && !x.virtual)) {
        const r = REF[f.ref!];
        parts.push(`EXISTS (SELECT 1 FROM ${r.table} x WHERE x.id = ${expr(f)} AND ${FOLD(r.label('x'))} LIKE $${params.length})`);
      }
      if (parts.length) conds.push(`(${parts.join(' OR ')})`);
    }
    if (o.facilityId && def.facilityFilter) {
      params.push(o.facilityId);
      conds.push(`t.facility_id = $${params.length}`);
    }
    const base = conds.length ? conds.join(' AND ') : 'true';

    // abas: por valor de um campo enum, ou filtros com nome
    const counts: Record<string, number> = {};
    let tabSql = 'true';
    if (def.tabs && 'field' in def.tabs) {
      const f = def.fields.find((x) => x.name === (def.tabs as { field: string }).field)!;
      const r = await this.db.query(`SELECT ${expr(f)} AS v, count(*)::int AS n FROM ${def.table} t WHERE ${base} GROUP BY 1`, params);
      counts.all = r.rows.reduce((s, x) => s + x.n, 0);
      for (const x of r.rows) if (x.v !== null) counts[String(x.v)] = x.n;
      if (o.tab && o.tab !== 'all' && f.options?.includes(o.tab)) {
        params.push(o.tab);
        tabSql = `${expr(f)} = $${params.length}`;
      }
    } else if (def.tabs && 'named' in def.tabs) {
      const named = NAMED_TABS[def.key];
      const sel = Object.entries(named).map(([k, sql]) => `count(*) FILTER (WHERE ${sql})::int AS "${k}"`);
      Object.assign(counts, (await this.db.query(`SELECT ${sel.join(', ')} FROM ${def.table} t WHERE ${base}`, params)).rows[0]);
      tabSql = named[o.tab ?? def.tabs.named[0]] ?? 'true';
    } else {
      counts.all = (await this.db.query(`SELECT count(*)::int AS n FROM ${def.table} t WHERE ${base}`, params)).rows[0].n;
    }

    const where = `${base} AND ${tabSql}`;
    const total = (await this.db.query(`SELECT count(*)::int AS n FROM ${def.table} t WHERE ${where}`, params)).rows[0].n;
    const order = def.order
      .split(',')
      .map((p) => `t.${p.trim()}`)
      .join(', ');
    const rows = await this.db.query(
      `${selectSql(def)} WHERE ${where} ORDER BY ${order} LIMIT ${o.pageSize} OFFSET ${(o.page - 1) * o.pageSize}`,
      params,
    );
    return { items: rows.rows.map((r) => toRecord(def, r)), total, counts };
  }

  async find(id: string): Promise<CatalogRecord | null> {
    const key = this.def.global ? expr(this.def.fields[0]) : 't.id';
    const r = await this.db.query(`${selectSql(this.def)} WHERE ${key}::text = $1`, [id]);
    return r.rows[0] ? toRecord(this.def, r.rows[0]) : null;
  }

  /** Confere referências: existem para este cliente (FK do banco não olha o cliente) e combinam entre si. */
  private async checkRefs(values: Record<string, unknown>) {
    const fields: Record<string, string> = {};
    for (const f of this.def.fields) {
      if (f.type !== 'ref' || blank(values[f.name])) continue;
      const r = REF[f.ref!];
      const params: unknown[] = [values[f.name]];
      let extra = '';
      if (f.refFilter && !blank(values[f.refFilter.field])) {
        params.push(values[f.refFilter.field]);
        extra = ` AND x.${columnOf({ name: f.refFilter.field, type: 'ref' })} = $2`;
      }
      if (f.refQuery?.type) {
        params.push(f.refQuery.type);
        extra += ` AND x.company_type = $${params.length}`;
      }
      const ok = await this.db.query(`SELECT 1 FROM ${r.table} x WHERE x.id = $1${extra}`, params);
      if (!ok.rowCount) fields[f.name] = 'catalog.invalidRef';
    }
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
  }

  /**
   * NCM informado (ou trocado) tem de ser um subitem da tabela oficial que ainda vale.
   * Enquanto a tabela não foi importada, vale só o formato (8 dígitos).
   */
  private async checkNcm(values: Record<string, unknown>) {
    const fields: Record<string, string> = {};
    for (const f of this.def.fields) {
      if (f.check !== 'ncm' || blank(values[f.name])) continue;
      const r = await this.db.query(
        `SELECT (SELECT count(*) FROM ncm_codes WHERE level = 8)::int AS loaded,
                n.end_date IS NOT NULL AND n.end_date < current_date AS expired, n.code IS NOT NULL AS found
           FROM (SELECT 1) x LEFT JOIN ncm_codes n ON n.code = $1 AND n.level = 8`,
        [values[f.name]],
      );
      const row = r.rows[0];
      if (row.loaded > 0 && !row.found) fields[f.name] = 'validation.ncmUnknown';
      else if (row.expired) fields[f.name] = 'validation.ncmExpired';
    }
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
  }

  /** Alvo do bloqueio etc.: só o campo do tipo escolhido fica preenchido. */
  private applyOneOf(values: Record<string, unknown>, current?: CatalogRecord) {
    const one = this.def.oneOf;
    if (!one) return;
    const selector = (values[one.selector] ?? current?.values[one.selector]) as string | undefined;
    delete values[one.selector];
    const chosen = selector ? one.fields[selector] : undefined;
    for (const field of Object.values(one.fields)) if (field !== chosen && !current) values[field] = null;
    const value = chosen ? (values[chosen] ?? current?.values[chosen]) : undefined;
    if (!chosen || blank(value)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [chosen ?? one.selector]: 'validation.required' });
  }

  private columns(values: Record<string, unknown>) {
    const plain: [string, unknown][] = [];
    const json = new Map<string, [string, unknown][]>();
    for (const f of this.def.fields) {
      if (f.virtual || !(f.name in values)) continue;
      if (f.jsonKey) json.set(columnOf(f), [...(json.get(columnOf(f)) ?? []), [f.jsonKey, values[f.name]]]);
      else plain.push([columnOf(f), values[f.name]]);
    }
    return { plain, json };
  }

  async create(input: Record<string, unknown>, userId: string | null): Promise<string> {
    const def = this.def;
    const values = { ...input };
    for (const f of def.fields) if (values[f.name] === undefined && f.default !== undefined) values[f.name] = f.default;
    this.applyOneOf(values);
    await this.checkRefs(values);
    await this.checkNcm(values);
    const { plain, json } = this.columns(values);
    const cols = ['tenant_id'];
    const ph = [`NULLIF(current_setting('app.tenant_id', true), '')::uuid`];
    const params: unknown[] = [];
    for (const [c, v] of plain) {
      params.push(v);
      cols.push(c);
      ph.push(`$${params.length}`);
    }
    for (const [c, pairs] of json) {
      cols.push(c);
      ph.push(`jsonb_strip_nulls(jsonb_build_object(${pairs.map(([k, v]) => (params.push(v), `'${k}', $${params.length}::text`)).join(', ')}))`);
    }
    if (def.createdBy) {
      params.push(userId);
      cols.push(def.createdBy);
      ph.push(`$${params.length}`);
    }
    const r = await this.guard(() => this.db.query(`INSERT INTO ${def.table} (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, params));
    return r.rows[0].id;
  }

  async update(id: string, input: Record<string, unknown>): Promise<void> {
    const def = this.def;
    const current = await this.find(id);
    if (!current) throw new AppError('catalog.notFound', HttpStatus.NOT_FOUND);
    const values = { ...input };
    for (const f of def.fields) {
      if (f.immutable && f.name in values && values[f.name] !== undefined && String(values[f.name] ?? '') !== String(current.values[f.name] ?? '')) {
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [f.name]: 'catalog.immutable' });
      }
      if (f.immutable) delete values[f.name];
    }
    if (def.oneOf) delete values[def.oneOf.selector];
    await this.checkRefs({ ...current.values, ...values });
    // só o NCM que mudou: um código que venceu não impede editar o resto da mercadoria
    await this.checkNcm(Object.fromEntries(Object.entries(values).filter(([k, v]) => String(v ?? '') !== String(current.values[k] ?? ''))));
    const { plain, json } = this.columns(values);
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [c, v] of plain) {
      params.push(v);
      sets.push(`${c} = $${params.length}`);
    }
    for (const [c, pairs] of json) {
      sets.push(`${c} = jsonb_strip_nulls(${c} || jsonb_build_object(${pairs.map(([k, v]) => (params.push(v), `'${k}', $${params.length}::text`)).join(', ')}))`);
    }
    if (def.version && def.version.on.some((n) => n in values && String(values[n] ?? '') !== String(current.values[n] ?? ''))) {
      sets.push(`${def.version.column} = ${def.version.column} + 1`);
    }
    if (sets.length) await this.guard(() => this.db.query(`UPDATE ${def.table} SET ${sets.join(', ')} WHERE id = $1`, params));
  }

  history(id: string): Promise<HistoryEntry[]> {
    const columns: Record<string, string> = {};
    for (const f of this.def.fields) if (!f.virtual && !f.jsonKey) columns[columnOf(f)] = f.name;
    return auditHistory(this.db, id, [{ table: this.def.table, entity: this.def.key, match: 'a.entity_id = $1' }], columns);
  }

  /** Erros do banco viram mensagens no campo certo. */
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e: any) {
      if (e?.code === '23505') {
        const f =
          this.def.fields.find((x) => ['code', 'number', 'imoNumber'].includes(x.name)) ?? this.def.fields.find((x) => x.name === this.def.titleField);
        throw new AppError('catalog.duplicate', HttpStatus.CONFLICT, f ? { [f.name]: 'catalog.duplicate' } : undefined);
      }
      if (e?.code === '23503') throw new AppError('catalog.invalidRef', HttpStatus.BAD_REQUEST);
      if (e?.code === '23502') {
        const f = this.def.fields.find((x) => columnOf(x) === e.column);
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, f ? { [f.name]: 'validation.required' } : undefined);
      }
      if (e?.code === '23514') throw new AppError('errors.validation', HttpStatus.BAD_REQUEST);
      throw e;
    }
  }
}

/** Opções de um campo de referência (lista suspensa). */
export async function refOptions(db: PoolClient, kind: RefKind, p: { q?: string; facilityId?: string; type?: string; ids?: string[] }): Promise<RefOption[]> {
  const r = REF[kind];
  const params: unknown[] = [];
  // só opções em uso (ativas, não excluídas…); a coluna da condição recebe o apelido x.
  const conds = [r.where ? r.where.replace(/^(\w+)/, 'x.$1') : 'true'];
  if (p.facilityId && (kind === 'facility_areas' || kind === 'storage_units' || kind === 'quays')) {
    params.push(p.facilityId);
    conds.push(`x.facility_id = $${params.length}`);
  }
  if (p.type && kind === 'companies') {
    params.push(p.type);
    conds.push(`x.company_type = $${params.length}`);
  }
  if (p.q) {
    params.push(`%${foldJs(p.q)}%`);
    conds.push(`${FOLD(r.label('x'))} LIKE $${params.length}`);
  }
  let sql = `SELECT x.id, ${r.label('x')} AS label FROM ${r.table} x WHERE ${conds.join(' AND ')}`;
  if (p.ids?.length) {
    // garante que o valor já escolhido apareça, mesmo inativo ou fora da busca
    params.push(p.ids);
    sql = `(${sql}) UNION (SELECT x.id, ${r.label('x')} FROM ${r.table} x WHERE x.id = ANY($${params.length}::uuid[]))`;
  }
  const rows = await db.query(`SELECT * FROM (${sql}) o ORDER BY label LIMIT 300`, params);
  return rows.rows.map((x) => ({ id: x.id, label: x.label }));
}

import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AppError } from '../common/errors';

/**
 * Quem está agindo nas telas do SAV: equipe do terminal (sem empresa), transportadora,
 * exportador/importador, despachante, operador logístico…
 * "owners" são as empresas cujos registros a pessoa pode ver: a própria e, para o despachante,
 * os clientes que o autorizaram.
 */
export interface Actor {
  userId: string;
  staff: boolean;
  companyId: string | null;
  companyType: string | null;
  companyName: string | null;
  companyCnpj: string | null;
  owners: string[];
}

export async function actor(db: PoolClient): Promise<Actor> {
  const r = (
    await db.query(
      `SELECT u.id, c.id AS company_id, c.company_type, COALESCE(c.trade_name, c.legal_name) AS name, c.cnpj
         FROM users u LEFT JOIN companies c ON c.id = u.company_id
        WHERE u.id = NULLIF(current_setting('app.user_id', true), '')::uuid`,
    )
  ).rows[0];
  if (!r) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  const owners: string[] = r.company_id ? [r.company_id] : [];
  if (r.company_type === 'customs_broker') {
    const c = await db.query(
      `SELECT grantor_company_id FROM company_links WHERE kind = 'customs_broker' AND grantee_company_id = $1 AND revoked_at IS NULL
          AND valid_from <= current_date AND (valid_until IS NULL OR valid_until >= current_date)`,
      [r.company_id],
    );
    owners.push(...c.rows.map((x) => x.grantor_company_id));
  }
  return {
    userId: r.id,
    staff: !r.company_id,
    companyId: r.company_id,
    companyType: r.company_type,
    companyName: r.name,
    companyCnpj: r.cnpj,
    owners,
  };
}

/** SQL: o registro (alias, colunas de dono) é visível para esta pessoa? */
export function ownedBy(a: Actor, cols: string[], params: unknown[]): string {
  if (a.staff) return 'true';
  params.push(a.owners);
  const p = `$${params.length}::uuid[]`;
  return `(${cols.map((c) => `${c} = ANY(${p})`).join(' OR ')})`;
}

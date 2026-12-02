import { PoolClient } from 'pg';
import type {
  Company,
  CompanyStatus,
  CompanyType,
  Contact,
  HistoryEntry,
  StatusFilter,
} from '@docka/shared';

/** Coluna no banco ↔ campo na API. Só estes campos podem ser gravados pela API. */
const COMPANY_COLUMNS: Record<string, string> = {
  companyType: 'company_type',
  legalName: 'legal_name',
  tradeName: 'trade_name',
  cnpj: 'cnpj',
  status: 'status',
  stateRegistration: 'state_registration',
  rntrc: 'rntrc',
  scacCode: 'scac_code',
  email: 'email',
  phone: 'phone',
  addressLine: 'address_line',
  addressNumber: 'address_number',
  district: 'district',
  city: 'city',
  uf: 'uf',
  postalCode: 'postal_code',
  locale: 'locale',
};
const CONTACT_COLUMNS: Record<string, string> = {
  name: 'name',
  role: 'role',
  email: 'email',
  phone: 'phone',
  receivesAlerts: 'receives_alerts',
  isPrimary: 'is_primary',
  locale: 'locale',
};
const SNAKE_TO_CAMEL: Record<string, string> = Object.fromEntries(
  [...Object.entries(COMPANY_COLUMNS), ...Object.entries(CONTACT_COLUMNS)].map(([camel, snake]) => [snake, camel]),
);

const SELECT_COMPANY = `
  SELECT id, company_type, legal_name, trade_name, cnpj, status, state_registration, rntrc, scac_code,
         email, phone, address_line, address_number, district, city, uf, postal_code, locale,
         created_at, updated_at
  FROM companies`;

function toCompany(r: Record<string, any>): Company {
  return {
    id: r.id,
    companyType: r.company_type as CompanyType,
    legalName: r.legal_name,
    tradeName: r.trade_name,
    cnpj: r.cnpj,
    status: r.status as CompanyStatus,
    stateRegistration: r.state_registration,
    rntrc: r.rntrc,
    scacCode: r.scac_code,
    email: r.email,
    phone: r.phone,
    addressLine: r.address_line,
    addressNumber: r.address_number,
    district: r.district,
    city: r.city,
    uf: r.uf ? String(r.uf).trim() : null,
    postalCode: r.postal_code,
    locale: r.locale,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function toContact(r: Record<string, any>): Contact {
  return {
    id: r.id,
    companyId: r.company_id,
    name: r.name,
    role: r.role,
    email: r.email,
    phone: r.phone,
    receivesAlerts: r.receives_alerts,
    isPrimary: r.is_primary,
    locale: r.locale,
  };
}

/** Monta "col1 = $n, col2 = $n+1" só com os campos enviados. */
function setClause(data: Record<string, unknown>, map: Record<string, string>, start: number) {
  const cols: string[] = [];
  const vals: unknown[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || !(key in map)) continue;
    vals.push(value);
    cols.push(`${map[key]} = $${start + vals.length - 1}`);
  }
  return { sql: cols.join(', '), vals };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

/** Busca sem diferenciar acentos nem maiúsculas ("sao paulo" encontra "São Paulo"), sem depender de extensão. */
const FROM = 'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ';
const TO = 'aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn';
const fold = (expr: string) => `translate(lower(${expr}), '${FROM}', '${TO}')`;
const foldJs = (s: string) => s.toLowerCase().split('').map((ch) => { const i = FROM.indexOf(ch); return i >= 0 ? TO[i] : ch; }).join('');

export class CompaniesRepository {
  constructor(private readonly db: PoolClient) {}

  async list(opts: { q: string; type: CompanyType | null; status: StatusFilter; page: number; pageSize: number }) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (opts.q) {
      params.push('%' + escapeLike(foldJs(opts.q)) + '%');
      const p = `$${params.length}`;
      const digits = opts.q.replace(/\D/g, '');
      let cnpjCond = '';
      if (digits.length >= 3) {
        params.push('%' + digits + '%');
        cnpjCond = ` OR cnpj LIKE $${params.length}`;
      }
      where.push(`(${fold('legal_name')} LIKE ${p} OR ${fold('trade_name')} LIKE ${p} OR ${fold('city')} LIKE ${p} OR ${fold('scac_code')} LIKE ${p}${cnpjCond})`);
    }
    if (opts.type) {
      params.push(opts.type);
      where.push(`company_type = $${params.length}`);
    }
    const base = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const counts = await this.db.query(
      `SELECT count(*) FILTER (WHERE status <> 'suspended')::int AS active,
              count(*) FILTER (WHERE status =  'suspended')::int AS inactive,
              count(*)::int AS all
       FROM companies ${base}`,
      params,
    );
    const statusCond =
      opts.status === 'active' ? `status <> 'suspended'` : opts.status === 'inactive' ? `status = 'suspended'` : 'true';
    const filtered = base ? `${base} AND ${statusCond}` : `WHERE ${statusCond}`;

    const pageParams = [...params, opts.pageSize, (opts.page - 1) * opts.pageSize];
    const rows = await this.db.query(
      `${SELECT_COMPANY} ${filtered}
       ORDER BY lower(COALESCE(trade_name, legal_name)), id
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      pageParams,
    );
    const c = counts.rows[0];
    return {
      items: rows.rows.map(toCompany),
      total: opts.status === 'all' ? c.all : opts.status === 'active' ? c.active : c.inactive,
      counts: { active: c.active, inactive: c.inactive, all: c.all },
    };
  }

  async find(id: string): Promise<Company | null> {
    const r = await this.db.query(`${SELECT_COMPANY} WHERE id = $1`, [id]);
    return r.rows[0] ? toCompany(r.rows[0]) : null;
  }

  async create(data: Record<string, unknown>): Promise<Company> {
    const cols: string[] = ['tenant_id'];
    const vals: unknown[] = [];
    const ph: string[] = [`current_setting('app.tenant_id')::uuid`];
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined || !(key in COMPANY_COLUMNS)) continue;
      cols.push(COMPANY_COLUMNS[key]);
      vals.push(value);
      ph.push(`$${vals.length}`);
    }
    const r = await this.db.query(`INSERT INTO companies (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, vals);
    return (await this.find(r.rows[0].id))!;
  }

  async update(id: string, data: Record<string, unknown>): Promise<Company | null> {
    const { sql, vals } = setClause(data, COMPANY_COLUMNS, 2);
    if (sql) await this.db.query(`UPDATE companies SET ${sql} WHERE id = $1`, [id, ...vals]);
    return this.find(id);
  }

  async contacts(companyId: string): Promise<Contact[]> {
    const r = await this.db.query(
      `SELECT * FROM company_contacts WHERE company_id = $1 ORDER BY is_primary DESC, lower(name)`,
      [companyId],
    );
    return r.rows.map(toContact);
  }

  async addContact(companyId: string, data: Record<string, unknown>): Promise<Contact> {
    if (data.isPrimary) await this.clearPrimary(companyId);
    const cols = ['tenant_id', 'company_id'];
    const ph = [`current_setting('app.tenant_id')::uuid`, '$1'];
    const vals: unknown[] = [companyId];
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined || !(key in CONTACT_COLUMNS)) continue;
      cols.push(CONTACT_COLUMNS[key]);
      vals.push(value);
      ph.push(`$${vals.length}`);
    }
    const r = await this.db.query(
      `INSERT INTO company_contacts (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING *`,
      vals,
    );
    return toContact(r.rows[0]);
  }

  async updateContact(companyId: string, contactId: string, data: Record<string, unknown>): Promise<Contact | null> {
    if (data.isPrimary) await this.clearPrimary(companyId, contactId);
    const { sql, vals } = setClause(data, CONTACT_COLUMNS, 3);
    if (sql) {
      await this.db.query(`UPDATE company_contacts SET ${sql} WHERE company_id = $1 AND id = $2`, [companyId, contactId, ...vals]);
    }
    const r = await this.db.query(`SELECT * FROM company_contacts WHERE company_id = $1 AND id = $2`, [companyId, contactId]);
    return r.rows[0] ? toContact(r.rows[0]) : null;
  }

  async deleteContact(companyId: string, contactId: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM company_contacts WHERE company_id = $1 AND id = $2`, [companyId, contactId]);
    return (r.rowCount ?? 0) > 0;
  }

  private async clearPrimary(companyId: string, exceptId?: string) {
    await this.db.query(
      `UPDATE company_contacts SET is_primary = false WHERE company_id = $1 AND is_primary AND ($2::uuid IS NULL OR id <> $2::uuid)`,
      [companyId, exceptId ?? null],
    );
  }

  /** Histórico vindo da auditoria automática (gatilho trg_audit_row da migração 006). */
  async history(companyId: string): Promise<HistoryEntry[]> {
    const r = await this.db.query(
      `SELECT a.id, a.occurred_at, a.action, a.entity_type, a.before_data, a.after_data, u.name AS actor_name
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE (a.entity_type = 'companies' AND a.entity_id = $1)
          OR (a.entity_type = 'company_contacts' AND $1 IN (a.after_data->>'company_id', a.before_data->>'company_id'))
       ORDER BY a.occurred_at DESC, a.id DESC
       LIMIT 200`,
      [companyId],
    );
    const ignore = new Set(['updated_at', 'created_at', 'tenant_id', 'id', 'company_id']);
    return r.rows.map((row) => {
      const before = row.before_data ?? {};
      const after = row.after_data ?? {};
      const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
      const changes: HistoryEntry['changes'] = [];
      for (const k of keys) {
        if (ignore.has(k) || !(k in SNAKE_TO_CAMEL)) continue;
        if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue;
        if (row.action === 'insert' && (after[k] === null || after[k] === false)) continue;
        changes.push({ field: SNAKE_TO_CAMEL[k], before: before[k] ?? null, after: after[k] ?? null });
      }
      return {
        id: Number(row.id),
        at: new Date(row.occurred_at).toISOString(),
        action: row.action,
        entity: row.entity_type === 'companies' ? 'company' : 'contact',
        actorName: row.actor_name,
        changes,
      };
    });
  }
}

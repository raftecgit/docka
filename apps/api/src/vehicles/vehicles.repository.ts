import type { PoolClient } from 'pg';
import type { Certificate, HistoryEntry, VehicleFilter, VehicleKind, VehicleListItem } from '@docka/shared';
import { auditHistory, FOLD, foldJs, setClause } from '../common/audit-history';
import type { StoredFile } from '../common/storage';

/** Cavalos/caminhões (vehicles) e carretas (trailers) ficam em tabelas diferentes; a tela trata como uma lista só. */
const TABLE: Record<VehicleKind, { table: string; typeCol: string }> = {
  vehicle: { table: 'vehicles', typeCol: 'vehicle_type' },
  trailer: { table: 'trailers', typeCol: 'trailer_type' },
};
const columnsFor = (kind: VehicleKind): Record<string, string> => ({
  plate: 'plate',
  type: TABLE[kind].typeCol,
  renavam: 'renavam',
  companyId: 'company_id',
  status: 'status',
});

const HISTORY_COLUMNS: Record<string, string> = {
  plate: 'plate',
  vehicle_type: 'type',
  trailer_type: 'type',
  renavam: 'renavam',
  company_id: 'companyId',
  status: 'status',
  cert_type: 'certType',
  number: 'number',
  valid_until: 'validUntil',
  file_name: 'fileName',
};

const UNION = `
  SELECT 'vehicle'::text AS kind, id, plate, vehicle_type AS type, renavam, company_id, status, created_at FROM vehicles
  UNION ALL
  SELECT 'trailer', id, plate, COALESCE(trailer_type, 'other'), renavam, company_id, status, created_at FROM trailers`;

/** Para cada tipo de certificado vale o mais recente; o alerta mostra o que vence primeiro. */
const BASE = `
  SELECT u.*, COALESCE(c.trade_name, c.legal_name) AS company_name, x.cert_type AS next_type, x.valid_until AS next_date
    FROM (${UNION}) u
    LEFT JOIN companies c ON c.id = u.company_id
    LEFT JOIN LATERAL (
      SELECT cert_type, valid_until FROM (
        SELECT DISTINCT ON (cert_type) cert_type, valid_until FROM vehicle_certificates vc
         WHERE vc.vehicle_id = u.id OR vc.trailer_id = u.id
         ORDER BY cert_type, valid_until DESC) last
      ORDER BY valid_until LIMIT 1) x ON true`;

const FILTER_SQL: Record<VehicleFilter, string> = {
  active: `status = 'active'`,
  blocked: `status = 'blocked'`,
  expiring: `next_date < current_date + 30`,
  all: 'true',
};

function toItem(r: Record<string, any>): VehicleListItem {
  return {
    id: r.id,
    kind: r.kind,
    plate: r.plate,
    type: r.type,
    renavam: r.renavam,
    companyId: r.company_id,
    companyName: r.company_name,
    status: r.status,
    nextExpiry: r.next_date ? { certType: r.next_type, validUntil: r.next_date } : null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function toCertificate(r: Record<string, any>): Certificate {
  return {
    id: r.id,
    certType: r.cert_type,
    number: r.number,
    validUntil: r.valid_until,
    fileName: r.file_name,
    contentType: r.content_type,
    sizeBytes: r.size_bytes,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

export class VehiclesRepository {
  constructor(private readonly db: PoolClient) {}

  async list(o: { q: string; filter: VehicleFilter; kind: VehicleKind | null; companyId: string | null; page: number; pageSize: number }) {
    const params: unknown[] = [];
    const conds: string[] = [];
    if (o.q) {
      params.push(`%${o.q.toUpperCase().replace(/[^A-Z0-9]/g, '')}%`, `%${foldJs(o.q)}%`);
      conds.push(`(plate LIKE $1 OR coalesce(renavam, '') LIKE $1 OR ${FOLD("coalesce(company_name, '')")} LIKE $2)`);
    }
    if (o.kind) {
      params.push(o.kind);
      conds.push(`kind = $${params.length}`);
    }
    if (o.companyId) {
      params.push(o.companyId);
      conds.push(`company_id = $${params.length}`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const c = (
      await this.db.query(
        `WITH b AS (${BASE}) SELECT
           count(*) FILTER (WHERE ${FILTER_SQL.active})::int AS active,
           count(*) FILTER (WHERE ${FILTER_SQL.blocked})::int AS blocked,
           count(*) FILTER (WHERE ${FILTER_SQL.expiring})::int AS expiring,
           count(*)::int AS "all"
         FROM b ${where}`,
        params,
      )
    ).rows[0];
    const rows = await this.db.query(
      `WITH b AS (${BASE}) SELECT * FROM b ${where ? where + ' AND' : 'WHERE'} ${FILTER_SQL[o.filter]}
       ORDER BY plate LIMIT ${o.pageSize} OFFSET ${(o.page - 1) * o.pageSize}`,
      params,
    );
    return {
      items: rows.rows.map(toItem),
      total: c[o.filter],
      counts: { active: c.active, blocked: c.blocked, expiring: c.expiring, all: c.all },
    };
  }

  async find(id: string): Promise<VehicleListItem | null> {
    const r = await this.db.query(`WITH b AS (${BASE}) SELECT * FROM b WHERE id = $1`, [id]);
    return r.rows[0] ? toItem(r.rows[0]) : null;
  }

  async companyOk(companyId: string | null | undefined): Promise<boolean> {
    if (!companyId) return true;
    const r = await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'trucking'`, [companyId]);
    return (r.rowCount ?? 0) > 0;
  }

  async create(kind: VehicleKind, data: Record<string, unknown>): Promise<string> {
    const map = columnsFor(kind);
    const cols = ['tenant_id'];
    const ph = [`NULLIF(current_setting('app.tenant_id', true), '')::uuid`];
    const vals: unknown[] = [];
    for (const [k, v] of Object.entries(data)) {
      if (!map[k] || v === undefined) continue;
      vals.push(v);
      cols.push(map[k]);
      ph.push(`$${vals.length}`);
    }
    const r = await this.db.query(`INSERT INTO ${TABLE[kind].table} (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, vals);
    return r.rows[0].id;
  }

  async update(kind: VehicleKind, id: string, data: Record<string, unknown>): Promise<void> {
    const { sql, vals } = setClause(data, columnsFor(kind), 1);
    if (sql) await this.db.query(`UPDATE ${TABLE[kind].table} SET ${sql} WHERE id = $1`, [id, ...vals]);
  }

  /* ---------------- certificados ---------------- */

  async certificates(kind: VehicleKind, id: string): Promise<Certificate[]> {
    const col = kind === 'vehicle' ? 'vehicle_id' : 'trailer_id';
    const r = await this.db.query(`SELECT * FROM vehicle_certificates WHERE ${col} = $1 ORDER BY valid_until DESC, created_at DESC`, [id]);
    return r.rows.map(toCertificate);
  }

  async certificate(kind: VehicleKind, id: string, certId: string) {
    const col = kind === 'vehicle' ? 'vehicle_id' : 'trailer_id';
    const r = await this.db.query(`SELECT * FROM vehicle_certificates WHERE ${col} = $1 AND id = $2`, [id, certId]);
    return r.rows[0] as Record<string, any> | undefined;
  }

  async addCertificate(
    kind: VehicleKind,
    id: string,
    meta: { certType: string; number?: string; validUntil: string },
    file: (StoredFile & { url: string }) | null,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO vehicle_certificates (tenant_id, vehicle_id, trailer_id, cert_type, number, valid_until, file_url, file_name, content_type, size_bytes, sha256)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        kind === 'vehicle' ? id : null,
        kind === 'trailer' ? id : null,
        meta.certType,
        meta.number || null,
        meta.validUntil,
        file?.url ?? null,
        file?.fileName ?? null,
        file?.contentType ?? null,
        file?.sizeBytes ?? null,
        file?.sha256 ?? null,
      ],
    );
    await this.syncCrlv(kind, id);
  }

  async deleteCertificate(kind: VehicleKind, id: string, certId: string): Promise<boolean> {
    const col = kind === 'vehicle' ? 'vehicle_id' : 'trailer_id';
    const r = await this.db.query(`DELETE FROM vehicle_certificates WHERE ${col} = $1 AND id = $2`, [id, certId]);
    await this.syncCrlv(kind, id);
    return (r.rowCount ?? 0) > 0;
  }

  /** vehicles.crlv_expires_on (usado no gate) acompanha o CRLV mais recente. */
  private async syncCrlv(kind: VehicleKind, id: string) {
    if (kind !== 'vehicle') return;
    await this.db.query(
      `UPDATE vehicles SET crlv_expires_on = (SELECT max(valid_until) FROM vehicle_certificates WHERE vehicle_id = $1 AND cert_type = 'CRLV')
        WHERE id = $1`,
      [id],
    );
  }

  history(kind: VehicleKind, id: string): Promise<HistoryEntry[]> {
    return auditHistory(
      this.db,
      id,
      [
        { table: TABLE[kind].table, entity: kind, match: 'a.entity_id = $1' },
        {
          table: 'vehicle_certificates',
          entity: 'certificate',
          match: `$1 IN (a.after_data->>'vehicle_id', a.before_data->>'vehicle_id', a.after_data->>'trailer_id', a.before_data->>'trailer_id')`,
        },
      ],
      HISTORY_COLUMNS,
    );
  }
}

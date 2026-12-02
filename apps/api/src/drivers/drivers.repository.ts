import type { PoolClient } from 'pg';
import type {
  Driver,
  DriverDocument,
  DriverFilter,
  DriverListItem,
  HistoryEntry,
} from '@docka/shared';
import { auditHistory, FOLD, foldJs, setClause } from '../common/audit-history';
import type { StoredFile } from '../common/storage';

/** Campo da API → coluna. Só estes podem ser gravados. */
export const DRIVER_COLUMNS: Record<string, string> = {
  fullName: 'full_name',
  nationality: 'nationality',
  cpf: 'cpf',
  idDocumentType: 'id_document_type',
  idDocumentNumber: 'id_document_number',
  birthDate: 'birth_date',
  phone: 'phone',
  locale: 'locale',
  cnhNumber: 'cnh_number',
  cnhCategory: 'cnh_category',
  cnhExpiresOn: 'cnh_expires_on',
  licenseCountry: 'license_country',
  moppExpiresOn: 'mopp_expires_on',
  status: 'status',
};
/** Mudar estes dados da CNH exige nova aprovação. */
const CNH_FIELDS = ['cnhNumber', 'cnhCategory', 'cnhExpiresOn', 'licenseCountry'];

const HISTORY_COLUMNS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(DRIVER_COLUMNS).map(([camel, col]) => [col, camel])),
  identity_status: 'identityStatus',
  doc_type: 'docType',
  review_status: 'reviewStatus',
  rejection_reason: 'rejectionReason',
  rejection_note: 'rejectionNote',
  expires_on: 'expiresOn',
  file_name: 'fileName',
};

const date = (v: unknown): string | null => {
  if (!v) return null;
  if (v instanceof Date) {
    // colunas date chegam como meia-noite local: monta AAAA-MM-DD sem converter fuso
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  return String(v).slice(0, 10);
};
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

const FILTER_SQL: Record<DriverFilter, string> = {
  pending: `(identity_status = 'pending' OR pending_docs > 0)`,
  verified: `identity_status = 'verified'`,
  rejected: `identity_status = 'rejected'`,
  expiring: `cnh_expires_on < current_date + 30`,
  all: 'true',
};

const BASE = `
  SELECT d.*,
         ua.name AS approved_by_name,
         (SELECT count(*) FROM driver_documents dd
           WHERE dd.driver_id = d.id AND dd.review_status = 'pending' AND dd.superseded_by_id IS NULL)::int AS pending_docs,
         COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', COALESCE(c.trade_name, c.legal_name)) ORDER BY c.legal_name)
                     FROM driver_companies dc JOIN companies c ON c.id = dc.company_id
                    WHERE dc.driver_id = d.id AND (dc.valid_to IS NULL OR dc.valid_to >= current_date)), '[]') AS companies
    FROM drivers d
    LEFT JOIN users ua ON ua.id = d.approved_by
   WHERE d.deleted_at IS NULL`;

function toListItem(r: Record<string, any>): DriverListItem {
  return {
    id: r.id,
    fullName: r.full_name,
    nationality: r.nationality,
    cpf: r.cpf,
    idDocumentType: r.id_document_type,
    idDocumentNumber: r.id_document_number,
    cnhNumber: r.cnh_number,
    cnhCategory: r.cnh_category,
    cnhExpiresOn: date(r.cnh_expires_on)!,
    status: r.status,
    identityStatus: r.identity_status,
    pendingDocs: r.pending_docs,
    companies: r.companies,
  };
}

function toDriver(r: Record<string, any>): Driver {
  return {
    ...toListItem(r),
    birthDate: date(r.birth_date),
    phone: r.phone,
    locale: r.locale,
    licenseCountry: r.license_country,
    moppExpiresOn: date(r.mopp_expires_on),
    approvedAt: iso(r.approved_at),
    approvedByName: r.approved_by_name,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

function toDocument(r: Record<string, any>): DriverDocument {
  return {
    id: r.id,
    docType: r.doc_type,
    fileName: r.file_name,
    contentType: r.content_type,
    sizeBytes: r.size_bytes,
    expiresOn: date(r.expires_on),
    reviewStatus: r.review_status,
    rejectionReason: r.rejection_reason,
    rejectionNote: r.rejection_note,
    reviewedByName: r.reviewed_by_name,
    reviewedAt: iso(r.reviewed_at),
    uploadedByName: r.uploaded_by_name,
    createdAt: iso(r.created_at)!,
    current: r.superseded_by_id === null,
  };
}

export class DriversRepository {
  constructor(private readonly db: PoolClient) {}

  async list(o: { q: string; filter: DriverFilter; companyId: string | null; page: number; pageSize: number }) {
    const params: unknown[] = [];
    const conds: string[] = [];
    if (o.q) {
      params.push(`%${foldJs(o.q)}%`);
      const p = `$${params.length}`;
      const digits = o.q.replace(/\D/g, '');
      let extra = '';
      if (digits.length >= 3) {
        params.push(`%${digits}%`);
        const pd = `$${params.length}`;
        extra = ` OR cpf LIKE ${pd} OR cnh_number LIKE ${pd} OR regexp_replace(phone, '\\D', '', 'g') LIKE ${pd}`;
      }
      conds.push(`(${FOLD('full_name')} LIKE ${p} OR lower(id_document_number) LIKE ${p}${extra})`);
    }
    if (o.companyId) {
      params.push(o.companyId);
      conds.push(`companies::jsonb @> jsonb_build_array(jsonb_build_object('id', $${params.length}::text))`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const counts = await this.db.query(
      `WITH b AS (${BASE}) SELECT
         count(*) FILTER (WHERE ${FILTER_SQL.pending})::int  AS pending,
         count(*) FILTER (WHERE ${FILTER_SQL.verified})::int AS verified,
         count(*) FILTER (WHERE ${FILTER_SQL.rejected})::int AS rejected,
         count(*) FILTER (WHERE ${FILTER_SQL.expiring})::int AS expiring,
         count(*)::int AS "all"
       FROM b ${where}`,
      params,
    );
    const c = counts.rows[0];
    const filterSql = FILTER_SQL[o.filter];
    const rows = await this.db.query(
      `WITH b AS (${BASE}) SELECT * FROM b ${where ? where + ' AND' : 'WHERE'} ${filterSql}
       ORDER BY full_name LIMIT ${o.pageSize} OFFSET ${(o.page - 1) * o.pageSize}`,
      params,
    );
    return {
      items: rows.rows.map(toListItem),
      total: c[o.filter],
      counts: { pending: c.pending, verified: c.verified, rejected: c.rejected, expiring: c.expiring, all: c.all },
    };
  }

  async find(id: string): Promise<Driver | null> {
    const r = await this.db.query(`${BASE} AND d.id = $1`, [id]);
    return r.rows[0] ? toDriver(r.rows[0]) : null;
  }

  async create(data: Record<string, unknown>): Promise<string> {
    const cols = ['tenant_id', 'id_document_country'];
    const vals: unknown[] = [];
    const ph = [`NULLIF(current_setting('app.tenant_id', true), '')::uuid`, `$1`];
    vals.push(data.nationality ?? 'BR');
    for (const [k, v] of Object.entries(data)) {
      const col = DRIVER_COLUMNS[k];
      if (!col || v === undefined) continue;
      vals.push(v);
      cols.push(col);
      ph.push(`$${vals.length}`);
    }
    const r = await this.db.query(`INSERT INTO drivers (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, vals);
    return r.rows[0].id;
  }

  /** Grava as alterações. Se mudou algum dado da CNH de um motorista aprovado, ele volta para "em análise". */
  async update(id: string, data: Record<string, unknown>): Promise<boolean> {
    const before = await this.find(id);
    if (!before) return false;
    const { sql, vals } = setClause(data, DRIVER_COLUMNS, 1);
    if (sql) {
      const cnhChanged = CNH_FIELDS.some(
        (f) => data[f] !== undefined && String(data[f] ?? '') !== String((before as any)[f] ?? ''),
      );
      const extra = [
        data.nationality ? `id_document_country = $${vals.length + 2}` : null,
        cnhChanged && before.identityStatus === 'verified' ? `identity_status = 'pending', approved_by = NULL, approved_at = NULL` : null,
      ].filter(Boolean);
      const params: unknown[] = [id, ...vals];
      if (data.nationality) params.push(data.nationality);
      await this.db.query(`UPDATE drivers SET ${[sql, ...extra].join(', ')} WHERE id = $1`, params);
    }
    return true;
  }

  /** Vínculos com transportadoras: encerra os retirados (guarda o histórico) e cria os novos. */
  async syncCompanies(driverId: string, companyIds: string[]): Promise<boolean> {
    const valid = await this.db.query(`SELECT id FROM companies WHERE id = ANY($1::uuid[]) AND company_type = 'trucking'`, [companyIds]);
    if (valid.rowCount !== new Set(companyIds).size) return false;
    await this.db.query(
      `DELETE FROM driver_companies WHERE driver_id = $1 AND valid_from = current_date AND NOT (company_id = ANY($2::uuid[]))`,
      [driverId, companyIds],
    );
    await this.db.query(
      `UPDATE driver_companies SET valid_to = current_date - 1
        WHERE driver_id = $1 AND (valid_to IS NULL OR valid_to >= current_date) AND NOT (company_id = ANY($2::uuid[]))`,
      [driverId, companyIds],
    );
    await this.db.query(
      `INSERT INTO driver_companies (driver_id, company_id)
       SELECT $1, c FROM unnest($2::uuid[]) AS c
        WHERE NOT EXISTS (SELECT 1 FROM driver_companies dc WHERE dc.driver_id = $1 AND dc.company_id = c
                            AND (dc.valid_to IS NULL OR dc.valid_to >= current_date))
       ON CONFLICT DO NOTHING`,
      [driverId, companyIds],
    );
    return true;
  }

  /* ---------------- documentos ---------------- */

  async documents(driverId: string): Promise<DriverDocument[]> {
    const r = await this.db.query(
      `SELECT dd.*, ur.name AS reviewed_by_name, uu.name AS uploaded_by_name
         FROM driver_documents dd
         LEFT JOIN users ur ON ur.id = dd.reviewed_by
         LEFT JOIN users uu ON uu.id = dd.uploaded_by
        WHERE dd.driver_id = $1
        ORDER BY (dd.superseded_by_id IS NULL) DESC, dd.created_at DESC`,
      [driverId],
    );
    return r.rows.map(toDocument);
  }

  async document(driverId: string, docId: string) {
    const r = await this.db.query(`SELECT * FROM driver_documents WHERE driver_id = $1 AND id = $2`, [driverId, docId]);
    return r.rows[0] as Record<string, any> | undefined;
  }

  /** Novo envio substitui o anterior do mesmo tipo. CNH nova → motorista volta para análise. */
  async addDocument(driverId: string, docType: string, expiresOn: string | null, file: StoredFile & { url: string }, userId: string | null) {
    const r = await this.db.query(
      `INSERT INTO driver_documents (tenant_id, driver_id, doc_type, file_url, expires_on, file_name, content_type, size_bytes, sha256, uploaded_by)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [driverId, docType, file.url, expiresOn, file.fileName, file.contentType, file.sizeBytes, file.sha256, userId],
    );
    const id = r.rows[0].id;
    await this.db.query(
      `UPDATE driver_documents SET superseded_by_id = $3
        WHERE driver_id = $1 AND doc_type = $2 AND id <> $3 AND superseded_by_id IS NULL`,
      [driverId, docType, id],
    );
    if (docType === 'cnh' || docType === 'foreign_license') {
      await this.db.query(
        `UPDATE drivers SET identity_status = 'pending', approved_by = NULL, approved_at = NULL
          WHERE id = $1 AND identity_status <> 'pending'`,
        [driverId],
      );
    }
    return id as string;
  }

  async review(driverId: string, docId: string, userId: string | null, decision: { decision: 'approve' } | { decision: 'reject'; reason: string; note?: string }) {
    const doc = await this.document(driverId, docId);
    if (!doc) return 'notFound' as const;
    if (doc.superseded_by_id) return 'superseded' as const;
    if (decision.decision === 'approve') {
      await this.db.query(
        `UPDATE driver_documents SET review_status = 'approved', reviewed_by = $3, reviewed_at = now(),
                rejection_reason = NULL, rejection_note = NULL
          WHERE driver_id = $1 AND id = $2`,
        [driverId, docId, userId],
      );
    } else {
      await this.db.query(
        `UPDATE driver_documents SET review_status = 'rejected', reviewed_by = $3, reviewed_at = now(),
                rejection_reason = $4, rejection_note = $5
          WHERE driver_id = $1 AND id = $2`,
        [driverId, docId, userId, decision.reason, decision.note || null],
      );
      if (doc.doc_type === 'cnh' || doc.doc_type === 'foreign_license') {
        await this.db.query(
          `UPDATE drivers SET identity_status = 'rejected', approved_by = NULL, approved_at = NULL WHERE id = $1`,
          [driverId],
        );
      }
    }
    return 'ok' as const;
  }

  /** Aprova o motorista: exige habilitação atual aprovada e dentro da validade. */
  async approve(driverId: string, userId: string | null) {
    const r = await this.db.query(
      `SELECT d.cnh_expires_on >= current_date AS cnh_valid,
              EXISTS (SELECT 1 FROM driver_documents dd
                       WHERE dd.driver_id = d.id AND dd.doc_type IN ('cnh', 'foreign_license')
                         AND dd.superseded_by_id IS NULL AND dd.review_status = 'approved') AS has_license
         FROM drivers d WHERE d.id = $1 AND d.deleted_at IS NULL`,
      [driverId],
    );
    const row = r.rows[0];
    if (!row) return 'notFound' as const;
    if (!row.has_license) return 'needsLicense' as const;
    if (!row.cnh_valid) return 'expired' as const;
    await this.db.query(
      `UPDATE drivers SET identity_status = 'verified', approved_by = $2, approved_at = now() WHERE id = $1`,
      [driverId, userId],
    );
    return 'ok' as const;
  }

  history(driverId: string): Promise<HistoryEntry[]> {
    return auditHistory(
      this.db,
      driverId,
      [
        { table: 'drivers', entity: 'driver', match: 'a.entity_id = $1' },
        { table: 'driver_documents', entity: 'document', match: `$1 IN (a.after_data->>'driver_id', a.before_data->>'driver_id')` },
      ],
      HISTORY_COLUMNS,
    );
  }
}

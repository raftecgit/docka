import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  CUSTOMS_CHANNELS,
  CUSTOMS_DIRECTIONS,
  CUSTOMS_DOCUMENT_TYPES,
  CUSTOMS_MILESTONES,
  isValidCnpj,
  onlyDigits,
  type CustomsDocument,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import type { PoolClient } from 'pg';

const optUuid = z.string().uuid().nullable().optional().or(z.literal('').transform(() => null));
const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
const containerList = z
  .array(z.string().trim().toUpperCase().regex(/^[A-Z]{4}\d{7}$/, 'customs.errors.container')) // só o formato: o estoque de demonstração tem dígitos inválidos
  .max(500)
  .optional()
  .transform((a) => (a ? [...new Set(a)] : a));

const docBase = {
  direction: z.enum(CUSTOMS_DIRECTIONS),
  parentId: optUuid,
  consigneeCompanyId: optUuid,
  consigneeCnpj: z
    .string()
    .transform(onlyDigits)
    .refine((v) => v === '' || v.length === 11 || isValidCnpj(v), 'validation.cnpj')
    .transform((v) => v || null)
    .nullable()
    .optional(),
  consigneeName: optText(160),
  brokerCompanyId: optUuid,
  bondedTerminalCompanyId: optUuid,
  shippingLineId: optUuid,
  vesselVisitId: optUuid,
  regime: z.enum(['FCL', 'LCL']).nullable().optional().or(z.literal('').transform(() => null)),
  channel: z.enum(CUSTOMS_CHANNELS).nullable().optional().or(z.literal('').transform(() => null)),
  cifValueUsd: z.preprocess((v) => (v === '' || v === null || v === undefined ? null : Number(v)), z.number().min(0).max(1e11).nullable()).optional(),
  presenceRef: optText(40),
  issuedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().or(z.literal('').transform(() => null)),
  notes: optText(1000),
  containers: containerList,
  lotIds: z.array(z.string().uuid()).max(200).optional(),
};
const createSchema = z.object({
  facilityId: z.string().uuid(),
  docType: z.enum(CUSTOMS_DOCUMENT_TYPES),
  number: z.string().trim().toUpperCase().regex(/^[A-Z0-9./-]{3,40}$/, 'customs.errors.number'),
  ...docBase,
});
const patchSchema = z.object(docBase).partial();
const milestoneSchema = z.object({
  milestone: z.enum(CUSTOMS_MILESTONES),
  at: z.string().datetime({ offset: true }).optional(),
  undo: z.boolean().optional().default(false),
  notes: optText(300),
});
const listQuery = z.object({
  q: z.string().trim().max(60).optional().default(''),
  type: z.enum(CUSTOMS_DOCUMENT_TYPES).optional().or(z.literal('').transform(() => undefined)),
  status: z.enum(['open', 'cleared', 'delivered', 'cancelled', 'all']).optional().default('open'),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(50),
});

const COL: Record<(typeof CUSTOMS_MILESTONES)[number], string> = {
  presence: 'presence_at',
  registered: 'registered_at',
  averbacao: 'averbacao_at',
  cleared: 'cleared_at',
  delivered: 'delivered_at',
};
const uuid = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/**
 * Documentos aduaneiros (equipe do terminal): BL, CE, DI, DUIMP, DTA, PCI, DU-E…
 * Ligam contêineres e lotes ao dono, ao despachante e ao navio, e é por eles que o portal
 * externo sabe o que cada importador, exportador e despachante pode ver.
 * As etapas (presença, registro, averbação, desembaraço, entrega) são confirmadas aqui
 * enquanto não há integração com o Siscomex.
 */
@Controller('customs-docs')
export class CustomsDocsController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('customs.docs')
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const f = parse(listQuery, raw);
    return this.tdb.run(ctx, async (db) => {
      const params: unknown[] = [];
      const conds: string[] = [];
      if (f.q) {
        params.push(`%${f.q.toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
        conds.push(`(d.number LIKE $${params.length} OR upper(COALESCE(c.legal_name, d.consignee_name, '')) LIKE $${params.length}
                     OR EXISTS (SELECT 1 FROM customs_document_units u WHERE u.document_id = d.id AND u.container_number LIKE $${params.length}))`);
      }
      if (f.type) {
        params.push(f.type);
        conds.push(`d.doc_type = $${params.length}`);
      }
      if (f.status === 'open') conds.push('d.cancelled_at IS NULL AND d.cleared_at IS NULL');
      if (f.status === 'cleared') conds.push('d.cancelled_at IS NULL AND d.cleared_at IS NOT NULL AND d.delivered_at IS NULL');
      if (f.status === 'delivered') conds.push('d.cancelled_at IS NULL AND d.delivered_at IS NOT NULL');
      if (f.status === 'cancelled') conds.push('d.cancelled_at IS NOT NULL');
      params.push(f.pageSize, (f.page - 1) * f.pageSize);
      const r = await db.query(
        `SELECT d.id, d.doc_type, d.number, d.direction, d.channel, d.presence_at, d.registered_at, d.averbacao_at, d.cleared_at, d.delivered_at, d.cancelled_at,
                COALESCE(c.trade_name, c.legal_name, d.consignee_name) AS consignee, COALESCE(b.trade_name, b.legal_name) AS broker,
                (SELECT count(*) FROM customs_document_units u WHERE u.document_id = d.id)::int AS units,
                vs.name AS vessel, d.created_at, count(*) OVER () AS total
           FROM customs_documents d
           LEFT JOIN companies c ON c.id = d.consignee_company_id LEFT JOIN companies b ON b.id = d.broker_company_id
           LEFT JOIN vessel_visits v ON v.id = d.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
          WHERE ${conds.length ? conds.join(' AND ') : 'true'}
          ORDER BY d.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return {
        total: r.rows[0] ? Number(r.rows[0].total) : 0,
        items: r.rows.map((x) => ({
          id: x.id,
          docType: x.doc_type,
          number: x.number,
          direction: x.direction,
          channel: x.channel,
          consignee: x.consignee,
          broker: x.broker,
          vessel: x.vessel,
          units: x.units,
          milestones: { presence: iso(x.presence_at), registered: iso(x.registered_at), averbacao: iso(x.averbacao_at), cleared: iso(x.cleared_at), delivered: iso(x.delivered_at) },
          cancelledAt: iso(x.cancelled_at),
          createdAt: iso(x.created_at),
        })),
      };
    });
  }

  /** Listas para o formulário: empresas por tipo, escalas recentes, documentos-pai. */
  @RequirePermission('customs.docs')
  @Get('options')
  options(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const companies = await db.query(
        `SELECT id, COALESCE(trade_name, legal_name) AS label, cnpj, company_type FROM companies
          WHERE status = 'active' AND company_type IN ('cargo_owner','customs_broker','shipping_line','bonded_terminal') ORDER BY 2`,
      );
      const visits = await db.query(
        `SELECT v.id, vs.name || ' · ' || COALESCE(v.voyage_in, v.voyage_out, '') AS label FROM vessel_visits v JOIN vessels vs ON vs.id = v.vessel_id
          WHERE v.phase <> 'canceled' AND COALESCE(v.ata, v.eta) > now() - interval '180 days' ORDER BY COALESCE(v.ata, v.eta) DESC LIMIT 100`,
      );
      const pick = (t: string) => companies.rows.filter((c) => c.company_type === t).map((c) => ({ id: c.id, label: c.label, cnpj: c.cnpj }));
      return { owners: pick('cargo_owner'), brokers: pick('customs_broker'), lines: pick('shipping_line'), tras: pick('bonded_terminal'), visits: visits.rows };
    });
  }

  @RequirePermission('customs.docs')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<CustomsDocument> {
    return this.tdb.run(ctx, (db) => this.load(db, id));
  }

  @RequirePermission('customs.docs')
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CustomsDocument> {
    const d = parse(createSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await this.checkRefs(db, d);
      let id: string;
      try {
        id = (
          await db.query(
            `INSERT INTO customs_documents (tenant_id, facility_id, doc_type, number, direction, parent_id, consignee_company_id, consignee_cnpj, consignee_name,
                broker_company_id, shipping_line_id, vessel_visit_id, regime, channel, cif_value_usd, presence_ref, issued_at, notes, created_by, bonded_terminal_company_id)
             VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
            [d.facilityId, d.docType, d.number, d.direction, d.parentId ?? null, d.consigneeCompanyId ?? null, d.consigneeCnpj ?? null, d.consigneeName ?? null,
             d.brokerCompanyId ?? null, d.shippingLineId ?? null, d.vesselVisitId ?? null, d.regime ?? null, d.channel ?? null, d.cifValueUsd ?? null,
             d.presenceRef ?? null, d.issuedAt ?? null, d.notes ?? null, ctx.userId, d.bondedTerminalCompanyId ?? null],
          )
        ).rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new AppError('errors.validation', HttpStatus.CONFLICT, { number: 'customs.errors.duplicate' });
        throw e;
      }
      await this.event(db, id, 'created', new Date().toISOString(), null, ctx.userId);
      await this.setUnits(db, id, d.containers, d.lotIds);
      return this.load(db, id);
    });
  }

  @RequirePermission('customs.docs')
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<CustomsDocument> {
    const d = parse(patchSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const cur = (await db.query(`SELECT id, channel FROM customs_documents WHERE id = $1`, [id])).rows[0];
      if (!cur) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      await this.checkRefs(db, d, id);
      const map: Record<string, string> = {
        direction: 'direction', parentId: 'parent_id', consigneeCompanyId: 'consignee_company_id', consigneeCnpj: 'consignee_cnpj', consigneeName: 'consignee_name',
        brokerCompanyId: 'broker_company_id', shippingLineId: 'shipping_line_id', vesselVisitId: 'vessel_visit_id', regime: 'regime', channel: 'channel',
        cifValueUsd: 'cif_value_usd', presenceRef: 'presence_ref', issuedAt: 'issued_at', notes: 'notes',
        bondedTerminalCompanyId: 'bonded_terminal_company_id',
      };
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [k, col] of Object.entries(map)) {
        if (!(k in d)) continue;
        params.push((d as Record<string, unknown>)[k] ?? null);
        sets.push(`${col} = $${params.length}`);
      }
      if (sets.length) await db.query(`UPDATE customs_documents SET ${sets.join(', ')} WHERE id = $1`, params);
      if ('channel' in d && (d.channel ?? null) !== cur.channel) await this.event(db, id, 'channel', new Date().toISOString(), d.channel ?? null, ctx.userId);
      await this.setUnits(db, id, d.containers, d.lotIds);
      return this.load(db, id);
    });
  }

  /** Confirmar (ou desfazer) uma etapa: presença de carga, registro, averbação, desembaraço, entrega. */
  @RequirePermission('customs.docs')
  @Post(':id/milestone')
  milestone(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<CustomsDocument> {
    const m = parse(milestoneSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const cur = (await db.query(`SELECT * FROM customs_documents WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!cur) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      if (cur.cancelled_at) throw new AppError('customs.errors.cancelled', HttpStatus.CONFLICT);
      const at = m.undo ? null : m.at ?? new Date().toISOString();
      if (at && Date.parse(at) > Date.now() + 5 * 60000) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { at: 'customs.errors.future' });
      // a etapa não pode vir antes da anterior já confirmada
      const order = CUSTOMS_MILESTONES.indexOf(m.milestone);
      if (at) {
        for (const prev of CUSTOMS_MILESTONES.slice(0, order)) {
          const v = cur[COL[prev]];
          if (v && Date.parse(at) < new Date(v).getTime()) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { at: 'customs.errors.beforePrevious' });
        }
      }
      await db.query(`UPDATE customs_documents SET ${COL[m.milestone]} = $2 WHERE id = $1`, [id, at]);
      await this.event(db, id, m.undo ? 'reopened' : m.milestone, at ?? new Date().toISOString(), m.undo ? `${m.milestone}${m.notes ? `: ${m.notes}` : ''}` : m.notes, ctx.userId);
      return this.load(db, id);
    });
  }

  @RequirePermission('customs.docs')
  @Post(':id/cancel')
  cancel(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<CustomsDocument> {
    const { notes } = parse(z.object({ notes: optText(300) }), body ?? {});
    return this.tdb.run(ctx, async (db) => {
      const r = await db.query(`UPDATE customs_documents SET cancelled_at = now() WHERE id = $1 AND cancelled_at IS NULL RETURNING id`, [id]);
      if (r.rowCount) await this.event(db, id, 'cancelled', new Date().toISOString(), notes, ctx.userId);
      return this.load(db, id);
    });
  }

  private async checkRefs(db: PoolClient, d: Partial<z.infer<typeof createSchema>>, selfId?: string) {
    const fields: Record<string, string> = {};
    const want: [keyof typeof d, string][] = [
      ['consigneeCompanyId', 'cargo_owner'],
      ['brokerCompanyId', 'customs_broker'],
      ['shippingLineId', 'shipping_line'],
      ['bondedTerminalCompanyId', 'bonded_terminal'],
    ];
    for (const [k, type] of want) {
      const v = d[k] as string | null | undefined;
      if (v && !(await db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = $2`, [v, type])).rowCount) fields[k] = 'catalog.invalidRef';
    }
    if (d.vesselVisitId && !(await db.query(`SELECT 1 FROM vessel_visits WHERE id = $1`, [d.vesselVisitId])).rowCount) fields.vesselVisitId = 'catalog.invalidRef';
    if (d.facilityId && !(await db.query(`SELECT 1 FROM facilities WHERE id = $1`, [d.facilityId])).rowCount) fields.facilityId = 'catalog.invalidRef';
    if (d.parentId) {
      if (d.parentId === selfId || !(await db.query(`SELECT 1 FROM customs_documents WHERE id = $1`, [d.parentId])).rowCount) fields.parentId = 'catalog.invalidRef';
    }
    if (d.lotIds?.length) {
      const n = (await db.query(`SELECT count(*)::int AS n FROM cargo_lots WHERE id = ANY($1::uuid[])`, [d.lotIds])).rows[0].n;
      if (n !== new Set(d.lotIds).size) fields.lotIds = 'catalog.invalidRef';
    }
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
  }

  /** Troca a lista de contêineres e lotes (só quando veio no corpo). */
  private async setUnits(db: PoolClient, id: string, containers?: string[], lotIds?: string[]) {
    if (containers) {
      await db.query(`DELETE FROM customs_document_units WHERE document_id = $1 AND container_number IS NOT NULL AND NOT (container_number = ANY($2::text[]))`, [id, containers]);
      await db.query(
        `INSERT INTO customs_document_units (tenant_id, document_id, container_number)
         SELECT current_setting('app.tenant_id')::uuid, $1, c FROM unnest($2::text[]) c
         ON CONFLICT (document_id, container_number) WHERE container_number IS NOT NULL DO NOTHING`,
        [id, containers],
      );
    }
    if (lotIds) {
      await db.query(`DELETE FROM customs_document_units WHERE document_id = $1 AND cargo_lot_id IS NOT NULL AND NOT (cargo_lot_id = ANY($2::uuid[]))`, [id, lotIds]);
      await db.query(
        `INSERT INTO customs_document_units (tenant_id, document_id, cargo_lot_id)
         SELECT current_setting('app.tenant_id')::uuid, $1, l FROM unnest($2::uuid[]) l
         ON CONFLICT (document_id, cargo_lot_id) WHERE cargo_lot_id IS NOT NULL DO NOTHING`,
        [id, lotIds],
      );
    }
  }

  private event(db: PoolClient, id: string, event: string, at: string, notes: string | null | undefined, userId: string | null) {
    return db.query(
      `INSERT INTO customs_document_events (tenant_id, document_id, event, at, notes, user_id) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5)`,
      [id, event, at, notes ?? null, userId],
    );
  }

  private async load(db: PoolClient, id: string): Promise<CustomsDocument> {
    const r = (
      await db.query(
        `SELECT d.*, d.issued_at::text AS issued_text, p.doc_type AS p_type, p.number AS p_number, COALESCE(c.trade_name, c.legal_name) AS c_name, c.cnpj AS c_cnpj,
                COALESCE(b.trade_name, b.legal_name) AS b_name, COALESCE(l.trade_name, l.legal_name) AS l_name, COALESCE(tr.trade_name, tr.legal_name) AS tr_name,
                vs.name || ' · ' || COALESCE(v.voyage_in, v.voyage_out, '') AS v_label
           FROM customs_documents d LEFT JOIN customs_documents p ON p.id = d.parent_id
           LEFT JOIN companies c ON c.id = d.consignee_company_id LEFT JOIN companies b ON b.id = d.broker_company_id
           LEFT JOIN companies l ON l.id = d.shipping_line_id LEFT JOIN companies tr ON tr.id = d.bonded_terminal_company_id
           LEFT JOIN vessel_visits v ON v.id = d.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
          WHERE d.id = $1`,
        [id],
      )
    ).rows[0];
    if (!r) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    const units = (
      await db.query(
        `SELECT u.container_number, l.id AS lot_id, l.lot_number FROM customs_document_units u LEFT JOIN cargo_lots l ON l.id = u.cargo_lot_id
          WHERE u.document_id = $1 ORDER BY u.container_number, l.lot_number`,
        [id],
      )
    ).rows;
    const events = (
      await db.query(
        `SELECT e.event, e.at, e.notes, u.name FROM customs_document_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.document_id = $1 ORDER BY e.created_at`,
        [id],
      )
    ).rows;
    return {
      id: r.id,
      docType: r.doc_type,
      number: r.number,
      direction: r.direction,
      parent: r.parent_id ? { id: r.parent_id, docType: r.p_type, number: r.p_number } : null,
      consignee: { id: r.consignee_company_id, name: r.c_name ?? r.consignee_name, cnpj: r.c_cnpj ?? r.consignee_cnpj },
      broker: r.broker_company_id ? { id: r.broker_company_id, name: r.b_name } : null,
      shippingLine: r.shipping_line_id ? { id: r.shipping_line_id, name: r.l_name } : null,
      bondedTerminal: r.bonded_terminal_company_id ? { id: r.bonded_terminal_company_id, name: r.tr_name } : null,
      vesselVisit: r.vessel_visit_id ? { id: r.vessel_visit_id, label: r.v_label } : null,
      regime: r.regime,
      channel: r.channel,
      cifValueUsd: r.cif_value_usd,
      presenceRef: r.presence_ref,
      issuedAt: r.issued_text ?? null,
      milestones: { presence: iso(r.presence_at), registered: iso(r.registered_at), averbacao: iso(r.averbacao_at), cleared: iso(r.cleared_at), delivered: iso(r.delivered_at) },
      cancelledAt: iso(r.cancelled_at),
      notes: r.notes,
      containers: units.filter((u) => u.container_number).map((u) => u.container_number),
      lots: units.filter((u) => u.lot_id).map((u) => ({ id: u.lot_id, number: u.lot_number })),
      events: events.map((e) => ({ event: e.event, at: new Date(e.at).toISOString(), notes: e.notes, user: e.name })),
      createdAt: new Date(r.created_at).toISOString(),
    };
  }
}

export type { Session };

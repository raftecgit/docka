import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  LINK_KINDS,
  QUERY_DEFS,
  type CompanyLink,
  type ContainerTrack,
  type ExternalMe,
  type OccupancyArea,
  type PerformanceKpis,
  type QueryResult,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { BUILDERS, orderBy, type QueryInput } from './queries';
import { containerVisible, docVisible, Params, requireScreen, resolveScope, screensOf, type Scope } from './scope';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const queryInput = z
  .object({
    tab: z.string().max(20).optional(),
    q: z.string().trim().max(60).optional().default(''),
    client: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
    from: date.optional().or(z.literal('').transform(() => undefined)),
    to: date.optional().or(z.literal('').transform(() => undefined)),
    visit: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
    sort: z.string().max(40).optional(),
    page: z.coerce.number().int().min(1).max(10000).optional().default(1),
    pageSize: z.coerce.number().int().min(1).max(5000).optional().default(50),
  })
  .passthrough();
const enumParam = z.string().regex(/^[a-zA-Z]{1,20}$/);

const linkBody = z.object({
  kind: z.enum(LINK_KINDS).default('customs_broker'),
  grantorId: z.string().uuid().optional(),
  granteeId: z.string().uuid(),
  validFrom: date.optional(),
  validUntil: date.optional().nullable().or(z.literal('').transform(() => null)),
  notes: z.string().trim().max(300).optional().nullable(),
});
/** Quem pode receber cada tipo de vínculo. */
const GRANTEE_TYPE: Record<(typeof LINK_KINDS)[number], string> = { customs_broker: 'customs_broker', empty_carrier: 'trucking', tra_carrier: 'trucking' };
const GRANTOR_TYPE: Record<(typeof LINK_KINDS)[number], string> = { customs_broker: 'cargo_owner', empty_carrier: 'shipping_line', tra_carrier: 'bonded_terminal' };

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/**
 * Portal externo: importador/exportador, despachante, armador, operador logístico, TRA e Receita.
 * As consultas passam pelo "motor": QUERY_DEFS descreve colunas e filtros, queries.ts tem o SQL,
 * e aqui entram o recorte por empresa, a ordenação, a página e o total.
 */
@Controller('external')
export class ExternalController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('partner.portal')
  @Get('me')
  me(@Ctx() ctx: RequestContext, @CurrentSession() s: Session): Promise<ExternalMe> {
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      return {
        profile: scope.profile,
        company: scope.company,
        clients: scope.clients,
        screens: screensOf(scope),
        canLinks: s.permissions.includes('partner.links') || s.permissions.includes('partner.manage'),
        ops: ['line.ops', 'rail.portal', 'tra.inspectors'].filter((c) => s.permissions.includes(c)),
      };
    });
  }

  @RequirePermission('partner.portal')
  @Get('queries/:key')
  query(@Ctx() ctx: RequestContext, @Param('key') key: string, @Query() raw: unknown): Promise<QueryResult> {
    const build = BUILDERS[key];
    if (!build || !QUERY_DEFS[key]) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    const f = parse(queryInput, raw) as z.infer<typeof queryInput> & Record<string, string | undefined>;
    const def = QUERY_DEFS[key];
    // filtros de lista: só os valores previstos
    for (const flt of def.filters) {
      if (flt.type !== 'enum') continue;
      const v = f[flt.key] ?? flt.default;
      if (v !== undefined && (!enumParam.safeParse(v).success || !flt.options!.includes(v))) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [flt.key]: 'validation.invalid' });
      f[flt.key] = v;
    }
    if (def.tabs) f.tab = def.tabs.includes(f.tab ?? '') ? f.tab : def.tabs[0];
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      requireScreen(scope, key as never);
      const p = new Params();
      const sql = build(scope, { ...f, q: f.q ?? '' } as QueryInput, p, ctx.locale);
      const limit = p.add(f.pageSize);
      const offset = p.add((f.page - 1) * f.pageSize);
      const r = await db.query(`SELECT q.*, count(*) OVER () AS __total FROM (${sql}) q ORDER BY ${orderBy(key, f.sort)} LIMIT ${limit} OFFSET ${offset}`, p.values);
      const total = r.rows[0] ? Number(r.rows[0].__total) : 0;
      return {
        rows: r.rows.map(({ __total, ...row }) => row),
        total,
        page: f.page,
        pageSize: f.pageSize,
      };
    });
  }

  /** Linha do tempo de um contêiner (container tracking). */
  @RequirePermission('partner.portal')
  @Get('containers/:number')
  track(@Ctx() ctx: RequestContext, @Param('number') raw: string): Promise<ContainerTrack> {
    const number = raw.toUpperCase();
    if (!/^[A-Z]{4}\d{7}$/.test(number)) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      requireScreen(scope, 'tracking');
      const p = new Params();
      const n = p.add(number);
      const y = (
        await db.query(
          `SELECT y.*, vs.name AS vessel, COALESCE(c.trade_name, c.legal_name, b.shipper_name) AS shipper
             FROM yard_inventory y LEFT JOIN vessel_visits v ON v.id = y.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
             LEFT JOIN booking_lines bl ON bl.id = y.booking_line_id LEFT JOIN bookings b ON b.id = bl.booking_id
             LEFT JOIN companies c ON c.id = b.shipper_company_id
            WHERE y.container_number = ${n} AND ${containerVisible(scope, p)}
            ORDER BY y.arrived_at DESC NULLS LAST LIMIT 1`,
          p.values,
        )
      ).rows[0];
      if (!y) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      const q = new Params();
      const docs = (
        await db.query(
          `SELECT d.id, d.doc_type, d.number, d.channel, d.presence_at, d.presence_ref, d.registered_at, d.averbacao_at, d.cleared_at, d.delivered_at,
                  COALESCE(c.trade_name, c.legal_name, d.consignee_name) AS client
             FROM customs_document_units u JOIN customs_documents d ON d.id = u.document_id AND d.cancelled_at IS NULL
             LEFT JOIN companies c ON c.id = d.consignee_company_id
            WHERE u.container_number = ${q.add(number)} AND (d.vessel_visit_id IS NULL OR ${q.add(y.vessel_visit_id)}::uuid IS NULL OR d.vessel_visit_id = ${q.add(y.vessel_visit_id)}::uuid)
              AND ${docVisible(scope, q)}
            ORDER BY d.created_at`,
          q.values,
        )
      ).rows;
      const max = (k: string) => docs.map((d) => d[k]).filter(Boolean).sort().pop() ?? null;
      const appt = (
        await db.query(
          `SELECT a.reference, s.starts_at, t.gate_in_at, t.gate_out_at
             FROM appointment_items ai JOIN appointments a ON a.id = ai.appointment_id JOIN time_slots s ON s.id = a.slot_id
             LEFT JOIN truck_visits t ON t.appointment_id = a.id
            WHERE ai.container_number = $1 AND a.status NOT IN ('cancelled','rejected') AND s.starts_at >= $2::timestamptz - interval '30 days'
            ORDER BY s.starts_at LIMIT 1`,
          [number, y.arrived_at ?? new Date(0).toISOString()],
        )
      ).rows[0];
      return {
        container: number,
        isoType: y.iso_type,
        full: y.is_full,
        client: docs.find((d) => d.client)?.client ?? y.shipper ?? null,
        vessel: y.vessel,
        steps: [
          { key: 'arrived', at: iso(y.arrived_at) },
          { key: 'presence', at: iso(max('presence_at')), detail: docs.find((d) => d.presence_ref)?.presence_ref ?? null },
          { key: 'registered', at: iso(max('registered_at')) },
          { key: 'averbacao', at: iso(max('averbacao_at')) },
          { key: 'cleared', at: iso(max('cleared_at')) },
          { key: 'appointment', at: iso(appt?.starts_at), detail: appt?.reference ?? null },
          { key: 'gateIn', at: iso(appt?.gate_in_at) },
          { key: 'departed', at: iso(y.departed_at) },
        ],
        documents: docs.map((d) => ({ id: d.id, type: d.doc_type, number: d.number, channel: d.channel })),
      };
    });
  }

  /** Painel de performance do importador/exportador. */
  @RequirePermission('partner.portal')
  @Get('performance')
  performance(@Ctx() ctx: RequestContext, @Query() raw: unknown): Promise<PerformanceKpis> {
    const f = parse(z.object({ from: date.optional(), to: date.optional() }), raw);
    const to = f.to ?? new Date().toISOString().slice(0, 10);
    const from = f.from ?? new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
    if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { from: 'validation.invalid' });
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      requireScreen(scope, 'performance');
      const p = new Params();
      const a = p.add(from);
      const b = p.add(to);
      const vis = containerVisible(scope, p);
      const dv = docVisible(scope, p);
      const r = (
        await db.query(
          `WITH c AS (SELECT y.* FROM yard_inventory y WHERE ${vis})
           SELECT (SELECT count(*) FROM c WHERE c.arrived_at >= ${a}::date AND c.arrived_at < ${b}::date + 1)::int AS gate_in,
                  (SELECT count(*) FROM customs_documents d WHERE ${dv} AND d.presence_at >= ${a}::date AND d.presence_at < ${b}::date + 1)::int AS presence,
                  (SELECT count(*) FROM c WHERE c.out_truck_visit_id IS NOT NULL AND c.departed_at >= ${a}::date AND c.departed_at < ${b}::date + 1)::int AS road_out,
                  (SELECT round(avg(extract(epoch FROM c.departed_at - c.arrived_at) / 86400)::numeric, 1) FROM c
                    WHERE c.departed_at >= ${a}::date AND c.departed_at < ${b}::date + 1 AND c.arrived_at IS NOT NULL) AS avg_dwell,
                  (SELECT round(avg(t.turn_time_min)) FROM c JOIN truck_visits t ON t.id = c.out_truck_visit_id
                    WHERE c.departed_at >= ${a}::date AND c.departed_at < ${b}::date + 1 AND t.turn_time_min IS NOT NULL) AS avg_turn,
                  (SELECT json_agg(x ORDER BY x.day) FROM (
                     SELECT to_char(g.day, 'YYYY-MM-DD') AS day,
                            (SELECT count(*) FROM c WHERE c.arrived_at >= g.day AND c.arrived_at < g.day + 1)::int AS "gateIn",
                            (SELECT count(*) FROM c WHERE c.departed_at >= g.day AND c.departed_at < g.day + 1)::int AS "out"
                       FROM (SELECT ts::date AS day FROM generate_series(${a}::date, ${b}::date, interval '1 day') ts) g) x) AS by_day`,
          p.values,
        )
      ).rows[0];
      return {
        from,
        to,
        gateIn: r.gate_in,
        presence: r.presence,
        roadOut: r.road_out,
        avgDwellDays: r.avg_dwell === null ? null : Number(r.avg_dwell),
        avgTurnMin: r.avg_turn === null ? null : Number(r.avg_turn),
        byDay: r.by_day ?? [],
      };
    });
  }

  /** Ocupação do recinto (Receita e equipe): pátio em contêineres, armazém em paletes. */
  @RequirePermission('partner.portal')
  @Get('occupancy')
  occupancy(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query('facilityId') facilityId?: string): Promise<OccupancyArea[]> {
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      requireScreen(scope, 'occupancy');
      const fid = facilityId && /^[0-9a-f-]{36}$/.test(facilityId) ? facilityId : s.facility?.id ?? null;
      const r = await db.query(
        `SELECT fa.id, fa.code, COALESCE(fa.name_i18n ->> $2, fa.name) AS name, fa.area_type AS kind,
                CASE WHEN fa.area_type IN ('warehouse','cold_room','imo_area') THEN 'pallet' WHEN fa.area_type = 'yard_block' THEN 'teu' ELSE 'un' END AS uom,
                COALESCE(sum(CASE WHEN fa.area_type = 'yard_block' AND su.uom = 'un' THEN su.capacity * 2 ELSE su.capacity END), 0) AS capacity,
                CASE WHEN fa.area_type IN ('warehouse','cold_room','imo_area')
                     THEN (SELECT COALESCE(sum(p.pallets), 0) FROM cargo_lot_positions p JOIN storage_units x ON x.id = p.storage_unit_id WHERE x.area_id = fa.id)
                     WHEN fa.area_type = 'yard_block'
                     THEN (SELECT COALESCE(sum(CASE WHEN left(y.iso_type, 1) IN ('4','L') THEN 2 ELSE 1 END), 0) FROM yard_inventory y JOIN storage_units x ON x.id = y.storage_unit_id
                            WHERE x.area_id = fa.id AND y.departed_at IS NULL)
                     ELSE (SELECT count(*) FROM cargo_vehicles cv JOIN storage_units x ON x.id = cv.storage_unit_id WHERE x.area_id = fa.id AND cv.departed_at IS NULL AND cv.status IN ('in_yard','held'))
                END AS used
           FROM facility_areas fa JOIN storage_units su ON su.area_id = fa.id AND su.status = 'active'
          WHERE fa.active AND ($1::uuid IS NULL OR fa.facility_id = $1) AND fa.area_type IN ('yard_block','warehouse','cold_room','imo_area','vehicle_yard','heavy_yard')
          GROUP BY fa.id ORDER BY fa.area_type, fa.code`,
        [fid, ctx.locale],
      );
      return r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, kind: x.kind, uom: x.uom, capacity: Number(x.capacity), used: Number(x.used) }));
    });
  }

  /** Escalas para escolher no relatório de descarga (armador: só as suas). */
  @RequirePermission('partner.portal')
  @Get('visits')
  visits(@Ctx() ctx: RequestContext): Promise<{ id: string; label: string }[]> {
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      const own = scope.profile === 'shipping_line' ? scope.companyId : null;
      const r = await db.query(
        `SELECT v.id, vs.name || ' · ' || COALESCE(v.voyage_in, v.voyage_out, '') || COALESCE(' · ' || to_char(COALESCE(v.ata, v.eta), 'DD/MM'), '') AS label
           FROM vessel_visits v JOIN vessels vs ON vs.id = v.vessel_id
          WHERE NOT v.no_client_access AND v.phase <> 'canceled' AND COALESCE(v.ata, v.eta) BETWEEN now() - interval '120 days' AND now() + interval '7 days'
            AND ($1::uuid IS NULL OR v.shipping_line_id = $1)
          ORDER BY COALESCE(v.ata, v.eta) DESC LIMIT 80`,
        [own],
      );
      return r.rows;
    });
  }

  /** Tabelas de apoio: portos (UN/LOCODE) e TRAs cadastrados. */
  @RequirePermission('partner.portal')
  @Get('support')
  support(@Ctx() ctx: RequestContext, @Query('q') q = ''): Promise<{ ports: { code: string; name: string; country: string }[]; tras: { id: string; name: string; cnpj: string | null; status: string }[] }> {
    const text = `%${String(q).trim().slice(0, 40).toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      requireScreen(scope, 'support');
      const ports = await db.query(
        `SELECT unlocode AS code, COALESCE(name_i18n ->> $2, name) AS name, country_code AS country FROM ports
          WHERE upper(unlocode) LIKE $1 OR upper(name) LIKE $1 ORDER BY country_code, unlocode LIMIT 300`,
        [text, ctx.locale],
      );
      const tras = await db.query(
        `SELECT id, COALESCE(trade_name, legal_name) AS name, cnpj, status FROM companies
          WHERE company_type = 'bonded_terminal' AND (upper(legal_name) LIKE $1 OR upper(COALESCE(trade_name, '')) LIKE $1 OR COALESCE(cnpj, '') LIKE $1) ORDER BY 2`,
        [text],
      );
      return { ports: ports.rows, tras: tras.rows };
    });
  }

  // -------------------------------------------------------------------
  // Vínculos (o cliente autoriza o despachante; a equipe gerencia todos)
  // -------------------------------------------------------------------
  @RequirePermission('partner.portal')
  @Get('links')
  links(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query('all') all?: string): Promise<CompanyLink[]> {
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      requireScreen(scope, 'links');
      const params: unknown[] = [];
      let cond = 'true';
      if (scope.profile !== 'staff') {
        params.push(scope.companyId);
        cond = '(l.grantor_company_id = $1 OR l.grantee_company_id = $1)';
      } else if (!s.permissions.includes('partner.manage')) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      const r = await db.query(
        `SELECT l.*, l.valid_from::text AS vf, l.valid_until::text AS vu, COALESCE(g.trade_name, g.legal_name) AS grantor_name, g.cnpj AS grantor_cnpj,
                COALESCE(e.trade_name, e.legal_name) AS grantee_name, e.cnpj AS grantee_cnpj, u.name AS created_by_name,
                (l.revoked_at IS NULL AND l.valid_from <= current_date AND (l.valid_until IS NULL OR l.valid_until >= current_date)) AS active
           FROM company_links l JOIN companies g ON g.id = l.grantor_company_id JOIN companies e ON e.id = l.grantee_company_id
           LEFT JOIN users u ON u.id = l.created_by
          WHERE ${cond} ${all === '1' ? '' : 'AND l.revoked_at IS NULL'}
          ORDER BY (l.revoked_at IS NULL) DESC, l.created_at DESC LIMIT 500`,
        params,
      );
      return r.rows.map((x) => ({
        id: x.id,
        kind: x.kind,
        grantor: { id: x.grantor_company_id, name: x.grantor_name, cnpj: x.grantor_cnpj },
        grantee: { id: x.grantee_company_id, name: x.grantee_name, cnpj: x.grantee_cnpj },
        validFrom: x.vf,
        validUntil: x.vu ?? null,
        notes: x.notes,
        active: x.active,
        revokedAt: iso(x.revoked_at),
        createdBy: x.created_by_name,
        createdAt: new Date(x.created_at).toISOString(),
      }));
    });
  }

  /** Empresas que podem receber o vínculo (despachantes; transportadoras para armador e TRA). */
  @RequirePermission('partner.portal')
  @Get('link-targets')
  linkTargets(@Ctx() ctx: RequestContext, @Query('kind') kindRaw = 'customs_broker', @Query('q') q = ''): Promise<{ id: string; name: string; cnpj: string | null }[]> {
    const kind = (LINK_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as (typeof LINK_KINDS)[number]) : 'customs_broker';
    const text = `%${String(q).trim().slice(0, 40).toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    return this.tdb.run(ctx, async (db) => {
      await resolveScope(db);
      const r = await db.query(
        `SELECT id, COALESCE(trade_name, legal_name) AS name, cnpj FROM companies
          WHERE company_type = $1 AND status = 'active' AND (upper(legal_name) LIKE $2 OR upper(COALESCE(trade_name, '')) LIKE $2 OR COALESCE(cnpj, '') LIKE $3)
          ORDER BY 2 LIMIT 50`,
        [GRANTEE_TYPE[kind], text, `%${String(q).replace(/\D/g, '') || '¤'}%`],
      );
      return r.rows;
    });
  }

  @RequirePermission('partner.portal')
  @Post('links')
  createLink(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown): Promise<{ id: string }> {
    const d = parse(linkBody, body);
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      let grantor = d.grantorId;
      if (scope.profile === 'staff') {
        if (!s.permissions.includes('partner.manage')) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
        if (!grantor) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { grantorId: 'validation.required' });
      } else {
        // a própria empresa autoriza, no tipo de vínculo do seu perfil
        if (!s.permissions.includes('partner.links') || GRANTOR_TYPE[d.kind] !== scope.company?.type) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
        grantor = scope.companyId!;
      }
      const types = await db.query(`SELECT id, company_type, status FROM companies WHERE id = ANY($1::uuid[])`, [[grantor, d.granteeId]]);
      const g = types.rows.find((x) => x.id === grantor);
      const e = types.rows.find((x) => x.id === d.granteeId);
      if (!g || g.company_type !== GRANTOR_TYPE[d.kind]) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { grantorId: 'external.links.badGrantor' });
      if (!e || e.company_type !== GRANTEE_TYPE[d.kind] || e.status !== 'active') throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { granteeId: 'external.links.badGrantee' });
      const from = d.validFrom ?? new Date().toISOString().slice(0, 10);
      if (d.validUntil && d.validUntil < from) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { validUntil: 'external.links.badPeriod' });
      try {
        const r = await db.query(
          `INSERT INTO company_links (tenant_id, kind, grantor_company_id, grantee_company_id, valid_from, valid_until, notes, created_by)
           VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [d.kind, grantor, d.granteeId, from, d.validUntil ?? null, d.notes || null, ctx.userId],
        );
        return { id: r.rows[0].id };
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new AppError('external.links.exists', HttpStatus.CONFLICT);
        throw err;
      }
    });
  }

  @RequirePermission('partner.portal')
  @Post('links/:id/revoke')
  revokeLink(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string): Promise<{ ok: true }> {
    return this.tdb.run(ctx, async (db) => {
      const scope = await resolveScope(db);
      const l = (await db.query(`SELECT grantor_company_id, revoked_at FROM company_links WHERE id = $1`, [id])).rows[0];
      if (!l) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      const mine = scope.profile !== 'staff' && l.grantor_company_id === scope.companyId && s.permissions.includes('partner.links');
      const staff = scope.profile === 'staff' && s.permissions.includes('partner.manage');
      if (!mine && !staff) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      if (!l.revoked_at) await db.query(`UPDATE company_links SET revoked_at = now(), revoked_by = $2 WHERE id = $1`, [id, ctx.userId]);
      return { ok: true };
    });
  }
}

export type { Scope };

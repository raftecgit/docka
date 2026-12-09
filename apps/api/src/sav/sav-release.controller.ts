import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  AVERBACAO_STATUSES,
  DOC_FLAGS,
  FLAGS_OF_KIND,
  REGISTRATION_DOC_TYPES,
  REGISTRATION_KINDS,
  REGISTRATION_STATUSES,
  averbacaoSchema,
  registrationSchema,
  type AverbacaoRequest,
  type DocFlag,
  type Registration,
  type RegistrationKind,
} from '@docka/shared';
import type { PoolClient } from 'pg';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { actor, ownedBy } from './actor';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const like = (q: string) => `%${q.toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

const regList = z.object({
  status: z.enum([...REGISTRATION_STATUSES, 'open', 'all'] as [string, ...string[]]).optional().default('open'),
  kind: z.enum(REGISTRATION_KINDS).optional().or(z.literal('').transform(() => undefined)),
  q: z.string().trim().max(60).optional().default(''),
  page: z.coerce.number().int().min(1).optional().default(1),
});
const flagsBody = z.object({
  flags: z.record(z.enum(DOC_FLAGS), z.enum(['ok', 'nok']).nullable()),
  notes: z.string().trim().max(300).optional().nullable(),
});
const avList = z.object({
  status: z.enum([...AVERBACAO_STATUSES, 'open', 'all'] as [string, ...string[]]).optional().default('open'),
  q: z.string().trim().max(60).optional().default(''),
  page: z.coerce.number().int().min(1).optional().default(1),
});
const decideBody = z.object({
  decision: z.enum(['approved', 'denied', 'divergent']),
  notes: z.string().trim().max(300).optional().nullable(),
  transportReleased: z.boolean().default(true),
});

/**
 * Registro eletrônico (transportadora) e averbação (despachante; PCI também pela transportadora),
 * com a liberação documental feita pelo terminal (permissão sav.release).
 */
@Controller('sav')
export class SavReleaseController {
  constructor(private readonly tdb: TenantDb) {}

  // -------------------------------------------------------------------
  // Registro eletrônico
  // -------------------------------------------------------------------
  @RequirePermission('sav.registration')
  @Get('registration-options')
  registrationOptions(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      if (a.companyType !== 'trucking') throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      const vehicles = await db.query(`SELECT id, plate FROM vehicles WHERE company_id = $1 AND status = 'active' ORDER BY plate`, [a.companyId]);
      const trailers = await db.query(`SELECT id, plate FROM trailers WHERE company_id = $1 AND status = 'active' ORDER BY plate`, [a.companyId]);
      const drivers = await db.query(
        `SELECT d.id, d.full_name AS name, d.cpf, d.cnh_number, d.cnh_expires_on::text AS cnh_expires FROM drivers d
          WHERE d.deleted_at IS NULL AND d.status = 'active' AND EXISTS (SELECT 1 FROM driver_companies dc WHERE dc.driver_id = d.id AND dc.company_id = $1
                AND (dc.valid_to IS NULL OR dc.valid_to >= current_date))
          ORDER BY 2`,
        [a.companyId],
      );
      return { vehicles: vehicles.rows, trailers: trailers.rows, drivers: drivers.rows };
    });
  }

  /** Procura o documento no terminal (para o formulário mostrar dono, contêineres e situação). */
  @RequirePermission('sav.registration')
  @Get('lookup-document')
  lookup(@Ctx() ctx: RequestContext, @Query('type') type = '', @Query('number') number = '') {
    return this.tdb.run(ctx, async (db) => {
      const d = await this.findDoc(db, type.toUpperCase(), number.toUpperCase());
      if (!d) throw new AppError('sav.errors.docNotFound', HttpStatus.NOT_FOUND);
      return d;
    });
  }

  @RequirePermission('sav.registration')
  @Get('registrations')
  listRegistrations(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() raw: unknown): Promise<{ total: number; items: Registration[] }> {
    const f = parse(regList, raw);
    return this.tdb.run(ctx, async (db) => this.listRegs(db, f, s));
  }

  /** A fila da liberação documental (terminal). */
  @RequirePermission('sav.release')
  @Get('release/registrations')
  releaseQueue(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() raw: unknown): Promise<{ total: number; items: Registration[] }> {
    const f = parse(regList, raw);
    return this.tdb.run(ctx, async (db) => this.listRegs(db, f, s));
  }

  private async listRegs(db: PoolClient, f: z.infer<typeof regList>, s: Session) {
    const a = await actor(db);
    if (!a.staff && a.companyType !== 'trucking') throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    if (a.staff && !s.permissions.includes('sav.release')) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    const params: unknown[] = [];
    const conds = [ownedBy(a, ['r.carrier_company_id'], params)];
    if (f.status === 'open') conds.push(`r.status IN ('pending','released','scheduled')`);
    else if (f.status !== 'all') conds.push(`r.status = $${params.push(f.status)}`);
    if (f.kind) conds.push(`r.kind = $${params.push(f.kind)}`);
    if (f.q) {
      const p = `$${params.push(like(f.q))}`;
      conds.push(`(r.number LIKE ${p} OR r.doc_number LIKE ${p} OR array_to_string(r.container_numbers, ' ') LIKE ${p}
                   OR EXISTS (SELECT 1 FROM vehicles v WHERE v.id = r.vehicle_id AND v.plate LIKE ${p}))`);
    }
    const total = (await db.query(`SELECT count(*)::int AS n FROM electronic_registrations r WHERE ${conds.join(' AND ')}`, params)).rows[0].n;
    params.push((f.page - 1) * 50);
    const ids = await db.query(
      `SELECT r.id FROM electronic_registrations r WHERE ${conds.join(' AND ')}
        ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 50 OFFSET $${params.length}`,
      params,
    );
    return { total, items: await this.loadRegs(db, ids.rows.map((x) => x.id)) };
  }

  @RequirePermission('sav.registration')
  @Get('registrations/:id')
  getRegistration(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<Registration> {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const params: unknown[] = [id];
      if (!(await db.query(`SELECT 1 FROM electronic_registrations r WHERE r.id = $1 AND ${ownedBy(a, ['r.carrier_company_id'], params)}`, params)).rowCount)
        throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      return (await this.loadRegs(db, [id]))[0];
    });
  }

  @RequirePermission('sav.registration')
  @Post('registrations')
  createRegistration(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<Registration> {
    const d = parse(registrationSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      if (a.companyType !== 'trucking') throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      const fields: Record<string, string> = {};
      if (!REGISTRATION_DOC_TYPES[d.kind].includes(d.docType)) fields.docType = 'sav.errors.docType';
      const doc = await this.findDoc(db, d.docType, d.docNumber);
      if (!doc) fields.docNumber = 'sav.errors.docNotFound';
      const containerKind = d.kind !== 'breakbulk_import';
      if (containerKind && !d.containers.length) fields.containers = 'sav.errors.noContainers';
      if (d.containers.length === 2 && d.truckConfig !== 'bug2') fields.truckConfig = 'sav.errors.twoNeedsBug2';
      if (doc) d.containers.forEach((c, i) => !doc.containers.includes(c.number) && (fields[`containers.${i}.number`] = 'sav.errors.containerNotInDoc'));
      const v = (await db.query(`SELECT company_id, status FROM vehicles WHERE id = $1`, [d.vehicleId])).rows[0];
      if (!v || v.company_id !== a.companyId) fields.vehicleId = 'catalog.invalidRef';
      else if (v.status !== 'active') fields.vehicleId = 'sav.errors.vehicleBlocked';
      if (d.trailerId) {
        const t = (await db.query(`SELECT company_id FROM trailers WHERE id = $1`, [d.trailerId])).rows[0];
        if (!t || t.company_id !== a.companyId) fields.trailerId = 'catalog.invalidRef';
      }
      const drv = (
        await db.query(
          `SELECT d.status, d.cnh_expires_on, EXISTS (SELECT 1 FROM driver_companies dc WHERE dc.driver_id = d.id AND dc.company_id = $2 AND (dc.valid_to IS NULL OR dc.valid_to >= current_date)) AS linked
             FROM drivers d WHERE d.id = $1 AND d.deleted_at IS NULL`,
          [d.driverId, a.companyId],
        )
      ).rows[0];
      if (!drv || !drv.linked) fields.driverId = 'catalog.invalidRef';
      else if (drv.cnh_expires_on && new Date(drv.cnh_expires_on) < new Date(new Date().toISOString().slice(0, 10))) fields.driverId = 'sav.errors.cnhExpired';
      // o mesmo contêiner não pode estar em dois registros vivos
      if (d.containers.length) {
        const dup = await db.query(
          `SELECT number, unnest(container_numbers) AS c FROM electronic_registrations WHERE status IN ('pending','released','scheduled') AND container_numbers && $1::text[]`,
          [d.containers.map((c) => c.number)],
        );
        d.containers.forEach((c, i) => {
          const hit = dup.rows.find((x) => x.c === c.number);
          if (hit) fields[`containers.${i}.number`] = 'sav.errors.alreadyRegistered';
        });
      }
      if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
      const lots = d.lotIds.length ? d.lotIds : d.kind === 'breakbulk_import' ? doc!.lots.map((l) => l.id) : [];
      const r = await db.query(
        `INSERT INTO electronic_registrations (tenant_id, facility_id, number, kind, carrier_company_id, customs_document_id, doc_type, doc_number, vehicle_id, trailer_id,
            truck_config, driver_id, ctrc_number, ctrc_date, ctrc_series, ctrc_type, transport_nf, containers, container_numbers, lot_ids, express_loading, notes, extra, created_by)
         VALUES (current_setting('app.tenant_id')::uuid, $1, next_sav_number('RE'), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
         RETURNING id`,
        [d.facilityId, d.kind, a.companyId, doc!.id, d.docType, d.docNumber, d.vehicleId, d.trailerId, d.truckConfig, d.driverId, d.ctrcNumber, d.ctrcDate,
         d.ctrcSeries, d.ctrcType, d.transportNf ? JSON.stringify(d.transportNf) : null, JSON.stringify(d.containers), d.containers.map((c) => c.number), lots,
         d.expressLoading, d.notes, JSON.stringify(d.extra ?? {}), a.userId],
      );
      return (await this.loadRegs(db, [r.rows[0].id]))[0];
    });
  }

  @RequirePermission('sav.registration')
  @Post('registrations/:id/cancel')
  cancelRegistration(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<Registration> {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const params: unknown[] = [id];
      const r = await db.query(
        `UPDATE electronic_registrations r SET status = 'cancelled' WHERE r.id = $1 AND r.status IN ('pending','released')
            AND ${ownedBy(a, ['r.carrier_company_id'], params)} RETURNING id`,
        params,
      );
      if (!r.rowCount) throw new AppError('sav.errors.regLocked', HttpStatus.CONFLICT);
      return (await this.loadRegs(db, [id]))[0];
    });
  }

  /** Liberação documental: o terminal marca cada documento OK/NOK; com todos OK, fica liberado para agendar. */
  @RequirePermission('sav.release')
  @Post('release/registrations/:id/flags')
  setFlags(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<Registration> {
    const b = parse(flagsBody, body);
    return this.tdb.run(ctx, async (db) => {
      const cur = (await db.query(`SELECT * FROM electronic_registrations WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!cur) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      if (!['pending', 'released', 'scheduled'].includes(cur.status)) throw new AppError('sav.errors.regLocked', HttpStatus.CONFLICT);
      const required = FLAGS_OF_KIND[cur.kind as RegistrationKind];
      const flags: Record<string, string> = { ...cur.flags };
      for (const [k, v] of Object.entries(b.flags)) {
        if (!required.includes(k as DocFlag)) continue;
        if (v) flags[k] = v;
        else delete flags[k];
      }
      const allOk = required.every((k) => flags[k] === 'ok');
      // agendado e um documento virou NOK: continua agendado, mas o agendamento volta a esperar liberação
      const status = cur.status === 'scheduled' ? 'scheduled' : allOk ? 'released' : 'pending';
      await db.query(
        `UPDATE electronic_registrations SET flags = $2, flag_notes = COALESCE($3, flag_notes), status = $4,
                released_at = CASE WHEN $5 THEN COALESCE(released_at, now()) ELSE NULL END, released_by = CASE WHEN $5 THEN $6::uuid ELSE NULL END
          WHERE id = $1`,
        [id, JSON.stringify(flags), b.notes ?? null, status, allOk, ctx.userId],
      );
      if (cur.appointment_id) {
        await db.query(
          `UPDATE appointments SET status = CASE WHEN $2 AND status = 'pending_release' THEN 'confirmed' WHEN NOT $2 AND status = 'confirmed' THEN 'pending_release' ELSE status END
            WHERE id = $1`,
          [cur.appointment_id, allOk],
        );
      }
      return (await this.loadRegs(db, [id]))[0];
    });
  }

  private async findDoc(db: PoolClient, type: string, number: string) {
    const d = (
      await db.query(
        `SELECT d.id, d.doc_type, d.number, d.cleared_at, d.presence_at, d.averbacao_at, COALESCE(c.trade_name, c.legal_name, d.consignee_name) AS client,
                vs.name || ' · ' || COALESCE(v.voyage_in, '') AS vessel
           FROM customs_documents d LEFT JOIN companies c ON c.id = d.consignee_company_id
           LEFT JOIN vessel_visits v ON v.id = d.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
          WHERE d.doc_type = $1 AND d.number = $2 AND d.cancelled_at IS NULL`,
        [type, number],
      )
    ).rows[0];
    if (!d) return null;
    // contêineres do documento e, se ele tem um pai (DI → BL), os do pai
    const units = await db.query(
      `SELECT u.container_number, l.id AS lot_id, l.lot_number, l.description FROM customs_document_units u LEFT JOIN cargo_lots l ON l.id = u.cargo_lot_id
        WHERE u.document_id = $1 OR u.document_id = (SELECT parent_id FROM customs_documents WHERE id = $1)`,
      [d.id],
    );
    return {
      id: d.id as string,
      type: d.doc_type as string,
      number: d.number as string,
      client: d.client as string | null,
      vessel: d.vessel as string | null,
      cleared: !!d.cleared_at,
      presence: !!d.presence_at,
      averbacao: !!d.averbacao_at,
      containers: [...new Set(units.rows.map((u) => u.container_number).filter(Boolean))] as string[],
      lots: units.rows.filter((u) => u.lot_id).map((u) => ({ id: u.lot_id as string, number: u.lot_number as string, description: u.description as string | null })),
    };
  }

  private async loadRegs(db: PoolClient, ids: string[]): Promise<Registration[]> {
    if (!ids.length) return [];
    const r = await db.query(
      `SELECT r.*, r.ctrc_date::text AS ctrc_text, COALESCE(c.trade_name, c.legal_name) AS carrier_name, ve.plate AS v_plate, tr.plate AS t_plate,
              dr.full_name AS d_name, dr.cpf AS d_cpf, COALESCE(oc.trade_name, oc.legal_name, d.consignee_name) AS client, d.cleared_at,
              a.reference AS a_ref, a.status AS a_status, tv.gate_in_at, tv.gate_out_at
         FROM electronic_registrations r JOIN companies c ON c.id = r.carrier_company_id
         LEFT JOIN vehicles ve ON ve.id = r.vehicle_id LEFT JOIN trailers tr ON tr.id = r.trailer_id LEFT JOIN drivers dr ON dr.id = r.driver_id
         LEFT JOIN customs_documents d ON d.id = r.customs_document_id LEFT JOIN companies oc ON oc.id = d.consignee_company_id
         LEFT JOIN appointments a ON a.id = r.appointment_id
         LEFT JOIN LATERAL (SELECT gate_in_at, gate_out_at FROM truck_visits t WHERE t.appointment_id = a.id ORDER BY t.created_at DESC LIMIT 1) tv ON true
        WHERE r.id = ANY($1::uuid[])`,
      [ids],
    );
    const nums = r.rows.flatMap((x) => x.container_numbers);
    const inYard = new Set(
      nums.length ? (await db.query(`SELECT container_number FROM yard_inventory WHERE container_number = ANY($1::text[]) AND departed_at IS NULL`, [nums])).rows.map((x) => x.container_number) : [],
    );
    const lotIds = r.rows.flatMap((x) => x.lot_ids);
    const lots = lotIds.length ? (await db.query(`SELECT id, lot_number, description FROM cargo_lots WHERE id = ANY($1::uuid[])`, [lotIds])).rows : [];
    const byId = new Map(r.rows.map((x) => [x.id, x]));
    return ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((x) => {
        // caminhão entre os gates / saiu: vem da visita, não precisa gravar
        const status = x.status === 'scheduled' && x.gate_out_at ? 'done' : x.status === 'scheduled' && x.gate_in_at ? 'in_gate' : x.status;
        return {
          id: x.id,
          number: x.number,
          kind: x.kind,
          status,
          carrier: { id: x.carrier_company_id, name: x.carrier_name },
          document: { id: x.customs_document_id, type: x.doc_type, number: x.doc_number, client: x.client, cleared: !!x.cleared_at },
          vehicle: x.vehicle_id ? { id: x.vehicle_id, plate: x.v_plate } : null,
          trailer: x.trailer_id ? { id: x.trailer_id, plate: x.t_plate } : null,
          truckConfig: x.truck_config,
          driver: x.driver_id ? { id: x.driver_id, name: x.d_name, cpf: x.d_cpf } : null,
          ctrc: { number: x.ctrc_number, date: x.ctrc_text, series: x.ctrc_series, type: x.ctrc_type },
          transportNf: x.transport_nf,
          containers: (x.containers as { number: string; seals: { code: string; type: string | null }[] }[]).map((c) => ({ ...c, inYard: inYard.has(c.number) })),
          lots: lots.filter((l) => x.lot_ids.includes(l.id)).map((l) => ({ id: l.id, number: l.lot_number, description: l.description })),
          expressLoading: x.express_loading,
          notes: x.notes,
          extra: x.extra,
          flags: x.flags,
          requiredFlags: [...FLAGS_OF_KIND[x.kind as RegistrationKind]],
          flagNotes: x.flag_notes,
          appointment: x.appointment_id ? { id: x.appointment_id, reference: x.a_ref, status: x.a_status } : null,
          createdAt: new Date(x.created_at).toISOString(),
          releasedAt: iso(x.released_at),
        } as Registration;
      });
  }

  // -------------------------------------------------------------------
  // Averbação
  // -------------------------------------------------------------------
  @RequirePermission('sav.averbacao')
  @Get('averbacoes')
  listAverbacoes(@Ctx() ctx: RequestContext, @Query() raw: unknown): Promise<{ total: number; items: AverbacaoRequest[] }> {
    const f = parse(avList, raw);
    return this.tdb.run(ctx, async (db) => this.listAv(db, f, false));
  }

  @RequirePermission('sav.release')
  @Get('release/averbacoes')
  averbacaoQueue(@Ctx() ctx: RequestContext, @Query() raw: unknown): Promise<{ total: number; items: AverbacaoRequest[] }> {
    const f = parse(avList, raw);
    return this.tdb.run(ctx, async (db) => this.listAv(db, f, true));
  }

  private async listAv(db: PoolClient, f: z.infer<typeof avList>, queue: boolean) {
    const a = await actor(db);
    if (queue && !a.staff) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    const params: unknown[] = [];
    const conds = [queue ? 'true' : ownedBy(a, ['x.requester_company_id'], params)];
    if (f.status === 'open') conds.push(`x.status IN ('requested','divergent')`);
    else if (f.status !== 'all') conds.push(`x.status = $${params.push(f.status)}`);
    if (f.q) {
      const p = `$${params.push(like(f.q))}`;
      conds.push(`(x.number LIKE ${p} OR x.doc_number LIKE ${p} OR upper(x.importer_name) LIKE ${p} OR x.importer_cnpj LIKE ${p} OR array_to_string(x.containers, ' ') LIKE ${p})`);
    }
    const total = (await db.query(`SELECT count(*)::int AS n FROM averbacao_requests x WHERE ${conds.join(' AND ')}`, params)).rows[0].n;
    params.push((f.page - 1) * 50);
    const ids = await db.query(`SELECT x.id FROM averbacao_requests x WHERE ${conds.join(' AND ')} ORDER BY x.created_at DESC LIMIT 50 OFFSET $${params.length}`, params);
    return { total, items: await this.loadAv(db, ids.rows.map((x) => x.id)) };
  }

  @RequirePermission('sav.averbacao')
  @Post('averbacoes')
  requestAverbacao(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AverbacaoRequest> {
    const d = parse(averbacaoSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      if (a.staff) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      // transportadora só pede averbação de PCI
      if (a.companyType === 'trucking' && d.kind !== 'pci') throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { kind: 'sav.errors.carrierOnlyPci' });
      if (!['customs_broker', 'trucking'].includes(a.companyType ?? '')) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      if (d.vesselVisitId && !(await db.query(`SELECT 1 FROM vessel_visits WHERE id = $1`, [d.vesselVisitId])).rowCount)
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vesselVisitId: 'catalog.invalidRef' });
      // PCI: os contêineres vêm dos CEs informados
      let containers = d.containers;
      if (d.kind === 'pci') {
        const ces = await db.query(
          `SELECT d.number, array_remove(array_agg(DISTINCT u.container_number), NULL) AS ctrs FROM customs_documents d LEFT JOIN customs_document_units u ON u.document_id = d.id
            WHERE d.doc_type IN ('CE','BL','HBL') AND d.number = ANY($1::text[]) AND d.cancelled_at IS NULL GROUP BY d.number`,
          [d.ceNumbers],
        );
        const found = new Set(ces.rows.map((x) => x.number));
        const fields: Record<string, string> = {};
        d.ceNumbers.forEach((n, i) => !found.has(n) && (fields[`ceNumbers.${i}`] = 'sav.errors.ceNotFound'));
        if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
        containers = [...new Set([...containers, ...ces.rows.flatMap((x) => x.ctrs)])];
      }
      try {
        const r = await db.query(
          `INSERT INTO averbacao_requests (tenant_id, facility_id, number, kind, requester_company_id, requester_user_id, presence_ref, vessel_visit_id, importer_cnpj,
              importer_name, doc_type, doc_number, trading, agent_cnpj, reference, cleared_on, icms_linked, mode, carrier_cnpj, ce_numbers, containers, notes)
           VALUES (current_setting('app.tenant_id')::uuid, $1, next_sav_number('AV'), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
           RETURNING id`,
          [d.facilityId, d.kind, a.companyId, a.userId, d.presenceRef, d.vesselVisitId ?? null, d.importerCnpj, d.importerName, d.docType, d.docNumber, d.trading,
           d.agentCnpj ?? null, d.reference, d.clearedOn, d.icmsLinked, d.mode, d.carrierCnpj ?? (a.companyType === 'trucking' ? a.companyCnpj : null), d.ceNumbers,
           containers, d.notes],
        );
        return (await this.loadAv(db, [r.rows[0].id]))[0];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new AppError('errors.validation', HttpStatus.CONFLICT, { docNumber: 'sav.errors.averbacaoExists' });
        throw e;
      }
    });
  }

  @RequirePermission('sav.averbacao')
  @Post('averbacoes/:id/cancel')
  cancelAverbacao(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<AverbacaoRequest> {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const params: unknown[] = [id];
      const r = await db.query(
        `UPDATE averbacao_requests x SET status = 'cancelled' WHERE x.id = $1 AND x.status IN ('requested','divergent')
            AND ${ownedBy(a, ['x.requester_company_id'], params)} RETURNING id`,
        params,
      );
      if (!r.rowCount) throw new AppError('sav.errors.averbacaoLocked', HttpStatus.CONFLICT);
      return (await this.loadAv(db, [id]))[0];
    });
  }

  /**
   * Decidir a averbação. Aprovar grava (ou cria) o documento aduaneiro com a averbação e o
   * desembaraço, liga os contêineres e libera para a transportadora.
   */
  @RequirePermission('sav.release')
  @Post('release/averbacoes/:id/decide')
  decide(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<AverbacaoRequest> {
    const b = parse(decideBody, body);
    return this.tdb.run(ctx, async (db) => {
      const x = (await db.query(`SELECT x.*, c.company_type AS req_type FROM averbacao_requests x JOIN companies c ON c.id = x.requester_company_id WHERE x.id = $1 FOR UPDATE`, [id])).rows[0];
      if (!x) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      if (!['requested', 'divergent'].includes(x.status)) throw new AppError('sav.errors.averbacaoLocked', HttpStatus.CONFLICT);
      if (b.decision !== 'approved' && !b.notes) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { notes: 'sav.errors.reasonRequired' });
      let docId: string | null = null;
      if (b.decision === 'approved') {
        const owner = (await db.query(`SELECT id FROM companies WHERE company_type = 'cargo_owner' AND cnpj = $1 LIMIT 1`, [x.importer_cnpj])).rows[0]?.id ?? null;
        const broker = x.req_type === 'customs_broker' ? x.requester_company_id : null;
        const direction = x.kind === 'cabotage' ? 'cabotage' : 'import';
        docId = (
          await db.query(
            `INSERT INTO customs_documents (tenant_id, facility_id, doc_type, number, direction, consignee_company_id, consignee_cnpj, consignee_name, broker_company_id,
                vessel_visit_id, presence_ref, averbacao_at, cleared_at, created_by)
             VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11::date + time '12:00', $12)
             ON CONFLICT (tenant_id, doc_type, number) DO UPDATE SET averbacao_at = COALESCE(customs_documents.averbacao_at, now()),
                cleared_at = COALESCE(customs_documents.cleared_at, EXCLUDED.cleared_at), broker_company_id = COALESCE(customs_documents.broker_company_id, EXCLUDED.broker_company_id),
                presence_ref = COALESCE(customs_documents.presence_ref, EXCLUDED.presence_ref)
             RETURNING id`,
            [x.facility_id, x.doc_type === 'CE' ? 'CE' : x.doc_type, x.doc_number, direction, owner, owner ? null : x.importer_cnpj, owner ? null : x.importer_name, broker,
             x.vessel_visit_id, x.presence_ref, x.cleared_on, ctx.userId],
          )
        ).rows[0].id;
        if (x.containers.length) {
          await db.query(
            `INSERT INTO customs_document_units (tenant_id, document_id, container_number)
             SELECT current_setting('app.tenant_id')::uuid, $1, c FROM unnest($2::text[]) c
             ON CONFLICT (document_id, container_number) WHERE container_number IS NOT NULL DO NOTHING`,
            [docId, x.containers],
          );
        }
        await db.query(
          `INSERT INTO customs_document_events (tenant_id, document_id, event, at, notes, user_id) VALUES (current_setting('app.tenant_id')::uuid, $1, 'averbacao', now(), $2, $3)`,
          [docId, `${x.number}${b.notes ? `: ${b.notes}` : ''}`, ctx.userId],
        );
      }
      await db.query(
        `UPDATE averbacao_requests SET status = $2, decision_notes = $3, decided_at = now(), decided_by = $4, transport_released = $5, customs_document_id = COALESCE($6, customs_document_id)
          WHERE id = $1`,
        [id, b.decision, b.notes ?? null, ctx.userId, b.decision === 'approved' && b.transportReleased, docId],
      );
      return (await this.loadAv(db, [id]))[0];
    });
  }

  private async loadAv(db: PoolClient, ids: string[]): Promise<AverbacaoRequest[]> {
    if (!ids.length) return [];
    const r = await db.query(
      `SELECT x.*, x.cleared_on::text AS cleared_text, COALESCE(c.trade_name, c.legal_name) AS req_name, c.company_type AS req_type,
              vs.name || ' · ' || COALESCE(v.voyage_in, '') AS vessel, u.name AS decided_name
         FROM averbacao_requests x JOIN companies c ON c.id = x.requester_company_id
         LEFT JOIN vessel_visits v ON v.id = x.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
         LEFT JOIN users u ON u.id = x.decided_by
        WHERE x.id = ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(r.rows.map((x) => [x.id, x]));
    return ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((x) => ({
        id: x.id,
        number: x.number,
        kind: x.kind,
        status: x.status,
        requester: { id: x.requester_company_id, name: x.req_name, type: x.req_type },
        presenceRef: x.presence_ref,
        vessel: x.vessel,
        importer: { cnpj: x.importer_cnpj, name: x.importer_name },
        docType: x.doc_type,
        docNumber: x.doc_number,
        trading: x.trading,
        agentCnpj: x.agent_cnpj,
        reference: x.reference,
        clearedOn: x.cleared_text,
        icmsLinked: x.icms_linked,
        mode: x.mode,
        carrierCnpj: x.carrier_cnpj,
        ceNumbers: x.ce_numbers,
        containers: x.containers,
        notes: x.notes,
        decisionNotes: x.decision_notes,
        decidedAt: iso(x.decided_at),
        decidedBy: x.decided_name,
        transportReleased: x.transport_released,
        createdAt: new Date(x.created_at).toISOString(),
      }));
  }
}

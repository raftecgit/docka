import { Body, Controller, Delete, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { freightReleaseSchema, inspectorSchema, jointSchema, railBookingSchema, railVoyageSchema } from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { containerVisible, Params, requireScreen, resolveScope, type Scope } from './scope';

const notFound = () => new AppError('errors.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: notFound });
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const day = (v: unknown) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;

/**
 * Cadastros da fase 5 no portal externo:
 *  - armador: viagens joint e desbloqueio de frete dos seus contêineres;
 *  - operador logístico: viagens ferroviárias (ficam como trens planejados na Ferrovia do terminal) e
 *    o agendamento dos contêineres nos vagões;
 *  - TRA: conferentes (a equipe do terminal vê os de todos os TRAs).
 */
@Controller('external/ops')
export class PartnerOpsController {
  constructor(private readonly tdb: TenantDb) {}

  private async scope(db: PoolClient, screen: Parameters<typeof requireScreen>[1]): Promise<Scope> {
    const s = await resolveScope(db);
    requireScreen(s, screen);
    return s;
  }

  // ---------------- armador: viagens joint
  @RequirePermission('line.ops')
  @Get('joints')
  joints(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'joints');
      const mine = await db.query(
        `SELECT j.id, j.joint_voyage, j.created_at, v.id AS visit_id, vs.name AS vessel, COALESCE(v.voyage_out, v.voyage_in) AS voyage,
                COALESCE(ln.trade_name, ln.legal_name) AS operator, v.eta, v.etd, v.atd
           FROM vessel_visit_joints j JOIN vessel_visits v ON v.id = j.vessel_visit_id JOIN vessels vs ON vs.id = v.vessel_id
           LEFT JOIN companies ln ON ln.id = v.shipping_line_id
          WHERE j.line_company_id = $1 ORDER BY COALESCE(v.eta, v.created_at) DESC LIMIT 200`,
        [s.companyId],
      );
      const visits = await db.query(
        `SELECT v.id, vs.name || ' · ' || COALESCE(v.voyage_out, v.voyage_in, '') || COALESCE(' · ' || COALESCE(ln.trade_name, ln.legal_name), '')
                || COALESCE(' · ' || to_char(v.eta, 'DD/MM'), '') AS label
           FROM vessel_visits v JOIN vessels vs ON vs.id = v.vessel_id LEFT JOIN companies ln ON ln.id = v.shipping_line_id
          WHERE NOT v.no_client_access AND v.phase <> 'canceled' AND v.atd IS NULL AND v.shipping_line_id IS DISTINCT FROM $1
            AND NOT EXISTS (SELECT 1 FROM vessel_visit_joints j WHERE j.vessel_visit_id = v.id AND j.line_company_id = $1)
          ORDER BY v.eta NULLS LAST LIMIT 80`,
        [s.companyId],
      );
      return {
        items: mine.rows.map((r) => ({
          id: r.id, jointVoyage: r.joint_voyage, createdAt: iso(r.created_at),
          visit: { id: r.visit_id, vessel: r.vessel, voyage: r.voyage, operator: r.operator, eta: iso(r.eta), etd: iso(r.etd), departed: !!r.atd },
        })),
        visits: visits.rows,
      };
    });
  }

  @RequirePermission('line.ops')
  @Post('joints')
  addJoint(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(jointSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'joints');
      const v = (await db.query(`SELECT shipping_line_id, atd FROM vessel_visits WHERE id = $1 AND NOT no_client_access`, [input.vesselVisitId])).rows[0];
      if (!v) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vesselVisitId: 'catalog.invalidRef' });
      if (v.shipping_line_id === s.companyId) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vesselVisitId: 'partners.errors.ownVessel' });
      if (v.atd) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vesselVisitId: 'partners.errors.departed' });
      const r = await db.query(
        `INSERT INTO vessel_visit_joints (tenant_id, vessel_visit_id, line_company_id, joint_voyage, created_by)
         VALUES (${TENANT}, $1, $2, $3, ${USER}) ON CONFLICT (vessel_visit_id, line_company_id) DO NOTHING RETURNING id`,
        [input.vesselVisitId, s.companyId, input.jointVoyage.toUpperCase()],
      );
      if (!r.rowCount) throw new AppError('partners.errors.jointExists', HttpStatus.CONFLICT, { vesselVisitId: 'partners.errors.jointExists' });
      return { id: r.rows[0].id };
    });
  }

  @RequirePermission('line.ops')
  @Delete('joints/:id')
  removeJoint(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'joints');
      const r = await db.query(`DELETE FROM vessel_visit_joints WHERE id = $1 AND line_company_id = $2`, [id, s.companyId]);
      if (!r.rowCount) throw notFound();
      return { ok: true };
    });
  }

  // ---------------- armador: desbloqueio de unidades com pendência de frete
  @RequirePermission('line.ops')
  @Get('freight-holds')
  freightHolds(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const q = parse(z.object({ q: z.string().trim().max(30).optional().default(''), visit: z.string().uuid().optional().or(z.literal('').transform(() => undefined)) }), query);
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'freightHolds');
      const p = new Params();
      const conds = [`h.hold_type = 'shipping_line'`, `(h.active OR h.released_at >= now() - interval '30 days')`, containerVisible(s, p)];
      if (q.q) conds.push(`h.container_number LIKE ${p.add(`%${q.q.toUpperCase().replace(/[\\%_]/g, '')}%`)}`);
      if (q.visit) conds.push(`y.vessel_visit_id = ${p.add(q.visit)}::uuid`);
      const r = await db.query(
        `SELECT h.id, h.container_number, h.bl_number, h.active, h.applied_at, h.released_at, h.release_notes, u.name AS released_by,
                vs.name AS vessel, COALESCE(v.voyage_in, v.voyage_out) AS voyage, y.iso_type, y.arrived_at
           FROM cargo_holds h
           JOIN LATERAL (SELECT * FROM yard_inventory y0 WHERE y0.tenant_id = h.tenant_id AND y0.container_number = h.container_number
                          ORDER BY y0.departed_at IS NULL DESC, y0.arrived_at DESC LIMIT 1) y ON true
           LEFT JOIN vessel_visits v ON v.id = y.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
           LEFT JOIN users u ON u.id = h.released_by
          WHERE ${conds.join(' AND ')} ORDER BY h.active DESC, h.applied_at DESC LIMIT 300`,
        p.values,
      );
      return r.rows.map((x) => ({
        id: x.id, container: x.container_number, bl: x.bl_number, active: x.active, appliedAt: iso(x.applied_at), releasedAt: iso(x.released_at),
        releaseNotes: x.release_notes, releasedBy: x.released_by, vessel: x.vessel, voyage: x.voyage, isoType: x.iso_type, arrivedAt: iso(x.arrived_at),
      }));
    });
  }

  @RequirePermission('line.ops')
  @Post('freight-holds/:id/release')
  release(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown) {
    const input = parse(freightReleaseSchema, body ?? {});
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'freightHolds');
      const p = new Params();
      const hid = p.add(id);
      const r = await db.query(
        `SELECT h.id, h.active FROM cargo_holds h
           JOIN LATERAL (SELECT * FROM yard_inventory y0 WHERE y0.tenant_id = h.tenant_id AND y0.container_number = h.container_number
                          ORDER BY y0.departed_at IS NULL DESC, y0.arrived_at DESC LIMIT 1) y ON true
          WHERE h.id = ${hid} AND h.hold_type = 'shipping_line' AND ${containerVisible(s, p)} FOR UPDATE OF h`,
        p.values,
      );
      if (!r.rowCount) throw notFound();
      if (!r.rows[0].active) throw new AppError('partners.errors.alreadyReleased', HttpStatus.CONFLICT);
      await db.query(`UPDATE cargo_holds SET active = false, released_at = now(), released_by = ${USER}, release_notes = $2 WHERE id = $1`, [id, input.notes ?? null]);
      return { ok: true };
    });
  }

  // ---------------- operador logístico: viagens ferroviárias
  @RequirePermission('rail.portal')
  @Get('rail')
  rail(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'railVoyages');
      const carriers = await db.query(`SELECT id, COALESCE(trade_name, legal_name) AS name, cnpj FROM companies WHERE company_type = 'rail_operator' AND status = 'active' ORDER BY 2`);
      const facilities = await db.query(`SELECT id, code, name FROM facilities WHERE active AND facility_type IN ('container_terminal','multipurpose_terminal','port_rail_terminal','container_depot') ORDER BY code`);
      const trains = await db.query(
        `SELECT t.id, t.train_code, t.direction, t.scheduled_at, t.status, t.planned_full, t.planned_empty, t.planned_wagons, t.notes, t.facility_id,
                COALESCE(c.trade_name, c.legal_name) AS carrier, f.code AS facility,
                (SELECT count(*) FROM rail_bookings rb WHERE rb.train_id = t.id AND rb.cancelled_at IS NULL)::int AS booked
           FROM trains t LEFT JOIN companies c ON c.id = t.operator_company_id JOIN facilities f ON f.id = t.facility_id
          WHERE t.requested_by_company_id = $1 ORDER BY t.scheduled_at DESC LIMIT 200`,
        [s.companyId],
      );
      return {
        company: s.company,
        carriers: carriers.rows,
        facilities: facilities.rows,
        voyages: trains.rows.map((t) => ({
          id: t.id, voyage: t.train_code, operation: t.direction === 'outbound' ? 'load' : 'discharge', scheduledAt: iso(t.scheduled_at), status: t.status,
          plannedFull: t.planned_full, plannedEmpty: t.planned_empty, plannedWagons: t.planned_wagons, notes: t.notes, carrier: t.carrier,
          facility: t.facility, booked: t.booked,
        })),
      };
    });
  }

  @RequirePermission('rail.portal')
  @Post('rail/voyages')
  addVoyage(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const v = parse(railVoyageSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'railVoyages');
      if (!(await db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'rail_operator'`, [v.railCarrierId])).rowCount)
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { railCarrierId: 'catalog.invalidRef' });
      if (!(await db.query(`SELECT 1 FROM facilities WHERE id = $1`, [v.facilityId])).rowCount)
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
      if (Date.parse(v.scheduledAt) < Date.now() - 3600_000) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { scheduledAt: 'partners.errors.past' });
      const dup = await db.query(`SELECT 1 FROM trains WHERE facility_id = $1 AND upper(train_code) = $2 AND status <> 'cancelled'`, [v.facilityId, v.voyage]);
      if (dup.rowCount) throw new AppError('errors.validation', HttpStatus.CONFLICT, { voyage: 'partners.errors.voyageExists' });
      const r = await db.query(
        `INSERT INTO trains (tenant_id, facility_id, train_code, operator_company_id, direction, scheduled_at, status, requested_by_company_id,
                             planned_full, planned_empty, planned_wagons, notes, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, 'planned', $6, $7, $8, $9, $10, ${USER}) RETURNING id`,
        [v.facilityId, v.voyage, v.railCarrierId, v.operation === 'load' ? 'outbound' : 'inbound', v.scheduledAt, s.companyId,
         v.plannedFull, v.plannedEmpty, v.plannedWagons ?? null, v.notes ?? null],
      );
      return { id: r.rows[0].id };
    });
  }

  @RequirePermission('rail.portal')
  @Post('rail/voyages/:id/cancel')
  cancelVoyage(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'railVoyages');
      const t = (await db.query(`SELECT status FROM trains WHERE id = $1 AND requested_by_company_id = $2 FOR UPDATE`, [id, s.companyId])).rows[0];
      if (!t) throw notFound();
      if (t.status !== 'planned') throw new AppError('partners.errors.trainStarted', HttpStatus.CONFLICT);
      await db.query(`UPDATE trains SET status = 'cancelled' WHERE id = $1`, [id]);
      await db.query(`UPDATE rail_bookings SET cancelled_at = now() WHERE train_id = $1 AND cancelled_at IS NULL`, [id]);
      return { ok: true };
    });
  }

  // ---------------- operador logístico: agendamento ferroviário
  @RequirePermission('rail.portal')
  @Get('rail/bookings')
  railBookings(@Ctx() ctx: RequestContext, @Query('trainId') trainId: string | undefined) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'railBooking');
      if (!trainId || !/^[0-9a-f-]{36}$/i.test(trainId)) return [];
      const r = await db.query(
        `SELECT rb.*, b.booking_number AS bk, COALESCE(vs.name || ' · ' || COALESCE(v.voyage_out, v.voyage_in, ''), NULL) AS vessel,
                b.pod_unlocode, b.fnd_unlocode, ln.cnpj AS line_cnpj, COALESCE(ln.trade_name, ln.legal_name) AS line
           FROM rail_bookings rb JOIN trains t ON t.id = rb.train_id
           LEFT JOIN bookings b ON b.tenant_id = rb.tenant_id AND b.booking_number = rb.booking_number
           LEFT JOIN vessel_visits v ON v.id = b.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
           LEFT JOIN companies ln ON ln.id = b.shipping_line_id
          WHERE rb.train_id = $1 AND t.requested_by_company_id = $2 AND rb.cancelled_at IS NULL ORDER BY rb.wagon_number NULLS LAST, rb.created_at`,
        [trainId, s.companyId],
      );
      return r.rows.map((x) => ({
        id: x.id, container: x.container_number, booking: x.booking_number, isoType: x.iso_type, tareKg: x.tare_kg, full: x.is_full, wagon: x.wagon_number,
        serviceOrder: x.service_order, billingCnpj: x.billing_cnpj, notes: x.notes,
        bookingInfo: x.bk ? { vessel: x.vessel, pod: x.pod_unlocode, fnd: x.fnd_unlocode, lineCnpj: x.line_cnpj, line: x.line } : null,
      }));
    });
  }

  @RequirePermission('rail.portal')
  @Post('rail/bookings')
  addRailBookings(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(railBookingSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'railBooking');
      const t = (await db.query(`SELECT status FROM trains WHERE id = $1 AND requested_by_company_id = $2`, [input.trainId, s.companyId])).rows[0];
      if (!t) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { trainId: 'catalog.invalidRef' });
      if (['departed', 'released', 'cancelled'].includes(t.status)) throw new AppError('partners.errors.trainClosed', HttpStatus.CONFLICT, { trainId: 'partners.errors.trainClosed' });
      const fields: Record<string, string> = {};
      const seen = new Set<string>();
      for (const [i, u] of input.units.entries()) {
        if (seen.has(u.container)) fields[`units.${i}.container`] = 'partners.errors.duplicate';
        seen.add(u.container);
        const dup = await db.query(`SELECT 1 FROM rail_bookings WHERE train_id = $1 AND container_number = $2 AND cancelled_at IS NULL`, [input.trainId, u.container]);
        if (dup.rowCount) fields[`units.${i}.container`] = 'partners.errors.alreadyBooked';
        if (u.booking && !(await db.query(`SELECT 1 FROM bookings WHERE booking_number = $1 AND status <> 'cancelled'`, [u.booking])).rowCount)
          fields[`units.${i}.booking`] = 'partners.errors.bookingNotFound';
      }
      if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
      for (const u of input.units)
        await db.query(
          `INSERT INTO rail_bookings (tenant_id, train_id, company_id, container_number, booking_number, iso_type, tare_kg, is_full, wagon_number,
                                      service_order, billing_cnpj, notes, created_by)
           VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, ${USER})`,
          [input.trainId, s.companyId, u.container, u.booking || null, u.isoType ?? null, u.tareKg ?? null, u.full, u.wagon ?? null,
           u.serviceOrder || null, u.billingCnpj || null, u.notes || null],
        );
      return { added: input.units.length };
    });
  }

  @RequirePermission('rail.portal')
  @Post('rail/bookings/:id/cancel')
  cancelRailBooking(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'railBooking');
      const r = await db.query(
        `UPDATE rail_bookings rb SET cancelled_at = now() FROM trains t
          WHERE rb.id = $1 AND t.id = rb.train_id AND rb.company_id = $2 AND rb.cancelled_at IS NULL AND t.status NOT IN ('departed','released','cancelled')`,
        [id, s.companyId],
      );
      if (!r.rowCount) throw notFound();
      return { ok: true };
    });
  }

  // ---------------- TRA: conferentes
  @RequirePermission('partner.portal')
  @Get('inspectors')
  inspectors(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'inspectors');
      const r = await db.query(
        `SELECT i.*, COALESCE(c.trade_name, c.legal_name) AS company
           FROM company_inspectors i JOIN companies c ON c.id = i.company_id
          WHERE i.removed_at IS NULL AND ($1::uuid IS NULL OR i.company_id = $1) ORDER BY company, i.name`,
        [s.all || s.profile === 'staff' ? null : s.companyId],
      );
      const today = new Date().toISOString().slice(0, 10);
      const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
      return r.rows.map((x) => {
        const until = day(x.valid_until)!;
        return {
          id: x.id, company: x.company, cpf: x.cpf, name: x.name, rf: x.rf, idIssuer: x.id_issuer, idIssuedOn: day(x.id_issued_on), validUntil: until,
          validity: until < today ? 'expired' : until <= soon ? 'expiring' : 'valid',
        };
      });
    });
  }

  @RequirePermission('tra.inspectors')
  @Post('inspectors')
  addInspector(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const i = parse(inspectorSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'inspectors');
      if (s.profile !== 'bonded_terminal') throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      if (i.validUntil < new Date().toISOString().slice(0, 10)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { validUntil: 'partners.errors.expired' });
      const r = await db.query(
        `INSERT INTO company_inspectors (tenant_id, company_id, cpf, name, rf, id_issuer, id_issued_on, valid_until, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, ${USER}) ON CONFLICT DO NOTHING RETURNING id`,
        [s.companyId, i.cpf, i.name, i.rf || null, i.idIssuer || null, i.idIssuedOn ?? null, i.validUntil],
      );
      if (!r.rowCount) throw new AppError('partners.errors.inspectorExists', HttpStatus.CONFLICT, { cpf: 'partners.errors.inspectorExists' });
      return { id: r.rows[0].id };
    });
  }

  @RequirePermission('tra.inspectors')
  @Post('inspectors/:id/remove')
  removeInspector(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string) {
    return this.tdb.run(ctx, async (db) => {
      const s = await this.scope(db, 'inspectors');
      const r = await db.query(`UPDATE company_inspectors SET removed_at = now(), removed_by = ${USER} WHERE id = $1 AND company_id = $2 AND removed_at IS NULL`, [id, s.companyId]);
      if (!r.rowCount) throw notFound();
      return { ok: true };
    });
  }
}

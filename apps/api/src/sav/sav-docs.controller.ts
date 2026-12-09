import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  BOOKING_PURPOSES,
  NF_PURPOSES,
  breakbulkBookingSchema,
  nfSchema,
  type BreakbulkBooking,
  type BreakbulkBookingState,
  type FiscalInvoice,
} from '@docka/shared';
import type { PoolClient } from 'pg';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { actor, ownedBy, type Actor } from './actor';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const like = (q: string) => `%${q.toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

const nfList = z.object({
  purpose: z.enum(NF_PURPOSES).optional().or(z.literal('').transform(() => undefined)),
  q: z.string().trim().max(60).optional().default(''),
  booking: z.string().trim().max(30).optional(),
  container: z.string().trim().max(11).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(50),
});

/**
 * Notas fiscais (contêiner de exportação, carga solta de exportação, cabotagem) e booking de
 * carga solta. Quem cadastrou vê; o exportador dono e o despachante autorizado também; a equipe vê tudo.
 */
@Controller('sav')
export class SavDocsController {
  constructor(private readonly tdb: TenantDb) {}

  // -------------------------------------------------------------------
  // Notas fiscais
  // -------------------------------------------------------------------
  @RequirePermission('sav.nf')
  @Get('nfs')
  listNfs(@Ctx() ctx: RequestContext, @Query() raw: unknown): Promise<{ total: number; items: FiscalInvoice[] }> {
    const f = parse(nfList, raw);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const params: unknown[] = [];
      const conds = [ownedBy(a, ['f.company_id', 'f.created_by_company_id'], params)];
      if (f.purpose) conds.push(`f.purpose = $${params.push(f.purpose)}`);
      if (f.booking) conds.push(`f.booking_number = $${params.push(f.booking.toUpperCase())}`);
      if (f.container) conds.push(`f.container_number = $${params.push(f.container.toUpperCase())}`);
      if (f.q) {
        const p = `$${params.push(like(f.q))}`;
        conds.push(`(f.access_key LIKE ${p} OR f.number::text LIKE ${p} OR upper(f.issuer_name) LIKE ${p} OR f.booking_number LIKE ${p} OR f.container_number LIKE ${p})`);
      }
      const total = (await db.query(`SELECT count(*)::int AS n FROM fiscal_invoices f WHERE ${conds.join(' AND ')}`, params)).rows[0].n;
      params.push(f.pageSize, (f.page - 1) * f.pageSize);
      const ids = await db.query(
        `SELECT f.id FROM fiscal_invoices f WHERE ${conds.join(' AND ')} ORDER BY f.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return { total, items: await this.loadNfs(db, ids.rows.map((x) => x.id)) };
    });
  }

  @RequirePermission('sav.nf')
  @Get('nfs/:id')
  getNf(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<FiscalInvoice> {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const params: unknown[] = [id];
      const ok = await db.query(`SELECT 1 FROM fiscal_invoices f WHERE f.id = $1 AND ${ownedBy(a, ['f.company_id', 'f.created_by_company_id'], params)}`, params);
      if (!ok.rowCount) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      return (await this.loadNfs(db, [id]))[0];
    });
  }

  @RequirePermission('sav.nf')
  @Post('nfs')
  createNf(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<FiscalInvoice> {
    const d = parse(nfSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const fields: Record<string, string> = {};
      let visit: string | null = null;
      if (d.bookingNumber) {
        const b = (await db.query(`SELECT id, vessel_visit_id, shipper_company_id FROM bookings WHERE booking_number = $1 AND status = 'active' ORDER BY created_at DESC LIMIT 1`, [d.bookingNumber])).rows[0];
        if (!b) fields.bookingNumber = 'sav.errors.bookingNotFound';
        else visit = b.vessel_visit_id;
      }
      // NCM: subitem que existe e vale (quando a tabela oficial já foi importada)
      const loaded = (await db.query(`SELECT EXISTS (SELECT 1 FROM ncm_codes WHERE level = 8) AS l`)).rows[0].l;
      if (loaded && d.items.length) {
        const r = await db.query(
          `SELECT x.ncm FROM unnest($1::text[]) x(ncm) LEFT JOIN ncm_codes n ON n.code = x.ncm AND n.level = 8
            WHERE n.code IS NULL OR (n.end_date IS NOT NULL AND n.end_date < current_date)`,
          [d.items.map((i) => i.ncm)],
        );
        const bad = new Set(r.rows.map((x) => x.ncm));
        d.items.forEach((it, i) => bad.has(it.ncm) && (fields[`items.${i}.ncm`] = 'validation.ncmUnknown'));
      }
      d.items.forEach((it, i) => {
        if (it.netWeightKg && it.grossWeightKg && it.netWeightKg > it.grossWeightKg) fields[`items.${i}.netWeightKg`] = 'sav.errors.netOverGross';
      });
      if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
      // dono no Docka: o próprio exportador, ou o exportador cadastrado com o CNPJ do emitente
      let owner = a.companyType === 'cargo_owner' ? a.companyId : null;
      if (!owner) owner = (await db.query(`SELECT id FROM companies WHERE company_type = 'cargo_owner' AND cnpj = $1 LIMIT 1`, [d.issuerCnpj])).rows[0]?.id ?? null;
      if (a.companyType === 'customs_broker' && owner && !a.owners.includes(owner)) throw new AppError('sav.errors.notYourClient', HttpStatus.FORBIDDEN);
      let id: string;
      try {
        id = (
          await db.query(
            `INSERT INTO fiscal_invoices (tenant_id, facility_id, purpose, access_key, number, series, issued_on, cfop, issuer_cnpj, issuer_name, company_id,
                booking_number, container_number, vessel_visit_id, ipi_value, icms_value, total_value, billing_code, reference, simplified_transit, re_export,
                cleared, acknowledged_at, created_by, created_by_company_id)
             VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21,
                     CASE WHEN $22 THEN now() END, $23, $24) RETURNING id`,
            [d.facilityId, d.purpose, d.accessKey ?? null, d.number, d.series, d.issuedOn, d.cfop, d.issuerCnpj, d.issuerName, owner, d.bookingNumber,
             d.containerNumber ?? null, visit, d.ipiValue, d.icmsValue, d.totalValue, d.billingCode, d.reference, d.simplifiedTransit, d.reExport,
             d.cleared ?? null, !!d.acknowledged, a.userId, a.companyId],
          )
        ).rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new AppError('errors.validation', HttpStatus.CONFLICT, { accessKey: 'sav.errors.nfDuplicate' });
        throw e;
      }
      for (const [i, it] of d.items.entries()) {
        const m3 = it.lengthM && it.widthM && it.heightM ? Math.round(it.lengthM * it.widthM * it.heightM * Number(it.quantity) * 1000) / 1000 : null;
        await db.query(
          `INSERT INTO fiscal_invoice_items (tenant_id, invoice_id, line, ncm, product_id, description, quantity, packaging, marks, stackable, fumigation_stamp, fragile,
              gross_weight_kg, net_weight_kg, length_m, width_m, height_m, volume_m3)
           VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [id, i + 1, it.ncm, it.productId, it.description, it.quantity, it.packaging, it.marks, it.stackable ?? null, it.fumigationStamp, it.fragile,
           it.grossWeightKg ?? null, it.netWeightKg ?? null, it.lengthM ?? null, it.widthM ?? null, it.heightM ?? null, m3],
        );
      }
      return (await this.loadNfs(db, [id]))[0];
    });
  }

  @RequirePermission('sav.nf')
  @Post('nfs/:id/cancel')
  cancelNf(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<FiscalInvoice> {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const params: unknown[] = [id];
      const r = await db.query(
        `UPDATE fiscal_invoices f SET status = 'cancelled' WHERE f.id = $1 AND f.status = 'registered' AND ${ownedBy(a, ['f.company_id', 'f.created_by_company_id'], params)} RETURNING id`,
        params,
      );
      if (!r.rowCount) throw new AppError('sav.errors.nfLocked', HttpStatus.CONFLICT);
      return (await this.loadNfs(db, [id]))[0];
    });
  }

  private async loadNfs(db: PoolClient, ids: string[]): Promise<FiscalInvoice[]> {
    if (!ids.length) return [];
    const r = await db.query(
      `SELECT f.*, f.issued_on::text AS issued_text, vs.name || ' · ' || COALESCE(v.voyage_out, v.voyage_in, '') AS vessel, u.name AS created_name,
              EXISTS (SELECT 1 FROM appointment_items ai JOIN appointments a ON a.id = ai.appointment_id
                       WHERE a.status NOT IN ('cancelled','rejected','no_show') AND ai.booking_number = f.booking_number
                         AND (f.container_number IS NULL OR ai.container_number = f.container_number)) AS scheduled
         FROM fiscal_invoices f LEFT JOIN vessel_visits v ON v.id = f.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
         LEFT JOIN users u ON u.id = f.created_by
        WHERE f.id = ANY($1::uuid[])`,
      [ids],
    );
    const items = await db.query(
      `SELECT x.*, n.description AS ncm_text FROM fiscal_invoice_items x LEFT JOIN ncm_codes n ON n.code = x.ncm WHERE x.invoice_id = ANY($1::uuid[]) ORDER BY x.line`,
      [ids],
    );
    const byId = new Map(r.rows.map((x) => [x.id, x]));
    return ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((x) => {
        const its = items.rows.filter((i) => i.invoice_id === x.id);
        const incomplete = (x.purpose === 'export_container' && !x.container_number) || (x.purpose === 'export_breakbulk' && !its.length);
        return {
          id: x.id,
          purpose: x.purpose,
          accessKey: x.access_key,
          number: x.number,
          series: x.series,
          issuedOn: x.issued_text,
          cfop: x.cfop,
          issuerCnpj: x.issuer_cnpj,
          issuerName: x.issuer_name,
          bookingNumber: x.booking_number,
          containerNumber: x.container_number,
          vessel: x.vessel,
          ipiValue: Number(x.ipi_value),
          icmsValue: Number(x.icms_value),
          totalValue: Number(x.total_value),
          billingCode: x.billing_code,
          reference: x.reference,
          simplifiedTransit: x.simplified_transit,
          reExport: x.re_export,
          cleared: x.cleared,
          status: x.status,
          state: incomplete ? 'incomplete' : x.scheduled ? 'scheduled' : 'registered',
          items: its.map((i) => ({
            id: i.id,
            line: i.line,
            ncm: i.ncm,
            ncmText: i.ncm_text,
            productId: i.product_id,
            description: i.description,
            quantity: Number(i.quantity),
            packaging: i.packaging,
            marks: i.marks,
            stackable: i.stackable,
            fumigationStamp: i.fumigation_stamp,
            fragile: i.fragile,
            grossWeightKg: num(i.gross_weight_kg),
            netWeightKg: num(i.net_weight_kg),
            lengthM: num(i.length_m),
            widthM: num(i.width_m),
            heightM: num(i.height_m),
            volumeM3: num(i.volume_m3),
          })),
          createdBy: x.created_name,
          createdAt: new Date(x.created_at).toISOString(),
        } as FiscalInvoice;
      });
  }

  // -------------------------------------------------------------------
  // Booking de carga solta
  // -------------------------------------------------------------------
  @RequirePermission('sav.booking')
  @Get('bookings')
  listBookings(@Ctx() ctx: RequestContext, @Query('q') q = '', @Query('page') page = '1'): Promise<{ total: number; items: BreakbulkBooking[] }> {
    const pg = Math.max(1, Number(page) || 1);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const params: unknown[] = [];
      const conds = ['b.purpose IS NOT NULL', ownedBy(a, ['b.shipper_company_id', 'b.created_by_company_id'], params)];
      if (q.trim()) conds.push(`(b.booking_number LIKE $${params.push(like(q.trim().slice(0, 40)))} OR upper(COALESCE(b.shipper_name, '')) LIKE $${params.length})`);
      const total = (await db.query(`SELECT count(*)::int AS n FROM bookings b WHERE ${conds.join(' AND ')}`, params)).rows[0].n;
      params.push((pg - 1) * 50);
      const ids = await db.query(`SELECT b.id FROM bookings b WHERE ${conds.join(' AND ')} ORDER BY b.created_at DESC LIMIT 50 OFFSET $${params.length}`, params);
      return { total, items: await this.loadBookings(db, ids.rows.map((x) => x.id)) };
    });
  }

  @RequirePermission('sav.booking')
  @Get('booking-options')
  bookingOptions(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const visits = await db.query(
        `SELECT v.id, vs.name || ' · ' || COALESCE(v.voyage_out, v.voyage_in, '') || COALESCE(' · deadline ' || to_char(v.dry_cutoff_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI'), '') AS label,
                v.shipping_line_id AS line_id
           FROM vessel_visits v JOIN vessels vs ON vs.id = v.vessel_id
          WHERE v.phase IN ('created','inbound','arrived','working') AND NOT v.no_client_access ORDER BY COALESCE(v.eta, v.created_at) LIMIT 60`,
      );
      const lines = await db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'shipping_line' AND status = 'active' ORDER BY 2`);
      return { visits: visits.rows, lines: lines.rows };
    });
  }

  @RequirePermission('sav.booking')
  @Post('bookings')
  createBooking(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<BreakbulkBooking> {
    const d = parse(breakbulkBookingSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const fields: Record<string, string> = {};
      if (!(await db.query(`SELECT 1 FROM vessel_visits WHERE id = $1`, [d.vesselVisitId])).rowCount) fields.vesselVisitId = 'catalog.invalidRef';
      if (!(await db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'shipping_line'`, [d.shippingLineId])).rowCount) fields.shippingLineId = 'catalog.invalidRef';
      if (d.category === 'child' && !d.masterBookingNumber) fields.masterBookingNumber = 'validation.required';
      if (d.masterBookingNumber && !(await db.query(`SELECT 1 FROM bookings WHERE booking_number = $1 AND category = 'master'`, [d.masterBookingNumber])).rowCount)
        fields.masterBookingNumber = 'sav.errors.masterNotFound';
      let exporter = a.companyType === 'cargo_owner' ? a.companyId : d.exporterCompanyId ?? null;
      if (!exporter && d.exporterCnpj) exporter = (await db.query(`SELECT id FROM companies WHERE company_type = 'cargo_owner' AND cnpj = $1`, [d.exporterCnpj.replace(/\D/g, '')])).rows[0]?.id ?? null;
      if (exporter && a.companyType === 'customs_broker' && !a.owners.includes(exporter)) fields.exporterCompanyId = 'sav.errors.notYourClient';
      if (!exporter && !d.exporterName) fields.exporterName = 'validation.required';
      if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
      let id: string;
      try {
        id = (
          await db.query(
            `INSERT INTO bookings (tenant_id, vessel_visit_id, shipping_line_id, booking_number, shipper_company_id, shipper_name, status, source, purpose, category,
                master_booking_number, reference, stuffing_planned_at, pod_unlocode, fnd_unlocode, billing_cnpj, billing_name, created_by_company_id, created_by)
             VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, 'active', 'portal', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
            [d.vesselVisitId, d.shippingLineId, d.bookingNumber, exporter, d.exporterName, d.purpose, d.category, d.masterBookingNumber, d.reference,
             d.stuffingPlannedAt ?? null, d.podUnlocode, d.fndUnlocode ?? null, d.billingCnpj?.replace(/\D/g, '') || null, d.billingName, a.companyId, a.userId],
          )
        ).rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new AppError('errors.validation', HttpStatus.CONFLICT, { bookingNumber: 'bookings.errors.duplicate' });
        throw e;
      }
      for (const l of d.lines) {
        await db.query(
          `INSERT INTO booking_lines (tenant_id, booking_id, pod_unlocode, iso_type, cargo_kind, quantity, is_reefer, is_dangerous, imo_class, un_number)
           VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, 'container', $4, false, $5, $6, $7)`,
          [id, d.podUnlocode, l.isoType, Math.max(1, l.quantity), !!(l.imoClass || l.unNumber), l.imoClass, l.unNumber],
        );
      }
      return (await this.loadBookings(db, [id]))[0];
    });
  }

  private async loadBookings(db: PoolClient, ids: string[]): Promise<BreakbulkBooking[]> {
    if (!ids.length) return [];
    const r = await db.query(
      `SELECT b.*, vs.name || ' · ' || COALESCE(v.voyage_out, v.voyage_in, '') AS v_label, v.dry_cutoff_at, COALESCE(l.trade_name, l.legal_name) AS l_name,
              COALESCE(sc.trade_name, sc.legal_name) AS sc_name, sc.cnpj AS sc_cnpj,
              (SELECT count(*) FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id AND y.departed_at IS NULL)::int AS ctrs,
              (SELECT count(*) FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id AND y.departed_at IS NULL AND NOT y.is_full)::int AS empties,
              (SELECT count(*) FROM yard_inventory y JOIN booking_lines bl ON bl.id = y.booking_line_id WHERE bl.booking_id = b.id AND y.is_full)::int AS stuffed,
              (SELECT count(*) FROM fiscal_invoices f WHERE f.booking_number = b.booking_number AND f.status <> 'cancelled')::int AS nfs,
              EXISTS (SELECT 1 FROM appointment_items ai JOIN appointments a ON a.id = ai.appointment_id
                       WHERE ai.booking_number = b.booking_number AND a.status NOT IN ('cancelled','rejected','no_show') AND ai.item_kind = 'empty_container') AS empty_appt
         FROM bookings b LEFT JOIN vessel_visits v ON v.id = b.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
         LEFT JOIN companies l ON l.id = b.shipping_line_id LEFT JOIN companies sc ON sc.id = b.shipper_company_id
        WHERE b.id = ANY($1::uuid[])`,
      [ids],
    );
    const lines = await db.query(`SELECT booking_id, iso_type, quantity, imo_class, un_number FROM booking_lines WHERE booking_id = ANY($1::uuid[]) ORDER BY iso_type`, [ids]);
    const byId = new Map(r.rows.map((x) => [x.id, x]));
    return ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((x) => {
        const ls = lines.rows.filter((l) => l.booking_id === x.id);
        const ova = x.purpose === 'direct_container' || x.purpose === 'via_warehouse' || x.purpose === 'direct_rolltrailer';
        // as situações do escopo, na ordem em que acontecem
        const state: BreakbulkBookingState = !ls.length
          ? 'incomplete'
          : ova && x.stuffed > 0
            ? 'ovaDone'
            : ova && x.empties > 0
              ? x.nfs
                ? 'ovaEmptyNf'
                : 'ovaEmptyNoNf'
              : x.empty_appt
                ? 'emptyScheduled'
                : x.nfs
                  ? 'nf'
                  : 'noNf';
        return {
          id: x.id,
          bookingNumber: x.booking_number,
          purpose: x.purpose,
          category: x.category,
          masterBookingNumber: x.master_booking_number,
          reference: x.reference,
          vessel: x.vessel_visit_id ? { id: x.vessel_visit_id, label: x.v_label, dryCutoffAt: iso(x.dry_cutoff_at) } : null,
          line: x.shipping_line_id ? { id: x.shipping_line_id, name: x.l_name } : null,
          exporter: { id: x.shipper_company_id, name: x.sc_name ?? x.shipper_name, cnpj: x.sc_cnpj },
          billing: { cnpj: x.billing_cnpj, name: x.billing_name },
          podUnlocode: x.pod_unlocode,
          fndUnlocode: x.fnd_unlocode,
          stuffingPlannedAt: iso(x.stuffing_planned_at),
          lines: ls.map((l) => ({ isoType: l.iso_type, quantity: l.quantity, imoClass: l.imo_class, unNumber: l.un_number })),
          containers: x.ctrs,
          nfs: x.nfs,
          state,
          createdAt: new Date(x.created_at).toISOString(),
        } as BreakbulkBooking;
      });
  }
}

export { BOOKING_PURPOSES };
export type { Actor };

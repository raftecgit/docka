import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  addDays,
  calendarDays,
  type ChargeLine,
  type ChargeLot,
  type ChargeLotDetail,
  type ChargeTotals,
  type ChargeVehicle,
  type ClosureDetail,
  type ClosureRow,
  type TrackRow,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { PATH, RoroRepository } from './roro.repository';

const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const day = (v: unknown) => (v ? (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v).slice(0, 10)) : null);
export const closureNotFound = () => new AppError('roro.billing.errors.notFound', HttpStatus.NOT_FOUND);
const conflict = (code: string, values?: Record<string, unknown>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);

/** Chave do lote: fluxo | BL/booking | escala | sacado. */
export const lotKey = (flow: string, bl: string | null, visit: string | null, payer: string | null) => [flow, bl ?? '', visit ?? '', payer ?? ''].join('|');
const parseKey = (k: string) => {
  const [flow, bl, visit, payer] = k.split('|');
  return { flow, bl: bl || null, visit: visit || null, payer: payer || null };
};
const emptyTotals = (): ChargeTotals => ({ units: 0, handlingDischarge: 0, handlingLoad: 0, vehicleDays: 0, excessDays: 0, pdi: 0, services: {} });
export function totalsOf(lines: ChargeLine[], units: number, vehicleDays = 0): ChargeTotals {
  const t = emptyTotals();
  t.units = units;
  t.vehicleDays = vehicleDays;
  for (const l of lines) {
    if (l.kind === 'handling_discharge') t.handlingDischarge += l.qty;
    else if (l.kind === 'handling_load') t.handlingLoad += l.qty;
    else if (l.kind === 'storage') t.excessDays += l.qty;
    else if (l.kind === 'pdi') t.pdi += l.qty;
    else if (l.code) t.services[l.code] = (t.services[l.code] ?? 0) + l.qty;
  }
  return t;
}

const PAYER = `COALESCE(CASE v.flow WHEN 'import' THEN v.consignee_company_id WHEN 'export' THEN v.shipper_company_id END, v.owner_company_id)`;

export class BillingRepository {
  readonly roro: RoroRepository;
  constructor(
    private readonly db: PoolClient,
    permissions: string[],
  ) {
    this.roro = new RoroRepository(db, permissions);
  }

  private async tz(facilityId: string) {
    await this.roro.facility(facilityId);
    return (await this.db.query(`SELECT timezone FROM facilities WHERE id = $1`, [facilityId])).rows[0]?.timezone ?? 'America/Sao_Paulo';
  }
  private async today(tz: string) {
    return day((await this.db.query(`SELECT (now() AT TIME ZONE $1)::date d`, [tz])).rows[0].d)!;
  }
  private async asOfOf(tz: string, asOf: string | null) {
    const today = await this.today(tz);
    if (asOf && asOf > today) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { asOf: 'roro.billing.errors.future' });
    return asOf ?? today;
  }

  /**
   * Quantidades ainda não fechadas de cada veículo até a data (handling, excedente de armazenagem, serviços, PDI).
   * Já faturado = itens ativos de fechamentos não cancelados.
   */
  private async vehicles(facilityId: string, tz: string, asOf: string, where: string, params: unknown[]): Promise<(ChargeVehicle & { flow: string; bl: string | null; visit: string | null; payerId: string | null; billedLines: number })[]> {
    const p = [facilityId, tz, asOf, ...params];
    const v = (
      await this.db.query(
        `SELECT v.id, v.vin, v.brand, v.model, v.status, v.flow, v.bl_booking, v.vessel_visit_id, COALESCE(v.free_days, 0) AS free_days, ${PAYER} AS payer_id,
                (v.arrived_at AT TIME ZONE $2)::date AS arrived_on, (v.departed_at AT TIME ZONE $2)::date AS departed_on,
                (SELECT min(e.occurred_at) FROM vehicle_events e WHERE e.vehicle_id = v.id AND e.event_type = 'discharged') AS discharged_at,
                (SELECT min(e.occurred_at) FROM vehicle_events e WHERE e.vehicle_id = v.id AND e.event_type = 'loaded') AS loaded_at,
                EXISTS (SELECT 1 FROM roro_charge_items i WHERE i.vehicle_id = v.id AND i.active AND i.kind = 'handling_discharge') AS hd_billed,
                EXISTS (SELECT 1 FROM roro_charge_items i WHERE i.vehicle_id = v.id AND i.active AND i.kind = 'handling_load') AS hl_billed,
                COALESCE((SELECT sum(i.qty) FROM roro_charge_items i WHERE i.vehicle_id = v.id AND i.active AND i.kind = 'storage'), 0)::float AS storage_billed,
                (SELECT count(*)::int FROM roro_charge_items i WHERE i.vehicle_id = v.id AND i.active) AS billed_lines
           FROM cargo_vehicles v
          WHERE v.facility_id = $1 AND v.status <> 'cancelled' AND (v.arrived_at AT TIME ZONE $2)::date <= $3::date ${where}
          ORDER BY v.vin`,
        p,
      )
    ).rows;
    if (!v.length) return [];
    const ids = v.map((x) => x.id);
    const steps = (
      await this.db.query(
        `SELECT s.id, s.service, o.vehicle_id, o.number, o.kind, s.finished_at FROM roro_service_steps s JOIN roro_service_orders o ON o.id = s.order_id
          WHERE o.vehicle_id = ANY ($1) AND s.status = 'done' AND o.status NOT IN ('cancelled') AND (s.finished_at AT TIME ZONE $2)::date <= $3::date
            AND NOT EXISTS (SELECT 1 FROM roro_charge_items i WHERE i.source_id = s.id AND i.active)`,
        [ids, tz, asOf],
      )
    ).rows;
    const pdis = (
      await this.db.query(
        `SELECT n.id, n.vehicle_id, n.number, n.reviewed_at FROM roro_inspections n
          WHERE n.vehicle_id = ANY ($1) AND n.moment = 'pdi' AND n.status = 'approved' AND (n.reviewed_at AT TIME ZONE $2)::date <= $3::date
            AND NOT EXISTS (SELECT 1 FROM roro_charge_items i WHERE i.source_id = n.id AND i.active)`,
        [ids, tz, asOf],
      )
    ).rows;
    const localDay = (ts: unknown) => (ts ? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(ts as string)) : null);
    return v.map((x) => {
      const lines: ChargeLine[] = [];
      const add = (l: Omit<ChargeLine, 'vehicleId' | 'vin'>) => lines.push({ vehicleId: x.id, vin: x.vin, ...l });
      const disc = localDay(x.discharged_at);
      const load = localDay(x.loaded_at);
      if (disc && disc <= asOf && !x.hd_billed) add({ kind: 'handling_discharge', code: null, sourceId: null, qty: 1, from: disc, to: disc, data: {} });
      if (load && load <= asOf && !x.hl_billed) add({ kind: 'handling_load', code: null, sourceId: null, qty: 1, from: load, to: load, data: {} });
      const arrived = day(x.arrived_on);
      const departed = day(x.departed_on);
      const end = departed && departed <= asOf ? departed : asOf;
      const days = arrived ? calendarDays(arrived, end) : 0;
      const excess = Math.max(0, days - x.free_days);
      const billed = Number(x.storage_billed);
      if (excess > billed && arrived) {
        const from = addDays(arrived, x.free_days + billed);
        add({ kind: 'storage', code: null, sourceId: null, qty: excess - billed, from, to: end, data: { arrived, departed, days, freeDays: x.free_days, billedBefore: billed } });
      }
      for (const s of steps.filter((y) => y.vehicle_id === x.id)) {
        add({ kind: 'service', code: s.service, sourceId: s.id, qty: 1, from: localDay(s.finished_at), to: localDay(s.finished_at), data: { order: s.number, orderKind: s.kind } });
      }
      for (const n of pdis.filter((y) => y.vehicle_id === x.id)) {
        add({ kind: 'pdi', code: null, sourceId: n.id, qty: 1, from: localDay(n.reviewed_at), to: localDay(n.reviewed_at), data: { inspection: n.number } });
      }
      return {
        vehicleId: x.id,
        vin: x.vin,
        make: x.brand,
        model: x.model,
        status: x.status,
        arrivedOn: arrived,
        departedOn: departed,
        freeDays: x.free_days,
        days,
        excess,
        billedExcess: billed,
        lines,
        flow: x.flow,
        bl: x.bl_booking,
        visit: x.vessel_visit_id,
        payerId: x.payer_id,
        billedLines: x.billed_lines,
      };
    });
  }

  private async lotInfo(visitIds: string[], payerIds: string[]) {
    const visits = new Map<string, string>(
      (await this.db.query(`SELECT vv.id, s.name || ' (' || vv.visit_ref || ')' AS label FROM vessel_visits vv JOIN vessels s ON s.id = vv.vessel_id WHERE vv.id = ANY ($1)`, [visitIds])).rows.map((r) => [r.id, r.label]),
    );
    const payers = new Map<string, { name: string; cnpj: string | null }>(
      (await this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS name, cnpj FROM companies WHERE id = ANY ($1)`, [payerIds])).rows.map((r) => [r.id, { name: r.name, cnpj: r.cnpj }]),
    );
    return { visits, payers };
  }

  private group(rows: Awaited<ReturnType<BillingRepository['vehicles']>>, info: Awaited<ReturnType<BillingRepository['lotInfo']>>) {
    const lots = new Map<string, ChargeLot & { rows: typeof rows }>();
    for (const r of rows) {
      const key = lotKey(r.flow, r.bl, r.visit, r.payerId);
      let l = lots.get(key);
      if (!l) {
        const p = r.payerId ? info.payers.get(r.payerId) : undefined;
        l = {
          key,
          flow: r.flow as ChargeLot['flow'],
          bl: r.bl,
          vesselVisitId: r.visit,
          vessel: r.visit ? (info.visits.get(r.visit) ?? null) : null,
          payerId: r.payerId,
          payer: p?.name ?? null,
          payerCnpj: p?.cnpj ?? null,
          freeDays: r.freeDays,
          vehicles: 0,
          inYard: 0,
          pending: emptyTotals(),
          billed: 0,
          rows: [],
        };
        lots.set(key, l);
      }
      l.rows.push(r);
      l.vehicles++;
      if (!r.departedOn) l.inYard++;
      if (r.billedLines) l.billed++;
      if (l.freeDays !== r.freeDays) l.freeDays = null;
    }
    for (const l of lots.values()) {
      const lines = l.rows.flatMap((r) => r.lines);
      l.pending = totalsOf(lines, l.rows.filter((r) => r.lines.length).length, l.rows.reduce((s, r) => s + r.days, 0));
    }
    return [...lots.values()];
  }

  async lots(q: { facilityId: string; asOf: string | null; flow: string | null; q: string | null }): Promise<{ asOf: string; lots: ChargeLot[] }> {
    const tz = await this.tz(q.facilityId);
    const asOf = await this.asOfOf(tz, q.asOf);
    const w: string[] = [];
    const p: unknown[] = [];
    if (q.flow) w.push(`AND v.flow = $${p.push(q.flow) + 3}`);
    if (q.q) {
      const s = q.q.toUpperCase().replace(/[%_]/g, '');
      w.push(`AND (upper(COALESCE(v.bl_booking, '')) LIKE $${p.push(`%${s}%`) + 3} OR v.vin LIKE $${p.push(`%${s}`) + 3}
              OR EXISTS (SELECT 1 FROM companies c WHERE c.id = ${PAYER} AND (upper(COALESCE(c.trade_name, c.legal_name)) LIKE $${p.push(`%${s}%`) + 3} OR c.cnpj LIKE $${p.push(`${s.replace(/\D/g, '') || '-'}%`) + 3})))`);
    }
    const rows = await this.vehicles(q.facilityId, tz, asOf, w.join(' '), p);
    const info = await this.lotInfo([...new Set(rows.map((r) => r.visit).filter(Boolean) as string[])], [...new Set(rows.map((r) => r.payerId).filter(Boolean) as string[])]);
    const lots = this.group(rows, info)
      .map(({ rows: _r, ...l }) => (void _r, l))
      .sort((a, b) => b.pending.units - a.pending.units || (a.bl ?? '~').localeCompare(b.bl ?? '~'));
    return { asOf, lots };
  }

  async lot(facilityId: string, key: string, asOfIn: string | null): Promise<ChargeLotDetail> {
    const tz = await this.tz(facilityId);
    const asOf = await this.asOfOf(tz, asOfIn);
    const k = parseKey(key);
    const p: unknown[] = [k.flow];
    const w = [`AND v.flow = $4`];
    w.push(k.bl ? `AND v.bl_booking = $${p.push(k.bl) + 3}` : 'AND v.bl_booking IS NULL');
    w.push(k.visit ? `AND v.vessel_visit_id = $${p.push(k.visit) + 3}` : 'AND v.vessel_visit_id IS NULL');
    w.push(k.payer ? `AND ${PAYER} = $${p.push(k.payer) + 3}` : `AND ${PAYER} IS NULL`);
    const rows = await this.vehicles(facilityId, tz, asOf, w.join(' '), p);
    if (!rows.length) throw new AppError('roro.billing.errors.lotNotFound', HttpStatus.NOT_FOUND);
    const info = await this.lotInfo(k.visit ? [k.visit] : [], k.payer ? [k.payer] : []);
    const [l] = this.group(rows, info);
    const { rows: vr, ...lot } = l;
    return {
      ...lot,
      asOf,
      rows: vr.map(({ flow: _f, bl: _b, visit: _v, payerId: _p, billedLines: _l, ...r }) => (void [_f, _b, _v, _p, _l], r)),
    };
  }

  /** Fecha a apuração do lote até a data: grava as quantidades pendentes; o mesmo evento não entra de novo. */
  async close(facilityId: string, key: string, asOfIn: string | null): Promise<string> {
    await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('roro_charge:' || $1))`, [facilityId]);
    const d = await this.lot(facilityId, key, asOfIn);
    const lines = d.rows.flatMap((r) => r.lines);
    if (!lines.length) throw conflict('roro.billing.errors.nothing');
    const units = d.rows.filter((r) => r.lines.length).length;
    const summary = totalsOf(lines, units, d.rows.filter((r) => r.lines.length).reduce((s, r) => s + r.days, 0));
    const number = `AP${new Date().getFullYear() % 100}-${String((await this.db.query(`SELECT nextval('roro_charge_seq') n`)).rows[0].n).padStart(6, '0')}`;
    const c = (
      await this.db.query(
        `INSERT INTO roro_charge_closures (tenant_id, facility_id, number, flow, bl_booking, vessel_visit_id, payer_company_id, payer_name, payer_cnpj, as_of, units, summary, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, ${USER}) RETURNING id`,
        [facilityId, number, d.flow, d.bl, d.vesselVisitId, d.payerId, d.payer, d.payerCnpj, d.asOf, units, JSON.stringify(summary)],
      )
    ).rows[0].id as string;
    for (const l of lines) {
      await this.db.query(
        `INSERT INTO roro_charge_items (tenant_id, closure_id, vehicle_id, kind, code, source_id, qty, period_from, period_to, data)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [c, l.vehicleId, l.kind, l.code, l.sourceId, l.qty, l.from, l.to, JSON.stringify(l.data)],
      );
    }
    return c;
  }

  private readonly CLOSURE_SQL = `SELECT c.*, s.name || ' (' || vv.visit_ref || ')' AS vessel, u.name AS created_name, f.code || ' · ' || f.name AS facility
      FROM roro_charge_closures c JOIN facilities f ON f.id = c.facility_id
      LEFT JOIN vessel_visits vv ON vv.id = c.vessel_visit_id LEFT JOIN vessels s ON s.id = vv.vessel_id
      LEFT JOIN users u ON u.id = c.created_by`;
  private rowOf(c: any): ClosureRow {
    return {
      id: c.id,
      number: c.number,
      flow: c.flow,
      bl: c.bl_booking,
      vessel: c.vessel,
      payer: c.payer_name,
      payerCnpj: c.payer_cnpj,
      asOf: day(c.as_of)!,
      status: c.status,
      units: c.units,
      summary: c.summary,
      billingRef: c.billing_ref,
      billedAt: iso(c.billed_at),
      billedVia: c.billed_via,
      fileWrittenAt: iso(c.file_written_at),
      createdAt: iso(c.created_at)!,
      createdBy: c.created_name,
      cancelReason: c.cancel_reason,
    };
  }

  async closures(q: { facilityId: string | null; status: string; q: string | null; since?: string | null; limit?: number }): Promise<ClosureRow[]> {
    const p: unknown[] = [];
    const w: string[] = [];
    if (q.facilityId) {
      await this.roro.facility(q.facilityId);
      w.push(`c.facility_id = $${p.push(q.facilityId)}`);
    }
    if (q.status !== 'all') w.push(`c.status = $${p.push(q.status)}`);
    if (q.since) w.push(`c.created_at > $${p.push(q.since)}`);
    if (q.q) {
      const s = `%${q.q.toUpperCase().replace(/[%_]/g, '')}%`;
      w.push(`(c.number LIKE $${p.push(s)} OR upper(COALESCE(c.bl_booking, '')) LIKE $${p.push(s)} OR upper(COALESCE(c.payer_name, '')) LIKE $${p.push(s)})`);
    }
    const r = await this.db.query(`${this.CLOSURE_SQL} ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY c.created_at DESC LIMIT ${q.limit ?? 300}`, p);
    return r.rows.map((c) => this.rowOf(c));
  }

  async closure(id: string): Promise<ClosureDetail> {
    const c = (await this.db.query(`${this.CLOSURE_SQL} WHERE c.id = $1`, [id])).rows[0];
    if (!c) throw closureNotFound();
    const items = (
      await this.db.query(
        `SELECT i.*, v.vin, v.brand, v.model FROM roro_charge_items i JOIN cargo_vehicles v ON v.id = i.vehicle_id WHERE i.closure_id = $1
          ORDER BY v.vin, array_position(ARRAY['handling_discharge','handling_load','storage','pdi','service'], i.kind), i.period_from`,
        [id],
      )
    ).rows;
    return {
      ...this.rowOf(c),
      facility: c.facility,
      lines: items.map((i) => ({
        vehicleId: i.vehicle_id,
        vin: i.vin,
        make: i.brand,
        model: i.model,
        kind: i.kind,
        code: i.code,
        sourceId: i.source_id,
        qty: Number(i.qty),
        from: day(i.period_from),
        to: day(i.period_to),
        data: i.data,
      })),
    };
  }

  /** Cancela um fechamento ainda não faturado: as quantidades voltam a ficar pendentes. */
  async cancel(id: string, reason: string) {
    const c = (await this.db.query(`SELECT * FROM roro_charge_closures WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!c) throw closureNotFound();
    if (c.status === 'billed') throw conflict('roro.billing.errors.billed', { ref: c.billing_ref ?? '' });
    if (c.status === 'cancelled') throw conflict('roro.billing.errors.cancelled');
    await this.db.query(`UPDATE roro_charge_items SET active = false WHERE closure_id = $1`, [id]);
    await this.db.query(`UPDATE roro_charge_closures SET status = 'cancelled', cancel_reason = $2, cancelled_at = now() WHERE id = $1`, [id, reason]);
  }

  /** O billing confirma que leu e lançou (pela API) ou a equipe marca à mão. */
  async markBilled(id: string, ref: string, via: 'api' | 'manual') {
    const c = (await this.db.query(`SELECT * FROM roro_charge_closures WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!c) throw closureNotFound();
    if (c.status === 'cancelled') throw conflict('roro.billing.errors.cancelled');
    if (c.status === 'billed') {
      if (c.billing_ref === ref) return; // a mesma confirmação de novo não muda nada
      throw conflict('roro.billing.errors.billed', { ref: c.billing_ref ?? '' });
    }
    await this.db.query(`UPDATE roro_charge_closures SET status = 'billed', billing_ref = $2, billed_at = now(), billed_via = $3 WHERE id = $1`, [id, ref, via]);
  }

  async fileWritten(id: string) {
    await this.db.query(`UPDATE roro_charge_closures SET file_written_at = now() WHERE id = $1`, [id]);
  }

  // ------------------------------------------------------------------ rastreamento
  /** Track VIN: VIN (completo ou final), BL/booking ou referência da escala; inclui veículos que já saíram. */
  async track(facilityId: string, q: string): Promise<TrackRow[]> {
    await this.roro.facility(facilityId);
    const s = q.toUpperCase().replace(/[%_\s]/g, '');
    const r = await this.db.query(
      `SELECT v.id, v.vin, v.brand, v.model, v.flow, v.status, v.pol_unlocode, v.pod_unlocode, v.bl_booking, v.arrived_at, v.departed_at,
              s.name || ' (' || vv.visit_ref || ')' AS vessel, ${PATH('su')} AS position,
              ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY h.hold_type) AS holds,
              (SELECT row_to_json(x) FROM (SELECT n.moment, n.status, COALESCE(n.reviewed_at, n.submitted_at, n.started_at) AS at FROM roro_inspections n
                 WHERE n.vehicle_id = v.id ORDER BY n.started_at DESC LIMIT 1) x) AS inspection,
              (SELECT row_to_json(x) FROM (SELECT a.reference, a.status, lower(ts.period) AS at FROM carrier_load_items ci JOIN appointments a ON a.id = ci.appointment_id
                 JOIN time_slots ts ON ts.id = a.slot_id WHERE ci.cargo_vehicle_id = v.id ORDER BY ci.created_at DESC LIMIT 1) x) AS carrier,
              COALESCE((SELECT json_agg(json_build_object('number', o.number, 'kind', o.kind, 'status', o.status) ORDER BY o.created_at)
                          FROM roro_service_orders o WHERE o.vehicle_id = v.id), '[]') AS services,
              ARRAY(SELECT DISTINCT c.number FROM roro_charge_items i JOIN roro_charge_closures c ON c.id = i.closure_id WHERE i.vehicle_id = v.id AND i.active) AS closures,
              (SELECT row_to_json(x) FROM (SELECT e.event_type AS type, e.occurred_at AS at FROM vehicle_events e WHERE e.vehicle_id = v.id ORDER BY e.occurred_at DESC LIMIT 1) x) AS last_event
         FROM cargo_vehicles v
         LEFT JOIN storage_units su ON su.id = v.storage_unit_id
         LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels s ON s.id = vv.vessel_id
        WHERE v.facility_id = $1 AND (v.vin = $2 OR (length($2) >= 4 AND v.vin LIKE '%' || $2) OR upper(COALESCE(v.bl_booking, '')) = $2 OR upper(COALESCE(vv.visit_ref, '')) = $2)
        ORDER BY v.vin LIMIT 200`,
      [facilityId, s],
    );
    return r.rows.map((x) => ({
      vehicleId: x.id,
      vin: x.vin,
      make: x.brand,
      model: x.model,
      flow: x.flow,
      status: x.status,
      vessel: x.vessel,
      pol: x.pol_unlocode,
      pod: x.pod_unlocode,
      bl: x.bl_booking,
      position: x.position,
      holds: x.holds,
      inspection: x.inspection ? { moment: x.inspection.moment, status: x.inspection.status, at: iso(x.inspection.at) } : null,
      carrier: x.carrier ? { reference: x.carrier.reference, status: x.carrier.status, at: iso(x.carrier.at) } : null,
      services: x.services,
      closures: x.closures,
      arrivedAt: iso(x.arrived_at),
      departedAt: iso(x.departed_at),
      lastEvent: x.last_event ? { type: x.last_event.type, at: iso(x.last_event.at)! } : null,
    }));
  }
}

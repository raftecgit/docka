import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  computeCeu,
  DEFAULT_BUMPER_GAP_M,
  isVinCheckDigitValid,
  laneFits,
  UNIT_DEFAULTS,
  VEHICLE_FIELDS_AFTER_ARRIVAL,
  YARD_PARENT,
  YARD_UNIT_TYPE,
  holdPermission,
  type RoroEvent,
  type RoroFacility,
  type RoroHold,
  type RoroLane,
  type RoroSummary,
  type RoroTrouble,
  type RoroUnitType,
  type RoroVehicle,
  type RoroVehicleInput,
  type RoroVehicleRow,
  type RoroVehicleUpdate,
  type RoroYardNode,
  type VehicleEventType,
  type VehicleHoldType,
  type YardKind,
} from '@docka/shared';
import { AppError } from '../common/errors';

export const vehicleNotFound = () => new AppError('roro.errors.vehicleNotFound', HttpStatus.NOT_FOUND);
export const unitNotFound = () => new AppError('roro.errors.unitNotFound', HttpStatus.NOT_FOUND);
/** Erro num campo; com valores, a mensagem principal já vem traduzida com eles (o campo aponta o mesmo código). */
const invalid = (field: string, code: string, values?: Record<string, unknown>) =>
  new AppError(values ? code : 'errors.validation', HttpStatus.BAD_REQUEST, { [field]: code }, values);
const conflict = (code: string, values?: Record<string, unknown>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown) => (v == null ? null : Number(v));
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;

/** Veículos que ocupam a faixa. */
export const ON_LANE = `('in_yard','held','discharged')`;
/** Comprimento usado na faixa quando o veículo não tem medida: padrão do tipo. */
const LEN = `COALESCE(v.length_m, CASE v.unit_type ${Object.entries(UNIT_DEFAULTS)
  .map(([k, d]) => `WHEN '${k}' THEN ${d.lengthM}`)
  .join(' ')} END)`;
const CEU = `COALESCE(v.ceu, CASE v.unit_type ${Object.entries(UNIT_DEFAULTS)
  .map(([k, d]) => `WHEN '${k}' THEN ${d.ceu}`)
  .join(' ')} END)`;
/** Caminho da posição: Parque › Zona › Bloco › Faixa. */
export const PATH = (alias: string) => `(SELECT concat_ws(' › ', p3.code, p2.code, p1.code, ${alias}.code)
       FROM (SELECT 1) one LEFT JOIN storage_units p1 ON p1.id = ${alias}.parent_id LEFT JOIN storage_units p2 ON p2.id = p1.parent_id
       LEFT JOIN storage_units p3 ON p3.id = p2.parent_id)`;

export const troubleOf = (t: any): RoroTrouble => ({
  id: t.id, kind: t.kind, notes: t.notes, reportedAt: iso(t.reported_at)!, reportedBy: t.reported_name ?? null,
  resolvedAt: iso(t.resolved_at), resolvedBy: t.resolved_name ?? null, resolution: t.resolution,
});

export interface ListQuery {
  facilityId: string;
  q?: string;
  status?: string;
  flow?: string;
  visitId?: string;
  hold?: string;
  laneId?: string;
  manifestId?: string;
  noPosition?: boolean;
  page: number;
  pageSize: number;
}

export class RoroRepository {
  constructor(
    private readonly db: PoolClient,
    private readonly permissions: string[],
  ) {}

  // ------------------------------------------------------------------ instalação
  async facilities(): Promise<RoroFacility[]> {
    const r = await this.db.query(`SELECT id, code, name, settings FROM facilities WHERE facility_type = 'roro_terminal' AND active ORDER BY code`);
    return r.rows.map((f) => this.facilityOf(f));
  }
  private facilityOf(f: any): RoroFacility {
    const s = f.settings?.roro ?? {};
    return { id: f.id, code: f.code, name: f.name, port: s.port ?? null, bumperGapM: Number(s.bumperGapM ?? DEFAULT_BUMPER_GAP_M), requireCheckDigit: s.requireCheckDigit !== false, autoCustomsHold: s.autoCustomsHold !== false };
  }
  async facility(id: string): Promise<RoroFacility> {
    const f = (await this.db.query(`SELECT id, code, name, settings FROM facilities WHERE id = $1 AND facility_type = 'roro_terminal'`, [id])).rows[0];
    if (!f) throw invalid('facilityId', 'roro.errors.notRoroFacility');
    return this.facilityOf(f);
  }

  async options(facilityId: string) {
    await this.facility(facilityId);
    const [visits, owners, lines, ports] = await Promise.all([
      this.db.query(
        `SELECT v.id, s.name || ' · ' || COALESCE(v.voyage_in, v.voyage_out, '') || ' (' || v.visit_ref || ')' AS label
           FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id
          WHERE v.facility_id = $1 AND v.phase <> 'canceled' AND (v.atd IS NULL OR v.atd > now() - interval '30 days')
          ORDER BY v.eta NULLS LAST LIMIT 100`,
        [facilityId],
      ),
      this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type IN ('cargo_owner','freight_forwarder','logistics_operator') AND status = 'active' ORDER BY 2 LIMIT 300`),
      this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'shipping_line' AND status = 'active' ORDER BY 2`),
      this.db.query(`SELECT unlocode AS id, unlocode || ' · ' || name AS label FROM ports ORDER BY unlocode`),
    ]);
    return { visits: visits.rows, owners: owners.rows, lines: lines.rows, ports: ports.rows };
  }

  async checkVin(vin: string) {
    const w = (await this.db.query(`SELECT make, country FROM vin_wmi WHERE wmi = $1`, [vin.slice(0, 3)])).rows[0];
    return { make: w?.make ?? null, country: w?.country ?? null };
  }

  // ------------------------------------------------------------------ resumo e lista
  async summary(facilityId: string): Promise<RoroSummary> {
    await this.facility(facilityId);
    const s = await this.db.query(`SELECT status, count(*)::int n FROM cargo_vehicles WHERE facility_id = $1 GROUP BY 1`, [facilityId]);
    const h = await this.db.query(
      `SELECT h.hold_type, count(*)::int n FROM vehicle_holds h JOIN cargo_vehicles v ON v.id = h.vehicle_id
        WHERE v.facility_id = $1 AND h.released_at IS NULL AND v.status NOT IN ('delivered','loaded_on_vessel','cancelled') GROUP BY 1`,
      [facilityId],
    );
    const cap = (
      await this.db.query(
        `SELECT COALESCE(sum(su.ceu_capacity), 0) AS cap,
                (SELECT COALESCE(sum(${CEU}), 0) FROM cargo_vehicles v JOIN storage_units l ON l.id = v.storage_unit_id
                  WHERE l.facility_id = $1 AND l.unit_type = 'vehicle_lane' AND v.status IN ${ON_LANE}) AS used,
                (SELECT count(*)::int FROM cargo_vehicles v WHERE v.facility_id = $1 AND v.status IN ${ON_LANE} AND v.storage_unit_id IS NULL) AS nopos
           FROM storage_units su WHERE su.facility_id = $1 AND su.unit_type = 'vehicle_lane' AND su.status <> 'inactive'`,
        [facilityId],
      )
    ).rows[0];
    return {
      byStatus: Object.fromEntries(s.rows.map((r) => [r.status, r.n])),
      activeHolds: Object.fromEntries(h.rows.map((r) => [r.hold_type, r.n])),
      ceuCapacity: Number(cap.cap),
      usedCeu: Math.round(Number(cap.used) * 10) / 10,
      arrivedNoPosition: cap.nopos,
    };
  }

  readonly rowSelect = `v.id, v.vin, v.temp_id, v.brand, v.model, v.color, v.unit_type, ${CEU} AS ceu_eff, v.flow, v.status, v.pod_unlocode, v.bl_booking,
        v.arrived_at, v.storage_unit_id, vs.name || COALESCE(' · ' || COALESCE(vv.voyage_in, vv.voyage_out), '') AS vessel,
        CASE WHEN su.id IS NOT NULL THEN ${PATH('su')} END AS position,
        ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY h.hold_type) AS holds`;
  readonly rowJoins = `LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
       LEFT JOIN storage_units su ON su.id = v.storage_unit_id`;
  row(r: any): RoroVehicleRow {
    return {
      id: r.id, vin: r.vin, tempId: r.temp_id, make: r.brand, model: r.model, color: r.color, unitType: r.unit_type, ceu: Number(r.ceu_eff),
      flow: r.flow, status: r.status, vessel: r.vessel, pod: r.pod_unlocode, blBooking: r.bl_booking, position: r.position, holds: r.holds ?? [],
      arrivedAt: iso(r.arrived_at),
    };
  }

  async list(q: ListQuery): Promise<{ rows: RoroVehicleRow[]; total: number }> {
    await this.facility(q.facilityId);
    const vals: unknown[] = [q.facilityId];
    const add = (v: unknown) => (vals.push(v), `$${vals.length}`);
    const w = ['v.facility_id = $1'];
    if (q.q) {
      const t = q.q.toUpperCase().replace(/[\s.\-_]/g, '');
      const like = add(`%${t.replace(/[\\%_]/g, '')}%`);
      w.push(t.length >= 3 && t.length < 17 ? `(right(v.vin, ${t.length}) = ${add(t)} OR v.bl_booking LIKE ${like} OR upper(v.plate) LIKE ${like})` : `(v.vin LIKE ${like} OR v.bl_booking LIKE ${like})`);
    }
    if (q.status === 'active') w.push(`v.status NOT IN ('delivered','loaded_on_vessel','cancelled')`);
    else if (q.status) w.push(`v.status = ${add(q.status)}`);
    if (q.flow) w.push(`v.flow = ${add(q.flow)}`);
    if (q.visitId) w.push(`v.vessel_visit_id = ${add(q.visitId)}::uuid`);
    if (q.laneId) w.push(`v.storage_unit_id = ${add(q.laneId)}::uuid`);
    if (q.manifestId) w.push(`v.manifest_id = ${add(q.manifestId)}::uuid`);
    if (q.noPosition) w.push(`v.status IN ${ON_LANE} AND v.storage_unit_id IS NULL`);
    if (q.hold === 'any') w.push(`EXISTS (SELECT 1 FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL)`);
    else if (q.hold) w.push(`EXISTS (SELECT 1 FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL AND h.hold_type = ${add(q.hold)})`);
    const where = w.join(' AND ');
    const total = (await this.db.query(`SELECT count(*)::int n FROM cargo_vehicles v WHERE ${where}`, vals)).rows[0].n;
    const rows = await this.db.query(
      `SELECT ${this.rowSelect} FROM cargo_vehicles v ${this.rowJoins} WHERE ${where}
        ORDER BY (v.status = 'cancelled'), COALESCE(v.arrived_at, v.created_at) DESC, v.vin LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      vals,
    );
    return { rows: rows.rows.map((r) => this.row(r)), total };
  }

  // ------------------------------------------------------------------ detalhe
  async vehicle(id: string): Promise<RoroVehicle> {
    const r = (
      await this.db.query(
        `SELECT ${this.rowSelect}, v.facility_id, v.wmi, v.plate, v.is_used, v.length_m, v.width_m, v.height_m, v.weight_t, v.vessel_visit_id,
                v.pol_unlocode, v.via_unlocode, v.free_days, v.key_tag, v.key_location, v.key_count, v.no_key, v.cancelled_at, v.cancel_reason,
                v.yard_slot, v.yard_lat, v.yard_lng, v.key_box_id, kb.code AS key_box_code, v.key_slot, v.key_holder, v.key_holder_kind, v.key_out_at,
                v.consignee_company_id, COALESCE(cc.trade_name, cc.legal_name) AS consignee, v.shipper_company_id, COALESCE(sc.trade_name, sc.legal_name) AS shipper,
                v.shipping_line_id, COALESCE(lc.trade_name, lc.legal_name) AS line
           FROM cargo_vehicles v ${this.rowJoins}
           LEFT JOIN companies cc ON cc.id = v.consignee_company_id LEFT JOIN companies sc ON sc.id = v.shipper_company_id
           LEFT JOIN companies lc ON lc.id = v.shipping_line_id LEFT JOIN roro_key_boxes kb ON kb.id = v.key_box_id
          WHERE v.id = $1`,
        [id],
      )
    ).rows[0];
    if (!r) throw vehicleNotFound();
    const holds = await this.db.query(
      `SELECT h.*, ua.name AS applied_name, ur.name AS released_name FROM vehicle_holds h
         LEFT JOIN users ua ON ua.id = h.applied_by LEFT JOIN users ur ON ur.id = h.released_by
        WHERE h.vehicle_id = $1 ORDER BY h.released_at IS NULL DESC, h.applied_at DESC`,
      [id],
    );
    const troubles = await this.db.query(
      `SELECT t.*, ur.name AS reported_name, us.name AS resolved_name FROM vehicle_troubles t
         LEFT JOIN users ur ON ur.id = t.reported_by LEFT JOIN users us ON us.id = t.resolved_by
        WHERE t.vehicle_id = $1 ORDER BY t.resolved_at IS NULL DESC, t.reported_at DESC`,
      [id],
    );
    const events = await this.db.query(
      `SELECT e.id, e.event_type, e.occurred_at, e.source, e.data, u.name AS user_name,
              CASE WHEN su.id IS NOT NULL THEN ${PATH('su')} END AS unit, CASE WHEN fu.id IS NOT NULL THEN ${PATH('fu')} END AS from_unit
         FROM vehicle_events e LEFT JOIN users u ON u.id = e.user_id
         LEFT JOIN storage_units su ON su.id = e.storage_unit_id LEFT JOIN storage_units fu ON fu.id = e.from_unit_id
        WHERE e.vehicle_id = $1 ORDER BY e.occurred_at DESC, e.id DESC`,
      [id],
    );
    return {
      ...this.row(r),
      facilityId: r.facility_id,
      wmi: r.wmi,
      plate: r.plate,
      isUsed: r.is_used,
      lengthM: num(r.length_m),
      widthM: num(r.width_m),
      heightM: num(r.height_m),
      weightKg: r.weight_t == null ? null : Math.round(Number(r.weight_t) * 1000),
      vesselVisitId: r.vessel_visit_id,
      pol: r.pol_unlocode,
      via: r.via_unlocode,
      consignee: r.consignee_company_id ? { id: r.consignee_company_id, name: r.consignee } : null,
      shipper: r.shipper_company_id ? { id: r.shipper_company_id, name: r.shipper } : null,
      line: r.shipping_line_id ? { id: r.shipping_line_id, name: r.line } : null,
      freeDays: r.free_days,
      keyTag: r.key_tag,
      keyLocation: r.key_location,
      keyCount: r.key_count,
      noKey: r.no_key,
      laneId: r.storage_unit_id,
      yardSlot: r.yard_slot,
      yardGps: r.yard_lat != null ? { lat: Number(r.yard_lat), lng: Number(r.yard_lng) } : null,
      keyBox: r.key_box_id ? { id: r.key_box_id, code: r.key_box_code } : null,
      keySlot: r.key_slot,
      keyHolder: r.key_holder,
      keyHolderKind: r.key_holder_kind,
      keyOutAt: iso(r.key_out_at),
      troubles: troubles.rows.map((t) => troubleOf(t)),
      cancelledAt: iso(r.cancelled_at),
      cancelReason: r.cancel_reason,
      checkDigitOk: r.temp_id ? null : isVinCheckDigitValid(r.vin),
      holdList: holds.rows.map(
        (h): RoroHold => ({
          id: h.id, type: h.hold_type, reason: h.reason, appliedAt: iso(h.applied_at)!, appliedBy: h.applied_name, releasedAt: iso(h.released_at),
          releasedBy: h.released_name, releaseDocType: h.release_doc_type, releaseDocNumber: h.release_doc_number, releaseNotes: h.release_notes,
          canRelease: !h.released_at && this.permissions.includes(holdPermission(h.hold_type)),
        }),
      ),
      events: events.rows.map(
        (e): RoroEvent => ({ id: Number(e.id), type: e.event_type, occurredAt: iso(e.occurred_at)!, user: e.user_name, source: e.source, unit: e.unit, fromUnit: e.from_unit, data: e.data }),
      ),
    };
  }

  async event(vehicleId: string, facilityId: string, type: VehicleEventType, data: Record<string, unknown> = {}, unit?: string | null, from?: string | null, source = 'web') {
    await this.db.query(
      `INSERT INTO vehicle_events (tenant_id, facility_id, vehicle_id, event_type, user_id, source, storage_unit_id, from_unit_id, data)
       VALUES (${TENANT}, $1, $2, $3, ${USER}, $4, $5, $6, $7)`,
      [facilityId, vehicleId, type, source, unit ?? null, from ?? null, JSON.stringify(data)],
    );
  }

  private async lock(id: string) {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!v) throw vehicleNotFound();
    return v;
  }

  private async checkRefs(i: Partial<RoroVehicleInput>, facilityId: string) {
    if (i.vesselVisitId && !(await this.db.query(`SELECT 1 FROM vessel_visits WHERE id = $1 AND facility_id = $2`, [i.vesselVisitId, facilityId])).rowCount)
      throw invalid('vesselVisitId', 'catalog.invalidRef');
    for (const [f, v] of [['pol', i.pol], ['via', i.via], ['pod', i.pod]] as const)
      if (v && !(await this.db.query(`SELECT 1 FROM ports WHERE unlocode = $1`, [v])).rowCount) throw invalid(f, 'roro.errors.portUnknown');
    for (const [f, v, types] of [
      ['consigneeId', i.consigneeId, ['cargo_owner', 'freight_forwarder', 'logistics_operator']],
      ['shipperId', i.shipperId, ['cargo_owner', 'freight_forwarder', 'logistics_operator']],
      ['lineId', i.lineId, ['shipping_line']],
    ] as const)
      if (v && !(await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = ANY ($2)`, [v, types])).rowCount) throw invalid(f, 'catalog.invalidRef');
  }

  // ------------------------------------------------------------------ cadastro (aviso)
  async create(i: RoroVehicleInput, source: 'web' | 'import' = 'web', extra: Record<string, unknown> = {}): Promise<string> {
    const f = await this.facility(i.facilityId);
    if (!i.tempId && f.requireCheckDigit && !isVinCheckDigitValid(i.vin)) throw invalid('vin', 'roro.errors.vinCheckDigit');
    await this.checkRefs(i, f.id);
    const live = (await this.db.query(`SELECT id, status, facility_id FROM cargo_vehicles WHERE vin = $1 AND status NOT IN ('delivered','loaded_on_vessel','cancelled')`, [i.vin])).rows[0];
    if (live) throw new AppError('errors.validation', HttpStatus.CONFLICT, { vin: 'roro.errors.vinExists' });
    const make = i.make ?? (i.tempId ? null : (await this.checkVin(i.vin)).make);
    const ceu = computeCeu(i.unitType, i.lengthM, i.widthM);
    const r = await this.db.query(
      `INSERT INTO cargo_vehicles (tenant_id, facility_id, vin, temp_id, brand, model, color, plate, is_used, unit_type, length_m, width_m, height_m, weight_t, ceu,
                                   flow, vessel_visit_id, pol_unlocode, via_unlocode, pod_unlocode, bl_booking, consignee_company_id, owner_company_id,
                                   shipper_company_id, shipping_line_id, free_days, key_tag, key_location, key_count, no_key, status, created_by)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29,
               'expected', ${USER}) RETURNING id`,
      [
        f.id, i.vin, i.tempId, make, i.model, i.color, i.plate, i.isUsed, i.unitType, i.lengthM, i.widthM, i.heightM, i.weightKg == null ? null : i.weightKg / 1000, ceu,
        i.flow, i.vesselVisitId, i.pol, i.via, i.pod, i.blBooking, i.consigneeId, i.flow === 'export' ? i.shipperId ?? i.consigneeId : i.consigneeId ?? i.shipperId,
        i.shipperId, i.lineId, i.freeDays, i.keyTag, i.keyLocation, i.keyCount, i.noKey,
      ],
    );
    const id = r.rows[0].id;
    await this.event(id, f.id, 'advised', { vin: i.vin, flow: i.flow, unitType: i.unitType, ceu, ...extra }, null, null, source);
    return id;
  }

  async update(id: string, u: Partial<RoroVehicleUpdate>, source: 'web' | 'import' = 'web') {
    const v = await this.lock(id);
    if (v.status === 'cancelled' || v.status === 'delivered' || v.status === 'loaded_on_vessel') throw conflict('roro.errors.closed');
    const advised = v.status === 'expected';
    const COLS: Record<keyof RoroVehicleUpdate, string> = {
      make: 'brand', model: 'model', color: 'color', plate: 'plate', isUsed: 'is_used', unitType: 'unit_type', lengthM: 'length_m', widthM: 'width_m',
      heightM: 'height_m', weightKg: 'weight_t', vesselVisitId: 'vessel_visit_id', pol: 'pol_unlocode', via: 'via_unlocode', pod: 'pod_unlocode',
      blBooking: 'bl_booking', consigneeId: 'consignee_company_id', shipperId: 'shipper_company_id', lineId: 'shipping_line_id', freeDays: 'free_days',
      keyTag: 'key_tag', keyLocation: 'key_location', keyCount: 'key_count', noKey: 'no_key',
    };
    const given = (Object.keys(u) as (keyof RoroVehicleUpdate)[]).filter((k) => u[k] !== undefined);
    if (!advised) {
      const locked = given.filter((k) => !(VEHICLE_FIELDS_AFTER_ARRIVAL as readonly string[]).includes(k));
      if (locked.length) throw invalid(locked[0], 'roro.errors.lockedAfterArrival');
    }
    await this.checkRefs(u, v.facility_id);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const k of given) {
      let to: unknown = u[k];
      if (k === 'weightKg') to = to == null ? null : (to as number) / 1000;
      const from = v[COLS[k]];
      const same = from == null && to == null ? true : from != null && to != null && String(from) === String(to);
      if (same || (typeof from === 'string' && typeof to === 'number' && Number(from) === to)) continue;
      changes[k] = { from: k === 'weightKg' && from != null ? Number(from) * 1000 : from, to: u[k] };
      vals.push(to);
      sets.push(`${COLS[k]} = $${vals.length}`);
    }
    if (!sets.length) return;
    if (given.some((k) => ['unitType', 'lengthM', 'widthM'].includes(k))) {
      const ut = (u.unitType ?? v.unit_type) as RoroUnitType;
      const len = u.lengthM !== undefined ? u.lengthM : num(v.length_m);
      const wid = u.widthM !== undefined ? u.widthM : num(v.width_m);
      vals.push(computeCeu(ut, len, wid));
      sets.push(`ceu = $${vals.length}`);
      if (ut !== v.unit_type) sets.push(`category = NULL`);
    }
    if (u.noKey) sets.push('key_count = NULL');
    await this.db.query(`UPDATE cargo_vehicles SET ${sets.join(', ')} WHERE id = $1`, vals);
    const keyOnly = Object.keys(changes).every((k) => k.startsWith('key') || k === 'noKey');
    await this.event(id, v.facility_id, keyOnly ? 'key' : 'updated', { changes }, null, null, source);
  }

  async cancel(id: string, reason: string) {
    const v = await this.lock(id);
    if (v.status !== 'expected') throw conflict('roro.errors.cancelOnlyAdvised');
    await this.db.query(`UPDATE cargo_vehicles SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, storage_unit_id = NULL WHERE id = $1`, [id, reason]);
    const held = await this.db.query(
      `UPDATE vehicle_holds SET released_at = now(), released_by = ${USER}, release_notes = 'cancelamento do aviso' WHERE vehicle_id = $1 AND released_at IS NULL RETURNING hold_type`,
      [id],
    );
    await this.event(id, v.facility_id, 'cancelled', { reason, releasedHolds: held.rows.map((h) => h.hold_type) });
  }

  // ------------------------------------------------------------------ pátio: alocar e movimentar
  async laneUse(laneId: string, except?: string) {
    const r = (
      await this.db.query(
        `SELECT COALESCE(sum(${CEU}), 0) AS ceu, COALESCE(sum(${LEN}), 0) AS len, count(*)::int AS n
           FROM cargo_vehicles v WHERE v.storage_unit_id = $1 AND v.status IN ${ON_LANE} AND ($2::uuid IS NULL OR v.id <> $2)`,
        [laneId, except ?? null],
      )
    ).rows[0];
    return { ceu: Number(r.ceu), len: Number(r.len), n: r.n };
  }

  async move(id: string, laneId: string, notes: string | null, x: { slot?: number | null; driver?: string | null; lat?: number | null; lng?: number | null } = {}): Promise<string[]> {
    const v = await this.lock(id);
    if (!['expected', 'discharged', 'in_yard', 'held'].includes(v.status)) throw conflict('roro.errors.cannotMove');
    const slot = x.slot ?? null;
    // na mesma faixa só vale como troca de posição
    if (v.storage_unit_id === laneId && (slot == null || slot === v.yard_slot)) throw invalid('laneId', 'roro.errors.sameLane');
    if (v.status === 'expected' && v.short_shipped_at && !v.late_receipt_at) throw conflict('roro.errors.shortShipped');
    const lane = (await this.db.query(`SELECT * FROM storage_units WHERE id = $1 AND facility_id = $2 AND unit_type = 'vehicle_lane' FOR UPDATE`, [laneId, v.facility_id])).rows[0];
    if (!lane) throw invalid('laneId', 'catalog.invalidRef');
    if (lane.status !== 'active') throw invalid('laneId', 'roro.errors.laneBlocked', { lane: lane.code });
    const f = await this.facility(v.facility_id);
    const use = await this.laneUse(laneId, id);
    const ceu = v.ceu != null ? Number(v.ceu) : UNIT_DEFAULTS[v.unit_type as RoroUnitType].ceu;
    const len = v.length_m != null ? Number(v.length_m) : UNIT_DEFAULTS[v.unit_type as RoroUnitType].lengthM;
    const fit = laneFits(
      { ceuCapacity: num(lane.ceu_capacity), lengthM: num(lane.lane_length_m), usedCeu: use.ceu, usedM: use.len + use.n * f.bumperGapM },
      { ceu, lengthM: len },
      f.bumperGapM,
    );
    if (fit === 'ceu') throw invalid('laneId', 'roro.errors.laneFullCeu', { lane: lane.code, free: Number(Math.max(0, Number(lane.ceu_capacity) - use.ceu).toFixed(1)) });
    if (fit === 'length') throw invalid('laneId', 'roro.errors.laneFullLength', { lane: lane.code, free: Number(Math.max(0, Number(lane.lane_length_m) - use.len - use.n * f.bumperGapM).toFixed(1)) });
    const first = v.status === 'expected';
    await this.db.query(
      `UPDATE cargo_vehicles SET storage_unit_id = $2, status = CASE WHEN status IN ('expected','discharged') THEN 'in_yard' ELSE status END,
              arrived_at = COALESCE(arrived_at, now()), yard_slot = $3, yard_lat = $4, yard_lng = $5 WHERE id = $1`,
      [id, laneId, slot, x.lat ?? null, x.lng ?? null],
    );
    if (first) await this.event(id, v.facility_id, 'received', { via: 'yard' });
    const data: Record<string, unknown> = {};
    if (notes) data.notes = notes;
    if (slot != null) data.slot = slot;
    if (v.yard_slot != null) data.fromSlot = v.yard_slot;
    if (x.driver) data.driver = x.driver;
    if (x.lat != null) data.gps = { lat: x.lat, lng: x.lng };
    await this.event(id, v.facility_id, v.storage_unit_id ? 'moved' : 'parked', data, laneId, v.storage_unit_id);
    // célula disputada: outro registro na mesma posição da faixa (sinaliza, não impede: o pátio manda)
    if (slot == null) return [];
    return (
      await this.db.query(`SELECT vin FROM cargo_vehicles WHERE storage_unit_id = $1 AND yard_slot = $2 AND id <> $3 AND status IN ${ON_LANE} ORDER BY vin`, [laneId, slot, id])
    ).rows.map((r) => r.vin);
  }

  // ------------------------------------------------------------------ bloqueios
  private mayHold(t: VehicleHoldType) {
    if (!this.permissions.includes(holdPermission(t))) throw new AppError('roro.errors.holdForbidden', HttpStatus.FORBIDDEN);
  }
  async applyHold(id: string, type: VehicleHoldType, reason: string, source = 'web') {
    this.mayHold(type);
    const v = await this.lock(id);
    if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw conflict('roro.errors.closed');
    const r = await this.db.query(
      `INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, applied_by, source) VALUES (${TENANT}, $1, $2, $3, ${USER}, $4)
       ON CONFLICT DO NOTHING RETURNING id`,
      [id, type, reason, source],
    );
    if (!r.rowCount) throw invalid('holdType', 'roro.errors.holdExists');
    if (type === 'customs') await this.db.query(`UPDATE cargo_vehicles SET customs_released = false WHERE id = $1`, [id]);
    await this.event(id, v.facility_id, 'held', { holdType: type, reason });
    return r.rows[0].id as string;
  }
  /** Importação que chega sem desembaraço: bloqueio aduaneiro preventivo (não pode ser entregue até a liberação). */
  async customsOnArrival(vehicleId: string) {
    const v = (await this.db.query(`SELECT id, facility_id, flow, customs_released FROM cargo_vehicles WHERE id = $1`, [vehicleId])).rows[0];
    if (!v || v.flow !== 'import' || v.customs_released) return false;
    if (!(await this.facility(v.facility_id)).autoCustomsHold) return false;
    const reason = 'Aguardando desembaraço aduaneiro';
    const r = await this.db.query(
      `INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, applied_by, source) VALUES (${TENANT}, $1, 'customs', $2, NULL, 'system') ON CONFLICT DO NOTHING RETURNING id`,
      [v.id, reason],
    );
    if (r.rowCount) await this.event(v.id, v.facility_id, 'held', { holdType: 'customs', reason, auto: true }, null, null, 'system');
    return !!r.rowCount;
  }
  async releaseHold(holdId: string, docType: string | null, docNumber: string | null, notes: string | null) {
    const h = (await this.db.query(`SELECT * FROM vehicle_holds WHERE id = $1 FOR UPDATE`, [holdId])).rows[0];
    if (!h) throw new AppError('roro.errors.holdNotFound', HttpStatus.NOT_FOUND);
    this.mayHold(h.hold_type);
    if (h.released_at) throw conflict('roro.errors.holdReleased');
    if (h.hold_type === 'customs' && !docNumber) throw invalid('docNumber', 'roro.errors.customsDocRequired');
    const v = await this.lock(h.vehicle_id);
    await this.db.query(
      `UPDATE vehicle_holds SET released_at = now(), released_by = ${USER}, release_doc_type = $2, release_doc_number = $3, release_notes = $4 WHERE id = $1`,
      [holdId, docType, docNumber, notes],
    );
    if (h.hold_type === 'customs') await this.db.query(`UPDATE cargo_vehicles SET customs_released = true, customs_doc_number = COALESCE($2, customs_doc_number) WHERE id = $1`, [v.id, docNumber]);
    await this.event(v.id, v.facility_id, 'released', { holdType: h.hold_type, docType, docNumber, notes });
    return v.id as string;
  }

  // ------------------------------------------------------------------ estrutura do pátio
  async yard(facilityId: string): Promise<RoroYardNode[]> {
    await this.facility(facilityId);
    const units = await this.db.query(
      `SELECT su.id, su.unit_type, su.code, su.name, su.parent_id, su.covered, su.status, su.ceu_capacity, su.lane_length_m, su.row_label, su.col_label
         FROM storage_units su WHERE su.facility_id = $1 AND su.unit_type IN ('vehicle_park','vehicle_zone','vehicle_block','vehicle_lane') ORDER BY su.code`,
      [facilityId],
    );
    const gap = (await this.facility(facilityId)).bumperGapM;
    const use = await this.db.query(
      `SELECT v.storage_unit_id AS id, sum(${CEU}) AS ceu, sum(${LEN}) AS len, count(*)::int AS n, array_agg(DISTINCT v.pod_unlocode) FILTER (WHERE v.pod_unlocode IS NOT NULL) AS pods,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM vehicle_troubles t WHERE t.vehicle_id = v.id AND t.resolved_at IS NULL))::int AS troubles,
                count(*) FILTER (WHERE v.yard_slot IS NOT NULL AND EXISTS (SELECT 1 FROM cargo_vehicles o WHERE o.storage_unit_id = v.storage_unit_id
                                 AND o.yard_slot = v.yard_slot AND o.id <> v.id AND o.status IN ${ON_LANE}))::int AS dups
         FROM cargo_vehicles v WHERE v.facility_id = $1 AND v.status IN ${ON_LANE} AND v.storage_unit_id IS NOT NULL GROUP BY 1`,
      [facilityId],
    );
    const u = new Map(use.rows.map((r) => [r.id, r]));
    const kindOf: Record<string, YardKind> = { vehicle_park: 'park', vehicle_zone: 'zone', vehicle_block: 'block', vehicle_lane: 'lane' };
    const nodes = new Map<string, RoroYardNode>();
    const lanes: { lane: RoroLane; parent: string | null }[] = [];
    for (const r of units.rows) {
      if (r.unit_type === 'vehicle_lane') {
        const x = u.get(r.id);
        lanes.push({
          parent: r.parent_id,
          lane: {
            id: r.id, code: r.code, name: r.name, path: '', rowLabel: r.row_label, colLabel: r.col_label, ceuCapacity: num(r.ceu_capacity), lengthM: num(r.lane_length_m),
            usedCeu: x ? Math.round(Number(x.ceu) * 10) / 10 : 0, usedM: x ? Math.round((Number(x.len) + x.n * gap) * 10) / 10 : 0, vehicles: x?.n ?? 0,
            covered: r.covered, status: r.status, pods: x?.pods ?? [], troubles: x?.troubles ?? 0, duplicates: x?.dups ?? 0,
          },
        });
      } else
        nodes.set(r.id, {
          id: r.id, kind: kindOf[r.unit_type], code: r.code, name: r.name, parentId: r.parent_id, covered: r.covered, status: r.status,
          ceuCapacity: 0, usedCeu: 0, vehicles: 0, children: [], lanes: [],
        });
    }
    const roots: RoroYardNode[] = [];
    for (const n of nodes.values()) {
      const p = n.parentId ? nodes.get(n.parentId) : null;
      if (p) p.children.push(n);
      else roots.push(n);
    }
    const pathOf = (id: string | null): string[] => {
      const n = id ? nodes.get(id) : null;
      return n ? [...pathOf(n.parentId), n.code] : [];
    };
    for (const { lane, parent } of lanes) {
      lane.path = [...pathOf(parent), lane.code].join(' › ');
      let n = parent ? nodes.get(parent) : null;
      if (n) n.lanes.push(lane);
      while (n) {
        n.ceuCapacity = (n.ceuCapacity ?? 0) + (lane.status === 'inactive' ? 0 : lane.ceuCapacity ?? 0);
        n.usedCeu = Math.round((n.usedCeu + lane.usedCeu) * 10) / 10;
        n.vehicles += lane.vehicles;
        n = n.parentId ? nodes.get(n.parentId) : null;
      }
    }
    return roots;
  }

  async addUnit(i: { facilityId: string; kind: YardKind; parentId: string | null; code: string; name: string | null; ceuCapacity: number | null; laneLengthM: number | null; covered: boolean; rowLabel: string | null; colLabel: string | null }) {
    await this.facility(i.facilityId);
    const want = YARD_PARENT[i.kind];
    if (want) {
      const p = (await this.db.query(`SELECT unit_type FROM storage_units WHERE id = $1 AND facility_id = $2`, [i.parentId, i.facilityId])).rows[0];
      if (!p || p.unit_type !== YARD_UNIT_TYPE[want]) throw invalid('parentId', 'roro.errors.wrongParent');
    }
    if ((await this.db.query(`SELECT 1 FROM storage_units WHERE facility_id = $1 AND code = $2`, [i.facilityId, i.code])).rowCount)
      throw invalid('code', 'roro.errors.codeTaken');
    const r = await this.db.query(
      `INSERT INTO storage_units (tenant_id, facility_id, parent_id, code, name, unit_type, ceu_capacity, lane_length_m, covered, row_label, col_label, uom)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [i.facilityId, want ? i.parentId : null, i.code, i.name, YARD_UNIT_TYPE[i.kind], i.kind === 'lane' ? i.ceuCapacity : null, i.kind === 'lane' ? i.laneLengthM : null,
       i.covered, i.kind === 'lane' ? i.rowLabel : null, i.kind === 'lane' ? i.colLabel : null, i.kind === 'lane' ? 'un' : null],
    );
    return r.rows[0].id as string;
  }

  async updateUnit(id: string, u: { name?: string | null; ceuCapacity?: number | null; laneLengthM?: number | null; covered?: boolean; rowLabel?: string | null; colLabel?: string | null; status?: string; statusReason?: string | null }) {
    const s = (await this.db.query(`SELECT * FROM storage_units WHERE id = $1 AND unit_type IN ('vehicle_park','vehicle_zone','vehicle_block','vehicle_lane') FOR UPDATE`, [id])).rows[0];
    if (!s) throw unitNotFound();
    const lane = s.unit_type === 'vehicle_lane';
    if (lane) {
      const use = await this.laneUse(id);
      const gap = (await this.facility(s.facility_id)).bumperGapM;
      if (u.status && u.status !== 'active' && u.status !== s.status && use.n && u.status === 'inactive') throw invalid('status', 'roro.errors.laneNotEmpty', { n: use.n });
      if (u.ceuCapacity != null && u.ceuCapacity < use.ceu) throw invalid('ceuCapacity', 'roro.errors.belowUsage', { used: Number(use.ceu.toFixed(1)) });
      if (u.laneLengthM != null && u.laneLengthM < use.len + use.n * gap) throw invalid('laneLengthM', 'roro.errors.belowUsage', { used: Number((use.len + use.n * gap).toFixed(1)) });
      const cap = u.ceuCapacity !== undefined ? u.ceuCapacity : s.ceu_capacity;
      const len = u.laneLengthM !== undefined ? u.laneLengthM : s.lane_length_m;
      if (cap == null && len == null) throw invalid('ceuCapacity', 'roro.errors.laneCapacity');
    } else if (u.status === 'inactive') {
      const kids = (await this.db.query(`SELECT count(*)::int n FROM storage_units WHERE parent_id = $1 AND status <> 'inactive'`, [id])).rows[0].n;
      if (kids) throw invalid('status', 'roro.errors.hasChildren', { n: kids });
    }
    const map: Record<string, string> = { name: 'name', covered: 'covered', status: 'status', statusReason: 'status_reason' };
    if (lane) Object.assign(map, { ceuCapacity: 'ceu_capacity', laneLengthM: 'lane_length_m', rowLabel: 'row_label', colLabel: 'col_label' });
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, col] of Object.entries(map)) {
      const val = (u as Record<string, unknown>)[k];
      if (val === undefined) continue;
      vals.push(val);
      sets.push(`${col} = $${vals.length}`);
    }
    if (sets.length) await this.db.query(`UPDATE storage_units SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
  }

  async laneVehicles(id: string): Promise<RoroVehicleRow[]> {
    const s = (await this.db.query(`SELECT 1 FROM storage_units WHERE id = $1 AND unit_type = 'vehicle_lane'`, [id])).rowCount;
    if (!s) throw unitNotFound();
    const r = await this.db.query(
      `SELECT ${this.rowSelect} FROM cargo_vehicles v ${this.rowJoins} WHERE v.storage_unit_id = $1 AND v.status IN ${ON_LANE} ORDER BY v.arrived_at, v.vin`,
      [id],
    );
    return r.rows.map((x) => this.row(x));
  }
}

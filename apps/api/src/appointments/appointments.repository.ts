import { savChecks } from '../sav/sav-checks';
import { roroCarrierChecks, roroGate } from '../roro/carrier-checks';
import { HttpStatus } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  APPT_TABS,
  APPT_TAB_STATUSES,
  HOLDING_STATUSES,
  containerSize,
  UPCOMING_STATUSES,
  unitRule,
  type AppointmentCheck,
  type AppointmentDetail,
  type AppointmentDraft,
  type AppointmentEvent,
  type AppointmentFormOptions,
  type AppointmentItem,
  type AppointmentListItem,
  type AppointmentResources,
  type ApptTab,
  type BookingInfo,
  type CheckResult,
  type SlotOption,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { FOLD, foldJs } from '../common/audit-history';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const ymd = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
const sqlList = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');

export const apptNotFound = () => new AppError('appointments.errors.notFound', HttpStatus.NOT_FOUND);

const BASE = `
  SELECT a.*, s.starts_at, upper(s.period) AS ends_at, o.id AS op_id, o.code AS op_code, o.name AS op_name,
         COALESCE(c.trade_name, c.legal_name) AS company_name, d.full_name AS driver_name, d.cpf AS driver_cpf,
         d.id_document_type, d.id_document_number, d.phone AS driver_phone, ve.plate, tr.plate AS trailer_plate,
         uc.name AS created_by_name,
         (SELECT string_agg(COALESCE(i.container_number, i.cargo_description, i.booking_number), ', ' ORDER BY i.container_number NULLS LAST, i.cargo_description)
            FROM appointment_items i WHERE i.appointment_id = a.id) AS units,
         (SELECT string_agg(DISTINCT COALESCE(NULLIF(concat_ws(' ', i.customs_doc_type, i.customs_doc_number), ''),
                                              'Booking ' || i.booking_number, 'BL ' || i.bl_number), ', ')
            FROM appointment_items i WHERE i.appointment_id = a.id) AS docs,
         (SELECT array_agg(DISTINCT h.hold_type) FROM appointment_items i
            JOIN cargo_holds h ON h.active AND h.facility_id = a.facility_id AND h.container_number = i.container_number
           WHERE i.appointment_id = a.id) AS holds,
         ARRAY(SELECT cv.vin FROM carrier_load_items cl JOIN cargo_vehicles cv ON cv.id = cl.cargo_vehicle_id
                WHERE cl.appointment_id = a.id ORDER BY cl.seq, cv.vin) AS roro_vins
    FROM appointments a
    JOIN time_slots s ON s.id = a.slot_id
    JOIN operation_types o ON o.id = s.operation_type_id
    JOIN companies c ON c.id = a.company_id
    LEFT JOIN drivers d ON d.id = a.driver_id
    LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
    LEFT JOIN trailers tr ON tr.id = a.trailer_id
    LEFT JOIN users uc ON uc.id = a.created_by`;

function toItem(r: Record<string, any>): AppointmentListItem {
  return {
    id: r.id,
    reference: r.reference,
    status: r.status,
    slotId: r.slot_id,
    startsAt: iso(r.starts_at)!,
    endsAt: iso(r.ends_at)!,
    operationTypeId: r.op_id,
    operationTypeCode: r.op_code,
    operationTypeName: r.op_name,
    companyId: r.company_id,
    companyName: r.company_name,
    driverName: r.driver_name,
    plate: r.plate,
    trailerPlate: r.trailer_plate,
    units: r.units,
    docs: r.docs,
    holds: r.holds ?? [],
    isPriority: r.is_priority,
    eta: iso(r.eta),
  };
}

type Ctx = {
  facility: { id: string; timezone: string; name: string };
  op: { id: string; code: string; name: string; cargo_kind: string };
  slot: Record<string, any> | null;
  result: CheckResult;
  itemVisits: (string | null)[];
  /** Registro eletrônico usado por item (operações do SAV que pedem). */
  registrations: (string | null)[];
  /** Ro-Ro: os veículos da cegonha, na ordem da lista. */
  roroVehicles: string[];
};

export class AppointmentsRepository {
  constructor(private readonly db: PoolClient) {}

  /** Usuário de transportadora só vê e agenda para a própria empresa. */
  async scope(): Promise<string | null> {
    const r = await this.db.query(`SELECT company_id FROM users WHERE id = NULLIF(current_setting('app.user_id', true), '')::uuid`);
    return r.rows[0]?.company_id ?? null;
  }

  private async facility(id: string) {
    const r = await this.db.query(`SELECT id, timezone, name FROM facilities WHERE id = $1`, [id]);
    if (!r.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
    return r.rows[0] as { id: string; timezone: string; name: string };
  }

  private async dayBounds(facilityId: string, date: string) {
    const f = await this.facility(facilityId);
    const b = (await this.db.query(`SELECT ($1::date)::timestamp AT TIME ZONE $2 AS s, ($1::date + 1)::timestamp AT TIME ZONE $2 AS e`, [date, f.timezone])).rows[0];
    return { f, s: b.s as Date, e: b.e as Date };
  }

  /* ---------------------------------------------------------------- */
  /* Lista                                                             */
  /* ---------------------------------------------------------------- */

  async list(o: { facilityId: string; date: string; tab: ApptTab; q: string; operationTypeId: string | null; companyId: string | null; page: number; pageSize: number }) {
    const { s, e } = await this.dayBounds(o.facilityId, o.date);
    const params: unknown[] = [o.facilityId, s, e];
    const conds = ['a.facility_id = $1', 's.starts_at >= $2', 's.starts_at < $3'];
    if (o.operationTypeId) {
      params.push(o.operationTypeId);
      conds.push(`s.operation_type_id = $${params.length}`);
    }
    if (o.companyId) {
      params.push(o.companyId);
      conds.push(`a.company_id = $${params.length}`);
    }
    if (o.q) {
      params.push(`%${foldJs(o.q)}%`);
      const p = `$${params.length}`;
      params.push(`%${o.q.toUpperCase().replace(/[\s.\-/]/g, '')}%`);
      const pu = `$${params.length}`;
      conds.push(`(a.reference ILIKE ${p} OR ve.plate LIKE ${pu} OR tr.plate LIKE ${pu} OR ${FOLD('d.full_name')} LIKE ${p}
                   OR EXISTS (SELECT 1 FROM appointment_items i WHERE i.appointment_id = a.id AND (
                        i.container_number LIKE ${pu} OR i.booking_number LIKE ${pu} OR i.bl_number LIKE ${pu}
                        OR regexp_replace(coalesce(i.customs_doc_number, ''), '[^0-9A-Za-z]', '', 'g') ILIKE ${pu}
                        OR ${FOLD("coalesce(i.cargo_description, '')")} LIKE ${p})))`);
    }
    const where = conds.join(' AND ');
    const from = `FROM appointments a JOIN time_slots s ON s.id = a.slot_id LEFT JOIN drivers d ON d.id = a.driver_id
                  LEFT JOIN vehicles ve ON ve.id = a.vehicle_id LEFT JOIN trailers tr ON tr.id = a.trailer_id WHERE ${where}`;
    const sel = APPT_TABS.map((t) =>
      APPT_TAB_STATUSES[t] ? `count(*) FILTER (WHERE a.status IN (${sqlList(APPT_TAB_STATUSES[t]!)}))::int AS "${t}"` : `count(*)::int AS "${t}"`,
    );
    const counts = (await this.db.query(`SELECT ${sel.join(', ')} ${from}`, params)).rows[0];
    const tabSql = APPT_TAB_STATUSES[o.tab] ? `a.status IN (${sqlList(APPT_TAB_STATUSES[o.tab]!)})` : 'true';
    const rows = await this.db.query(
      `${BASE} WHERE ${where} AND ${tabSql}
        ORDER BY s.starts_at, a.reference LIMIT ${o.pageSize} OFFSET ${(o.page - 1) * o.pageSize}`,
      params,
    );
    return { items: rows.rows.map(toItem), total: counts[o.tab] as number, counts };
  }

  /* ---------------------------------------------------------------- */
  /* Opções do formulário                                              */
  /* ---------------------------------------------------------------- */

  /** Tipos de operação com janela no terminal, transportadoras e navios em escala. */
  async formOptions(facilityId: string, scope: string | null): Promise<AppointmentFormOptions> {
    await this.facility(facilityId);
    const [ops, carriers, vessels] = await Promise.all([
      this.db.query(
        `SELECT o.id, o.code, o.name, o.cargo_kind FROM operation_types o
          WHERE EXISTS (SELECT 1 FROM slot_templates t WHERE t.operation_type_id = o.id AND t.facility_id = $1 AND t.active)
          ORDER BY CASE o.code WHEN 'IMP_FULL' THEN 1 WHEN 'EXP_FULL' THEN 2 WHEN 'EMPTY_PICKUP' THEN 3 WHEN 'EMPTY_RETURN' THEN 4 ELSE 9 END, o.name`,
        [facilityId],
      ),
      this.db.query(
        `SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies
          WHERE company_type = 'trucking' AND status = 'active' AND ($1::uuid IS NULL OR id = $1) ORDER BY 2`,
        [scope],
      ),
      this.db.query(
        `SELECT v.id, v.visit_ref || ' · ' || s.name AS label, v.phase FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id
          WHERE v.facility_id = $1 AND v.phase IN ('created', 'inbound', 'arrived', 'working') ORDER BY COALESCE(v.eta, v.created_at)`,
        [facilityId],
      ),
    ]);
    return {
      operationTypes: ops.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, cargoKind: x.cargo_kind })),
      carriers: carriers.rows,
      vessels: vessels.rows,
      ownCompanyId: scope,
      roro: await roroGate(this.db, facilityId, null),
    };
  }

  async resources(companyId: string): Promise<AppointmentResources> {
    const [d, v, t] = await Promise.all([
      this.db.query(
        `SELECT d.id, d.full_name || ' · ' || CASE WHEN d.id_document_type = 'CPF'
                  THEN regexp_replace(d.cpf, '^(\\d{3})(\\d{3})(\\d{3})(\\d{2})$', '\\1.\\2.\\3-\\4')
                  ELSE d.id_document_type || ' ' || d.id_document_number END AS label,
                CASE WHEN d.status <> 'active' THEN d.status WHEN d.identity_status <> 'verified' THEN d.identity_status END AS status,
                d.cnh_expires_on
           FROM drivers d JOIN driver_companies dc ON dc.driver_id = d.id AND dc.company_id = $1
          WHERE d.deleted_at IS NULL AND (dc.valid_to IS NULL OR dc.valid_to >= current_date)
          ORDER BY d.full_name`,
        [companyId],
      ),
      this.db.query(`SELECT id, plate AS label, NULLIF(status, 'active') AS status, vehicle_type FROM vehicles WHERE company_id = $1 ORDER BY plate`, [companyId]),
      this.db.query(`SELECT id, plate AS label, NULLIF(status, 'active') AS status, trailer_type FROM trailers WHERE company_id = $1 ORDER BY plate`, [companyId]),
    ]);
    return {
      drivers: d.rows.map((x) => ({ id: x.id, label: x.label, status: x.status, note: ymd(x.cnh_expires_on) })),
      vehicles: v.rows.map((x) => ({ id: x.id, label: x.label, status: x.status, note: x.vehicle_type })),
      trailers: t.rows.map((x) => ({ id: x.id, label: x.label, status: x.status, note: x.trailer_type })),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Checagens                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * Confere tudo o que o agendamento precisa: janela, motorista, veículo, bloqueios, carga e janela do navio.
   * Erros de preenchimento viram 400 com campos; o resto vira a lista de checagens.
   */
  async evaluate(d: AppointmentDraft & { companyId: string }, ignoreId: string | null = null): Promise<Ctx> {
    const facility = await this.facility(d.facilityId);
    const opR = await this.db.query(`SELECT id, code, name, cargo_kind FROM operation_types WHERE id = $1`, [d.operationTypeId]);
    if (!opR.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { operationTypeId: 'catalog.invalidRef' });
    const op = opR.rows[0];
    const rule = unitRule(op.code, op.cargo_kind);

    // Ro-Ro: a carga é a lista de VINs; a descrição do item sai dela
    if (d.vins?.length && rule.itemKind === 'vehicle' && d.items[0] && !d.items[0].description) {
      d.items[0].description = `${d.vins.length} ${d.vins.length === 1 ? 'veículo' : 'veículos'} Ro-Ro`;
      d.items[0].packages = d.vins.length;
    }
    // preenchimento da carga conforme o tipo de operação
    const fields: Record<string, string> = {};
    if (d.items.length > rule.maxItems) fields.items = 'appointments.errors.tooManyItems';
    const seen = new Set<string>();
    d.items.forEach((it, i) => {
      const f = (k: string, code = 'validation.required') => (fields[`items.${i}.${k}`] = code);
      if (rule.container === 'required' && !it.containerNumber) f('containerNumber');
      if (rule.container === 'none' && it.containerNumber) it.containerNumber = null;
      if (rule.booking === 'required' && !it.bookingNumber && !d.vesselVisitId) f('bookingNumber');
      if (rule.description === 'required' && !it.description) f('description');
      if (it.customsDocNumber && !it.customsDocType) f('customsDocType');
      if (it.containerNumber) {
        if (seen.has(it.containerNumber)) f('containerNumber', 'appointments.errors.sameContainer');
        seen.add(it.containerNumber);
      }
    });
    // tipo ISO: o informado ou o do pátio; dois contêineres na mesma carreta só se os dois forem de 20'
    if (rule.container !== 'none') {
      const nums = d.items.map((i) => i.containerNumber).filter((x): x is string => Boolean(x));
      const yardIso = nums.length
        ? new Map<string, string>(
            (await this.db.query(`SELECT container_number, iso_type FROM yard_inventory WHERE facility_id = $1 AND container_number = ANY($2) AND departed_at IS NULL AND iso_type IS NOT NULL`, [d.facilityId, nums])).rows.map(
              (x) => [x.container_number, x.iso_type],
            ),
          )
        : new Map<string, string>();
      d.items.forEach((it) => {
        if (!it.isoType && it.containerNumber && yardIso.has(it.containerNumber)) it.isoType = yardIso.get(it.containerNumber)!;
      });
      if (d.items.length > 1) {
        d.items.forEach((it, i) => {
          const size = containerSize(it.isoType);
          if (size === null) fields[`items.${i}.isoType`] = 'appointments.errors.isoRequired';
          else if (size !== 20) fields[`items.${i}.isoType`] = 'appointments.errors.onlyTwenty';
        });
      }
    }
    const company = await this.db.query(`SELECT id, status FROM companies WHERE id = $1 AND company_type = 'trucking'`, [d.companyId]);
    if (!company.rowCount) fields.companyId = 'catalog.invalidRef';
    // devolve o tipo ISO achado no pátio para o formulário mostrar
    if (Object.keys(fields).length) {
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields, { details: { isoTypes: d.items.map((i) => i.isoType ?? null) } });
    }

    const checks: AppointmentCheck[] = [];
    const add = (key: string, level: AppointmentCheck['level'], values?: AppointmentCheck['values']) => checks.push({ key, level, values });

    // janela
    let slot: Record<string, any> | null = null;
    if (d.slotId) {
      const s = await this.db.query(`SELECT v.*, upper(v.period) AS ends_at FROM v_time_slots v WHERE v.id = $1`, [d.slotId]);
      slot = s.rows[0] ?? null;
      if (!slot || slot.facility_id !== d.facilityId || slot.operation_type_id !== d.operationTypeId) {
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { slotId: 'appointments.errors.slotMismatch' });
      }
      const a = (await this.db.query(`SELECT * FROM slot_availability($1, $2, $3, $4)`, [d.slotId, d.companyId, d.isPriority, ignoreId])).rows[0];
      if (a.reason) add(`slot.${a.reason}`, 'error', { quota: a.quota ?? 0 });
      else add('slot.ok', 'ok', { free: a.free });
    }
    const at: Date = slot ? slot.starts_at : new Date();
    const atEnd: Date = slot ? new Date(new Date(slot.ends_at).getTime() - 1000) : new Date();

    // empresa bloqueada
    if (company.rows[0].status !== 'active') add('company.inactive', 'error');

    // motorista
    if (d.driverId) {
      const r = await this.db.query(
        `SELECT d.*, EXISTS (SELECT 1 FROM driver_companies dc WHERE dc.driver_id = d.id AND dc.company_id = $2
                               AND (dc.valid_from IS NULL OR dc.valid_from <= $3::date) AND (dc.valid_to IS NULL OR dc.valid_to >= $3::date)) AS linked
           FROM drivers d WHERE d.id = $1 AND d.deleted_at IS NULL`,
        [d.driverId, d.companyId, at],
      );
      const drv = r.rows[0];
      if (!drv) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { driverId: 'catalog.invalidRef' });
      if (!drv.linked) add('driver.notLinked', 'error');
      if (drv.status !== 'active') add('driver.inactive', 'error');
      if (drv.identity_status === 'rejected' || drv.identity_status === 'expired') add('driver.identityRejected', 'error');
      else if (drv.identity_status === 'pending') add('driver.identityPending', 'warn');
      else add('driver.identityOk', 'ok');
      const cnh = ymd(drv.cnh_expires_on);
      const day = ymd(at)!;
      if (!cnh) add('driver.cnhMissing', 'warn');
      else if (cnh < day) add('driver.cnhExpired', 'error', { date: cnh });
      else if (cnh < new Date(Date.parse(day) + 30 * 86400000).toISOString().slice(0, 10)) add('driver.cnhExpiring', 'warn', { date: cnh });
      else add('driver.cnhOk', 'ok', { date: cnh });

      const req = await this.db.query(
        `SELECT r.title,
                EXISTS (SELECT 1 FROM driver_compliance c WHERE c.driver_id = $1 AND c.requirement_id = r.id AND c.passed
                          AND (c.expires_at IS NULL OR c.expires_at > $3)) AS done
           FROM compliance_requirements r
          WHERE r.active AND (r.facility_id IS NULL OR r.facility_id = $2) AND r.req_type IN ('video', 'quiz', 'terms', 'training')
          ORDER BY r.title`,
        [d.driverId, d.facilityId, at],
      );
      const missing = req.rows.filter((x) => !x.done).map((x) => x.title);
      if (req.rowCount && missing.length) add('driver.complianceMissing', 'warn', { items: missing.join(', ') });
      else if (req.rowCount) add('driver.complianceOk', 'ok');

      const gp = await this.db.query(
        `SELECT pass_number, valid_to FROM gate_passes WHERE driver_id = $1 AND facility_id = $2 AND status = 'active'
            AND valid_from <= $3 AND (valid_to IS NULL OR valid_to > $3) ORDER BY valid_to DESC NULLS FIRST LIMIT 1`,
        [d.driverId, d.facilityId, at],
      );
      if (gp.rowCount) add('driver.gatePassOk', 'ok', { number: gp.rows[0].pass_number });
      else add('driver.gatePassMissing', 'warn');
    }

    // veículo e carreta
    if (d.vehicleId) {
      const v = (await this.db.query(`SELECT * FROM vehicles WHERE id = $1`, [d.vehicleId])).rows[0];
      if (!v) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vehicleId: 'catalog.invalidRef' });
      if (v.status !== 'active') add('vehicle.blocked', 'error', { plate: v.plate });
      else if (v.crlv_expires_on && ymd(v.crlv_expires_on)! < ymd(at)!) add('vehicle.crlvExpired', 'error', { plate: v.plate, date: ymd(v.crlv_expires_on)! });
      else add('vehicle.ok', 'ok', { plate: v.plate });
      if (v.company_id && v.company_id !== d.companyId) add('vehicle.otherCompany', 'warn', { plate: v.plate });
    }
    if (d.trailerId) {
      const t = (await this.db.query(`SELECT * FROM trailers WHERE id = $1`, [d.trailerId])).rows[0];
      if (!t) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { trailerId: 'catalog.invalidRef' });
      if (t.status && t.status !== 'active') add('trailer.blocked', 'error', { plate: t.plate });
    }

    // lista de bloqueio do terminal (motorista, veículo ou transportadora)
    const bl = await this.db.query(
      `SELECT b.reason, CASE WHEN b.driver_id = $1 THEN 'driver' WHEN b.vehicle_id = $2 THEN 'vehicle' ELSE 'company' END AS target
         FROM blocklist_entries b
        WHERE (b.facility_id IS NULL OR b.facility_id = $4) AND b.starts_at <= $5 AND (b.ends_at IS NULL OR b.ends_at > $5)
          AND (b.driver_id = $1 OR b.vehicle_id = $2 OR b.company_id = $3)`,
      [d.driverId ?? null, d.vehicleId ?? null, d.companyId, d.facilityId, at],
    );
    for (const b of bl.rows) add(`blocklist.${b.target}`, 'error', { reason: b.reason });
    if (!bl.rowCount && (d.driverId || d.vehicleId)) add('blocklist.none', 'ok');

    // carga
    const containers = d.items.map((i) => i.containerNumber).filter((x): x is string => Boolean(x));
    let pending = false;
    const itemVisits: (string | null)[] = d.items.map(() => null);
    if (containers.length) {
      const dup = await this.db.query(
        `SELECT i.container_number, a.reference FROM appointment_items i JOIN appointments a ON a.id = i.appointment_id
          WHERE i.container_number = ANY($1) AND a.status IN (${sqlList(HOLDING_STATUSES)}) AND a.id IS DISTINCT FROM $2`,
        [containers, ignoreId],
      );
      for (const x of dup.rows) add('unit.duplicate', 'error', { container: x.container_number, ref: x.reference });
      const holds = await this.db.query(`SELECT * FROM container_holds($1, $2)`, [d.facilityId, containers]);
      for (const h of holds.rows) add(`hold.${h.hold_type}`, 'warn', { container: h.container_number, ref: h.external_ref ?? '' });
      if (holds.rowCount) pending = true;
      else if (rule.vessel === 'import' || rule.customsDoc !== 'none') add('release.ok', 'ok');
    }

    let booking: BookingInfo | null = null;
    let visitId: string | null = null;
    let lineId: string | null = null;
    let kinds: string[] = [];

    if (rule.vessel === 'import') {
      const y = await this.db.query(
        `SELECT y.container_number, y.vessel_visit_id, su.code AS location, v.visit_ref, y.status
           FROM yard_inventory y LEFT JOIN storage_units su ON su.id = y.storage_unit_id LEFT JOIN vessel_visits v ON v.id = y.vessel_visit_id
          WHERE y.facility_id = $1 AND y.container_number = ANY($2) AND y.departed_at IS NULL`,
        [d.facilityId, containers],
      );
      for (const c of containers) {
        const row = y.rows.find((x) => x.container_number === c);
        if (row) add('unit.inYard', 'ok', { container: c, location: row.location ?? '—' });
        else add('unit.notInYard', 'warn', { container: c });
      }
      const visits = [...new Set(y.rows.map((x) => x.vessel_visit_id).filter(Boolean))] as string[];
      d.items.forEach((it, i) => (itemVisits[i] = y.rows.find((x) => x.container_number === it.containerNumber)?.vessel_visit_id ?? null));
      if (visits.length) {
        visitId = visits[0];
        kinds = ['import_delivery'];
      }
    }

    if (rule.vessel === 'export' || rule.vessel === 'empty_pickup') {
      const nbr = d.items.find((i) => i.bookingNumber)?.bookingNumber ?? null;
      if (nbr) {
        const b = await this.db.query(
          `SELECT b.id, b.booking_number, b.status, b.shipping_line_id, COALESCE(l.trade_name, l.legal_name) AS line_name,
                  b.vessel_visit_id, v.visit_ref, vs.name AS vessel_name, v.facility_id, w.dry_cutoff_at, w.reefer_cutoff_at, w.begin_receive_at
             FROM bookings b JOIN companies l ON l.id = b.shipping_line_id
             LEFT JOIN vessel_visits v ON v.id = b.vessel_visit_id LEFT JOIN vessels vs ON vs.id = v.vessel_id
             LEFT JOIN LATERAL vessel_visit_windows(v.id, b.shipping_line_id) w ON true
            WHERE b.booking_number = $1
            ORDER BY (v.facility_id = $2) DESC NULLS LAST, b.created_at DESC LIMIT 1`,
          [nbr, d.facilityId],
        );
        const x = b.rows[0];
        if (x) {
          booking = {
            id: x.id, bookingNumber: x.booking_number, lineId: x.shipping_line_id, lineName: x.line_name, vesselVisitId: x.vessel_visit_id,
            visitRef: x.visit_ref, vesselName: x.vessel_name, dryCutoffAt: iso(x.dry_cutoff_at), reeferCutoffAt: iso(x.reefer_cutoff_at),
            beginReceiveAt: iso(x.begin_receive_at),
          };
          if (x.status !== 'active') add('booking.inactive', 'error', { booking: x.booking_number });
          else if (x.vessel_visit_id && x.facility_id !== d.facilityId) add('booking.otherFacility', 'error', { booking: x.booking_number });
          else add('booking.found', 'ok', { booking: x.booking_number, line: x.line_name, vessel: x.vessel_name ? `${x.visit_ref} ${x.vessel_name}` : '—' });
          visitId = x.vessel_visit_id;
          lineId = x.shipping_line_id;
        } else if (d.vesselVisitId) {
          add('booking.notFound', 'warn', { booking: nbr });
        } else {
          add('booking.needVessel', 'error', { booking: nbr });
        }
      }
      if (!visitId && d.vesselVisitId) {
        const v = await this.db.query(`SELECT id, shipping_line_id FROM vessel_visits WHERE id = $1 AND facility_id = $2`, [d.vesselVisitId, d.facilityId]);
        if (!v.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vesselVisitId: 'catalog.invalidRef' });
        visitId = v.rows[0].id;
        lineId = lineId ?? v.rows[0].shipping_line_id;
      }
      if (rule.vessel === 'empty_pickup') kinds = ['empty_pickup'];
      else {
        const k = new Set<string>();
        for (const it of d.items) k.add(it.isDangerous ? 'export_hazard' : it.isReefer ? 'export_reefer' : 'export_dry');
        kinds = [...k];
      }
      if (visitId) d.items.forEach((_, i) => (itemVisits[i] = visitId));
    }

    // janela do navio no horário escolhido (na chegada e no fim da janela)
    if (visitId && kinds.length) {
      const v = (await this.db.query(`SELECT visit_ref, s.name FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id WHERE v.id = $1`, [visitId])).rows[0];
      const label = `${v.visit_ref} ${v.name}`;
      if (slot) {
        let bad: string | null = null;
        for (const k of kinds) {
          for (const t of [at, atEnd]) {
            const r = (await this.db.query(`SELECT vessel_gate_check($1, $2, $3, $4) AS r`, [visitId, lineId, k, t])).rows[0].r;
            if (r && !bad) bad = r;
          }
        }
        if (bad) add(`vessel.${bad}`, 'error', { vessel: label });
        else add('vessel.ok', 'ok', { vessel: label });
      } else {
        add('vessel.pickSlot', 'info', { vessel: label });
      }
    }

    // SAV: chave da operação e passos anteriores (NF, booking, registro eletrônico, averbação)
    const sav = await savChecks(this.db, d, op.code, add, ignoreId);
    if (sav.pending) pending = true;
    // Ro-Ro: cada VIN da cegonha no terminal, no fluxo certo, sem bloqueio e fora de outro agendamento
    const roroVehicles = rule.itemKind === 'vehicle' ? await roroCarrierChecks(this.db, d.facilityId, op.code, d.vins ?? [], add, ignoreId) : [];

    const blocking = checks.some((c) => c.level === 'error');
    return {
      facility,
      op,
      slot,
      itemVisits,
      registrations: sav.registrations,
      roroVehicles,
      result: {
        checks,
        blocking,
        status: pending ? 'pending_release' : 'confirmed',
        rule,
        booking,
        vesselVisitId: visitId,
        lineId,
        vesselKind: kinds[0] ?? null,
      },
    };
  }

  /** Janelas do dia para o tipo de operação, com vagas para esta transportadora e a regra do navio. */
  async availability(o: {
    facilityId: string; operationTypeId: string; date: string; companyId: string; priority: boolean;
    vesselVisitId: string | null; lineId: string | null; kind: string | null; ignoreId: string | null;
  }): Promise<SlotOption[]> {
    const { s, e } = await this.dayBounds(o.facilityId, o.date);
    await this.db.query(`SELECT sync_time_slots($1, $2::date, $2::date)`, [o.facilityId, o.date]);
    const r = await this.db.query(
      `SELECT v.id, v.starts_at, upper(v.period) AS ends_at, v.effective_capacity, v.booked, a.free, a.reason,
              CASE WHEN $6::uuid IS NULL OR $8::text IS NULL THEN NULL
                   ELSE COALESCE(vessel_gate_check($6, $7, $8, v.starts_at), vessel_gate_check($6, $7, $8, upper(v.period) - interval '1 second')) END AS vessel_reason
         FROM v_time_slots v, LATERAL slot_availability(v.id, $4, $5, $9) a
        WHERE v.facility_id = $1 AND v.operation_type_id = $10 AND v.starts_at >= $2 AND v.starts_at < $3
        ORDER BY v.starts_at`,
      [o.facilityId, s, e, o.companyId, o.priority, o.vesselVisitId, o.lineId, o.kind, o.ignoreId, o.operationTypeId],
    );
    return r.rows.map((x) => ({
      slotId: x.id,
      startsAt: iso(x.starts_at)!,
      endsAt: iso(x.ends_at)!,
      capacity: x.effective_capacity,
      booked: x.booked,
      free: Math.max(0, x.free),
      reason: x.reason,
      vesselReason: x.vessel_reason,
    }));
  }

  /* ---------------------------------------------------------------- */
  /* Detalhe                                                           */
  /* ---------------------------------------------------------------- */

  async row(id: string) {
    const r = await this.db.query(`${BASE} WHERE a.id = $1`, [id]);
    return r.rows[0] as Record<string, any> | undefined;
  }

  async items(id: string): Promise<AppointmentItem[]> {
    const r = await this.db.query(
      `SELECT i.*, v.visit_ref FROM appointment_items i LEFT JOIN vessel_visits v ON v.id = i.vessel_visit_id
        WHERE i.appointment_id = $1 ORDER BY i.container_number NULLS LAST, i.id`,
      [id],
    );
    return r.rows.map((x) => ({
      id: x.id,
      itemKind: x.item_kind,
      containerNumber: x.container_number,
      isoType: x.iso_type,
      bookingNumber: x.booking_number,
      blNumber: x.bl_number,
      customsDocType: x.customs_doc_type,
      customsDocNumber: x.customs_doc_number,
      isReefer: x.is_reefer,
      isDangerous: x.is_dangerous,
      imoClass: x.imo_class,
      unNumber: x.un_number,
      description: x.cargo_description,
      packages: x.packages,
      grossWeightKg: x.gross_weight_kg === null ? null : Number(x.gross_weight_kg),
      vesselVisitId: x.vessel_visit_id,
      visitRef: x.visit_ref,
      sealNumber: x.seal_expected,
      vgmKg: x.vgm_kg === null ? null : Number(x.vgm_kg),
    }));
  }

  async events(id: string): Promise<AppointmentEvent[]> {
    const r = await this.db.query(
      `SELECT e.*, u.name AS actor_name FROM appointment_events e LEFT JOIN users u ON u.id = e.actor_id
        WHERE e.appointment_id = $1 ORDER BY e.occurred_at, e.id`,
      [id],
    );
    return r.rows.map((x) => ({
      id: String(x.id),
      event: x.details?.event ?? 'status',
      fromStatus: x.from_status,
      toStatus: x.to_status,
      source: x.source,
      actorName: x.actor_name,
      details: x.details ?? {},
      occurredAt: iso(x.occurred_at)!,
    }));
  }

  /** Rascunho a partir de um agendamento gravado (para checar de novo ou remarcar). */
  draftOf(r: Record<string, any>, items: AppointmentItem[], slotId: string): AppointmentDraft & { companyId: string } {
    return {
      facilityId: r.facility_id,
      operationTypeId: r.op_id,
      companyId: r.company_id,
      driverId: r.driver_id,
      vehicleId: r.vehicle_id,
      trailerId: r.trailer_id,
      slotId,
      vesselVisitId: items.find((i) => i.vesselVisitId)?.vesselVisitId ?? null,
      isPriority: r.is_priority,
      notes: r.notes,
      savOperation: r.sav_operation ?? null,
      vins: r.roro_vins ?? [],
      items: items.map((i) => ({
        containerNumber: i.containerNumber, isoType: i.isoType, bookingNumber: i.bookingNumber, blNumber: i.blNumber,
        customsDocType: (i.customsDocType as any) ?? null, customsDocNumber: i.customsDocNumber, isReefer: i.isReefer, isDangerous: i.isDangerous,
        imoClass: i.imoClass, unNumber: i.unNumber, description: i.description, packages: i.packages, grossWeightKg: i.grossWeightKg,
        sealNumber: i.sealNumber, vgmKg: i.vgmKg,
      })),
    };
  }

  async find(id: string, opts: { canChange: boolean; showQr: boolean }): Promise<AppointmentDetail | null> {
    const r = await this.row(id);
    if (!r) return null;
    const [items, events] = await Promise.all([this.items(id), this.events(id)]);
    const upcoming = UPCOMING_STATUSES.includes(r.status) && new Date(r.ends_at).getTime() > Date.now();
    let checks: AppointmentCheck[] = [];
    if (upcoming) {
      try {
        checks = (await this.evaluate(this.draftOf(r, items, r.slot_id), id)).result.checks.filter((c) => !c.key.startsWith('slot.'));
      } catch {
        checks = [];
      }
    }
    const doc = r.id_document_type === 'CPF' && r.driver_cpf
      ? `CPF ${String(r.driver_cpf).replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')}`
      : r.id_document_number ? `${r.id_document_type} ${r.id_document_number}` : null;
    return {
      ...toItem(r),
      facilityId: r.facility_id,
      driverId: r.driver_id,
      vehicleId: r.vehicle_id,
      trailerId: r.trailer_id,
      driverDocument: doc,
      driverPhone: r.driver_phone,
      items,
      checks,
      events,
      qrToken: opts.showQr && upcoming ? r.qr_token : null,
      notes: r.notes,
      cancelReason: r.cancel_reason,
      createdVia: r.created_via,
      createdAt: iso(r.created_at)!,
      createdByName: r.created_by_name,
      rescheduleCount: r.reschedule_count,
      canChange: opts.canChange && upcoming,
      roro: await this.roro(id),
    };
  }

  /** Ro-Ro: VINs da cegonha com a conferência do gate e o handover. */
  private async roro(id: string): Promise<AppointmentDetail['roro']> {
    const r = await this.db.query(
      `SELECT v.id, v.vin, v.brand, v.model, v.color, v.status AS vstatus, c.status, c.gate_check, c.gate_note,
              ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY 1) AS holds
         FROM carrier_load_items c JOIN cargo_vehicles v ON v.id = c.cargo_vehicle_id WHERE c.appointment_id = $1 ORDER BY c.seq, v.vin`,
      [id],
    );
    if (!r.rowCount) return null;
    const h = (await this.db.query(`SELECT signer_name, done_at FROM roro_handovers WHERE appointment_id = $1`, [id])).rows[0];
    return {
      vehicles: r.rows.map((x) => ({
        id: x.id, vin: x.vin, make: x.brand, model: x.model, color: x.color, vehicleStatus: x.vstatus, itemStatus: x.status, gateCheck: x.gate_check,
        gateNote: x.gate_note, holds: x.holds,
      })),
      handoverAt: iso(h?.done_at),
      handoverSigner: h?.signer_name ?? null,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Gravação                                                          */
  /* ---------------------------------------------------------------- */

  async lockSlot(slotId: string) {
    await this.db.query(`SELECT id FROM time_slots WHERE id = $1 FOR UPDATE`, [slotId]);
  }

  async create(d: AppointmentDraft & { companyId: string; slotId: string; driverId: string; vehicleId: string }, ctx: Ctx, userId: string | null, via: string) {
    const ref = (await this.db.query(`SELECT next_appointment_ref(NULLIF(current_setting('app.tenant_id', true), '')::uuid) AS r`)).rows[0].r as string;
    const qr = randomBytes(18).toString('base64url');
    const a = await this.db.query(
      `INSERT INTO appointments (tenant_id, facility_id, slot_id, reference, company_id, driver_id, vehicle_id, trailer_id, is_priority,
                                 status, qr_token, qr_sent_at, notes, created_by, created_via, sav_operation)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11, $12, $13, $14)
       RETURNING id`,
      [d.facilityId, d.slotId, ref, d.companyId, d.driverId, d.vehicleId, d.trailerId, d.isPriority, ctx.result.status, qr, d.notes, userId, via, d.savOperation ?? null],
    );
    const id = a.rows[0].id as string;
    for (const [i, it] of d.items.entries()) {
      await this.db.query(
        `INSERT INTO appointment_items (tenant_id, appointment_id, operation_type_id, item_kind, container_number, iso_type, booking_number, bl_number,
                                        customs_doc_type, customs_doc_number, is_reefer, is_dangerous, imo_class, un_number, cargo_description,
                                        packages, gross_weight_kg, vessel_visit_id, shipping_line_id, seal_expected, vgm_kg, registration_id)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
        [id, d.operationTypeId, ctx.result.rule.itemKind, it.containerNumber, it.isoType, it.bookingNumber, it.blNumber, it.customsDocType,
          it.customsDocNumber, it.isReefer, it.isDangerous, it.imoClass, it.unNumber, it.description, it.packages, it.grossWeightKg,
          ctx.itemVisits[i], ctx.result.lineId, it.sealNumber, it.vgmKg, ctx.registrations[i] ?? null],
      );
    }
    // Ro-Ro: os VINs da cegonha (descarga = entrega de exportação; carga = retirada de importação)
    for (const [i, vid] of ctx.roroVehicles.entries()) {
      await this.db.query(
        `INSERT INTO carrier_load_items (tenant_id, appointment_id, cargo_vehicle_id, direction, status, seq) VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, 'pending', $4)`,
        [id, vid, ctx.op.code === 'VEHICLE_OUT' ? 'load' : 'unload', i + 1],
      );
    }
    // o registro eletrônico usado fica "SAV agendado"
    const regs = ctx.registrations.filter((x): x is string => Boolean(x));
    if (regs.length) await this.db.query(`UPDATE electronic_registrations SET status = 'scheduled', appointment_id = $1 WHERE id = ANY($2::uuid[])`, [id, regs]);
    await this.notify(id, 'appointment_confirmed', {});
    return id;
  }

  async reschedule(id: string, slotId: string, status: string) {
    await this.db.query(`UPDATE appointments SET slot_id = $2, status = $3, reschedule_count = reschedule_count + 1 WHERE id = $1`, [id, slotId, status]);
    await this.notify(id, 'appointment_rescheduled', {});
  }

  async cancel(id: string, reason: string, userId: string | null) {
    await this.db.query(
      `UPDATE appointments SET status = 'cancelled', cancel_reason = $2, cancelled_at = now(), cancelled_by = $3 WHERE id = $1`,
      [id, reason, userId],
    );
    // o registro eletrônico volta a poder ser agendado
    await this.db.query(
      `UPDATE electronic_registrations SET status = CASE WHEN released_at IS NOT NULL THEN 'released' ELSE 'pending' END, appointment_id = NULL
        WHERE appointment_id = $1 AND status = 'scheduled'`,
      [id],
    );
    await this.notify(id, 'appointment_cancelled', { motivo: reason });
  }

  async noShow(id: string) {
    await this.db.query(`UPDATE appointments SET status = 'no_show', no_show_at = now() WHERE id = $1`, [id]);
  }

  async setStatus(id: string, status: string) {
    await this.db.query(`UPDATE appointments SET status = $2 WHERE id = $1 AND status <> $2`, [id, status]);
  }

  async resendQr(id: string) {
    await this.db.query(`UPDATE appointments SET qr_sent_at = now() WHERE id = $1`, [id]);
    await this.notify(id, 'appointment_confirmed', {});
  }

  /** Fila de mensagens: push para o motorista (se tiver usuário) e no app para os usuários da transportadora. */
  async notify(id: string, template: string, extra: Record<string, string>) {
    await this.db.query(
      `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale)
       SELECT a.tenant_id, u.id, CASE WHEN u.id = d.user_id THEN 'push' ELSE 'in_app' END, $2,
              jsonb_build_object('ref', a.reference, 'appointmentId', a.id, 'terminal', f.name,
                                 'janela', to_char(lower(s.period) AT TIME ZONE f.timezone, 'DD/MM HH24:MI') || '–' || to_char(upper(s.period) AT TIME ZONE f.timezone, 'HH24:MI'))
                || $3::jsonb,
              COALESCE(u.locale, d.locale)
         FROM appointments a
         JOIN time_slots s ON s.id = a.slot_id
         JOIN facilities f ON f.id = a.facility_id
         LEFT JOIN drivers d ON d.id = a.driver_id
         JOIN users u ON (u.id = d.user_id OR u.company_id = a.company_id) AND u.status = 'active' AND u.deleted_at IS NULL
        WHERE a.id = $1`,
      [id, template, JSON.stringify(extra)],
    );
  }
}

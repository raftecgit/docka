import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { OpState, TruckOp } from '@docka/shared';
import { AppError } from '../common/errors';

export const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
export const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
export const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
export const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
export const opNotFound = () => new AppError('operations.errors.notFound', HttpStatus.NOT_FOUND);
export const conflict = (code: string, values?: Record<string, string | number>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
export const invalid = (field: string, code = 'catalog.invalidRef') => new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [field]: code });

export const OP_SQL = `
  SELECT o.*, COALESCE(c.trade_name, c.legal_name) AS carrier, e.code AS equipment_code, fa.name AS bay_name,
         vv.visit_ref, vs.name AS vessel_name, vv.voyage_out, vv.voyage_in, lane.code AS lane_code,
         p.code AS product_code, COALESCE(p.name_i18n->>$LOCALE, p.name) AS product_name,
         COALESCE(ow.trade_name, ow.legal_name) AS owner_name, su.code AS unit_code
    FROM truck_operations o
    LEFT JOIN companies ow ON ow.id = o.owner_company_id
    LEFT JOIN storage_units su ON su.id = o.storage_unit_id
    LEFT JOIN companies c ON c.id = o.carrier_company_id
    LEFT JOIN equipment e ON e.id = o.equipment_id
    LEFT JOIN facility_areas fa ON fa.id = e.area_id
    LEFT JOIN vessel_visits vv ON vv.id = o.vessel_visit_id
    LEFT JOIN vessels vs ON vs.id = vv.vessel_id
    LEFT JOIN storage_units lane ON lane.id = o.lane_unit_id
    LEFT JOIN products p ON p.id = o.product_id`;

export function toOp(r: Record<string, any>, blocks: TruckOp['blocks']): TruckOp {
  const open = ['scheduled', 'waiting', 'at_bay'].includes(r.status);
  const state: OpState = open && blocks.length ? 'blocked' : r.status;
  return {
    id: r.id,
    number: r.op_number,
    kind: r.kind,
    direction: r.direction,
    status: r.status,
    state,
    scheduledAt: iso(r.scheduled_at)!,
    arrivedAt: iso(r.arrived_at),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    leftAt: iso(r.left_at),
    plate: r.vehicle_plate,
    trailerPlate: r.trailer_plate,
    carrierId: r.carrier_company_id,
    carrier: r.carrier,
    driver: r.driver_name,
    equipmentId: r.equipment_id,
    equipment: r.equipment_code,
    bay: r.bay_name,
    plannedQty: num(r.planned_qty),
    doneQty: num(r.done_qty),
    damagedQty: num(r.damaged_qty),
    blocks,
    notes: r.notes,
    vessel: r.visit_ref ? `${r.vessel_name} ${r.direction === 'unload' ? (r.voyage_out ?? '') : (r.voyage_in ?? '')}`.trim() : null,
    vesselVisitId: r.vessel_visit_id,
    lane: r.lane_code,
    laneId: r.lane_unit_id,
    productId: r.product_id,
    product: r.product_name,
    productCode: r.product_code,
    document: r.document,
    compartments: (r.compartments ?? []).map(Number),
    checklist: r.checklist ?? {},
    tareKg: r.tare_kg === null ? null : Number(r.tare_kg),
    grossKg: r.gross_kg === null ? null : Number(r.gross_kg),
    ownerId: r.owner_company_id ?? null,
    owner: r.owner_name ?? null,
    unitId: r.storage_unit_id ?? null,
    unit: r.unit_code ?? null,
  };
}

/** Partes comuns às duas telas: dia, chegada, cancelamento, bloqueio manual, equipamento em manutenção. */
export class OpsBase {
  constructor(
    protected readonly db: PoolClient,
    protected readonly locale: string,
  ) {}

  protected sql(where: string) {
    return OP_SQL.replace('$LOCALE', `'${this.locale.replace(/[^a-zA-Z-]/g, '')}'`) + ` ${where}`;
  }

  protected async facility(id: string) {
    const f = (await this.db.query(`SELECT id, timezone FROM facilities WHERE id = $1`, [id])).rows[0];
    if (!f) throw invalid('facilityId');
    return f as { id: string; timezone: string };
  }

  /** Operações do dia (e as abertas de dias anteriores). */
  protected async dayRows(facilityId: string, kind: string, date: string, tz: string) {
    return (
      await this.db.query(
        this.sql(`WHERE o.facility_id = $1 AND o.kind = $2 AND o.status <> 'cancelled'
                    AND ((o.scheduled_at AT TIME ZONE $4)::date = $3::date
                         OR (o.status IN ('waiting', 'at_bay', 'running', 'weighing') AND (o.scheduled_at AT TIME ZONE $4)::date < $3::date)
                         OR ((o.left_at AT TIME ZONE $4)::date = $3::date))
                  ORDER BY o.scheduled_at, o.op_number`),
        [facilityId, kind, date, tz],
      )
    ).rows;
  }

  protected async lock(id: string, kind: string) {
    const r = (await this.db.query(`SELECT * FROM truck_operations WHERE id = $1 AND kind = $2 FOR UPDATE`, [id, kind])).rows[0];
    if (!r) throw opNotFound();
    return r;
  }

  protected async nextNumber(facilityId: string, kind: 'vehicle' | 'liquid' | 'drybulk') {
    const t = `${kind}_op`;
    const format = { vehicle: 'CG-{seq:4}', liquid: 'TK-{seq:4}', drybulk: 'GR-{seq:4}' }[kind];
    await this.db.query(
      `INSERT INTO document_sequences (tenant_id, facility_id, doc_type, format, reset_policy)
       VALUES (${TENANT}, $1, $2, $3, 'never') ON CONFLICT DO NOTHING`,
      [facilityId, t, format],
    );
    return (await this.db.query(`SELECT next_document_number(${TENANT}, $1, $2) AS n`, [facilityId, t])).rows[0].n as string;
  }

  protected async checkCarrier(id: string | null) {
    if (id && !(await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type IN ('trucking', 'cargo_owner', 'freight_forwarder')`, [id])).rowCount) {
      throw invalid('carrierCompanyId');
    }
  }

  async arrive(id: string, kind: string) {
    const o = await this.lock(id, kind);
    if (o.status !== 'scheduled') throw conflict('operations.errors.notScheduled');
    await this.db.query(`UPDATE truck_operations SET status = 'waiting', arrived_at = now() WHERE id = $1`, [id]);
  }

  async cancel(id: string, kind: string, reason: string) {
    const o = await this.lock(id, kind);
    if (!['scheduled', 'waiting', 'at_bay'].includes(o.status)) throw conflict('operations.errors.cannotCancel');
    await this.db.query(`UPDATE truck_operations SET status = 'cancelled', cancel_reason = $2, equipment_id = NULL WHERE id = $1`, [id, reason]);
  }

  async setBlock(id: string, kind: string, reason: string | null) {
    const o = await this.lock(id, kind);
    if (!['scheduled', 'waiting', 'at_bay'].includes(o.status)) throw conflict('operations.errors.notOpen');
    await this.db.query(`UPDATE truck_operations SET block_reason = $2 WHERE id = $1`, [id, reason]);
  }

  /** Rampa, prancha ou skid em manutenção (com motivo) ou de volta à operação. */
  async equipmentStatus(id: string, types: string[], status: 'available' | 'maintenance', reason: string | null) {
    const e = (await this.db.query(`SELECT id, code FROM equipment WHERE id = $1 AND equipment_type = ANY ($2)`, [id, types])).rows[0];
    if (!e) throw new AppError('operations.errors.equipmentNotFound', HttpStatus.NOT_FOUND);
    if (status === 'maintenance') {
      const busy = (await this.db.query(`SELECT op_number FROM truck_operations WHERE equipment_id = $1 AND status IN ('at_bay', 'running')`, [id])).rows[0];
      if (busy) throw conflict('operations.errors.equipmentBusy', { equipment: e.code, op: busy.op_number });
      if (!reason) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { reason: 'validation.required' });
    }
    await this.db.query(`UPDATE equipment SET status = $2, status_reason = $3 WHERE id = $1`, [id, status, status === 'maintenance' ? reason : null]);
    await this.db.query(`INSERT INTO equipment_events (tenant_id, equipment_id, status, reason, user_id) VALUES (${TENANT}, $1, $2, $3, ${USER})`, [id, status, reason]);
  }
}

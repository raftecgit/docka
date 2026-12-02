import { HttpStatus } from '@nestjs/common';
import type { HeavySpot, Ramp, TruckOp, VehicleBoard, VehicleItem, VehicleLane, VehicleOpDetail, VehicleOpInput, VehicleOptions, VinSearch } from '@docka/shared';
import { AppError } from '../common/errors';
import { OpsBase, TENANT, USER, conflict, iso, invalid, num, opNotFound, toOp } from './ops.common';

const RAMP_TYPES = ['vehicle_ramp', 'lowboy_ramp'];
const HEAVY = ['truck', 'bus', 'tractor', 'harvester', 'sprayer', 'construction', 'other_heavy'];

/**
 * Pátio de veículos: cegonhas (descarga de exportação, carga de importação), rampas e pranchas,
 * filas da área A (leves, reservadas por navio/destino) e posições da área B (pesados).
 */
export class VehiclesRepository extends OpsBase {
  private async blocksFor(rows: Record<string, any>[]): Promise<Map<string, TruckOp['blocks']>> {
    const ids = rows.filter((r) => r.direction === 'load' && ['scheduled', 'waiting', 'at_bay'].includes(r.status)).map((r) => r.id);
    const held = ids.length
      ? (
          await this.db.query(
            `SELECT i.truck_operation_id AS id, count(*)::int AS n FROM carrier_load_items i JOIN cargo_vehicles v ON v.id = i.cargo_vehicle_id
              WHERE i.truck_operation_id = ANY ($1) AND i.status = 'pending' AND (NOT v.customs_released OR v.status = 'held') GROUP BY 1`,
            [ids],
          )
        ).rows
      : [];
    const out = new Map<string, TruckOp['blocks']>();
    for (const r of rows) {
      const b: TruckOp['blocks'] = [];
      if (r.block_reason) b.push({ code: 'operations.blocks.manual', text: r.block_reason });
      const h = held.find((x) => x.id === r.id);
      if (h) b.push({ code: 'vehicleYard.blocks.customs', values: { count: h.n } });
      out.set(r.id, b);
    }
    return out;
  }

  async board(facilityId: string, date: string): Promise<VehicleBoard> {
    const f = await this.facility(facilityId);
    const rows = await this.dayRows(facilityId, 'vehicle', date, f.timezone);
    const blocks = await this.blocksFor(rows);
    const ops = rows.map((r) => toOp(r, blocks.get(r.id) ?? []));

    const ramps: Ramp[] = (
      await this.db.query(
        `SELECT e.id, e.code, e.equipment_type, e.status, e.status_reason,
                (SELECT o.id FROM truck_operations o WHERE o.equipment_id = e.id AND o.status IN ('at_bay', 'running') LIMIT 1) AS op
           FROM equipment e WHERE e.facility_id = $1 AND e.equipment_type = ANY ($2) ORDER BY e.equipment_type = 'lowboy_ramp', e.code`,
        [facilityId, RAMP_TYPES],
      )
    ).rows.map((e) => ({ id: e.id, code: e.code, kind: e.equipment_type === 'lowboy_ramp' ? 'lowboy' : 'carrier', status: e.status, reason: e.status_reason, opId: e.op }));

    const lanes: VehicleLane[] = (
      await this.db.query(
        `SELECT su.id, su.code, su.capacity, su.reserved_for,
                (SELECT count(*) FROM cargo_vehicles v WHERE v.storage_unit_id = su.id AND v.status IN ('in_yard', 'held'))::int AS n
           FROM storage_units su WHERE su.facility_id = $1 AND su.unit_type = 'vehicle_lane' AND su.status <> 'inactive' ORDER BY su.code`,
        [facilityId],
      )
    ).rows.map((l) => ({
      id: l.id,
      code: l.code,
      capacity: num(l.capacity),
      count: l.n,
      flow: (['export', 'import', 'damage'].includes(l.reserved_for?.flow) ? l.reserved_for.flow : 'free') as VehicleLane['flow'],
      label: l.reserved_for?.label ?? null,
    }));

    const spots = (
      await this.db.query(
        `SELECT su.id, su.code, su.max_length_m, su.max_weight_t,
                v.id AS vid, v.vin, v.model, v.category, v.length_m, v.weight_t, v.status AS vstatus, v.flow,
                vs.name AS vessel, p.name AS pod
           FROM storage_units su
           LEFT JOIN cargo_vehicles v ON v.storage_unit_id = su.id AND v.status IN ('in_yard', 'held')
           LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
           LEFT JOIN ports p ON p.unlocode = v.pod_unlocode
          WHERE su.facility_id = $1 AND su.unit_type = 'heavy_spot' AND su.status <> 'inactive' ORDER BY su.code`,
        [facilityId],
      )
    ).rows;
    const heavyRows: { id: string; spots: HeavySpot[] }[] = [];
    for (const s of spots) {
      const rowId = String(s.code).split('-')[0];
      let row = heavyRows.find((r) => r.id === rowId);
      if (!row) heavyRows.push((row = { id: rowId, spots: [] }));
      const fmt = (v: unknown, unit: string) => (v === null ? null : `${String(Number(v)).replace('.', ',')} ${unit}`);
      row.spots.push({
        id: s.id,
        code: s.code,
        row: rowId,
        limit: [fmt(s.max_length_m, 'm'), fmt(s.max_weight_t, 't')].filter(Boolean).join(' · ') || null,
        vehicle: s.vid
          ? {
              id: s.vid,
              vin: s.vin,
              model: s.model,
              category: s.category,
              size: [fmt(s.length_m, 'm'), fmt(s.weight_t, 't')].filter(Boolean).join(' · ') || null,
              dest: s.flow === 'import' ? s.vessel : [s.vessel, s.pod].filter(Boolean).join(' → ') || null,
              held: s.vstatus === 'held',
            }
          : null,
      });
    }

    const k = (
      await this.db.query(
        `SELECT
           (SELECT count(*) FROM carrier_load_items i JOIN truck_operations o ON o.id = i.truck_operation_id
             WHERE o.facility_id = $1 AND o.direction = 'unload' AND i.status IN ('done', 'damaged') AND (i.scanned_at AT TIME ZONE $3)::date = $2::date)::int AS unloaded,
           (SELECT count(*) FROM carrier_load_items i JOIN truck_operations o ON o.id = i.truck_operation_id
             WHERE o.facility_id = $1 AND o.direction = 'load' AND i.status = 'done' AND (i.scanned_at AT TIME ZONE $3)::date = $2::date)::int AS loaded,
           (SELECT count(*) FROM damage_reports d JOIN cargo_vehicles v ON v.id = d.cargo_vehicle_id
             WHERE v.facility_id = $1 AND (d.reported_at AT TIME ZONE $3)::date = $2::date)::int AS damages`,
        [facilityId, date, f.timezone],
      )
    ).rows[0];
    const flat = heavyRows.flatMap((r) => r.spots);
    return {
      facilityId,
      timezone: f.timezone,
      date,
      kpis: {
        inTerminal: ops.filter((o) => ['waiting', 'at_bay', 'running'].includes(o.status)).length,
        waiting: ops.filter((o) => o.status === 'waiting').length,
        unloaded: k.unloaded,
        loaded: k.loaded,
        laneUsed: lanes.reduce((a, l) => a + l.count, 0),
        laneCapacity: lanes.reduce((a, l) => a + l.capacity, 0),
        heavyUsed: flat.filter((s) => s.vehicle).length,
        heavyTotal: flat.length,
        damages: k.damages,
      },
      ramps,
      ops,
      lanes,
      heavy: { rows: heavyRows },
    };
  }

  async detail(id: string): Promise<VehicleOpDetail> {
    const r = (await this.db.query(this.sql(`WHERE o.id = $1 AND o.kind = 'vehicle'`), [id])).rows[0];
    if (!r) throw opNotFound();
    const blocks = await this.blocksFor([r]);
    const items = (
      await this.db.query(
        `SELECT i.id, i.seq, i.status, v.id AS vid, v.vin, v.model, v.customs_released FROM carrier_load_items i JOIN cargo_vehicles v ON v.id = i.cargo_vehicle_id
          WHERE i.truck_operation_id = $1 ORDER BY i.seq`,
        [id],
      )
    ).rows.map((i): VehicleItem => ({ id: i.id, seq: i.seq, vehicleId: i.vid, vin: i.vin, model: i.model, status: i.status, released: i.customs_released }));
    return { ...toOp(r, blocks.get(r.id) ?? []), items };
  }

  /** Veículos de uma fila (para a lista do lado da fila selecionada). */
  async laneVehicles(laneId: string) {
    return (
      await this.db.query(
        `SELECT id, vin, model, customs_released, status, arrived_at FROM cargo_vehicles WHERE storage_unit_id = $1 AND status IN ('in_yard', 'held') ORDER BY arrived_at DESC NULLS LAST, vin LIMIT 60`,
        [laneId],
      )
    ).rows.map((v, i, all) => ({ id: v.id, vin: v.vin, model: v.model, slot: all.length - i, released: v.customs_released, status: v.status }));
  }

  async search(q: string): Promise<VinSearch> {
    const term = q.trim().toUpperCase();
    if (term.length < 4) return [];
    return (
      await this.db.query(
        `SELECT v.id, v.vin, v.model, v.status, v.flow, v.customs_released, su.code AS unit, vs.name AS vessel,
                (SELECT o.op_number FROM carrier_load_items i JOIN truck_operations o ON o.id = i.truck_operation_id
                  WHERE i.cargo_vehicle_id = v.id ORDER BY o.scheduled_at DESC LIMIT 1) AS op
           FROM cargo_vehicles v LEFT JOIN storage_units su ON su.id = v.storage_unit_id
           LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
          WHERE v.vin LIKE '%' || $1 || '%' ORDER BY v.vin LIMIT 20`,
        [term],
      )
    ).rows.map((v) => ({ id: v.id, vin: v.vin, model: v.model, status: v.status, where: v.unit, flow: v.flow, released: v.customs_released, vessel: v.vessel, op: v.op }));
  }

  async options(facilityId: string): Promise<VehicleOptions> {
    await this.facility(facilityId);
    const [carriers, vessels, lanes, imp] = await Promise.all([
      this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'trucking' AND status = 'active' ORDER BY 2`),
      this.db.query(
        `SELECT v.id, s.name || ' ' || COALESCE(v.voyage_out, v.voyage_in, '') || ' (' || v.visit_ref || ')' AS label FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id
          WHERE v.facility_id = $1 AND v.phase NOT IN ('departed', 'closed', 'canceled', 'archived') ORDER BY v.eta NULLS LAST`,
        [facilityId],
      ),
      this.db.query(
        `SELECT su.id, su.code, su.reserved_for->>'label' AS label, su.capacity - (SELECT count(*) FROM cargo_vehicles v WHERE v.storage_unit_id = su.id AND v.status IN ('in_yard', 'held')) AS free
           FROM storage_units su WHERE su.facility_id = $1 AND su.unit_type = 'vehicle_lane' AND su.status = 'active' ORDER BY su.code`,
        [facilityId],
      ),
      this.db.query(
        `SELECT v.id, v.vin, v.model, su.code AS lane, v.customs_released FROM cargo_vehicles v LEFT JOIN storage_units su ON su.id = v.storage_unit_id
          WHERE v.facility_id = $1 AND v.flow = 'import' AND v.status = 'in_yard'
            AND NOT EXISTS (SELECT 1 FROM carrier_load_items i JOIN truck_operations o ON o.id = i.truck_operation_id
                             WHERE i.cargo_vehicle_id = v.id AND i.status = 'pending' AND o.status NOT IN ('done', 'cancelled'))
          ORDER BY su.code, v.vin LIMIT 300`,
        [facilityId],
      ),
    ]);
    return {
      carriers: carriers.rows,
      vessels: vessels.rows,
      lanes: lanes.rows.map((l) => ({ id: l.id, code: l.code, label: l.label, free: Number(l.free) })),
      importVehicles: imp.rows.map((v) => ({ id: v.id, vin: v.vin, model: v.model, lane: v.lane, released: v.customs_released })),
    };
  }

  async create(o: VehicleOpInput): Promise<string> {
    await this.facility(o.facilityId);
    await this.checkCarrier(o.carrierCompanyId);
    if (o.vesselVisitId && !(await this.db.query(`SELECT 1 FROM vessel_visits WHERE id = $1 AND facility_id = $2`, [o.vesselVisitId, o.facilityId])).rowCount) {
      throw invalid('vesselVisitId');
    }
    if (o.laneUnitId) {
      const lane = (await this.db.query(`SELECT capacity FROM storage_units WHERE id = $1 AND facility_id = $2 AND unit_type = 'vehicle_lane' AND status = 'active'`, [o.laneUnitId, o.facilityId])).rows[0];
      if (!lane) throw invalid('laneUnitId');
      if (o.direction === 'unload') {
        const used = (await this.db.query(`SELECT count(*)::int AS n FROM cargo_vehicles WHERE storage_unit_id = $1 AND status IN ('in_yard', 'held')`, [o.laneUnitId])).rows[0].n;
        if (used + o.vehicles.length > Number(lane.capacity)) {
          throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { laneUnitId: 'vehicleYard.errors.laneFull' }, { free: Number(lane.capacity) - used });
        }
      }
    }
    const id = (
      await this.db.query(
        `INSERT INTO truck_operations (tenant_id, facility_id, op_number, kind, direction, status, scheduled_at, vehicle_plate, carrier_company_id, driver_name,
                                       vessel_visit_id, lane_unit_id, planned_qty, notes, created_by)
         VALUES (${TENANT}, $1, $2, 'vehicle', $3, 'scheduled', $4, $5, $6, $7, $8, $9, $10, $11, ${USER}) RETURNING id`,
        [o.facilityId, await this.nextNumber(o.facilityId, 'vehicle'), o.direction, o.scheduledAt, o.vehiclePlate, o.carrierCompanyId, o.driverName, o.vesselVisitId, o.laneUnitId,
         o.direction === 'unload' ? o.vehicles.length : o.vehicleIds.length, o.notes],
      )
    ).rows[0].id;
    if (o.direction === 'unload') {
      for (const [i, v] of o.vehicles.entries()) {
        const ex = (await this.db.query(`SELECT id, status FROM cargo_vehicles WHERE vin = $1`, [v.vin])).rows[0];
        if (ex) {
          const busy = (
            await this.db.query(
              `SELECT o.op_number FROM carrier_load_items i JOIN truck_operations o ON o.id = i.truck_operation_id
                WHERE i.cargo_vehicle_id = $1 AND i.status = 'pending' AND o.status NOT IN ('done', 'cancelled') AND o.id <> $2`,
              [ex.id, id],
            )
          ).rows[0];
          if (busy) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [`vehicles.${i}.vin`]: 'vehicleYard.errors.vinBusy' }, { op: busy.op_number });
        }
        if (ex && !['expected', 'delivered', 'loaded_on_vessel'].includes(ex.status)) {
          throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [`vehicles.${i}.vin`]: 'vehicleYard.errors.vinInYard' });
        }
        const vid = ex
          ? (await this.db.query(
              `UPDATE cargo_vehicles SET facility_id = $2, model = COALESCE($3, model), category = $4, flow = 'export', vessel_visit_id = $5, status = 'expected', storage_unit_id = NULL, departed_at = NULL
                WHERE id = $1 RETURNING id`,
              [ex.id, o.facilityId, v.model, v.category, o.vesselVisitId],
            )).rows[0].id
          : (await this.db.query(
              `INSERT INTO cargo_vehicles (tenant_id, facility_id, vin, model, category, flow, vessel_visit_id, customs_released, status)
               VALUES (${TENANT}, $1, $2, $3, $4, 'export', $5, true, 'expected') RETURNING id`,
              [o.facilityId, v.vin, v.model, v.category, o.vesselVisitId],
            )).rows[0].id;
        await this.db.query(`INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq) VALUES (${TENANT}, $1, $2, 'unload', 'pending', $3)`, [id, vid, i + 1]);
      }
    } else {
      for (const [i, vid] of o.vehicleIds.entries()) {
        const v = (await this.db.query(`SELECT id FROM cargo_vehicles WHERE id = $1 AND facility_id = $2 AND flow = 'import' AND status = 'in_yard'`, [vid, o.facilityId])).rows[0];
        if (!v) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vehicleIds: 'vehicleYard.errors.notInYard' });
        const busy = (
          await this.db.query(
            `SELECT o.op_number FROM carrier_load_items i JOIN truck_operations o ON o.id = i.truck_operation_id
              WHERE i.cargo_vehicle_id = $1 AND i.status = 'pending' AND o.status NOT IN ('done', 'cancelled') AND o.id <> $2`,
            [vid, id],
          )
        ).rows[0];
        if (busy) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vehicleIds: 'vehicleYard.errors.vinBusy' }, { op: busy.op_number });
        await this.db.query(`INSERT INTO carrier_load_items (tenant_id, truck_operation_id, cargo_vehicle_id, direction, status, seq) VALUES (${TENANT}, $1, $2, 'load', 'pending', $3)`, [id, vid, i + 1]);
      }
    }
    return id;
  }

  /** Encaminha à rampa (cegonha) ou prancha (pesados) livre: a operação começa. */
  async assign(id: string, equipmentId: string) {
    const o = await this.lock(id, 'vehicle');
    if (o.status !== 'waiting') throw conflict(o.status === 'scheduled' ? 'operations.errors.notArrived' : 'operations.errors.notOpen');
    const blocks = (await this.blocksFor([o])).get(o.id) ?? [];
    if (blocks.length) throw conflict('operations.errors.blocked');
    const e = (await this.db.query(`SELECT id, code, status FROM equipment WHERE id = $1 AND facility_id = $2 AND equipment_type = ANY ($3)`, [equipmentId, o.facility_id, RAMP_TYPES])).rows[0];
    if (!e) throw invalid('equipmentId');
    if (e.status !== 'available' && e.status !== 'in_use') throw conflict('operations.errors.equipmentDown', { equipment: e.code });
    const busy = (await this.db.query(`SELECT op_number FROM truck_operations WHERE equipment_id = $1 AND status IN ('at_bay', 'running') AND id <> $2`, [equipmentId, id])).rows[0];
    if (busy) throw conflict('operations.errors.equipmentBusy', { equipment: e.code, op: busy.op_number });
    await this.db.query(`UPDATE truck_operations SET equipment_id = $2, status = 'running', called_at = now(), started_at = now() WHERE id = $1`, [id, equipmentId]);
  }

  private async nextItem(id: string) {
    const o = await this.lock(id, 'vehicle');
    if (o.status !== 'running') throw conflict('operations.errors.notRunning');
    const it = (
      await this.db.query(
        `SELECT i.id, i.cargo_vehicle_id, v.customs_released, v.category FROM carrier_load_items i JOIN cargo_vehicles v ON v.id = i.cargo_vehicle_id
          WHERE i.truck_operation_id = $1 AND i.status = 'pending' ORDER BY i.seq LIMIT 1 FOR UPDATE OF i`,
        [id],
      )
    ).rows[0];
    if (!it) throw conflict('vehicleYard.errors.noPending');
    return { o, it };
  }

  /** Posição livre para o veículo: a fila da operação (leves) ou uma posição de pesados que comporte. */
  private async spotFor(o: Record<string, any>, vehicleId: string): Promise<string | null> {
    const v = (await this.db.query(`SELECT category, length_m, weight_t FROM cargo_vehicles WHERE id = $1`, [vehicleId])).rows[0];
    if (HEAVY.includes(v.category)) {
      const s = (
        await this.db.query(
          `SELECT su.id FROM storage_units su WHERE su.facility_id = $1 AND su.unit_type = 'heavy_spot' AND su.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM cargo_vehicles x WHERE x.storage_unit_id = su.id AND x.status IN ('in_yard', 'held'))
              AND (su.max_length_m IS NULL OR $2::numeric IS NULL OR su.max_length_m >= $2) AND (su.max_weight_t IS NULL OR $3::numeric IS NULL OR su.max_weight_t >= $3)
            ORDER BY su.code LIMIT 1`,
          [o.facility_id, v.length_m, v.weight_t],
        )
      ).rows[0];
      if (s) return s.id;
    }
    return o.lane_unit_id;
  }

  async scan(id: string) {
    const { o, it } = await this.nextItem(id);
    if (o.direction === 'unload') {
      const unit = await this.spotFor(o, it.cargo_vehicle_id);
      if (!unit) throw conflict('vehicleYard.errors.noLane');
      await this.db.query(`UPDATE cargo_vehicles SET status = 'in_yard', storage_unit_id = $2, arrived_at = now() WHERE id = $1`, [it.cargo_vehicle_id, unit]);
    } else {
      if (!it.customs_released) throw conflict('vehicleYard.blocks.customs', { count: 1 });
      await this.db.query(`UPDATE cargo_vehicles SET status = 'on_carrier', storage_unit_id = NULL, departed_at = now() WHERE id = $1`, [it.cargo_vehicle_id]);
    }
    await this.db.query(`UPDATE carrier_load_items SET status = 'done', scanned_at = now(), scanned_by = ${USER}, ramp_equipment_id = $2 WHERE id = $1`, [it.id, o.equipment_id]);
    await this.db.query(`UPDATE truck_operations SET done_qty = done_qty + 1 WHERE id = $1`, [id]);
  }

  /** Avaria no próximo chassi: registro de avaria; na descarga o veículo vai para a fila de avarias (retido). */
  async damage(id: string, d: { damageType: string; location: string | null; severity: string; notes: string | null }) {
    const { o, it } = await this.nextItem(id);
    await this.db.query(
      `INSERT INTO damage_reports (tenant_id, entity_type, cargo_vehicle_id, location_on_unit, damage_type, severity, notes, reported_by)
       VALUES (${TENANT}, 'vehicle', $1, $2, $3, $4, $5, ${USER})`,
      [it.cargo_vehicle_id, d.location, d.damageType, d.severity, d.notes],
    );
    if (o.direction === 'unload') {
      const hold = (
        await this.db.query(
          `SELECT su.id FROM storage_units su WHERE su.facility_id = $1 AND su.unit_type = 'vehicle_lane' AND su.reserved_for->>'flow' = 'damage' AND su.status = 'active' ORDER BY su.code LIMIT 1`,
          [o.facility_id],
        )
      ).rows[0];
      await this.db.query(`UPDATE cargo_vehicles SET status = 'held', storage_unit_id = $2, arrived_at = now() WHERE id = $1`, [it.cargo_vehicle_id, hold?.id ?? o.lane_unit_id]);
      await this.db.query(`UPDATE carrier_load_items SET status = 'damaged', scanned_at = now(), scanned_by = ${USER}, ramp_equipment_id = $2 WHERE id = $1`, [it.id, o.equipment_id]);
      await this.db.query(`UPDATE truck_operations SET done_qty = done_qty + 1, damaged_qty = damaged_qty + 1 WHERE id = $1`, [id]);
    } else {
      // na retirada, veículo avariado não sobe na cegonha: fica retido no pátio
      await this.db.query(`UPDATE cargo_vehicles SET status = 'held' WHERE id = $1`, [it.cargo_vehicle_id]);
      await this.db.query(`UPDATE carrier_load_items SET status = 'refused', scanned_at = now(), scanned_by = ${USER} WHERE id = $1`, [it.id]);
      await this.db.query(`UPDATE truck_operations SET damaged_qty = damaged_qty + 1 WHERE id = $1`, [id]);
    }
  }

  /** Conclui e libera a saída: o que não foi lido fica como recusado (não entrou / não saiu). */
  async finish(id: string) {
    const o = await this.lock(id, 'vehicle');
    if (o.status !== 'running') throw conflict('operations.errors.notRunning');
    const pend = await this.db.query(`UPDATE carrier_load_items SET status = 'refused' WHERE truck_operation_id = $1 AND status = 'pending' RETURNING cargo_vehicle_id`, [id]);
    if (o.direction === 'unload' && pend.rowCount) {
      await this.db.query(`UPDATE cargo_vehicles SET status = 'expected' WHERE id = ANY ($1) AND status = 'expected'`, [pend.rows.map((r) => r.cargo_vehicle_id)]);
    }
    await this.db.query(`UPDATE truck_operations SET status = 'done', finished_at = now(), left_at = now() WHERE id = $1`, [id]);
  }
}

export { iso };

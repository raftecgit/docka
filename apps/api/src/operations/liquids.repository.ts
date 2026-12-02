import { HttpStatus } from '@nestjs/common';
import type { Bay, LiquidBoard, LiquidChecklist, LiquidOpInput, LiquidOptions, Tank, TruckOp } from '@docka/shared';
import { AppError } from '../common/errors';
import { OpsBase, TENANT, USER, conflict, iso, invalid, num, opNotFound, toOp } from './ops.common';

/** Volume de cada tanque: última medição + o que entrou e saiu depois dela (m³ a 20 °C). */
const TANK_SQL = `
  SELECT su.id, su.code, su.capacity, su.high_level_pct, su.low_level_pct, su.status, su.status_reason, su.product_id,
         p.code AS product_code, COALESCE(p.name_i18n->>$2, p.name) AS product_name,
         m.measured_at, m.q AS measured_q, m.temperature_c, m.density,
         COALESCE((SELECT sum(CASE sm.movement_type WHEN 'receipt' THEN 1 WHEN 'transfer_in' THEN 1 WHEN 'adjustment' THEN 1 ELSE -1 END * COALESCE(sm.quantity_20c, sm.quantity))
                     FROM stock_movements sm WHERE sm.storage_unit_id = su.id AND (m.measured_at IS NULL OR sm.occurred_at > m.measured_at)), 0) AS moved,
         (SELECT string_agg(e.code, ', ' ORDER BY e.code) FROM equipment e WHERE e.source_unit_id = su.id OR e.target_unit_id = su.id) AS skids
    FROM storage_units su
    LEFT JOIN products p ON p.id = su.product_id
    LEFT JOIN LATERAL (SELECT measured_at, COALESCE(quantity_20c, quantity_obs) AS q, temperature_c, density FROM storage_measurements x
                        WHERE x.storage_unit_id = su.id ORDER BY measured_at DESC LIMIT 1) m ON true
   WHERE su.facility_id = $1 AND su.unit_type = 'tank' AND su.status <> 'inactive'`;

/**
 * Granéis líquidos: caminhões-tanque (carregamento e descarga), baias com skid de medição dedicado a um
 * produto e ligado ao seu tanque, check-list de segurança, pesagem e tancagem.
 */
export class LiquidsRepository extends OpsBase {
  /** Bloqueios: manual e CIPP do tanque (carreta) vencido ou ausente, quando a carreta é cadastrada. */
  private async blocksFor(rows: Record<string, any>[]): Promise<Map<string, TruckOp['blocks']>> {
    const plates = [...new Set(rows.map((r) => r.trailer_plate).filter(Boolean))];
    const certs = plates.length
      ? (
          await this.db.query(
            `SELECT t.plate, (SELECT max(c.valid_until) FROM vehicle_certificates c WHERE c.trailer_id = t.id AND c.cert_type = 'CIPP') AS cipp
               FROM trailers t WHERE t.plate = ANY ($1)`,
            [plates],
          )
        ).rows
      : [];
    const out = new Map<string, TruckOp['blocks']>();
    const today = new Date().toISOString().slice(0, 10);
    for (const r of rows) {
      const b: TruckOp['blocks'] = [];
      if (r.block_reason) b.push({ code: 'operations.blocks.manual', text: r.block_reason });
      const c = certs.find((x) => x.plate === r.trailer_plate);
      if (c && !c.cipp) b.push({ code: 'liquids.blocks.noCipp' });
      else if (c && new Date(c.cipp).toISOString().slice(0, 10) < today) b.push({ code: 'liquids.blocks.cipp', values: { date: new Date(c.cipp).toISOString().slice(0, 10) } });
      out.set(r.id, b);
    }
    return out;
  }

  async tanks(facilityId: string): Promise<Tank[]> {
    const rows = (await this.db.query(`${TANK_SQL} ORDER BY su.code`, [facilityId, this.locale])).rows;
    const active = (
      await this.db.query(
        `SELECT COALESCE(e.source_unit_id, e.target_unit_id) AS tank, o.direction FROM truck_operations o JOIN equipment e ON e.id = o.equipment_id
          WHERE o.facility_id = $1 AND o.kind = 'liquid' AND o.status = 'running'`,
        [facilityId],
      )
    ).rows;
    return rows.map((t): Tank => {
      const cap = num(t.capacity);
      const volume = Math.max(0, Math.round((num(t.measured_q) + num(t.moved)) * 1000) / 1000);
      const pct = cap ? Math.round((volume / cap) * 1000) / 10 : 0;
      const high = t.high_level_pct === null ? 90 : num(t.high_level_pct);
      const low = t.low_level_pct === null ? 10 : num(t.low_level_pct);
      const run = active.find((a) => a.tank === t.id);
      const state: Tank['state'] =
        t.status === 'cleaning' ? 'cleaning' : t.status !== 'active' ? 'maintenance' : !t.measured_at ? 'unmeasured' : pct >= high ? 'high' : pct <= low ? 'low' : run ? (run.direction === 'load' ? 'dispatching' : 'receiving') : 'idle';
      return {
        id: t.id,
        code: t.code,
        productId: t.product_id,
        product: t.product_name,
        productCode: t.product_code,
        capacity: cap,
        volume,
        pct,
        highPct: high,
        lowPct: low,
        temperatureC: t.temperature_c === null ? null : num(t.temperature_c),
        density: t.density === null ? null : num(t.density),
        measuredAt: iso(t.measured_at),
        status: t.status,
        state,
        skids: t.skids ? String(t.skids).split(', ') : [],
      };
    });
  }

  async board(facilityId: string, date: string): Promise<LiquidBoard> {
    const f = await this.facility(facilityId);
    const rows = await this.dayRows(facilityId, 'liquid', date, f.timezone);
    const blocks = await this.blocksFor(rows);
    const ops = rows.map((r) => toOp(r, blocks.get(r.id) ?? []));
    const bays: Bay[] = (
      await this.db.query(
        `SELECT fa.id, fa.name, fa.status AS area_status, fa.status_reason AS area_reason, e.id AS skid_id, e.code AS skid, e.mode, e.status, e.status_reason,
                e.product_id, p.code AS product_code, COALESCE(p.name_i18n->>$2, p.name) AS product, t.code AS tank,
                (SELECT o.id FROM truck_operations o WHERE o.equipment_id = e.id AND o.status IN ('at_bay', 'running') LIMIT 1) AS op
           FROM facility_areas fa
           LEFT JOIN equipment e ON e.area_id = fa.id AND e.equipment_type = 'meter_skid'
           LEFT JOIN products p ON p.id = e.product_id
           LEFT JOIN storage_units t ON t.id = COALESCE(e.source_unit_id, e.target_unit_id)
          WHERE fa.facility_id = $1 AND fa.area_type = 'loading_bay' AND fa.status <> 'inactive'
          ORDER BY fa.code`,
        [facilityId, this.locale],
      )
    ).rows.map((b) => ({
      id: b.id,
      name: b.name,
      skidId: b.skid_id,
      skid: b.skid,
      productId: b.product_id,
      product: b.product,
      productCode: b.product_code,
      mode: b.mode,
      tank: b.tank,
      status: b.area_status !== 'available' && b.area_status !== 'in_use' ? b.area_status : (b.status ?? 'available'),
      reason: b.status_reason ?? b.area_reason,
      opId: b.op,
    }));
    const tanks = await this.tanks(facilityId);
    const k = (
      await this.db.query(
        `SELECT COALESCE(sum(done_qty) FILTER (WHERE direction = 'load'), 0) AS loaded, COALESCE(sum(done_qty) FILTER (WHERE direction = 'unload'), 0) AS unloaded
           FROM truck_operations WHERE facility_id = $1 AND kind = 'liquid' AND status IN ('weighing', 'done', 'running')
            AND (COALESCE(finished_at, started_at) AT TIME ZONE $3)::date = $2::date`,
        [facilityId, date, f.timezone],
      )
    ).rows[0];
    const usable = tanks.filter((t) => t.status === 'active');
    return {
      facilityId,
      timezone: f.timezone,
      date,
      kpis: {
        inTerminal: ops.filter((o) => ['waiting', 'at_bay', 'running', 'weighing'].includes(o.status)).length,
        waiting: ops.filter((o) => o.status === 'waiting').length,
        blocked: ops.filter((o) => o.state === 'blocked').length,
        loadedM3: num(k.loaded),
        unloadedM3: num(k.unloaded),
        storedM3: Math.round(usable.reduce((a, t) => a + t.volume, 0)),
        capacityM3: usable.reduce((a, t) => a + t.capacity, 0),
      },
      bays,
      ops,
      tanks,
    };
  }

  async detail(id: string): Promise<TruckOp> {
    const r = (await this.db.query(this.sql(`WHERE o.id = $1 AND o.kind = 'liquid'`), [id])).rows[0];
    if (!r) throw opNotFound();
    return toOp(r, (await this.blocksFor([r])).get(r.id) ?? []);
  }

  async options(): Promise<LiquidOptions> {
    const [carriers, products] = await Promise.all([
      this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'trucking' AND status = 'active' ORDER BY 2`),
      this.db.query(`SELECT id, code, COALESCE(name_i18n->>$1, name) AS label FROM products WHERE cargo_kind = 'liquid_bulk' AND active ORDER BY 3`, [this.locale]),
    ]);
    return { carriers: carriers.rows, products: products.rows };
  }

  async create(o: LiquidOpInput): Promise<string> {
    await this.facility(o.facilityId);
    await this.checkCarrier(o.carrierCompanyId);
    if (!(await this.db.query(`SELECT 1 FROM products WHERE id = $1 AND cargo_kind = 'liquid_bulk'`, [o.productId])).rowCount) throw invalid('productId');
    // compartimentos: os informados; se a carreta for cadastrada com compartimentos, valem os do cadastro
    const reg = (
      await this.db.query(`SELECT c.capacity, c.uom FROM trailers t JOIN trailer_compartments c ON c.trailer_id = t.id WHERE t.plate = $1 ORDER BY c.compartment_no`, [o.trailerPlate])
    ).rows;
    const comps = reg.length ? reg.map((c) => (c.uom === 'l' ? num(c.capacity) / 1000 : num(c.capacity))) : o.compartments;
    const total = comps.reduce((a, b) => a + b, 0);
    return (
      await this.db.query(
        `INSERT INTO truck_operations (tenant_id, facility_id, op_number, kind, direction, status, scheduled_at, vehicle_plate, trailer_plate, carrier_company_id, driver_name,
                                       product_id, document, compartments, planned_qty, notes, created_by)
         VALUES (${TENANT}, $1, $2, 'liquid', $3, 'scheduled', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, ${USER}) RETURNING id`,
        [o.facilityId, await this.nextNumber(o.facilityId, 'liquid'), o.direction, o.scheduledAt, o.vehiclePlate, o.trailerPlate, o.carrierCompanyId, o.driverName, o.productId, o.document, comps, total, o.notes],
      )
    ).rows[0].id;
  }

  async checklist(id: string, c: LiquidChecklist) {
    const o = await this.lock(id, 'liquid');
    if (!['scheduled', 'waiting', 'at_bay'].includes(o.status)) throw conflict('operations.errors.notOpen');
    const { tareKg, ...items } = c;
    await this.db.query(`UPDATE truck_operations SET checklist = $2, tare_kg = COALESCE($3, tare_kg) WHERE id = $1`, [id, JSON.stringify(items), tareKg ?? null]);
  }

  private ready(o: Record<string, any>) {
    const c = o.checklist ?? {};
    return c.ppe && c.extinguishers && c.mopp && c.seals && o.tare_kg !== null;
  }

  /** Chama o caminhão para uma baia livre cujo skid é do produto e da operação. */
  async call(id: string, skidId: string) {
    const o = await this.lock(id, 'liquid');
    if (o.status !== 'waiting') throw conflict(o.status === 'scheduled' ? 'operations.errors.notArrived' : 'operations.errors.notOpen');
    if (((await this.blocksFor([o])).get(o.id) ?? []).length) throw conflict('operations.errors.blocked');
    if (!this.ready(o)) throw conflict('liquids.errors.checklist');
    const e = (
      await this.db.query(
        `SELECT e.id, e.code, e.status, e.product_id, e.mode, fa.status AS area_status FROM equipment e LEFT JOIN facility_areas fa ON fa.id = e.area_id
          WHERE e.id = $1 AND e.facility_id = $2 AND e.equipment_type = 'meter_skid'`,
        [skidId, o.facility_id],
      )
    ).rows[0];
    if (!e) throw invalid('equipmentId');
    if ((e.status !== 'available' && e.status !== 'in_use') || (e.area_status && !['available', 'in_use'].includes(e.area_status))) {
      throw conflict('operations.errors.equipmentDown', { equipment: e.code });
    }
    if (e.product_id !== o.product_id) throw conflict('liquids.errors.wrongProduct', { equipment: e.code });
    if (e.mode !== 'both' && e.mode !== o.direction) throw conflict('liquids.errors.wrongMode', { equipment: e.code });
    const busy = (await this.db.query(`SELECT op_number FROM truck_operations WHERE equipment_id = $1 AND status IN ('at_bay', 'running') AND id <> $2`, [skidId, id])).rows[0];
    if (busy) throw conflict('operations.errors.equipmentBusy', { equipment: e.code, op: busy.op_number });
    await this.db.query(`UPDATE truck_operations SET equipment_id = $2, status = 'at_bay', called_at = now() WHERE id = $1`, [id, skidId]);
  }

  /** Conecta e inicia: registra o aterramento e o overfill como conferidos no skid. */
  async start(id: string) {
    const o = await this.lock(id, 'liquid');
    if (o.status !== 'at_bay') throw conflict('liquids.errors.notAtBay');
    if (((await this.blocksFor([o])).get(o.id) ?? []).length) throw conflict('operations.errors.blocked');
    const tv = o.truck_visit_id;
    for (const signal of ['grounding', 'overfill', 'emergency_valve']) {
      await this.db.query(`INSERT INTO interlock_events (tenant_id, equipment_id, truck_visit_id, signal, ok) VALUES (${TENANT}, $1, $2, $3, true)`, [o.equipment_id, tv, signal]);
    }
    await this.db.query(`UPDATE truck_operations SET status = 'running', started_at = now() WHERE id = $1`, [id]);
  }

  async measure(id: string, qty: number) {
    const o = await this.lock(id, 'liquid');
    if (o.status !== 'running') throw conflict('operations.errors.notRunning');
    const done = Math.min(num(o.planned_qty), num(o.done_qty) + qty);
    if (o.direction === 'load') {
      // não tira do tanque mais do que ele tem
      const tank = (await this.db.query(`SELECT source_unit_id FROM equipment WHERE id = $1`, [o.equipment_id])).rows[0]?.source_unit_id;
      if (tank) {
        const t = (await this.tanks(o.facility_id)).find((x) => x.id === tank);
        if (t && done > t.volume) throw conflict('liquids.errors.tankLow', { tank: t.code, volume: t.volume });
      }
    }
    await this.db.query(`UPDATE truck_operations SET done_qty = $2 WHERE id = $1`, [id, done]);
  }

  /** Encerra a medição: o volume entra ou sai do tanque; o caminhão vai à pesagem final. */
  async finish(id: string) {
    const o = await this.lock(id, 'liquid');
    if (o.status !== 'running') throw conflict('operations.errors.notRunning');
    if (num(o.done_qty) <= 0) throw conflict('liquids.errors.nothingMeasured');
    const e = (await this.db.query(`SELECT source_unit_id, target_unit_id FROM equipment WHERE id = $1`, [o.equipment_id])).rows[0];
    const tank = e?.source_unit_id ?? e?.target_unit_id;
    if (tank) {
      await this.db.query(
        `INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, owner_company_id, movement_type, quantity, uom, quantity_20c, truck_visit_id, equipment_id, notes, created_by)
         VALUES (${TENANT}, $1, $2, $3, NULL, $4, $5, 'm3', $5, $6, $7, $8, ${USER})`,
        [o.facility_id, tank, o.product_id, o.direction === 'load' ? 'dispatch' : 'receipt', o.done_qty, o.truck_visit_id, o.equipment_id, o.op_number],
      );
    }
    await this.db.query(`UPDATE truck_operations SET status = 'weighing', finished_at = now() WHERE id = $1`, [id]);
  }

  /** Pesagem final: libera a saída. */
  async weigh(id: string, grossKg: number) {
    const o = await this.lock(id, 'liquid');
    if (o.status !== 'weighing') throw conflict('liquids.errors.notWeighing');
    if (o.tare_kg !== null && o.direction === 'load' && grossKg <= num(o.tare_kg)) {
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { grossKg: 'liquids.errors.grossBelowTare' }, { tare: num(o.tare_kg) });
    }
    await this.db.query(`UPDATE truck_operations SET gross_kg = $2, status = 'done', left_at = now() WHERE id = $1`, [id, grossKg]);
  }

  /** Medição manual do tanque (régua/trena): passa a ser a base do volume. */
  async gauge(tankId: string, g: { volumeM3: number; temperatureC?: number | null; density20c?: number | null }) {
    const t = (await this.db.query(`SELECT id, capacity FROM storage_units WHERE id = $1 AND unit_type = 'tank'`, [tankId])).rows[0];
    if (!t) throw new AppError('liquids.errors.tankNotFound', HttpStatus.NOT_FOUND);
    if (t.capacity !== null && g.volumeM3 > num(t.capacity)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { volumeM3: 'liquids.errors.overCapacity' }, { capacity: num(t.capacity) });
    await this.db.query(
      `INSERT INTO storage_measurements (tenant_id, storage_unit_id, measured_at, source, quantity_obs, quantity_20c, temperature_c, density)
       VALUES (${TENANT}, $1, now(), 'manual', $2, $2, $3, $4)`,
      [tankId, g.volumeM3, g.temperatureC ?? null, g.density20c ?? null],
    );
  }
}

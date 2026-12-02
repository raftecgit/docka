import { HttpStatus } from '@nestjs/common';
import { classifyGrain, type ClassifyInput, type DryBoard, type DryOp, type DryOpInput, type DryOptions, type DryPoint, type GrainSample, type Silo, type TruckOp } from '@docka/shared';
import { AppError } from '../common/errors';
import { OpsBase, TENANT, USER, conflict, iso, invalid, num, opNotFound, toOp } from './ops.common';

const UNIT_TYPES = ['silo', 'loadout_bin', 'gravity_bin'];
const POINT_TYPES = ['truck_dumper', 'telescopic_spout', 'gravity_chute'];

/** Estoque de silos, silos de expedição e tulhas: última medição de estoque + movimentos depois dela (t). */
const SILO_SQL = `
  SELECT su.id, su.code, su.unit_type, su.capacity, su.high_level_pct, su.status, su.status_reason, su.product_id, su.parent_id, su.attrs,
         par.code AS parent_code, p.code AS product_code, COALESCE(p.name_i18n->>$2, p.name) AS product_name,
         m.measured_at, m.quantity_obs AS measured_q, th.measured_at AS thermo_at, th.temperature_c,
         COALESCE((SELECT sum(CASE WHEN sm.movement_type IN ('receipt', 'transfer_in', 'adjustment') THEN 1 ELSE -1 END * sm.quantity)
                     FROM stock_movements sm WHERE sm.storage_unit_id = su.id AND (m.measured_at IS NULL OR sm.occurred_at > m.measured_at)), 0) AS moved
    FROM storage_units su
    LEFT JOIN storage_units par ON par.id = su.parent_id
    LEFT JOIN products p ON p.id = su.product_id
    LEFT JOIN LATERAL (SELECT measured_at, quantity_obs FROM storage_measurements x
                        WHERE x.storage_unit_id = su.id AND x.quantity_obs IS NOT NULL ORDER BY measured_at DESC LIMIT 1) m ON true
    LEFT JOIN LATERAL (SELECT measured_at, temperature_c FROM storage_measurements x
                        WHERE x.storage_unit_id = su.id AND x.source = 'thermometry' AND x.temperature_c IS NOT NULL ORDER BY measured_at DESC LIMIT 1) th ON true
   WHERE su.facility_id = $1 AND su.unit_type = ANY ('{silo,loadout_bin,gravity_bin}') AND su.status <> 'inactive'`;

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Granéis sólidos: caminhões graneleiros no recebimento (classificação → tombador → moega → silo)
 * e na expedição (silo de expedição ou tulha → bica telescópica ou gravidade → caminhão), com balança de entrada e saída.
 */
export class DryBulkRepository extends OpsBase {
  private async samples(ids: string[]): Promise<Map<string, GrainSample>> {
    const out = new Map<string, GrainSample>();
    if (!ids.length) return out;
    const rows = (
      await this.db.query(
        `SELECT DISTINCT ON (truck_operation_id) truck_operation_id, moisture_pct, impurity_pct, damaged_pct, within_spec, discount_pct, decision, sampled_at
           FROM quality_samples WHERE truck_operation_id = ANY ($1) ORDER BY truck_operation_id, sampled_at DESC`,
        [ids],
      )
    ).rows;
    for (const s of rows) {
      out.set(s.truck_operation_id, {
        moisture: num(s.moisture_pct),
        impurity: num(s.impurity_pct),
        damaged: num(s.damaged_pct),
        withinSpec: s.within_spec,
        discountPct: num(s.discount_pct),
        decision: s.decision,
        at: iso(s.sampled_at)!,
      });
    }
    return out;
  }

  private blocksOf(r: Record<string, any>, s: GrainSample | undefined): TruckOp['blocks'] {
    const b: TruckOp['blocks'] = [];
    if (r.block_reason) b.push({ code: 'operations.blocks.manual', text: r.block_reason });
    if (s?.decision === 'reject') b.push({ code: 'drybulk.blocks.rejected' });
    return b;
  }

  private async ops(rows: Record<string, any>[]): Promise<DryOp[]> {
    const samples = await this.samples(rows.map((r) => r.id));
    return rows.map((r) => {
      const s = samples.get(r.id);
      return { ...toOp(r, this.blocksOf(r, s)), sample: s ?? null };
    });
  }

  async silos(facilityId: string): Promise<Silo[]> {
    const rows = (await this.db.query(`${SILO_SQL} ORDER BY su.unit_type DESC, su.code`, [facilityId, this.locale])).rows;
    const running = (
      await this.db.query(`SELECT storage_unit_id, direction FROM truck_operations WHERE facility_id = $1 AND kind = 'drybulk' AND status = 'running'`, [facilityId])
    ).rows;
    return rows.map((u): Silo => {
      const cap = num(u.capacity);
      const stock = Math.max(0, r1(num(u.measured_q) + num(u.moved)));
      const pct = cap ? Math.round((stock / cap) * 1000) / 10 : 0;
      const high = u.high_level_pct === null ? 90 : num(u.high_level_pct);
      const maxTemp = Number(u.attrs?.maxTempC ?? 30);
      const temp = u.temperature_c === null ? null : num(u.temperature_c);
      const run = running.find((x) => x.storage_unit_id === u.id);
      const state: Silo['state'] =
        u.status !== 'active'
          ? 'maintenance'
          : !u.measured_at
            ? 'unmeasured'
            : pct >= high
              ? 'high'
              : temp !== null && temp >= maxTemp
                ? 'hot'
                : run
                  ? run.direction === 'unload'
                    ? 'receiving'
                    : 'dispatching'
                  : stock <= 0
                    ? 'empty'
                    : 'idle';
      return {
        id: u.id,
        code: u.code,
        kind: u.unit_type,
        productId: u.product_id,
        product: u.product_name,
        productCode: u.product_code,
        capacity: cap,
        stock,
        pct,
        highPct: high,
        temperatureC: temp,
        maxTempC: maxTemp,
        measuredAt: iso(u.measured_at),
        thermoAt: iso(u.thermo_at),
        status: u.status,
        reason: u.status_reason,
        sourceId: u.parent_id,
        source: u.parent_code,
        state,
      };
    });
  }

  private async points(facilityId: string): Promise<DryPoint[]> {
    return (
      await this.db.query(
        `SELECT e.id, e.code, e.equipment_type, e.status, e.status_reason, e.nominal_rate, e.attrs, fa.status AS area_status, fa.status_reason AS area_reason,
                su.id AS unit_id, su.code AS unit_code, p.id AS product_id, p.code AS product_code, COALESCE(p.name_i18n->>$2, p.name) AS product,
                (SELECT o.id FROM truck_operations o WHERE o.equipment_id = e.id AND o.status = 'running' LIMIT 1) AS op
           FROM equipment e
           LEFT JOIN facility_areas fa ON fa.id = e.area_id
           LEFT JOIN storage_units su ON su.id = CASE WHEN e.equipment_type = 'truck_dumper' THEN e.target_unit_id ELSE e.source_unit_id END
           LEFT JOIN products p ON p.id = su.product_id
          WHERE e.facility_id = $1 AND e.equipment_type = ANY ($3)
          ORDER BY CASE e.equipment_type WHEN 'truck_dumper' THEN 0 ELSE 1 END, e.code`,
        [facilityId, this.locale, POINT_TYPES],
      )
    ).rows.map((e) => ({
      id: e.id,
      code: e.code,
      kind: e.equipment_type === 'truck_dumper' ? 'dumper' : e.equipment_type === 'telescopic_spout' ? 'spout' : 'chute',
      unitId: e.unit_id,
      unit: e.unit_code,
      productId: e.product_id,
      product: e.product,
      productCode: e.product_code,
      status: e.area_status && !['available', 'in_use'].includes(e.area_status) ? e.area_status : e.status,
      reason: e.status_reason ?? e.area_reason,
      rateTph: e.nominal_rate === null ? null : num(e.nominal_rate),
      hopper: e.attrs?.hopper ?? null,
      hopperT: e.attrs?.hopperT === undefined ? null : Number(e.attrs.hopperT),
      opId: e.op,
    }));
  }

  async board(facilityId: string, date: string): Promise<DryBoard> {
    const f = await this.facility(facilityId);
    const ops = await this.ops(await this.dayRows(facilityId, 'drybulk', date, f.timezone));
    const [points, silos] = await Promise.all([this.points(facilityId), this.silos(facilityId)]);
    const k = (
      await this.db.query(
        `SELECT COALESCE(sum(done_qty) FILTER (WHERE direction = 'unload'), 0) AS received, COALESCE(sum(done_qty) FILTER (WHERE direction = 'load'), 0) AS dispatched
           FROM truck_operations WHERE facility_id = $1 AND kind = 'drybulk' AND status IN ('running', 'weighing', 'done')
            AND (COALESCE(finished_at, started_at) AT TIME ZONE $3)::date = $2::date`,
        [facilityId, date, f.timezone],
      )
    ).rows[0];
    const stores = silos.filter((s) => s.kind === 'silo' && s.status === 'active');
    const dumpers = points.filter((p) => p.kind === 'dumper');
    const up = (p: DryPoint) => ['available', 'in_use'].includes(p.status);
    return {
      facilityId,
      timezone: f.timezone,
      date,
      kpis: {
        inTerminal: ops.filter((o) => ['waiting', 'at_bay', 'running', 'weighing'].includes(o.status)).length,
        triage: ops.filter((o) => o.status === 'waiting').length,
        blocked: ops.filter((o) => o.state === 'blocked').length,
        receivedT: r1(num(k.received)),
        dispatchedT: r1(num(k.dispatched)),
        storedT: Math.round(stores.reduce((a, s) => a + s.stock, 0)),
        capacityT: stores.reduce((a, s) => a + s.capacity, 0),
        dumpersFree: dumpers.filter((p) => up(p) && !p.opId).length,
        dumpersTotal: dumpers.length,
        dumpersDown: dumpers.filter((p) => !up(p)).map((p) => p.code),
        alerts: silos
          .filter((s) => s.kind === 'silo' && s.status === 'active' && s.measuredAt && (s.pct >= s.highPct || (s.temperatureC !== null && s.temperatureC >= s.maxTempC)))
          .map((s) => ({ code: s.code, kind: s.pct >= s.highPct ? ('high' as const) : ('hot' as const), pct: s.pct, temperatureC: s.temperatureC })),
      },
      points,
      ops,
      silos,
    };
  }

  async detail(id: string): Promise<DryOp> {
    const r = (await this.db.query(this.sql(`WHERE o.id = $1 AND o.kind = 'drybulk'`), [id])).rows[0];
    if (!r) throw opNotFound();
    return (await this.ops([r]))[0];
  }

  async options(): Promise<DryOptions> {
    const [carriers, owners, products] = await Promise.all([
      this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'trucking' AND status = 'active' ORDER BY 2`),
      this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'cargo_owner' AND status = 'active' ORDER BY 2`),
      this.db.query(`SELECT id, code, COALESCE(name_i18n->>$1, name) AS label FROM products WHERE cargo_kind = 'dry_bulk' AND active ORDER BY 3`, [this.locale]),
    ]);
    return { carriers: carriers.rows, owners: owners.rows, products: products.rows };
  }

  async create(o: DryOpInput): Promise<string> {
    await this.facility(o.facilityId);
    await this.checkCarrier(o.carrierCompanyId);
    if (o.ownerCompanyId && !(await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'cargo_owner'`, [o.ownerCompanyId])).rowCount) throw invalid('ownerCompanyId');
    if (!(await this.db.query(`SELECT 1 FROM products WHERE id = $1 AND cargo_kind = 'dry_bulk'`, [o.productId])).rowCount) throw invalid('productId');
    return (
      await this.db.query(
        `INSERT INTO truck_operations (tenant_id, facility_id, op_number, kind, direction, status, scheduled_at, vehicle_plate, carrier_company_id, owner_company_id, driver_name,
                                       product_id, document, planned_qty, notes, created_by)
         VALUES (${TENANT}, $1, $2, 'drybulk', $3, 'scheduled', $4, $5, $6, $7, $8, $9, $10, $11, $12, ${USER}) RETURNING id`,
        [o.facilityId, await this.nextNumber(o.facilityId, 'drybulk'), o.direction, o.scheduledAt, o.vehiclePlate, o.carrierCompanyId, o.ownerCompanyId, o.driverName, o.productId, o.document, o.plannedT, o.notes],
      )
    ).rows[0].id;
  }

  /** Chegada com a pesagem de entrada: bruto no recebimento, tara na expedição. */
  async arriveWeighed(id: string, weightKg: number) {
    const o = await this.lock(id, 'drybulk');
    if (o.status !== 'scheduled') throw conflict('operations.errors.notScheduled');
    await this.db.query(
      `UPDATE truck_operations SET status = 'waiting', arrived_at = now(), ${o.direction === 'unload' ? 'gross_kg' : 'tare_kg'} = $2 WHERE id = $1`,
      [id, weightKg],
    );
  }

  /** Laudo de classificação (amostra do calador): só no recebimento, antes do tombamento. */
  async classify(id: string, c: ClassifyInput) {
    const o = await this.lock(id, 'drybulk');
    if (o.direction !== 'unload') throw conflict('drybulk.errors.noClassification');
    if (o.status !== 'waiting') throw conflict(o.status === 'scheduled' ? 'operations.errors.notArrived' : 'operations.errors.notOpen');
    const g = classifyGrain(c);
    await this.db.query(
      `INSERT INTO quality_samples (tenant_id, truck_operation_id, product_id, sampled_at, method, moisture_pct, impurity_pct, damaged_pct, within_spec, discount_pct, decision, analyst_id)
       VALUES (${TENANT}, $1, $2, now(), 'calador', $3, $4, $5, $6, $7, $8, ${USER})`,
      [id, o.product_id, c.moisture, c.impurity, c.damaged, g.withinSpec, g.discountPct, g.decision],
    );
  }

  /** Chama o caminhão para um tombador (recebimento) ou uma bica/tulha (expedição) do mesmo produto. */
  async call(id: string, equipmentId: string) {
    const o = await this.lock(id, 'drybulk');
    if (o.status !== 'waiting') throw conflict(o.status === 'scheduled' ? 'operations.errors.notArrived' : 'operations.errors.notOpen');
    const sample = (await this.samples([id])).get(id);
    if (this.blocksOf(o, sample).length) throw conflict('operations.errors.blocked');
    if (o.direction === 'unload' && !sample) throw conflict('drybulk.errors.classifyFirst');
    const e = (
      await this.db.query(
        `SELECT e.id, e.code, e.equipment_type, e.status, fa.status AS area_status,
                CASE WHEN e.equipment_type = 'truck_dumper' THEN e.target_unit_id ELSE e.source_unit_id END AS unit_id
           FROM equipment e LEFT JOIN facility_areas fa ON fa.id = e.area_id
          WHERE e.id = $1 AND e.facility_id = $2 AND e.equipment_type = ANY ($3)`,
        [equipmentId, o.facility_id, POINT_TYPES],
      )
    ).rows[0];
    if (!e) throw invalid('equipmentId');
    if ((o.direction === 'unload') !== (e.equipment_type === 'truck_dumper')) throw conflict('drybulk.errors.wrongPoint', { equipment: e.code });
    if (!['available', 'in_use'].includes(e.status) || (e.area_status && !['available', 'in_use'].includes(e.area_status))) {
      throw conflict('operations.errors.equipmentDown', { equipment: e.code });
    }
    const busy = (await this.db.query(`SELECT op_number FROM truck_operations WHERE equipment_id = $1 AND status = 'running' AND id <> $2`, [equipmentId, id])).rows[0];
    if (busy) throw conflict('operations.errors.equipmentBusy', { equipment: e.code, op: busy.op_number });
    const unit = (await this.silos(o.facility_id)).find((s) => s.id === e.unit_id);
    if (!unit) throw conflict('drybulk.errors.noUnit', { equipment: e.code });
    if (unit.productId !== o.product_id) throw conflict('drybulk.errors.wrongProduct', { equipment: e.code, unit: unit.code });
    if (unit.status !== 'active') throw conflict('drybulk.errors.unitDown', { unit: unit.code });
    const left = num(o.planned_qty) - num(o.done_qty);
    if (o.direction === 'unload') {
      // espaço no silo, contando os caminhões que já estão tombando nele
      const incoming = (
        await this.db.query(`SELECT COALESCE(sum(planned_qty - done_qty), 0) AS q FROM truck_operations WHERE storage_unit_id = $1 AND status = 'running' AND kind = 'drybulk' AND direction = 'unload'`, [
          unit.id,
        ])
      ).rows[0].q;
      if (unit.stock + num(incoming) + left > unit.capacity) throw conflict('drybulk.errors.siloFull', { unit: unit.code, free: Math.max(0, Math.floor(unit.capacity - unit.stock - num(incoming))) });
    } else if (unit.stock < left) {
      throw conflict('drybulk.errors.binLow', { unit: unit.code, stock: unit.stock });
    }
    await this.db.query(
      `UPDATE truck_operations SET equipment_id = $2, storage_unit_id = $3, status = 'running', called_at = now(), started_at = now() WHERE id = $1`,
      [id, equipmentId, unit.id],
    );
  }

  /** Registra o que foi tombado ou carregado (t). */
  async step(id: string, qty: number) {
    const o = await this.lock(id, 'drybulk');
    if (o.status !== 'running') throw conflict('operations.errors.notRunning');
    const done = r1(Math.min(num(o.planned_qty), num(o.done_qty) + qty));
    if (o.direction === 'load') {
      const unit = (await this.silos(o.facility_id)).find((s) => s.id === o.storage_unit_id);
      if (unit && done > unit.stock) throw conflict('drybulk.errors.binLow', { unit: unit.code, stock: unit.stock });
    }
    await this.db.query(`UPDATE truck_operations SET done_qty = $2 WHERE id = $1`, [id, done]);
  }

  /** Fim do tombamento/carregamento: o peso entra no silo ou sai do silo de expedição; o caminhão vai à balança de saída. */
  async finish(id: string) {
    const o = await this.lock(id, 'drybulk');
    if (o.status !== 'running') throw conflict('operations.errors.notRunning');
    if (num(o.done_qty) <= 0) throw conflict('drybulk.errors.nothingDone');
    if (o.storage_unit_id) {
      await this.db.query(
        `INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, owner_company_id, movement_type, quantity, uom, equipment_id, notes, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, 't', $7, $8, ${USER})`,
        [o.facility_id, o.storage_unit_id, o.product_id, o.owner_company_id, o.direction === 'unload' ? 'receipt' : 'dispatch', o.done_qty, o.equipment_id, o.op_number],
      );
    }
    await this.db.query(`UPDATE truck_operations SET status = 'weighing', finished_at = now() WHERE id = $1`, [id]);
  }

  /** Balança de saída: tara no recebimento, bruto na expedição. */
  async weigh(id: string, weightKg: number) {
    const o = await this.lock(id, 'drybulk');
    if (o.status !== 'weighing') throw conflict('drybulk.errors.notWeighing');
    if (o.direction === 'unload') {
      if (o.gross_kg !== null && weightKg >= num(o.gross_kg)) {
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { weightKg: 'drybulk.errors.tareAboveGross' }, { gross: num(o.gross_kg) });
      }
      await this.db.query(`UPDATE truck_operations SET tare_kg = $2, status = 'done', left_at = now() WHERE id = $1`, [id, weightKg]);
    } else {
      if (o.tare_kg !== null && weightKg <= num(o.tare_kg)) {
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { weightKg: 'liquids.errors.grossBelowTare' }, { tare: num(o.tare_kg) });
      }
      await this.db.query(`UPDATE truck_operations SET gross_kg = $2, status = 'done', left_at = now() WHERE id = $1`, [id, weightKg]);
    }
  }

  private async unit(unitId: string, types = UNIT_TYPES) {
    const u = (await this.db.query(`SELECT id, facility_id, unit_type, capacity, parent_id, product_id FROM storage_units WHERE id = $1 AND unit_type = ANY ($2)`, [unitId, types])).rows[0];
    if (!u) throw new AppError('drybulk.errors.unitNotFound', HttpStatus.NOT_FOUND);
    return u;
  }

  /** Enche o silo de expedição ou a tulha a partir do silo de armazenagem que o abastece. */
  async fill(binId: string, qty: number) {
    const b = await this.unit(binId, ['loadout_bin', 'gravity_bin']);
    const all = await this.silos(b.facility_id);
    const bin = all.find((s) => s.id === binId)!;
    const src = all.find((s) => s.id === b.parent_id);
    if (!src) throw conflict('drybulk.errors.noSource', { unit: bin.code });
    if (src.productId !== bin.productId) throw conflict('drybulk.errors.wrongProduct', { equipment: src.code, unit: bin.code });
    if (src.status !== 'active' || bin.status !== 'active') throw conflict('drybulk.errors.unitDown', { unit: src.status !== 'active' ? src.code : bin.code });
    if (qty > src.stock) throw conflict('drybulk.errors.binLow', { unit: src.code, stock: src.stock });
    if (bin.stock + qty > bin.capacity) throw conflict('drybulk.errors.siloFull', { unit: bin.code, free: Math.max(0, Math.floor(bin.capacity - bin.stock)) });
    const g = (await this.db.query(`SELECT gen_random_uuid() AS g`)).rows[0].g;
    for (const [unit, type] of [
      [src.id, 'transfer_out'],
      [bin.id, 'transfer_in'],
    ]) {
      await this.db.query(
        `INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, movement_type, quantity, uom, transfer_group, notes, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, 't', $6, $7, ${USER})`,
        [b.facility_id, unit, bin.productId, type, qty, g, `${src.code} → ${bin.code}`],
      );
    }
  }

  /** Leitura da termometria (temperatura máxima dos cabos). */
  async thermometry(unitId: string, temperatureC: number) {
    await this.unit(unitId);
    await this.db.query(`INSERT INTO storage_measurements (tenant_id, storage_unit_id, measured_at, source, temperature_c) VALUES (${TENANT}, $1, now(), 'thermometry', $2)`, [unitId, temperatureC]);
  }

  /** Inventário (cubagem/levantamento): passa a ser a base do estoque. */
  async stockCount(unitId: string, stockT: number) {
    const u = await this.unit(unitId);
    if (u.capacity !== null && stockT > num(u.capacity)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { stockT: 'drybulk.errors.overCapacity' }, { capacity: num(u.capacity) });
    await this.db.query(`INSERT INTO storage_measurements (tenant_id, storage_unit_id, measured_at, source, quantity_obs) VALUES (${TENANT}, $1, now(), 'manual', $2)`, [unitId, stockT]);
  }
}

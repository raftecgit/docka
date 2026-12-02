import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { usesContainer, type WhBlock, type WhBoard, type WhDock, type WhJob, type WhJobInput, type WhOptions, type WhYardSlot } from '@docka/shared';
import { AppError } from '../common/errors';

const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
export const jobNotFound = () => new AppError('warehouse.errors.jobNotFound', HttpStatus.NOT_FOUND);
const conflict = (code: string, values?: Record<string, string | number>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
const invalid = (field: string, code = 'catalog.invalidRef') => new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [field]: code });

/** Situação do contêiner no pátio do armazém → cor do mapa. */
const YARD_STATE: Record<string, WhYardSlot['state']> = {
  awaiting_unstuff: 'wait',
  import_full: 'wait',
  customs_hold: 'customs',
  empty_for_stuffing: 'empty',
  empty_available: 'empty',
  unstuffed_empty: 'emptyDone',
  stuffed_awaiting_ship: 'stuffed',
  export_full: 'stuffed',
  in_operation: 'atDock',
};

const JOB_SQL = `
  SELECT j.*, COALESCE(c.trade_name, c.legal_name) AS client,
         l.id AS lot_id, l.lot_number, l.description AS cargo, l.packaging, l.customs_doc_type, l.customs_doc_number, l.is_dangerous, l.needs_cold,
         l.status AS lot_status, l.hold_reason, l.storage_unit_id AS lot_unit_id,
         y.container_number, y.iso_type, y.status AS yard_status, ysu.code AS yard_slot,
         d.code AS dock_code, COALESCE(d.attrs->>'short', d.code) AS dock_short,
         tu.code AS unit_code, ta.name AS unit_area,
         a.reference AS appt_ref, a.status AS appt_status, tv.status AS tv_status,
         (SELECT array_agg(h.hold_type ORDER BY h.applied_at) FROM cargo_holds h
           WHERE h.active AND h.facility_id = j.facility_id AND y.container_number IS NOT NULL AND h.container_number = y.container_number) AS holds
    FROM warehouse_jobs j
    LEFT JOIN companies c ON c.id = j.client_company_id
    LEFT JOIN LATERAL (SELECT cl.* FROM warehouse_job_lots wl JOIN cargo_lots cl ON cl.id = wl.cargo_lot_id WHERE wl.job_id = j.id ORDER BY cl.lot_number LIMIT 1) l ON true
    LEFT JOIN yard_inventory y ON y.id = j.yard_inventory_id
    LEFT JOIN storage_units ysu ON ysu.id = y.storage_unit_id
    LEFT JOIN facility_areas d ON d.id = j.dock_area_id
    LEFT JOIN storage_units tu ON tu.id = j.target_unit_id
    LEFT JOIN facility_areas ta ON ta.id = tu.area_id
    LEFT JOIN appointments a ON a.id = j.appointment_id
    LEFT JOIN LATERAL (SELECT status FROM truck_visits t WHERE t.appointment_id = a.id ORDER BY t.created_at DESC LIMIT 1) tv ON true`;

/**
 * Armazém – carga solta e CFS: trabalhos do dia (entrega, retirada, ova, desova), docas e pátio reservado.
 * Concluir um trabalho mexe no estoque (lote, posição, movimento) e no contêiner do pátio.
 */
export class WarehouseRepository {
  constructor(private readonly db: PoolClient) {}

  private job(r: Record<string, any>): WhJob {
    const blocks: WhBlock[] = [];
    if (r.block_reason) blocks.push({ kind: 'manual', code: null, text: r.block_reason });
    for (const h of r.holds ?? []) blocks.push({ kind: 'hold', code: h, text: null });
    if (r.lot_status === 'held') blocks.push({ kind: 'lot', code: r.hold_reason, text: null });
    const active = !['done', 'cancelled', 'in_progress'].includes(r.status);
    const state: WhJob['state'] =
      r.status === 'done' ? 'done' : r.status === 'cancelled' ? 'cancelled' : r.status === 'in_progress' ? 'running' : active && blocks.length ? 'blocked' : 'scheduled';
    return {
      id: r.id,
      number: r.job_number,
      jobType: r.job_type,
      scheduledAt: iso(r.scheduled_at)!,
      status: r.status,
      state,
      clientId: r.client_company_id,
      client: r.client,
      lotId: r.lot_id,
      lotNumber: r.lot_number,
      cargo: r.cargo,
      packaging: r.packaging,
      doc: r.customs_doc_type && r.customs_doc_type !== 'none' ? `${r.customs_doc_type} ${r.customs_doc_number ?? ''}`.trim() : null,
      isDangerous: !!r.is_dangerous,
      needsCold: !!r.needs_cold,
      container: r.container_number,
      containerIso: r.iso_type,
      yardSlot: r.yard_slot,
      vehiclePlate: r.vehicle_plate,
      appointmentRef: r.appt_ref,
      truckStatus: r.appt_ref ? (r.tv_status === 'completed' ? 'completed' : r.tv_status === 'in_yard' ? 'in_yard' : r.tv_status === 'pre_gate' ? 'pre_gate' : 'expected') : null,
      dockId: r.dock_area_id,
      dock: r.dock_short,
      area: r.unit_code ? [r.unit_area, r.unit_code].filter(Boolean).join(' · ') : null,
      areaId: r.target_unit_id,
      team: r.team,
      qtyPlanned: num(r.qty_planned),
      qtyDone: num(r.qty_done),
      uom: r.uom ?? 'vol',
      blocks,
      notes: r.notes,
      startedAt: iso(r.started_at),
      finishedAt: iso(r.finished_at),
    };
  }

  private async facility(id: string) {
    const f = (await this.db.query(`SELECT id, timezone FROM facilities WHERE id = $1`, [id])).rows[0];
    if (!f) throw invalid('facilityId');
    return f as { id: string; timezone: string };
  }

  /** Instalações com armazém (para a escolha na tela). */
  async facilities(): Promise<{ id: string; label: string }[]> {
    return (
      await this.db.query(
        `SELECT f.id, f.code || ' · ' || f.name AS label FROM facilities f
          WHERE f.active AND EXISTS (SELECT 1 FROM facility_areas a WHERE a.facility_id = f.id AND a.area_type = 'warehouse')
          ORDER BY f.code`,
      )
    ).rows;
  }

  async board(facilityId: string, date: string): Promise<WhBoard> {
    const f = await this.facility(facilityId);
    const wh = (await this.db.query(`SELECT name FROM facility_areas WHERE facility_id = $1 AND area_type = 'warehouse' ORDER BY code LIMIT 1`, [facilityId])).rows[0];
    const jobs = (
      await this.db.query(
        `${JOB_SQL}
          WHERE j.facility_id = $1 AND j.status <> 'cancelled'
            AND ((j.scheduled_at AT TIME ZONE $3)::date = $2::date OR (j.status = 'in_progress' AND (j.scheduled_at AT TIME ZONE $3)::date < $2::date))
          ORDER BY j.scheduled_at, j.job_number`,
        [facilityId, date, f.timezone],
      )
    ).rows.map((r) => this.job(r));

    const docksRows = (
      await this.db.query(
        `SELECT id, code, name, status, status_reason, COALESCE(attrs->>'short', code) AS short, COALESCE(attrs->>'kind', 'truck') AS kind
           FROM facility_areas WHERE facility_id = $1 AND area_type = 'dock' AND status <> 'inactive'
          ORDER BY COALESCE(attrs->>'short', code)`,
        [facilityId],
      )
    ).rows;
    const active = (
      await this.db.query(
        `SELECT id, dock_area_id, status, scheduled_at FROM warehouse_jobs
          WHERE facility_id = $1 AND dock_area_id IS NOT NULL AND status IN ('scheduled', 'assigned', 'in_progress') ORDER BY scheduled_at`,
        [facilityId],
      )
    ).rows;
    const docks: WhDock[] = docksRows.map((d) => ({
      id: d.id,
      code: d.code,
      short: d.short,
      name: d.name,
      kind: d.kind === 'container' ? 'container' : 'truck',
      status: d.status,
      statusReason: d.status_reason,
      runningJobId: active.find((j) => j.dock_area_id === d.id && j.status === 'in_progress')?.id ?? null,
      reservedJobId: active.find((j) => j.dock_area_id === d.id && j.status !== 'in_progress')?.id ?? null,
    }));

    // pátio reservado ao armazém: posições e o que está nelas
    const yardArea = (
      await this.db.query(
        `SELECT id, name FROM facility_areas WHERE facility_id = $1 AND area_type = 'yard_block' AND attrs->>'reservedFor' = 'warehouse' ORDER BY code LIMIT 1`,
        [facilityId],
      )
    ).rows[0];
    const rows: { id: string; slots: WhYardSlot[] }[] = [];
    let yardUsed = 0;
    let yardTotal = 0;
    if (yardArea) {
      const slots = (
        await this.db.query(
          `SELECT su.id, su.code, y.id AS yid, y.container_number, y.iso_type, y.status,
                  EXISTS (SELECT 1 FROM cargo_holds h WHERE h.active AND h.facility_id = su.facility_id AND h.container_number = y.container_number AND h.hold_type = 'customs') AS customs,
                  (SELECT j.id || '|' || j.job_number || '|' || j.status FROM warehouse_jobs j WHERE j.yard_inventory_id = y.id AND j.status <> 'cancelled'
                    ORDER BY (j.status IN ('in_progress', 'assigned', 'scheduled')) DESC, j.scheduled_at DESC LIMIT 1) AS job
             FROM storage_units su
             LEFT JOIN yard_inventory y ON y.storage_unit_id = su.id AND y.departed_at IS NULL
            WHERE su.area_id = $1 AND su.unit_type = 'yard_slot' AND su.status <> 'inactive'
            ORDER BY su.code`,
          [yardArea.id],
        )
      ).rows;
      for (const s of slots) {
        const m = /([A-Z])(\d{1,2})$/.exec(s.code);
        const rowId = m ? m[1] : s.code[0];
        const [jobId, jobNumber, jobStatus] = s.job ? String(s.job).split('|') : [null, null, null];
        let state: WhYardSlot['state'] = s.yid ? (YARD_STATE[s.status] ?? 'other') : 'free';
        if (s.yid && s.customs && state === 'wait') state = 'customs';
        if (jobStatus === 'in_progress') state = 'atDock';
        let row = rows.find((r) => r.id === rowId);
        if (!row) rows.push((row = { id: rowId, slots: [] }));
        row.slots.push({ unitId: s.id, code: s.code, pos: m ? m[2].padStart(2, '0') : s.code, containerId: s.yid, container: s.container_number, iso: s.iso_type, state, jobId, jobNumber });
        yardTotal++;
        if (s.yid) yardUsed++;
      }
    }

    const loc = (
      await this.db.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM cargo_lots l WHERE l.storage_unit_id = su.id AND l.packages_on_hand > 0))::int AS used
           FROM storage_units su WHERE su.facility_id = $1 AND su.unit_type IN ('warehouse_location', 'cold_room_location') AND su.status <> 'inactive'`,
        [facilityId],
      )
    ).rows[0];
    const running = jobs.filter((j) => j.state === 'running');
    return {
      facilityId,
      timezone: f.timezone,
      date,
      warehouse: wh?.name ?? null,
      kpis: {
        jobs: jobs.length,
        done: jobs.filter((j) => j.state === 'done').length,
        running: running.length,
        runningDocks: new Set(running.map((j) => j.dockId).filter(Boolean)).size,
        waitingDock: jobs.filter((j) => j.state === 'scheduled' && !j.dockId).length,
        blocked: jobs.filter((j) => j.state === 'blocked').length,
        locationsUsed: loc.used,
        locationsTotal: loc.total,
        yardUsed,
        yardTotal,
      },
      docks,
      jobs,
      yard: { area: yardArea?.name ?? null, rows },
    };
  }

  async options(facilityId: string, date: string): Promise<WhOptions> {
    const f = await this.facility(facilityId);
    const [clients, locations, lots, containers, appts] = await Promise.all([
      this.db.query(
        `SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies
          WHERE company_type IN ('cargo_owner', 'freight_forwarder', 'customs_broker') AND status = 'active' ORDER BY 2`,
      ),
      this.db.query(
        `SELECT su.id, su.code, fa.name AS area FROM storage_units su LEFT JOIN facility_areas fa ON fa.id = su.area_id
          WHERE su.facility_id = $1 AND su.unit_type IN ('warehouse_location', 'cold_room_location') AND su.status = 'active' ORDER BY su.code`,
        [facilityId],
      ),
      this.db.query(
        `SELECT l.id, l.lot_number, l.description, l.packages_on_hand, l.client_company_id, l.storage_unit_id
           FROM cargo_lots l WHERE l.facility_id = $1 AND l.status IN ('stored', 'partially_out', 'held') AND l.packages_on_hand > 0 ORDER BY l.lot_number`,
        [facilityId],
      ),
      this.db.query(
        `SELECT y.id, y.container_number, y.iso_type, su.code AS slot, y.status FROM yard_inventory y
           JOIN storage_units su ON su.id = y.storage_unit_id JOIN facility_areas fa ON fa.id = su.area_id
          WHERE y.facility_id = $1 AND y.departed_at IS NULL AND fa.attrs->>'reservedFor' = 'warehouse' ORDER BY su.code`,
        [facilityId],
      ),
      this.db.query(
        `SELECT a.id, a.reference, v.plate, s.starts_at, o.code AS op
           FROM appointments a JOIN time_slots s ON s.id = a.slot_id JOIN operation_types o ON o.id = s.operation_type_id
           LEFT JOIN vehicles v ON v.id = a.vehicle_id
          WHERE s.facility_id = $1 AND o.cargo_kind = 'breakbulk' AND (s.starts_at AT TIME ZONE $3)::date = $2::date
            AND a.status IN ('requested', 'pending_release', 'confirmed', 'en_route', 'arrived', 'in_process')
          ORDER BY s.starts_at LIMIT 200`,
        [facilityId, date, f.timezone],
      ),
    ]);
    return {
      clients: clients.rows,
      locations: locations.rows,
      lots: lots.rows.map((l) => ({ id: l.id, number: l.lot_number, label: l.description, onHand: Number(l.packages_on_hand), clientId: l.client_company_id, unitId: l.storage_unit_id })),
      containers: containers.rows.map((c) => ({ id: c.id, container: c.container_number, iso: c.iso_type, slot: c.slot, status: c.status })),
      appointments: appts.rows.map((a) => ({ id: a.id, reference: a.reference, plate: a.plate, startsAt: iso(a.starts_at)!, operation: a.op })),
    };
  }

  async find(id: string): Promise<WhJob> {
    const r = (await this.db.query(`${JOB_SQL} WHERE j.id = $1`, [id])).rows[0];
    if (!r) throw jobNotFound();
    return this.job(r);
  }

  private async lock(id: string) {
    const r = (await this.db.query(`SELECT * FROM warehouse_jobs WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!r) throw jobNotFound();
    return r;
  }

  /* ---------------------------------------------------------------- */
  /* Novo trabalho                                                     */
  /* ---------------------------------------------------------------- */

  async create(j: WhJobInput): Promise<string> {
    await this.facility(j.facilityId);
    const fieldCheck = async (sql: string, params: unknown[], field: string) => {
      if (!(await this.db.query(sql, params)).rowCount) throw invalid(field);
    };
    if (j.clientCompanyId) await fieldCheck(`SELECT 1 FROM companies WHERE id = $1 AND company_type IN ('cargo_owner', 'freight_forwarder', 'customs_broker')`, [j.clientCompanyId], 'clientCompanyId');
    if (j.targetUnitId) {
      await fieldCheck(`SELECT 1 FROM storage_units WHERE id = $1 AND facility_id = $2 AND unit_type IN ('warehouse_location', 'cold_room_location') AND status = 'active'`, [j.targetUnitId, j.facilityId], 'targetUnitId');
    }
    if (j.appointmentId) {
      await fieldCheck(`SELECT 1 FROM appointments a JOIN time_slots s ON s.id = a.slot_id WHERE a.id = $1 AND s.facility_id = $2`, [j.appointmentId, j.facilityId], 'appointmentId');
    }
    let plate = j.vehiclePlate ?? null;
    if (j.appointmentId && !plate) {
      plate = (await this.db.query(`SELECT v.plate FROM appointments a LEFT JOIN vehicles v ON v.id = a.vehicle_id WHERE a.id = $1`, [j.appointmentId])).rows[0]?.plate ?? null;
    }

    // contêiner do pátio do armazém, na situação certa para ova ou desova
    let container: { id: string; container_number: string; status: string } | null = null;
    if (usesContainer(j.jobType)) {
      container = (
        await this.db.query(`SELECT id, container_number, status FROM yard_inventory WHERE id = $1 AND facility_id = $2 AND departed_at IS NULL`, [j.yardInventoryId, j.facilityId])
      ).rows[0];
      if (!container) throw invalid('yardInventoryId');
      const ok = j.jobType === 'unstuff' ? ['awaiting_unstuff', 'import_full', 'customs_hold'] : ['empty_for_stuffing', 'unstuffed_empty', 'empty_available'];
      if (!ok.includes(container.status)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { yardInventoryId: `warehouse.errors.container.${j.jobType}` });
      const busy = (await this.db.query(`SELECT job_number FROM warehouse_jobs WHERE yard_inventory_id = $1 AND status IN ('scheduled', 'assigned', 'in_progress', 'blocked')`, [container.id])).rows[0];
      if (busy) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { yardInventoryId: 'warehouse.errors.containerBusy' }, { job: busy.job_number });
    }

    // lote: novo (entrega/desova) ou guardado (retirada/ova)
    let lotId = j.lotId;
    let target = j.targetUnitId;
    if (j.jobType === 'receive' || j.jobType === 'unstuff') {
      const l = j.lot!;
      lotId = (
        await this.db.query(
          `INSERT INTO cargo_lots (tenant_id, facility_id, lot_number, client_company_id, customs_doc_type, customs_doc_number, description, packaging, packages_total, packages_on_hand,
                                   gross_weight_kg, is_dangerous, imo_class, needs_cold, origin_container, status)
           VALUES (${TENANT}, $1, next_document_number(${TENANT}, $1, 'cargo_lot'), $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11, $12, 'expected') RETURNING id`,
          [j.facilityId, j.clientCompanyId, l.customsDocType, l.customsDocNumber, l.description, l.packaging, Math.round(j.qty), l.grossWeightKg ?? null, l.isDangerous, l.isDangerous ? l.imoClass : null, l.needsCold, container?.container_number ?? null],
        )
      ).rows[0].id;
    } else {
      const lot = (await this.db.query(`SELECT * FROM cargo_lots WHERE id = $1 AND facility_id = $2`, [lotId, j.facilityId])).rows[0];
      if (!lot) throw invalid('lotId');
      if (!['stored', 'partially_out', 'held'].includes(lot.status)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { lotId: 'warehouse.errors.lotNotStored' });
      const reserved = Number(
        (
          await this.db.query(
            `SELECT COALESCE(sum(wl.qty_planned - COALESCE(wl.qty_done, 0)), 0) AS n FROM warehouse_job_lots wl JOIN warehouse_jobs w ON w.id = wl.job_id
              WHERE wl.cargo_lot_id = $1 AND w.job_type IN ('deliver', 'stuff') AND w.status IN ('scheduled', 'assigned', 'in_progress', 'blocked')`,
            [lotId],
          )
        ).rows[0].n,
      );
      const free = Number(lot.packages_on_hand) - reserved;
      if (j.qty > free) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { qty: 'warehouse.errors.notEnough' }, { free });
      target = target ?? lot.storage_unit_id;
    }
    const id = (
      await this.db.query(
        `INSERT INTO warehouse_jobs (tenant_id, facility_id, job_number, job_type, scheduled_at, appointment_id, yard_inventory_id, client_company_id, team,
                                     qty_planned, qty_done, uom, status, vehicle_plate, target_unit_id, notes, created_by)
         VALUES (${TENANT}, $1, next_document_number(${TENANT}, $1, 'warehouse_job'), $2, $3, $4, $5,
                 COALESCE($6, (SELECT client_company_id FROM cargo_lots WHERE id = $7)), $8, $9, 0, $10, 'scheduled', $11, $12, $13, ${USER})
         RETURNING id`,
        [j.facilityId, j.jobType, j.scheduledAt, j.appointmentId, container?.id ?? null, j.clientCompanyId, lotId, j.team, j.qty, j.uom, plate, target, j.notes],
      )
    ).rows[0].id;
    await this.db.query(`INSERT INTO warehouse_job_lots (job_id, cargo_lot_id, qty_planned, qty_done) VALUES ($1, $2, $3, 0)`, [id, lotId, j.qty]);
    return id;
  }

  /* ---------------------------------------------------------------- */
  /* Doca, início, volumes, conclusão                                  */
  /* ---------------------------------------------------------------- */

  async assignDock(id: string, dockId: string | null) {
    const j = await this.lock(id);
    if (!['scheduled', 'assigned', 'blocked'].includes(j.status)) throw conflict('warehouse.errors.notOpen');
    if (!dockId) {
      await this.db.query(`UPDATE warehouse_jobs SET dock_area_id = NULL, status = 'scheduled' WHERE id = $1`, [id]);
      return;
    }
    const d = (await this.db.query(`SELECT id, status, COALESCE(attrs->>'kind', 'truck') AS kind, COALESCE(attrs->>'short', code) AS short FROM facility_areas WHERE id = $1 AND facility_id = $2 AND area_type = 'dock'`, [dockId, j.facility_id])).rows[0];
    if (!d) throw invalid('dockId');
    if (d.status !== 'available' && d.status !== 'in_use') throw conflict('warehouse.errors.dockBlocked', { dock: d.short });
    const need = usesContainer(j.job_type) ? 'container' : 'truck';
    if (d.kind !== need) throw conflict(`warehouse.errors.dockKind.${need}`, { dock: d.short });
    const other = (await this.db.query(`SELECT job_number FROM warehouse_jobs WHERE dock_area_id = $1 AND id <> $2 AND status IN ('scheduled', 'assigned', 'in_progress')`, [dockId, id])).rows[0];
    if (other) throw conflict('warehouse.errors.dockBusy', { dock: d.short, job: other.job_number });
    await this.db.query(`UPDATE warehouse_jobs SET dock_area_id = $2, status = 'assigned' WHERE id = $1`, [id, dockId]);
  }

  private async blocked(id: string): Promise<boolean> {
    return this.find(id).then((j) => j.blocks.length > 0);
  }

  async start(id: string) {
    const j = await this.lock(id);
    if (!['scheduled', 'assigned'].includes(j.status)) throw conflict('warehouse.errors.notOpen');
    if (!j.dock_area_id) throw conflict('warehouse.errors.noDock');
    if (await this.blocked(id)) throw conflict('warehouse.errors.blocked');
    const running = (await this.db.query(`SELECT job_number FROM warehouse_jobs WHERE dock_area_id = $1 AND status = 'in_progress' AND id <> $2`, [j.dock_area_id, id])).rows[0];
    if (running) throw conflict('warehouse.errors.dockBusy', { dock: '', job: running.job_number });
    await this.db.query(`UPDATE warehouse_jobs SET status = 'in_progress', started_at = now() WHERE id = $1`, [id]);
    if (j.yard_inventory_id) await this.db.query(`UPDATE yard_inventory SET status = 'in_operation' WHERE id = $1`, [j.yard_inventory_id]);
  }

  async progress(id: string, qty: number) {
    const j = await this.lock(id);
    if (j.status !== 'in_progress') throw conflict('warehouse.errors.notRunning');
    const done = Math.min(Number(j.qty_planned), Number(j.qty_done ?? 0) + qty);
    await this.db.query(`UPDATE warehouse_jobs SET qty_done = $2 WHERE id = $1`, [id, done]);
    await this.db.query(`UPDATE warehouse_job_lots SET qty_done = $2 WHERE job_id = $1`, [id, done]);
  }

  /** Conclui: a quantidade final (padrão: a programada) entra ou sai do estoque; a doca fica livre. */
  async finish(id: string, qty: number | null) {
    const j = await this.lock(id);
    if (j.status !== 'in_progress') throw conflict('warehouse.errors.notRunning');
    const final = qty ?? Math.max(Number(j.qty_planned), Number(j.qty_done ?? 0));
    const wl = (await this.db.query(`SELECT cargo_lot_id FROM warehouse_job_lots WHERE job_id = $1 LIMIT 1`, [id])).rows[0];
    const lot = wl ? (await this.db.query(`SELECT * FROM cargo_lots WHERE id = $1 FOR UPDATE`, [wl.cargo_lot_id])).rows[0] : null;
    const incoming = j.job_type === 'receive' || j.job_type === 'unstuff';
    const unit = j.target_unit_id ?? lot?.storage_unit_id ?? null;
    if (!unit) throw conflict('warehouse.errors.noLocation');
    if (lot) {
      const pk = Math.round(final);
      if (incoming) {
        await this.db.query(
          `UPDATE cargo_lots SET packages_on_hand = packages_on_hand + $2, packages_total = GREATEST(packages_total, packages_on_hand + $2),
                  status = CASE WHEN status = 'held' THEN 'held' ELSE 'stored' END, storage_unit_id = $3, received_at = COALESCE(received_at, now())
            WHERE id = $1`,
          [lot.id, pk, unit],
        );
      } else {
        if (pk > Number(lot.packages_on_hand)) throw conflict('warehouse.errors.notEnough', { free: Number(lot.packages_on_hand) });
        await this.db.query(
          `UPDATE cargo_lots SET packages_on_hand = packages_on_hand - $2,
                  status = CASE WHEN packages_on_hand - $2 <= 0 THEN 'out' ELSE 'partially_out' END
            WHERE id = $1`,
          [lot.id, pk],
        );
      }
      await this.db.query(
        `INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, cargo_lot_id, owner_company_id, movement_type, quantity, uom, warehouse_job_id, notes, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, ${USER})`,
        [j.facility_id, unit, lot.id, lot.client_company_id, incoming ? 'receipt' : 'dispatch', final, ['vol', 'pallet', 'kg', 't', 'un'].includes(j.uom) ? j.uom : 'vol', id, j.job_number],
      );
    }
    if (j.yard_inventory_id) {
      await this.db.query(
        `UPDATE yard_inventory SET status = $2, is_full = $3 WHERE id = $1`,
        [j.yard_inventory_id, j.job_type === 'unstuff' ? 'unstuffed_empty' : 'stuffed_awaiting_ship', j.job_type === 'stuff'],
      );
    }
    await this.db.query(`UPDATE warehouse_jobs SET status = 'done', finished_at = now(), qty_done = $2 WHERE id = $1`, [id, final]);
    await this.db.query(`UPDATE warehouse_job_lots SET qty_done = $2 WHERE job_id = $1`, [id, final]);
  }

  async cancel(id: string, reason: string) {
    const j = await this.lock(id);
    if (['done', 'cancelled', 'in_progress'].includes(j.status)) throw conflict('warehouse.errors.cannotCancel');
    await this.db.query(`UPDATE warehouse_jobs SET status = 'cancelled', cancel_reason = $2, dock_area_id = NULL WHERE id = $1`, [id, reason]);
    // lote que só existia por causa deste trabalho (nada recebido ainda) sai também
    await this.db.query(
      `UPDATE cargo_lots SET status = 'out' WHERE id IN (SELECT cargo_lot_id FROM warehouse_job_lots WHERE job_id = $1)
          AND status = 'expected' AND packages_on_hand = 0
          AND NOT EXISTS (SELECT 1 FROM warehouse_job_lots wl JOIN warehouse_jobs w ON w.id = wl.job_id WHERE wl.cargo_lot_id = cargo_lots.id AND w.id <> $1 AND w.status <> 'cancelled')`,
      [id],
    );
  }

  async setBlock(id: string, reason: string | null) {
    const j = await this.lock(id);
    if (['done', 'cancelled', 'in_progress'].includes(j.status)) throw conflict('warehouse.errors.notOpen');
    await this.db.query(`UPDATE warehouse_jobs SET block_reason = $2 WHERE id = $1`, [id, reason]);
  }

  async dockStatus(id: string, status: 'available' | 'maintenance', reason: string | null) {
    const d = (await this.db.query(`SELECT id, COALESCE(attrs->>'short', code) AS short FROM facility_areas WHERE id = $1 AND area_type = 'dock'`, [id])).rows[0];
    if (!d) throw new AppError('warehouse.errors.dockNotFound', HttpStatus.NOT_FOUND);
    if (status === 'maintenance') {
      const run = (await this.db.query(`SELECT job_number FROM warehouse_jobs WHERE dock_area_id = $1 AND status = 'in_progress'`, [id])).rows[0];
      if (run) throw conflict('warehouse.errors.dockRunning', { dock: d.short, job: run.job_number });
      if (!reason) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { reason: 'validation.required' });
      // reservas nessa doca voltam para "sem doca"
      await this.db.query(`UPDATE warehouse_jobs SET dock_area_id = NULL, status = 'scheduled' WHERE dock_area_id = $1 AND status IN ('scheduled', 'assigned')`, [id]);
    }
    await this.db.query(
      `UPDATE facility_areas SET status = $2, status_reason = $3, status_since = now() WHERE id = $1`,
      [id, status, status === 'maintenance' ? reason : null],
    );
  }
}

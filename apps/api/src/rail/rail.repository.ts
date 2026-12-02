import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { RailBoard, RailOptions, RailQueueItem, RailTrack, RailTrain, RailWagon, TrainInput, TrainState, WagonState } from '@docka/shared';
import { AppError } from '../common/errors';
import { DryBulkRepository } from '../operations/drybulk.repository';
import { LiquidsRepository } from '../operations/liquids.repository';

const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const r1 = (n: number) => Math.round(n * 10) / 10;
const conflict = (code: string, values?: Record<string, string | number>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
const invalid = (field: string, code = 'catalog.invalidRef') => new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [field]: code });
export const trainNotFound = () => new AppError('rail.errors.trainNotFound', HttpStatus.NOT_FOUND);
export const wagonNotFound = () => new AppError('rail.errors.wagonNotFound', HttpStatus.NOT_FOUND);
/** 20 pés = 1 TEU; 40 e 45 pés = 2 TEU. */
const teuOf = (iso: string | null) => (iso && iso.startsWith('2') ? 1 : 2);
const OPEN_TRAIN = `t.status NOT IN ('departed', 'cancelled')`;

/** Vagões (com a composição ativa, se houver), já com carga, lacres, avaria e documentos. */
const WAGON_SQL = `
  SELECT w.id, w.number, w.status AS wagon_status, w.tare_t, COALESCE(w.capacity, wt.capacity) AS capacity, COALESCE(w.max_gross_t, wt.max_gross_t) AS max_gross_t,
         w.current_track_id, w.current_position, rt.code AS track_code,
         wt.code AS type_code, wt.name AS type_name, wt.category, wt.uom, wt.teu_capacity,
         tw.id AS tw_id, tw.status AS tw_status, tw.position AS tw_position, tw.destination_station,
         t.id AS train_id, t.train_code, t.direction, t.destination_station AS train_dest
    FROM wagons w
    JOIN wagon_types wt ON wt.id = w.wagon_type_id
    LEFT JOIN rail_tracks rt ON rt.id = w.current_track_id
    LEFT JOIN LATERAL (SELECT tw.* FROM train_wagons tw JOIN trains t ON t.id = tw.train_id
                        WHERE tw.wagon_id = w.id AND tw.status <> 'detached' AND ${OPEN_TRAIN}
                        ORDER BY t.scheduled_at DESC LIMIT 1) tw ON true
    LEFT JOIN trains t ON t.id = tw.train_id`;

/**
 * Terminal ferroviário: composições de chegada (descarga) e de partida (formação, carga, lacre e liberação),
 * linhas do pátio com seus equipamentos (reach stacker, bica de expedição, braço de descarga) e vagões.
 */
export class RailRepository {
  constructor(
    private readonly db: PoolClient,
    private readonly locale: string,
  ) {}

  private async facility(id: string) {
    const f = (await this.db.query(`SELECT id, timezone FROM facilities WHERE id = $1`, [id])).rows[0];
    if (!f) throw invalid('facilityId');
    return f as { id: string; timezone: string };
  }

  /** Monta os vagões a partir das linhas de WAGON_SQL. */
  private async wagons(rows: Record<string, any>[]): Promise<RailWagon[]> {
    const tws = rows.map((r) => r.tw_id).filter(Boolean);
    const ids = rows.map((r) => r.id);
    const [loads, seals, damages, docs] = await Promise.all([
      tws.length
        ? this.db.query(
            `SELECT l.*, p.code AS product_code, COALESCE(p.name_i18n->>$2, p.name) AS product_name FROM wagon_loads l LEFT JOIN products p ON p.id = l.product_id
              WHERE l.train_wagon_id = ANY ($1) AND l.status <> 'cancelled' ORDER BY l.slot NULLS LAST, l.started_at`,
            [tws, this.locale],
          )
        : { rows: [] as any[] },
      tws.length ? this.db.query(`SELECT train_wagon_id, seal_number FROM wagon_seals WHERE train_wagon_id = ANY ($1) ORDER BY applied_at, seal_number`, [tws]) : { rows: [] as any[] },
      this.db.query(
        `SELECT DISTINCT ON (wagon_id) wagon_id, damage_type, location_on_unit, notes FROM damage_reports WHERE wagon_id = ANY ($1) ORDER BY wagon_id, reported_at DESC`,
        [ids],
      ),
      tws.length ? this.db.query(`SELECT train_wagon_id, doc_type, number, status FROM rail_documents WHERE train_wagon_id = ANY ($1) ORDER BY doc_type`, [tws]) : { rows: [] as any[] },
    ]);
    return rows.map((r): RailWagon => {
      const ls = loads.rows.filter((l) => l.train_wagon_id === r.tw_id);
      const units = ls
        .filter((l) => l.load_kind === 'container')
        .map((l) => ({ loadId: l.id, container: l.container_number, iso: l.iso_type, teu: teuOf(l.iso_type), weightT: r1(num(l.weight_kg) / 1000) }));
      const bulk = ls.filter((l) => l.load_kind !== 'container');
      const left = (l: any) => (l.direction === 'unload' ? Math.max(0, num(l.quantity) - num(l.done_qty)) : num(l.quantity));
      const weight = (l: any) => (l.load_kind !== 'container' && l.direction === 'unload' && num(l.quantity) > 0 ? (num(l.weight_kg) * left(l)) / num(l.quantity) : num(l.weight_kg));
      const cargoT = r1(ls.reduce((a, l) => a + weight(l), 0) / 1000);
      const dmg = damages.rows.find((d) => d.wagon_id === r.id);
      const state: WagonState = r.tw_id ? r.tw_status : r.wagon_status === 'damaged' ? 'damaged' : 'empty';
      return {
        id: r.id,
        trainWagonId: r.tw_id ?? null,
        number: r.number,
        typeCode: r.type_code,
        typeName: r.type_name,
        category: r.category,
        trackId: r.current_track_id,
        track: r.track_code,
        position: r.current_position,
        trainPosition: r.tw_position ?? null,
        trainId: r.train_id ?? null,
        train: r.train_code ?? null,
        direction: r.direction ?? null,
        state,
        wagonStatus: r.wagon_status,
        tareT: num(r.tare_t),
        capacity: r.capacity === null ? null : num(r.capacity),
        uom: r.uom,
        teuCapacity: r.teu_capacity,
        maxGrossT: r.max_gross_t === null ? null : num(r.max_gross_t),
        cargoT,
        bulkQty: r1(bulk.reduce((a, l) => a + left(l), 0)),
        product: bulk[0]?.product_name ?? null,
        productCode: bulk[0]?.product_code ?? null,
        teuUsed: units.reduce((a, u) => a + u.teu, 0),
        grossT: r1(num(r.tare_t) + cargoT),
        units,
        seals: seals.rows.filter((s) => s.train_wagon_id === r.tw_id).map((s) => s.seal_number),
        damage: state === 'damaged' && dmg ? [dmg.damage_type, dmg.location_on_unit, dmg.notes].filter(Boolean).join(' · ') : null,
        destination: r.destination_station ?? r.train_dest ?? null,
        documents: docs.rows.filter((d) => d.train_wagon_id === r.tw_id).map((d) => ({ type: d.doc_type, number: d.number, status: d.status })),
      };
    });
  }

  private trainState(t: Record<string, any>, ws: RailWagon[]): TrainState {
    if (['cancelled', 'departed', 'released'].includes(t.status)) return t.status;
    if (t.direction === 'inbound') {
      if (!t.arrived_at) return 'planned';
      if (ws.length && ws.every((w) => w.state === 'unloaded')) return 'unloaded';
      return ws.some((w) => ['unloading', 'unloaded'].includes(w.state)) ? 'unloading' : 'arrived';
    }
    if (!ws.length) return 'planned';
    return ws.every((w) => w.state === 'sealed') ? 'ready' : 'forming';
  }

  private async trains(trainRows: Record<string, any>[]): Promise<{ trains: RailTrain[]; members: Map<string, RailWagon[]> }> {
    const ids = trainRows.map((t) => t.id);
    const members = new Map<string, RailWagon[]>();
    if (!ids.length) return { trains: [], members };
    const wRows = (
      await this.db.query(
        `SELECT w.id, w.number, w.status AS wagon_status, w.tare_t, COALESCE(w.capacity, wt.capacity) AS capacity, COALESCE(w.max_gross_t, wt.max_gross_t) AS max_gross_t,
                w.current_track_id, w.current_position, rt.code AS track_code, wt.code AS type_code, wt.name AS type_name, wt.category, wt.uom, wt.teu_capacity,
                tw.id AS tw_id, tw.status AS tw_status, tw.position AS tw_position, tw.destination_station,
                t.id AS train_id, t.train_code, t.direction, t.destination_station AS train_dest
           FROM train_wagons tw JOIN trains t ON t.id = tw.train_id JOIN wagons w ON w.id = tw.wagon_id JOIN wagon_types wt ON wt.id = w.wagon_type_id
           LEFT JOIN rail_tracks rt ON rt.id = w.current_track_id
          WHERE tw.train_id = ANY ($1) AND tw.status <> 'detached' ORDER BY tw.position`,
        [ids],
      )
    ).rows;
    const all = await this.wagons(wRows);
    const [locos, docs] = await Promise.all([
      this.db.query(`SELECT tl.train_id, l.number FROM train_locomotives tl JOIN locomotives l ON l.id = tl.locomotive_id WHERE tl.train_id = ANY ($1) ORDER BY tl.sequence`, [ids]),
      this.db.query(`SELECT train_id, doc_type, number, status FROM rail_documents WHERE train_id = ANY ($1) AND train_wagon_id IS NULL ORDER BY doc_type`, [ids]),
    ]);
    const trains = trainRows.map((t): RailTrain => {
      const ws = all.filter((w) => w.trainId === t.id).sort((a, b) => num(wRows.find((x) => x.tw_id === a.trainWagonId)?.tw_position) - num(wRows.find((x) => x.tw_id === b.trainWagonId)?.tw_position));
      members.set(t.id, ws);
      const state = this.trainState(t, ws);
      const grossT = r1(ws.reduce((a, w) => a + w.grossT, 0));
      const maxGross = t.max_gross_t === null ? null : num(t.max_gross_t);
      const doneState = t.direction === 'inbound' ? 'unloaded' : 'sealed';
      const overweight = ws.filter((w) => w.maxGrossT !== null && w.grossT > w.maxGrossT).length;
      const pending = ws.filter((w) => w.state !== doneState).length;
      return {
        id: t.id,
        code: t.train_code,
        direction: t.direction,
        state,
        scheduledAt: iso(t.scheduled_at)!,
        arrivedAt: iso(t.arrived_at),
        releasedAt: iso(t.released_at),
        departedAt: iso(t.departed_at),
        origin: t.origin_station,
        destination: t.destination_station,
        operatorId: t.operator_company_id,
        operator: t.operator,
        locomotives: locos.rows.filter((l) => l.train_id === t.id).map((l) => l.number),
        maxGrossT: maxGross,
        grossT,
        wagons: ws.length,
        done: ws.length - pending,
        pending,
        damaged: ws.filter((w) => w.state === 'damaged').length,
        overweight,
        ready: t.direction === 'outbound' && state === 'ready' && ws.length > 0 && pending === 0 && overweight === 0 && (maxGross === null || grossT <= maxGross),
        notes: t.notes,
        documents: docs.rows.filter((d) => d.train_id === t.id).map((d) => ({ type: d.doc_type, number: d.number, status: d.status })),
      };
    });
    return { trains, members };
  }

  private trainSql(where: string) {
    return `SELECT t.*, COALESCE(c.trade_name, c.legal_name) AS operator FROM trains t LEFT JOIN companies c ON c.id = t.operator_company_id ${where}`;
  }

  async board(facilityId: string, date: string): Promise<RailBoard> {
    const f = await this.facility(facilityId);
    const trainRows = (
      await this.db.query(
        this.trainSql(`WHERE t.facility_id = $1 AND t.status <> 'cancelled'
                         AND ((t.scheduled_at AT TIME ZONE $3)::date = $2::date
                              OR (t.status <> 'departed' AND (t.scheduled_at AT TIME ZONE $3)::date < $2::date)
                              OR (t.departed_at AT TIME ZONE $3)::date = $2::date)
                       ORDER BY t.scheduled_at, t.train_code`),
        [facilityId, date, f.timezone],
      )
    ).rows;
    const { trains } = await this.trains(trainRows);

    const trackRows = (
      await this.db.query(
        `SELECT rt.*, e.code AS eq_code, e.equipment_type, su.code AS unit_code, COALESCE(p.name_i18n->>$2, p.name) AS unit_product
           FROM rail_tracks rt
           LEFT JOIN equipment e ON e.id = rt.main_equipment_id
           LEFT JOIN storage_units su ON su.id = COALESCE(e.source_unit_id, e.target_unit_id)
           LEFT JOIN products p ON p.id = su.product_id
          WHERE rt.facility_id = $1 ORDER BY rt.code`,
        [facilityId, this.locale],
      )
    ).rows;
    const onTracks = await this.wagons(
      (await this.db.query(`${WAGON_SQL} WHERE w.current_track_id = ANY ($1) ORDER BY w.current_position, w.number`, [trackRows.map((t) => t.id)])).rows,
    );
    const tracks: RailTrack[] = trackRows.map((t) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      purpose: t.purpose,
      maxWagons: t.max_wagons,
      status: t.status,
      reason: t.status_reason,
      equipment: t.eq_code,
      equipmentType: t.equipment_type,
      unit: t.unit_code,
      unitProduct: t.unit_product,
      wagons: onTracks.filter((w) => w.trackId === t.id),
    }));

    const outIds = trains.filter((t) => t.direction === 'outbound' && !['departed', 'cancelled'].includes(t.state)).map((t) => t.id);
    const queueRows = outIds.length
      ? (
          await this.db.query(
            `SELECT y.id, y.container_number, y.iso_type, COALESCE(y.gross_weight_kg, y.vgm_kg, 0) AS kg, y.planned_train_id, su.code AS where_code
               FROM yard_inventory y LEFT JOIN storage_units su ON su.id = y.storage_unit_id
              WHERE y.planned_train_id = ANY ($1) AND y.out_train_wagon_id IS NULL AND y.departed_at IS NULL ORDER BY y.arrived_at, y.container_number`,
            [outIds],
          )
        ).rows
      : [];
    const queue: Record<string, RailQueueItem[]> = {};
    for (const q of queueRows) {
      (queue[q.planned_train_id] ??= []).push({ id: q.id, container: q.container_number, iso: q.iso_type, teu: teuOf(q.iso_type), weightT: r1(num(q.kg) / 1000), where: q.where_code });
    }

    const live = trains.filter((t) => !['planned', 'departed', 'cancelled'].includes(t.state));
    const next = trains
      .filter((t) => t.direction === 'outbound' && !['departed', 'cancelled'].includes(t.state))
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
    const queueTrain = Object.entries(queue).sort((a, b) => b[1].length - a[1].length)[0];
    const dispatched = (
      await this.db.query(
        `SELECT COALESCE(sum(l.weight_kg), 0) AS kg FROM trains t JOIN train_wagons tw ON tw.train_id = t.id AND tw.status <> 'detached'
           JOIN wagon_loads l ON l.train_wagon_id = tw.id AND l.status <> 'cancelled'
          WHERE t.facility_id = $1 AND t.direction = 'outbound' AND t.status = 'departed' AND (t.departed_at AT TIME ZONE $3)::date = $2::date`,
        [facilityId, date, f.timezone],
      )
    ).rows[0].kg;
    const outWagons = trains.filter((t) => t.direction === 'outbound' && !['departed', 'cancelled'].includes(t.state)).map((t) => t.id);
    const grain = onTracks.filter((w) => w.trainId && outWagons.includes(w.trainId) && w.category === 'hopper').reduce((a, w) => a + w.bulkQty, 0);
    return {
      facilityId,
      timezone: f.timezone,
      date,
      kpis: {
        inTerminal: live.length,
        forming: live.filter((t) => t.direction === 'outbound').length,
        unloading: live.filter((t) => t.direction === 'inbound').length,
        wagonsInYard: onTracks.length,
        damaged: onTracks.filter((w) => w.state === 'damaged').length,
        nextDeparture: next ? { code: next.code, at: next.scheduledAt, ready: next.ready || next.state === 'released', pending: next.pending } : null,
        queue: queueRows.length,
        queueTrain: queueTrain ? trains.find((t) => t.id === queueTrain[0])?.code ?? null : null,
        grainT: r1(grain),
        dispatchedT: r1(num(dispatched) / 1000),
      },
      trains,
      tracks,
      queue,
    };
  }

  async options(): Promise<RailOptions> {
    const [ops, locos] = await Promise.all([
      this.db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'rail_operator' AND status = 'active' ORDER BY 2`),
      this.db.query(`SELECT id, number AS label, operator_company_id FROM locomotives WHERE status = 'active' ORDER BY number`),
    ]);
    return { operators: ops.rows, locomotives: locos.rows.map((l) => ({ id: l.id, label: l.label, operatorId: l.operator_company_id })) };
  }

  /* ----------------------------------------------------------------- */
  /* Composições                                                         */
  /* ----------------------------------------------------------------- */

  private async lockTrain(id: string) {
    const t = (await this.db.query(`SELECT * FROM trains WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!t) throw trainNotFound();
    return t;
  }

  async train(id: string): Promise<RailTrain> {
    const r = (await this.db.query(this.trainSql(`WHERE t.id = $1`), [id])).rows[0];
    if (!r) throw trainNotFound();
    return (await this.trains([r])).trains[0];
  }

  private async stateOf(id: string) {
    const r = (await this.db.query(this.trainSql(`WHERE t.id = $1`), [id])).rows[0];
    const { trains, members } = await this.trains([r]);
    return { train: trains[0], wagons: members.get(id) ?? [] };
  }

  async createTrain(i: TrainInput): Promise<string> {
    await this.facility(i.facilityId);
    if (i.operatorCompanyId && !(await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'rail_operator'`, [i.operatorCompanyId])).rowCount) {
      throw invalid('operatorCompanyId');
    }
    if (i.locomotiveIds.length) {
      const n = (await this.db.query(`SELECT count(*)::int AS n FROM locomotives WHERE id = ANY ($1) AND status = 'active'`, [i.locomotiveIds])).rows[0].n;
      if (n !== new Set(i.locomotiveIds).size) throw invalid('locomotiveIds');
    }
    const dup = (
      await this.db.query(
        `SELECT 1 FROM trains t JOIN facilities f ON f.id = t.facility_id WHERE t.facility_id = $1 AND t.train_code = $2 AND t.status NOT IN ('departed', 'cancelled')`,
        [i.facilityId, i.trainCode],
      )
    ).rowCount;
    if (dup) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { trainCode: 'rail.errors.trainCodeTaken' });
    const id = (
      await this.db.query(
        `INSERT INTO trains (tenant_id, facility_id, train_code, operator_company_id, direction, origin_station, destination_station, scheduled_at, max_gross_t, status, notes, created_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, 'planned', $9, ${USER}) RETURNING id`,
        [i.facilityId, i.trainCode, i.operatorCompanyId, i.direction, i.originStation, i.destinationStation, i.scheduledAt, i.maxGrossT ?? null, i.notes],
      )
    ).rows[0].id;
    for (const [k, loco] of [...new Set(i.locomotiveIds)].entries()) {
      await this.db.query(`INSERT INTO train_locomotives (train_id, locomotive_id, sequence) VALUES ($1, $2, $3)`, [id, loco, k + 1]);
    }
    return id;
  }

  /** Chegada de uma composição: os vagões já informados ficam nas linhas indicadas pela ferrovia. */
  async arrive(id: string) {
    const t = await this.lockTrain(id);
    if (t.direction !== 'inbound') throw conflict('rail.errors.notInbound');
    if (t.arrived_at || t.status !== 'planned') throw conflict('rail.errors.alreadyArrived');
    await this.db.query(`UPDATE trains SET status = 'arrived', arrived_at = now() WHERE id = $1`, [id]);
  }

  /** Inclui na composição de partida um vagão livre que está numa linha do pátio. */
  async addWagon(trainId: string, wagonId: string) {
    const t = await this.lockTrain(trainId);
    if (t.direction !== 'outbound') throw conflict('rail.errors.notOutbound');
    if (['released', 'departed', 'cancelled'].includes(t.status)) throw conflict('rail.errors.trainClosed', { train: t.train_code });
    const w = (
      await this.db.query(
        `SELECT w.*, rt.facility_id FROM wagons w LEFT JOIN rail_tracks rt ON rt.id = w.current_track_id WHERE w.id = $1 FOR UPDATE OF w`,
        [wagonId],
      )
    ).rows[0];
    if (!w) throw wagonNotFound();
    if (!w.current_track_id || w.facility_id !== t.facility_id) throw conflict('rail.errors.wagonNotHere', { wagon: w.number });
    const other = (
      await this.db.query(
        `SELECT t.train_code FROM train_wagons tw JOIN trains t ON t.id = tw.train_id WHERE tw.wagon_id = $1 AND tw.status <> 'detached' AND ${OPEN_TRAIN}`,
        [wagonId],
      )
    ).rows[0];
    if (other) throw conflict('rail.errors.wagonInTrain', { wagon: w.number, train: other.train_code });
    if (w.status !== 'available') throw conflict('rail.errors.wagonUnavailable', { wagon: w.number });
    const pos = (await this.db.query(`SELECT COALESCE(max(position), 0) + 1 AS p FROM train_wagons WHERE train_id = $1 AND status <> 'detached'`, [trainId])).rows[0].p;
    await this.db.query(
      `INSERT INTO train_wagons (tenant_id, train_id, wagon_id, position, track_id, status) VALUES (${TENANT}, $1, $2, $3, $4, 'empty')
       ON CONFLICT (train_id, wagon_id) DO UPDATE SET status = 'empty', position = EXCLUDED.position, track_id = EXCLUDED.track_id, detached_at = NULL, detach_reason = NULL`,
      [trainId, wagonId, pos, w.current_track_id],
    );
    await this.db.query(`UPDATE wagons SET status = 'in_train' WHERE id = $1`, [wagonId]);
    if (t.status === 'planned') await this.db.query(`UPDATE trains SET status = 'forming' WHERE id = $1`, [trainId]);
  }

  /** Programa um contêiner do pátio para embarcar na composição. */
  async planContainer(trainId: string, containerNumber: string) {
    const t = await this.lockTrain(trainId);
    if (t.direction !== 'outbound') throw conflict('rail.errors.notOutbound');
    if (['released', 'departed', 'cancelled'].includes(t.status)) throw conflict('rail.errors.trainClosed', { train: t.train_code });
    const y = (await this.db.query(`SELECT * FROM yard_inventory WHERE facility_id = $1 AND container_number = $2 AND departed_at IS NULL FOR UPDATE`, [t.facility_id, containerNumber])).rows[0];
    if (!y) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { containerNumber: 'rail.errors.containerNotInYard' });
    if (y.out_train_wagon_id) throw conflict('rail.errors.containerLoaded', { container: containerNumber });
    if (y.planned_train_id === trainId) throw conflict('rail.errors.containerPlanned', { container: containerNumber, train: t.train_code });
    await this.db.query(`UPDATE yard_inventory SET planned_train_id = $2 WHERE id = $1`, [y.id, trainId]);
  }

  /** Liberação da partida: todos os vagões lacrados e dentro do peso; documentos ficam em rascunho. */
  async release(id: string) {
    await this.lockTrain(id);
    const { train, wagons } = await this.stateOf(id);
    if (train.direction !== 'outbound') throw conflict('rail.errors.notOutbound');
    if (['released', 'departed', 'cancelled'].includes(train.state)) throw conflict('rail.errors.trainClosed', { train: train.code });
    if (!train.wagons) throw conflict('rail.errors.noWagons');
    if (train.pending) throw conflict('rail.errors.pendingWagons', { count: train.pending });
    if (train.overweight) throw conflict('rail.errors.wagonOverweight', { count: train.overweight });
    if (train.maxGrossT !== null && train.grossT > train.maxGrossT) throw conflict('rail.errors.trainOverweight', { gross: train.grossT, max: train.maxGrossT });
    await this.db.query(`UPDATE trains SET status = 'released', released_at = now(), released_by = ${USER} WHERE id = $1`, [id]);
    await this.db.query(`INSERT INTO rail_documents (tenant_id, train_id, doc_type, status) VALUES (${TENANT}, $1, 'MDFE', 'draft')`, [id]);
    for (const w of wagons) {
      await this.db.query(`INSERT INTO rail_documents (tenant_id, train_id, train_wagon_id, doc_type, status) VALUES (${TENANT}, $1, $2, 'CTE', 'draft')`, [id, w.trainWagonId]);
    }
  }

  /** Saída da composição: partida liberada (ou chegada toda descarregada, que volta vazia). */
  async depart(id: string) {
    await this.lockTrain(id);
    const { train, wagons } = await this.stateOf(id);
    if (train.direction === 'outbound' && train.state !== 'released') throw conflict('rail.errors.notReleased', { train: train.code });
    if (train.direction === 'inbound' && train.state !== 'unloaded') throw conflict('rail.errors.notUnloaded', { train: train.code });
    await this.db.query(`UPDATE trains SET status = 'departed', departed_at = now() WHERE id = $1`, [id]);
    const ws = wagons.map((w) => w.id);
    await this.db.query(`UPDATE wagons SET current_track_id = NULL, current_position = NULL, status = 'in_train' WHERE id = ANY ($1)`, [ws]);
    await this.db.query(
      `UPDATE yard_inventory SET departed_at = now(), storage_unit_id = NULL WHERE out_train_wagon_id IN (SELECT id FROM train_wagons WHERE train_id = $1 AND status <> 'detached') AND departed_at IS NULL`,
      [id],
    );
    await this.db.query(`UPDATE yard_inventory SET planned_train_id = NULL WHERE planned_train_id = $1 AND out_train_wagon_id IS NULL`, [id]);
  }

  /* ----------------------------------------------------------------- */
  /* Vagões                                                              */
  /* ----------------------------------------------------------------- */

  /** Vagão na composição ativa (bloqueado para atualização), com os dados do trem e da linha. */
  private async lockMember(wagonId: string) {
    const r = (
      await this.db.query(
        `SELECT tw.id AS tw_id, tw.status, tw.position, w.id AS wagon_id, w.number, w.current_track_id, wt.category, t.id AS train_id, t.train_code, t.direction, t.status AS train_status, t.facility_id,
                e.id AS eq_id, e.code AS eq_code, e.equipment_type, e.status AS eq_status, e.source_unit_id, e.target_unit_id
           FROM train_wagons tw JOIN trains t ON t.id = tw.train_id JOIN wagons w ON w.id = tw.wagon_id JOIN wagon_types wt ON wt.id = w.wagon_type_id
           LEFT JOIN rail_tracks rt ON rt.id = w.current_track_id LEFT JOIN equipment e ON e.id = rt.main_equipment_id
          WHERE tw.wagon_id = $1 AND tw.status <> 'detached' AND ${OPEN_TRAIN}
          ORDER BY t.scheduled_at DESC LIMIT 1 FOR UPDATE OF tw`,
        [wagonId],
      )
    ).rows[0];
    if (!r) {
      if (!(await this.db.query(`SELECT 1 FROM wagons WHERE id = $1`, [wagonId])).rowCount) throw wagonNotFound();
      throw conflict('rail.errors.wagonNoTrain');
    }
    const [w] = await this.wagons((await this.db.query(`${WAGON_SQL} WHERE w.id = $1`, [wagonId])).rows);
    return { ...r, w };
  }

  private outboundOpen(m: Record<string, any>) {
    if (m.direction !== 'outbound') throw conflict('rail.errors.notOutbound');
    if (['released', 'departed', 'cancelled'].includes(m.train_status)) throw conflict('rail.errors.trainClosed', { train: m.train_code });
  }

  private eqUp(m: Record<string, any>, types: string[]) {
    if (!m.eq_id || !types.includes(m.equipment_type)) throw conflict('rail.errors.noEquipment', { track: m.w.track ?? '—' });
    if (!['available', 'in_use'].includes(m.eq_status)) throw conflict('operations.errors.equipmentDown', { equipment: m.eq_code });
  }

  /** Embarca na plataforma um contêiner programado para a composição (reach stacker da linha). */
  async loadContainer(wagonId: string, yardInventoryId: string) {
    const m = await this.lockMember(wagonId);
    this.outboundOpen(m);
    if (m.category !== 'platform') throw conflict('rail.errors.notPlatform', { wagon: m.number });
    if (m.status === 'loaded') throw conflict('rail.errors.noTeu', { wagon: m.number, free: 0 });
    if (!['empty', 'loading'].includes(m.status)) throw conflict('rail.errors.wagonState', { wagon: m.number });
    this.eqUp(m, ['reach_stacker']);
    const y = (await this.db.query(`SELECT * FROM yard_inventory WHERE id = $1 FOR UPDATE`, [yardInventoryId])).rows[0];
    if (!y || y.departed_at || y.planned_train_id !== m.train_id) throw conflict('rail.errors.containerNotPlanned', { train: m.train_code });
    if (y.out_train_wagon_id) throw conflict('rail.errors.containerLoaded', { container: y.container_number });
    const teu = teuOf(y.iso_type);
    const cap = m.w.teuCapacity ?? 2;
    if (m.w.teuUsed + teu > cap) throw conflict('rail.errors.noTeu', { wagon: m.number, free: cap - m.w.teuUsed });
    const kg = num(y.gross_weight_kg ?? y.vgm_kg);
    if (m.w.maxGrossT !== null && m.w.grossT + kg / 1000 > m.w.maxGrossT) throw conflict('rail.errors.wagonMax', { wagon: m.number, max: m.w.maxGrossT });
    const slot = m.w.units.some((u: { teu: number }) => u.teu) ? 'B' : 'A';
    await this.db.query(
      `INSERT INTO wagon_loads (tenant_id, train_wagon_id, load_kind, slot, yard_inventory_id, container_number, iso_type, booking_line_id, quantity, uom, weight_kg, equipment_id, direction, status, started_at, finished_at)
       VALUES (${TENANT}, $1, 'container', $2, $3, $4, $5, $6, $7, 'teu', $8, $9, 'load', 'done', now(), now())`,
      [m.tw_id, slot, y.id, y.container_number, y.iso_type, y.booking_line_id, teu, kg, m.eq_id],
    );
    await this.db.query(`UPDATE yard_inventory SET out_train_wagon_id = $2 WHERE id = $1`, [y.id, m.tw_id]);
    await this.db.query(`UPDATE train_wagons SET status = $2 WHERE id = $1`, [m.tw_id, m.w.teuUsed + teu >= cap ? 'loaded' : 'loading']);
  }

  /** Tira da plataforma um contêiner embarcado por engano (antes do lacre); ele volta à fila. */
  async removeContainer(wagonId: string, loadId: string) {
    const m = await this.lockMember(wagonId);
    this.outboundOpen(m);
    if (!['loading', 'loaded', 'damaged'].includes(m.status)) throw conflict('rail.errors.wagonState', { wagon: m.number });
    const l = (await this.db.query(`DELETE FROM wagon_loads WHERE id = $1 AND train_wagon_id = $2 AND load_kind = 'container' RETURNING yard_inventory_id`, [loadId, m.tw_id])).rows[0];
    if (!l) throw new AppError('rail.errors.loadNotFound', HttpStatus.NOT_FOUND);
    if (l.yard_inventory_id) await this.db.query(`UPDATE yard_inventory SET out_train_wagon_id = NULL WHERE id = $1`, [l.yard_inventory_id]);
    const left = m.w.units.length - 1;
    if (m.status !== 'damaged') await this.db.query(`UPDATE train_wagons SET status = $2 WHERE id = $1`, [m.tw_id, left > 0 ? 'loading' : 'empty']);
  }

  /** Carrega o vagão hopper pela bica da linha (sai do silo de expedição). */
  async loadBulk(wagonId: string, qty: number) {
    const m = await this.lockMember(wagonId);
    this.outboundOpen(m);
    if (m.category !== 'hopper') throw conflict('rail.errors.notHopper', { wagon: m.number });
    if (!['empty', 'loading'].includes(m.status)) throw conflict('rail.errors.wagonState', { wagon: m.number });
    this.eqUp(m, ['rail_loading_spout']);
    const bin = (await new DryBulkRepository(this.db, this.locale).silos(m.facility_id)).find((s) => s.id === m.source_unit_id);
    if (!bin) throw conflict('rail.errors.noEquipment', { track: m.w.track ?? '—' });
    if (bin.status !== 'active') throw conflict('drybulk.errors.unitDown', { unit: bin.code });
    if (qty > bin.stock) throw conflict('drybulk.errors.binLow', { unit: bin.code, stock: bin.stock });
    const cap = m.w.capacity ?? 0;
    if (m.w.bulkQty + qty > cap + 0.001) throw conflict('rail.errors.overCapacity', { wagon: m.number, free: r1(cap - m.w.bulkQty) });
    if (m.w.maxGrossT !== null && m.w.grossT + qty > m.w.maxGrossT) throw conflict('rail.errors.wagonMax', { wagon: m.number, max: m.w.maxGrossT });
    const existing = (await this.db.query(`SELECT id FROM wagon_loads WHERE train_wagon_id = $1 AND load_kind = 'dry_bulk' AND direction = 'load' AND status <> 'cancelled' LIMIT 1`, [m.tw_id])).rows[0];
    if (existing) {
      await this.db.query(`UPDATE wagon_loads SET quantity = quantity + $2::numeric, weight_kg = weight_kg + $2::numeric * 1000, status = 'in_progress' WHERE id = $1`, [existing.id, qty]);
    } else {
      await this.db.query(
        `INSERT INTO wagon_loads (tenant_id, train_wagon_id, load_kind, product_id, quantity, uom, weight_kg, equipment_id, direction, status, started_at)
         VALUES (${TENANT}, $1, 'dry_bulk', $2, $3::numeric, 't', $3::numeric * 1000, $4, 'load', 'in_progress', now())`,
        [m.tw_id, bin.productId, qty, m.eq_id],
      );
    }
    await this.db.query(
      `INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, movement_type, quantity, uom, equipment_id, train_wagon_id, notes, created_by)
       VALUES (${TENANT}, $1, $2, $3, 'dispatch', $4, 't', $5, $6, $7, ${USER})`,
      [m.facility_id, bin.id, bin.productId, qty, m.eq_id, m.tw_id, `${m.train_code} · ${m.number}`],
    );
    const full = m.w.bulkQty + qty >= cap - 0.001;
    await this.db.query(`UPDATE train_wagons SET status = $2 WHERE id = $1`, [m.tw_id, full ? 'loaded' : 'loading']);
    if (full) await this.db.query(`UPDATE wagon_loads SET status = 'done', finished_at = now() WHERE train_wagon_id = $1 AND load_kind = 'dry_bulk' AND direction = 'load'`, [m.tw_id]);
  }

  /** Encerra o carregamento parcial de um vagão (o que foi carregado é o que segue). */
  async finishLoading(wagonId: string) {
    const m = await this.lockMember(wagonId);
    this.outboundOpen(m);
    if (m.status !== 'loading' || m.w.cargoT <= 0) throw conflict('rail.errors.wagonState', { wagon: m.number });
    await this.db.query(`UPDATE wagon_loads SET status = 'done', finished_at = COALESCE(finished_at, now()) WHERE train_wagon_id = $1 AND status <> 'cancelled'`, [m.tw_id]);
    await this.db.query(`UPDATE train_wagons SET status = 'loaded' WHERE id = $1`, [m.tw_id]);
  }

  /** Descarrega o vagão-tanque pelo braço da linha para o tanque ligado a ele (m³). */
  async unloadBulk(wagonId: string, qty: number) {
    const m = await this.lockMember(wagonId);
    if (m.direction !== 'inbound') throw conflict('rail.errors.notInbound');
    if (m.train_status === 'planned') throw conflict('rail.errors.notArrived', { train: m.train_code });
    if (!['full', 'unloading'].includes(m.status)) throw conflict('rail.errors.wagonState', { wagon: m.number });
    this.eqUp(m, ['rail_unloading_arm', 'rail_unloading_pit']);
    const load = (await this.db.query(`SELECT * FROM wagon_loads WHERE train_wagon_id = $1 AND direction = 'unload' AND status <> 'cancelled' AND load_kind <> 'container' LIMIT 1 FOR UPDATE`, [m.tw_id])).rows[0];
    if (!load) throw conflict('rail.errors.wagonState', { wagon: m.number });
    const left = num(load.quantity) - num(load.done_qty);
    const q = Math.min(qty, left);
    const unitId = m.target_unit_id;
    if (load.load_kind === 'liquid_bulk') {
      const tank = (await new LiquidsRepository(this.db, this.locale).tanks(m.facility_id)).find((t) => t.id === unitId);
      if (!tank) throw conflict('rail.errors.noEquipment', { track: m.w.track ?? '—' });
      if (tank.productId !== load.product_id) throw conflict('drybulk.errors.wrongProduct', { equipment: m.eq_code, unit: tank.code });
      if (tank.status !== 'active') throw conflict('drybulk.errors.unitDown', { unit: tank.code });
      if (tank.volume + q > tank.capacity) throw conflict('drybulk.errors.siloFull', { unit: tank.code, free: Math.max(0, Math.floor(tank.capacity - tank.volume)) });
    } else {
      const silo = (await new DryBulkRepository(this.db, this.locale).silos(m.facility_id)).find((s) => s.id === unitId);
      if (!silo) throw conflict('rail.errors.noEquipment', { track: m.w.track ?? '—' });
      if (silo.productId !== load.product_id) throw conflict('drybulk.errors.wrongProduct', { equipment: m.eq_code, unit: silo.code });
      if (silo.stock + q > silo.capacity) throw conflict('drybulk.errors.siloFull', { unit: silo.code, free: Math.max(0, Math.floor(silo.capacity - silo.stock)) });
    }
    const uom = load.load_kind === 'liquid_bulk' ? 'm3' : 't';
    await this.db.query(
      `INSERT INTO stock_movements (tenant_id, facility_id, storage_unit_id, product_id, owner_company_id, movement_type, quantity, uom, quantity_20c, equipment_id, train_wagon_id, notes, created_by)
       VALUES (${TENANT}, $1, $2, $3, $4, 'receipt', $5, $6, $7, $8, $9, $10, ${USER})`,
      [m.facility_id, unitId, load.product_id, load.owner_company_id, q, uom, uom === 'm3' ? q : null, m.eq_id, m.tw_id, `${m.train_code} · ${m.number}`],
    );
    const done = num(load.done_qty) + q;
    const finished = num(load.quantity) - done <= 0.001;
    await this.db.query(`UPDATE wagon_loads SET done_qty = $2, status = $3, started_at = COALESCE(started_at, now()), finished_at = CASE WHEN $3 = 'done' THEN now() END WHERE id = $1`, [
      load.id,
      done,
      finished ? 'done' : 'in_progress',
    ]);
    await this.db.query(`UPDATE train_wagons SET status = $2 WHERE id = $1`, [m.tw_id, finished ? 'unloaded' : 'unloading']);
    await this.db.query(`UPDATE trains SET status = 'unloading' WHERE id = $1 AND status IN ('arrived', 'planned')`, [m.train_id]);
  }

  /** Lacres conferidos: o vagão fica pronto para a partida. */
  async seal(wagonId: string, seals: string[]) {
    const m = await this.lockMember(wagonId);
    this.outboundOpen(m);
    const partialPlatform = m.status === 'loading' && m.category === 'platform' && m.w.units.length > 0;
    if (m.status !== 'loaded' && !partialPlatform) throw conflict('rail.errors.sealNotLoaded', { wagon: m.number });
    for (const s of [...new Set(seals)]) {
      await this.db.query(`INSERT INTO wagon_seals (tenant_id, train_wagon_id, seal_number, applied_by) VALUES (${TENANT}, $1, $2, ${USER})`, [m.tw_id, s]);
    }
    await this.db.query(`UPDATE wagon_loads SET status = 'done', finished_at = COALESCE(finished_at, now()) WHERE train_wagon_id = $1 AND status = 'in_progress'`, [m.tw_id]);
    await this.db.query(`UPDATE train_wagons SET status = 'sealed' WHERE id = $1`, [m.tw_id]);
    await this.db.query(`UPDATE trains SET status = 'ready' WHERE id = $1 AND status IN ('planned', 'forming') AND NOT EXISTS (SELECT 1 FROM train_wagons WHERE train_id = $1 AND status NOT IN ('sealed', 'detached'))`, [
      m.train_id,
    ]);
  }

  /** Avaria: o vagão fica bloqueado até sair da composição (oficina) ou ser liberado. */
  async damage(wagonId: string, d: { damageType: string; location: string | null; severity: string; notes: string | null }) {
    const w = (await this.db.query(`SELECT id, number, status FROM wagons WHERE id = $1 FOR UPDATE`, [wagonId])).rows[0];
    if (!w) throw wagonNotFound();
    const tw = (
      await this.db.query(
        `SELECT tw.id, tw.status, t.status AS train_status, t.train_code FROM train_wagons tw JOIN trains t ON t.id = tw.train_id
          WHERE tw.wagon_id = $1 AND tw.status <> 'detached' AND ${OPEN_TRAIN} LIMIT 1 FOR UPDATE OF tw`,
        [wagonId],
      )
    ).rows[0];
    if (tw && ['sealed', 'damaged'].includes(tw.status)) throw conflict('rail.errors.wagonState', { wagon: w.number });
    if (tw && tw.train_status === 'released') throw conflict('rail.errors.trainClosed', { train: tw.train_code });
    if (!tw && w.status === 'damaged') throw conflict('rail.errors.wagonState', { wagon: w.number });
    await this.db.query(
      `INSERT INTO damage_reports (tenant_id, entity_type, wagon_id, damage_type, location_on_unit, severity, notes, reported_by) VALUES (${TENANT}, 'wagon', $1, $2, $3, $4, $5, ${USER})`,
      [wagonId, d.damageType, d.location, d.severity, d.notes],
    );
    await this.db.query(`UPDATE wagons SET status = 'damaged' WHERE id = $1`, [wagonId]);
    if (tw) await this.db.query(`UPDATE train_wagons SET status = 'damaged' WHERE id = $1`, [tw.id]);
  }

  /** Retira da composição um vagão avariado (sem carga) e o manda para a linha de oficina/estacionamento. */
  async detach(wagonId: string, reason: string) {
    const m = await this.lockMember(wagonId);
    if (['released', 'departed'].includes(m.train_status)) throw conflict('rail.errors.trainClosed', { train: m.train_code });
    if (m.status !== 'damaged') throw conflict('rail.errors.detachNotDamaged', { wagon: m.number });
    if (m.w.units.length || m.w.bulkQty > 0) throw conflict('rail.errors.detachLoaded', { wagon: m.number });
    const shop = (
      await this.db.query(
        `SELECT id, code FROM rail_tracks WHERE facility_id = $1 AND status = 'active' AND purpose IN ('workshop', 'parking') ORDER BY CASE purpose WHEN 'workshop' THEN 0 ELSE 1 END, code LIMIT 1`,
        [m.facility_id],
      )
    ).rows[0];
    await this.db.query(`UPDATE train_wagons SET status = 'detached', detached_at = now(), detach_reason = $2 WHERE id = $1`, [m.tw_id, reason]);
    if (shop) {
      const pos = (await this.db.query(`SELECT COALESCE(max(current_position), 0) + 1 AS p FROM wagons WHERE current_track_id = $1`, [shop.id])).rows[0].p;
      await this.db.query(`UPDATE wagons SET current_track_id = $2, current_position = $3 WHERE id = $1`, [wagonId, shop.id, pos]);
    }
  }

  /** Vagão fora de composição volta a ficar disponível depois do reparo. */
  async repair(wagonId: string) {
    const w = (await this.db.query(`SELECT id, number, status FROM wagons WHERE id = $1 FOR UPDATE`, [wagonId])).rows[0];
    if (!w) throw wagonNotFound();
    const inTrain = (await this.db.query(`SELECT 1 FROM train_wagons tw JOIN trains t ON t.id = tw.train_id WHERE tw.wagon_id = $1 AND tw.status <> 'detached' AND ${OPEN_TRAIN}`, [wagonId])).rowCount;
    if (inTrain || w.status !== 'damaged') throw conflict('rail.errors.repairNotDamaged', { wagon: w.number });
    await this.db.query(`UPDATE wagons SET status = 'available' WHERE id = $1`, [wagonId]);
  }

  async wagon(wagonId: string): Promise<RailWagon> {
    const rows = (await this.db.query(`${WAGON_SQL} WHERE w.id = $1`, [wagonId])).rows;
    if (!rows.length) throw wagonNotFound();
    return (await this.wagons(rows))[0];
  }
}

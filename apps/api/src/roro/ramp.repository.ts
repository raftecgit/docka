import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  DEFAULT_BUMPER_GAP_M,
  UNIT_DEFAULTS,
  parseRead,
  type DeckPlanView,
  type DeckView,
  type RampBoard,
  type RampGang,
  type RampOp,
  type RampPublicBoard,
  type RampVisitRow,
  type RoroUnitType,
  type TallyExceptionRow,
  type TallyInput,
  type TallyResult,
  type TallyRow,
} from '@docka/shared';
import { bmsbBlock } from './services.repository';
import { AppError } from '../common/errors';
import { RoroRepository } from './roro.repository';

export const opNotFound = () => new AppError('roro.ramp.errors.opNotFound', HttpStatus.NOT_FOUND);
export const visitNotFound = () => new AppError('roro.ramp.errors.visitNotFound', HttpStatus.NOT_FOUND);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown) => (v == null ? null : Number(v));
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const conflict = (code: string, values?: Record<string, unknown>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
const invalid = (field: string, code: string, values?: Record<string, unknown>) =>
  new AppError(values ? code : 'errors.validation', HttpStatus.BAD_REQUEST, { [field]: code }, values);
const CEU = `COALESCE(v.ceu, CASE v.unit_type ${Object.entries(UNIT_DEFAULTS).map(([k, d]) => `WHEN '${k}' THEN ${d.ceu}`).join(' ')} END)`;
const LEN = `COALESCE(v.length_m, CASE v.unit_type ${Object.entries(UNIT_DEFAULTS).map(([k, d]) => `WHEN '${k}' THEN ${d.lengthM}`).join(' ')} END)`;
/** Veículos da escala em cada operação: descarga = importação/transbordo chegando; embarque = exportação/transbordo saindo. */
const FLOWS = { discharge: `('import','transshipment')`, load: `('export','transshipment')` } as const;

export class RampRepository {
  readonly roro: RoroRepository;
  constructor(
    private readonly db: PoolClient,
    private readonly permissions: string[],
  ) {
    this.roro = new RoroRepository(db, permissions);
  }

  private opOf(r: any): RampOp {
    return {
      id: r.id, vesselVisitId: r.vessel_visit_id, operation: r.operation, rampMode: r.ramp_mode, berth: r.berth, gangs: r.gangs ?? [], status: r.status,
      startedAt: iso(r.started_at)!, closedAt: iso(r.closed_at),
    };
  }

  // ------------------------------------------------------------------ escalas
  async visits(facilityId: string): Promise<RampVisitRow[]> {
    await this.roro.facility(facilityId);
    const r = await this.db.query(
      `SELECT vv.id, vs.name || ' · ' || COALESCE(vv.voyage_in, vv.voyage_out, '') AS vessel, vs.id AS vessel_id, vv.visit_ref, vv.eta, vv.etd, vv.phase,
              COALESCE(l.trade_name, l.legal_name) AS line,
              (SELECT count(*) FROM cargo_vehicles v WHERE v.vessel_visit_id = vv.id AND v.flow IN ('import','transshipment') AND v.status <> 'cancelled')::int AS to_discharge,
              (SELECT count(*) FROM cargo_vehicles v WHERE v.vessel_visit_id = vv.id AND v.flow IN ('export','transshipment') AND v.status <> 'cancelled')::int AS to_load,
              (SELECT count(*) FROM roro_tally t JOIN roro_ramp_ops o ON o.id = t.op_id WHERE o.vessel_visit_id = vv.id AND o.operation = 'discharge')::int AS discharged,
              (SELECT count(*) FROM roro_tally t JOIN roro_ramp_ops o ON o.id = t.op_id WHERE o.vessel_visit_id = vv.id AND o.operation = 'load')::int AS loaded,
              EXISTS (SELECT 1 FROM roro_vessel_decks d WHERE d.vessel_id = vs.id) AS has_plan
         FROM vessel_visits vv JOIN vessels vs ON vs.id = vv.vessel_id LEFT JOIN companies l ON l.id = vv.shipping_line_id
        WHERE vv.facility_id = $1 AND vv.phase <> 'canceled' AND (vv.atd IS NULL OR vv.atd > now() - interval '15 days')
        ORDER BY vv.eta NULLS LAST LIMIT 60`,
      [facilityId],
    );
    const ops = await this.db.query(`SELECT * FROM roro_ramp_ops WHERE vessel_visit_id = ANY ($1) ORDER BY started_at`, [r.rows.map((x) => x.id)]);
    return r.rows.map((x) => ({
      id: x.id, vessel: x.vessel, vesselId: x.vessel_id, visitRef: x.visit_ref, line: x.line, eta: iso(x.eta), etd: iso(x.etd), phase: x.phase,
      toDischarge: x.to_discharge, toLoad: x.to_load, discharged: x.discharged, loaded: x.loaded, hasDeckPlan: x.has_plan,
      ops: ops.rows.filter((o) => o.vessel_visit_id === x.id).map((o) => this.opOf(o)),
    }));
  }

  private async lockOp(id: string) {
    const o = (await this.db.query(`SELECT * FROM roro_ramp_ops WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!o) throw opNotFound();
    return o;
  }
  async op(id: string): Promise<RampOp> {
    const o = (await this.db.query(`SELECT * FROM roro_ramp_ops WHERE id = $1`, [id])).rows[0];
    if (!o) throw opNotFound();
    return this.opOf(o);
  }

  async openOp(i: { vesselVisitId: string; operation: 'discharge' | 'load'; rampMode: string; berth: string | null; gangs: RampGang[] }): Promise<string> {
    const v = (await this.db.query(`SELECT vv.facility_id, f.facility_type FROM vessel_visits vv JOIN facilities f ON f.id = vv.facility_id WHERE vv.id = $1`, [i.vesselVisitId])).rows[0];
    if (!v || v.facility_type !== 'roro_terminal') throw invalid('vesselVisitId', 'catalog.invalidRef');
    const r = await this.db.query(
      `INSERT INTO roro_ramp_ops (tenant_id, facility_id, vessel_visit_id, operation, ramp_mode, berth, gangs, created_by)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, ${USER}) ON CONFLICT DO NOTHING RETURNING id`,
      [v.facility_id, i.vesselVisitId, i.operation, i.rampMode, i.berth, JSON.stringify(i.gangs)],
    );
    if (!r.rowCount) throw conflict('roro.ramp.errors.opOpen');
    return r.rows[0].id;
  }
  async updateOp(id: string, u: { rampMode?: string; berth?: string | null; gangs?: RampGang[] }) {
    const o = await this.lockOp(id);
    if (o.status !== 'open') throw conflict('roro.ramp.errors.opClosed');
    await this.db.query(
      `UPDATE roro_ramp_ops SET ramp_mode = COALESCE($2, ramp_mode), berth = CASE WHEN $5 THEN $3 ELSE berth END, gangs = COALESCE($4::jsonb, gangs) WHERE id = $1`,
      [id, u.rampMode ?? null, u.berth ?? null, u.gangs ? JSON.stringify(u.gangs) : null, u.berth !== undefined],
    );
  }
  async closeOp(id: string) {
    const o = await this.lockOp(id);
    if (o.status !== 'open') throw conflict('roro.ramp.errors.opClosed');
    const pending = (await this.db.query(`SELECT count(*)::int n FROM roro_tally_exceptions WHERE op_id = $1 AND status = 'pending'`, [id])).rows[0].n;
    if (pending) throw conflict('roro.ramp.errors.pendingExceptions', { n: pending });
    await this.db.query(`UPDATE roro_ramp_ops SET status = 'closed', closed_at = now(), closed_by = ${USER} WHERE id = $1`, [id]);
  }

  // ------------------------------------------------------------------ painel
  private async counts(o: any) {
    const planned = (
      await this.db.query(
        `SELECT count(*)::int n FROM cargo_vehicles v WHERE v.vessel_visit_id = $1 AND v.flow IN ${FLOWS[o.operation as 'load']} AND v.status <> 'cancelled'`,
        [o.vessel_visit_id],
      )
    ).rows[0].n;
    const t = (
      await this.db.query(
        `SELECT count(*)::int n, min(tallied_at) AS first, count(*) FILTER (WHERE tallied_at > now() - interval '1 hour')::int AS last_hour,
                max(tallied_at) AS last FROM roro_tally WHERE op_id = $1`,
        [o.id],
      )
    ).rows[0];
    const end = o.closed_at ? new Date(o.closed_at) : new Date();
    const hours = t.first ? Math.max(0.25, (end.getTime() - new Date(t.first).getTime()) / 3600000) : null;
    return { planned, done: t.n, lastHour: t.last_hour, ratePerHour: hours ? Math.round((t.n / hours) * 10) / 10 : null };
  }

  async board(id: string): Promise<RampBoard> {
    const o = (await this.db.query(`SELECT o.*, vs.name || ' · ' || COALESCE(vv.voyage_in, vv.voyage_out, '') AS vessel, vv.visit_ref FROM roro_ramp_ops o JOIN vessel_visits vv ON vv.id = o.vessel_visit_id JOIN vessels vs ON vs.id = vv.vessel_id WHERE o.id = $1`, [id])).rows[0];
    if (!o) throw opNotFound();
    const c = await this.counts(o);
    const byGang = await this.db.query(
      `SELECT COALESCE(gang, '—') AS gang, count(*)::int n, count(*) FILTER (WHERE tallied_at > now() - interval '1 hour')::int AS last_hour
         FROM roro_tally WHERE op_id = $1 GROUP BY 1 ORDER BY 1`,
      [id],
    );
    const byMake = await this.db.query(
      `SELECT COALESCE(v.brand, '—') AS make, count(t.id)::int n, count(*)::int planned
         FROM cargo_vehicles v LEFT JOIN roro_tally t ON t.vehicle_id = v.id AND t.op_id = $1
        WHERE v.vessel_visit_id = $2 AND v.flow IN ${FLOWS[o.operation as 'load']} AND v.status <> 'cancelled' GROUP BY 1 ORDER BY 3 DESC, 1`,
      [id, o.vessel_visit_id],
    );
    const damages = (
      await this.db.query(
        `SELECT count(*)::int n FROM vehicle_holds h JOIN roro_tally t ON t.vehicle_id = h.vehicle_id AND t.op_id = $1
          WHERE h.hold_type = 'damage' AND h.applied_at >= $2`,
        [id, o.started_at],
      )
    ).rows[0].n;
    const pending = (await this.db.query(`SELECT count(*)::int n FROM roro_tally_exceptions WHERE op_id = $1 AND status = 'pending'`, [id])).rows[0].n;
    const troubles = await this.db.query(
      `SELECT t.vehicle_id, v.vin, t.kind, t.notes FROM vehicle_troubles t JOIN cargo_vehicles v ON v.id = t.vehicle_id
        WHERE v.vessel_visit_id = $1 AND v.flow IN ${FLOWS[o.operation as 'load']} AND v.status <> 'cancelled' AND t.resolved_at IS NULL
        ORDER BY t.reported_at DESC LIMIT 50`,
      [o.vessel_visit_id],
    );
    return {
      op: this.opOf(o), vessel: o.vessel, visitRef: o.visit_ref, planned: c.planned, done: c.done, remaining: Math.max(0, c.planned - c.done), ratePerHour: c.ratePerHour,
      lastHour: c.lastHour, damages, pendingExceptions: pending,
      troubles: troubles.rows.map((x) => ({ vehicleId: x.vehicle_id, vin: x.vin, kind: x.kind, notes: x.notes })), byGang: byGang.rows.map((g) => ({ gang: g.gang, n: g.n, lastHour: g.last_hour })), byMake: byMake.rows,
      recent: await this.tallies(id, 15),
    };
  }

  async publicBoard(id: string): Promise<RampPublicBoard> {
    const b = await this.board(id);
    return {
      vessel: b.vessel, operation: b.op.operation, planned: b.planned, done: b.done, remaining: b.remaining, ratePerHour: b.ratePerHour, lastHour: b.lastHour,
      byGang: b.byGang.map((g) => ({ gang: g.gang, n: g.n })), updatedAt: new Date().toISOString(),
    };
  }

  async tallies(id: string, limit = 2000): Promise<TallyRow[]> {
    const r = await this.db.query(
      `SELECT t.*, v.vin, v.brand, v.model, v.pod_unlocode, u.name AS user_name,
              COALESCE((SELECT l.code FROM roro_stowage s JOIN roro_vessel_lanes l ON l.id = s.lane_id WHERE s.vehicle_id = v.id AND s.vessel_visit_id = o.vessel_visit_id),
                       (SELECT concat_ws('/', s.deck_text, s.hold_text) FROM roro_stowage s WHERE s.vehicle_id = v.id AND s.vessel_visit_id = o.vessel_visit_id AND s.lane_id IS NULL)) AS stowed
         FROM roro_tally t JOIN roro_ramp_ops o ON o.id = t.op_id JOIN cargo_vehicles v ON v.id = t.vehicle_id LEFT JOIN users u ON u.id = t.user_id
        WHERE t.op_id = $1 ORDER BY t.tallied_at DESC LIMIT ${limit}`,
      [id],
    );
    return r.rows.map((x) => ({
      id: x.id, vehicleId: x.vehicle_id, vin: x.vin, make: x.brand, model: x.model, pod: x.pod_unlocode, gang: x.gang, driver: x.driver_name, mode: x.read_mode,
      at: iso(x.tallied_at)!, user: x.user_name, stowed: x.stowed,
    }));
  }

  // ------------------------------------------------------------------ conferência
  /** Lê, identifica o veículo e conta (uma vez). Exceções ficam fora da contagem até o supervisor revisar. */
  async tally(id: string, i: TallyInput): Promise<TallyResult> {
    const o = (await this.db.query(`SELECT * FROM roro_ramp_ops WHERE id = $1`, [id])).rows[0];
    if (!o) throw opNotFound();
    if (o.status !== 'open') throw conflict('roro.ramp.errors.opClosed');
    if (i.gang && !(o.gangs as RampGang[]).some((g) => g.code === i.gang!.toUpperCase())) throw invalid('gang', 'roro.ramp.errors.gangUnknown');
    const facility = await this.roro.facility(o.facility_id);
    const r = parseRead(i.read);
    const flows = FLOWS[o.operation as 'load'];
    const base = async () => ({ ...(await this.counts(o)) });
    const result = async (outcome: TallyResult['outcome'], code: string, extra: Partial<TallyResult> = {}): Promise<TallyResult> => {
      const c = await base();
      const troubles = extra.vehicle
        ? (await this.db.query(`SELECT kind FROM vehicle_troubles WHERE vehicle_id = $1 AND resolved_at IS NULL ORDER BY kind`, [extra.vehicle.id])).rows.map((x) => x.kind)
        : [];
      return { outcome, code, vehicle: null, done: c.done, remaining: Math.max(0, c.planned - c.done), ...extra, ...(troubles.length ? { troubles } : {}) };
    };
    const vehicleOf = (v: any) => ({ id: v.id, vin: v.vin, make: v.brand, model: v.model, color: v.color, pod: v.pod_unlocode, unitType: v.unit_type, keyTag: v.key_tag });

    // 1) candidatos desta escala
    let candidates: any[] = [];
    if (i.vehicleId) {
      candidates = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 AND vessel_visit_id = $2 AND flow IN ${flows} AND status <> 'cancelled'`, [i.vehicleId, o.vessel_visit_id])).rows;
    } else {
      candidates = (
        await this.db.query(
          `SELECT * FROM cargo_vehicles WHERE vessel_visit_id = $1 AND flow IN ${flows} AND status <> 'cancelled'
             AND (vin = $2 OR $3 = ANY (scan_codes) OR ($4::text IS NOT NULL AND right(vin, length($4)) = $4))
           ORDER BY vin LIMIT 20`,
          [o.vessel_visit_id, r.vin ?? r.code, r.code, r.tail],
        )
      ).rows;
    }
    if (candidates.length > 1) {
      return result('ambiguous', 'roro.ramp.tally.ambiguous', {
        candidates: candidates.map((v) => ({ id: v.id, vin: v.vin, make: v.brand, model: v.model, color: v.color })),
      });
    }
    // 2) não está no manifesto desta escala: exceção (fica fora da contagem)
    if (!candidates.length) {
      const other = r.vin || !r.tail
        ? (await this.db.query(`SELECT id, vin FROM cargo_vehicles WHERE (vin = $1 OR $2 = ANY (scan_codes)) AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [r.vin ?? r.code, r.code])).rows[0]
        : null;
      const kind = other || r.tail ? 'not_on_manifest' : 'extra_unit';
      const ex = await this.exception(id, kind, other?.vin ?? r.vin ?? r.code, other?.id ?? null, i.gang, i.damageNote);
      return result('exception', `roro.ramp.tally.${kind}`, { exception: { id: ex, kind } });
    }
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [candidates[0].id])).rows[0];
    const already = (await this.db.query(`SELECT 1 FROM roro_tally WHERE op_id = $1 AND vehicle_id = $2`, [id, v.id])).rowCount;
    if (already) return result('duplicate', 'roro.ramp.tally.duplicate', { vehicle: vehicleOf(v) });

    if (o.operation === 'discharge') {
      // porto errado: a unidade é de outro porto (POD de importação ou VIA de transbordo diferente deste terminal)
      const port = facility.port;
      const wrong = port && ((v.flow === 'import' && v.pod_unlocode && v.pod_unlocode !== port) || (v.flow === 'transshipment' && v.via_unlocode && v.via_unlocode !== port));
      if (wrong) {
        const ex = await this.exception(id, 'wrong_port', v.vin, v.id, i.gang, i.damageNote);
        return result('exception', 'roro.ramp.tally.wrong_port', { vehicle: vehicleOf(v), exception: { id: ex, kind: 'wrong_port' } });
      }
      if (v.status !== 'expected') return result('duplicate', 'roro.ramp.tally.alreadyDischarged', { vehicle: vehicleOf(v) });
      await this.count(o, v, i, r);
      if (v.short_shipped_at && !v.late_receipt_at) {
        await this.db.query(`UPDATE cargo_vehicles SET late_receipt_at = now() WHERE id = $1`, [v.id]);
        await this.roro.event(v.id, o.facility_id, 'late_receipt', { via: 'ramp' }, null, null, 'mobile');
      }
      await this.db.query(`UPDATE cargo_vehicles SET status = 'discharged', arrived_at = COALESCE(arrived_at, now()) WHERE id = $1`, [v.id]);
      await this.roro.event(v.id, o.facility_id, 'discharged', { ramp: o.ramp_mode, gang: i.gang, driver: i.driverName, op: id }, null, null, 'mobile');
      await this.roro.customsOnArrival(v.id);
      if (i.damaged) await this.damage(v, o, i.damageNote);
      return result('ok', 'roro.ramp.tally.discharged', { vehicle: vehicleOf(v) });
    }

    // embarque: no pátio e sem bloqueio
    if (!['in_yard', 'discharged'].includes(v.status)) return result('blocked', v.status === 'loaded_on_vessel' ? 'roro.ramp.tally.alreadyLoaded' : 'roro.ramp.tally.notInYard', { vehicle: vehicleOf(v) });
    const holds = (await this.db.query(`SELECT hold_type FROM vehicle_holds WHERE vehicle_id = $1 AND released_at IS NULL ORDER BY 1`, [v.id])).rows.map((h) => h.hold_type);
    if (holds.length) return result('blocked', 'roro.ramp.tally.held', { vehicle: vehicleOf(v), holds });
    const bmsb = await bmsbBlock(this.db, v);
    if (bmsb) return result('blocked', `roro.ramp.tally.bmsb.${bmsb}`, { vehicle: vehicleOf(v) });
    if (i.laneId) await this.checkLane(o.vessel_visit_id, i.laneId, v.id, [v]);
    await this.count(o, v, i, r);
    await this.db.query(`UPDATE cargo_vehicles SET status = 'loaded_on_vessel', storage_unit_id = NULL, departed_at = now() WHERE id = $1`, [v.id]);
    await this.roro.event(v.id, o.facility_id, 'loaded', { ramp: o.ramp_mode, gang: i.gang, driver: i.driverName, op: id }, null, v.storage_unit_id, 'mobile');
    let stowed: string | null = null;
    if (i.laneId || i.deck) stowed = await this.stow(o.vessel_visit_id, { vehicleId: v.id, laneId: i.laneId ?? null, deck: i.deck ?? null, hold: i.hold ?? null, facing: i.facing });
    if (i.damaged) await this.damage(v, o, i.damageNote);
    return result('ok', 'roro.ramp.tally.loaded', { vehicle: vehicleOf(v), stowed });
  }

  private async count(o: any, v: any, i: TallyInput, r: { vin: string | null; tail: string | null }) {
    const mode = i.mode === 'scan' ? 'scan' : r.vin ? 'vin' : r.tail ? 'tail' : i.mode;
    const ins = await this.db.query(
      `INSERT INTO roro_tally (tenant_id, op_id, vehicle_id, gang, driver_name, read_mode, raw_read, user_id)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, ${USER}) ON CONFLICT (op_id, vehicle_id) DO NOTHING RETURNING id`,
      [o.id, v.id, i.gang?.toUpperCase() ?? null, i.driverName, mode, i.read.slice(0, 120)],
    );
    if (!ins.rowCount) throw conflict('roro.ramp.tally.duplicate');
  }

  /** Avaria vista na rampa: bloqueio de avaria (vale como registro de campo, sem exigir a permissão de bloqueio). */
  private async damage(v: any, o: any, note: string | null | undefined) {
    const reason = `${o.operation === 'discharge' ? 'Avaria na descarga' : 'Avaria no embarque'}${note ? `: ${note}` : ''}`;
    const r = await this.db.query(
      `INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, applied_by, source) VALUES (${TENANT}, $1, 'damage', $2, ${USER}, 'inspection')
       ON CONFLICT DO NOTHING RETURNING id`,
      [v.id, reason],
    );
    if (r.rowCount) await this.roro.event(v.id, o.facility_id, 'held', { holdType: 'damage', reason }, null, null, 'mobile');
  }

  private async exception(opId: string, kind: string, read: string, vehicleId: string | null, gang?: string | null, notes?: string | null) {
    const r = await this.db.query(
      `INSERT INTO roro_tally_exceptions (tenant_id, op_id, kind, read_value, vehicle_id, gang, notes, created_by)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, ${USER})
       ON CONFLICT (op_id, read_value) WHERE status = 'pending' DO UPDATE SET notes = COALESCE(EXCLUDED.notes, roro_tally_exceptions.notes) RETURNING id`,
      [opId, kind, read.slice(0, 120), vehicleId, gang?.toUpperCase() ?? null, notes ?? null],
    );
    return r.rows[0].id as string;
  }

  async exceptions(opId: string): Promise<TallyExceptionRow[]> {
    const r = await this.db.query(
      `SELECT e.*, v.vin, vs.name || ' · ' || COALESCE(vv.voyage_in, vv.voyage_out, '') AS other_vessel, v.pod_unlocode, v.via_unlocode, v.flow,
              uc.name AS created_name, ur.name AS reviewed_name
         FROM roro_tally_exceptions e LEFT JOIN cargo_vehicles v ON v.id = e.vehicle_id
         LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
         LEFT JOIN users uc ON uc.id = e.created_by LEFT JOIN users ur ON ur.id = e.reviewed_by
        WHERE e.op_id = $1 ORDER BY e.status = 'pending' DESC, e.created_at DESC`,
      [opId],
    );
    return r.rows.map((x) => ({
      id: x.id, kind: x.kind, read: x.read_value, vehicleId: x.vehicle_id, vin: x.vin,
      detail: x.kind === 'wrong_port' ? `${x.flow === 'transshipment' ? 'VIA' : 'POD'} ${x.flow === 'transshipment' ? x.via_unlocode : x.pod_unlocode}` : x.kind === 'not_on_manifest' && x.other_vessel ? x.other_vessel : null,
      gang: x.gang, notes: x.notes, status: x.status, createdAt: iso(x.created_at)!, createdBy: x.created_name, reviewedAt: iso(x.reviewed_at), reviewedBy: x.reviewed_name,
      reviewNotes: x.review_notes,
    }));
  }

  /** Revisão do supervisor: aceitar conta a unidade nesta operação; recusar deixa fora (registrado). */
  async review(id: string, d: { decision: 'accept' | 'reject'; notes: string | null; unitType?: string; make?: string | null; model?: string | null }) {
    const e = (await this.db.query(`SELECT * FROM roro_tally_exceptions WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!e) throw new AppError('roro.ramp.errors.exceptionNotFound', HttpStatus.NOT_FOUND);
    if (e.status !== 'pending') throw conflict('roro.ramp.errors.reviewed');
    const o = await this.lockOp(e.op_id);
    if (o.status !== 'open') throw conflict('roro.ramp.errors.opClosed');
    if (d.decision === 'accept') {
      let vid: string | null = e.vehicle_id;
      if (!vid) {
        // unidade extra sem registro: só a descarga cria o aviso (no manifesto da escala, se houver)
        if (o.operation !== 'discharge') throw conflict('roro.ramp.errors.extraOnLoad');
        const r = parseRead(e.read_value);
        if (!r.vin) throw conflict('roro.ramp.errors.needFullVin');
        const man = (await this.db.query(`SELECT id, reference FROM roro_manifests WHERE vessel_visit_id = $1 AND direction = 'import' ORDER BY status = 'open' DESC, created_at LIMIT 1`, [o.vessel_visit_id])).rows[0];
        vid = await this.roro.create(
          { facilityId: o.facility_id, vin: r.vin, tempId: false, make: d.make ?? null, model: d.model ?? null, color: null, plate: null, isUsed: false, unitType: (d.unitType ?? 'car') as RoroUnitType,
            lengthM: null, widthM: null, heightM: null, weightKg: null, flow: 'import', vesselVisitId: o.vessel_visit_id, pol: null, via: null, pod: null, blBooking: null,
            consigneeId: null, shipperId: null, lineId: null, freeDays: null, keyTag: null, keyLocation: null, keyCount: null, noKey: false },
          'web',
          { extraUnit: true, manifest: man?.reference ?? null },
        );
        if (man) await this.db.query(`UPDATE cargo_vehicles SET manifest_id = $2 WHERE id = $1`, [vid, man.id]);
      } else {
        const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [vid])).rows[0];
        if (o.operation === 'load' && !['in_yard', 'discharged'].includes(v.status)) throw conflict('roro.ramp.tally.notInYard');
        if (o.operation === 'discharge' && v.status !== 'expected' && e.kind !== 'wrong_port') throw conflict('roro.ramp.tally.alreadyDischarged');
        if (v.vessel_visit_id !== o.vessel_visit_id) {
          // a unidade passa para esta escala (troca de navio registrada no histórico)
          await this.db.query(`UPDATE cargo_vehicles SET vessel_visit_id = $2 WHERE id = $1`, [vid, o.vessel_visit_id]);
          await this.roro.event(vid!, o.facility_id, 'updated', { changes: { vesselVisitId: { from: v.vessel_visit_id, to: o.vessel_visit_id } }, exception: e.kind }, null, null, 'web');
        }
      }
      const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1`, [vid])).rows[0];
      await this.db.query(
        `INSERT INTO roro_tally (tenant_id, op_id, vehicle_id, gang, read_mode, raw_read, user_id) VALUES (${TENANT}, $1, $2, $3, 'manual', $4, ${USER}) ON CONFLICT DO NOTHING`,
        [o.id, vid, e.gang, e.read_value],
      );
      if (o.operation === 'discharge') {
        if (v.status === 'expected') await this.db.query(`UPDATE cargo_vehicles SET status = 'discharged', arrived_at = COALESCE(arrived_at, now()) WHERE id = $1`, [vid]);
        await this.roro.event(vid!, o.facility_id, 'discharged', { ramp: o.ramp_mode, gang: e.gang, op: o.id, exception: e.kind }, null, null, 'web');
        await this.roro.customsOnArrival(vid!);
      } else {
        const holds = (await this.db.query(`SELECT 1 FROM vehicle_holds WHERE vehicle_id = $1 AND released_at IS NULL`, [vid])).rowCount;
        if (holds) throw conflict('roro.ramp.tally.held');
        const bmsb = await bmsbBlock(this.db, v);
        if (bmsb) throw conflict(`roro.ramp.tally.bmsb.${bmsb}`);
        await this.db.query(`UPDATE cargo_vehicles SET status = 'loaded_on_vessel', storage_unit_id = NULL, departed_at = now() WHERE id = $1`, [vid]);
        await this.roro.event(vid!, o.facility_id, 'loaded', { ramp: o.ramp_mode, gang: e.gang, op: o.id, exception: e.kind }, null, v.storage_unit_id, 'web');
      }
      await this.db.query(`UPDATE roro_tally_exceptions SET vehicle_id = $2 WHERE id = $1`, [id, vid]);
    }
    await this.db.query(`UPDATE roro_tally_exceptions SET status = $2, reviewed_at = now(), reviewed_by = ${USER}, review_notes = $3 WHERE id = $1`, [
      id,
      d.decision === 'accept' ? 'accepted' : 'rejected',
      d.notes,
    ]);
    return e.op_id as string;
  }

  // ------------------------------------------------------------------ plano de convés
  private async laneUse(laneId: string, except?: string) {
    const r = (
      await this.db.query(
        `SELECT COALESCE(sum(${CEU}), 0) AS ceu, COALESCE(sum(${LEN}), 0) AS len, COALESCE(sum(v.weight_t), 0) AS w, count(*)::int n
           FROM roro_stowage s JOIN cargo_vehicles v ON v.id = s.vehicle_id WHERE s.lane_id = $1 AND ($2::uuid IS NULL OR v.id <> $2) AND v.status <> 'cancelled'`,
        [laneId, except ?? null],
      )
    ).rows[0];
    return { ceu: Number(r.ceu), len: Number(r.len), w: Number(r.w), n: r.n };
  }

  private async checkLane(visitId: string, laneId: string, vehicleId: string, vs: any[]) {
    const l = (
      await this.db.query(
        `SELECT l.*, d.deck_no, d.max_height_m FROM roro_vessel_lanes l JOIN roro_vessel_decks d ON d.id = l.deck_id JOIN vessel_visits vv ON vv.vessel_id = d.vessel_id
          WHERE l.id = $1 AND vv.id = $2 FOR UPDATE OF l`,
        [laneId, visitId],
      )
    ).rows[0];
    if (!l) throw invalid('laneId', 'catalog.invalidRef');
    if (l.no_go) throw invalid('laneId', 'roro.ramp.errors.noGo', { lane: l.code });
    const v = vs[0];
    if (l.max_height_m && v.height_m && Number(v.height_m) > Number(l.max_height_m)) throw invalid('laneId', 'roro.ramp.errors.tooHigh', { lane: l.code, max: Number(l.max_height_m) });
    const use = await this.laneUse(laneId, vehicleId);
    const ceu = v.ceu != null ? Number(v.ceu) : UNIT_DEFAULTS[v.unit_type as RoroUnitType].ceu;
    const len = v.length_m != null ? Number(v.length_m) : UNIT_DEFAULTS[v.unit_type as RoroUnitType].lengthM;
    const gap = DEFAULT_BUMPER_GAP_M;
    if (l.ceu_capacity != null && use.ceu + ceu > Number(l.ceu_capacity) + 1e-9) throw invalid('laneId', 'roro.ramp.errors.laneFull', { lane: l.code });
    if (l.length_m != null && use.len + use.n * gap + len + gap > Number(l.length_m) + 1e-9) throw invalid('laneId', 'roro.ramp.errors.laneFull', { lane: l.code });
    if (l.max_weight_t != null && v.weight_t != null && use.w + Number(v.weight_t) > Number(l.max_weight_t) + 1e-9) throw invalid('laneId', 'roro.ramp.errors.laneWeight', { lane: l.code });
    return l;
  }

  /** Posiciona (ou reposiciona) o veículo no convés. Sem desenho: deck e porão por texto. */
  async stow(visitId: string, s: { vehicleId: string; laneId: string | null; deck: string | null; hold: string | null; facing: 'fwd' | 'aft' }): Promise<string> {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [s.vehicleId])).rows[0];
    const tallied = (
      await this.db.query(`SELECT 1 FROM roro_tally t JOIN roro_ramp_ops o ON o.id = t.op_id WHERE t.vehicle_id = $1 AND o.vessel_visit_id = $2 AND o.operation = 'load'`, [s.vehicleId, visitId])
    ).rowCount;
    if (!v || !tallied) throw invalid('vehicleId', 'roro.ramp.errors.notTallied');
    let label = [s.deck, s.hold].filter(Boolean).join('/');
    if (s.laneId) label = (await this.checkLane(visitId, s.laneId, v.id, [v])).code;
    await this.db.query(
      `INSERT INTO roro_stowage (tenant_id, vessel_visit_id, vehicle_id, lane_id, deck_text, hold_text, facing, user_id)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, ${USER})
       ON CONFLICT (vessel_visit_id, vehicle_id) DO UPDATE SET lane_id = EXCLUDED.lane_id, deck_text = EXCLUDED.deck_text, hold_text = EXCLUDED.hold_text,
                  facing = EXCLUDED.facing, stowed_at = now(), user_id = EXCLUDED.user_id`,
      [visitId, v.id, s.laneId, s.laneId ? null : s.deck, s.laneId ? null : s.hold, s.facing],
    );
    await this.roro.event(v.id, v.facility_id, 'updated', { stowage: label, facing: s.facing }, null, null, 'mobile');
    return label;
  }

  async deckPlan(visitId: string): Promise<DeckPlanView> {
    const vv = (await this.db.query(`SELECT vv.id, vs.id AS vessel_id, vs.name || ' · ' || COALESCE(vv.voyage_out, vv.voyage_in, '') AS vessel FROM vessel_visits vv JOIN vessels vs ON vs.id = vv.vessel_id WHERE vv.id = $1`, [visitId])).rows[0];
    if (!vv) throw visitNotFound();
    const decks = await this.db.query(`SELECT * FROM roro_vessel_decks WHERE vessel_id = $1 ORDER BY deck_no`, [vv.vessel_id]);
    const lanes = await this.db.query(`SELECT l.* FROM roro_vessel_lanes l JOIN roro_vessel_decks d ON d.id = l.deck_id WHERE d.vessel_id = $1 ORDER BY l.hold, l.seq, l.code`, [vv.vessel_id]);
    const stow = await this.db.query(
      `SELECT s.*, v.vin, v.brand, v.model, v.pod_unlocode, v.unit_type, ${CEU} AS ceu_eff, ${LEN} AS len_eff, v.weight_t
         FROM roro_stowage s JOIN cargo_vehicles v ON v.id = s.vehicle_id WHERE s.vessel_visit_id = $1 AND v.status <> 'cancelled' ORDER BY s.stowed_at`,
      [visitId],
    );
    const unstowed = await this.db.query(
      `SELECT v.id, v.vin, v.brand, v.model, v.pod_unlocode, v.unit_type, ${CEU} AS ceu_eff, v.weight_t
         FROM roro_tally t JOIN roro_ramp_ops o ON o.id = t.op_id JOIN cargo_vehicles v ON v.id = t.vehicle_id
        WHERE o.vessel_visit_id = $1 AND o.operation = 'load' AND NOT EXISTS (SELECT 1 FROM roro_stowage s WHERE s.vehicle_id = v.id AND s.vessel_visit_id = $1)
        ORDER BY t.tallied_at`,
      [visitId],
    );
    const gap = DEFAULT_BUMPER_GAP_M;
    let wsum = 0;
    let hsum = 0;
    let hknown = true;
    const deckViews: DeckView[] = decks.rows.map((d) => {
      const ls = lanes.rows.filter((l) => l.deck_id === d.id).map((l) => {
        const vs = stow.rows.filter((s) => s.lane_id === l.id);
        const w = vs.reduce((a, s) => a + Number(s.weight_t ?? 0), 0);
        return {
          id: l.id, code: l.code, hold: l.hold, seq: l.seq, lengthM: num(l.length_m), ceuCapacity: num(l.ceu_capacity), maxWeightT: num(l.max_weight_t), noGo: l.no_go,
          usedCeu: Math.round(vs.reduce((a, s) => a + Number(s.ceu_eff), 0) * 10) / 10,
          usedM: Math.round(vs.reduce((a, s) => a + Number(s.len_eff) + gap, 0) * 10) / 10,
          weightT: Math.round(w * 10) / 10,
          vehicles: vs.map((s) => ({ id: s.vehicle_id, vin: s.vin, make: s.brand, model: s.model, pod: s.pod_unlocode, facing: s.facing, unitType: s.unit_type })),
        };
      });
      const holds = [...new Set(ls.map((l) => l.hold))].map((h) => {
        const hl = ls.filter((l) => l.hold === h);
        const open = hl.filter((l) => !l.noGo);
        const cap = open.reduce((a, l) => a + (l.ceuCapacity ?? 0), 0);
        const used = hl.reduce((a, l) => a + l.usedCeu, 0);
        return {
          hold: h, units: hl.reduce((a, l) => a + l.vehicles.length, 0), weightT: Math.round(hl.reduce((a, l) => a + l.weightT, 0) * 10) / 10,
          usedCeu: Math.round(used * 10) / 10, ceuCapacity: cap, full: cap > 0 && used >= cap - 0.9,
        };
      });
      const dw = ls.reduce((a, l) => a + l.weightT, 0);
      if (dw > 0) {
        if (d.height_m == null) hknown = false;
        wsum += dw;
        hsum += dw * Number(d.height_m ?? 0);
      }
      return { id: d.id, deckNo: d.deck_no, name: d.name, heightM: num(d.height_m), maxHeightM: num(d.max_height_m), lanes: ls, holds };
    });
    return {
      visitId, vesselId: vv.vessel_id, vessel: vv.vessel, decks: deckViews,
      textual: stow.rows.filter((s) => !s.lane_id).map((s) => ({ vehicleId: s.vehicle_id, vin: s.vin, make: s.brand, deck: s.deck_text, hold: s.hold_text, pod: s.pod_unlocode })),
      unstowed: unstowed.rows.map((v) => ({ id: v.id, vin: v.vin, make: v.brand, model: v.model, pod: v.pod_unlocode, ceu: Number(v.ceu_eff), unitType: v.unit_type, weightT: num(v.weight_t) })),
      totals: { units: stow.rows.length, weightT: Math.round(wsum * 10) / 10, cgHeightM: wsum > 0 && hknown ? Math.round((hsum / wsum) * 100) / 100 : null },
    };
  }

  // ------------------------------------------------------------------ modelo do navio (decks e faixas)
  async vesselDecks(vesselId: string) {
    const d = await this.db.query(`SELECT * FROM roro_vessel_decks WHERE vessel_id = $1 ORDER BY deck_no`, [vesselId]);
    const l = await this.db.query(
      `SELECT l.*, (SELECT count(*) FROM roro_stowage s WHERE s.lane_id = l.id)::int AS used FROM roro_vessel_lanes l JOIN roro_vessel_decks d ON d.id = l.deck_id
        WHERE d.vessel_id = $1 ORDER BY l.hold, l.seq`,
      [vesselId],
    );
    return d.rows.map((x) => ({
      id: x.id, deckNo: x.deck_no, name: x.name, heightM: num(x.height_m), maxHeightM: num(x.max_height_m),
      lanes: l.rows.filter((y) => y.deck_id === x.id).map((y) => ({ id: y.id, code: y.code, hold: y.hold, seq: y.seq, lengthM: num(y.length_m), ceuCapacity: num(y.ceu_capacity), maxWeightT: num(y.max_weight_t), noGo: y.no_go, used: y.used })),
    }));
  }
  async addDeck(vesselId: string, d: { deckNo: number; name: string | null; heightM: number | null; maxHeightM: number | null }) {
    if (!(await this.db.query(`SELECT 1 FROM vessels WHERE id = $1`, [vesselId])).rowCount) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    const r = await this.db.query(
      `INSERT INTO roro_vessel_decks (tenant_id, vessel_id, deck_no, name, height_m, max_height_m) VALUES (${TENANT}, $1, $2, $3, $4, $5)
       ON CONFLICT (vessel_id, deck_no) DO UPDATE SET name = EXCLUDED.name, height_m = EXCLUDED.height_m, max_height_m = EXCLUDED.max_height_m RETURNING id`,
      [vesselId, d.deckNo, d.name, d.heightM, d.maxHeightM],
    );
    return r.rows[0].id as string;
  }
  async addLanes(b: { deckId: string; hold: string; count: number; lengthM: number | null; ceuCapacity: number | null; maxWeightT: number | null }) {
    const d = (await this.db.query(`SELECT deck_no FROM roro_vessel_decks WHERE id = $1`, [b.deckId])).rows[0];
    if (!d) throw invalid('deckId', 'catalog.invalidRef');
    const last = (await this.db.query(`SELECT COALESCE(max(seq), 0)::int n FROM roro_vessel_lanes WHERE deck_id = $1 AND hold = $2`, [b.deckId, b.hold])).rows[0].n;
    for (let k = 1; k <= b.count; k++) {
      await this.db.query(
        `INSERT INTO roro_vessel_lanes (tenant_id, deck_id, hold, code, seq, length_m, ceu_capacity, max_weight_t) VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
        [b.deckId, b.hold, `${d.deck_no}-${b.hold}-${String(last + k).padStart(2, '0')}`, last + k, b.lengthM, b.ceuCapacity, b.maxWeightT],
      );
    }
  }
  async updateLane(id: string, u: { lengthM?: number | null; ceuCapacity?: number | null; maxWeightT?: number | null; noGo?: boolean }) {
    const l = (await this.db.query(`SELECT * FROM roro_vessel_lanes WHERE id = $1`, [id])).rows[0];
    if (!l) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    if (u.noGo && (await this.db.query(`SELECT 1 FROM roro_stowage WHERE lane_id = $1`, [id])).rowCount) throw invalid('noGo', 'roro.ramp.errors.laneInUse');
    const map: Record<string, string> = { lengthM: 'length_m', ceuCapacity: 'ceu_capacity', maxWeightT: 'max_weight_t', noGo: 'no_go' };
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, c] of Object.entries(map)) {
      const val = (u as Record<string, unknown>)[k];
      if (val === undefined) continue;
      vals.push(val);
      sets.push(`${c} = $${vals.length}`);
    }
    if (sets.length) await this.db.query(`UPDATE roro_vessel_lanes SET ${sets.join(', ')} WHERE id = $1`, vals);
  }
  async deleteLane(id: string) {
    if ((await this.db.query(`SELECT 1 FROM roro_stowage WHERE lane_id = $1`, [id])).rowCount) throw conflict('roro.ramp.errors.laneInUse');
    await this.db.query(`DELETE FROM roro_vessel_lanes WHERE id = $1`, [id]);
  }
  async deleteDeck(id: string) {
    if ((await this.db.query(`SELECT 1 FROM roro_stowage s JOIN roro_vessel_lanes l ON l.id = s.lane_id WHERE l.deck_id = $1`, [id])).rowCount) throw conflict('roro.ramp.errors.laneInUse');
    await this.db.query(`DELETE FROM roro_vessel_decks WHERE id = $1`, [id]);
  }

  // ------------------------------------------------------------------ MAFI / roll-trailer
  async stack(vehicleId: string, parentId: string, level: number) {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [vehicleId])).rows[0];
    const p = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [parentId])).rows[0];
    if (!v) throw new AppError('roro.errors.vehicleNotFound', HttpStatus.NOT_FOUND);
    if (!p || p.unit_type !== 'mafi' || p.id === v.id) throw invalid('parentId', 'roro.ramp.errors.notMafi');
    if (v.unit_type === 'mafi') throw invalid('parentId', 'roro.ramp.errors.mafiOnMafi');
    if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw conflict('roro.errors.closed');
    const taken = (await this.db.query(`SELECT vin FROM cargo_vehicles WHERE mafi_parent_id = $1 AND mafi_level = $2 AND id <> $3 AND status <> 'cancelled'`, [parentId, level, vehicleId])).rows[0];
    if (taken) throw invalid('level', 'roro.ramp.errors.mafiLevelTaken', { vin: taken.vin });
    await this.db.query(`UPDATE cargo_vehicles SET mafi_parent_id = $2, mafi_level = $3 WHERE id = $1`, [vehicleId, parentId, level]);
    await this.roro.event(vehicleId, v.facility_id, 'updated', { mafi: p.vin, level }, null, null, 'web');
  }
  async unstack(vehicleId: string) {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [vehicleId])).rows[0];
    if (!v) throw new AppError('roro.errors.vehicleNotFound', HttpStatus.NOT_FOUND);
    if (!v.mafi_parent_id) return;
    await this.db.query(`UPDATE cargo_vehicles SET mafi_parent_id = NULL, mafi_level = NULL WHERE id = $1`, [vehicleId]);
    await this.roro.event(vehicleId, v.facility_id, 'updated', { mafi: null }, null, null, 'web');
  }
  async mafi(vehicleId: string) {
    const v = (await this.db.query(`SELECT id, vin, unit_type, mafi_parent_id, mafi_level, lashing_notes, lashing_file_name FROM cargo_vehicles WHERE id = $1`, [vehicleId])).rows[0];
    if (!v) throw new AppError('roro.errors.vehicleNotFound', HttpStatus.NOT_FOUND);
    const trailerId = v.unit_type === 'mafi' ? v.id : v.mafi_parent_id;
    const trailer = trailerId ? (await this.db.query(`SELECT id, vin, lashing_notes, lashing_file_name FROM cargo_vehicles WHERE id = $1`, [trailerId])).rows[0] : null;
    const stack = trailerId
      ? (await this.db.query(`SELECT id, vin, brand, model, unit_type, mafi_level, weight_t FROM cargo_vehicles WHERE mafi_parent_id = $1 AND status <> 'cancelled' ORDER BY mafi_level`, [trailerId])).rows
      : [];
    const options =
      v.unit_type === 'mafi'
        ? []
        : (await this.db.query(`SELECT id, vin FROM cargo_vehicles WHERE unit_type = 'mafi' AND status IN ('expected','in_yard','discharged') AND facility_id = (SELECT facility_id FROM cargo_vehicles WHERE id = $1) ORDER BY vin LIMIT 100`, [vehicleId])).rows;
    return {
      trailer: trailer ? { id: trailer.id, vin: trailer.vin, lashingNotes: trailer.lashing_notes, lashingFile: trailer.lashing_file_name } : null,
      level: v.mafi_level,
      lashingNotes: v.lashing_notes as string | null,
      lashingFile: v.lashing_file_name as string | null,
      stack: stack.map((s) => ({ id: s.id, vin: s.vin, make: s.brand, model: s.model, unitType: s.unit_type, level: s.mafi_level, weightT: num(s.weight_t) })),
      options,
    };
  }
  async lashing(vehicleId: string, notes: string | null, file?: { key: string; name: string } | null) {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [vehicleId])).rows[0];
    if (!v) throw new AppError('roro.errors.vehicleNotFound', HttpStatus.NOT_FOUND);
    if (!['mafi', 'high_heavy', 'static'].includes(v.unit_type)) throw invalid('notes', 'roro.ramp.errors.lashingType');
    await this.db.query(
      `UPDATE cargo_vehicles SET lashing_notes = $2, lashing_file_key = COALESCE($3, lashing_file_key), lashing_file_name = COALESCE($4, lashing_file_name) WHERE id = $1`,
      [vehicleId, notes, file?.key ?? null, file?.name ?? null],
    );
    await this.roro.event(vehicleId, v.facility_id, 'updated', { lashing: true, file: file?.name ?? null }, null, null, 'web');
    return v.lashing_file_key as string | null;
  }
  async lashingFile(vehicleId: string) {
    const v = (await this.db.query(`SELECT lashing_file_key, lashing_file_name FROM cargo_vehicles WHERE id = $1`, [vehicleId])).rows[0];
    if (!v?.lashing_file_key) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    return { key: v.lashing_file_key as string, name: v.lashing_file_name as string };
  }
}

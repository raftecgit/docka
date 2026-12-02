import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DASH_STATUS_GROUPS, type DashAlert, type DashPeriod, type DashboardData } from '@docka/shared';
import { AppError } from '../common/errors';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const DAYS: Record<DashPeriod, number> = { today: 1, '7d': 7, '30d': 30 };
const LIVE = `a.status NOT IN ('cancelled', 'rejected')`;

/**
 * Painel da operação: tudo calculado na hora a partir das janelas, agendamentos, visitas do gate e navios.
 * Período: hoje, últimos 7 ou 30 dias (contados no fuso do terminal, terminando hoje).
 */
export class DashboardRepository {
  constructor(private readonly db: PoolClient) {}

  async load(facilityId: string, period: DashPeriod): Promise<DashboardData> {
    const f = (await this.db.query(`SELECT id, timezone, settings FROM facilities WHERE id = $1`, [facilityId])).rows[0];
    if (!f) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
    await this.db.query(`SELECT mark_no_shows($1)`, [facilityId]);
    const tz: string = f.timezone;
    const turnTargetMin = Number(f.settings?.gate?.turnTargetMin ?? 45);
    const dwellAlertMin = Number(f.settings?.gate?.dwellAlertMin ?? 120);
    const n = DAYS[period];
    // [s, e) = período; [ps, s) = o anterior, do mesmo tamanho
    const b = (
      await this.db.query(
        `SELECT ((now() AT TIME ZONE $1)::date - ($2::int - 1))::timestamp AT TIME ZONE $1 AS s,
                ((now() AT TIME ZONE $1)::date + 1)::timestamp AT TIME ZONE $1 AS e,
                ((now() AT TIME ZONE $1)::date - ($2::int * 2 - 1))::timestamp AT TIME ZONE $1 AS ps`,
        [tz, n],
      )
    ).rows[0];
    const P = [facilityId, b.s, b.e];
    const unit = period === 'today' ? 'hour' : 'day';
    const bucket = (col: string) =>
      unit === 'hour' ? `to_char(${col} AT TIME ZONE '${tz.replace(/'/g, '')}', 'HH24')` : `to_char(${col} AT TIME ZONE '${tz.replace(/'/g, '')}', 'YYYY-MM-DD')`;

    const [now, appts, prev, turn, occ, flowPlan, flowCap, flowArr, trucks, lanes, pre, integ, notif, carriers] = await Promise.all([
      this.db.query(
        `SELECT count(*) FILTER (WHERE status = 'in_yard')::int AS in_terminal,
                count(*) FILTER (WHERE status IN ('pre_gate', 'troubled'))::int AS pre_gate
           FROM truck_visits WHERE facility_id = $1`,
        [facilityId],
      ),
      this.db.query(
        `SELECT count(*) FILTER (WHERE ${LIVE})::int AS scheduled,
                count(*) FILTER (WHERE a.status IN ('confirmed', 'en_route'))::int AS confirmed,
                count(*) FILTER (WHERE a.status = 'completed')::int AS served,
                count(*) FILTER (WHERE ${LIVE} AND upper(s.period) < now())::int AS ended,
                count(*) FILTER (WHERE a.status = 'no_show')::int AS no_show,
                count(*) FILTER (WHERE a.status IN ('arrived', 'in_process'))::int AS "onSite",
                count(*) FILTER (WHERE a.status = 'en_route')::int AS en_route,
                count(*) FILTER (WHERE a.status = 'confirmed')::int AS confirmed_only,
                count(*) FILTER (WHERE a.status IN ('requested', 'pending_release'))::int AS pending,
                count(*) FILTER (WHERE a.status IN ('cancelled', 'rejected'))::int AS cancelled
           FROM appointments a JOIN time_slots s ON s.id = a.slot_id
          WHERE a.facility_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3`,
        P,
      ),
      this.db.query(
        `SELECT count(*) FILTER (WHERE a.status = 'no_show')::int AS no_show,
                count(*) FILTER (WHERE ${LIVE} AND upper(s.period) < now())::int AS ended
           FROM appointments a JOIN time_slots s ON s.id = a.slot_id
          WHERE a.facility_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3`,
        [facilityId, b.ps, b.s],
      ),
      this.db.query(`SELECT round(avg(turn_time_min))::int AS m FROM truck_visits WHERE facility_id = $1 AND gate_out_at >= $2 AND gate_out_at < $3`, P),
      this.db.query(
        `SELECT COALESCE(sum(booked) FILTER (WHERE NOT is_closed), 0)::int AS booked,
                COALESCE(sum(effective_capacity) FILTER (WHERE NOT is_closed), 0)::int AS cap,
                count(*) FILTER (WHERE NOT is_closed AND free = 0 AND effective_capacity > 0)::int AS full
           FROM v_time_slots WHERE facility_id = $1 AND starts_at >= $2 AND starts_at < $3`,
        P,
      ),
      this.db.query(
        `SELECT ${bucket('s.starts_at')} AS k, count(*)::int AS n FROM appointments a JOIN time_slots s ON s.id = a.slot_id
          WHERE a.facility_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3 AND ${LIVE} GROUP BY 1`,
        P,
      ),
      this.db.query(
        `SELECT ${bucket('starts_at')} AS k, sum(effective_capacity)::int AS n FROM v_time_slots
          WHERE facility_id = $1 AND starts_at >= $2 AND starts_at < $3 AND NOT is_closed GROUP BY 1`,
        P,
      ),
      this.db.query(
        `SELECT ${bucket('pre_gate_at')} AS k, count(*)::int AS n FROM truck_visits
          WHERE facility_id = $1 AND pre_gate_at >= $2 AND pre_gate_at < $3 GROUP BY 1`,
        P,
      ),
      this.db.query(
        `SELECT v.id, v.vehicle_plate, COALESCE(c.trade_name, c.legal_name) AS company, o.name AS op, a.reference, v.gate_in_at,
                round(extract(epoch FROM now() - v.gate_in_at) / 60)::int AS dwell,
                (SELECT fa.name || COALESCE(' · ' || su.code, '') FROM appointment_items i
                   JOIN yard_inventory y ON y.container_number = i.container_number AND y.facility_id = v.facility_id AND y.departed_at IS NULL
                   JOIN storage_units su ON su.id = y.storage_unit_id LEFT JOIN facility_areas fa ON fa.id = su.area_id
                  WHERE i.appointment_id = v.appointment_id LIMIT 1) AS place
           FROM truck_visits v JOIN appointments a ON a.id = v.appointment_id JOIN companies c ON c.id = a.company_id
           JOIN time_slots s ON s.id = a.slot_id JOIN operation_types o ON o.id = s.operation_type_id
          WHERE v.facility_id = $1 AND v.status = 'in_yard' ORDER BY v.gate_in_at LIMIT 100`,
        [facilityId],
      ),
      this.db.query(
        `SELECT fa.id, fa.name, CASE fa.area_type WHEN 'gate_in' THEN 'in' ELSE 'out' END AS direction, fa.status, fa.status_reason,
                (SELECT count(*)::int FROM truck_visits v WHERE (v.gate_in_lane_id = fa.id AND v.gate_in_at >= $2) OR (v.gate_out_lane_id = fa.id AND v.gate_out_at >= $2)) AS passes,
                (SELECT max(GREATEST(CASE WHEN v.gate_in_lane_id = fa.id THEN v.gate_in_at END, CASE WHEN v.gate_out_lane_id = fa.id THEN v.gate_out_at END))
                   FROM truck_visits v WHERE v.gate_in_lane_id = fa.id OR v.gate_out_lane_id = fa.id) AS last_at
           FROM facility_areas fa WHERE fa.facility_id = $1 AND fa.area_type IN ('gate_in', 'gate_out') AND fa.active
          ORDER BY fa.area_type, fa.code`,
        [facilityId, (await this.db.query(`SELECT ((now() AT TIME ZONE $1)::date)::timestamp AT TIME ZONE $1 AS d`, [tz])).rows[0].d],
      ),
      this.db.query(
        `SELECT count(*)::int AS n, round(avg(extract(epoch FROM now() - pre_gate_at) / 60))::int AS wait
           FROM truck_visits WHERE facility_id = $1 AND status IN ('pre_gate', 'troubled')`,
        [facilityId],
      ),
      this.db.query(
        `SELECT name, system_type, health, active AND NOT paused AS active, last_success_at FROM integration_connectors
          WHERE facility_id IS NULL OR facility_id = $1 ORDER BY name`,
        [facilityId],
      ),
      this.db.query(`SELECT count(*)::int AS n FROM notifications WHERE sent_at IS NULL AND status = 'queued'`),
      this.db.query(
        `SELECT COALESCE(c.trade_name, c.legal_name) AS name, count(*)::int AS total,
                count(*) FILTER (WHERE v.pre_gate_at IS NOT NULL
                                   AND v.pre_gate_at >= s.starts_at - make_interval(mins => g.early_min)
                                   AND v.pre_gate_at <= upper(s.period) + make_interval(mins => g.late_min))::int AS punctual
           FROM appointments a JOIN time_slots s ON s.id = a.slot_id JOIN companies c ON c.id = a.company_id
           CROSS JOIN gate_settings($1) g
           LEFT JOIN LATERAL (SELECT min(pre_gate_at) AS pre_gate_at FROM truck_visits v WHERE v.appointment_id = a.id) v ON true
          WHERE a.facility_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3 AND upper(s.period) < now()
            AND ${LIVE} AND (a.status = 'no_show' OR v.pre_gate_at IS NOT NULL)
          GROUP BY 1 ORDER BY count(*) DESC LIMIT 8`,
        P,
      ),
    ]);

    const A = appts.rows[0];
    const pv = prev.rows[0];
    const O = occ.rows[0];

    // fluxo: une as chaves das três séries; no dia, só as horas com janela ou chegada
    const keys = new Set<string>([...flowPlan.rows, ...flowCap.rows, ...flowArr.rows].map((r) => r.k));
    if (unit === 'day') {
      for (let i = 0; i < n; i++) keys.add(new Date(new Date(b.e).getTime() - (n - i) * 86400000 + 12 * 3600000).toLocaleDateString('en-CA', { timeZone: tz }));
    }
    const get = (rows: { k: string; n: number }[], k: string) => rows.find((r) => r.k === k)?.n ?? 0;
    const flow = [...keys].sort().map((k) => ({ key: k, planned: get(flowPlan.rows, k), arrived: get(flowArr.rows, k), capacity: get(flowCap.rows, k) }));

    const alerts = await this.alerts(facilityId, tz, b.s, b.e, dwellAlertMin);

    return {
      facilityId,
      period,
      timezone: tz,
      generatedAt: new Date().toISOString(),
      kpis: {
        inTerminal: now.rows[0].in_terminal,
        preGate: now.rows[0].pre_gate,
        scheduled: A.scheduled,
        confirmed: A.confirmed,
        served: A.served,
        servedPct: pct(A.served, A.scheduled),
        avgTurnMin: turn.rows[0].m,
        turnTargetMin,
        noShowPct: pct(A.no_show, A.ended),
        noShowPrevPct: pct(pv.no_show, pv.ended),
        occupancyPct: pct(O.booked, O.cap),
        fullSlots: O.full,
      },
      flowUnit: unit,
      flow,
      statusMix: DASH_STATUS_GROUPS.map((group) => ({
        group,
        count: { completed: A.served, onSite: A.onSite, en_route: A.en_route, confirmed: A.confirmed_only, pending: A.pending, no_show: A.no_show, cancelled: A.cancelled }[group],
      })),
      trucks: trucks.rows.map((x) => ({
        visitId: x.id, plate: x.vehicle_plate, company: x.company, operation: x.op, reference: x.reference, place: x.place, gateInAt: iso(x.gate_in_at)!, dwellMin: x.dwell,
      })),
      dwellAlertMin,
      alerts,
      lanes: lanes.rows.map((x) => ({ id: x.id, name: x.name, direction: x.direction, status: x.status, statusReason: x.status_reason, passes: x.passes, lastAt: iso(x.last_at) })),
      preGate: { count: pre.rows[0].n, avgWaitMin: pre.rows[0].wait },
      integrations: integ.rows.map((x) => ({ name: x.name, systemType: x.system_type, health: x.health, active: x.active, lastSuccessAt: iso(x.last_success_at) })),
      notificationsPending: notif.rows[0].n,
      carriers: carriers.rows
        .map((x) => ({ name: x.name, total: x.total, punctual: x.punctual, pct: pct(x.punctual, x.total) ?? 0 }))
        .sort((a, z) => z.pct - a.pct),
    };
  }

  /** O que pede atenção agora, do mais grave para o menos. */
  private async alerts(facilityId: string, tz: string, s: Date, e: Date, dwellAlertMin: number): Promise<DashAlert[]> {
    const out: DashAlert[] = [];
    const hm = (d: unknown) => new Date(d as string).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
    const [dwell, wait, holds, full, lanes, restr, cutoffs, refused] = await Promise.all([
      this.db.query(
        `SELECT vehicle_plate FROM truck_visits WHERE facility_id = $1 AND status = 'in_yard' AND gate_in_at < now() - make_interval(mins => $2)
          ORDER BY gate_in_at`,
        [facilityId, dwellAlertMin],
      ),
      this.db.query(`SELECT count(*)::int AS n FROM truck_visits WHERE facility_id = $1 AND status IN ('pre_gate', 'troubled') AND pre_gate_at < now() - interval '30 minutes'`, [facilityId]),
      this.db.query(
        `SELECT count(DISTINCT a.id)::int AS n, string_agg(DISTINCT h.hold_type, ',') AS types
           FROM appointments a JOIN time_slots s ON s.id = a.slot_id
           LEFT JOIN appointment_items i ON i.appointment_id = a.id
           LEFT JOIN cargo_holds h ON h.active AND h.facility_id = a.facility_id AND h.container_number = i.container_number
          WHERE a.facility_id = $1 AND a.status = 'pending_release' AND s.starts_at >= $2 AND s.starts_at < $3`,
        [facilityId, s, e],
      ),
      this.db.query(
        `SELECT v.starts_at, upper(v.period) AS ends_at, o.name FROM v_time_slots v JOIN operation_types o ON o.id = v.operation_type_id
          WHERE v.facility_id = $1 AND v.starts_at >= now() - interval '1 hour' AND v.starts_at < $2 AND upper(v.period) > now()
            AND NOT v.is_closed AND v.free = 0 AND v.effective_capacity > 0
          ORDER BY v.starts_at LIMIT 20`,
        [facilityId, e],
      ),
      this.db.query(`SELECT name, status_reason FROM facility_areas WHERE facility_id = $1 AND area_type IN ('gate_in', 'gate_out') AND active AND status <> 'available'`, [facilityId]),
      this.db.query(
        `SELECT c.reason FROM capacity_constraints c WHERE c.facility_id = $1 AND c.cancelled_at IS NULL AND c.period @> now()`,
        [facilityId],
      ),
      this.db.query(
        `SELECT v.visit_ref, s.name, COALESCE(v.dry_cutoff_at) AS cutoff FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id
          WHERE v.facility_id = $1 AND v.phase NOT IN ('canceled', 'archived', 'closed', 'departed') AND v.dry_cutoff_at > now() AND v.dry_cutoff_at < now() + interval '6 hours'
          ORDER BY v.dry_cutoff_at`,
        [facilityId],
      ),
      this.db.query(
        `SELECT count(*)::int AS n, (array_agg(reject_reason ORDER BY updated_at DESC))[1] AS last
           FROM truck_visits WHERE facility_id = $1 AND status = 'rejected' AND updated_at >= $2`,
        [facilityId, s],
      ),
    ]);
    if (dwell.rowCount) {
      out.push({ key: 'dwell', level: 'red', values: { count: dwell.rowCount!, min: dwellAlertMin, plates: dwell.rows.slice(0, 3).map((x) => x.vehicle_plate).join(', ') }, link: '/gate' });
    }
    for (const l of lanes.rows) out.push({ key: 'laneDown', level: 'red', values: { lane: l.name, reason: l.status_reason ?? '—' }, link: '/gate' });
    if (wait.rows[0].n) out.push({ key: 'preGateWait', level: 'amber', values: { count: wait.rows[0].n }, link: '/gate' });
    if (holds.rows[0].n) out.push({ key: 'pendingRelease', level: 'amber', values: { count: holds.rows[0].n, types: holds.rows[0].types ?? '' }, link: '/agendamentos' });
    if (full.rowCount) {
      const first = full.rows[0];
      out.push({ key: 'fullSlots', level: 'amber', values: { count: full.rowCount!, first: `${hm(first.starts_at)}–${hm(first.ends_at)} ${first.name}` }, link: '/janelas/gate' });
    }
    for (const c of cutoffs.rows) out.push({ key: 'cutoffSoon', level: 'blue', values: { vessel: `${c.visit_ref} ${c.name}`, at: hm(c.cutoff) }, link: '/janelas/navios' });
    if (restr.rowCount) out.push({ key: 'restrictions', level: 'blue', values: { count: restr.rowCount!, reasons: restr.rows.map((x) => x.reason).filter(Boolean).slice(0, 2).join('; ') }, link: '/janelas/gate' });
    if (refused.rows[0].n) out.push({ key: 'refused', level: 'blue', values: { count: refused.rows[0].n, last: refused.rows[0].last ?? '' }, link: '/gate' });
    return out;
  }
}

import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { ReportColumn, ReportKey, ReportResult, ReportRow } from '@docka/shared';
import { AppError } from '../common/errors';

type Ctx = { facilityId: string; from: string; to: string; tz: string };
type Built = Omit<ReportResult, 'key' | 'facilityId' | 'timezone' | 'from' | 'to'>;

/** Agendamentos do período (pela janela), com a última visita do caminhão. $1 instalação, $2 de, $3 até, $4 fuso. */
const APPTS = `
  SELECT a.status, a.company_id, s.operation_type_id, s.starts_at, upper(s.period) AS ends_at,
         (s.starts_at AT TIME ZONE $4)::date AS day, extract(hour FROM s.starts_at AT TIME ZONE $4)::int AS hour,
         v.pre_gate_at, v.gate_in_at, v.turn_time_min, v.status AS vstatus
    FROM appointments a
    JOIN time_slots s ON s.id = a.slot_id
    LEFT JOIN LATERAL (SELECT x.pre_gate_at, x.gate_in_at, x.turn_time_min, x.status FROM truck_visits x
                        WHERE x.appointment_id = a.id ORDER BY x.created_at DESC LIMIT 1) v ON true
   WHERE a.facility_id = $1
     AND s.starts_at >= ($2::date)::timestamp AT TIME ZONE $4 AND s.starts_at < ($3::date + 1)::timestamp AT TIME ZONE $4`;

/** Indicadores do gate sobre o CTE "a". */
const GATE_METRICS = `
  count(*) FILTER (WHERE a.status <> 'cancelled')::int AS booked,
  count(*) FILTER (WHERE a.status = 'completed')::int AS completed,
  count(*) FILTER (WHERE a.status = 'no_show')::int AS no_show,
  round(100.0 * count(*) FILTER (WHERE a.status = 'no_show') / NULLIF(count(*) FILTER (WHERE a.status <> 'cancelled'), 0), 1) AS no_show_pct,
  count(*) FILTER (WHERE a.status = 'cancelled')::int AS cancelled,
  count(*) FILTER (WHERE a.status = 'rejected' OR a.vstatus = 'rejected')::int AS rejected,
  round(100.0 * count(*) FILTER (WHERE a.pre_gate_at <= a.ends_at) / NULLIF(count(a.pre_gate_at), 0), 1) AS on_time_pct,
  round(avg(extract(epoch FROM a.gate_in_at - a.pre_gate_at) / 60))::int AS wait_min,
  round(avg(a.turn_time_min))::int AS turn_min`;
const GATE_COLS: ReportColumn[] = [
  { key: 'booked', type: 'int' },
  { key: 'completed', type: 'int' },
  { key: 'noShow', type: 'int' },
  { key: 'noShowPct', type: 'pct' },
  { key: 'cancelled', type: 'int' },
  { key: 'rejected', type: 'int' },
  { key: 'onTimePct', type: 'pct' },
  { key: 'waitMin', type: 'min' },
  { key: 'turnMin', type: 'min' },
];
const gateRow = (r: Record<string, any>): ReportRow => ({
  booked: r.booked,
  completed: r.completed,
  noShow: r.no_show,
  noShowPct: num(r.no_show_pct),
  cancelled: r.cancelled,
  rejected: r.rejected,
  onTimePct: num(r.on_time_pct),
  waitMin: r.wait_min,
  turnMin: r.turn_min,
});

function num(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}
const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
/** Separa a linha de total (GROUPING SETS) das demais. */
function split(rows: Record<string, any>[]) {
  return { body: rows.filter((r) => !r.total), total: rows.find((r) => r.total) ?? null };
}

/**
 * Relatórios: consultas de leitura sobre o que já está no banco, por instalação e período.
 * As datas são do fuso da instalação; nenhum número é estimado ou completado.
 */
export class ReportsRepository {
  constructor(private readonly db: PoolClient) {}

  async run(key: ReportKey, facilityId: string, from: string, to: string): Promise<ReportResult> {
    const f = (await this.db.query(`SELECT timezone FROM facilities WHERE id = $1`, [facilityId])).rows[0];
    if (!f) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
    const c: Ctx = { facilityId, from, to, tz: f.timezone };
    const built = await this[key](c);
    return { key, facilityId, timezone: c.tz, from, to, ...built };
  }

  private p(c: Ctx) {
    return [c.facilityId, c.from, c.to, c.tz];
  }

  /** Produtividade do gate, dia a dia. */
  private async gate(c: Ctx): Promise<Built> {
    const { body, total } = split(
      (await this.db.query(`WITH a AS (${APPTS}) SELECT day, grouping(day) = 1 AS total, ${GATE_METRICS} FROM a GROUP BY GROUPING SETS ((day), ()) ORDER BY total, day`, this.p(c))).rows,
    );
    return {
      label: 'day',
      columns: [{ key: 'day', type: 'date' }, ...GATE_COLS],
      rows: body.map((r) => ({ day: day(r.day), ...gateRow(r) })),
      totals: total ? { day: null, ...gateRow(total) } : null,
      chart: ['completed', 'noShow'],
      summary: total
        ? [
            { key: 'completed', type: 'int', value: total.completed },
            { key: 'noShowPct', type: 'pct', value: num(total.no_show_pct) },
            { key: 'onTimePct', type: 'pct', value: num(total.on_time_pct) },
            { key: 'turnMin', type: 'min', value: total.turn_min },
          ]
        : [],
    };
  }

  /** Desempenho por transportadora. */
  private async carriers(c: Ctx): Promise<Built> {
    const { body, total } = split(
      (
        await this.db.query(
          `WITH a AS (${APPTS})
           SELECT COALESCE(co.trade_name, co.legal_name) AS company, grouping(COALESCE(co.trade_name, co.legal_name)) = 1 AS total, ${GATE_METRICS}
             FROM a JOIN companies co ON co.id = a.company_id
            GROUP BY GROUPING SETS ((COALESCE(co.trade_name, co.legal_name)), ())
            ORDER BY total, booked DESC, company`,
          this.p(c),
        )
      ).rows,
    );
    return {
      label: 'company',
      columns: [{ key: 'company', type: 'text' }, ...GATE_COLS],
      rows: body.map((r) => ({ company: r.company, ...gateRow(r) })),
      totals: total ? { company: null, ...gateRow(total) } : null,
      chart: ['completed', 'noShow'],
      summary: [
        { key: 'companies', type: 'int', value: body.length },
        { key: 'noShowPct', type: 'pct', value: total ? num(total.no_show_pct) : null },
        { key: 'onTimePct', type: 'pct', value: total ? num(total.on_time_pct) : null },
      ],
    };
  }

  /** Por tipo de operação: volume, ocupação das janelas e tempo no terminal. */
  private async operations(c: Ctx): Promise<Built> {
    const rows = (
      await this.db.query(
        `WITH a AS (${APPTS}),
              cap AS (SELECT s.operation_type_id, sum(s.capacity)::int AS capacity FROM time_slots s
                       WHERE s.facility_id = $1 AND s.starts_at >= ($2::date)::timestamp AT TIME ZONE $4 AND s.starts_at < ($3::date + 1)::timestamp AT TIME ZONE $4
                       GROUP BY 1),
              m AS (SELECT operation_type_id, ${GATE_METRICS} FROM a GROUP BY 1)
         SELECT COALESCE(o.name_i18n->>'pt-BR', o.name) AS operation, COALESCE(cap.capacity, 0) AS capacity, m.*
           FROM cap FULL JOIN m USING (operation_type_id) JOIN operation_types o ON o.id = COALESCE(cap.operation_type_id, m.operation_type_id)
          ORDER BY m.booked DESC NULLS LAST, operation`,
        this.p(c),
      )
    ).rows;
    const mk = (r: Record<string, any>): ReportRow => ({
      operation: r.operation,
      capacity: r.capacity,
      booked: r.booked ?? 0,
      occupancyPct: r.capacity ? Math.round((1000 * (r.booked ?? 0)) / r.capacity) / 10 : null,
      completed: r.completed ?? 0,
      noShowPct: num(r.no_show_pct),
      onTimePct: num(r.on_time_pct),
      turnMin: r.turn_min,
    });
    const body = rows.map(mk);
    const cap = body.reduce((s, r) => s + Number(r.capacity), 0);
    const booked = body.reduce((s, r) => s + Number(r.booked), 0);
    return {
      label: 'operation',
      columns: [
        { key: 'operation', type: 'text' },
        { key: 'capacity', type: 'int' },
        { key: 'booked', type: 'int' },
        { key: 'occupancyPct', type: 'pct' },
        { key: 'completed', type: 'int' },
        { key: 'noShowPct', type: 'pct' },
        { key: 'onTimePct', type: 'pct' },
        { key: 'turnMin', type: 'min' },
      ],
      rows: body,
      totals: body.length
        ? {
            operation: null,
            capacity: cap,
            booked,
            occupancyPct: cap ? Math.round((1000 * booked) / cap) / 10 : null,
            completed: body.reduce((s, r) => s + Number(r.completed), 0),
            noShowPct: null,
            onTimePct: null,
            turnMin: null,
          }
        : null,
      chart: ['capacity', 'booked'],
      summary: [
        { key: 'capacity', type: 'int', value: cap },
        { key: 'booked', type: 'int', value: booked },
        { key: 'occupancyPct', type: 'pct', value: cap ? Math.round((1000 * booked) / cap) / 10 : null },
      ],
    };
  }

  /** Ocupação por hora do dia: capacidade das janelas, agendados e entradas reais no gate. */
  private async hours(c: Ctx): Promise<Built> {
    const rows = (
      await this.db.query(
        `WITH a AS (${APPTS}),
              cap AS (SELECT extract(hour FROM s.starts_at AT TIME ZONE $4)::int AS hour, sum(s.capacity)::int AS capacity FROM time_slots s
                       WHERE s.facility_id = $1 AND s.starts_at >= ($2::date)::timestamp AT TIME ZONE $4 AND s.starts_at < ($3::date + 1)::timestamp AT TIME ZONE $4
                       GROUP BY 1),
              bk AS (SELECT hour, count(*) FILTER (WHERE a.status <> 'cancelled')::int AS booked FROM a GROUP BY 1),
              gi AS (SELECT extract(hour FROM v.gate_in_at AT TIME ZONE $4)::int AS hour, count(*)::int AS gate_ins FROM truck_visits v
                      WHERE v.facility_id = $1 AND v.gate_in_at >= ($2::date)::timestamp AT TIME ZONE $4 AND v.gate_in_at < ($3::date + 1)::timestamp AT TIME ZONE $4
                      GROUP BY 1)
         SELECT h AS hour, COALESCE(cap.capacity, 0) AS capacity, COALESCE(bk.booked, 0) AS booked, COALESCE(gi.gate_ins, 0) AS gate_ins
           FROM generate_series(0, 23) h LEFT JOIN cap ON cap.hour = h LEFT JOIN bk ON bk.hour = h LEFT JOIN gi ON gi.hour = h
          WHERE COALESCE(cap.capacity, 0) + COALESCE(bk.booked, 0) + COALESCE(gi.gate_ins, 0) > 0
          ORDER BY h`,
        this.p(c),
      )
    ).rows;
    const days = Math.round((Date.parse(c.to) - Date.parse(c.from)) / 86400000) + 1;
    const body = rows.map((r) => ({
      hour: `${String(r.hour).padStart(2, '0')}:00`,
      capacity: r.capacity,
      booked: r.booked,
      occupancyPct: r.capacity ? Math.round((1000 * r.booked) / r.capacity) / 10 : null,
      gateIns: r.gate_ins,
      gateInsPerDay: Math.round((10 * r.gate_ins) / days) / 10,
    }));
    const peak = [...body].sort((a, b) => b.gateIns - a.gateIns)[0];
    return {
      label: 'hour',
      columns: [
        { key: 'hour', type: 'text' },
        { key: 'capacity', type: 'int' },
        { key: 'booked', type: 'int' },
        { key: 'occupancyPct', type: 'pct' },
        { key: 'gateIns', type: 'int' },
        { key: 'gateInsPerDay', type: 'num' },
      ],
      rows: body,
      totals: null,
      chart: ['booked', 'gateIns'],
      summary: [
        { key: 'gateIns', type: 'int', value: body.reduce((s, r) => s + r.gateIns, 0) },
        { key: 'peakHour', type: 'int', value: peak && peak.gateIns ? Number(peak.hour.slice(0, 2)) : null },
        { key: 'gateInsPerDay', type: 'num', value: Math.round((10 * body.reduce((s, r) => s + r.gateIns, 0)) / days) / 10 },
      ],
    };
  }

  /** Pátio de contêineres: estoque atual por situação, idade, e o que entrou e saiu no período. */
  private async yard(c: Ctx): Promise<Built> {
    const { body, total } = split(
      (
        await this.db.query(
          `SELECT status, grouping(status) = 1 AS total,
                  count(*) FILTER (WHERE departed_at IS NULL)::int AS in_yard,
                  round((avg(extract(epoch FROM now() - arrived_at)) FILTER (WHERE departed_at IS NULL) / 86400)::numeric, 1) AS age_days,
                  count(*) FILTER (WHERE departed_at IS NULL AND arrived_at < now() - interval '7 days')::int AS over7,
                  count(*) FILTER (WHERE arrived_at >= ($2::date)::timestamp AT TIME ZONE $4 AND arrived_at < ($3::date + 1)::timestamp AT TIME ZONE $4)::int AS arrived,
                  count(*) FILTER (WHERE departed_at >= ($2::date)::timestamp AT TIME ZONE $4 AND departed_at < ($3::date + 1)::timestamp AT TIME ZONE $4)::int AS departed,
                  round((avg(extract(epoch FROM departed_at - arrived_at))
                         FILTER (WHERE departed_at >= ($2::date)::timestamp AT TIME ZONE $4 AND departed_at < ($3::date + 1)::timestamp AT TIME ZONE $4) / 86400)::numeric, 1) AS dwell_days
             FROM yard_inventory WHERE facility_id = $1
            GROUP BY GROUPING SETS ((status), ()) ORDER BY total, in_yard DESC, status`,
          this.p(c),
        )
      ).rows,
    );
    const mk = (r: Record<string, any>): ReportRow => ({
      inYard: r.in_yard,
      ageDays: num(r.age_days),
      over7: r.over7,
      arrived: r.arrived,
      departed: r.departed,
      dwellDays: num(r.dwell_days),
    });
    return {
      label: 'status',
      columns: [
        { key: 'status', type: 'code' },
        { key: 'inYard', type: 'int' },
        { key: 'ageDays', type: 'days' },
        { key: 'over7', type: 'int' },
        { key: 'arrived', type: 'int' },
        { key: 'departed', type: 'int' },
        { key: 'dwellDays', type: 'days' },
      ],
      rows: body.map((r) => ({ status: r.status, ...mk(r) })),
      totals: total ? { status: null, ...mk(total) } : null,
      chart: ['inYard'],
      summary: total
        ? [
            { key: 'inYard', type: 'int', value: total.in_yard },
            { key: 'ageDays', type: 'days', value: num(total.age_days) },
            { key: 'over7', type: 'int', value: total.over7 },
            { key: 'dwellDays', type: 'days', value: num(total.dwell_days) },
          ]
        : [],
    };
  }

  /** Granéis: movimento de cada silo e tanque no período, e os caminhões atendidos. */
  private async bulk(c: Ctx): Promise<Built> {
    const range = `>= ($2::date)::timestamp AT TIME ZONE $4 AND %s < ($3::date + 1)::timestamp AT TIME ZONE $4`;
    const inRange = (col: string) => `${col} ${range.replace('%s', col)}`;
    const rows = (
      await this.db.query(
        `SELECT su.code AS unit, su.unit_type, COALESCE(p.name_i18n->>'pt-BR', p.name) AS product, sm.uom,
                COALESCE(sum(sm.quantity) FILTER (WHERE sm.movement_type = 'receipt'), 0) AS receipts,
                COALESCE(sum(sm.quantity) FILTER (WHERE sm.movement_type = 'dispatch'), 0) AS dispatches,
                COALESCE(sum(sm.quantity) FILTER (WHERE sm.movement_type = 'transfer_in'), 0) AS transfers_in,
                COALESCE(sum(sm.quantity) FILTER (WHERE sm.movement_type = 'transfer_out'), 0) AS transfers_out,
                COALESCE(sum(sm.quantity) FILTER (WHERE sm.movement_type = 'adjustment'), 0) AS adjustments,
                count(*)::int AS movements
           FROM stock_movements sm JOIN storage_units su ON su.id = sm.storage_unit_id LEFT JOIN products p ON p.id = sm.product_id
          WHERE sm.facility_id = $1 AND su.unit_type IN ('silo', 'loadout_bin', 'gravity_bin', 'tank') AND ${inRange('sm.occurred_at')}
          GROUP BY 1, 2, 3, 4 ORDER BY su.unit_type, su.code`,
        this.p(c),
      )
    ).rows;
    const trucks = (
      await this.db.query(
        `SELECT kind, count(*)::int AS n, COALESCE(sum(done_qty), 0) AS qty FROM truck_operations
          WHERE facility_id = $1 AND status = 'done' AND ${inRange('left_at')} GROUP BY kind`,
        this.p(c),
      )
    ).rows;
    const k = (kind: string) => trucks.find((t) => t.kind === kind);
    return {
      label: 'unit',
      columns: [
        { key: 'unit', type: 'text' },
        { key: 'unitType', type: 'code' },
        { key: 'product', type: 'text' },
        { key: 'uom', type: 'text' },
        { key: 'receipts', type: 'num' },
        { key: 'dispatches', type: 'num' },
        { key: 'transfersIn', type: 'num' },
        { key: 'transfersOut', type: 'num' },
        { key: 'adjustments', type: 'num' },
        { key: 'movements', type: 'int' },
      ],
      rows: rows.map((r) => ({
        unit: r.unit,
        unitType: r.unit_type,
        product: r.product,
        uom: r.uom === 'm3' ? 'm³' : r.uom,
        receipts: num(r.receipts),
        dispatches: num(r.dispatches),
        transfersIn: num(r.transfers_in),
        transfersOut: num(r.transfers_out),
        adjustments: num(r.adjustments),
        movements: r.movements,
      })),
      totals: null,
      chart: null,
      summary: [
        { key: 'dryTrucks', type: 'int', value: k('drybulk')?.n ?? 0 },
        { key: 'dryT', type: 'num', value: num(k('drybulk')?.qty ?? 0) },
        { key: 'liquidTrucks', type: 'int', value: k('liquid')?.n ?? 0 },
        { key: 'liquidM3', type: 'num', value: num(k('liquid')?.qty ?? 0) },
        { key: 'vehicleOps', type: 'int', value: k('vehicle')?.n ?? 0 },
      ],
    };
  }

  /** Ferrovia: composições do período (previstas, chegadas ou partidas nele). */
  private async rail(c: Ctx): Promise<Built> {
    const rows = (
      await this.db.query(
        `SELECT t.train_code, t.direction, t.status, t.scheduled_at, t.arrived_at, t.departed_at,
                (SELECT count(*) FROM train_wagons tw WHERE tw.train_id = t.id AND tw.status <> 'detached')::int AS wagons,
                (SELECT count(*) FROM train_wagons tw WHERE tw.train_id = t.id AND (tw.status = 'damaged' OR tw.detached_at IS NOT NULL))::int AS damaged,
                (SELECT COALESCE(sum(l.weight_kg), 0) / 1000 FROM train_wagons tw JOIN wagon_loads l ON l.train_wagon_id = tw.id AND l.status <> 'cancelled'
                  WHERE tw.train_id = t.id AND tw.status <> 'detached') AS cargo_t,
                CASE WHEN t.departed_at IS NOT NULL AND t.arrived_at IS NOT NULL THEN extract(epoch FROM t.departed_at - t.arrived_at) / 3600 END AS hours
           FROM trains t
          WHERE t.facility_id = $1 AND t.status <> 'cancelled'
            AND ((t.scheduled_at >= ($2::date)::timestamp AT TIME ZONE $4 AND t.scheduled_at < ($3::date + 1)::timestamp AT TIME ZONE $4)
              OR (t.departed_at >= ($2::date)::timestamp AT TIME ZONE $4 AND t.departed_at < ($3::date + 1)::timestamp AT TIME ZONE $4))
          ORDER BY t.scheduled_at, t.train_code`,
        this.p(c),
      )
    ).rows;
    const body = rows.map((r) => ({
      train: r.train_code,
      direction: r.direction,
      status: r.status,
      scheduledAt: iso(r.scheduled_at),
      arrivedAt: iso(r.arrived_at),
      departedAt: iso(r.departed_at),
      wagons: r.wagons,
      cargoT: Math.round(Number(r.cargo_t) * 10) / 10,
      hours: r.hours === null ? null : Math.round(Number(r.hours) * 10) / 10,
      damaged: r.damaged,
    }));
    const sum = (k: 'wagons' | 'cargoT' | 'damaged', dir?: string) => body.filter((r) => !dir || r.direction === dir).reduce((s, r) => s + Number(r[k]), 0);
    return {
      label: 'train',
      columns: [
        { key: 'train', type: 'text' },
        { key: 'direction', type: 'code' },
        { key: 'status', type: 'code' },
        { key: 'scheduledAt', type: 'datetime' },
        { key: 'arrivedAt', type: 'datetime' },
        { key: 'departedAt', type: 'datetime' },
        { key: 'wagons', type: 'int' },
        { key: 'cargoT', type: 'num' },
        { key: 'hours', type: 'hours' },
        { key: 'damaged', type: 'int' },
      ],
      rows: body,
      totals: body.length
        ? { train: null, direction: null, status: null, scheduledAt: null, arrivedAt: null, departedAt: null, wagons: sum('wagons'), cargoT: Math.round(sum('cargoT') * 10) / 10, hours: null, damaged: sum('damaged') }
        : null,
      chart: null,
      summary: [
        { key: 'trains', type: 'int', value: body.length },
        { key: 'cargoOut', type: 'num', value: Math.round(sum('cargoT', 'outbound') * 10) / 10 },
        { key: 'cargoIn', type: 'num', value: Math.round(sum('cargoT', 'inbound') * 10) / 10 },
        { key: 'damaged', type: 'int', value: sum('damaged') },
      ],
    };
  }
}

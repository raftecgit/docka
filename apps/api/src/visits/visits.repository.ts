import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  GATE_KINDS,
  LINE_WINDOW_FIELDS,
  TAB_PHASES,
  VISIT_TABS,
  VISIT_TIME_FIELDS,
  VISIT_WINDOW_FIELDS,
  toColumn,
  type BerthConflict,
  type BerthPlan,
  type Berthing,
  type GateStatus,
  type HistoryEntry,
  type VisitDetail,
  type VisitListItem,
  type VisitLine,
  type VisitPhase,
  type VisitTab,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { auditHistory, FOLD, foldJs } from '../common/audit-history';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const TIME_FIELDS = [...Object.values(VISIT_TIME_FIELDS).flat(), ...VISIT_WINDOW_FIELDS] as string[];
const DOC_FIELDS = ['importManifestNbr', 'importManifestDate', 'exportManifestNbr', 'exportManifestDate', 'inCustomsVoyage', 'outCustomsVoyage', 'inCaptain', 'outCaptain'];
const LINE_FIELDS = ['lineCompanyId', 'inVoyage', 'outVoyage', ...LINE_WINDOW_FIELDS] as string[];
const BERTH_FIELDS = ['quayAreaId', 'sequence', 'sideTo', 'bollardFore', 'bollardAft', 'foreOffsetM', 'aftOffsetM', 'berthEta', 'berthEtd', 'berthAta', 'berthAtd', 'berthExitAt'];

/** Início e fim "valendo" de uma visita: o real quando já aconteceu, senão o previsto. */
const START = `COALESCE(v.ata, v.etb, v.eta)`;
const END = `COALESCE(v.atd, v.etd, COALESCE(v.ata, v.etb, v.eta) + interval '1 day')`;

const BASE = `
  SELECT v.*, f.code AS facility_code, s.name AS vessel_name, s.imo_number, s.loa_m,
         COALESCE(c.trade_name, c.legal_name) AS shipping_line_name,
         COALESCE(sv.code, v.service_code_legacy) AS service_code,
         (SELECT q.code FROM vessel_berthings b JOIN facility_areas q ON q.id = b.quay_area_id
           WHERE b.vessel_visit_id = v.id ORDER BY b.sequence DESC LIMIT 1) AS quay,
         (SELECT count(*) FROM vessel_visit_lines l WHERE l.vessel_visit_id = v.id)::int AS line_count
    FROM vessel_visits v
    JOIN facilities f ON f.id = v.facility_id
    JOIN vessels s ON s.id = v.vessel_id
    LEFT JOIN companies c ON c.id = v.shipping_line_id
    LEFT JOIN shipping_services sv ON sv.id = v.service_id`;

function toItem(r: Record<string, any>): VisitListItem {
  return {
    id: r.id,
    visitRef: r.visit_ref,
    facilityId: r.facility_id,
    facilityCode: r.facility_code,
    vesselId: r.vessel_id,
    vesselName: r.vessel_name,
    imoNumber: r.imo_number,
    classification: r.classification,
    phase: r.phase,
    isLocked: r.is_locked,
    shippingLineName: r.shipping_line_name,
    serviceCode: r.service_code,
    voyageIn: r.voyage_in,
    voyageOut: r.voyage_out,
    eta: iso(r.eta),
    etb: iso(r.etb),
    etd: iso(r.etd),
    ata: iso(r.ata),
    atd: iso(r.atd),
    beginReceiveAt: iso(r.begin_receive_at),
    dryCutoffAt: iso(r.dry_cutoff_at),
    quay: r.quay,
    lineCount: r.line_count,
  };
}

export class VisitsRepository {
  constructor(private readonly db: PoolClient) {}

  async list(o: { q: string; tab: VisitTab; facilityId: string | null; from: string | null; to: string | null; page: number; pageSize: number }) {
    const params: unknown[] = [];
    const conds: string[] = [];
    if (o.facilityId) {
      params.push(o.facilityId);
      conds.push(`v.facility_id = $${params.length}`);
    }
    if (o.from) {
      params.push(o.from);
      conds.push(`(${START} IS NULL OR ${END} >= $${params.length}::timestamptz)`);
    }
    if (o.to) {
      params.push(o.to);
      conds.push(`(${START} IS NULL OR ${START} <= $${params.length}::timestamptz)`);
    }
    if (o.q) {
      params.push(`%${foldJs(o.q)}%`);
      const p = `$${params.length}`;
      conds.push(`(${FOLD('v.visit_ref')} LIKE ${p} OR ${FOLD('s.name')} LIKE ${p} OR coalesce(s.imo_number, '') LIKE ${p}
                  OR ${FOLD("coalesce(v.voyage_in, '') || ' ' || v.voyage_out")} LIKE ${p})`);
    }
    const where = conds.length ? conds.join(' AND ') : 'true';
    const from = `FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id WHERE ${where}`;
    const sel = VISIT_TABS.map((t) =>
      TAB_PHASES[t] ? `count(*) FILTER (WHERE v.phase IN (${TAB_PHASES[t]!.map((p) => `'${p}'`).join(',')}))::int AS "${t}"` : `count(*)::int AS "${t}"`,
    );
    const counts = (await this.db.query(`SELECT ${sel.join(', ')} ${from}`, params)).rows[0];
    const tabSql = TAB_PHASES[o.tab] ? `v.phase IN (${TAB_PHASES[o.tab]!.map((p) => `'${p}'`).join(',')})` : 'true';
    const rows = await this.db.query(
      `${BASE} WHERE ${where} AND ${tabSql}
       ORDER BY ${START} NULLS LAST, v.visit_ref
       LIMIT ${o.pageSize} OFFSET ${(o.page - 1) * o.pageSize}`,
      params,
    );
    return { items: rows.rows.map(toItem), total: counts[o.tab], counts };
  }

  async row(id: string) {
    const r = await this.db.query(`${BASE} WHERE v.id = $1`, [id]);
    return r.rows[0] as Record<string, any> | undefined;
  }

  async find(id: string): Promise<VisitDetail | null> {
    const r = await this.row(id);
    if (!r) return null;
    const times: Record<string, string | null> = {};
    for (const f of TIME_FIELDS) times[f] = iso(r[toColumn(f)]);
    const docs: Record<string, string | null> = {};
    for (const f of DOC_FIELDS) docs[f] = r[toColumn(f)] ?? null;
    const lines = await this.lines(id);
    return {
      ...toItem(r),
      shippingLineId: r.shipping_line_id,
      serviceId: r.service_id,
      inCallNumber: r.in_call_number,
      outCallNumber: r.out_call_number,
      nextFacilityId: r.next_facility_id,
      lockReason: r.lock_reason,
      commonCarrier: r.common_carrier,
      drayOff: r.dray_off,
      noClientAccess: r.no_client_access,
      tosRef: r.tos_ref,
      times,
      firstFreeDay: r.first_free_day,
      docs,
      notes: r.notes,
      phaseChangedAt: iso(r.phase_changed_at)!,
      createdAt: iso(r.created_at)!,
      lines,
      berthings: await this.berthings(id),
      gate: await this.gate(id, r, lines),
      conflicts: await this.conflicts(id),
      bookingCount: (await this.db.query(`SELECT count(*)::int AS n FROM bookings WHERE vessel_visit_id = $1`, [id])).rows[0].n,
    };
  }

  /* ---------------- referências: precisam ser do cliente (a FK do banco não confere) ---------------- */

  async checkRefs(d: Record<string, unknown>, facilityId: string) {
    const fields: Record<string, string> = {};
    const one = async (field: string, sql: string, params: unknown[]) => {
      if (!d[field]) return;
      if (!(await this.db.query(sql, params)).rowCount) fields[field] = 'catalog.invalidRef';
    };
    await one('vesselId', `SELECT 1 FROM vessels WHERE id = $1`, [d.vesselId]);
    await one('shippingLineId', `SELECT 1 FROM companies WHERE id = $1 AND company_type = 'shipping_line'`, [d.shippingLineId]);
    await one('serviceId', `SELECT 1 FROM shipping_services WHERE id = $1`, [d.serviceId]);
    await one('nextFacilityId', `SELECT 1 FROM facilities WHERE id = $1 AND id <> $2`, [d.nextFacilityId, facilityId]);
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
  }

  async create(d: Record<string, unknown>, userId: string | null): Promise<string> {
    const fac = await this.db.query(`SELECT 1 FROM facilities WHERE id = $1`, [d.facilityId]);
    if (!fac.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
    await this.checkRefs(d, String(d.facilityId));
    const cols = ['tenant_id', 'created_by'];
    const ph = [`NULLIF(current_setting('app.tenant_id', true), '')::uuid`, '$1'];
    const vals: unknown[] = [userId];
    for (const [k, v] of Object.entries(d)) {
      if (v === undefined) continue;
      vals.push(v);
      cols.push(toColumn(k));
      ph.push(`$${vals.length}`);
    }
    const r = await this.guard(() => this.db.query(`INSERT INTO vessel_visits (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, vals));
    return r.rows[0].id;
  }

  async update(id: string, facilityId: string, d: Record<string, unknown>) {
    await this.checkRefs(d, facilityId);
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, v] of Object.entries(d)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${toColumn(k)} = $${vals.length}`);
    }
    if (sets.length) await this.guard(() => this.db.query(`UPDATE vessel_visits SET ${sets.join(', ')} WHERE id = $1`, vals));
  }

  /** Troca de fase. Marca o horário real correspondente se ainda não estiver preenchido. */
  async setPhase(id: string, phase: VisitPhase) {
    const stamp: Partial<Record<VisitPhase, string>> = { arrived: 'ata', working: 'start_work_at', complete: 'end_work_at', departed: 'atd' };
    const col = stamp[phase];
    await this.db.query(
      `UPDATE vessel_visits SET phase = $2, phase_changed_at = now()${col ? `, ${col} = COALESCE(${col}, now())` : ''} WHERE id = $1`,
      [id, phase],
    );
  }

  async setLock(id: string, locked: boolean, reason: string | null) {
    await this.db.query(`UPDATE vessel_visits SET is_locked = $2, lock_reason = $3 WHERE id = $1`, [id, locked, locked ? reason : null]);
  }

  /* ---------------- armadores ---------------- */

  async lines(visitId: string): Promise<VisitLine[]> {
    const r = await this.db.query(
      `SELECT l.*, COALESCE(c.trade_name, c.legal_name) AS line_name
         FROM vessel_visit_lines l JOIN companies c ON c.id = l.line_company_id
        WHERE l.vessel_visit_id = $1 ORDER BY 2`,
      [visitId],
    );
    return r.rows.map((l) => ({
      id: l.id,
      lineCompanyId: l.line_company_id,
      lineName: l.line_name,
      inVoyage: l.in_voyage,
      outVoyage: l.out_voyage,
      beginReceiveAt: iso(l.begin_receive_at),
      emptyPickupAt: iso(l.empty_pickup_at),
      dryCutoffAt: iso(l.dry_cutoff_at),
      reeferCutoffAt: iso(l.reefer_cutoff_at),
      hazardCutoffAt: iso(l.hazard_cutoff_at),
    }));
  }

  async setLines(visitId: string, lines: Record<string, unknown>[]) {
    const ids = lines.map((l) => l.lineCompanyId as string);
    if (new Set(ids).size !== ids.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { lines: 'visits.errors.lineTwice' });
    if (ids.length) {
      const ok = await this.db.query(`SELECT count(*)::int AS n FROM companies WHERE id = ANY($1::uuid[]) AND company_type = 'shipping_line'`, [ids]);
      if (ok.rows[0].n !== ids.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { lines: 'catalog.invalidRef' });
    }
    await this.db.query(`DELETE FROM vessel_visit_lines WHERE vessel_visit_id = $1 AND NOT (line_company_id = ANY($2::uuid[]))`, [visitId, ids]);
    for (const l of lines) {
      const cols = LINE_FIELDS.map(toColumn);
      const vals = LINE_FIELDS.map((f) => l[f] ?? null);
      await this.db.query(
        `INSERT INTO vessel_visit_lines (tenant_id, vessel_visit_id, ${cols.join(', ')})
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})
         ON CONFLICT (vessel_visit_id, line_company_id) DO UPDATE SET
           ${cols.filter((c) => c !== 'line_company_id').map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
        [visitId, ...vals],
      );
    }
  }

  /* ---------------- atracações ---------------- */

  async berthings(visitId: string): Promise<Berthing[]> {
    const r = await this.db.query(
      `SELECT b.*, q.code AS quay_code, q.name AS quay_name
         FROM vessel_berthings b JOIN facility_areas q ON q.id = b.quay_area_id
        WHERE b.vessel_visit_id = $1 ORDER BY b.sequence`,
      [visitId],
    );
    return r.rows.map((b) => ({
      id: b.id,
      quayAreaId: b.quay_area_id,
      quayCode: b.quay_code,
      quayName: b.quay_name,
      sequence: b.sequence,
      sideTo: b.side_to,
      bollardFore: b.bollard_fore,
      bollardAft: b.bollard_aft,
      foreOffsetM: b.fore_offset_m === null ? null : Number(b.fore_offset_m),
      aftOffsetM: b.aft_offset_m === null ? null : Number(b.aft_offset_m),
      berthEta: iso(b.berth_eta),
      berthEtd: iso(b.berth_etd),
      berthAta: iso(b.berth_ata),
      berthAtd: iso(b.berth_atd),
      berthExitAt: iso(b.berth_exit_at),
    }));
  }

  async setBerthings(visitId: string, facilityId: string, list: Record<string, unknown>[]) {
    const quays = [...new Set(list.map((b) => b.quayAreaId as string))];
    if (quays.length) {
      const ok = await this.db.query(
        `SELECT count(*)::int AS n FROM facility_areas WHERE id = ANY($1::uuid[]) AND area_type = 'quay' AND facility_id = $2`,
        [quays, facilityId],
      );
      if (ok.rows[0].n !== quays.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { berthings: 'visits.errors.quay' });
    }
    const seqs = list.map((b) => b.sequence as number);
    await this.db.query(`DELETE FROM vessel_berthings WHERE vessel_visit_id = $1 AND NOT (sequence = ANY($2::int[]))`, [visitId, seqs]);
    for (const b of list) {
      const cols = BERTH_FIELDS.map(toColumn);
      const vals = BERTH_FIELDS.map((f) => b[f] ?? null);
      await this.guard(() =>
        this.db.query(
          `INSERT INTO vessel_berthings (tenant_id, vessel_visit_id, ${cols.join(', ')})
           VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})
           ON CONFLICT (vessel_visit_id, sequence) DO UPDATE SET
             ${cols.filter((c) => c !== 'sequence').map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
          [visitId, ...vals],
        ),
      );
    }
  }

  /** Outras visitas no mesmo cais, com horários e cabeços que se sobrepõem. */
  async conflicts(visitId: string): Promise<BerthConflict[]> {
    const r = await this.db.query(
      `WITH b AS (
         SELECT b.*, COALESCE(b.berth_ata, b.berth_eta) AS t0,
                COALESCE(b.berth_atd, b.berth_etd, COALESCE(b.berth_ata, b.berth_eta) + interval '12 hours') AS t1
           FROM vessel_berthings b JOIN vessel_visits v ON v.id = b.vessel_visit_id
          WHERE v.phase NOT IN ('canceled', 'archived'))
       SELECT mine.sequence, o.vessel_visit_id AS other_id, ov.visit_ref, s.name AS vessel_name, q.code AS quay_code,
              GREATEST(mine.t0, o.t0) AS from_at, LEAST(mine.t1, o.t1) AS to_at
         FROM b mine
         JOIN b o ON o.quay_area_id = mine.quay_area_id AND o.vessel_visit_id <> mine.vessel_visit_id
                 AND o.t0 < mine.t1 AND mine.t0 < o.t1
                 AND (mine.bollard_fore IS NULL OR mine.bollard_aft IS NULL OR o.bollard_fore IS NULL OR o.bollard_aft IS NULL
                      OR int4range(LEAST(mine.bollard_fore, mine.bollard_aft), GREATEST(mine.bollard_fore, mine.bollard_aft), '[]')
                         && int4range(LEAST(o.bollard_fore, o.bollard_aft), GREATEST(o.bollard_fore, o.bollard_aft), '[]'))
         JOIN vessel_visits ov ON ov.id = o.vessel_visit_id
         JOIN vessels s ON s.id = ov.vessel_id
         JOIN facility_areas q ON q.id = mine.quay_area_id
        WHERE mine.vessel_visit_id = $1 AND mine.t0 IS NOT NULL
        ORDER BY 1, 6`,
      [visitId],
    );
    return r.rows.map((c) => ({
      sequence: c.sequence,
      otherVisitId: c.other_id,
      otherVisitRef: c.visit_ref,
      otherVesselName: c.vessel_name,
      quayCode: c.quay_code,
      from: iso(c.from_at)!,
      to: iso(c.to_at)!,
    }));
  }

  /** Janelas valendo e situação do gate agora, para cada armador (ou para a visita, se não houver armadores). */
  private async gate(visitId: string, r: Record<string, any>, lines: VisitLine[]): Promise<GateStatus[]> {
    const targets = lines.length
      ? lines.map((l) => ({ id: l.lineCompanyId, name: l.lineName }))
      : [{ id: r.shipping_line_id as string | null, name: (r.shipping_line_name as string | null) ?? '—' }];
    const out: GateStatus[] = [];
    for (const t of targets) {
      const w = (await this.db.query(`SELECT * FROM vessel_visit_windows($1, $2)`, [visitId, t.id])).rows[0];
      const checks = {} as GateStatus['checks'];
      for (const k of GATE_KINDS) {
        checks[k] = (await this.db.query(`SELECT vessel_gate_check($1, $2, $3) AS r`, [visitId, t.id, k])).rows[0].r;
      }
      out.push({
        lineCompanyId: t.id,
        lineName: t.name,
        windows: {
          beginReceiveAt: iso(w.begin_receive_at),
          emptyPickupAt: iso(w.empty_pickup_at),
          dryCutoffAt: iso(w.dry_cutoff_at),
          reeferCutoffAt: iso(w.reefer_cutoff_at),
          hazardCutoffAt: iso(w.hazard_cutoff_at),
          beginDeliveryAt: iso(w.begin_delivery_at),
        },
        checks,
      });
    }
    return out;
  }

  async berthPlan(facilityId: string, from: string, to: string): Promise<BerthPlan> {
    const quays = await this.db.query(
      `SELECT id, code, name, length_m, bollard_first, bollard_last FROM facility_areas
        WHERE facility_id = $1 AND area_type = 'quay' AND active ORDER BY code`,
      [facilityId],
    );
    const bars = await this.db.query(
      `SELECT b.id, b.vessel_visit_id, v.visit_ref, s.name AS vessel_name, s.loa_m, v.phase, b.quay_area_id, b.sequence,
              b.bollard_fore, b.bollard_aft, (b.berth_ata IS NOT NULL) AS actual,
              COALESCE(b.berth_ata, b.berth_eta) AS t0,
              COALESCE(b.berth_atd, b.berth_etd, COALESCE(b.berth_ata, b.berth_eta) + interval '12 hours') AS t1
         FROM vessel_berthings b
         JOIN vessel_visits v ON v.id = b.vessel_visit_id
         JOIN vessels s ON s.id = v.vessel_id
        WHERE v.facility_id = $1 AND v.phase NOT IN ('canceled', 'archived')
          AND COALESCE(b.berth_ata, b.berth_eta) IS NOT NULL
          AND COALESCE(b.berth_ata, b.berth_eta) < $3::timestamptz
          AND COALESCE(b.berth_atd, b.berth_etd, COALESCE(b.berth_ata, b.berth_eta) + interval '12 hours') > $2::timestamptz
        ORDER BY t0`,
      [facilityId, from, to],
    );
    return {
      quays: quays.rows.map((q) => ({
        id: q.id,
        code: q.code,
        name: q.name,
        lengthM: q.length_m === null ? null : Number(q.length_m),
        bollardFirst: q.bollard_first,
        bollardLast: q.bollard_last,
      })),
      bars: bars.rows.map((b) => ({
        berthingId: b.id,
        visitId: b.vessel_visit_id,
        visitRef: b.visit_ref,
        vesselName: b.vessel_name,
        phase: b.phase,
        quayAreaId: b.quay_area_id,
        sequence: b.sequence,
        bollardFore: b.bollard_fore,
        bollardAft: b.bollard_aft,
        from: iso(b.t0)!,
        to: iso(b.t1)!,
        actual: b.actual,
        loaM: b.loa_m === null ? null : Number(b.loa_m),
      })),
    };
  }

  history(visitId: string): Promise<HistoryEntry[]> {
    const columns: Record<string, string> = {};
    for (const f of [...TIME_FIELDS, ...DOC_FIELDS, ...LINE_FIELDS, ...BERTH_FIELDS,
      'visitRef', 'vesselId', 'classification', 'shippingLineId', 'serviceId', 'voyageIn', 'voyageOut', 'inCallNumber', 'outCallNumber',
      'nextFacilityId', 'isLocked', 'lockReason', 'commonCarrier', 'drayOff', 'noClientAccess', 'tosRef', 'firstFreeDay', 'notes', 'phase']) {
      columns[toColumn(f)] = f;
    }
    return auditHistory(
      this.db,
      visitId,
      [
        { table: 'vessel_visits', entity: 'visit', match: 'a.entity_id = $1' },
        { table: 'vessel_visit_lines', entity: 'line', match: `$1 IN (a.after_data->>'vessel_visit_id', a.before_data->>'vessel_visit_id')` },
        { table: 'vessel_berthings', entity: 'berthing', match: `$1 IN (a.after_data->>'vessel_visit_id', a.before_data->>'vessel_visit_id')` },
      ],
      columns,
    );
  }

  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e: any) {
      if (e?.code === '23505') {
        if (e.constraint === 'ux_vessel_visits_ref') throw new AppError('visits.errors.duplicateRef', HttpStatus.CONFLICT, { visitRef: 'visits.errors.duplicateRef' });
        if (e.constraint?.includes('voyage_out')) throw new AppError('visits.errors.duplicateVoyage', HttpStatus.CONFLICT, { voyageOut: 'visits.errors.duplicateVoyage' });
        throw new AppError('errors.validation', HttpStatus.CONFLICT);
      }
      if (e?.code === '23514') throw new AppError('visits.errors.order', HttpStatus.BAD_REQUEST);
      throw e;
    }
  }
}

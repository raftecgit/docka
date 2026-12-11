import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { VEHICLE_HOLD_TYPES, type HoldListQuery, type HoldPanel, type HoldResolveResult, type HoldRow, type VehicleHoldType } from '@docka/shared';
import { AppError } from '../common/errors';
import { RoroRepository } from './roro.repository';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const PAGE = 100;
const LIVE = `('delivered','loaded_on_vessel','cancelled')`;

export class HoldsRepository {
  readonly roro: RoroRepository;
  constructor(
    private readonly db: PoolClient,
    permissions: string[],
  ) {
    this.roro = new RoroRepository(db, permissions);
  }

  private where(q: Omit<HoldListQuery, 'page'>) {
    const vals: unknown[] = [q.facilityId];
    const add = (v: unknown) => (vals.push(v), `$${vals.length}`);
    const w = [`v.facility_id = $1`];
    if (q.status === 'active') w.push(`h.released_at IS NULL`);
    if (q.status === 'released') w.push(`h.released_at IS NOT NULL`);
    if (q.type) w.push(`h.hold_type = ${add(q.type)}`);
    if (q.visitId) w.push(`v.vessel_visit_id = ${add(q.visitId)}::uuid`);
    if (q.flow) w.push(`v.flow = ${add(q.flow)}`);
    if (q.q) {
      const p = add(q.q.toUpperCase().replace(/[\s.\-_]/g, ''));
      const raw = add(q.q.trim().toUpperCase());
      w.push(`(right(v.vin, length(${p})) = ${p} OR upper(v.bl_booking) = ${raw} OR upper(h.release_doc_number) = ${raw})`);
    }
    return { vals, sql: w.join(' AND ') };
  }
  private readonly from = `FROM vehicle_holds h JOIN cargo_vehicles v ON v.id = h.vehicle_id
      LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
      LEFT JOIN users ua ON ua.id = h.applied_by LEFT JOIN users ur ON ur.id = h.released_by`;
  private readonly cols = `h.*, v.vin, v.brand, v.model, v.bl_booking, v.flow, v.status AS vehicle_status,
      vs.name || COALESCE(' · ' || CASE WHEN v.flow = 'import' THEN vv.voyage_in ELSE vv.voyage_out END, '') AS vessel,
      ua.name AS applied_name, ur.name AS released_name`;
  private rowOf(x: any): HoldRow {
    return {
      id: x.id, vehicleId: x.vehicle_id, vin: x.vin, make: x.brand, model: x.model, bl: x.bl_booking, flow: x.flow, vehicleStatus: x.vehicle_status, vessel: x.vessel,
      type: x.hold_type, reason: x.reason, source: x.source, appliedAt: iso(x.applied_at)!, appliedBy: x.applied_name, releasedAt: iso(x.released_at),
      releasedBy: x.released_name, docType: x.release_doc_type, docNumber: x.release_doc_number, notes: x.release_notes,
    };
  }

  /** Painel: bloqueios filtrados (ativos primeiro, mais antigos primeiro) e o resumo por tipo do terminal inteiro. */
  async list(q: HoldListQuery): Promise<HoldPanel> {
    await this.roro.facility(q.facilityId);
    const w = this.where(q);
    const total = (await this.db.query(`SELECT count(*)::int n ${this.from} WHERE ${w.sql}`, w.vals)).rows[0].n;
    const rows = await this.db.query(
      `SELECT ${this.cols} ${this.from} WHERE ${w.sql} ORDER BY h.released_at IS NULL DESC, CASE WHEN h.released_at IS NULL THEN h.applied_at END, h.released_at DESC NULLS LAST, v.vin
        LIMIT ${PAGE} OFFSET ${(q.page - 1) * PAGE}`,
      w.vals,
    );
    const s = await this.db.query(
      `SELECT h.hold_type, count(*) FILTER (WHERE h.released_at IS NULL)::int AS active, min(h.applied_at) FILTER (WHERE h.released_at IS NULL) AS oldest,
              count(*) FILTER (WHERE h.applied_at >= date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')::int AS applied_today,
              count(*) FILTER (WHERE h.released_at >= date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')::int AS released_today
         FROM vehicle_holds h JOIN cargo_vehicles v ON v.id = h.vehicle_id WHERE v.facility_id = $1 GROUP BY 1`,
      [q.facilityId],
    );
    const by = new Map(s.rows.map((r) => [r.hold_type, r]));
    return {
      total,
      rows: rows.rows.map((x) => this.rowOf(x)),
      summary: VEHICLE_HOLD_TYPES.map((t) => {
        const r = by.get(t);
        return { type: t, active: r?.active ?? 0, oldestAt: iso(r?.oldest), appliedToday: r?.applied_today ?? 0, releasedToday: r?.released_today ?? 0 };
      }),
    };
  }
  async exportRows(q: Omit<HoldListQuery, 'page'>) {
    await this.roro.facility(q.facilityId);
    const w = this.where(q);
    return (await this.db.query(`SELECT ${this.cols} ${this.from} WHERE ${w.sql} ORDER BY h.released_at IS NULL DESC, h.applied_at LIMIT 20000`, w.vals)).rows.map((x) => this.rowOf(x));
  }

  /** Lista colada (VINs, últimos dígitos ou BL/booking, um por linha ou separados por vírgula) → veículos do terminal. */
  async resolve(facilityId: string, text: string): Promise<HoldResolveResult> {
    await this.roro.facility(facilityId);
    const tokens = [...new Set(text.split(/[\s,;]+/).map((t) => t.trim().toUpperCase()).filter(Boolean))].slice(0, 1000);
    const found = new Map<string, HoldResolveResult['found'][number]>();
    const notFound: string[] = [];
    const pick = (x: any, by: string) =>
      found.has(x.id) || found.set(x.id, { id: x.id, vin: x.vin, bl: x.bl_booking, make: x.brand, model: x.model, status: x.status, holds: x.holds, by });
    for (const tok of tokens) {
      const clean = tok.replace(/[.\-_]/g, '');
      const r = (
        await this.db.query(
          `SELECT v.id, v.vin, v.bl_booking, v.brand, v.model, v.status,
                  ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY 1) AS holds,
                  CASE WHEN v.vin = $2 THEN 'vin' WHEN upper(v.bl_booking) = $3 THEN 'bl' ELSE 'tail' END AS by
             FROM cargo_vehicles v
            WHERE v.facility_id = $1 AND v.status NOT IN ${LIVE}
              AND (v.vin = $2 OR upper(v.bl_booking) = $3 OR (length($2) BETWEEN 6 AND 16 AND right(v.vin, length($2)) = $2))
            ORDER BY v.vin LIMIT 501`,
          [facilityId, clean, tok],
        )
      ).rows;
      const exact = r.filter((x) => x.by !== 'tail');
      if (exact.length) exact.forEach((x) => pick(x, x.by));
      else if (r.length === 1) pick(r[0], 'tail');
      else notFound.push(tok); // nenhum, ou últimos dígitos que batem em mais de um veículo
    }
    return { found: [...found.values()], notFound };
  }

  /** Cada item numa savepoint: o que falha não desfaz os outros. */
  private async each<T>(items: T[], label: (x: T) => Promise<string>, work: (x: T) => Promise<void>, msg: (e: unknown) => string) {
    const ok: { id: string; vin: string }[] = [];
    const failed: { vin: string; message: string }[] = [];
    for (const it of items) {
      const vin = await label(it);
      await this.db.query('SAVEPOINT bulk_item');
      try {
        await work(it);
        await this.db.query('RELEASE SAVEPOINT bulk_item');
        ok.push({ id: String(it), vin });
      } catch (e) {
        await this.db.query('ROLLBACK TO SAVEPOINT bulk_item');
        if (!(e instanceof AppError)) throw e;
        failed.push({ vin, message: msg(e) });
      }
    }
    return { ok, failed };
  }
  async bulkApply(facilityId: string, ids: string[], type: VehicleHoldType, reason: string, msg: (e: unknown) => string) {
    await this.roro.facility(facilityId);
    const vins = new Map(
      (await this.db.query(`SELECT id, vin FROM cargo_vehicles WHERE id = ANY ($1) AND facility_id = $2`, [ids, facilityId])).rows.map((r) => [r.id, r.vin]),
    );
    if (vins.size !== new Set(ids).size) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vehicleIds: 'catalog.invalidRef' });
    return this.each([...new Set(ids)], async (id) => vins.get(id)!, (id) => this.roro.applyHold(id, type, reason).then(() => undefined), msg);
  }
  async bulkRelease(facilityId: string, ids: string[], docType: string | null, docNumber: string | null, notes: string | null, msg: (e: unknown) => string) {
    await this.roro.facility(facilityId);
    const vins = new Map(
      (
        await this.db.query(`SELECT h.id, v.vin FROM vehicle_holds h JOIN cargo_vehicles v ON v.id = h.vehicle_id WHERE h.id = ANY ($1) AND v.facility_id = $2`, [ids, facilityId])
      ).rows.map((r) => [r.id, r.vin]),
    );
    if (vins.size !== new Set(ids).size) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { holdIds: 'catalog.invalidRef' });
    return this.each([...new Set(ids)], async (id) => vins.get(id)!, (id) => this.roro.releaseHold(id, docType, docNumber, notes).then(() => undefined), msg);
  }
}

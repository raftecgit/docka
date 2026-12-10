import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  VEHICLE_FIELDS_AFTER_ARRIVAL,
  csvTable,
  isVinCheckDigitValid,
  manifestRows,
  roroVehicleSchema,
  unitTypeOf,
  yesNo,
  type ManifestImportResult,
  type ManifestInput,
  type ManifestLineResult,
  type ManifestRow,
  type RoroManifest,
  type RoroManifestRow,
  type RoroVehicleInput,
  type RoroVehicleUpdate,
  type ShortShippedRow,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { readXlsx, XlsxError } from '../common/xlsx';
import { RoroRepository } from './roro.repository';

export const manifestNotFound = () => new AppError('roro.manifest.errors.notFound', HttpStatus.NOT_FOUND);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const fileError = (code: string) => new AppError(code, HttpStatus.BAD_REQUEST, { file: code });

/** Campo do veículo ↔ coluna da tabela (para comparar o arquivo com o que já está avisado). */
const COLS: Record<keyof RoroVehicleUpdate, string> = {
  make: 'brand', model: 'model', color: 'color', plate: 'plate', isUsed: 'is_used', unitType: 'unit_type', lengthM: 'length_m', widthM: 'width_m',
  heightM: 'height_m', weightKg: 'weight_t', vesselVisitId: 'vessel_visit_id', pol: 'pol_unlocode', via: 'via_unlocode', pod: 'pod_unlocode',
  blBooking: 'bl_booking', consigneeId: 'consignee_company_id', shipperId: 'shipper_company_id', lineId: 'shipping_line_id', freeDays: 'free_days',
  keyTag: 'key_tag', keyLocation: 'key_location', keyCount: 'key_count', noKey: 'no_key',
};
/** Campos que o manifesto traz (os demais, como a chave física, são do pátio). */
const FROM_FILE: (keyof RoroVehicleUpdate)[] = [
  'make', 'model', 'color', 'plate', 'isUsed', 'unitType', 'lengthM', 'widthM', 'heightM', 'weightKg', 'pol', 'via', 'pod', 'blBooking', 'consigneeId', 'shipperId', 'freeDays', 'keyTag',
];
const same = (a: unknown, b: unknown) => {
  if (a == null || a === '') return b == null || b === '';
  if (b == null || b === '') return false;
  if (typeof a === 'number' || typeof b === 'number') return Math.abs(Number(a) - Number(b)) < 1e-6;
  return String(a) === String(b);
};

export class ManifestRepository {
  private readonly roro: RoroRepository;
  constructor(
    private readonly db: PoolClient,
    permissions: string[],
  ) {
    this.roro = new RoroRepository(db, permissions);
  }

  private counts = `count(v.id)::int AS total,
      count(v.id) FILTER (WHERE v.status = 'expected' AND v.short_shipped_at IS NULL)::int AS advised,
      count(v.id) FILTER (WHERE v.status NOT IN ('expected','cancelled'))::int AS arrived,
      count(v.id) FILTER (WHERE v.status = 'expected' AND v.short_shipped_at IS NOT NULL)::int AS short,
      count(v.id) FILTER (WHERE v.status = 'cancelled')::int AS cancelled`;
  private row(r: any): RoroManifestRow {
    return {
      id: r.id, reference: r.reference, vessel: r.vessel, visitRef: r.visit_ref, direction: r.direction, line: r.line, status: r.status,
      expectedAt: iso(r.expected_at), createdAt: iso(r.created_at)!, closedAt: iso(r.closed_at), total: r.total, advised: r.advised, arrived: r.arrived,
      shortShipped: r.short, cancelled: r.cancelled,
    };
  }

  async list(facilityId: string, status?: string, visitId?: string): Promise<RoroManifestRow[]> {
    await this.roro.facility(facilityId);
    const r = await this.db.query(
      `SELECT m.*, vs.name || ' · ' || COALESCE(vv.voyage_in, vv.voyage_out, '') AS vessel, vv.visit_ref, COALESCE(l.trade_name, l.legal_name) AS line, ${this.counts}
         FROM roro_manifests m JOIN vessel_visits vv ON vv.id = m.vessel_visit_id JOIN vessels vs ON vs.id = vv.vessel_id
         LEFT JOIN companies l ON l.id = m.line_company_id LEFT JOIN cargo_vehicles v ON v.manifest_id = m.id
        WHERE m.facility_id = $1 AND ($2::text IS NULL OR m.status = $2) AND ($3::uuid IS NULL OR m.vessel_visit_id = $3)
        GROUP BY m.id, vs.name, vv.voyage_in, vv.voyage_out, vv.visit_ref, l.trade_name, l.legal_name
        ORDER BY m.status = 'closed', COALESCE(m.expected_at, m.created_at) DESC LIMIT 300`,
      [facilityId, status || null, visitId || null],
    );
    return r.rows.map((x) => this.row(x));
  }

  private async lock(id: string) {
    const m = (await this.db.query(`SELECT * FROM roro_manifests WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!m) throw manifestNotFound();
    return m;
  }

  async get(id: string): Promise<RoroManifest> {
    const r = (
      await this.db.query(
        `SELECT m.*, vs.name || ' · ' || COALESCE(vv.voyage_in, vv.voyage_out, '') AS vessel, vv.visit_ref, COALESCE(l.trade_name, l.legal_name) AS line,
                COALESCE(cc.trade_name, cc.legal_name) AS consignee, COALESCE(sc.trade_name, sc.legal_name) AS shipper, uc.name AS created_name, ux.name AS closed_name,
                (SELECT row_to_json(c) FROM (SELECT ${this.counts} FROM cargo_vehicles v WHERE v.manifest_id = m.id) c) AS counts
           FROM roro_manifests m JOIN vessel_visits vv ON vv.id = m.vessel_visit_id JOIN vessels vs ON vs.id = vv.vessel_id
           LEFT JOIN companies l ON l.id = m.line_company_id LEFT JOIN companies cc ON cc.id = m.consignee_company_id
           LEFT JOIN companies sc ON sc.id = m.shipper_company_id LEFT JOIN users uc ON uc.id = m.created_by LEFT JOIN users ux ON ux.id = m.closed_by
          WHERE m.id = $1`,
        [id],
      )
    ).rows[0];
    if (!r) throw manifestNotFound();
    const imports = await this.db.query(
      `SELECT i.*, u.name AS by_name FROM roro_manifest_imports i LEFT JOIN users u ON u.id = i.created_by WHERE i.manifest_id = $1 ORDER BY i.created_at DESC LIMIT 30`,
      [id],
    );
    const byMake = await this.db.query(
      `SELECT COALESCE(brand, '—') AS make, count(*)::int n FROM cargo_vehicles WHERE manifest_id = $1 AND status <> 'cancelled' GROUP BY 1 ORDER BY 2 DESC, 1`,
      [id],
    );
    const byPod = await this.db.query(
      `SELECT COALESCE(pod_unlocode, '—') AS pod, count(*)::int n FROM cargo_vehicles WHERE manifest_id = $1 AND status <> 'cancelled' GROUP BY 1 ORDER BY 2 DESC, 1`,
      [id],
    );
    return {
      ...this.row({ ...r, ...r.counts }),
      facilityId: r.facility_id,
      vesselVisitId: r.vessel_visit_id,
      lineId: r.line_company_id,
      consignee: r.consignee_company_id ? { id: r.consignee_company_id, name: r.consignee } : null,
      shipper: r.shipper_company_id ? { id: r.shipper_company_id, name: r.shipper } : null,
      freeDays: r.free_days,
      notes: r.notes,
      createdBy: r.created_name,
      closedBy: r.closed_name,
      imports: imports.rows.map((i) => ({
        id: i.id, fileName: i.file_name, dryRun: i.dry_run, total: i.rows_total, created: i.rows_created, updated: i.rows_updated, errors: i.rows_error, at: iso(i.created_at)!, by: i.by_name,
      })),
      byMake: byMake.rows,
      byPod: byPod.rows,
    };
  }

  async create(i: ManifestInput): Promise<string> {
    await this.roro.facility(i.facilityId);
    const v = (await this.db.query(`SELECT visit_ref, shipping_line_id, eta FROM vessel_visits WHERE id = $1 AND facility_id = $2`, [i.vesselVisitId, i.facilityId])).rows[0];
    if (!v) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vesselVisitId: 'catalog.invalidRef' });
    for (const [f, id] of [['lineId', i.lineId], ['consigneeId', i.consigneeId], ['shipperId', i.shipperId]] as const)
      if (id && !(await this.db.query(`SELECT 1 FROM companies WHERE id = $1`, [id])).rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { [f]: 'catalog.invalidRef' });
    const base = `${v.visit_ref}-${{ import: 'I', export: 'E', transshipment: 'T' }[i.direction]}`;
    const n = (await this.db.query(`SELECT count(*)::int n FROM roro_manifests WHERE reference LIKE $1`, [`${base}%`])).rows[0].n;
    const r = await this.db.query(
      `INSERT INTO roro_manifests (tenant_id, facility_id, reference, vessel_visit_id, direction, line_company_id, consignee_company_id, shipper_company_id,
                                   free_days, expected_at, notes, created_by)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, ${USER}) RETURNING id`,
      [i.facilityId, n ? `${base}${n + 1}` : base, i.vesselVisitId, i.direction, i.lineId ?? v.shipping_line_id, i.consigneeId, i.shipperId, i.freeDays, i.expectedAt ?? v.eta, i.notes],
    );
    return r.rows[0].id;
  }

  // ------------------------------------------------------------------ importação
  private table(fileName: string, buf: Buffer): { format: 'csv' | 'xlsx'; table: string[][] } {
    const name = fileName.toLowerCase();
    if (/\.(pdf|tif|tiff|png|jpe?g|gif|bmp)$/.test(name)) throw fileError('roro.manifest.errors.ocr');
    if (/\.xls$/.test(name)) throw fileError('roro.manifest.errors.oldXls');
    if (/\.xlsx$/.test(name)) {
      try {
        return { format: 'xlsx', table: readXlsx(buf) };
      } catch (e) {
        if (e instanceof XlsxError || e instanceof RangeError) throw fileError('roro.manifest.errors.badFile');
        throw e;
      }
    }
    if (/\.(csv|txt)$/.test(name)) {
      let text = buf.toString('utf8');
      if (text.includes('�')) text = buf.toString('latin1'); // planilha salva em ANSI
      return { format: 'csv', table: csvTable(text) };
    }
    throw fileError('roro.manifest.errors.format');
  }

  async import(id: string, fileName: string, buf: Buffer, dryRun: boolean, skipErrors: boolean): Promise<ManifestImportResult> {
    const m = await this.lock(id);
    if (m.status === 'closed') throw new AppError('roro.manifest.errors.closed', HttpStatus.CONFLICT);
    const { format, table } = this.table(fileName, buf);
    const parsed = manifestRows(table);
    if ('error' in parsed) throw fileError(parsed.error as string);
    const facility = await this.roro.facility(m.facility_id);

    // dados de referência de uma vez
    const companies = new Map<string, string>(
      (await this.db.query(`SELECT cnpj, id FROM companies WHERE cnpj IS NOT NULL AND company_type IN ('cargo_owner','freight_forwarder','logistics_operator')`)).rows.map((r) => [r.cnpj, r.id]),
    );
    const ports = new Set<string>((await this.db.query(`SELECT unlocode FROM ports`)).rows.map((r) => r.unlocode));
    const lanes = new Map<string, { id: string; status: string }>(
      (await this.db.query(`SELECT code, id, status FROM storage_units WHERE facility_id = $1 AND unit_type = 'vehicle_lane'`, [m.facility_id])).rows.map((r) => [r.code, r]),
    );
    const wmis = new Set<string>((await this.db.query(`SELECT wmi FROM vin_wmi`)).rows.map((r) => r.wmi));
    const vins = parsed.rows.map((r) => (r.row.vin ?? '').toUpperCase().replace(/[\s.\-_]/g, ''));
    const tmpIds = parsed.rows.map((r) => (r.row.vin ?? '').toUpperCase().replace(/\s/g, ''));
    const live = new Map<string, any>(
      (await this.db.query(`SELECT * FROM cargo_vehicles WHERE vin = ANY ($1) AND status NOT IN ('delivered','loaded_on_vessel','cancelled')`, [[...vins, ...tmpIds]])).rows.map((r) => [r.vin, r]),
    );

    const lines: ManifestLineResult[] = [];
    const plans: { line: ManifestLineResult; input?: RoroVehicleInput; existing?: any; diff?: Partial<RoroVehicleUpdate>; laneId?: string | null; adopt?: boolean; scanCode?: string | null }[] = [];
    const seen = new Map<string, number>();
    for (const { line, row } of parsed.rows) {
      const res: ManifestLineResult = { line, vin: (row.vin ?? '').toUpperCase(), action: 'create', errors: [], warnings: [] };
      const err = (field: string, code: string) => res.errors.push({ field, code });
      const tax = (v?: string) => (v ?? '').replace(/\D/g, '');
      const company = (field: 'consigneeTaxId' | 'shipperTaxId', v?: string) => {
        const t = tax(v);
        if (!t) return null;
        const c = companies.get(t);
        if (!c) err(field, 'roro.manifest.errors.companyUnknown');
        return c ?? null;
      };
      const unitType = unitTypeOf(row.unitType ?? '');
      if (!unitType) err('unitType', 'roro.manifest.errors.unitType');
      const tempId = yesNo(row.tempId ?? '');
      const raw = {
        facilityId: m.facility_id, vin: row.vin ?? '', tempId, make: row.make, model: row.model, color: row.color, plate: row.plate, isUsed: yesNo(row.isUsed ?? ''),
        unitType: unitType ?? 'car', lengthM: row.lengthM, widthM: row.widthM, heightM: row.heightM, weightKg: (row.weightKg ?? '').replace(/\./g, '').replace(',', '.') || null,
        flow: m.direction, vesselVisitId: m.vessel_visit_id, pol: row.pol, via: row.via, pod: row.pod, blBooking: row.blBooking,
        consigneeId: company('consigneeTaxId', row.consigneeTaxId) ?? m.consignee_company_id, shipperId: company('shipperTaxId', row.shipperTaxId) ?? m.shipper_company_id,
        lineId: m.line_company_id, freeDays: row.freeDays || m.free_days, keyTag: row.keyTag,
      };
      const p = roroVehicleSchema.safeParse(raw);
      if (!p.success) for (const iss of p.error.issues) err(String(iss.path[0] ?? 'vin'), iss.message.includes('.') ? iss.message : 'validation.invalid');
      const input = p.success ? p.data : undefined;
      if (input) {
        res.vin = input.vin;
        if (!input.tempId && !isVinCheckDigitValid(input.vin)) {
          if (facility.requireCheckDigit) err('vin', 'roro.errors.vinCheckDigit');
          else res.warnings.push({ field: 'vin', code: 'roro.errors.vinCheckDigit' });
        }
        if (!input.tempId && !input.make && !wmis.has(input.vin.slice(0, 3))) res.warnings.push({ field: 'make', code: 'roro.manifest.warnings.makeUnknown' });
        for (const f of ['pol', 'via', 'pod'] as const) if (input[f] && !ports.has(input[f]!)) err(f, 'roro.errors.portUnknown');
      }
      if (res.vin) {
        if (seen.has(res.vin)) err('vin', 'roro.manifest.errors.duplicateInFile');
        else seen.set(res.vin, line);
      }
      let laneId: string | null = null;
      if (row.plannedLane) {
        const l = lanes.get(row.plannedLane.toUpperCase());
        if (!l) err('plannedLane', 'roro.manifest.errors.laneUnknown');
        else {
          laneId = l.id;
          if (l.status !== 'active') res.warnings.push({ field: 'plannedLane', code: 'roro.manifest.warnings.laneBlocked' });
        }
      }
      const scanCode = (row.scanCode ?? '').toUpperCase().replace(/\s/g, '') || null;
      const plan: (typeof plans)[number] = { line: res, input, laneId, scanCode };
      const ex = input ? live.get(input.vin) : undefined;
      if (ex && input && !res.errors.length) {
        const mine = ex.manifest_id === m.id;
        const adopt = !ex.manifest_id && ex.facility_id === m.facility_id && ex.status === 'expected' && ex.flow === m.direction;
        if (!mine && !adopt) err('vin', 'roro.errors.vinExists');
        else {
          const diff: Partial<RoroVehicleUpdate> = {};
          // só compara o que o arquivo traz: coluna ausente não apaga o dado já avisado
          const inFile = new Set<string>(parsed.columns.map((c) => (c === 'consigneeTaxId' ? 'consigneeId' : c === 'shipperTaxId' ? 'shipperId' : c)));
          for (const f of FROM_FILE) {
            if (!inFile.has(f)) continue;
            let cur = ex[COLS[f]];
            if (f === 'weightKg' && cur != null) cur = Math.round(Number(cur) * 1000);
            const next = (input as any)[f];
            if (f === 'make' && next == null) continue; // sem marca no arquivo: mantém a do WMI
            if (!same(next, cur)) (diff as any)[f] = next;
          }
          const changed = Object.keys(diff);
          const arrived = ex.status !== 'expected';
          const locked = changed.filter((k) => !(VEHICLE_FIELDS_AFTER_ARRIVAL as readonly string[]).includes(k));
          if (arrived && locked.length) err(locked[0], 'roro.manifest.errors.arrived');
          else {
            const newCode = !!scanCode && !(ex.scan_codes ?? []).includes(scanCode);
            res.action = changed.length || adopt || newCode || (laneId && laneId !== ex.planned_lane_id) ? 'update' : 'unchanged';
            res.changes = changed;
            plan.existing = ex;
            plan.diff = diff;
            plan.adopt = adopt;
          }
        }
      }
      if (res.errors.length) res.action = 'error';
      lines.push(res);
      plans.push(plan);
    }

    const count = (a: string) => lines.filter((l) => l.action === a).length;
    const errors = count('error');
    const apply = !dryRun && (errors === 0 || skipErrors);
    if (apply) {
      for (const p of plans) {
        if (p.line.action === 'error' || p.line.action === 'unchanged' || !p.input) continue;
        if (p.line.action === 'create') {
          const vid = await this.roro.create(p.input, 'import', { manifest: m.reference });
          await this.db.query(`UPDATE cargo_vehicles SET manifest_id = $2, planned_lane_id = $3, scan_codes = CASE WHEN $4::text IS NULL THEN scan_codes ELSE ARRAY[$4::text] END WHERE id = $1`, [vid, m.id, p.laneId, p.scanCode]);
        } else {
          if (p.diff && Object.keys(p.diff).length) await this.roro.update(p.existing.id, p.diff, 'import');
          await this.db.query(
            `UPDATE cargo_vehicles SET manifest_id = $2, planned_lane_id = COALESCE($3, planned_lane_id),
                    scan_codes = CASE WHEN $4::text IS NULL OR $4 = ANY (scan_codes) THEN scan_codes ELSE scan_codes || $4::text END WHERE id = $1`,
            [p.existing.id, m.id, p.laneId, p.scanCode],
          );
          if (p.adopt) await this.roro.event(p.existing.id, m.facility_id, 'updated', { manifest: m.reference }, null, null, 'import');
        }
      }
    }
    const stored = lines.filter((l) => l.errors.length || l.warnings.length || l.action !== 'unchanged').slice(0, 1000);
    const rec = await this.db.query(
      `INSERT INTO roro_manifest_imports (tenant_id, manifest_id, file_name, file_format, layout, dry_run, rows_total, rows_created, rows_updated, rows_unchanged, rows_error, result, created_by)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, ${USER}) RETURNING id`,
      [m.id, fileName.slice(0, 200), format, parsed.layout, !apply, lines.length, count('create'), count('update'), count('unchanged'), errors, JSON.stringify(stored)],
    );
    return {
      id: rec.rows[0].id, dryRun, fileName, format, layout: parsed.layout, columns: parsed.columns, unknownColumns: parsed.unknown, total: lines.length,
      created: count('create'), updated: count('update'), unchanged: count('unchanged'), errors, applied: apply, lines,
    };
  }

  // ------------------------------------------------------------------ fechamento
  async close(id: string) {
    const m = await this.lock(id);
    if (m.status === 'closed') throw new AppError('roro.manifest.errors.closed', HttpStatus.CONFLICT);
    await this.db.query(`UPDATE roro_manifests SET status = 'closed', closed_at = now(), closed_by = ${USER} WHERE id = $1`, [id]);
    const short = await this.db.query(
      `UPDATE cargo_vehicles SET short_shipped_at = now() WHERE manifest_id = $1 AND status = 'expected' AND short_shipped_at IS NULL RETURNING id`,
      [id],
    );
    for (const r of short.rows) await this.roro.event(r.id, m.facility_id, 'short_shipped', { manifest: m.reference }, null, null, 'system');
    return short.rowCount ?? 0;
  }

  async reopen(id: string) {
    const m = await this.lock(id);
    if (m.status !== 'closed') throw new AppError('roro.manifest.errors.notClosed', HttpStatus.CONFLICT);
    await this.db.query(`UPDATE roro_manifests SET status = 'open', closed_at = NULL, closed_by = NULL WHERE id = $1`, [id]);
  }

  async shortShipped(id: string): Promise<ShortShippedRow[]> {
    await this.lock(id);
    const r = await this.db.query(
      `SELECT id, vin, brand, model, bl_booking, pod_unlocode, short_shipped_at, late_receipt_at FROM cargo_vehicles
        WHERE manifest_id = $1 AND status = 'expected' AND short_shipped_at IS NOT NULL ORDER BY late_receipt_at NULLS FIRST, vin`,
      [id],
    );
    return r.rows.map((x) => ({
      id: x.id, vin: x.vin, make: x.brand, model: x.model, blBooking: x.bl_booking, pod: x.pod_unlocode, shortShippedAt: iso(x.short_shipped_at), lateReceiptAt: iso(x.late_receipt_at),
    }));
  }

  async resolveShort(id: string, ids: string[], action: 'late' | 'cancel', reason: string | null) {
    const m = await this.lock(id);
    if (action === 'cancel' && (!reason || reason.trim().length < 3)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { reason: 'validation.required' });
    const ok = await this.db.query(
      `SELECT id FROM cargo_vehicles WHERE id = ANY ($1) AND manifest_id = $2 AND status = 'expected' AND short_shipped_at IS NOT NULL`,
      [ids, id],
    );
    if (ok.rowCount !== new Set(ids).size) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { vehicleIds: 'roro.manifest.errors.notShort' });
    for (const { id: vid } of ok.rows) {
      if (action === 'late') {
        await this.db.query(`UPDATE cargo_vehicles SET late_receipt_at = COALESCE(late_receipt_at, now()) WHERE id = $1`, [vid]);
        await this.roro.event(vid, m.facility_id, 'late_receipt', { manifest: m.reference, reason });
      } else await this.roro.cancel(vid, reason!);
    }
    return ok.rowCount ?? 0;
  }

  /** Todos os veículos do manifesto, para a planilha e o relatório de viagem. */
  async vehicles(id: string) {
    const r = await this.db.query(
      `SELECT v.vin, v.temp_id, v.brand, v.model, v.color, v.plate, v.is_used, v.unit_type, v.length_m, v.width_m, v.height_m, v.weight_t, v.ceu,
              v.pol_unlocode, v.via_unlocode, v.pod_unlocode, v.bl_booking, COALESCE(cc.trade_name, cc.legal_name) AS consignee, cc.cnpj AS consignee_cnpj,
              COALESCE(sc.trade_name, sc.legal_name) AS shipper, sc.cnpj AS shipper_cnpj, v.free_days, pl.code AS planned_lane, v.key_tag, v.status,
              v.short_shipped_at, v.late_receipt_at, v.arrived_at, su.code AS lane,
              ARRAY(SELECT h.hold_type FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.released_at IS NULL ORDER BY 1) AS holds
         FROM cargo_vehicles v LEFT JOIN companies cc ON cc.id = v.consignee_company_id LEFT JOIN companies sc ON sc.id = v.shipper_company_id
         LEFT JOIN storage_units pl ON pl.id = v.planned_lane_id LEFT JOIN storage_units su ON su.id = v.storage_unit_id
        WHERE v.manifest_id = $1 ORDER BY v.bl_booking NULLS LAST, v.vin`,
      [id],
    );
    return r.rows;
  }
}

export type { ManifestRow };

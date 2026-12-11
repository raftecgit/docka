import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  checkAnswers,
  severityFromSize,
  type Answer,
  type DamageCase,
  type DamageCode,
  type Inspection,
  type InspectionDamage,
  type InspectionMoment,
  type InspectionRow,
  type InspectionTemplate,
  type SurveyKpis,
  type TemplateItem,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { PATH, RoroRepository, vehicleNotFound } from './roro.repository';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const conflict = (code: string, values?: Record<string, unknown>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
const invalid = (field: string, code: string, values?: Record<string, unknown>) =>
  new AppError(values ? code : 'errors.validation', HttpStatus.BAD_REQUEST, { [field]: code }, values);
const forbidden = () => new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
export const inspectionNotFound = () => new AppError('roro.survey.errors.notFound', HttpStatus.NOT_FOUND);
export const caseNotFound = () => new AppError('roro.survey.errors.caseNotFound', HttpStatus.NOT_FOUND);
const MAX_PHOTOS = 8;

export class SurveyRepository {
  readonly roro: RoroRepository;
  constructor(
    private readonly db: PoolClient,
    private readonly permissions: string[],
    private readonly userId: string | null,
  ) {
    this.roro = new RoroRepository(db, permissions);
  }
  private can(p: string) {
    return this.permissions.includes(p);
  }

  // ------------------------------------------------------------------ códigos de avaria
  /** Lista base do sistema, com o que o cliente acrescentou ou mudou por cima (mesmo tipo + código). */
  async codes(): Promise<DamageCode[]> {
    const r = await this.db.query(
      `SELECT DISTINCT ON (kind, code) id, tenant_id, kind, code, label_i18n, active, sort FROM roro_damage_codes
        ORDER BY kind, code, tenant_id NULLS LAST`,
    );
    return r.rows
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.sort - b.sort || a.code.localeCompare(b.code))
      .map((c) => ({ id: c.id, kind: c.kind, code: c.code, label: c.label_i18n, system: !c.tenant_id, active: c.active }));
  }
  async saveCode(i: { kind: string; code: string; label: Record<string, string>; active: boolean }) {
    const sort = (await this.db.query(`SELECT COALESCE(max(sort), 0) + 1 AS n FROM roro_damage_codes WHERE kind = $1`, [i.kind])).rows[0].n;
    const base = (await this.db.query(`SELECT sort FROM roro_damage_codes WHERE kind = $1 AND code = $2 AND tenant_id IS NULL`, [i.kind, i.code])).rows[0];
    await this.db.query(
      `INSERT INTO roro_damage_codes (tenant_id, kind, code, label_i18n, active, sort) VALUES (${TENANT}, $1, $2, $3, $4, $5)
       ON CONFLICT (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, code)
       DO UPDATE SET label_i18n = EXCLUDED.label_i18n, active = EXCLUDED.active`,
      [i.kind, i.code, JSON.stringify(i.label), i.active, base?.sort ?? sort],
    );
  }
  private async checkCode(kind: string, code: string, field: string) {
    const c = (await this.codes()).find((x) => x.kind === kind && x.code === code);
    if (!c || !c.active) throw invalid(field, 'roro.survey.errors.code');
  }

  // ------------------------------------------------------------------ modelos
  private templateOf(t: any): InspectionTemplate {
    return { id: t.id, name: t.name, make: t.make, moments: t.moments, items: t.items, autoHold: t.auto_hold, active: t.active, system: !t.tenant_id };
  }
  async templates(): Promise<InspectionTemplate[]> {
    const r = await this.db.query(`SELECT * FROM roro_inspection_templates ORDER BY tenant_id NULLS FIRST, active DESC, make NULLS FIRST, name`);
    return r.rows.map((t) => this.templateOf(t));
  }
  async saveTemplate(id: string | null, t: { name: string; make: string | null; moments: string[]; items: TemplateItem[]; autoHold: boolean; active: boolean }) {
    if (id) {
      const cur = (await this.db.query(`SELECT tenant_id FROM roro_inspection_templates WHERE id = $1`, [id])).rows[0];
      if (!cur) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
      if (!cur.tenant_id) throw conflict('roro.survey.errors.systemTemplate');
      await this.db.query(
        `UPDATE roro_inspection_templates SET name = $2, make = $3, moments = $4, items = $5, auto_hold = $6, active = $7, updated_at = now() WHERE id = $1`,
        [id, t.name, t.make, t.moments, JSON.stringify(t.items), t.autoHold, t.active],
      );
      return id;
    }
    return (
      await this.db.query(
        `INSERT INTO roro_inspection_templates (tenant_id, name, make, moments, items, auto_hold, active) VALUES (${TENANT}, $1, $2, $3, $4, $5, $6) RETURNING id`,
        [t.name, t.make, t.moments, JSON.stringify(t.items), t.autoHold, t.active],
      )
    ).rows[0].id as string;
  }
  /** Modelo para o veículo e o momento: do cliente antes do sistema, da montadora antes do genérico. */
  private async pick(make: string | null, moment: string) {
    const r = await this.db.query(
      `SELECT * FROM roro_inspection_templates WHERE active AND (cardinality(moments) = 0 OR $2 = ANY (moments))
          AND (make IS NULL OR lower(make) = lower($1))
        ORDER BY (make IS NOT NULL) DESC, (tenant_id IS NOT NULL) DESC, cardinality(moments) > 0 DESC, updated_at DESC LIMIT 1`,
      [make ?? '', moment],
    );
    return r.rows[0];
  }

  // ------------------------------------------------------------------ vistorias
  private readonly rowSql = `SELECT i.*, v.vin, v.brand, v.model, vs.name || COALESCE(' · ' || COALESCE(vv.voyage_in, vv.voyage_out), '') AS vessel,
        ui.name AS inspector_name, ur.name AS reviewer_name,
        (SELECT count(*)::int FROM roro_inspection_damages d WHERE d.inspection_id = i.id) AS n_damages
      FROM roro_inspections i JOIN cargo_vehicles v ON v.id = i.vehicle_id
      LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels vs ON vs.id = vv.vessel_id
      LEFT JOIN users ui ON ui.id = i.inspector_id LEFT JOIN users ur ON ur.id = i.reviewed_by`;
  private rowOf(x: any): InspectionRow {
    return {
      id: x.id, number: x.number, moment: x.moment, status: x.status, vehicleId: x.vehicle_id, vin: x.vin, make: x.brand, model: x.model, vessel: x.vessel,
      templateName: x.template_name, inspector: x.inspector_name, startedAt: iso(x.started_at)!, submittedAt: iso(x.submitted_at), reviewedAt: iso(x.reviewed_at),
      damages: x.n_damages,
    };
  }
  async list(q: { facilityId: string; status: string | null; moment: string | null; q: string | null; visitId: string | null; make: string | null; vehicleId: string | null }) {
    await this.roro.facility(q.facilityId);
    const vals: unknown[] = [q.facilityId];
    const add = (v: unknown) => (vals.push(v), `$${vals.length}`);
    const w = [`i.facility_id = $1`];
    if (q.status) w.push(`i.status = ${add(q.status)}`);
    if (q.moment) w.push(`i.moment = ${add(q.moment)}`);
    if (q.visitId) w.push(`v.vessel_visit_id = ${add(q.visitId)}::uuid`);
    if (q.vehicleId) w.push(`i.vehicle_id = ${add(q.vehicleId)}::uuid`);
    if (q.make) w.push(`lower(v.brand) = lower(${add(q.make)})`);
    if (q.q) {
      const p = add(q.q.toUpperCase().replace(/[\s.\-_]/g, ''));
      w.push(`(right(v.vin, length(${p})) = ${p} OR i.number = ${p})`);
    }
    const r = await this.db.query(`${this.rowSql} WHERE ${w.join(' AND ')} ORDER BY (i.status = 'submitted') DESC, i.started_at DESC LIMIT 300`, vals);
    return r.rows.map((x) => this.rowOf(x));
  }
  private async lock(id: string) {
    const i = (await this.db.query(`SELECT * FROM roro_inspections WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!i) throw inspectionNotFound();
    return i;
  }
  private mayEdit(i: any) {
    return i.status === 'draft' && (i.inspector_id === this.userId || this.can('roro.review'));
  }
  private editable(i: any) {
    if (i.status !== 'draft') throw conflict('roro.survey.errors.notDraft');
    if (!this.mayEdit(i)) throw forbidden();
  }
  async get(id: string): Promise<Inspection> {
    const x = (await this.db.query(`${this.rowSql} WHERE i.id = $1`, [id])).rows[0];
    if (!x) throw inspectionNotFound();
    const d = await this.db.query(
      `SELECT d.*, c.number AS case_number FROM roro_inspection_damages d LEFT JOIN roro_damage_cases c ON c.id = d.case_id WHERE d.inspection_id = $1 ORDER BY d.created_at`,
      [id],
    );
    return {
      ...this.rowOf(x),
      items: x.items,
      answers: x.answers,
      autoHold: x.auto_hold,
      reviewedBy: x.reviewer_name,
      reviewNotes: x.review_notes,
      returnedCount: x.returned_count,
      inspectorSigned: !!x.inspector_sign_key,
      driverName: x.driver_name,
      driverDoc: x.driver_doc,
      driverSigned: !!x.driver_sign_key,
      holdApplied: x.hold_applied,
      damageList: d.rows.map((y): InspectionDamage => ({
        id: y.id, areaCode: y.area_code, typeCode: y.type_code, severityCode: y.severity_code, sizeCm: y.size_cm == null ? null : Number(y.size_cm), notes: y.notes,
        photos: y.photos, caseId: y.case_id, caseNumber: y.case_number, createdAt: iso(y.created_at)!,
      })),
      canEdit: this.mayEdit(x),
      canReview: x.status === 'submitted' && this.can('roro.review'),
    };
  }

  /** Começa (ou retoma o rascunho de) uma vistoria do veículo naquele momento. */
  async start(i: { vehicleId: string; moment: InspectionMoment; templateId: string | null }) {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [i.vehicleId])).rows[0];
    if (!v) throw vehicleNotFound();
    if (v.status === 'cancelled') throw conflict('roro.errors.closed');
    const draft = (await this.db.query(`SELECT id FROM roro_inspections WHERE vehicle_id = $1 AND moment = $2 AND status = 'draft'`, [v.id, i.moment])).rows[0];
    if (draft) return draft.id as string;
    const t = i.templateId
      ? (await this.db.query(`SELECT * FROM roro_inspection_templates WHERE id = $1 AND active`, [i.templateId])).rows[0]
      : await this.pick(v.brand, i.moment);
    if (!t) throw invalid('templateId', 'roro.survey.errors.noTemplate');
    const number = `VI${new Date().getFullYear() % 100}-${String((await this.db.query(`SELECT nextval('roro_inspection_seq') n`)).rows[0].n).padStart(6, '0')}`;
    // chaves: começa com o que o veículo já tem registrado
    const answers: Record<string, Answer> = {};
    if ((t.items as TemplateItem[]).some((x) => x.key === 'keys') && v.key_count != null && !v.no_key) answers.keys = v.key_count;
    return (
      await this.db.query(
        `INSERT INTO roro_inspections (tenant_id, facility_id, vehicle_id, number, moment, template_id, template_name, items, auto_hold, answers, inspector_id)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, ${USER}) RETURNING id`,
        [v.facility_id, v.id, number, i.moment, t.id, t.name, JSON.stringify(t.items), t.auto_hold, JSON.stringify(answers)],
      )
    ).rows[0].id as string;
  }

  async saveAnswers(id: string, answers: Record<string, Answer>) {
    const i = await this.lock(id);
    this.editable(i);
    const keys = new Set((i.items as TemplateItem[]).map((x) => x.key));
    const clean = Object.fromEntries(Object.entries(answers).filter(([k]) => keys.has(k)));
    await this.db.query(`UPDATE roro_inspections SET answers = $2 WHERE id = $1`, [id, JSON.stringify(clean)]);
  }

  async addDamage(id: string, d: { areaCode: string; typeCode: string; severityCode: string | null; sizeCm: number | null; notes: string | null }) {
    const i = await this.lock(id);
    this.editable(i);
    await this.checkCode('area', d.areaCode, 'areaCode');
    await this.checkCode('type', d.typeCode, 'typeCode');
    const sev = d.severityCode ?? severityFromSize(d.sizeCm);
    if (!sev) throw invalid('severityCode', 'roro.survey.errors.severity');
    await this.checkCode('severity', sev, 'severityCode');
    return (
      await this.db.query(
        `INSERT INTO roro_inspection_damages (tenant_id, inspection_id, vehicle_id, area_code, type_code, severity_code, size_cm, notes)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [id, i.vehicle_id, d.areaCode, d.typeCode, sev, d.sizeCm, d.notes],
      )
    ).rows[0].id as string;
  }
  private async damageOf(damageId: string) {
    const d = (await this.db.query(`SELECT * FROM roro_inspection_damages WHERE id = $1 FOR UPDATE`, [damageId])).rows[0];
    if (!d) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    const i = await this.lock(d.inspection_id);
    this.editable(i);
    return { d, i };
  }
  async deleteDamage(damageId: string) {
    const { d } = await this.damageOf(damageId);
    await this.db.query(`DELETE FROM roro_inspection_damages WHERE id = $1`, [damageId]);
    return d.inspection_id as string;
  }
  async addPhoto(damageId: string, f: { key: string; name: string }) {
    const { d } = await this.damageOf(damageId);
    if ((d.photos as unknown[]).length >= MAX_PHOTOS) throw invalid('file', 'roro.survey.errors.tooManyPhotos', { max: MAX_PHOTOS });
    await this.db.query(`UPDATE roro_inspection_damages SET photos = photos || $2::jsonb WHERE id = $1`, [damageId, JSON.stringify([f])]);
    return d.inspection_id as string;
  }
  async removePhoto(damageId: string, key: string) {
    const { d } = await this.damageOf(damageId);
    await this.db.query(`UPDATE roro_inspection_damages SET photos = (SELECT COALESCE(jsonb_agg(p), '[]') FROM jsonb_array_elements(photos) p WHERE p->>'key' <> $2) WHERE id = $1`, [
      damageId,
      key,
    ]);
    return d.inspection_id as string;
  }
  async sign(id: string, who: 'inspector' | 'driver', key: string) {
    const i = await this.lock(id);
    this.editable(i);
    await this.db.query(`UPDATE roro_inspections SET ${who === 'inspector' ? 'inspector_sign_key' : 'driver_sign_key'} = $2 WHERE id = $1`, [id, key]);
  }
  /** Chave de arquivo que pertence à vistoria (foto de avaria ou assinatura). */
  async fileKey(id: string, key: string) {
    const i = (await this.db.query(`SELECT inspector_sign_key, driver_sign_key FROM roro_inspections WHERE id = $1`, [id])).rows[0];
    if (!i) throw inspectionNotFound();
    if (key === i.inspector_sign_key || key === i.driver_sign_key) return key;
    const p = (await this.db.query(`SELECT 1 FROM roro_inspection_damages WHERE inspection_id = $1 AND photos @> $2::jsonb`, [id, JSON.stringify([{ key }])])).rowCount;
    if (!p) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    return key;
  }
  async signKeys(id: string) {
    return (await this.db.query(`SELECT inspector_sign_key, driver_sign_key FROM roro_inspections WHERE id = $1`, [id])).rows[0] as { inspector_sign_key: string | null; driver_sign_key: string | null };
  }

  /** Envia a vistoria: respostas completas, avaria registrada para cada item "avaria", assinatura do vistoriador. */
  async submit(id: string, s: { driverName: string | null; driverDoc: string | null }) {
    const i = await this.lock(id);
    this.editable(i);
    const items = i.items as TemplateItem[];
    const errs = checkAnswers(items, i.answers);
    if (Object.keys(errs).length) throw new AppError('roro.survey.errors.incomplete', HttpStatus.BAD_REQUEST, errs, { n: Object.keys(errs).length });
    const damages = (await this.db.query(`SELECT count(*)::int n FROM roro_inspection_damages WHERE inspection_id = $1`, [id])).rows[0].n;
    const flagged = items.filter((x) => x.type === 'okdamage' && i.answers[x.key] === 'damage');
    if (flagged.length && !damages) throw invalid('damages', 'roro.survey.errors.damageMissing');
    if (!i.inspector_sign_key) throw invalid('inspectorSign', 'roro.survey.errors.signature');
    if (i.driver_sign_key && !s.driverName) throw invalid('driverName', 'validation.required');
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [i.vehicle_id])).rows[0];
    let hold = false;
    if (damages && i.auto_hold && !['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) {
      const reason = `Avaria na vistoria ${i.number}: ${damages}`;
      const h = await this.db.query(
        `INSERT INTO vehicle_holds (tenant_id, vehicle_id, hold_type, reason, applied_by, source) VALUES (${TENANT}, $1, 'damage', $2, ${USER}, 'inspection')
         ON CONFLICT DO NOTHING RETURNING id`,
        [v.id, reason],
      );
      if (h.rowCount) {
        hold = true;
        await this.roro.event(v.id, v.facility_id, 'held', { holdType: 'damage', reason });
      }
    }
    await this.db.query(
      `UPDATE roro_inspections SET status = 'submitted', submitted_at = now(), driver_name = $2, driver_doc = $3, hold_applied = hold_applied OR $4 WHERE id = $1`,
      [id, s.driverName, s.driverDoc, hold],
    );
    // a contagem de chaves da vistoria atualiza o cadastro do veículo
    const keys = items.some((x) => x.key === 'keys') ? Number(i.answers.keys) : NaN;
    if (Number.isInteger(keys) && keys >= 0 && keys <= 9 && keys !== v.key_count) {
      await this.db.query(`UPDATE cargo_vehicles SET key_count = $2::smallint, no_key = ($2::smallint = 0) WHERE id = $1`, [v.id, keys]);
    }
    await this.roro.event(v.id, v.facility_id, 'inspected', { number: i.number, moment: i.moment, damages, status: 'submitted' }, null, null, 'mobile');
  }

  async review(id: string, d: { decision: 'approve' | 'return'; notes: string | null }) {
    if (!this.can('roro.review')) throw forbidden();
    const i = await this.lock(id);
    if (i.status !== 'submitted') throw conflict('roro.survey.errors.notSubmitted');
    if (d.decision === 'approve') {
      await this.db.query(`UPDATE roro_inspections SET status = 'approved', reviewed_by = ${USER}, reviewed_at = now(), review_notes = $2 WHERE id = $1`, [id, d.notes]);
    } else {
      await this.db.query(
        `UPDATE roro_inspections SET status = 'draft', submitted_at = NULL, reviewed_by = ${USER}, reviewed_at = now(), review_notes = $2, returned_count = returned_count + 1 WHERE id = $1`,
        [id, d.notes],
      );
    }
    await this.roro.event(i.vehicle_id, i.facility_id, 'inspected', { number: i.number, moment: i.moment, status: d.decision === 'approve' ? 'approved' : 'returned', notes: d.notes });
  }

  async kpis(facilityId: string, visitId: string | null, make: string | null): Promise<SurveyKpis> {
    await this.roro.facility(facilityId);
    const vals: unknown[] = [facilityId];
    const w = [`i.facility_id = $1`, `i.status IN ('submitted','approved')`];
    if (visitId) (vals.push(visitId), w.push(`v.vessel_visit_id = $${vals.length}::uuid`));
    if (make) (vals.push(make), w.push(`lower(v.brand) = lower($${vals.length})`));
    const where = w.join(' AND ');
    const base = `FROM roro_inspections i JOIN cargo_vehicles v ON v.id = i.vehicle_id WHERE ${where}`;
    const tot = (
      await this.db.query(
        `SELECT count(*)::int n, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM roro_inspection_damages d WHERE d.inspection_id = i.id))::int wd,
                (SELECT count(*)::int FROM roro_inspection_damages d JOIN roro_inspections i ON i.id = d.inspection_id JOIN cargo_vehicles v ON v.id = i.vehicle_id WHERE ${where}) dn ${base}`,
        vals,
      )
    ).rows[0];
    const byMake = await this.db.query(
      `SELECT COALESCE(v.brand, '—') AS make, count(*)::int n,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM roro_inspection_damages d WHERE d.inspection_id = i.id))::int wd,
              COALESCE(sum((SELECT count(*) FROM roro_inspection_damages d WHERE d.inspection_id = i.id)), 0)::int dn
         ${base} GROUP BY 1 ORDER BY 2 DESC LIMIT 20`,
      vals,
    );
    const by = async (col: string) =>
      (
        await this.db.query(
          `SELECT d.${col} AS code, count(*)::int n FROM roro_inspection_damages d JOIN roro_inspections i ON i.id = d.inspection_id JOIN cargo_vehicles v ON v.id = i.vehicle_id
            WHERE ${where} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10`,
          vals,
        )
      ).rows;
    const open = (await this.db.query(`SELECT count(*)::int n FROM roro_damage_cases WHERE facility_id = $1 AND status <> 'closed'`, [facilityId])).rows[0].n;
    return {
      inspections: tot.n, withDamage: tot.wd, damages: tot.dn,
      byMake: byMake.rows.map((m) => ({ make: m.make, inspections: m.n, withDamage: m.wd, damages: m.dn })),
      byArea: await by('area_code'), byType: await by('type_code'), bySeverity: await by('severity_code'), openCases: open,
    };
  }

  // ------------------------------------------------------------------ casos de avaria
  private readonly caseSql = `SELECT c.*, v.vin, v.brand, v.model, CASE WHEN su.id IS NOT NULL THEN ${PATH('su')} END AS position,
        uo.name AS opened_name, uc.name AS closed_name,
        EXISTS (SELECT 1 FROM vehicle_holds h WHERE h.vehicle_id = v.id AND h.hold_type = 'damage' AND h.released_at IS NULL) AS damage_hold
      FROM roro_damage_cases c JOIN cargo_vehicles v ON v.id = c.vehicle_id LEFT JOIN storage_units su ON su.id = v.storage_unit_id
      LEFT JOIN users uo ON uo.id = c.opened_by LEFT JOIN users uc ON uc.id = c.closed_by`;
  private async caseOf(rows: any[]): Promise<DamageCase[]> {
    const d = rows.length
      ? (
          await this.db.query(
            `SELECT d.id, d.case_id, d.area_code, d.type_code, d.severity_code, i.number FROM roro_inspection_damages d JOIN roro_inspections i ON i.id = d.inspection_id
              WHERE d.case_id = ANY ($1) ORDER BY d.created_at`,
            [rows.map((r) => r.id)],
          )
        ).rows
      : [];
    return rows.map((c) => ({
      id: c.id, number: c.number, status: c.status, vehicleId: c.vehicle_id, vin: c.vin, make: c.brand, model: c.model, position: c.position,
      description: c.description, repair: c.repair, parts: c.parts,
      damages: d.filter((x) => x.case_id === c.id).map((x) => ({ id: x.id, areaCode: x.area_code, typeCode: x.type_code, severityCode: x.severity_code, inspection: x.number })),
      openedAt: iso(c.opened_at)!, openedBy: c.opened_name, repairStartedAt: iso(c.repair_started_at), closedAt: iso(c.closed_at), closedBy: c.closed_name,
      releasedHold: c.released_hold, damageHold: c.damage_hold,
    }));
  }
  async cases(q: { facilityId: string; status: string; vehicleId: string | null }) {
    await this.roro.facility(q.facilityId);
    const vals: unknown[] = [q.facilityId];
    const w = [`c.facility_id = $1`];
    if (q.status === 'active') w.push(`c.status <> 'closed'`);
    else if (q.status !== 'all') (vals.push(q.status), w.push(`c.status = $${vals.length}`));
    if (q.vehicleId) (vals.push(q.vehicleId), w.push(`c.vehicle_id = $${vals.length}::uuid`));
    return this.caseOf((await this.db.query(`${this.caseSql} WHERE ${w.join(' AND ')} ORDER BY c.status = 'closed', c.opened_at DESC LIMIT 300`, vals)).rows);
  }
  async getCase(id: string) {
    const r = (await this.db.query(`${this.caseSql} WHERE c.id = $1`, [id])).rows;
    if (!r.length) throw caseNotFound();
    return (await this.caseOf(r))[0];
  }
  async openCase(i: { vehicleId: string; description: string; damageIds: string[] }) {
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [i.vehicleId])).rows[0];
    if (!v) throw vehicleNotFound();
    if (i.damageIds.length) {
      const ds = (await this.db.query(`SELECT d.vehicle_id, d.case_id, c.status FROM roro_inspection_damages d LEFT JOIN roro_damage_cases c ON c.id = d.case_id WHERE d.id = ANY ($1)`, [i.damageIds])).rows;
      if (ds.length !== new Set(i.damageIds).size || ds.some((d) => d.vehicle_id !== v.id)) throw invalid('damageIds', 'catalog.invalidRef');
      if (ds.some((d) => d.case_id && d.status !== 'closed')) throw invalid('damageIds', 'roro.survey.errors.damageInCase');
    }
    const number = `AV${new Date().getFullYear() % 100}-${String((await this.db.query(`SELECT nextval('roro_damage_case_seq') n`)).rows[0].n).padStart(6, '0')}`;
    const id = (
      await this.db.query(
        `INSERT INTO roro_damage_cases (tenant_id, facility_id, vehicle_id, number, description, opened_by) VALUES (${TENANT}, $1, $2, $3, $4, ${USER}) RETURNING id`,
        [v.facility_id, v.id, number, i.description],
      )
    ).rows[0].id as string;
    if (i.damageIds.length) await this.db.query(`UPDATE roro_inspection_damages SET case_id = $2 WHERE id = ANY ($1)`, [i.damageIds, id]);
    await this.roro.event(v.id, v.facility_id, 'repair', { action: 'opened', number, description: i.description });
    return id;
  }
  async updateCase(id: string, u: { repair?: string | null; parts?: { code: string | null; description: string; qty: number }[]; status?: string; releaseHold?: boolean }) {
    const c = (await this.db.query(`SELECT * FROM roro_damage_cases WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!c) throw caseNotFound();
    if (c.status === 'closed') throw conflict('roro.survey.errors.caseClosed');
    if (u.status === 'open' && c.status !== 'open') throw invalid('status', 'roro.survey.errors.caseBack');
    if (u.status === 'closed' && !(u.repair ?? c.repair)) throw invalid('repair', 'roro.survey.errors.repairRequired');
    await this.db.query(
      `UPDATE roro_damage_cases SET repair = CASE WHEN $2 THEN $3 ELSE repair END, parts = COALESCE($4::jsonb, parts) WHERE id = $1`,
      [id, u.repair !== undefined, u.repair ?? null, u.parts ? JSON.stringify(u.parts) : null],
    );
    if (u.status && u.status !== c.status) {
      if (u.status === 'in_repair') await this.db.query(`UPDATE roro_damage_cases SET status = 'in_repair', repair_started_at = now() WHERE id = $1`, [id]);
      if (u.status === 'closed') {
        let released = false;
        if (u.releaseHold) {
          if (!this.can('roro.hold.damage')) throw new AppError('roro.errors.holdForbidden', HttpStatus.FORBIDDEN);
          const others = (await this.db.query(`SELECT number FROM roro_damage_cases WHERE vehicle_id = $1 AND id <> $2 AND status <> 'closed' ORDER BY number`, [c.vehicle_id, id])).rows;
          if (others.length) throw invalid('releaseHold', 'roro.survey.errors.otherCases', { cases: others.map((o) => o.number).join(', ') });
          const h = (await this.db.query(`SELECT id FROM vehicle_holds WHERE vehicle_id = $1 AND hold_type = 'damage' AND released_at IS NULL`, [c.vehicle_id])).rows[0];
          if (h) {
            await this.roro.releaseHold(h.id, null, null, `Caso ${c.number} encerrado`);
            released = true;
          }
        }
        await this.db.query(`UPDATE roro_damage_cases SET status = 'closed', closed_at = now(), closed_by = ${USER}, released_hold = $2 WHERE id = $1`, [id, released]);
      }
      await this.roro.event(c.vehicle_id, c.facility_id, 'repair', { action: u.status, number: c.number });
    }
  }
}

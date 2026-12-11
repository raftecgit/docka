import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  OPEN_SERVICE_STATUSES,
  bmsbConfig,
  bmsbMethodFor,
  bmsbRegulation,
  inBmsbSeason,
  type BmsbBoard,
  type BmsbConfig,
  type BmsbRow,
  type BmsbState,
  type Certification,
  type ServiceKpis,
  type ServiceOrder,
  type ServiceOrderInput,
  type ServiceOrderRow,
  type ServiceStatus,
  type SupportAsset,
} from '@docka/shared';
import { AppError } from '../common/errors';
import { PATH, RoroRepository, vehicleNotFound } from './roro.repository';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown) => (v == null ? null : Number(v));
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
const USER = `NULLIF(current_setting('app.user_id', true), '')::uuid`;
const conflict = (code: string, values?: Record<string, unknown>) => new AppError(code, HttpStatus.CONFLICT, undefined, values);
const invalid = (field: string, code: string, values?: Record<string, unknown>) =>
  new AppError(values ? code : 'errors.validation', HttpStatus.BAD_REQUEST, { [field]: code }, values);
export const serviceNotFound = () => new AppError('roro.services.errors.notFound', HttpStatus.NOT_FOUND);
export const assetNotFound = () => new AppError('roro.support.errors.assetNotFound', HttpStatus.NOT_FOUND);
export const certNotFound = () => new AppError('roro.support.errors.certNotFound', HttpStatus.NOT_FOUND);
const OPEN = `(${OPEN_SERVICE_STATUSES.map((s) => `'${s}'`).join(',')})`;
const CLOSED_VEHICLE = `('delivered','loaded_on_vessel','cancelled')`;

/** Traduz um texto no idioma de cada destinatário (vem do controller). */
export type Translate = (locale: string, key: string, values?: Record<string, unknown>) => string;

const ORDER_SQL = `SELECT o.*, v.vin, v.brand, v.model, v.pod_unlocode, v.flow, v.status AS vehicle_status, v.unit_type,
        s.name AS vessel_name, vv.visit_ref, vv.etd, ${PATH('su')} AS position,
        COALESCE(c.trade_name, c.legal_name) AS client, ur.name AS requested_by_name, up.name AS phyto_by_name,
        (SELECT count(*)::int FROM roro_service_steps x WHERE x.order_id = o.id AND x.status = 'done') AS steps_done,
        (SELECT count(*)::int FROM roro_service_steps x WHERE x.order_id = o.id) AS steps_total,
        (SELECT x.service FROM roro_service_steps x WHERE x.order_id = o.id AND x.status <> 'done' ORDER BY x.seq LIMIT 1) AS current_step
   FROM roro_service_orders o JOIN cargo_vehicles v ON v.id = o.vehicle_id
   LEFT JOIN storage_units su ON su.id = v.storage_unit_id
   LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels s ON s.id = vv.vessel_id
   LEFT JOIN companies c ON c.id = o.client_company_id
   LEFT JOIN users ur ON ur.id = o.requested_by LEFT JOIN users up ON up.id = o.phyto_released_by`;

const rowOf = (r: any): ServiceOrderRow => ({
  id: r.id,
  number: r.number,
  kind: r.kind,
  status: r.status,
  vehicleId: r.vehicle_id,
  vin: r.vin,
  make: r.brand,
  model: r.model,
  pod: r.pod_unlocode,
  vessel: r.vessel_name ? `${r.vessel_name} (${r.visit_ref})` : null,
  etd: iso(r.etd),
  position: r.position,
  client: r.client,
  clientRef: r.client_ref,
  dueAt: iso(r.due_at),
  createdAt: iso(r.created_at)!,
  doneAt: iso(r.done_at),
  current: ['pending', 'in_progress'].includes(r.status) ? r.current_step : null,
  stepsDone: r.steps_done,
  stepsTotal: r.steps_total,
  washType: r.wash_type,
  destCompliance: r.dest_compliance,
  bmsbMethod: r.bmsb_method,
  regulation: r.regulation,
  validUntil: iso(r.valid_until),
  phytoReleasedAt: iso(r.phyto_released_at),
});

/** Situação do BMSB a partir da última ordem do veículo. */
function bmsbStateOf(o: any | undefined, etd: string | null, now = Date.now()): BmsbState {
  if (!o) return 'none';
  if (o.status === 'waived') return 'waived';
  if (OPEN_SERVICE_STATUSES.includes(o.status)) return 'open';
  if (o.status !== 'done') return 'none';
  const until = o.valid_until ? Date.parse(o.valid_until) : 0;
  if (until < now) return 'expired';
  if (!o.phyto_released_at) return 'treated';
  return etd && until < Date.parse(etd) ? 'risk' : 'valid';
}
const STATE_ORDER: Record<BmsbState, number> = { none: 0, expired: 1, risk: 2, open: 3, treated: 4, valid: 5, waived: 6 };

/**
 * Trava do embarque: veículo com destino que pede BMSB, na temporada, sem tratamento concluído, liberado e dentro do prazo
 * (ou sem dispensa) não embarca. Devolve o motivo, ou null quando pode embarcar.
 */
export async function bmsbBlock(db: PoolClient, v: { id: string; facility_id: string; pod_unlocode: string | null; flow: string }): Promise<'missing' | 'expired' | 'notReleased' | null> {
  if (v.flow !== 'export') return null;
  const f = (await db.query(`SELECT settings->'roro'->'bmsb' AS b, timezone FROM facilities WHERE id = $1`, [v.facility_id])).rows[0];
  const cfg = bmsbConfig(f?.b);
  if (!bmsbRegulation(v.pod_unlocode, cfg) || !inBmsbSeason(new Date(), cfg, f?.timezone ?? 'America/Sao_Paulo')) return null;
  const o = (
    await db.query(
      `SELECT status, valid_until, phyto_released_at FROM roro_service_orders WHERE vehicle_id = $1 AND kind = 'bmsb' AND status NOT IN ('cancelled','refused')
        ORDER BY created_at DESC LIMIT 1`,
      [v.id],
    )
  ).rows[0];
  if (o?.status === 'waived') return null;
  if (!o || o.status !== 'done') return 'missing';
  if (!o.valid_until || new Date(o.valid_until).getTime() < Date.now()) return 'expired';
  if (!o.phyto_released_at) return 'notReleased';
  return null;
}

export class ServicesRepository {
  readonly roro: RoroRepository;
  constructor(
    private readonly db: PoolClient,
    private readonly permissions: string[],
    private readonly tr: Translate | null = null,
  ) {
    this.roro = new RoroRepository(db, permissions);
  }
  private can(p: string) {
    return this.permissions.includes(p);
  }
  private async config(facilityId: string): Promise<{ cfg: BmsbConfig; tz: string }> {
    await this.roro.facility(facilityId);
    const f = (await this.db.query(`SELECT settings->'roro'->'bmsb' AS b, timezone FROM facilities WHERE id = $1`, [facilityId])).rows[0];
    return { cfg: bmsbConfig(f?.b), tz: f?.timezone ?? 'America/Sao_Paulo' };
  }
  private event(o: { vehicle_id: string; facility_id: string }, data: Record<string, unknown>) {
    return this.roro.event(o.vehicle_id, o.facility_id, 'service', data);
  }

  // ------------------------------------------------------------------ ordens
  async list(q: { facilityId: string; kind: string | null; status: string; q: string | null }): Promise<ServiceOrderRow[]> {
    await this.roro.facility(q.facilityId);
    const p: unknown[] = [q.facilityId];
    const w = ['o.facility_id = $1'];
    if (q.kind) w.push(`o.kind = $${p.push(q.kind)}`);
    if (q.status === 'open') w.push(`o.status IN ${OPEN}`);
    else if (q.status === 'closed') w.push(`o.status NOT IN ${OPEN}`);
    else if (q.status !== 'all') w.push(`o.status = $${p.push(q.status)}`);
    if (q.q) {
      const s = q.q.toUpperCase().replace(/[%_]/g, '');
      w.push(`(v.vin LIKE $${p.push(`%${s}`)} OR o.number LIKE $${p.push(`%${s}%`)} OR upper(COALESCE(o.client_ref, '')) LIKE $${p.push(`%${s}%`)})`);
    }
    const r = await this.db.query(
      `${ORDER_SQL} WHERE ${w.join(' AND ')}
        ORDER BY CASE o.status WHEN 'in_progress' THEN 0 WHEN 'awaiting_auth' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END, o.due_at NULLS LAST, o.created_at DESC LIMIT 300`,
      p,
    );
    return r.rows.map(rowOf);
  }

  async kpis(facilityId: string): Promise<ServiceKpis> {
    const { tz } = await this.config(facilityId);
    const k = (
      await this.db.query(
        `SELECT count(*) FILTER (WHERE status IN ${OPEN})::int AS open, count(*) FILTER (WHERE status = 'awaiting_auth')::int AS auth,
                count(*) FILTER (WHERE status = 'in_progress')::int AS prog,
                count(*) FILTER (WHERE status = 'done' AND (done_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date)::int AS today
           FROM roro_service_orders WHERE facility_id = $1`,
        [facilityId, tz],
      )
    ).rows[0];
    const b = await this.bmsb(facilityId);
    return {
      open: k.open,
      awaitingAuth: k.auth,
      inProgress: k.prog,
      doneToday: k.today,
      bmsbAtRisk: b.season ? b.rows.filter((r) => ['none', 'expired', 'risk'].includes(r.state)).length : 0,
    };
  }

  private async raw(id: string, lock = false) {
    const o = (await this.db.query(`SELECT * FROM roro_service_orders WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (!o) throw serviceNotFound();
    return o;
  }

  async get(id: string): Promise<ServiceOrder> {
    const r = (await this.db.query(`${ORDER_SQL} WHERE o.id = $1`, [id])).rows[0];
    if (!r) throw serviceNotFound();
    const steps = (
      await this.db.query(
        `SELECT x.*, us.name AS started_name, uf.name AS finished_name FROM roro_service_steps x
           LEFT JOIN users us ON us.id = x.started_by LEFT JOIN users uf ON uf.id = x.finished_by WHERE x.order_id = $1 ORDER BY x.seq`,
        [id],
      )
    ).rows;
    const notified = (await this.db.query(`SELECT count(DISTINCT user_id)::int n FROM notifications WHERE template_code = 'roro_wash_auth' AND payload->>'orderId' = $1`, [id])).rows[0].n;
    const next = steps.find((s) => s.status !== 'done');
    const runnable = ['pending', 'in_progress'].includes(r.status);
    const exec = this.can('roro.execute');
    return {
      ...rowOf(r),
      clientCompanyId: r.client_company_id,
      notes: r.notes,
      steps: steps.map((s) => ({
        id: s.id,
        seq: s.seq,
        service: s.service,
        status: s.status,
        startedAt: iso(s.started_at),
        finishedAt: iso(s.finished_at),
        startedBy: s.started_name,
        finishedBy: s.finished_name,
        notes: s.notes,
      })),
      requestedBy: r.requested_by_name,
      authRequestedAt: iso(r.auth_requested_at),
      authByName: r.auth_by_name,
      authChannel: r.auth_channel,
      authAt: iso(r.auth_at),
      authNotes: r.auth_notes,
      notified,
      treatedAt: iso(r.treated_at),
      certificateNo: r.certificate_no,
      phytoReleasedBy: r.phyto_by_name,
      phytoNotes: r.phyto_notes,
      waiverReason: r.waiver_reason,
      cancelReason: r.cancel_reason,
      can: {
        start: exec && runnable && next?.status === 'pending' && !['delivered', 'loaded_on_vessel', 'cancelled'].includes(r.vehicle_status),
        finish: exec && runnable && next?.status === 'in_progress',
        authorize: this.can('roro.services') && r.status === 'awaiting_auth',
        cancel: this.can('roro.services') && OPEN_SERVICE_STATUSES.includes(r.status),
        release: this.can('roro.phyto') && r.kind === 'bmsb' && r.status === 'done' && !r.phyto_released_at && Date.parse(r.valid_until) > Date.now(),
      },
    };
  }

  async forVehicle(vehicleId: string): Promise<{ orders: ServiceOrderRow[]; bmsb: BmsbState | null }> {
    const v = (await this.db.query(`SELECT v.id, v.facility_id, v.pod_unlocode, v.flow, vv.etd FROM cargo_vehicles v LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id WHERE v.id = $1`, [vehicleId])).rows[0];
    if (!v) throw vehicleNotFound();
    const orders = (await this.db.query(`${ORDER_SQL} WHERE o.vehicle_id = $1 ORDER BY o.created_at DESC`, [vehicleId])).rows;
    const { cfg } = await this.config(v.facility_id);
    const needs = v.flow === 'export' && bmsbRegulation(v.pod_unlocode, cfg);
    const last = orders.find((o) => o.kind === 'bmsb' && !['cancelled', 'refused'].includes(o.status));
    return { orders: orders.map(rowOf), bmsb: needs ? bmsbStateOf(last, iso(v.etd)) : null };
  }

  /** Abre a ordem. Lavagem fora da norma do destino espera a autorização do cliente (e avisa a empresa). */
  async create(i: ServiceOrderInput): Promise<string> {
    const { cfg } = await this.config(i.facilityId);
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [i.vehicleId])).rows[0];
    if (!v || v.facility_id !== i.facilityId) throw invalid('vehicleId', 'roro.errors.vehicleNotFound');
    if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw invalid('vehicleId', 'roro.services.errors.vehicleClosed', { vin: v.vin });
    const open = (await this.db.query(`SELECT number FROM roro_service_orders WHERE vehicle_id = $1 AND kind = $2 AND status IN ${OPEN}`, [v.id, i.kind])).rows[0];
    if (open) throw conflict('roro.services.errors.openExists', { number: open.number });
    let regulation: string | null = null;
    let method: string | null = null;
    if (i.kind === 'bmsb') {
      if (v.flow !== 'export') throw invalid('vehicleId', 'roro.services.errors.notExport', { vin: v.vin });
      regulation = bmsbRegulation(v.pod_unlocode, cfg);
      if (!regulation) throw invalid('vehicleId', 'roro.services.errors.notBmsbDest', { vin: v.vin, pod: v.pod_unlocode ?? '—' });
      method = i.bmsbMethod ?? bmsbMethodFor(v.unit_type);
    }
    const client = i.clientCompanyId ?? (v.flow === 'export' ? v.shipper_company_id : v.consignee_company_id) ?? v.owner_company_id ?? null;
    const awaiting = i.kind === 'wash' && i.destCompliance === 'non_compliant';
    const number = `OS${new Date().getFullYear() % 100}-${String((await this.db.query(`SELECT nextval('roro_service_seq') n`)).rows[0].n).padStart(6, '0')}`;
    const o = (
      await this.db.query(
        `INSERT INTO roro_service_orders (tenant_id, facility_id, number, kind, vehicle_id, client_company_id, client_ref, status, notes, due_at,
                wash_type, dest_compliance, auth_requested_at, bmsb_method, regulation, requested_by)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, ${USER}) RETURNING *`,
        [
          i.facilityId, number, i.kind, v.id, client, i.clientRef, awaiting ? 'awaiting_auth' : 'pending', i.notes, i.dueAt,
          i.kind === 'wash' ? i.washType : null, i.kind === 'wash' ? (i.destCompliance ?? 'unknown') : null, awaiting ? new Date() : null, method, regulation,
        ],
      )
    ).rows[0];
    const steps = i.kind === 'epc' ? i.services : i.kind === 'wash' ? ['wash'] : [`bmsb_${method}`];
    for (const [n, s] of steps.entries()) {
      await this.db.query(`INSERT INTO roro_service_steps (tenant_id, order_id, seq, service) VALUES (${TENANT}, $1, $2, $3)`, [o.id, n + 1, s]);
    }
    await this.event(o, { action: 'opened', number, kind: i.kind, steps });
    if (awaiting && client) await this.notifyWash(o, v);
    return o.id;
  }

  private async notifyWash(o: any, v: any) {
    const users = (await this.db.query(`SELECT id, locale FROM users WHERE company_id = $1 AND status = 'active' AND deleted_at IS NULL`, [o.client_company_id])).rows;
    const port = v.pod_unlocode ? (await this.db.query(`SELECT name FROM ports WHERE unlocode = $1`, [v.pod_unlocode])).rows[0]?.name : null;
    for (const u of users) {
      const loc = u.locale ?? 'pt-BR';
      await this.db.query(
        `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale) VALUES (${TENANT}, $1, 'in_app', 'roro_wash_auth', $2, $3)`,
        [
          u.id,
          JSON.stringify({
            numero: o.number,
            vin: v.vin,
            destino: [v.pod_unlocode, port].filter(Boolean).join(' · ') || '—',
            lavagem: this.tr ? this.tr(loc, `roro.services.washTypes.${o.wash_type}`) : o.wash_type,
            mensagem: o.notes ?? '',
            orderId: o.id,
          }),
          loc,
        ],
      );
    }
  }

  async authorize(id: string, a: { approved: boolean; byName: string; channel: string; notes: string | null }) {
    const o = await this.raw(id, true);
    if (o.status !== 'awaiting_auth') throw conflict('roro.services.errors.notAwaiting');
    await this.db.query(
      `UPDATE roro_service_orders SET status = $2, auth_by_name = $3, auth_channel = $4, auth_notes = $5, auth_at = now(), updated_at = now() WHERE id = $1`,
      [id, a.approved ? 'pending' : 'refused', a.byName, a.channel, a.notes],
    );
    await this.event(o, { action: a.approved ? 'authorized' : 'refused', number: o.number, by: a.byName });
  }

  /** Começa a próxima etapa da sequência (a anterior precisa estar concluída). */
  async start(id: string, notes: string | null) {
    const o = await this.raw(id, true);
    if (!['pending', 'in_progress'].includes(o.status)) throw conflict(o.status === 'awaiting_auth' ? 'roro.services.errors.awaitingAuth' : 'roro.services.errors.closed');
    const v = (await this.db.query(`SELECT status, vin FROM cargo_vehicles WHERE id = $1`, [o.vehicle_id])).rows[0];
    if (['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status)) throw conflict('roro.services.errors.vehicleClosed', { vin: v.vin });
    const s = (await this.db.query(`SELECT * FROM roro_service_steps WHERE order_id = $1 AND status <> 'done' ORDER BY seq LIMIT 1 FOR UPDATE`, [id])).rows[0];
    if (!s) throw conflict('roro.services.errors.closed');
    if (s.status === 'in_progress') throw conflict('roro.services.errors.stepRunning');
    await this.db.query(`UPDATE roro_service_steps SET status = 'in_progress', started_at = now(), started_by = ${USER}, notes = COALESCE($2, notes) WHERE id = $1`, [s.id, notes]);
    await this.db.query(`UPDATE roro_service_orders SET status = 'in_progress', updated_at = now() WHERE id = $1`, [id]);
    await this.event(o, { action: 'started', number: o.number, step: s.service });
  }

  /** Conclui a etapa em andamento; a última conclui a ordem. No BMSB, o prazo até o embarque começa a contar aqui. */
  async finish(id: string, notes: string | null) {
    const o = await this.raw(id, true);
    const s = (await this.db.query(`SELECT * FROM roro_service_steps WHERE order_id = $1 AND status = 'in_progress' FOR UPDATE`, [id])).rows[0];
    if (!s || o.status !== 'in_progress') throw conflict('roro.services.errors.noRunning');
    await this.db.query(`UPDATE roro_service_steps SET status = 'done', finished_at = now(), finished_by = ${USER}, notes = COALESCE($2, notes) WHERE id = $1`, [s.id, notes]);
    const left = (await this.db.query(`SELECT count(*)::int n FROM roro_service_steps WHERE order_id = $1 AND status <> 'done'`, [id])).rows[0].n;
    if (!left) {
      if (o.kind === 'bmsb') {
        const { cfg } = await this.config(o.facility_id);
        await this.db.query(
          `UPDATE roro_service_orders SET status = 'done', done_at = now(), treated_at = now(), valid_until = now() + make_interval(hours => $2), updated_at = now() WHERE id = $1`,
          [id, cfg.windowHours],
        );
      } else await this.db.query(`UPDATE roro_service_orders SET status = 'done', done_at = now(), updated_at = now() WHERE id = $1`, [id]);
    }
    await this.event(o, { action: left ? 'stepDone' : 'done', number: o.number, step: s.service });
  }

  async cancel(id: string, reason: string) {
    const o = await this.raw(id, true);
    if (!OPEN_SERVICE_STATUSES.includes(o.status)) throw conflict('roro.services.errors.closed');
    await this.db.query(`UPDATE roro_service_orders SET status = 'cancelled', cancel_reason = $2, cancelled_at = now(), updated_at = now() WHERE id = $1`, [id, reason]);
    await this.event(o, { action: 'cancelled', number: o.number, reason });
  }

  /** Liberação fitossanitária (MAPA): tratamento concluído e ainda dentro do prazo. */
  async release(id: string, certificateNo: string, notes: string | null) {
    const o = await this.raw(id, true);
    if (o.kind !== 'bmsb') throw conflict('roro.services.errors.notBmsb');
    if (o.status !== 'done') throw conflict('roro.services.errors.notTreated');
    if (o.phyto_released_at) throw conflict('roro.services.errors.released');
    if (new Date(o.valid_until).getTime() < Date.now()) throw conflict('roro.services.errors.expired');
    await this.db.query(
      `UPDATE roro_service_orders SET phyto_released_at = now(), phyto_released_by = ${USER}, certificate_no = $2, phyto_notes = $3, updated_at = now() WHERE id = $1`,
      [id, certificateNo, notes],
    );
    await this.event(o, { action: 'phyto', number: o.number, certificate: certificateNo });
  }

  // ------------------------------------------------------------------ BMSB
  async bmsb(facilityId: string): Promise<BmsbBoard> {
    const { cfg, tz } = await this.config(facilityId);
    const like = cfg.countries.map((c) => `${c}%`);
    const r = await this.db.query(
      `SELECT v.id, v.vin, v.brand, v.model, v.unit_type, v.pod_unlocode, v.status, s.name AS vessel_name, vv.visit_ref, vv.etd, ${PATH('su')} AS position,
              o.id AS order_id, o.number, o.status AS order_status, o.bmsb_method, o.treated_at, o.valid_until, o.phyto_released_at, o.certificate_no, o.waiver_reason
         FROM cargo_vehicles v
         LEFT JOIN storage_units su ON su.id = v.storage_unit_id
         LEFT JOIN vessel_visits vv ON vv.id = v.vessel_visit_id LEFT JOIN vessels s ON s.id = vv.vessel_id
         LEFT JOIN LATERAL (SELECT * FROM roro_service_orders x WHERE x.vehicle_id = v.id AND x.kind = 'bmsb' AND x.status NOT IN ('cancelled','refused')
                             ORDER BY x.created_at DESC LIMIT 1) o ON true
        WHERE v.facility_id = $1 AND v.flow = 'export' AND v.status NOT IN ${CLOSED_VEHICLE} AND v.pod_unlocode LIKE ANY ($2::text[])
        LIMIT 1000`,
      [facilityId, like],
    );
    const rows: BmsbRow[] = r.rows.map((x) => {
      const etd = iso(x.etd);
      return {
        vehicleId: x.id,
        vin: x.vin,
        make: x.brand,
        model: x.model,
        unitType: x.unit_type,
        pod: x.pod_unlocode,
        regulation: bmsbRegulation(x.pod_unlocode, cfg)!,
        vessel: x.vessel_name ? `${x.vessel_name} (${x.visit_ref})` : null,
        etd,
        position: x.position,
        status: x.status,
        state: bmsbStateOf(x.order_id ? { status: x.order_status, valid_until: x.valid_until, phyto_released_at: x.phyto_released_at } : undefined, etd),
        orderId: x.order_id,
        orderNumber: x.number,
        orderStatus: x.order_status as ServiceStatus | null,
        method: x.bmsb_method ?? null,
        treatedAt: iso(x.treated_at),
        validUntil: iso(x.valid_until),
        phytoReleasedAt: iso(x.phyto_released_at),
        certificateNo: x.certificate_no,
        waiverReason: x.waiver_reason,
      };
    });
    rows.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.etd ?? '9').localeCompare(b.etd ?? '9') || a.vin.localeCompare(b.vin));
    return { season: inBmsbSeason(new Date(), cfg, tz), config: cfg, rows };
  }

  /** Abre ordens de BMSB para vários veículos; quem já tem ordem aberta fica de fora. */
  async bmsbBulk(facilityId: string, vehicleIds: string[], dueAt: string | null) {
    const created: string[] = [];
    const skipped: { vehicleId: string; code: string; values?: Record<string, unknown> }[] = [];
    for (const vehicleId of vehicleIds) {
      await this.db.query('SAVEPOINT bmsb_item');
      try {
        await this.create({ facilityId, vehicleId, kind: 'bmsb', clientCompanyId: null, clientRef: null, dueAt, notes: null, services: [], washType: null, destCompliance: null, bmsbMethod: null });
        await this.db.query('RELEASE SAVEPOINT bmsb_item');
        created.push(vehicleId);
      } catch (e) {
        await this.db.query('ROLLBACK TO SAVEPOINT bmsb_item');
        const a = e as AppError;
        if (!(a instanceof AppError)) throw e;
        skipped.push({ vehicleId, code: a.code === 'errors.validation' && a.fields ? Object.values(a.fields)[0] : a.code, values: a.values });
      }
    }
    return { created: created.length, skipped };
  }

  /** Dispensa justificada pelo supervisor: o veículo embarca sem tratamento (fica registrada como ordem "dispensada"). */
  async waive(facilityId: string, vehicleId: string, reason: string) {
    const { cfg } = await this.config(facilityId);
    const v = (await this.db.query(`SELECT * FROM cargo_vehicles WHERE id = $1 FOR UPDATE`, [vehicleId])).rows[0];
    if (!v || v.facility_id !== facilityId) throw invalid('vehicleId', 'roro.errors.vehicleNotFound');
    const regulation = v.flow === 'export' ? bmsbRegulation(v.pod_unlocode, cfg) : null;
    if (!regulation) throw invalid('vehicleId', 'roro.services.errors.notBmsbDest', { vin: v.vin, pod: v.pod_unlocode ?? '—' });
    const open = (await this.db.query(`SELECT number FROM roro_service_orders WHERE vehicle_id = $1 AND kind = 'bmsb' AND status IN ${OPEN}`, [v.id])).rows[0];
    if (open) throw conflict('roro.services.errors.openExists', { number: open.number });
    const number = `OS${new Date().getFullYear() % 100}-${String((await this.db.query(`SELECT nextval('roro_service_seq') n`)).rows[0].n).padStart(6, '0')}`;
    const o = (
      await this.db.query(
        `INSERT INTO roro_service_orders (tenant_id, facility_id, number, kind, vehicle_id, status, bmsb_method, regulation, waiver_reason, requested_by, done_at)
         VALUES (${TENANT}, $1, $2, 'bmsb', $3, 'waived', $4, $5, $6, ${USER}, now()) RETURNING *`,
        [facilityId, number, v.id, bmsbMethodFor(v.unit_type), regulation, reason],
      )
    ).rows[0];
    await this.event(o, { action: 'waived', number, reason });
    return o.id as string;
  }

  // ------------------------------------------------------------------ inventário de apoio
  async assets(facilityId: string): Promise<SupportAsset[]> {
    await this.roro.facility(facilityId);
    const a = (await this.db.query(`SELECT * FROM roro_support_assets WHERE facility_id = $1 ORDER BY active DESC, kind, code`, [facilityId])).rows;
    const m = (
      await this.db.query(
        `SELECT * FROM (SELECT x.*, u.name AS user_name, row_number() OVER (PARTITION BY x.asset_id ORDER BY x.at DESC) rn
           FROM roro_asset_moves x LEFT JOIN users u ON u.id = x.user_id WHERE x.asset_id = ANY ($1)) y WHERE rn <= 5 ORDER BY at DESC`,
        [a.map((x) => x.id)],
      )
    ).rows;
    return a.map((x) => ({
      id: x.id,
      kind: x.kind,
      code: x.code,
      name: x.name,
      unit: x.unit,
      qty: Number(x.qty),
      minQty: num(x.min_qty),
      low: x.min_qty != null && Number(x.qty) <= Number(x.min_qty),
      status: x.status,
      holder: x.holder,
      holderAt: iso(x.holder_at),
      notes: x.notes,
      active: x.active,
      moves: m.filter((y) => y.asset_id === x.id).map((y) => ({ kind: y.kind, qty: num(y.qty), party: y.party, reason: y.reason, user: y.user_name, at: iso(y.at)! })),
    }));
  }
  async addAsset(i: { facilityId: string; kind: string; code: string; name: string; unit: string | null; qty: number; minQty: number | null; notes: string | null }) {
    await this.roro.facility(i.facilityId);
    const qty = i.kind === 'consumable' ? i.qty : 1;
    const r = await this.db.query(
      `INSERT INTO roro_support_assets (tenant_id, facility_id, kind, code, name, unit, qty, min_qty, notes) VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (facility_id, code) DO NOTHING RETURNING id`,
      [i.facilityId, i.kind, i.code, i.name, i.unit, qty, i.kind === 'consumable' ? i.minQty : null, i.notes],
    );
    if (!r.rowCount) throw invalid('code', 'roro.support.errors.codeTaken', { code: i.code });
    if (i.kind === 'consumable' && qty > 0) await this.db.query(`INSERT INTO roro_asset_moves (tenant_id, asset_id, kind, qty, reason, user_id) VALUES (${TENANT}, $1, 'in', $2, 'Saldo inicial', ${USER})`, [r.rows[0].id, qty]);
    return r.rows[0].id as string;
  }
  async patchAsset(id: string, p: Record<string, unknown>) {
    const a = (await this.db.query(`SELECT * FROM roro_support_assets WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!a) throw assetNotFound();
    const cols: Record<string, string> = { code: 'code', name: 'name', unit: 'unit', minQty: 'min_qty', notes: 'notes', status: 'status', active: 'active' };
    const set: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, c] of Object.entries(cols)) if (k in p) set.push(`${c} = $${vals.push(p[k])}`);
    if (p.status && a.status === 'in_use') throw conflict('roro.support.errors.inUse', { holder: a.holder });
    if (!set.length) return;
    try {
      await this.db.query(`UPDATE roro_support_assets SET ${set.join(', ')} WHERE id = $1`, vals);
    } catch (e: any) {
      if (e.code === '23505') throw invalid('code', 'roro.support.errors.codeTaken', { code: p.code });
      throw e;
    }
  }
  /** Entrada/saída de consumível; retirada/devolução de booster ou ferramenta; manutenção. */
  async moveAsset(id: string, m: { kind: string; qty: number | null; party: string | null; reason: string | null }) {
    const a = (await this.db.query(`SELECT * FROM roro_support_assets WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!a || !a.active) throw assetNotFound();
    const unit = a.kind !== 'consumable';
    if (m.kind === 'in' || m.kind === 'out') {
      if (unit) throw conflict('roro.support.errors.notConsumable');
      const q = Number(m.qty);
      if (m.kind === 'out' && q > Number(a.qty)) throw conflict('roro.support.errors.noStock', { qty: Number(a.qty), unit: a.unit ?? '' });
      await this.db.query(`UPDATE roro_support_assets SET qty = qty + $2 WHERE id = $1`, [id, m.kind === 'in' ? q : -q]);
    } else {
      if (!unit) throw conflict('roro.support.errors.consumable');
      if (m.kind === 'checkout') {
        if (a.status !== 'available') throw conflict(a.status === 'in_use' ? 'roro.support.errors.inUse' : 'roro.support.errors.inMaintenance', { holder: a.holder });
        await this.db.query(`UPDATE roro_support_assets SET status = 'in_use', holder = $2, holder_at = now() WHERE id = $1`, [id, m.party]);
      } else if (m.kind === 'return') {
        if (a.status === 'available') throw conflict('roro.support.errors.notOut');
        await this.db.query(`UPDATE roro_support_assets SET status = 'available', holder = NULL, holder_at = NULL WHERE id = $1`, [id]);
      } else {
        if (a.status === 'in_use') throw conflict('roro.support.errors.inUse', { holder: a.holder });
        await this.db.query(`UPDATE roro_support_assets SET status = 'maintenance', holder = NULL, holder_at = now() WHERE id = $1`, [id]);
      }
    }
    await this.db.query(`INSERT INTO roro_asset_moves (tenant_id, asset_id, kind, qty, party, reason, user_id) VALUES (${TENANT}, $1, $2, $3, $4, $5, ${USER})`, [
      id, m.kind, unit ? null : m.qty, m.party ?? (m.kind === 'return' ? a.holder : null), m.reason,
    ]);
  }

  // ------------------------------------------------------------------ habilitações
  async certifications(facilityId: string, all = false): Promise<Certification[]> {
    const { tz } = await this.config(facilityId);
    const r = await this.db.query(
      `SELECT c.*, (c.valid_until - (now() AT TIME ZONE $2)::date) AS days FROM roro_certifications c
        WHERE c.facility_id = $1 ${all ? '' : 'AND c.active'} ORDER BY c.valid_until, c.person_name`,
      [facilityId, tz],
    );
    const d = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);
    return r.rows.map((c) => ({
      id: c.id,
      personName: c.person_name,
      personDoc: c.person_doc,
      competence: c.competence,
      documentNo: c.document_no,
      issuedOn: d(c.issued_on),
      validUntil: d(c.valid_until)!,
      days: c.days,
      state: c.days < 0 ? 'expired' : c.days <= 30 ? 'expiring' : 'valid',
      notes: c.notes,
      active: c.active,
    }));
  }
  async addCertification(i: { facilityId: string; personName: string; personDoc: string | null; competence: string; documentNo: string | null; issuedOn: string | null; validUntil: string; notes: string | null }) {
    await this.roro.facility(i.facilityId);
    if (i.issuedOn && i.issuedOn > i.validUntil) throw invalid('validUntil', 'roro.support.errors.validBeforeIssue');
    const r = await this.db.query(
      `INSERT INTO roro_certifications (tenant_id, facility_id, person_name, person_doc, competence, document_no, issued_on, valid_until, notes)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [i.facilityId, i.personName, i.personDoc, i.competence, i.documentNo, i.issuedOn, i.validUntil, i.notes],
    );
    return r.rows[0].id as string;
  }
  async patchCertification(id: string, p: Record<string, unknown>) {
    const c = (await this.db.query(`SELECT * FROM roro_certifications WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!c) throw certNotFound();
    const cols: Record<string, string> = {
      personName: 'person_name', personDoc: 'person_doc', competence: 'competence', documentNo: 'document_no', issuedOn: 'issued_on', validUntil: 'valid_until', notes: 'notes', active: 'active',
    };
    const set: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, col] of Object.entries(cols)) if (k in p) set.push(`${col} = $${vals.push(p[k])}`);
    if (!set.length) return;
    const issued = 'issuedOn' in p ? p.issuedOn : c.issued_on && new Date(c.issued_on).toISOString().slice(0, 10);
    const until = 'validUntil' in p ? p.validUntil : new Date(c.valid_until).toISOString().slice(0, 10);
    if (issued && until && String(issued) > String(until)) throw invalid('validUntil', 'roro.support.errors.validBeforeIssue');
    await this.db.query(`UPDATE roro_certifications SET ${set.join(', ')} WHERE id = $1`, vals);
  }
}

import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  OPEN_REQUEST_STATUSES,
  REQUEST_STATUSES,
  REQUEST_TYPE_CODES,
  UPLOAD_MAX_BYTES,
  checkRequestData,
  filesRequired,
  requestContainers,
  requestCreateSchema,
  requestDecisionSchema,
  requestKey,
  requestReplySchema,
  requestSpec,
  requestTypesFor,
  type RequestStatus,
  type ServiceRequest,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { FileStorage, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { sendFileHeaders } from '../drivers/drivers.controller';
import { actor, ownedBy, type Actor } from '../sav/actor';

const notFound = () => new AppError('requests.errors.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: notFound });
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const like = (q: string) => `%${q.toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const PAGE = 50;

const listQuery = z.object({
  type: z.enum(REQUEST_TYPE_CODES as [string, ...string[]]).optional().or(z.literal('').transform(() => undefined)),
  status: z.enum([...REQUEST_STATUSES, 'open', 'all'] as [string, ...string[]]).optional().default('open'),
  q: z.string().trim().max(60).optional().default(''),
  page: z.coerce.number().int().min(1).optional().default(1),
});
const filesInterceptor = FilesInterceptor('file', 5, { limits: { fileSize: UPLOAD_MAX_BYTES, files: 5, fields: 5 } });

/** Para onde cada passo leva a solicitação (e de onde pode sair). */
const TRANSITIONS: Record<string, { from: RequestStatus[]; to: RequestStatus }> = {
  accept: { from: ['submitted', 'needs_info'], to: 'accepted' },
  ask_info: { from: ['submitted', 'accepted'], to: 'needs_info' },
  refuse: { from: ['submitted', 'needs_info', 'accepted'], to: 'refused' },
  done: { from: ['submitted', 'accepted'], to: 'done' },
};

/**
 * Solicitações ao terminal (fase 3). Quem pede (requests.create) vê as da própria empresa e,
 * no caso do despachante, as feitas em nome dos clientes que o autorizaram; a equipe
 * (requests.handle) atende a fila. Os campos de cada tipo vêm de packages/shared/src/requests.ts.
 */
@Controller('requests')
export class RequestsController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly storage: FileStorage,
    private readonly i18n: I18nService,
  ) {}

  // -------------------------------------------------------------------
  // Quem pede
  // -------------------------------------------------------------------
  @RequirePermission('requests.create')
  @Get('options')
  options(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const clients = a.companyType === 'customs_broker' && a.owners.length > 1
        ? (await db.query(`SELECT id, COALESCE(trade_name, legal_name) AS name, cnpj FROM companies WHERE id = ANY($1::uuid[]) AND id <> $2 ORDER BY 2`, [a.owners, a.companyId])).rows
        : [];
      const visits = await db.query(
        `SELECT v.id, vs.name || ' · ' || COALESCE(v.voyage_out, v.voyage_in, '') AS label
           FROM vessel_visits v JOIN vessels vs ON vs.id = v.vessel_id
          WHERE v.phase IN ('created','inbound','arrived','working','completed') AND NOT v.no_client_access
          ORDER BY COALESCE(v.eta, v.created_at) DESC LIMIT 80`,
      );
      const lines = await db.query(`SELECT id, COALESCE(trade_name, legal_name) AS label FROM companies WHERE company_type = 'shipping_line' AND status = 'active' ORDER BY 2`);
      return {
        types: requestTypesFor(a.companyType),
        company: { name: a.companyName, cnpj: a.companyCnpj },
        clients,
        visits: visits.rows,
        lines: lines.rows,
      };
    });
  }

  @RequirePermission('requests.create')
  @Get()
  mine(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => this.list(db, await actor(db), q));
  }

  @RequirePermission('requests.create')
  @Get(':id')
  mineOne(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<ServiceRequest> {
    return this.tdb.run(ctx, async (db) => this.detail(db, await this.visible(db, id)));
  }

  @RequirePermission('requests.create')
  @Post()
  @UseInterceptors(filesInterceptor)
  create(@Ctx() ctx: RequestContext, @Body() body: unknown, @UploadedFiles() files: Upload[] | undefined): Promise<ServiceRequest> {
    // multipart: os dados vêm em "payload" (JSON) e os anexos em "file"
    const raw = body && typeof body === 'object' && typeof (body as { payload?: unknown }).payload === 'string' ? safeJson((body as { payload: string }).payload) : body;
    const input = parse(requestCreateSchema, raw);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const spec = requestSpec(input.type)!;
      if (a.staff || !(spec.who as readonly string[]).includes(a.companyType ?? '')) throw new AppError('requests.errors.notForYou', HttpStatus.FORBIDDEN);
      const { data, fields } = checkRequestData(input.type, input.data);
      if (spec.term && !input.termAccepted) fields.termAccepted = 'requests.errors.term';
      if (input.clientCompanyId && (!a.owners.includes(input.clientCompanyId) || input.clientCompanyId === a.companyId)) fields.clientCompanyId = 'requests.errors.notYourClient';
      if (filesRequired(spec, data) && !files?.length) fields.file = 'requests.errors.fileRequired';
      if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
      const fac = await db.query(`SELECT 1 FROM facilities WHERE id = $1`, [input.facilityId]);
      if (!fac.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
      await this.checkRefs(db, input.type, data, input.facilityId);

      const key = requestKey(input.type, data);
      const dup = await db.query(
        `SELECT number FROM service_requests WHERE type = $1 AND requester_company_id = $2 AND key_value = $3 AND status = ANY($4::text[])`,
        [input.type, a.companyId, key, OPEN_REQUEST_STATUSES],
      );
      if (dup.rowCount) throw new AppError('requests.errors.duplicate', HttpStatus.CONFLICT, { type: 'requests.errors.duplicate' }, { number: dup.rows[0].number });

      const r = await db.query(
        `INSERT INTO service_requests (tenant_id, facility_id, number, type, requester_company_id, client_company_id, created_by, data, key_value,
                                       container_numbers, vessel_visit_id, notes, term_accepted_at)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, next_sav_number('SR'), $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $11 THEN now() END)
         RETURNING id`,
        [
          input.facilityId, input.type, a.companyId, input.clientCompanyId ?? null, a.userId, JSON.stringify(data), key,
          requestContainers(input.type, data), (data.vesselVisitId as string | null) ?? null, input.notes ?? null, !!spec.term,
        ],
      );
      const id = r.rows[0].id as string;
      await this.event(db, id, 'created', 'submitted', input.notes ?? null, a);
      for (const f of files ?? []) await this.saveFile(db, ctx, id, f, a);
      return this.detail(db, id);
    });
  }

  @RequirePermission('requests.create')
  @Post(':id/cancel')
  cancel(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<ServiceRequest> {
    const notes = parse(z.object({ notes: z.string().trim().max(1000).optional().nullable() }), body ?? {}).notes ?? null;
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const r = await this.visible(db, id);
      const cur = (await db.query(`SELECT status FROM service_requests WHERE id = $1 FOR UPDATE`, [r])).rows[0];
      if (!['submitted', 'needs_info'].includes(cur.status)) throw new AppError('requests.errors.locked', HttpStatus.CONFLICT);
      await db.query(`UPDATE service_requests SET status = 'cancelled' WHERE id = $1`, [r]);
      await this.event(db, r, 'cancel', 'cancelled', notes, a);
      return this.detail(db, r);
    });
  }

  /** Resposta do solicitante; quando o terminal pediu correção, pode mandar os dados corrigidos e volta para a fila. */
  @RequirePermission('requests.create')
  @Post(':id/reply')
  reply(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<ServiceRequest> {
    const input = parse(requestReplySchema, body);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const rid = await this.visible(db, id);
      const cur = (await db.query(`SELECT type, status FROM service_requests WHERE id = $1 FOR UPDATE`, [rid])).rows[0];
      if (!OPEN_REQUEST_STATUSES.includes(cur.status)) throw new AppError('requests.errors.locked', HttpStatus.CONFLICT);
      let next: RequestStatus = cur.status;
      if (input.data) {
        if (cur.status !== 'needs_info') throw new AppError('requests.errors.notAskedToFix', HttpStatus.CONFLICT);
        const { data, fields } = checkRequestData(cur.type, input.data);
        if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
        const fac = (await db.query(`SELECT facility_id FROM service_requests WHERE id = $1`, [rid])).rows[0].facility_id;
        await this.checkRefs(db, cur.type, data, fac);
        await db.query(
          `UPDATE service_requests SET data = $2, key_value = $3, container_numbers = $4, vessel_visit_id = $5 WHERE id = $1`,
          [rid, JSON.stringify(data), requestKey(cur.type, data), requestContainers(cur.type, data), (data.vesselVisitId as string | null) ?? null],
        );
      }
      if (cur.status === 'needs_info') next = 'submitted';
      if (next !== cur.status) await db.query(`UPDATE service_requests SET status = $2 WHERE id = $1`, [rid, next]);
      await this.event(db, rid, 'reply', next, input.notes, a);
      return this.detail(db, rid);
    });
  }

  @RequirePermission('requests.create')
  @Post(':id/files')
  @UseInterceptors(filesInterceptor)
  addFile(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @UploadedFiles() files: Upload[] | undefined): Promise<ServiceRequest> {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const rid = await this.visible(db, id);
      await this.uploadMany(db, ctx, rid, files, a);
      return this.detail(db, rid);
    });
  }

  @RequirePermission('requests.create')
  @Get(':id/files/:fileId')
  async file(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Param('fileId', uuid) fileId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.tdb.run(ctx, async (db) => this.fileRow(db, await this.visible(db, id), fileId));
    sendFileHeaders(res, f.content_type, f.file_name);
    return new StreamableFile(this.storage.open(ctx.tenantId, f.file_key));
  }

  // -------------------------------------------------------------------
  // Fila do terminal
  // -------------------------------------------------------------------
  @RequirePermission('requests.handle')
  @Get('queue/list')
  queue(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const res = await this.list(db, await actor(db), q);
      const counts = await db.query(`SELECT type, count(*)::int AS n FROM service_requests WHERE status IN ('submitted','needs_info') GROUP BY type`);
      return { ...res, waiting: Object.fromEntries(counts.rows.map((r) => [r.type, r.n])) };
    });
  }

  @RequirePermission('requests.handle')
  @Get('queue/:id')
  queueOne(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<ServiceRequest> {
    return this.tdb.run(ctx, async (db) => {
      if (!(await db.query(`SELECT 1 FROM service_requests WHERE id = $1`, [id])).rowCount) throw notFound();
      return this.detail(db, id);
    });
  }

  @RequirePermission('requests.handle')
  @Post('queue/:id/decide')
  decide(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<ServiceRequest> {
    const input = parse(requestDecisionSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      const cur = (await db.query(`SELECT id, type, status FROM service_requests WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!cur) throw notFound();
      const tr = TRANSITIONS[input.action];
      if (!tr.from.includes(cur.status)) throw new AppError('requests.errors.locked', HttpStatus.CONFLICT);
      const spec = requestSpec(cur.type);
      if (input.action === 'accept' && spec?.scheduled && !input.scheduledFor)
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { scheduledFor: 'requests.errors.dateRequired' });
      await db.query(
        `UPDATE service_requests SET status = $2, last_notes = COALESCE($3, last_notes), handled_by = $4, decided_at = now(),
                scheduled_for = CASE WHEN $2 = 'accepted' THEN $5::timestamptz ELSE scheduled_for END
          WHERE id = $1`,
        [id, tr.to, input.notes ?? null, a.userId, input.scheduledFor ?? null],
      );
      await this.event(db, id, input.action, tr.to, input.notes ?? null, a);
      await this.notify(db, id, tr.to, input.notes ?? null);
      return this.detail(db, id);
    });
  }

  @RequirePermission('requests.handle')
  @Post('queue/:id/files')
  @UseInterceptors(filesInterceptor)
  queueFile(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @UploadedFiles() files: Upload[] | undefined): Promise<ServiceRequest> {
    return this.tdb.run(ctx, async (db) => {
      const a = await actor(db);
      if (!(await db.query(`SELECT 1 FROM service_requests WHERE id = $1`, [id])).rowCount) throw notFound();
      await this.uploadMany(db, ctx, id, files, a);
      return this.detail(db, id);
    });
  }

  @RequirePermission('requests.handle')
  @Get('queue/:id/files/:fileId')
  async queueFileGet(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Param('fileId', uuid) fileId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.tdb.run(ctx, (db) => this.fileRow(db, id, fileId));
    sendFileHeaders(res, f.content_type, f.file_name);
    return new StreamableFile(this.storage.open(ctx.tenantId, f.file_key));
  }

  // -------------------------------------------------------------------
  private async visible(db: PoolClient, id: string): Promise<string> {
    const a = await actor(db);
    const params: unknown[] = [id];
    const r = await db.query(`SELECT id FROM service_requests r WHERE id = $1 AND ${ownedBy(a, ['r.requester_company_id', 'r.client_company_id'], params)}`, params);
    if (!r.rowCount) throw notFound();
    return id;
  }

  /** Referências que só o banco confere: escala, armador e, quando o pedido é por contêiner, se ele está no terminal. */
  private async checkRefs(db: PoolClient, type: string, data: Record<string, unknown>, facilityId: string) {
    const fields: Record<string, string> = {};
    if (data.vesselVisitId && !(await db.query(`SELECT 1 FROM vessel_visits WHERE id = $1`, [data.vesselVisitId])).rowCount) fields['data.vesselVisitId'] = 'catalog.invalidRef';
    if (data.lineId && !(await db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'shipping_line'`, [data.lineId])).rowCount) fields['data.lineId'] = 'catalog.invalidRef';
    const inYard = ['positioning', 'unstuffing_warehouse', 'unstuffing_ddc', 'export_transfer'].includes(type);
    if (inYard) {
      const ctrs = requestContainers(type, data);
      if (ctrs.length) {
        const there = await db.query(
          `SELECT DISTINCT container_number FROM yard_inventory WHERE facility_id = $1 AND departed_at IS NULL AND container_number = ANY($2::text[])`,
          [facilityId, ctrs],
        );
        const found = new Set(there.rows.map((r) => r.container_number));
        const spec = requestSpec(type)!;
        for (const f of spec.fields) {
          const v = data[f.name];
          if (f.kind === 'container' && typeof v === 'string' && !found.has(v)) fields[`data.${f.name}`] = 'requests.errors.notInYard';
          if (f.kind === 'containers' && Array.isArray(v) && v.some((c) => !found.has(String(c)))) fields[`data.${f.name}`] = 'requests.errors.notInYard';
          if (f.kind === 'rows' && Array.isArray(v))
            (v as Record<string, unknown>[]).forEach((row, i) => {
              for (const sf of f.of ?? []) if (sf.kind === 'container' && row[sf.name] && !found.has(String(row[sf.name]))) fields[`data.${f.name}.${i}.${sf.name}`] = 'requests.errors.notInYard';
            });
        }
      }
    }
    if (type === 'early_receipt' && typeof data.intendedAt === 'string' && Date.parse(data.intendedAt) < Date.now()) fields['data.intendedAt'] = 'requests.errors.past';
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
  }

  private async event(db: PoolClient, id: string, action: string, status: string | null, notes: string | null, a: Actor) {
    await db.query(
      `INSERT INTO service_request_events (tenant_id, request_id, action, status, notes, user_id, by_terminal)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6)`,
      [id, action, status, notes, a.userId, a.staff],
    );
  }

  private async uploadMany(db: PoolClient, ctx: RequestContext, id: string, files: Upload[] | undefined, a: Actor) {
    if (!files?.length) throw new AppError('files.required', HttpStatus.BAD_REQUEST, { file: 'files.required' });
    const n = (await db.query(`SELECT count(*)::int AS n FROM service_request_files WHERE request_id = $1`, [id])).rows[0].n;
    if (n + files.length > 10) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { file: 'requests.errors.tooManyFiles' });
    for (const f of files) await this.saveFile(db, ctx, id, f, a);
    await this.event(db, id, 'file', null, files.map((f) => f.originalname).join(', ').slice(0, 300), a);
  }

  private async saveFile(db: PoolClient, ctx: RequestContext, id: string, f: Upload, a: Actor) {
    const s = await this.storage.save(ctx.tenantId, `requests/${id}`, f);
    await db.query(
      `INSERT INTO service_request_files (tenant_id, request_id, file_key, file_name, content_type, size_bytes, sha256, uploaded_by, by_terminal)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, s.key, s.fileName, s.contentType, s.sizeBytes, s.sha256, a.userId, a.staff],
    );
  }

  private async fileRow(db: PoolClient, id: string, fileId: string) {
    const f = (await db.query(`SELECT file_key, file_name, content_type FROM service_request_files WHERE id = $1 AND request_id = $2`, [fileId, id])).rows[0];
    if (!f) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    return f;
  }

  /** Avisa os usuários ativos da empresa que pediu, no idioma de cada um. */
  private async notify(db: PoolClient, id: string, status: RequestStatus, notes: string | null) {
    const r = (await db.query(`SELECT number, type, requester_company_id, scheduled_for, f.timezone FROM service_requests s JOIN facilities f ON f.id = s.facility_id WHERE s.id = $1`, [id])).rows[0];
    const users = await db.query(`SELECT id, locale FROM users WHERE company_id = $1 AND status = 'active' AND deleted_at IS NULL`, [r.requester_company_id]);
    for (const u of users.rows) {
      const loc = u.locale ?? 'pt-BR';
      const when = r.scheduled_for && status === 'accepted'
        ? new Intl.DateTimeFormat(loc, { dateStyle: 'short', timeStyle: 'short', timeZone: r.timezone ?? 'America/Sao_Paulo' }).format(new Date(r.scheduled_for))
        : null;
      const parts = [when ? this.i18n.t(loc, 'requests.notify.when', { when }) : null, notes].filter(Boolean);
      await db.query(
        `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, 'in_app', 'request_update', $2, $3)`,
        [
          u.id,
          JSON.stringify({
            numero: r.number,
            tipo: this.i18n.t(loc, `requests.types.${r.type}`),
            situacao: this.i18n.t(loc, `requests.status.${status}`),
            mensagem: parts.join(' ') || this.i18n.t(loc, 'requests.notify.noNotes'),
            requestId: id,
          }),
          loc,
        ],
      );
    }
  }

  private async list(db: PoolClient, a: Actor, q: z.infer<typeof listQuery>) {
    const params: unknown[] = [];
    const conds = [ownedBy(a, ['r.requester_company_id', 'r.client_company_id'], params)];
    if (q.type) conds.push(`r.type = $${params.push(q.type)}`);
    if (q.status === 'open') conds.push(`r.status = ANY($${params.push(OPEN_REQUEST_STATUSES)}::text[])`);
    else if (q.status !== 'all') conds.push(`r.status = $${params.push(q.status)}`);
    if (q.q) {
      params.push(like(q.q));
      const p = `$${params.length}`;
      conds.push(`(r.number LIKE ${p} OR upper(COALESCE(r.key_value, '')) LIKE ${p} OR array_to_string(r.container_numbers, ' ') LIKE ${p} OR upper(rc.legal_name) LIKE ${p} OR upper(COALESCE(rc.trade_name, '')) LIKE ${p})`);
    }
    const where = conds.join(' AND ');
    const total = (await db.query(`SELECT count(*)::int AS n FROM service_requests r JOIN companies rc ON rc.id = r.requester_company_id WHERE ${where}`, params)).rows[0].n;
    params.push((q.page - 1) * PAGE);
    const ids = await db.query(
      `SELECT r.id FROM service_requests r JOIN companies rc ON rc.id = r.requester_company_id WHERE ${where}
        ORDER BY CASE r.status WHEN 'submitted' THEN 0 WHEN 'needs_info' THEN 1 WHEN 'accepted' THEN 2 ELSE 3 END, r.created_at ${a.staff ? 'ASC' : 'DESC'}
        LIMIT ${PAGE} OFFSET $${params.length}`,
      params,
    );
    return { total, items: await this.load(db, ids.rows.map((r) => r.id)) };
  }

  private async detail(db: PoolClient, id: string): Promise<ServiceRequest> {
    const [r] = await this.load(db, [id]);
    const ev = await db.query(
      `SELECT e.id, e.action, e.status, e.notes, e.by_terminal, e.created_at, u.name
         FROM service_request_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.request_id = $1 ORDER BY e.created_at, e.id`,
      [id],
    );
    const files = await db.query(`SELECT id, file_name, content_type, size_bytes, by_terminal, created_at FROM service_request_files WHERE request_id = $1 ORDER BY created_at`, [id]);
    return {
      ...r,
      events: ev.rows.map((e) => ({ id: e.id, action: e.action, status: e.status, notes: e.notes, by: e.name, byTerminal: e.by_terminal, at: iso(e.created_at)! })),
      files: files.rows.map((f) => ({ id: f.id, fileName: f.file_name, contentType: f.content_type, sizeBytes: f.size_bytes, byTerminal: f.by_terminal, uploadedAt: iso(f.created_at)! })),
    };
  }

  private async load(db: PoolClient, ids: string[]): Promise<ServiceRequest[]> {
    if (!ids.length) return [];
    const r = await db.query(
      `SELECT r.*, f.code AS facility_code, COALESCE(rc.trade_name, rc.legal_name) AS requester_name, rc.cnpj AS requester_cnpj,
              u.name AS user_name, u.email AS user_email, u.phone AS user_phone,
              COALESCE(cc.trade_name, cc.legal_name) AS client_name,
              vs.name || ' · ' || COALESCE(v.voyage_out, v.voyage_in, '') AS vessel_label
         FROM service_requests r
         JOIN facilities f ON f.id = r.facility_id
         JOIN companies rc ON rc.id = r.requester_company_id
         LEFT JOIN users u ON u.id = r.created_by
         LEFT JOIN companies cc ON cc.id = r.client_company_id
         LEFT JOIN vessel_visits v ON v.id = r.vessel_visit_id
         LEFT JOIN vessels vs ON vs.id = v.vessel_id
        WHERE r.id = ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(r.rows.map((x) => [x.id, x]));
    return ids.map((id) => byId.get(id)).filter(Boolean).map((x) => ({
      id: x.id,
      number: x.number,
      type: x.type,
      status: x.status,
      key: x.key_value,
      containers: x.container_numbers ?? [],
      data: x.data ?? {},
      notes: x.notes,
      facility: { id: x.facility_id, code: x.facility_code },
      requester: { id: x.requester_company_id, name: x.requester_name, cnpj: x.requester_cnpj, user: x.user_name, email: x.user_email, phone: x.user_phone },
      client: x.client_company_id ? { id: x.client_company_id, name: x.client_name } : null,
      vessel: x.vessel_visit_id ? { id: x.vessel_visit_id, label: x.vessel_label } : null,
      termAcceptedAt: iso(x.term_accepted_at),
      scheduledFor: iso(x.scheduled_for),
      lastNotes: x.last_notes,
      createdAt: iso(x.created_at)!,
      updatedAt: iso(x.updated_at)!,
    }));
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

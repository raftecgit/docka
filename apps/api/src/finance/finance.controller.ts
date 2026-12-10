import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  BILLING_AREAS,
  BILLING_FILE_KINDS,
  UPLOAD_MAX_BYTES,
  approvalSchema,
  billingFilesQuerySchema,
  billingQuerySchema,
  computeStorage,
  simulationSchema,
  storageTariffSchema,
  type BillingArea,
  type BillingDocument,
  type BillingPage,
  type BillingQuery,
  type StorageTariff,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { FileStorage, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { sendFileHeaders } from '../drivers/drivers.controller';
import { actor, type Actor } from '../sav/actor';
import { BillingImporter } from './billing-import';
import { demoPdf } from './demo-pdf';

const notFound = () => new AppError('finance.errors.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: notFound });
const day = (v: unknown) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const like = (q: string) => `%${q.toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const PAGE = 50;

/** O que cada perfil consulta (escopo: portal financeiro de importador, exportador, armador, operador logístico e TRA). */
const AREAS_BY_TYPE: Record<string, BillingArea[]> = {
  cargo_owner: ['import', 'export'],
  customs_broker: ['import', 'export'],
  shipping_line: ['shipping_line', 'export'],
  logistics_operator: ['export'],
  bonded_terminal: ['import'],
};
const SIMULATES = ['cargo_owner', 'customs_broker'];

interface Who {
  a: Actor;
  areas: BillingArea[];
  cnpjs: string[];
  roots: string[];
}

/**
 * Financeiro (fase 4). As notas vêm do sistema de billing (BillingImporter); aqui o cliente consulta as
 * notas pagas pelas empresas dele (ou pela raiz do CNPJ), baixa boletos e demonstrativos, aprova ou
 * contesta pré-faturas e simula a armazenagem pela tabela do terminal. A equipe (finance.manage)
 * carrega o billing, anexa arquivos e mantém a tabela.
 */
@Controller('finance')
export class FinanceController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly storage: FileStorage,
    private readonly importer: BillingImporter,
  ) {}

  // -------------------------------------------------------------------
  // Portal do cliente
  // -------------------------------------------------------------------
  @RequirePermission('finance.portal')
  @Get('me')
  me(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const w = await this.who(db);
      const companies = (await db.query(`SELECT id, COALESCE(trade_name, legal_name) AS name, cnpj FROM companies WHERE id = ANY($1::uuid[]) ORDER BY id = $2 DESC, 2`, [w.a.owners, w.a.companyId])).rows;
      return { areas: w.areas, simulate: SIMULATES.includes(w.a.companyType ?? ''), companies, fileKinds: BILLING_FILE_KINDS };
    });
  }

  @RequirePermission('finance.portal')
  @Get('documents')
  documents(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<BillingPage> {
    const q = parse(billingQuerySchema, query);
    return this.tdb.run(ctx, async (db) => {
      const w = await this.who(db);
      if (!w.areas.includes(q.area)) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      return this.list(db, q, w);
    });
  }

  @RequirePermission('finance.portal')
  @Post('documents/:id/approval')
  approve(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<BillingDocument> {
    const input = parse(approvalSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const w = await this.who(db);
      const doc = await this.visibleDoc(db, id, w);
      if (doc.status !== 'pre_invoice') throw new AppError('finance.errors.notPreInvoice', HttpStatus.CONFLICT);
      await db.query(`UPDATE billing_documents SET approval_status = $2, approval_notes = $3, approved_by = $4, approved_at = now() WHERE id = $1`, [
        id, input.decision, input.notes ?? null, w.a.userId,
      ]);
      return (await this.load(db, [id]))[0];
    });
  }

  @RequirePermission('finance.portal')
  @Get('documents/:id/files/:fileId')
  async file(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Param('fileId', uuid) fileId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.tdb.run(ctx, async (db) => {
      await this.visibleDoc(db, id, await this.who(db));
      return this.fileRow(db, id, fileId);
    });
    return this.send(ctx, res, f);
  }

  /** "Fatura Fácil": documentos emitidos (boletos, demonstrativos, NF…) das empresas da pessoa. */
  @RequirePermission('finance.portal')
  @Get('files')
  files(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const q = parse(billingFilesQuerySchema, query);
    return this.tdb.run(ctx, async (db) => {
      const w = await this.who(db);
      const params: unknown[] = [w.cnpjs];
      const conds = [`d.payer_cnpj = ANY($1::text[])`, `d.status <> 'cancelled'`];
      if (q.kind) conds.push(`f.kind = $${params.push(q.kind)}`);
      if (q.issuedFrom) conds.push(`d.issued_on >= $${params.push(q.issuedFrom)}`);
      if (q.issuedTo) conds.push(`d.issued_on <= $${params.push(q.issuedTo)}`);
      if (q.dueFrom) conds.push(`d.due_on >= $${params.push(q.dueFrom)}`);
      if (q.dueTo) conds.push(`d.due_on <= $${params.push(q.dueTo)}`);
      if (q.unpaid) conds.push(`d.paid_on IS NULL AND d.status IN ('issued','approved','pre_invoice')`);
      const where = conds.join(' AND ');
      const total = (await db.query(`SELECT count(*)::int AS n FROM billing_files f JOIN billing_documents d ON d.id = f.document_id WHERE ${where}`, params)).rows[0].n;
      params.push((q.page - 1) * PAGE);
      const r = await db.query(
        `SELECT f.id, f.kind, f.file_name, f.content_type, f.size_bytes, d.id AS doc_id, d.number, d.series, d.nfe, d.issued_on, d.due_on, d.paid_on,
                d.amount, d.currency, d.payer_cnpj, d.payer_name, d.status, d.area
           FROM billing_files f JOIN billing_documents d ON d.id = f.document_id
          WHERE ${where} ORDER BY d.issued_on DESC NULLS LAST, d.number, f.kind LIMIT ${PAGE} OFFSET $${params.length}`,
        params,
      );
      return {
        total,
        items: r.rows.map((x) => ({
          id: x.id,
          kind: x.kind,
          fileName: x.file_name,
          contentType: x.content_type,
          sizeBytes: x.size_bytes,
          document: {
            id: x.doc_id, number: x.number, series: x.series, nfe: x.nfe, issuedOn: day(x.issued_on), dueOn: day(x.due_on), paidOn: day(x.paid_on),
            amount: Number(x.amount), currency: x.currency, payer: { cnpj: x.payer_cnpj, name: x.payer_name }, status: x.status, area: x.area,
          },
        })),
      };
    });
  }

  // ---- simulação de armazenagem
  @RequirePermission('finance.portal')
  @Get('tariffs')
  tariffs(@Ctx() ctx: RequestContext, @Query('facilityId') facilityId: string | undefined) {
    return this.tdb.run(ctx, (db) => this.currentTariffs(db, facilityId));
  }

  /** Pré-preenche a simulação a partir de um documento aduaneiro do cliente (CIF, contêineres, entrada). */
  @RequirePermission('finance.portal')
  @Get('simulation-lookup')
  lookup(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const q = parse(z.object({ docType: z.string().trim().max(10), docNumber: z.string().trim().min(3).max(40) }), query);
    return this.tdb.run(ctx, async (db) => {
      const w = await this.who(db);
      const params: unknown[] = [q.docType.toUpperCase(), q.docNumber];
      let own = '';
      if (!w.a.staff) {
        params.push(w.a.owners);
        own = `AND (d.consignee_company_id = ANY($3::uuid[]) OR d.broker_company_id = ANY($3::uuid[]))`;
      }
      const d = (
        await db.query(
          `SELECT d.id, d.doc_type, d.number, d.cif_value_usd, CASE WHEN p.doc_type IN ('BL','CE') THEN p.number END AS bl_number, d.parent_id, vs.name AS vessel, COALESCE(v.voyage_in, v.voyage_out) AS voyage,
                  COALESCE(cc.trade_name, cc.legal_name) AS consignee, COALESCE(bc.trade_name, bc.legal_name) AS broker
             FROM customs_documents d
             LEFT JOIN customs_documents p ON p.id = d.parent_id
             LEFT JOIN vessel_visits v ON v.id = COALESCE(d.vessel_visit_id, p.vessel_visit_id) LEFT JOIN vessels vs ON vs.id = v.vessel_id
             LEFT JOIN companies cc ON cc.id = d.consignee_company_id LEFT JOIN companies bc ON bc.id = d.broker_company_id
            WHERE d.doc_type = $1 AND d.number = $2 ${own} LIMIT 1`,
          params,
        )
      ).rows[0];
      if (!d) throw new AppError('finance.errors.docNotFound', HttpStatus.NOT_FOUND);
      const units = await db.query(
        `SELECT u.container_number, min(y.arrived_at) AS arrived, max(left(y.iso_type, 1)) AS size
           FROM customs_document_units u LEFT JOIN yard_inventory y ON y.container_number = u.container_number
          WHERE u.document_id IN ($1::uuid, COALESCE($2::uuid, $1::uuid)) AND u.container_number IS NOT NULL GROUP BY u.container_number`,
        [d.id, d.parent_id],
      );
      const arrivals = units.rows.map((u) => u.arrived).filter(Boolean).map((x) => new Date(x).getTime());
      return {
        docType: d.doc_type,
        docNumber: d.number,
        cifUsd: d.cif_value_usd ? Number(d.cif_value_usd) : null,
        bl: d.bl_number,
        vessel: d.vessel ? `${d.vessel}${d.voyage ? ` · ${d.voyage}` : ''}` : null,
        consignee: d.consignee,
        broker: d.broker,
        entryDate: arrivals.length ? new Date(Math.min(...arrivals)).toISOString().slice(0, 10) : null,
        qty20: units.rows.filter((u) => u.size === '2').length,
        qty40: units.rows.filter((u) => u.size && u.size !== '2').length,
        containers: units.rows.map((u) => u.container_number),
      };
    });
  }

  @RequirePermission('finance.portal')
  @Post('simulations')
  simulate(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(simulationSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const w = await this.who(db);
      if (!w.a.staff && !SIMULATES.includes(w.a.companyType ?? '')) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      const t = (
        await db.query(
          `SELECT id, name, valid_from, currency, periods, extras FROM storage_tariffs
            WHERE facility_id = $1 AND regime = $2 AND active AND valid_from <= $3 AND (valid_to IS NULL OR valid_to >= $3)
            ORDER BY valid_from DESC LIMIT 1`,
          [input.facilityId, input.regime, input.entryDate],
        )
      ).rows[0];
      if (!t) throw new AppError('finance.errors.noTariff', HttpStatus.CONFLICT, { entryDate: 'finance.errors.noTariff' });
      const result = computeStorage({ id: t.id, name: t.name, validFrom: day(t.valid_from)!, currency: t.currency, periods: t.periods, extras: t.extras }, input);
      const r = await db.query(
        `INSERT INTO storage_simulations (tenant_id, facility_id, tariff_id, company_id, created_by, input, result, total)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
        [input.facilityId, t.id, w.a.companyId, w.a.userId, JSON.stringify(input), JSON.stringify(result), result.total],
      );
      return { id: r.rows[0].id, createdAt: iso(r.rows[0].created_at), input, result };
    });
  }

  /** Cálculos realizados (escopo: "cálculos realizados de/até"). */
  @RequirePermission('finance.portal')
  @Get('simulations')
  simulations(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), query);
    return this.tdb.run(ctx, async (db) => {
      const w = await this.who(db);
      const params: unknown[] = [];
      const conds = [w.a.staff ? 'true' : `s.company_id = ANY($${params.push(w.a.owners)}::uuid[])`];
      if (q.from) conds.push(`s.created_at >= $${params.push(q.from)}::date`);
      if (q.to) conds.push(`s.created_at < $${params.push(q.to)}::date + 1`);
      const r = await db.query(
        `SELECT s.id, s.input, s.result, s.total, s.created_at, u.name AS by FROM storage_simulations s LEFT JOIN users u ON u.id = s.created_by
          WHERE ${conds.join(' AND ')} ORDER BY s.created_at DESC LIMIT 100`,
        params,
      );
      return r.rows.map((x) => ({ id: x.id, input: x.input, result: x.result, total: Number(x.total), createdAt: iso(x.created_at), by: x.by }));
    });
  }

  // -------------------------------------------------------------------
  // Equipe: base financeira e tabela de armazenagem
  // -------------------------------------------------------------------
  @RequirePermission('finance.manage')
  @Get('admin/documents')
  adminDocuments(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<BillingPage> {
    const q = parse(billingQuerySchema.extend({ area: z.enum([...BILLING_AREAS, 'all'] as [string, ...string[]]).default('all') }), query);
    return this.tdb.run(ctx, async (db) => this.list(db, q as BillingQuery | (Omit<BillingQuery, 'area'> & { area: 'all' }), null));
  }

  @RequirePermission('finance.manage')
  @Post('admin/import')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1 } }))
  import(@Ctx() ctx: RequestContext, @UploadedFile() file: Upload | undefined) {
    if (!file?.buffer?.length) throw new AppError('files.required', HttpStatus.BAD_REQUEST, { file: 'files.required' });
    if (!/\.(csv|json|txt)$/i.test(file.originalname)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { file: 'finance.errors.badFile' });
    return this.tdb.run(ctx, (db) => this.importer.importData(db, ctx.tenantId, file.originalname, file.buffer, 'upload', ctx.userId));
  }

  /** Lê agora a pasta do billing no servidor (a leitura automática roda a cada EDI_POLL_SECONDS). */
  @RequirePermission('finance.manage')
  @Post('admin/poll')
  async poll(@Ctx() ctx: RequestContext) {
    const done = await this.importer.pollAll(ctx.tenantId);
    return { folder: this.importer.folder(ctx.tenantId), imports: done };
  }

  @RequirePermission('finance.manage')
  @Get('admin/imports')
  imports(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => {
      const r = await db.query(
        `SELECT i.*, u.name AS by FROM billing_imports i LEFT JOIN users u ON u.id = i.created_by ORDER BY i.created_at DESC LIMIT 50`,
      );
      return {
        folder: this.importer.folder(ctx.tenantId),
        pollSeconds: this.importer.pollSeconds,
        items: r.rows.map((x) => ({
          id: x.id, source: x.source, fileName: x.file_name, rowsTotal: x.rows_total, rowsOk: x.rows_ok, filesOk: x.files_ok,
          errors: x.errors, by: x.by, createdAt: iso(x.created_at),
        })),
      };
    });
  }

  @RequirePermission('finance.manage')
  @Post('admin/documents/:id/files')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 3 } }))
  attach(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @UploadedFile() file: Upload | undefined, @Body() body: unknown): Promise<BillingDocument> {
    const { kind } = parse(z.object({ kind: z.enum(BILLING_FILE_KINDS, { message: 'validation.invalid' }) }), body);
    return this.tdb.run(ctx, async (db) => {
      if (!(await db.query(`SELECT 1 FROM billing_documents WHERE id = $1`, [id])).rowCount) throw notFound();
      if (!file?.buffer?.length) throw new AppError('files.required', HttpStatus.BAD_REQUEST, { file: 'files.required' });
      await this.importer.attach(db, ctx.tenantId, id, kind, file.originalname, file.buffer, null);
      return (await this.load(db, [id]))[0];
    });
  }

  @RequirePermission('finance.manage')
  @Get('admin/documents/:id/files/:fileId')
  async adminFile(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Param('fileId', uuid) fileId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.tdb.run(ctx, (db) => this.fileRow(db, id, fileId));
    return this.send(ctx, res, f);
  }

  /** Respostas dos clientes às pré-faturas, para o billing ler (CSV ";"). */
  @RequirePermission('finance.manage')
  @Get('admin/approvals.csv')
  async approvals(@Ctx() ctx: RequestContext, @Res({ passthrough: true }) res: Response) {
    const rows = await this.tdb.run(ctx, async (db) =>
      (
        await db.query(
          `SELECT d.external_id, d.number, d.payer_cnpj, d.approval_status, d.approval_notes, d.approved_at, u.name, u.email
             FROM billing_documents d LEFT JOIN users u ON u.id = d.approved_by
            WHERE d.approval_status IS NOT NULL ORDER BY d.approved_at DESC LIMIT 5000`,
        )
      ).rows,
    );
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
      return /[;"\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
    };
    const csv = ['id_billing;numero_nf;cnpj_sacado;resposta;observacao;respondido_em;respondido_por;email']
      .concat(rows.map((r) => [r.external_id, r.number, r.payer_cnpj, r.approval_status, r.approval_notes, r.approved_at, r.name, r.email].map(cell).join(';')))
      .join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="respostas-pre-faturas.csv"');
    return '﻿' + csv;
  }

  @RequirePermission('finance.manage')
  @Get('admin/tariffs')
  adminTariffs(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, async (db) => this.tariffRows(db, 'true', []));
  }

  @RequirePermission('finance.manage')
  @Post('admin/tariffs')
  createTariff(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<StorageTariff> {
    const t = parse(storageTariffSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await this.assertNoOverlap(db, t, null);
      const r = await db.query(
        `INSERT INTO storage_tariffs (tenant_id, facility_id, regime, name, valid_from, valid_to, periods, extras, notes, active)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [t.facilityId, t.regime, t.name, t.validFrom, t.validTo ?? null, JSON.stringify(t.periods), JSON.stringify(t.extras), t.notes ?? null, t.active],
      );
      return (await this.tariffRows(db, 't.id = $1', [r.rows[0].id]))[0];
    });
  }

  @RequirePermission('finance.manage')
  @Put('admin/tariffs/:id')
  updateTariff(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<StorageTariff> {
    const t = parse(storageTariffSchema, body);
    return this.tdb.run(ctx, async (db) => {
      if (!(await db.query(`SELECT 1 FROM storage_tariffs WHERE id = $1`, [id])).rowCount) throw notFound();
      await this.assertNoOverlap(db, t, id);
      await db.query(
        `UPDATE storage_tariffs SET facility_id = $2, regime = $3, name = $4, valid_from = $5, valid_to = $6, periods = $7, extras = $8, notes = $9, active = $10 WHERE id = $1`,
        [id, t.facilityId, t.regime, t.name, t.validFrom, t.validTo ?? null, JSON.stringify(t.periods), JSON.stringify(t.extras), t.notes ?? null, t.active],
      );
      return (await this.tariffRows(db, 't.id = $1', [id]))[0];
    });
  }

  // -------------------------------------------------------------------
  private async who(db: PoolClient): Promise<Who> {
    const a = await actor(db);
    const cnpjs = a.owners.length ? (await db.query(`SELECT cnpj FROM companies WHERE id = ANY($1::uuid[]) AND cnpj IS NOT NULL`, [a.owners])).rows.map((r) => r.cnpj as string) : [];
    return { a, areas: a.staff ? [...BILLING_AREAS] : AREAS_BY_TYPE[a.companyType ?? ''] ?? [], cnpjs, roots: [...new Set(cnpjs.filter((c) => c.length === 14).map((c) => c.slice(0, 8)))] };
  }

  /** Visível: o sacado é uma das empresas da pessoa (ou, com "raiz", qualquer filial delas). */
  private payerCond(w: Who | null, params: unknown[], root: boolean): string {
    if (!w || w.a.staff) return 'true';
    if (root) return `(d.payer_cnpj = ANY($${params.push(w.cnpjs)}::text[]) OR left(d.payer_cnpj, 8) = ANY($${params.push(w.roots)}::text[]))`;
    return `d.payer_cnpj = ANY($${params.push(w.cnpjs)}::text[])`;
  }

  private async visibleDoc(db: PoolClient, id: string, w: Who) {
    const params: unknown[] = [id];
    const r = await db.query(`SELECT d.id, d.status, d.area FROM billing_documents d WHERE d.id = $1 AND ${this.payerCond(w, params, true)}`, params);
    if (!r.rowCount || (!w.a.staff && !w.areas.includes(r.rows[0].area))) throw notFound();
    return r.rows[0];
  }

  private async list(db: PoolClient, q: BillingQuery | (Omit<BillingQuery, 'area'> & { area: 'all' }), w: Who | null): Promise<BillingPage> {
    const params: unknown[] = [];
    const conds = [this.payerCond(w, params, q.root)];
    if (q.area !== 'all') conds.push(`d.area = $${params.push(q.area)}`);
    if (q.status === 'open') conds.push(`d.status IN ('pre_invoice','issued','approved')`);
    else if (q.status !== 'all') conds.push(`d.status = $${params.push(q.status)}`);
    const eq = (col: string, v: string) => v && conds.push(`upper(${col}) = $${params.push(v.toUpperCase())}`);
    const lk = (col: string, v: string) => v && conds.push(`upper(COALESCE(${col}, '')) LIKE $${params.push(like(v))}`);
    eq('d.customs_doc_type', q.docType);
    lk('d.customs_doc_number', q.docNumber);
    eq('d.number', q.number);
    lk('d.nfe', q.nfe);
    lk('d.vessel_name', q.vessel);
    eq('d.voyage', q.voyage);
    lk('d.draft', q.draft);
    lk('d.service_order', q.serviceOrder);
    lk('d.payer_name', q.payerName);
    if (q.payerCnpj) conds.push(`d.payer_cnpj = $${params.push(q.payerCnpj.replace(/\D/g, ''))}`);
    if (q.from) conds.push(`d.issued_on >= $${params.push(q.from)}`);
    if (q.to) conds.push(`d.issued_on <= $${params.push(q.to)}`);
    const where = conds.join(' AND ');
    const agg = (await db.query(`SELECT count(*)::int AS n, COALESCE(sum(amount) FILTER (WHERE status <> 'cancelled'), 0) AS s FROM billing_documents d WHERE ${where}`, params)).rows[0];
    params.push((q.page - 1) * PAGE);
    const ids = await db.query(`SELECT d.id FROM billing_documents d WHERE ${where} ORDER BY d.issued_on DESC NULLS FIRST, d.number DESC LIMIT ${PAGE} OFFSET $${params.length}`, params);
    return { total: agg.n, sum: Number(agg.s), items: await this.load(db, ids.rows.map((r) => r.id)) };
  }

  private async load(db: PoolClient, ids: string[]): Promise<BillingDocument[]> {
    if (!ids.length) return [];
    const r = await db.query(`SELECT * FROM billing_documents WHERE id = ANY($1::uuid[])`, [ids]);
    const f = await db.query(`SELECT id, document_id, kind, file_name, content_type, size_bytes FROM billing_files WHERE document_id = ANY($1::uuid[]) ORDER BY kind, created_at`, [ids]);
    const files = new Map<string, BillingDocument['files']>();
    for (const x of f.rows) files.set(x.document_id, [...(files.get(x.document_id) ?? []), { id: x.id, kind: x.kind, fileName: x.file_name, contentType: x.content_type, sizeBytes: x.size_bytes }]);
    const today = new Date().toISOString().slice(0, 10);
    const byId = new Map(r.rows.map((x) => [x.id, x]));
    return ids.map((id) => byId.get(id)!).filter(Boolean).map((x) => ({
      id: x.id,
      externalId: x.external_id,
      area: x.area,
      status: x.status,
      number: x.number,
      series: x.series,
      nfe: x.nfe,
      issuedOn: day(x.issued_on),
      dueOn: day(x.due_on),
      paidOn: day(x.paid_on),
      overdue: !x.paid_on && ['issued', 'approved'].includes(x.status) && !!x.due_on && day(x.due_on)! < today,
      amount: Number(x.amount),
      currency: x.currency,
      payer: { cnpj: x.payer_cnpj, name: x.payer_name },
      customsDoc: { type: x.customs_doc_type, number: x.customs_doc_number },
      bl: x.bl,
      booking: x.booking,
      vessel: x.vessel_name,
      voyage: x.voyage,
      draft: x.draft,
      serviceOrder: x.service_order,
      po: x.po,
      service: x.service,
      reference: x.reference,
      containers: x.container_numbers ?? [],
      approval: x.approval_status ? { status: x.approval_status, notes: x.approval_notes, at: iso(x.approved_at) } : null,
      files: files.get(x.id) ?? [],
    }));
  }

  private async fileRow(db: PoolClient, id: string, fileId: string) {
    const f = (
      await db.query(
        `SELECT f.file_key, f.file_name, f.content_type, f.kind, d.number, d.payer_name, d.payer_cnpj, d.amount, d.currency, d.issued_on, d.due_on, d.service
           FROM billing_files f JOIN billing_documents d ON d.id = f.document_id WHERE f.id = $1 AND f.document_id = $2`,
        [fileId, id],
      )
    ).rows[0];
    if (!f) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    return f;
  }

  private send(ctx: RequestContext, res: Response, f: Record<string, string>) {
    sendFileHeaders(res, f.content_type, f.file_name);
    if (f.file_key.startsWith('demo/')) {
      const lines = [
        `DEMONSTRACAO - ${f.kind}`,
        'Arquivo gerado pelo Docka para a base de demonstracao.',
        `Nota: ${f.number ?? 'pre-fatura'}   Servico: ${f.service ?? '-'}`,
        `Sacado: ${f.payer_name ?? ''} (${f.payer_cnpj})`,
        `Valor: ${f.currency} ${Number(f.amount).toFixed(2)}   Emissao: ${day(f.issued_on) ?? '-'}   Vencimento: ${day(f.due_on) ?? '-'}`,
      ];
      return new StreamableFile(demoPdf(lines));
    }
    if (!/^(application\/pdf|image\/)/.test(f.content_type)) res.setHeader('Content-Disposition', `attachment; filename="${f.file_name.replace(/[^\x20-\x7e]/g, '_')}"`);
    return new StreamableFile(this.storage.open(ctx.tenantId, f.file_key));
  }

  private currentTariffs(db: PoolClient, facilityId?: string) {
    const params: unknown[] = [];
    let cond = `t.active AND t.valid_from <= current_date AND (t.valid_to IS NULL OR t.valid_to >= current_date)`;
    if (facilityId && /^[0-9a-f-]{36}$/i.test(facilityId)) cond += ` AND t.facility_id = $${params.push(facilityId)}`;
    return this.tariffRows(db, cond, params);
  }

  private async tariffRows(db: PoolClient, cond: string, params: unknown[]): Promise<StorageTariff[]> {
    const r = await db.query(
      `SELECT t.*, f.code FROM storage_tariffs t JOIN facilities f ON f.id = t.facility_id WHERE ${cond} ORDER BY f.code, t.regime, t.valid_from DESC`,
      params,
    );
    return r.rows.map((t) => ({
      id: t.id,
      facility: { id: t.facility_id, code: t.code },
      regime: t.regime,
      name: t.name,
      validFrom: day(t.valid_from)!,
      validTo: day(t.valid_to),
      currency: t.currency,
      periods: t.periods,
      extras: t.extras,
      notes: t.notes,
      active: t.active,
    }));
  }

  /** Duas tabelas ativas do mesmo terminal e regime não podem valer no mesmo dia. */
  private async assertNoOverlap(db: PoolClient, t: z.infer<typeof storageTariffSchema>, id: string | null) {
    if (!t.active) return;
    const r = await db.query(
      `SELECT name FROM storage_tariffs WHERE facility_id = $1 AND regime = $2 AND active AND id IS DISTINCT FROM $5
          AND daterange(valid_from, valid_to, '[]') && daterange($3::date, $4::date, '[]') LIMIT 1`,
      [t.facilityId, t.regime, t.validFrom, t.validTo ?? null, id],
    );
    if (r.rowCount) throw new AppError('finance.errors.overlap', HttpStatus.CONFLICT, { validFrom: 'finance.errors.overlap' }, { name: r.rows[0].name });
  }
}

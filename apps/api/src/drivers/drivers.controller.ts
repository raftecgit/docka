import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import {
  DRIVER_FILTERS,
  UPLOAD_MAX_BYTES,
  documentMetaSchema,
  driverInputSchema,
  driverUpdateSchema,
  reviewSchema,
  type DriverDetail,
  type DriverPage,
  type HistoryEntry,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { FileStorage, fromFileUrl, toFileUrl, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { DriversRepository } from './drivers.repository';

const listQuery = z.object({
  q: z.string().trim().max(100).optional().default(''),
  filter: z.enum(DRIVER_FILTERS).optional().default('all'),
  companyId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const notFound = () => new AppError('drivers.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });

@Controller('drivers')
export class DriversController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly storage: FileStorage,
  ) {}

  @RequirePermission('registry.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<DriverPage> {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const r = await new DriversRepository(db).list({ ...q, companyId: q.companyId ?? null });
      return { ...r, page: q.page, pageSize: q.pageSize };
    });
  }

  @RequirePermission('registry.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<DriverDetail> {
    return this.tdb.run(ctx, (db) => this.detail(new DriversRepository(db), id));
  }

  @RequirePermission('registry.manage')
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<DriverDetail> {
    const { companyIds, ...data } = parse(driverInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new DriversRepository(db);
      const id = await repo.create({ status: 'active', ...data });
      if (companyIds && !(await repo.syncCompanies(id, companyIds))) throw badCompanies();
      return this.detail(repo, id);
    });
  }

  @RequirePermission('registry.manage')
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<DriverDetail> {
    const { companyIds, ...data } = parse(driverUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new DriversRepository(db);
      if (!(await repo.update(id, data))) throw notFound();
      if (companyIds && !(await repo.syncCompanies(id, companyIds))) throw badCompanies();
      return this.detail(repo, id);
    });
  }

  @RequirePermission('registry.view')
  @Get(':id/history')
  history(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<HistoryEntry[]> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new DriversRepository(db);
      if (!(await repo.find(id))) throw notFound();
      return repo.history(id);
    });
  }

  /* ---------------- documentos ---------------- */

  /** Envio de documento (multipart: file + docType + expiresOn). */
  @RequirePermission('registry.manage')
  @Post(':id/documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  upload(
    @Ctx() ctx: RequestContext,
    @Param('id', uuid) id: string,
    @UploadedFile() file: Upload | undefined,
    @Body() body: unknown,
  ): Promise<DriverDetail> {
    const meta = parse(documentMetaSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new DriversRepository(db);
      if (!(await repo.find(id))) throw notFound();
      const stored = await this.storage.save(ctx.tenantId, `drivers/${id}`, file);
      await repo.addDocument(id, meta.docType, meta.expiresOn ?? null, { ...stored, url: toFileUrl(stored.key) }, ctx.userId);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('registry.view')
  @Get(':id/documents/:docId/file')
  async file(
    @Ctx() ctx: RequestContext,
    @Param('id', uuid) id: string,
    @Param('docId', uuid) docId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const doc = await this.tdb.run(ctx, (db) => new DriversRepository(db).document(id, docId));
    const key = fromFileUrl(doc?.file_url ?? null);
    if (!doc || !key) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    sendFileHeaders(res, doc.content_type, doc.file_name);
    return new StreamableFile(this.storage.open(ctx.tenantId, key));
  }

  @RequirePermission('drivers.approve')
  @Post(':id/documents/:docId/review')
  review(
    @Ctx() ctx: RequestContext,
    @Param('id', uuid) id: string,
    @Param('docId', uuid) docId: string,
    @Body() body: unknown,
  ): Promise<DriverDetail> {
    const decision = parse(reviewSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new DriversRepository(db);
      const r = await repo.review(id, docId, ctx.userId, decision);
      if (r === 'notFound') throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
      if (r === 'superseded') throw new AppError('drivers.docSuperseded', HttpStatus.CONFLICT);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('drivers.approve')
  @Post(':id/approve')
  approve(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<DriverDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new DriversRepository(db);
      const r = await repo.approve(id, ctx.userId);
      if (r === 'notFound') throw notFound();
      if (r === 'needsLicense') throw new AppError('drivers.needsApprovedLicense', HttpStatus.CONFLICT);
      if (r === 'expired') throw new AppError('drivers.licenseExpired', HttpStatus.CONFLICT);
      return this.detail(repo, id);
    });
  }

  private async detail(repo: DriversRepository, id: string): Promise<DriverDetail> {
    const d = await repo.find(id);
    if (!d) throw notFound();
    return { ...d, documents: await repo.documents(id) };
  }
}

const badCompanies = () =>
  new AppError('errors.validation', HttpStatus.BAD_REQUEST, { companyIds: 'drivers.invalidCompany' });

/** Cabeçalhos para entregar um arquivo enviado com segurança (abre no navegador, sem executar nada). */
export function sendFileHeaders(res: Response, contentType: string | null, fileName: string | null) {
  const name = fileName ?? 'arquivo';
  res.setHeader('Content-Type', contentType ?? 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Cache-Control', 'private, no-store');
}

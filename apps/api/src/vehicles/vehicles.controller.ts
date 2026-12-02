import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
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
  TRAILER_TYPES,
  UPLOAD_MAX_BYTES,
  VEHICLE_FILTERS,
  VEHICLE_KINDS,
  VEHICLE_TYPES,
  certificateMetaSchema,
  vehicleInputSchema,
  vehicleUpdateSchema,
  type HistoryEntry,
  type VehicleDetail,
  type VehiclePage,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { FileStorage, fromFileUrl, toFileUrl, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { sendFileHeaders } from '../drivers/drivers.controller';
import { VehiclesRepository } from './vehicles.repository';

const listQuery = z.object({
  q: z.string().trim().max(50).optional().default(''),
  filter: z.enum(VEHICLE_FILTERS).optional().default('active'),
  kind: z.enum(VEHICLE_KINDS).optional(),
  companyId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const notFound = () => new AppError('vehicles.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });
const badCompany = () => new AppError('errors.validation', HttpStatus.BAD_REQUEST, { companyId: 'drivers.invalidCompany' });

@Controller('vehicles')
export class VehiclesController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly storage: FileStorage,
  ) {}

  @RequirePermission('registry.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<VehiclePage> {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const r = await new VehiclesRepository(db).list({ ...q, kind: q.kind ?? null, companyId: q.companyId ?? null });
      return { ...r, page: q.page, pageSize: q.pageSize };
    });
  }

  @RequirePermission('registry.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<VehicleDetail> {
    return this.tdb.run(ctx, (db) => this.detail(new VehiclesRepository(db), id));
  }

  @RequirePermission('registry.manage')
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<VehicleDetail> {
    const { kind, ...data } = parse(vehicleInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VehiclesRepository(db);
      if (!(await repo.companyOk(data.companyId))) throw badCompany();
      const id = await repo.create(kind, { status: 'active', ...data });
      return this.detail(repo, id);
    });
  }

  @RequirePermission('registry.manage')
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<VehicleDetail> {
    const data = parse(vehicleUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VehiclesRepository(db);
      const current = await repo.find(id);
      if (!current) throw notFound();
      if (data.type !== undefined) {
        const allowed: readonly string[] = current.kind === 'vehicle' ? VEHICLE_TYPES : TRAILER_TYPES;
        if (!allowed.includes(data.type)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { type: 'validation.required' });
      }
      if (!(await repo.companyOk(data.companyId))) throw badCompany();
      await repo.update(current.kind, id, data);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('registry.view')
  @Get(':id/history')
  history(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<HistoryEntry[]> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new VehiclesRepository(db);
      const v = await repo.find(id);
      if (!v) throw notFound();
      return repo.history(v.kind, id);
    });
  }

  /** Novo certificado (multipart: certType, number, validUntil e, opcional, file). */
  @RequirePermission('registry.manage')
  @Post(':id/certificates')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  addCertificate(
    @Ctx() ctx: RequestContext,
    @Param('id', uuid) id: string,
    @UploadedFile() file: Upload | undefined,
    @Body() body: unknown,
  ): Promise<VehicleDetail> {
    const meta = parse(certificateMetaSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VehiclesRepository(db);
      const v = await repo.find(id);
      if (!v) throw notFound();
      const stored = file ? await this.storage.save(ctx.tenantId, `vehicles/${id}`, file) : null;
      await repo.addCertificate(v.kind, id, meta, stored ? { ...stored, url: toFileUrl(stored.key) } : null);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('registry.manage')
  @Delete(':id/certificates/:certId')
  @HttpCode(HttpStatus.OK)
  deleteCertificate(
    @Ctx() ctx: RequestContext,
    @Param('id', uuid) id: string,
    @Param('certId', uuid) certId: string,
  ): Promise<VehicleDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new VehiclesRepository(db);
      const v = await repo.find(id);
      if (!v) throw notFound();
      if (!(await repo.deleteCertificate(v.kind, id, certId))) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('registry.view')
  @Get(':id/certificates/:certId/file')
  async file(
    @Ctx() ctx: RequestContext,
    @Param('id', uuid) id: string,
    @Param('certId', uuid) certId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const cert = await this.tdb.run(ctx, async (db) => {
      const repo = new VehiclesRepository(db);
      const v = await repo.find(id);
      return v ? repo.certificate(v.kind, id, certId) : undefined;
    });
    const key = fromFileUrl(cert?.file_url ?? null);
    if (!cert || !key) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    sendFileHeaders(res, cert.content_type, cert.file_name);
    return new StreamableFile(this.storage.open(ctx.tenantId, key));
  }

  private async detail(repo: VehiclesRepository, id: string): Promise<VehicleDetail> {
    const v = await repo.find(id);
    if (!v) throw notFound();
    return { ...v, certificates: await repo.certificates(v.kind, id) };
  }
}

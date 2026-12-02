import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import {
  UPLOAD_MAX_BYTES,
  certificateMetaSchema,
  documentMetaSchema,
  driverInputSchema,
  vehicleInputSchema,
  type DriverDetail,
  type PortalDrivers,
  type PortalOverview,
  type PortalVehicles,
  type VehicleDetail,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { FileStorage, fromFileUrl, toFileUrl, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { DriversRepository } from '../drivers/drivers.repository';
import { sendFileHeaders } from '../drivers/drivers.controller';
import { VehiclesRepository } from '../vehicles/vehicles.repository';
import { PortalRepository } from './portal.repository';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const overviewQuery = z.object({ facilityId: z.string().uuid(), date: day });
const driverNotFound = () => new AppError('drivers.notFound', HttpStatus.NOT_FOUND);
const vehicleNotFound = () => new AppError('vehicles.notFound', HttpStatus.NOT_FOUND);
const dUuid = new ParseUUIDPipe({ exceptionFactory: () => driverNotFound() });
const vUuid = new ParseUUIDPipe({ exceptionFactory: () => vehicleNotFound() });
type Db = Parameters<Parameters<TenantDb['run']>[1]>[0];

/**
 * Portal da transportadora. Tudo aqui vale só para a empresa do usuário logado:
 * agendamentos e visitas ao gate, avisos do terminal, motoristas e veículos.
 * O motorista cadastrado pela transportadora fica "em análise" até o terminal aprovar.
 */
@Controller('portal')
export class PortalController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly storage: FileStorage,
  ) {}

  @RequirePermission('carrier.portal')
  @Get()
  overview(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<PortalOverview> {
    const x = parse(overviewQuery, q);
    return this.tdb.run(ctx, (db) => new PortalRepository(db).overview(x.facilityId, x.date));
  }

  /* ---------------- motoristas ---------------- */

  @RequirePermission('carrier.portal')
  @Get('drivers')
  drivers(@Ctx() ctx: RequestContext): Promise<PortalDrivers> {
    return this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      const r = await new DriversRepository(db).list({ q: '', filter: 'all', companyId: c.id, page: 1, pageSize: 500 });
      return { items: r.items.map((d) => ({ ...d, companies: d.companies.filter((x) => x.id === c.id) })) };
    });
  }

  private async ownDriver(db: Db, id: string) {
    const p = new PortalRepository(db);
    const c = await p.company();
    if (!(await p.ownsDriver(c.id, id))) throw driverNotFound();
    return c;
  }

  /** Detalhe do motorista; dos vínculos, a transportadora só vê o dela. */
  private async driverDetail(db: Db, id: string, companyId: string): Promise<DriverDetail> {
    const repo = new DriversRepository(db);
    const d = await repo.find(id);
    if (!d) throw driverNotFound();
    return { ...d, companies: d.companies.filter((x) => x.id === companyId), documents: await repo.documents(id) };
  }

  @RequirePermission('carrier.portal')
  @Get('drivers/:id')
  driver(@Ctx() ctx: RequestContext, @Param('id', dUuid) id: string): Promise<DriverDetail> {
    return this.tdb.run(ctx, async (db) => {
      const c = await this.ownDriver(db, id);
      return this.driverDetail(db, id, c.id);
    });
  }

  /** Cadastro pela transportadora: se o motorista já existe no terminal (mesmo documento), só cria o vínculo. */
  @RequirePermission('carrier.portal')
  @Post('drivers')
  createDriver(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<DriverDetail & { linked: boolean }> {
    const raw = typeof body === 'object' && body ? { ...(body as Record<string, unknown>) } : {};
    delete raw.status;
    delete raw.companyIds;
    const data = parse(driverInputSchema, raw);
    return this.tdb.run(ctx, async (db) => {
      const p = new PortalRepository(db);
      const c = await p.company();
      const existing = await p.existingDriver(data.cpf ?? null, data.idDocumentType ?? null, data.idDocumentNumber ?? null, data.nationality ?? 'BR');
      const id = existing ?? (await new DriversRepository(db).create({ ...data, status: 'active' }));
      await p.linkDriver(c.id, id);
      // motorista novo fica em análise: avisa quem aprova no terminal
      if (!existing) await p.notifyDriverPending(id, c.name);
      return { ...(await this.driverDetail(db, id, c.id)), linked: !!existing };
    });
  }

  /** Envio de documento do motorista (CNH, MOPP…): fica pendente de conferência pelo terminal. */
  @RequirePermission('carrier.portal')
  @Post('drivers/:id/documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  driverDocument(@Ctx() ctx: RequestContext, @Param('id', dUuid) id: string, @UploadedFile() file: Upload | undefined, @Body() body: unknown): Promise<DriverDetail> {
    const meta = parse(documentMetaSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const c = await this.ownDriver(db, id);
      const stored = await this.storage.save(ctx.tenantId, `drivers/${id}`, file);
      await new DriversRepository(db).addDocument(id, meta.docType, meta.expiresOn ?? null, { ...stored, url: toFileUrl(stored.key) }, ctx.userId);
      return this.driverDetail(db, id, c.id);
    });
  }

  @RequirePermission('carrier.portal')
  @Get('drivers/:id/documents/:docId/file')
  async driverFile(@Ctx() ctx: RequestContext, @Param('id', dUuid) id: string, @Param('docId', dUuid) docId: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const doc = await this.tdb.run(ctx, async (db) => {
      await this.ownDriver(db, id);
      return new DriversRepository(db).document(id, docId);
    });
    const key = fromFileUrl(doc?.file_url ?? null);
    if (!doc || !key) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    sendFileHeaders(res, doc.content_type, doc.file_name);
    return new StreamableFile(this.storage.open(ctx.tenantId, key));
  }

  /* ---------------- veículos e carretas ---------------- */

  @RequirePermission('carrier.portal')
  @Get('vehicles')
  vehicles(@Ctx() ctx: RequestContext): Promise<PortalVehicles> {
    return this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      const r = await new VehiclesRepository(db).list({ q: '', filter: 'all', kind: null, companyId: c.id, page: 1, pageSize: 500 });
      return { items: r.items };
    });
  }

  private async ownVehicle(db: Db, id: string) {
    const c = await new PortalRepository(db).company();
    const v = await new VehiclesRepository(db).find(id);
    if (!v || v.companyId !== c.id) throw vehicleNotFound();
    return v;
  }

  private async vehicleDetail(db: Db, id: string): Promise<VehicleDetail> {
    const repo = new VehiclesRepository(db);
    const v = (await repo.find(id))!;
    return { ...v, certificates: await repo.certificates(v.kind, id) };
  }

  @RequirePermission('carrier.portal')
  @Get('vehicles/:id')
  vehicle(@Ctx() ctx: RequestContext, @Param('id', vUuid) id: string): Promise<VehicleDetail> {
    return this.tdb.run(ctx, async (db) => {
      await this.ownVehicle(db, id);
      return this.vehicleDetail(db, id);
    });
  }

  @RequirePermission('carrier.portal')
  @Post('vehicles')
  createVehicle(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<VehicleDetail> {
    const raw = typeof body === 'object' && body ? { ...(body as Record<string, unknown>) } : {};
    delete raw.status;
    delete raw.companyId;
    const { kind, ...data } = parse(vehicleInputSchema, raw);
    return this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      const id = await new VehiclesRepository(db).create(kind, { ...data, companyId: c.id, status: 'active' });
      return this.vehicleDetail(db, id);
    });
  }

  /** Novo certificado (CRLV, CIPP, ANTT…) com o arquivo. */
  @RequirePermission('carrier.portal')
  @Post('vehicles/:id/certificates')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  certificate(@Ctx() ctx: RequestContext, @Param('id', vUuid) id: string, @UploadedFile() file: Upload | undefined, @Body() body: unknown): Promise<VehicleDetail> {
    const meta = parse(certificateMetaSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const v = await this.ownVehicle(db, id);
      const stored = file ? await this.storage.save(ctx.tenantId, `vehicles/${id}`, file) : null;
      await new VehiclesRepository(db).addCertificate(v.kind, id, meta, stored ? { ...stored, url: toFileUrl(stored.key) } : null);
      return this.vehicleDetail(db, id);
    });
  }
}

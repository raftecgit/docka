import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  assetMoveSchema,
  assetPatchSchema,
  assetSchema,
  bmsbBulkSchema,
  bmsbWaiveSchema,
  certificationPatchSchema,
  certificationSchema,
  phytoReleaseSchema,
  serviceAuthSchema,
  serviceCancelSchema,
  serviceListSchema,
  serviceOrderSchema,
  serviceStepSchema,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { ServicesRepository } from './services.repository';

const facilityQuery = z.object({ facilityId: z.string().uuid('validation.required'), all: z.enum(['0', '1']).optional() });
/** PATCH: só as chaves que vieram no corpo. */
const sent = <T extends Record<string, unknown>>(raw: unknown, parsed: T) =>
  Object.fromEntries(Object.entries(parsed).filter(([k]) => raw && typeof raw === 'object' && k in (raw as object)));

/** Ro-Ro R7: ordens de serviço EPC/VPC, lavagem e BMSB. */
@Controller('roro/services')
export class ServicesController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: ServicesRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new ServicesRepository(db, s?.permissions ?? [], (l, k, v) => this.i18n.t(l, k, v))));
  }

  @RequirePermission('roro.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(serviceListSchema, q);
    return this.run(ctx, s, (r) => r.list(x));
  }

  @RequirePermission('roro.view')
  @Get('kpis')
  kpis(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.kpis(facilityId));
  }

  @RequirePermission('roro.view')
  @Get('bmsb')
  bmsb(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.bmsb(facilityId));
  }

  @RequirePermission('roro.services')
  @Post('bmsb/orders')
  bmsbBulk(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(bmsbBulkSchema, body);
    return this.run(ctx, s, async (r) => {
      const res = await r.bmsbBulk(x.facilityId, x.vehicleIds, x.dueAt);
      return { created: res.created, skipped: res.skipped.map((k) => ({ vehicleId: k.vehicleId, message: this.i18n.t(ctx.locale, k.code, k.values) })) };
    });
  }

  @RequirePermission('roro.services')
  @Post('bmsb/waive')
  waive(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(bmsbWaiveSchema, body);
    return this.run(ctx, s, async (r) => r.get(await r.waive(x.facilityId, x.vehicleId, x.reason)));
  }

  @RequirePermission('roro.view')
  @Get('vehicle/:vehicleId')
  forVehicle(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('vehicleId', ParseUUIDPipe) id: string) {
    return this.run(ctx, s, (r) => r.forVehicle(id));
  }

  @RequirePermission('roro.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string) {
    return this.run(ctx, s, (r) => r.get(id));
  }

  @RequirePermission('roro.services')
  @Post()
  create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(serviceOrderSchema, body);
    return this.run(ctx, s, async (r) => r.get(await r.create(x)));
  }

  @RequirePermission('roro.services')
  @Post(':id/authorize')
  authorize(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = parse(serviceAuthSchema, body);
    return this.run(ctx, s, async (r) => (await r.authorize(id, x), r.get(id)));
  }

  @RequirePermission('roro.execute')
  @Post(':id/start')
  start(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = parse(serviceStepSchema, body ?? {});
    return this.run(ctx, s, async (r) => (await r.start(id, x.notes), r.get(id)));
  }

  @RequirePermission('roro.execute')
  @Post(':id/finish')
  finish(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = parse(serviceStepSchema, body ?? {});
    return this.run(ctx, s, async (r) => (await r.finish(id, x.notes), r.get(id)));
  }

  @RequirePermission('roro.services')
  @Post(':id/cancel')
  cancel(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = parse(serviceCancelSchema, body);
    return this.run(ctx, s, async (r) => (await r.cancel(id, x.reason), r.get(id)));
  }

  @RequirePermission('roro.phyto')
  @Post(':id/release')
  release(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = parse(phytoReleaseSchema, body);
    return this.run(ctx, s, async (r) => (await r.release(id, x.certificateNo, x.notes), r.get(id)));
  }
}

/** Ro-Ro R7: inventário de apoio (boosters, ferramentas, consumíveis) e habilitações da equipe. */
@Controller('roro/support')
export class SupportController {
  constructor(private readonly tdb: TenantDb) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: ServicesRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new ServicesRepository(db, s?.permissions ?? [])));
  }

  @RequirePermission('roro.view')
  @Get('assets')
  assets(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.assets(facilityId));
  }

  @RequirePermission('roro.assets')
  @Post('assets')
  addAsset(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(assetSchema, body);
    return this.run(ctx, s, async (r) => ({ id: await r.addAsset(x) }));
  }

  @RequirePermission('roro.assets')
  @Patch('assets/:id')
  patchAsset(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = sent(body, parse(assetPatchSchema, body));
    return this.run(ctx, s, async (r) => (await r.patchAsset(id, x), { ok: true }));
  }

  /** Booster e ferramenta: quem executa as ordens retira e devolve; estoque e manutenção ficam com quem cuida do inventário. */
  @RequirePermission('roro.view')
  @Post('assets/:id/moves')
  moveAsset(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = parse(assetMoveSchema, body);
    const need = x.kind === 'checkout' || x.kind === 'return' ? ['roro.assets', 'roro.execute'] : ['roro.assets'];
    if (!need.some((p) => s.permissions.includes(p))) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    return this.run(ctx, s, async (r) => (await r.moveAsset(id, x), { ok: true }));
  }

  @RequirePermission('roro.view')
  @Get('certifications')
  certifications(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId, all } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.certifications(facilityId, all === '1'));
  }

  @RequirePermission('roro.assets')
  @Post('certifications')
  addCertification(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(certificationSchema, body);
    return this.run(ctx, s, async (r) => ({ id: await r.addCertification(x) }));
  }

  @RequirePermission('roro.assets')
  @Patch('certifications/:id')
  patchCertification(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const x = sent(body, parse(certificationPatchSchema, body));
    return this.run(ctx, s, async (r) => (await r.patchCertification(id, x), { ok: true }));
  }
}

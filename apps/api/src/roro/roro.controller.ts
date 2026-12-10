import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  RORO_FLOWS,
  RORO_STATUSES,
  VEHICLE_HOLD_TYPES,
  cancelVehicleSchema,
  holdApplySchema,
  holdReleaseSchema,
  isVinCheckDigitValid,
  isVinFormat,
  moveVehicleSchema,
  normalizeVin,
  roroVehicleSchema,
  roroVehicleUpdateSchema,
  type RoroVehicleUpdate,
  vinCheckDigit,
  yardUnitSchema,
  yardUnitUpdateSchema,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { RoroRepository, unitNotFound, vehicleNotFound } from './roro.repository';

const vid = new ParseUUIDPipe({ exceptionFactory: vehicleNotFound });
const uid = new ParseUUIDPipe({ exceptionFactory: unitNotFound });
const hid = new ParseUUIDPipe({ exceptionFactory: () => new AppError('roro.errors.holdNotFound', HttpStatus.NOT_FOUND) });
const facilityQuery = z.object({ facilityId: z.string().uuid('roro.errors.notRoroFacility') });
const emptyUuid = z.string().uuid().optional().or(z.literal('').transform(() => undefined));
const listQuery = z.object({
  facilityId: z.string().uuid('roro.errors.notRoroFacility'),
  q: z.string().trim().max(40).optional().default(''),
  status: z.enum([...RORO_STATUSES, 'active']).optional().or(z.literal('').transform(() => undefined)),
  flow: z.enum(RORO_FLOWS).optional().or(z.literal('').transform(() => undefined)),
  visitId: emptyUuid,
  laneId: emptyUuid,
  manifestId: emptyUuid,
  hold: z.enum([...VEHICLE_HOLD_TYPES, 'any']).optional().or(z.literal('').transform(() => undefined)),
  noPosition: z.enum(['1', 'true']).optional().transform((v) => !!v),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
});

/**
 * Ro-Ro / Terminal de Veículos — fundação: registro do veículo por VIN, histórico imutável,
 * pátio (parque › zona › bloco › faixa) com capacidade em CEU e metros, e bloqueios.
 */
@Controller('roro')
export class RoroController {
  constructor(private readonly tdb: TenantDb) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: RoroRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new RoroRepository(db, s?.permissions ?? [])));
  }

  @RequirePermission('roro.view')
  @Get('facilities')
  facilities(@Ctx() ctx: RequestContext, @CurrentSession() s: Session) {
    return this.run(ctx, s, (r) => r.facilities());
  }

  @RequirePermission('roro.view')
  @Get('options')
  options(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.options(facilityId));
  }

  /** Confere o VIN enquanto se digita: formato, dígito verificador e fabricante pelo WMI. */
  @RequirePermission('roro.view')
  @Get('vin-check')
  vinCheck(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query('vin') raw?: string) {
    const vin = normalizeVin(String(raw ?? '')).slice(0, 17);
    const format = isVinFormat(vin);
    return this.run(ctx, s, async (r) => ({
      vin,
      format,
      checkDigitOk: format ? isVinCheckDigitValid(vin) : null,
      expectedCheckDigit: format ? vinCheckDigit(vin) : null,
      ...(vin.length >= 3 ? await r.checkVin(vin) : { make: null, country: null }),
    }));
  }

  @RequirePermission('roro.view')
  @Get('summary')
  summary(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.summary(facilityId));
  }

  @RequirePermission('roro.view')
  @Get('vehicles')
  list(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(listQuery, q);
    return this.run(ctx, s, (r) => r.list(x));
  }

  @RequirePermission('roro.view')
  @Get('vehicles/:id')
  vehicle(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string) {
    return this.run(ctx, s, (r) => r.vehicle(id));
  }

  @RequirePermission('roro.edit')
  @Post('vehicles')
  create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const i = parse(roroVehicleSchema, body);
    return this.run(ctx, s, async (r) => r.vehicle(await r.create(i)));
  }

  @RequirePermission('roro.edit')
  @Patch('vehicles/:id')
  update(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string, @Body() body: unknown) {
    // só os campos enviados: os ausentes não viram null
    const sent = new Set(Object.keys((body ?? {}) as object));
    const u = Object.fromEntries(Object.entries(parse(roroVehicleUpdateSchema, body)).filter(([k]) => sent.has(k)));
    return this.run(ctx, s, async (r) => (await r.update(id, u as RoroVehicleUpdate), r.vehicle(id)));
  }

  @RequirePermission('roro.edit')
  @Post('vehicles/:id/cancel')
  cancel(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string, @Body() body: unknown) {
    const { reason } = parse(cancelVehicleSchema, body);
    return this.run(ctx, s, async (r) => (await r.cancel(id, reason), r.vehicle(id)));
  }

  @RequirePermission('roro.edit')
  @Post('vehicles/:id/move')
  move(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string, @Body() body: unknown) {
    const m = parse(moveVehicleSchema, body);
    return this.run(ctx, s, async (r) => {
      const duplicateOf = await r.move(id, m.laneId, m.notes, { slot: m.slot, driver: m.driver, lat: m.lat, lng: m.lng });
      return { ...(await r.vehicle(id)), duplicateOf };
    });
  }

  @RequirePermission('roro.view')
  @Post('vehicles/:id/holds')
  hold(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string, @Body() body: unknown) {
    const h = parse(holdApplySchema, body);
    return this.run(ctx, s, async (r) => (await r.applyHold(id, h.holdType, h.reason), r.vehicle(id)));
  }

  @RequirePermission('roro.view')
  @Post('holds/:id/release')
  release(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', hid) id: string, @Body() body: unknown) {
    const x = parse(holdReleaseSchema, body);
    return this.run(ctx, s, async (r) => r.vehicle(await r.releaseHold(id, x.docType, x.docNumber, x.notes)));
  }

  // ---------------------------------------------------------------- pátio
  @RequirePermission('roro.view')
  @Get('yard')
  yard(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.yard(facilityId));
  }

  @RequirePermission('roro.view')
  @Get('yard/lanes/:id')
  lane(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uid) id: string) {
    return this.run(ctx, s, (r) => r.laneVehicles(id));
  }

  @RequirePermission('roro.yard')
  @Post('yard/units')
  addUnit(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const i = parse(yardUnitSchema, body);
    return this.run(ctx, s, async (r) => ({ id: await r.addUnit(i) }));
  }

  @RequirePermission('roro.yard')
  @Patch('yard/units/:id')
  updateUnit(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uid) id: string, @Body() body: unknown) {
    const sent = new Set(Object.keys((body ?? {}) as object));
    const u = Object.fromEntries(Object.entries(parse(yardUnitUpdateSchema, body)).filter(([k]) => sent.has(k)));
    return this.run(ctx, s, async (r) => (await r.updateUnit(id, u), { ok: true }));
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  checklistSchema,
  damageSchema,
  equipmentPickSchema,
  equipmentStatusSchema,
  gaugeSchema,
  liquidOpInputSchema,
  qtySchema,
  reasonSchema,
  vehicleOpInputSchema,
  weighSchema,
  type LiquidBoard,
  type LiquidOptions,
  type TruckOp,
  type VehicleBoard,
  type VehicleOpDetail,
  type VehicleOptions,
  type VinSearch,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { opNotFound } from './ops.common';
import { LiquidsRepository } from './liquids.repository';
import { VehiclesRepository } from './vehicles.repository';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const boardQuery = z.object({ facilityId: z.string().uuid(), date: day });
const facilityQuery = z.object({ facilityId: z.string().uuid() });
const id = new ParseUUIDPipe({ exceptionFactory: () => opNotFound() });

/** Pátio de veículos: cegonhas, rampas, filas e posições de pesados. */
@Controller('vehicle-yard')
export class VehicleYardController {
  constructor(private readonly tdb: TenantDb) {}
  private repo = (db: Parameters<Parameters<TenantDb['run']>[1]>[0], ctx: RequestContext) => new VehiclesRepository(db, ctx.locale);
  private act(ctx: RequestContext, opId: string, work: (r: VehiclesRepository) => Promise<void>): Promise<VehicleOpDetail> {
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      await work(r);
      return r.detail(opId);
    });
  }

  @RequirePermission('vehicles.operate')
  @Get()
  board(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<VehicleBoard> {
    const x = parse(boardQuery, q);
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).board(x.facilityId, x.date));
  }

  @RequirePermission('vehicles.operate')
  @Get('options')
  options(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<VehicleOptions> {
    const x = parse(facilityQuery, q);
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).options(x.facilityId));
  }

  @RequirePermission('vehicles.operate')
  @Get('search')
  search(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<VinSearch> {
    const { q: term } = parse(z.object({ q: z.string().max(17).default('') }), q);
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).search(term));
  }

  @RequirePermission('vehicles.operate')
  @Get('lanes/:id')
  lane(@Ctx() ctx: RequestContext, @Param('id', id) laneId: string) {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).laneVehicles(laneId));
  }

  @RequirePermission('vehicles.operate')
  @Get('ops/:id')
  detail(@Ctx() ctx: RequestContext, @Param('id', id) opId: string): Promise<VehicleOpDetail> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).detail(opId));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<VehicleOpDetail> {
    const o = parse(vehicleOpInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      return r.detail(await r.create(o));
    });
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/arrive')
  arrive(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.arrive(opId, 'vehicle'));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/ramp')
  ramp(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { equipmentId } = parse(equipmentPickSchema, body);
    return this.act(ctx, opId, (r) => r.assign(opId, equipmentId));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/scan')
  scan(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.scan(opId));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/damage')
  damage(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const d = parse(damageSchema, body);
    return this.act(ctx, opId, (r) => r.damage(opId, { damageType: d.damageType, location: d.location ?? null, severity: d.severity, notes: d.notes ?? null }));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/finish')
  finish(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.finish(opId));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/block')
  block(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { reason } = parse(reasonSchema, body);
    return this.act(ctx, opId, (r) => r.setBlock(opId, 'vehicle', reason));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/unblock')
  unblock(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.setBlock(opId, 'vehicle', null));
  }

  @RequirePermission('vehicles.operate')
  @Post('ops/:id/cancel')
  cancel(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { reason } = parse(reasonSchema, body);
    return this.act(ctx, opId, (r) => r.cancel(opId, 'vehicle', reason));
  }

  @RequirePermission('vehicles.operate')
  @Post('ramps/:id/status')
  rampStatus(@Ctx() ctx: RequestContext, @Param('id', id) eqId: string, @Body() body: unknown): Promise<{ ok: true }> {
    const x = parse(equipmentStatusSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await this.repo(db, ctx).equipmentStatus(eqId, ['vehicle_ramp', 'lowboy_ramp'], x.status, x.reason ?? null);
      return { ok: true as const };
    });
  }
}

/** Granéis líquidos: caminhões-tanque, baias e skids, tancagem. */
@Controller('liquid-bulk')
export class LiquidBulkController {
  constructor(private readonly tdb: TenantDb) {}
  private repo = (db: Parameters<Parameters<TenantDb['run']>[1]>[0], ctx: RequestContext) => new LiquidsRepository(db, ctx.locale);
  private act(ctx: RequestContext, opId: string, work: (r: LiquidsRepository) => Promise<void>): Promise<TruckOp> {
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      await work(r);
      return r.detail(opId);
    });
  }

  @RequirePermission('liquid.operate')
  @Get()
  board(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<LiquidBoard> {
    const x = parse(boardQuery, q);
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).board(x.facilityId, x.date));
  }

  @RequirePermission('liquid.operate')
  @Get('options')
  options(@Ctx() ctx: RequestContext): Promise<LiquidOptions> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).options());
  }

  @RequirePermission('liquid.operate')
  @Get('ops/:id')
  detail(@Ctx() ctx: RequestContext, @Param('id', id) opId: string): Promise<TruckOp> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).detail(opId));
  }

  @RequirePermission('liquid.operate')
  @Post('ops')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<TruckOp> {
    const o = parse(liquidOpInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      return r.detail(await r.create(o));
    });
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/arrive')
  arrive(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.arrive(opId, 'liquid'));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/checklist')
  checklist(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const c = parse(checklistSchema, body);
    return this.act(ctx, opId, (r) => r.checklist(opId, c));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/call')
  call(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { equipmentId } = parse(equipmentPickSchema, body);
    return this.act(ctx, opId, (r) => r.call(opId, equipmentId));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/start')
  start(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.start(opId));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/measure')
  measure(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { qty } = parse(qtySchema, body);
    return this.act(ctx, opId, (r) => r.measure(opId, qty));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/finish')
  finish(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.finish(opId));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/weigh')
  weigh(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { grossKg } = parse(weighSchema, body);
    return this.act(ctx, opId, (r) => r.weigh(opId, grossKg));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/block')
  block(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { reason } = parse(reasonSchema, body);
    return this.act(ctx, opId, (r) => r.setBlock(opId, 'liquid', reason));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/unblock')
  unblock(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.setBlock(opId, 'liquid', null));
  }

  @RequirePermission('liquid.operate')
  @Post('ops/:id/cancel')
  cancel(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { reason } = parse(reasonSchema, body);
    return this.act(ctx, opId, (r) => r.cancel(opId, 'liquid', reason));
  }

  @RequirePermission('liquid.operate')
  @Post('tanks/:id/gauge')
  gauge(@Ctx() ctx: RequestContext, @Param('id', id) tankId: string, @Body() body: unknown): Promise<{ ok: true }> {
    const g = parse(gaugeSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await this.repo(db, ctx).gauge(tankId, g);
      return { ok: true as const };
    });
  }

  @RequirePermission('liquid.operate')
  @Post('skids/:id/status')
  skidStatus(@Ctx() ctx: RequestContext, @Param('id', id) eqId: string, @Body() body: unknown): Promise<{ ok: true }> {
    const x = parse(equipmentStatusSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await this.repo(db, ctx).equipmentStatus(eqId, ['meter_skid'], x.status, x.reason ?? null);
      return { ok: true as const };
    });
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  classifySchema,
  dryOpInputSchema,
  entryWeightSchema,
  equipmentPickSchema,
  equipmentStatusSchema,
  qtySchema,
  reasonSchema,
  stockCountSchema,
  thermometrySchema,
  type DryBoard,
  type DryOp,
  type DryOptions,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { DryBulkRepository } from './drybulk.repository';
import { opNotFound } from './ops.common';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const boardQuery = z.object({ facilityId: z.string().uuid(), date: day });
const id = new ParseUUIDPipe({ exceptionFactory: () => opNotFound() });
const ok = { ok: true as const };

/** Granéis sólidos: tombadores, silos, bicas e tulhas. */
@Controller('dry-bulk')
export class DryBulkController {
  constructor(private readonly tdb: TenantDb) {}
  private repo = (db: Parameters<Parameters<TenantDb['run']>[1]>[0], ctx: RequestContext) => new DryBulkRepository(db, ctx.locale);
  private act(ctx: RequestContext, opId: string, work: (r: DryBulkRepository) => Promise<void>): Promise<DryOp> {
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      await work(r);
      return r.detail(opId);
    });
  }
  private unitAct(ctx: RequestContext, work: (r: DryBulkRepository) => Promise<void>): Promise<{ ok: true }> {
    return this.tdb.run(ctx, async (db) => {
      await work(this.repo(db, ctx));
      return ok;
    });
  }

  @RequirePermission('drybulk.operate')
  @Get()
  board(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<DryBoard> {
    const x = parse(boardQuery, q);
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).board(x.facilityId, x.date));
  }

  @RequirePermission('drybulk.operate')
  @Get('options')
  options(@Ctx() ctx: RequestContext): Promise<DryOptions> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).options());
  }

  @RequirePermission('drybulk.operate')
  @Get('ops/:id')
  detail(@Ctx() ctx: RequestContext, @Param('id', id) opId: string): Promise<DryOp> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).detail(opId));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<DryOp> {
    const o = parse(dryOpInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      return r.detail(await r.create(o));
    });
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/arrive')
  arrive(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { weightKg } = parse(entryWeightSchema, body);
    return this.act(ctx, opId, (r) => r.arriveWeighed(opId, weightKg));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/classify')
  classify(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const c = parse(classifySchema, body);
    return this.act(ctx, opId, (r) => r.classify(opId, c));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/call')
  call(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { equipmentId } = parse(equipmentPickSchema, body);
    return this.act(ctx, opId, (r) => r.call(opId, equipmentId));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/step')
  step(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { qty } = parse(qtySchema, body);
    return this.act(ctx, opId, (r) => r.step(opId, qty));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/finish')
  finish(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.finish(opId));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/weigh')
  weigh(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { weightKg } = parse(entryWeightSchema, body);
    return this.act(ctx, opId, (r) => r.weigh(opId, weightKg));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/block')
  block(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { reason } = parse(reasonSchema, body);
    return this.act(ctx, opId, (r) => r.setBlock(opId, 'drybulk', reason));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/unblock')
  unblock(@Ctx() ctx: RequestContext, @Param('id', id) opId: string) {
    return this.act(ctx, opId, (r) => r.setBlock(opId, 'drybulk', null));
  }

  @RequirePermission('drybulk.operate')
  @Post('ops/:id/cancel')
  cancel(@Ctx() ctx: RequestContext, @Param('id', id) opId: string, @Body() body: unknown) {
    const { reason } = parse(reasonSchema, body);
    return this.act(ctx, opId, (r) => r.cancel(opId, 'drybulk', reason));
  }

  @RequirePermission('drybulk.operate')
  @Post('units/:id/fill')
  fill(@Ctx() ctx: RequestContext, @Param('id', id) unitId: string, @Body() body: unknown) {
    const { qty } = parse(qtySchema, body);
    return this.unitAct(ctx, (r) => r.fill(unitId, qty));
  }

  @RequirePermission('drybulk.operate')
  @Post('units/:id/thermometry')
  thermometry(@Ctx() ctx: RequestContext, @Param('id', id) unitId: string, @Body() body: unknown) {
    const { temperatureC } = parse(thermometrySchema, body);
    return this.unitAct(ctx, (r) => r.thermometry(unitId, temperatureC));
  }

  @RequirePermission('drybulk.operate')
  @Post('units/:id/stock')
  stock(@Ctx() ctx: RequestContext, @Param('id', id) unitId: string, @Body() body: unknown) {
    const { stockT } = parse(stockCountSchema, body);
    return this.unitAct(ctx, (r) => r.stockCount(unitId, stockT));
  }

  @RequirePermission('drybulk.operate')
  @Post('points/:id/status')
  pointStatus(@Ctx() ctx: RequestContext, @Param('id', id) eqId: string, @Body() body: unknown) {
    const x = parse(equipmentStatusSchema, body);
    return this.unitAct(ctx, (r) => r.equipmentStatus(eqId, ['truck_dumper', 'telescopic_spout', 'gravity_chute'], x.status, x.reason ?? null));
  }
}

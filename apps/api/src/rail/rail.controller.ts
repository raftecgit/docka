import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  containerPickSchema,
  damageSchema,
  planContainerSchema,
  qtySchema,
  reasonSchema,
  sealSchema,
  trainInputSchema,
  wagonPickSchema,
  type RailBoard,
  type RailOptions,
  type RailTrain,
  type RailWagon,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { RailRepository, trainNotFound, wagonNotFound } from './rail.repository';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const boardQuery = z.object({ facilityId: z.string().uuid(), date: day });
const trainId = new ParseUUIDPipe({ exceptionFactory: () => trainNotFound() });
const wagonId = new ParseUUIDPipe({ exceptionFactory: () => wagonNotFound() });
type Db = Parameters<Parameters<TenantDb['run']>[1]>[0];

/** Terminal ferroviário: composições, linhas e vagões. */
@Controller('rail')
export class RailController {
  constructor(private readonly tdb: TenantDb) {}
  private repo = (db: Db, ctx: RequestContext) => new RailRepository(db, ctx.locale);
  private onTrain(ctx: RequestContext, id: string, work: (r: RailRepository) => Promise<void>): Promise<RailTrain> {
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      await work(r);
      return r.train(id);
    });
  }
  private onWagon(ctx: RequestContext, id: string, work: (r: RailRepository) => Promise<void>): Promise<RailWagon> {
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      await work(r);
      return r.wagon(id);
    });
  }

  @RequirePermission('rail.operate')
  @Get()
  board(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<RailBoard> {
    const x = parse(boardQuery, q);
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).board(x.facilityId, x.date));
  }

  @RequirePermission('rail.operate')
  @Get('options')
  options(@Ctx() ctx: RequestContext): Promise<RailOptions> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).options());
  }

  @RequirePermission('rail.operate')
  @Get('trains/:id')
  train(@Ctx() ctx: RequestContext, @Param('id', trainId) id: string): Promise<RailTrain> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).train(id));
  }

  @RequirePermission('rail.operate')
  @Post('trains')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<RailTrain> {
    const i = parse(trainInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const r = this.repo(db, ctx);
      return r.train(await r.createTrain(i));
    });
  }

  @RequirePermission('rail.operate')
  @Post('trains/:id/arrive')
  arrive(@Ctx() ctx: RequestContext, @Param('id', trainId) id: string) {
    return this.onTrain(ctx, id, (r) => r.arrive(id));
  }

  @RequirePermission('rail.operate')
  @Post('trains/:id/wagons')
  addWagon(@Ctx() ctx: RequestContext, @Param('id', trainId) id: string, @Body() body: unknown) {
    const { wagonId: w } = parse(wagonPickSchema, body);
    return this.onTrain(ctx, id, (r) => r.addWagon(id, w));
  }

  @RequirePermission('rail.operate')
  @Post('trains/:id/plan')
  plan(@Ctx() ctx: RequestContext, @Param('id', trainId) id: string, @Body() body: unknown) {
    const { containerNumber } = parse(planContainerSchema, body);
    return this.onTrain(ctx, id, (r) => r.planContainer(id, containerNumber));
  }

  @RequirePermission('rail.release')
  @Post('trains/:id/release')
  release(@Ctx() ctx: RequestContext, @Param('id', trainId) id: string) {
    return this.onTrain(ctx, id, (r) => r.release(id));
  }

  @RequirePermission('rail.release')
  @Post('trains/:id/depart')
  depart(@Ctx() ctx: RequestContext, @Param('id', trainId) id: string) {
    return this.onTrain(ctx, id, (r) => r.depart(id));
  }

  @RequirePermission('rail.operate')
  @Get('wagons/:id')
  wagon(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string): Promise<RailWagon> {
    return this.tdb.run(ctx, (db) => this.repo(db, ctx).wagon(id));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/containers')
  loadContainer(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string, @Body() body: unknown) {
    const { yardInventoryId } = parse(containerPickSchema, body);
    return this.onWagon(ctx, id, (r) => r.loadContainer(id, yardInventoryId));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/containers/:loadId/remove')
  removeContainer(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string, @Param('loadId', wagonId) loadId: string) {
    return this.onWagon(ctx, id, (r) => r.removeContainer(id, loadId));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/load')
  load(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string, @Body() body: unknown) {
    const { qty } = parse(qtySchema, body);
    return this.onWagon(ctx, id, (r) => r.loadBulk(id, qty));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/finish-loading')
  finishLoading(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string) {
    return this.onWagon(ctx, id, (r) => r.finishLoading(id));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/unload')
  unload(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string, @Body() body: unknown) {
    const { qty } = parse(qtySchema, body);
    return this.onWagon(ctx, id, (r) => r.unloadBulk(id, qty));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/seal')
  seal(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string, @Body() body: unknown) {
    const { seals } = parse(sealSchema, body);
    return this.onWagon(ctx, id, (r) => r.seal(id, seals));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/damage')
  damage(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string, @Body() body: unknown) {
    const d = parse(damageSchema, body);
    return this.onWagon(ctx, id, (r) => r.damage(id, { damageType: d.damageType, location: d.location ?? null, severity: d.severity, notes: d.notes ?? null }));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/detach')
  detach(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string, @Body() body: unknown) {
    const { reason } = parse(reasonSchema, body);
    return this.onWagon(ctx, id, (r) => r.detach(id, reason));
  }

  @RequirePermission('rail.operate')
  @Post('wagons/:id/repair')
  repair(@Ctx() ctx: RequestContext, @Param('id', wagonId) id: string) {
    return this.onWagon(ctx, id, (r) => r.repair(id));
  }
}

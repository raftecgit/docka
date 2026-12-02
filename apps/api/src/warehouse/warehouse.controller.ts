import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { whDockSchema, whDockStatusSchema, whJobInputSchema, whProgressSchema, whReasonSchema, type WhBoard, type WhJob, type WhOptions } from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { WarehouseRepository, jobNotFound } from './warehouse.repository';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const boardQuery = z.object({ facilityId: z.string().uuid(), date: day });
const finishSchema = z.object({ qty: z.coerce.number().positive('validation.range').max(10000000).optional().nullable() });
const jobId = new ParseUUIDPipe({ exceptionFactory: () => jobNotFound() });
const areaId = new ParseUUIDPipe({ exceptionFactory: () => jobNotFound() });

/** Armazém – carga solta e CFS: trabalhos do dia, docas e pátio reservado ao armazém. */
@Controller('warehouse')
export class WarehouseController {
  constructor(private readonly tdb: TenantDb) {}

  private act(ctx: RequestContext, id: string, work: (r: WarehouseRepository) => Promise<void>): Promise<WhJob> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new WarehouseRepository(db);
      await work(repo);
      return repo.find(id);
    });
  }

  @RequirePermission('warehouse.operate')
  @Get('facilities')
  facilities(@Ctx() ctx: RequestContext): Promise<{ id: string; label: string }[]> {
    return this.tdb.run(ctx, (db) => new WarehouseRepository(db).facilities());
  }

  @RequirePermission('warehouse.operate')
  @Get()
  board(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<WhBoard> {
    const x = parse(boardQuery, q);
    return this.tdb.run(ctx, (db) => new WarehouseRepository(db).board(x.facilityId, x.date));
  }

  @RequirePermission('warehouse.operate')
  @Get('options')
  options(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<WhOptions> {
    const x = parse(boardQuery, q);
    return this.tdb.run(ctx, (db) => new WarehouseRepository(db).options(x.facilityId, x.date));
  }

  @RequirePermission('warehouse.operate')
  @Get('jobs/:id')
  job(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string): Promise<WhJob> {
    return this.tdb.run(ctx, (db) => new WarehouseRepository(db).find(id));
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<WhJob> {
    const j = parse(whJobInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new WarehouseRepository(db);
      return repo.find(await repo.create(j));
    });
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs/:id/dock')
  dock(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string, @Body() body: unknown): Promise<WhJob> {
    const { dockId } = parse(whDockSchema, body);
    return this.act(ctx, id, (r) => r.assignDock(id, dockId));
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs/:id/start')
  start(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string): Promise<WhJob> {
    return this.act(ctx, id, (r) => r.start(id));
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs/:id/progress')
  progress(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string, @Body() body: unknown): Promise<WhJob> {
    const { qty } = parse(whProgressSchema, body);
    return this.act(ctx, id, (r) => r.progress(id, qty));
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs/:id/finish')
  finish(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string, @Body() body: unknown): Promise<WhJob> {
    const { qty } = parse(finishSchema, body ?? {});
    return this.act(ctx, id, (r) => r.finish(id, qty ?? null));
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs/:id/cancel')
  cancel(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string, @Body() body: unknown): Promise<WhJob> {
    const { reason } = parse(whReasonSchema, body);
    return this.act(ctx, id, (r) => r.cancel(id, reason));
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs/:id/block')
  block(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string, @Body() body: unknown): Promise<WhJob> {
    const { reason } = parse(whReasonSchema, body);
    return this.act(ctx, id, (r) => r.setBlock(id, reason));
  }

  @RequirePermission('warehouse.operate')
  @Post('jobs/:id/unblock')
  unblock(@Ctx() ctx: RequestContext, @Param('id', jobId) id: string): Promise<WhJob> {
    return this.act(ctx, id, (r) => r.setBlock(id, null));
  }

  @RequirePermission('warehouse.operate')
  @Post('docks/:id/status')
  dockStatus(@Ctx() ctx: RequestContext, @Param('id', areaId) id: string, @Body() body: unknown): Promise<{ ok: true }> {
    const x = parse(whDockStatusSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await new WarehouseRepository(db).dockStatus(id, x.status, x.reason ?? null);
      return { ok: true as const };
    });
  }
}

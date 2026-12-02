import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  PHASE_FLOW,
  VISIT_TABS,
  berthingsSchema,
  visitInputSchema,
  visitLinesSchema,
  visitLockSchema,
  visitPhaseSchema,
  visitUpdateSchema,
  type BerthPlan,
  type HistoryEntry,
  type VisitDetail,
  type VisitPage,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { VisitsRepository } from './visits.repository';

const listQuery = z.object({
  q: z.string().trim().max(60).optional().default(''),
  tab: z.enum(VISIT_TABS).optional().default('active'),
  facilityId: z.string().uuid().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(50),
});
const planQuery = z.object({
  facilityId: z.string().uuid(),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
});

const notFound = () => new AppError('visits.errors.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });

/**
 * Visitas de navios: escala, horários, janelas do gate, armadores participantes e atracações.
 * A regra do gate (pode receber/entregar agora?) fica no banco: vessel_gate_check().
 */
@Controller('vessel-visits')
export class VisitsController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('vessels.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<VisitPage> {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const r = await new VisitsRepository(db).list({ ...q, facilityId: q.facilityId ?? null, from: q.from ?? null, to: q.to ?? null });
      return { ...r, page: q.page, pageSize: q.pageSize };
    });
  }

  /** Plano de atracação: cais × tempo. */
  @RequirePermission('vessels.view')
  @Get('berth-plan')
  plan(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<BerthPlan> {
    const q = parse(planQuery, query);
    if (Date.parse(q.to) - Date.parse(q.from) > 62 * 86400000) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { to: 'validation.range' });
    return this.tdb.run(ctx, (db) => new VisitsRepository(db).berthPlan(q.facilityId, q.from, q.to));
  }

  @RequirePermission('vessels.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<VisitDetail> {
    return this.tdb.run(ctx, (db) => this.detail(new VisitsRepository(db), id));
  }

  @RequirePermission('vessels.manage')
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<VisitDetail> {
    const input = parse(visitInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VisitsRepository(db);
      const id = await repo.create(input, ctx.userId);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('vessels.manage')
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<VisitDetail> {
    const input = parse(visitUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VisitsRepository(db);
      const cur = await this.detail(repo, id);
      if (cur.phase === 'archived') throw new AppError('visits.errors.archived', HttpStatus.CONFLICT);
      // a ordem dos horários vale para o resultado final (o que mudou + o que já estava gravado)
      const merged = { ...cur.times, ...input };
      const order = visitUpdateSchema.safeParse(Object.fromEntries(Object.entries(merged).filter(([k]) => k in cur.times)));
      if (!order.success) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, Object.fromEntries(order.error.issues.map((i) => [String(i.path[0]), i.message])));
      await repo.update(id, cur.facilityId, input);
      return this.detail(repo, id);
    });
  }

  /** Avança ou volta a fase (só para as fases permitidas a partir da atual). */
  @RequirePermission('vessels.manage')
  @Post(':id/phase')
  phase(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<VisitDetail> {
    const { phase } = parse(visitPhaseSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VisitsRepository(db);
      const cur = await this.detail(repo, id);
      if (!PHASE_FLOW[cur.phase].includes(phase)) {
        throw new AppError('visits.errors.phase', HttpStatus.CONFLICT, undefined, { from: cur.phase, to: phase });
      }
      if (phase === 'canceled' && cur.bookingCount > 0) throw new AppError('visits.errors.cancelWithBookings', HttpStatus.CONFLICT, undefined, { count: cur.bookingCount });
      await repo.setPhase(id, phase);
      return this.detail(repo, id);
    });
  }

  /** Trava/destrava: com a visita travada, o gate não recebe exportação e não se agenda para ela. */
  @RequirePermission('vessels.manage')
  @Post(':id/lock')
  lock(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<VisitDetail> {
    const input = parse(visitLockSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VisitsRepository(db);
      await this.detail(repo, id);
      await repo.setLock(id, input.locked, input.reason ?? null);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('vessels.manage')
  @Put(':id/lines')
  lines(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<VisitDetail> {
    const { lines } = parse(visitLinesSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VisitsRepository(db);
      await this.detail(repo, id);
      await repo.setLines(id, lines);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('vessels.manage')
  @Put(':id/berthings')
  berthings(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<VisitDetail> {
    const { berthings } = parse(berthingsSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new VisitsRepository(db);
      const cur = await this.detail(repo, id);
      await repo.setBerthings(id, cur.facilityId, berthings);
      return this.detail(repo, id);
    });
  }

  @RequirePermission('vessels.view')
  @Get(':id/history')
  history(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<HistoryEntry[]> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new VisitsRepository(db);
      await this.detail(repo, id);
      return repo.history(id);
    });
  }

  private async detail(repo: VisitsRepository, id: string): Promise<VisitDetail> {
    const v = await repo.find(id);
    if (!v) throw notFound();
    return v;
  }
}

import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  gateCallSchema,
  gateCounterSchema,
  gateIdentifySchema,
  gateInputSchema,
  gateRejectSchema,
  type GateActivity,
  type GateLane,
  type GateQueueItem,
  type GateResult,
  type GateVisit,
} from '@docka/shared';
import type { PoolClient } from 'pg';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { GateRepository, visitNotFound } from './gate.repository';
import { NotificationDispatcher } from '../notifications/dispatcher';

const facilityQuery = z.object({ facilityId: z.string().uuid() });
const queueQuery = z.object({ facilityId: z.string().uuid(), stage: z.enum(['in', 'out']) });
const visitQuery = z.object({ laneId: z.string().uuid().optional() });
const uuid = new ParseUUIDPipe({ exceptionFactory: () => visitNotFound() });

/** O histórico dos agendamentos mostra "gate" como origem do que acontece aqui. */
const fromGate = (db: PoolClient) => db.query(`SELECT set_config('app.event_source', 'gate', true)`);

/**
 * Console do gate: pistas, fila do pré-gate, conferência na pista e passagens de entrada e saída.
 * As checagens do agendamento são refeitas na hora real; o que estiver em vermelho só passa com ressalva
 * de quem tem gate.override.
 */
@Controller('gate')
export class GateController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  /** Chama o motorista pelo app para a pista de entrada (aviso no celular dele). */
  @RequirePermission('gate.operate')
  @Post('visits/:id/call')
  async call(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<GateVisit> {
    const { laneId } = parse(gateCallSchema, body);
    const out = await this.tdb.run(ctx, async (db) => {
      const repo = new GateRepository(db);
      await repo.call(id, laneId, ctx.userId);
      return repo.evaluate(id, laneId, [], s.permissions.includes('gate.override'));
    });
    this.dispatcher.kick();
    return out;
  }

  @RequirePermission('gate.operate')
  @Get('lanes')
  lanes(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<GateLane[]> {
    const { facilityId } = parse(facilityQuery, query);
    return this.tdb.run(ctx, async (db) => {
      await fromGate(db);
      return new GateRepository(db).lanes(facilityId);
    });
  }

  @RequirePermission('gate.operate')
  @Get('queue')
  queue(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<GateQueueItem[]> {
    const q = parse(queueQuery, query);
    return this.tdb.run(ctx, (db) => new GateRepository(db).queue(q.facilityId, q.stage));
  }

  @RequirePermission('gate.operate')
  @Get('activity')
  activity(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<GateActivity> {
    const { facilityId } = parse(facilityQuery, query);
    return this.tdb.run(ctx, (db) => new GateRepository(db).activity(facilityId));
  }

  /** QR do app, referência ou placa → visita no pré-gate (o agendamento passa a "no terminal"). */
  @RequirePermission('gate.operate')
  @Post('identify')
  identify(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown): Promise<GateVisit> {
    const { facilityId, code } = parse(gateIdentifySchema, body);
    return this.tdb.run(ctx, async (db) => {
      await fromGate(db);
      const repo = new GateRepository(db);
      const id = await repo.identify(facilityId, code, ctx.userId);
      return repo.evaluate(id, null, [], s.permissions.includes('gate.override'));
    });
  }

  @RequirePermission('gate.operate')
  @Get('visits/:id')
  visit(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Query() query: unknown): Promise<GateVisit> {
    const { laneId } = parse(visitQuery, query);
    return this.tdb.run(ctx, (db) => new GateRepository(db).evaluate(id, laneId ?? null, [], s.permissions.includes('gate.override')));
  }

  /** Confere de novo com o que o operador leu na pista (contêiner, lacre, avarias, balança), sem gravar. */
  @RequirePermission('gate.operate')
  @Post('visits/:id/check')
  check(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<GateVisit> {
    const input = parse(gateInputSchema, body);
    return this.tdb.run(ctx, (db) => new GateRepository(db).evaluate(id, input.laneId, input.items, s.permissions.includes('gate.override')));
  }

  @RequirePermission('gate.operate')
  @Post('visits/:id/gate-in')
  gateIn(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<GateResult> {
    return this.pass(ctx, s, id, body, 'in');
  }

  @RequirePermission('gate.operate')
  @Post('visits/:id/gate-out')
  gateOut(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<GateResult> {
    return this.pass(ctx, s, id, body, 'out');
  }

  private pass(ctx: RequestContext, s: Session, id: string, body: unknown, stage: 'in' | 'out'): Promise<GateResult> {
    const input = parse(gateInputSchema, body);
    const canOverride = s.permissions.includes('gate.override');
    return this.tdb.run(ctx, async (db) => {
      await fromGate(db);
      const repo = new GateRepository(db);
      await db.query(`SELECT id FROM truck_visits WHERE id = $1 FOR UPDATE`, [id]); // dois operadores não liberam o mesmo caminhão
      const lane = await repo.lane(input.laneId);
      const visit = await repo.evaluate(id, input.laneId, input.items, canOverride);
      if (visit.stage !== stage) throw new AppError(`gate.errors.wrongStage.${stage}`, HttpStatus.CONFLICT);
      let overridden = false;
      if (visit.verdict === 'blocked') {
        // pista fechada, pista errada ou visita fora de fase não passam nem com ressalva
        const hard = visit.checks.some((c) => c.level === 'error' && (c.key.startsWith('gate.lane.') || c.key.startsWith('gate.visit.')));
        if (!input.override || hard) throw new AppError('gate.errors.blocked', HttpStatus.CONFLICT, undefined, { details: visit.checks });
        if (!canOverride) throw new AppError('gate.errors.noOverride', HttpStatus.FORBIDDEN);
        overridden = true;
      }
      const eirs = await repo.pass(visit, lane, input, ctx.userId, overridden);
      return { visit: await repo.evaluate(id, null, [], canOverride), eirs };
    });
  }

  /** Manda ao balcão (aduana, carga perigosa, documentação): o caminhão fica no pré-gate marcado. */
  @RequirePermission('gate.operate')
  @Post('visits/:id/counter')
  counter(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<GateVisit> {
    const input = parse(gateCounterSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await fromGate(db);
      const repo = new GateRepository(db);
      const v = await repo.evaluate(id, null, [], false);
      if (v.stage !== 'in') throw new AppError('gate.errors.wrongStage.in', HttpStatus.CONFLICT);
      await repo.counter(id, input.counterType, input.reason);
      return repo.evaluate(id, input.laneId, [], s.permissions.includes('gate.override'));
    });
  }

  @RequirePermission('gate.operate')
  @Post('visits/:id/reject')
  reject(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<GateVisit> {
    const input = parse(gateRejectSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await fromGate(db);
      const repo = new GateRepository(db);
      const v = await repo.evaluate(id, null, [], false);
      if (v.stage !== 'in') throw new AppError('gate.errors.wrongStage.in', HttpStatus.CONFLICT);
      await repo.reject(v, input.reason);
      return repo.evaluate(id, null, [], s.permissions.includes('gate.override'));
    });
  }
}

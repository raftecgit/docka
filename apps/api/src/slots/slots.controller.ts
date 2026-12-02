import { Body, Controller, Delete, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  constraintInputSchema,
  slotCloseSchema,
  slotNotifySchema,
  slotUpdateSchema,
  templateInputSchema,
  templateUpdateSchema,
  type SlotAppointment,
  type SlotCell,
  type SlotDay,
  type TemplatesResponse,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { SlotsRepository, slotNotFound } from './slots.repository';

const dayQuery = z.object({
  facilityId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const facilityQuery = z.object({ facilityId: z.string().uuid() });
const uuid = new ParseUUIDPipe({ exceptionFactory: () => slotNotFound() });

/**
 * Janelas do gate: capacidade por hora e tipo de operação.
 * O modelo semanal gera as janelas (sync_time_slots); restrições pontuais reduzem ou fecham; o gatilho dos
 * agendamentos mantém o número de agendados de cada janela.
 */
@Controller()
export class SlotsController {
  constructor(private readonly tdb: TenantDb) {}

  /** Grade do dia: janelas, restrições e navios com recebimento/entrega no dia. */
  @RequirePermission('slots.view')
  @Get('slots/day')
  day(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<SlotDay> {
    const q = parse(dayQuery, query);
    return this.tdb.run(ctx, (db) => new SlotsRepository(db).day(q.facilityId, q.date));
  }

  @RequirePermission('slots.view')
  @Get('slots/:id')
  slot(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<SlotCell> {
    return this.tdb.run(ctx, (db) => new SlotsRepository(db).slot(id));
  }

  @RequirePermission('slots.view')
  @Get('slots/:id/appointments')
  appointments(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<SlotAppointment[]> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      await repo.slot(id);
      return repo.appointments(id);
    });
  }

  /** Muda a capacidade de uma janela ({capacity, priorityReserved}) ou volta ao modelo ({reset: true}). */
  @RequirePermission('slots.manage')
  @Patch('slots/:id')
  update(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<SlotCell> {
    const input = parse(slotUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      if ('reset' in input) await repo.resetCapacity(id);
      else await repo.setCapacity(id, input.capacity, input.priorityReserved);
      return repo.slot(id);
    });
  }

  /** Fecha a janela para novos agendamentos. Os já feitos continuam; avise as transportadoras. */
  @RequirePermission('slots.manage')
  @Post('slots/:id/close')
  close(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<SlotCell> {
    const { reason } = parse(slotCloseSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      await repo.close(id, reason, ctx.userId);
      return repo.slot(id);
    });
  }

  @RequirePermission('slots.manage')
  @Post('slots/:id/reopen')
  reopen(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<SlotCell> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      await repo.reopen(id);
      return repo.slot(id);
    });
  }

  @RequirePermission('slots.manage')
  @Post('slots/:id/notify')
  notify(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown) {
    const { message } = parse(slotNotifySchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      await repo.slot(id);
      return repo.notify([id], message);
    });
  }

  /* ---------------- restrições ---------------- */

  @RequirePermission('slots.manage')
  @Post('capacity-constraints')
  createConstraint(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const input = parse(constraintInputSchema, body);
    if (Date.parse(input.endsAt) - Date.parse(input.startsAt) > 92 * 86400000)
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { endsAt: 'slots.errors.periodTooLong' });
    return this.tdb.run(ctx, (db) => new SlotsRepository(db).createConstraint(input, ctx.userId));
  }

  @RequirePermission('slots.manage')
  @Post('capacity-constraints/:id/cancel')
  cancelConstraint(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string) {
    return this.tdb.run(ctx, async (db) => {
      await new SlotsRepository(db).cancelConstraint(id, ctx.userId);
      return { ok: true };
    });
  }

  /* ---------------- modelo semanal ---------------- */

  @RequirePermission('slots.view')
  @Get('slot-templates')
  templates(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<TemplatesResponse> {
    const { facilityId } = parse(facilityQuery, query);
    return this.tdb.run(ctx, async (db) => ({ templates: await new SlotsRepository(db).templates(facilityId), sync: null }));
  }

  /** Cada mudança no modelo acerta as janelas de hoje até +30 dias. */
  @RequirePermission('slots.manage')
  @Post('slot-templates')
  createTemplate(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<TemplatesResponse> {
    const input = parse(templateInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      await repo.createTemplate(input, ctx.userId);
      const sync = await repo.syncAhead(input.facilityId);
      return { templates: await repo.templates(input.facilityId), sync };
    });
  }

  @RequirePermission('slots.manage')
  @Patch('slot-templates/:id')
  updateTemplate(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<TemplatesResponse> {
    const input = parse(templateUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      const facilityId = await repo.updateTemplate(id, input);
      const sync = await repo.syncAhead(facilityId);
      return { templates: await repo.templates(facilityId), sync };
    });
  }

  @RequirePermission('slots.manage')
  @Delete('slot-templates/:id')
  deleteTemplate(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<TemplatesResponse> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new SlotsRepository(db);
      const facilityId = await repo.deleteTemplate(id);
      const sync = await repo.syncAhead(facilityId);
      return { templates: await repo.templates(facilityId), sync };
    });
  }
}

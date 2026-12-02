import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  APPT_TABS,
  UPCOMING_STATUSES,
  appointmentCreateSchema,
  appointmentDraftSchema,
  cancelAppointmentSchema,
  rescheduleSchema,
  type AppointmentDetail,
  type AppointmentFormOptions,
  type AppointmentPage,
  type AppointmentResources,
  type CheckResult,
  type SlotOption,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { AppointmentsRepository, apptNotFound } from './appointments.repository';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const listQuery = z.object({
  facilityId: z.string().uuid(),
  date: day,
  tab: z.enum(APPT_TABS).optional().default('all'),
  q: z.string().trim().max(60).optional().default(''),
  operationTypeId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
  companyId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(100),
});
const availabilityQuery = z.object({
  facilityId: z.string().uuid(),
  operationTypeId: z.string().uuid(),
  date: day,
  companyId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
  priority: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  vesselVisitId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
  lineId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
  kind: z.enum(['export_dry', 'export_reefer', 'export_hazard', 'empty_pickup', 'import_delivery']).optional().transform((v) => v ?? null),
  ignore: z.string().uuid().optional().transform((v) => v ?? null),
});
const resourcesQuery = z.object({ companyId: z.string().uuid().optional() });
const uuid = new ParseUUIDPipe({ exceptionFactory: () => apptNotFound() });

/**
 * Agendamentos de caminhões nas janelas do gate.
 * As checagens (janela, motorista, veículo, bloqueios, liberação da carga e janela do navio) ficam no repositório.
 * Usuário de transportadora vê e agenda só para a própria empresa.
 */
@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly tdb: TenantDb) {}

  /** A transportadora do usuário (se for de transportadora) manda; senão vale a escolhida. */
  private async company(repo: AppointmentsRepository, asked: string | null | undefined): Promise<string> {
    const scope = await repo.scope();
    if (scope) {
      if (asked && asked !== scope) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      return scope;
    }
    if (!asked) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { companyId: 'validation.required' });
    return asked;
  }

  private async load(repo: AppointmentsRepository, id: string, s: Session): Promise<AppointmentDetail> {
    const scope = await repo.scope();
    const d = await repo.find(id, { canChange: s.permissions.includes('appointments.create'), showQr: true });
    if (!d || (scope && d.companyId !== scope)) throw apptNotFound();
    return d;
  }

  @RequirePermission('appointments.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<AppointmentPage> {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const scope = await repo.scope();
      const r = await repo.list({ ...q, companyId: scope ?? q.companyId });
      return { ...r, page: q.page, pageSize: q.pageSize };
    });
  }

  @RequirePermission('appointments.view')
  @Get('options')
  options(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<AppointmentFormOptions> {
    const { facilityId } = parse(z.object({ facilityId: z.string().uuid() }), query);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      return repo.formOptions(facilityId, await repo.scope());
    });
  }

  /** Motoristas, cavalos e carretas da transportadora. */
  @RequirePermission('appointments.create')
  @Get('resources')
  resources(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<AppointmentResources> {
    const q = parse(resourcesQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      return repo.resources(await this.company(repo, q.companyId));
    });
  }

  @RequirePermission('appointments.create')
  @Get('availability')
  availability(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<SlotOption[]> {
    const q = parse(availabilityQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const companyId = await this.company(repo, q.companyId);
      const priority = (await repo.scope()) ? false : q.priority;
      return repo.availability({ ...q, companyId, priority, ignoreId: q.ignore });
    });
  }

  /** Confere o rascunho sem gravar (o formulário mostra as checagens enquanto se preenche). */
  @RequirePermission('appointments.create')
  @Post('check')
  check(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CheckResult> {
    const d = parse(appointmentDraftSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const companyId = await this.company(repo, d.companyId);
      if (await repo.scope()) d.isPriority = false;
      return (await repo.evaluate({ ...d, companyId })).result;
    });
  }

  @RequirePermission('appointments.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string): Promise<AppointmentDetail> {
    return this.tdb.run(ctx, (db) => this.load(new AppointmentsRepository(db), id, s));
  }

  @RequirePermission('appointments.create')
  @Post()
  create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown): Promise<AppointmentDetail> {
    const d = parse(appointmentCreateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const scope = await repo.scope();
      const companyId = await this.company(repo, d.companyId);
      if (scope) d.isPriority = false;
      await repo.lockSlot(d.slotId); // duas pessoas não pegam a última vaga ao mesmo tempo
      const ev = await repo.evaluate({ ...d, companyId });
      if (ev.result.blocking) {
        throw new AppError('appointments.errors.blocked', HttpStatus.CONFLICT, undefined, { details: ev.result.checks });
      }
      const id = await repo.create({ ...d, companyId }, ev, ctx.userId, scope ? 'web' : 'operator');
      return this.load(repo, id, s);
    });
  }

  /** Muda de janela (mesmo tipo de operação). Confere tudo de novo para a nova janela. */
  @RequirePermission('appointments.create')
  @Post(':id/reschedule')
  reschedule(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<AppointmentDetail> {
    const { slotId } = parse(rescheduleSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const cur = await this.load(repo, id, s);
      if (!cur.canChange) throw new AppError('appointments.errors.notUpcoming', HttpStatus.CONFLICT);
      if (slotId === cur.slotId) return cur;
      await repo.lockSlot(slotId);
      const r = (await repo.row(id))!;
      const ev = await repo.evaluate(repo.draftOf(r, cur.items, slotId), id);
      if (ev.result.blocking) throw new AppError('appointments.errors.blocked', HttpStatus.CONFLICT, undefined, { details: ev.result.checks });
      await repo.reschedule(id, slotId, cur.status === 'en_route' ? 'confirmed' : ev.result.status);
      return this.load(repo, id, s);
    });
  }

  @RequirePermission('appointments.cancel')
  @Post(':id/cancel')
  cancel(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<AppointmentDetail> {
    const { reason } = parse(cancelAppointmentSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const cur = await this.load(repo, id, s);
      if (!UPCOMING_STATUSES.includes(cur.status)) throw new AppError('appointments.errors.notUpcoming', HttpStatus.CONFLICT);
      await repo.cancel(id, reason, ctx.userId);
      return this.load(repo, id, s);
    });
  }

  /** O caminhão não veio: só depois do fim da janela. */
  @RequirePermission('appointments.create')
  @Post(':id/no-show')
  noShow(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string): Promise<AppointmentDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      if (await repo.scope()) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      const cur = await this.load(repo, id, s);
      if (!UPCOMING_STATUSES.includes(cur.status)) throw new AppError('appointments.errors.notUpcoming', HttpStatus.CONFLICT);
      if (Date.parse(cur.endsAt) > Date.now()) throw new AppError('appointments.errors.noShowEarly', HttpStatus.CONFLICT);
      await repo.noShow(id);
      return this.load(repo, id, s);
    });
  }

  /** Confere de novo a liberação da carga (bloqueios do TOS) e acerta a situação. */
  @RequirePermission('appointments.view')
  @Post(':id/revalidate')
  revalidate(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string): Promise<AppointmentDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const cur = await this.load(repo, id, s);
      if (!['pending_release', 'confirmed', 'requested'].includes(cur.status) || !cur.canChange) return cur;
      const r = (await repo.row(id))!;
      const ev = await repo.evaluate(repo.draftOf(r, cur.items, cur.slotId), id);
      await repo.setStatus(id, ev.result.status);
      return this.load(repo, id, s);
    });
  }

  @RequirePermission('appointments.view')
  @Post(':id/resend-qr')
  resendQr(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string): Promise<AppointmentDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new AppointmentsRepository(db);
      const cur = await this.load(repo, id, s);
      if (!cur.canChange && !UPCOMING_STATUSES.includes(cur.status)) throw new AppError('appointments.errors.notUpcoming', HttpStatus.CONFLICT);
      await repo.resendQr(id);
      return this.load(repo, id, s);
    });
  }
}

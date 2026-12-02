import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  LOW_RISK_PERMISSIONS,
  USER_FILTERS,
  userCreateSchema,
  userRolesSchema,
  userUpdateSchema,
  type HistoryEntry,
  type InviteResult,
  type TemporaryPassword,
  type UserCreated,
  type UserDetail,
  type UserPage,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { hashPassword, policyFor, storePassword, temporaryPassword } from '../auth/passwords';
import { UsersRepository } from './users.repository';
import { MailService } from '../notifications/mail';
import { NotificationDispatcher } from '../notifications/dispatcher';
import { sendInvite, sendResetLink } from './invites';

const listQuery = z.object({
  q: z.string().trim().max(100).optional().default(''),
  filter: z.enum(USER_FILTERS).optional().default('active'),
  roleId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const notFound = () => new AppError('users.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });

/**
 * Usuários do cliente. Regras de segurança:
 * - ninguém dá a outro um perfil com permissões que ele próprio não tem (escalada de privilégio);
 * - ninguém desativa a si mesmo nem altera os próprios perfis (evita ficar sem administrador por engano);
 * - a senha temporária aparece uma única vez, na resposta; no banco fica só o hash.
 */
@Controller('users')
@RequirePermission('users.manage')
export class UsersController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly mail: MailService,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<UserPage> {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const r = await new UsersRepository(db).list({ ...q, roleId: q.roleId ?? null });
      return { ...r, page: q.page, pageSize: q.pageSize };
    });
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<UserDetail> {
    return this.tdb.run(ctx, (db) => this.detail(new UsersRepository(db), id, ctx));
  }

  @Post()
  async create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown): Promise<UserCreated> {
    const { roles, sendInvite: invite, ...data } = parse(userCreateSchema, body);
    const out = await this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      await this.checkCompany(db, data.userType, data.companyId);
      await this.checkRoles(repo, s, roles);
      const id = await repo.create(data, ctx.userId);
      await repo.setRoles(id, roles, ctx.userId);
      if (invite) {
        // a pessoa cria a própria senha pelo link do e-mail; até lá a conta não tem senha (ninguém entra com ela)
        const inv = await sendInvite(db, { tenantId: ctx.tenantId, tenantName: s.tenantName, userId: id, inviter: s.userName, ip: ctx.clientIp });
        return { ...(await this.detail(repo, id, ctx)), invite: { mail: this.mail.status().mode, expiresAt: inv.expiresAt } };
      }
      const temp = temporaryPassword(await policyFor(db, ctx.tenantId));
      await storePassword(db, id, ctx.tenantId, await hashPassword(temp), true);
      return { ...(await this.detail(repo, id, ctx)), temporaryPassword: temp };
    });
    if (invite) this.dispatcher.kick();
    return out;
  }

  /** Reenvia o convite (anula o link anterior). Só para quem ainda não entrou no sistema. */
  @Post(':id/invite')
  @HttpCode(HttpStatus.OK)
  async invite(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string): Promise<InviteResult> {
    const out = await this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      const u = await this.detail(repo, id, ctx);
      if (u.status !== 'active') throw new AppError('users.inviteDisabled', HttpStatus.CONFLICT);
      if (u.lastLoginAt) throw new AppError('users.inviteAlreadyIn', HttpStatus.CONFLICT);
      const inv = await sendInvite(db, { tenantId: ctx.tenantId, tenantName: s.tenantName, userId: id, inviter: s.userName, ip: ctx.clientIp });
      return { mail: this.mail.status().mode, expiresAt: inv.expiresAt };
    });
    this.dispatcher.kick();
    return out;
  }

  /** Manda à pessoa um link por e-mail para ela mesma criar uma nova senha (alternativa à senha temporária). */
  @Post(':id/reset-link')
  @HttpCode(HttpStatus.OK)
  async resetLink(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<InviteResult> {
    const out = await this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      const u = await this.detail(repo, id, ctx);
      if (u.isSelf) throw new AppError('users.useMyPassword', HttpStatus.CONFLICT);
      if (u.status !== 'active') throw new AppError('users.inviteDisabled', HttpStatus.CONFLICT);
      const r = await sendResetLink(db, { tenantId: ctx.tenantId, userId: id, ip: ctx.clientIp });
      return { mail: this.mail.status().mode, expiresAt: r.expiresAt };
    });
    this.dispatcher.kick();
    return out;
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<UserDetail> {
    const data = parse(userUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      const current = await this.detail(repo, id, ctx);
      if (current.isSelf && data.status === 'disabled') throw new AppError('users.cannotDisableSelf', HttpStatus.CONFLICT);
      const userType = data.userType ?? current.userType;
      const companyId = data.companyId === undefined ? current.companyId : data.companyId;
      if (userType === 'carrier' && !companyId) {
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { companyId: 'users.companyRequired' });
      }
      await this.checkCompany(db, userType, companyId);
      await repo.update(id, data);
      if (data.status === 'disabled' && current.status === 'active') await repo.revokeSessions(id, 'user_disabled');
      return this.detail(repo, id, ctx);
    });
  }

  @Put(':id/roles')
  setRoles(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<UserDetail> {
    const { roles } = parse(userRolesSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      const current = await this.detail(repo, id, ctx);
      if (current.isSelf) throw new AppError('users.cannotChangeOwnRoles', HttpStatus.CONFLICT);
      // só confere os perfis que estão sendo acrescentados (os que o usuário já tinha podem continuar)
      const existing = new Set(current.roles.map((r) => `${r.roleId}|${r.facilityId ?? ''}`));
      await this.checkRoles(repo, s, roles.filter((r) => !existing.has(`${r.roleId}|${r.facilityId ?? ''}`)));
      await repo.setRoles(id, roles, ctx.userId);
      return this.detail(repo, id, ctx);
    });
  }

  @Post(':id/reset-password')
  resetPassword(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<TemporaryPassword> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      const u = await this.detail(repo, id, ctx);
      if (u.isSelf) throw new AppError('users.useMyPassword', HttpStatus.CONFLICT);
      const temp = temporaryPassword(await policyFor(db, ctx.tenantId));
      await storePassword(db, id, ctx.tenantId, await hashPassword(temp), true);
      await repo.revokeSessions(id, 'password_change');
      return { temporaryPassword: temp };
    });
  }

  @Post(':id/unlock')
  unlock(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<UserDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      await this.detail(repo, id, ctx);
      await repo.unlock(id);
      return this.detail(repo, id, ctx);
    });
  }

  @Post(':id/revoke-sessions')
  @HttpCode(HttpStatus.OK)
  revokeSessions(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<UserDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      const u = await this.detail(repo, id, ctx);
      if (u.isSelf) throw new AppError('logs.cannotRevokeOwn', HttpStatus.CONFLICT);
      await repo.revokeSessions(id, 'admin');
      return this.detail(repo, id, ctx);
    });
  }

  @Get(':id/history')
  history(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<HistoryEntry[]> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new UsersRepository(db);
      await this.detail(repo, id, ctx);
      return repo.history(id);
    });
  }

  /* ------------------------------------------------------------------ */

  private async detail(repo: UsersRepository, id: string, ctx: RequestContext): Promise<UserDetail> {
    const u = await repo.find(id, ctx.userId);
    if (!u) throw notFound();
    return u;
  }

  /** Perfis existem, instalações existem e o administrador tem todas as permissões que está concedendo. */
  private async checkRoles(repo: UsersRepository, s: Session, roles: { roleId: string; facilityId: string | null }[]) {
    const ids = [...new Set(roles.map((r) => r.roleId))];
    const { found, permissions } = await repo.permissionsOf(ids);
    if (found !== ids.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { roles: 'users.invalidRole' });
    if (!(await repo.facilitiesExist(roles.map((r) => r.facilityId).filter((f): f is string => !!f)))) {
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { roles: 'users.invalidRole' });
    }
    const missing = permissions.filter((p) => !s.permissions.includes(p) && !LOW_RISK_PERMISSIONS.includes(p));
    if (missing.length) throw new AppError('users.escalation', HttpStatus.FORBIDDEN, { roles: 'users.escalation' });
  }

  private async checkCompany(db: { query: (sql: string, p: unknown[]) => Promise<{ rowCount: number | null }> }, userType?: string, companyId?: string | null) {
    if (!companyId) return;
    const r = await db.query(`SELECT 1 FROM companies WHERE id = $1`, [companyId]);
    if (!r.rowCount) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { companyId: 'drivers.invalidCompany' });
    void userType;
  }
}

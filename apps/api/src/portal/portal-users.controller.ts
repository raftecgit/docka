import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CARRIER_ROLES, portalUserSchema, type CarrierRole, type InviteResult, type PortalUser, type PortalUsers } from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { MailService } from '../notifications/mail';
import { NotificationDispatcher } from '../notifications/dispatcher';
import { sendInvite } from '../users/invites';
import { PortalRepository } from './portal.repository';

type Db = Parameters<Parameters<TenantDb['run']>[1]>[0];
const notFound = () => new AppError('users.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

const LIST = `
  SELECT u.id, u.name, u.email, u.phone, u.status, u.last_login_at, u.password_hash IS NULL AS no_password,
         (SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
           WHERE ur.user_id = u.id AND r.tenant_id IS NULL AND r.code = ANY($2::text[])
           ORDER BY (r.code = 'carrier_admin') DESC LIMIT 1) AS role,
         (SELECT max(t.expires_at) FROM auth_tokens t
           WHERE t.user_id = u.id AND t.purpose = 'invite' AND t.used_at IS NULL AND t.expires_at > now()) AS invite_expires_at
    FROM users u
   WHERE u.company_id = $1 AND u.deleted_at IS NULL AND u.user_type = 'carrier'`;

/**
 * Portal: a gestora da transportadora convida e desativa os colegas da própria empresa.
 * Só usuários da mesma empresa, só os perfis de transportadora (gestor ou operador),
 * e com as mesmas instalações que ela tem — nunca mais acesso do que ela própria.
 */
@Controller('portal/users')
@RequirePermission('carrier.users')
export class PortalUsersController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly mail: MailService,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  @Get()
  list(@Ctx() ctx: RequestContext): Promise<PortalUsers> {
    return this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      const r = await db.query(`${LIST} ORDER BY u.status = 'active' DESC, u.name`, [c.id, CARRIER_ROLES]);
      return { items: r.rows.map((x) => this.item(x, ctx.userId)) };
    });
  }

  @Post()
  async create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown): Promise<PortalUser> {
    const x = parse(portalUserSchema, body);
    const out = await this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      const facilities = await this.myFacilities(db, ctx.userId!);
      if (!facilities.length) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
      const role = await this.roleId(db, x.role);
      const r = await db.query(
        `INSERT INTO users (tenant_id, company_id, user_type, name, email, phone, locale, status, must_change_password, invited_by, invited_at)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, 'carrier', $2, $3, $4, $5, 'active', true, $6, now())
         RETURNING id`,
        [c.id, x.name, x.email, x.phone ?? null, x.locale, ctx.userId],
      );
      const id = r.rows[0].id as string;
      for (const f of facilities) {
        await db.query(`INSERT INTO user_roles (user_id, role_id, facility_id, granted_by) VALUES ($1, $2, $3, $4)`, [id, role, f, ctx.userId]);
      }
      await sendInvite(db, { tenantId: ctx.tenantId, tenantName: s.tenantName, userId: id, inviter: s.userName, ip: ctx.clientIp });
      return this.one(db, c.id, id, ctx.userId);
    });
    this.dispatcher.kick();
    return out;
  }

  @Post(':id/invite')
  @HttpCode(HttpStatus.OK)
  async invite(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string): Promise<InviteResult> {
    const out = await this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      const u = await this.one(db, c.id, id, ctx.userId);
      if (u.status === 'disabled') throw new AppError('users.inviteDisabled', HttpStatus.CONFLICT);
      if (u.lastLoginAt) throw new AppError('users.inviteAlreadyIn', HttpStatus.CONFLICT);
      const inv = await sendInvite(db, { tenantId: ctx.tenantId, tenantName: s.tenantName, userId: id, inviter: s.userName, ip: ctx.clientIp });
      return { mail: this.mail.status().mode, expiresAt: inv.expiresAt };
    });
    this.dispatcher.kick();
    return out;
  }

  @Post(':id/disable')
  @HttpCode(HttpStatus.OK)
  disable(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<PortalUser> {
    return this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      const u = await this.one(db, c.id, id, ctx.userId);
      if (u.isSelf) throw new AppError('users.cannotDisableSelf', HttpStatus.CONFLICT);
      await db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [id]);
      await db.query(`UPDATE user_sessions SET revoked_at = now(), revoke_reason = 'user_disabled' WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
      await db.query(`UPDATE auth_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [id]);
      return this.one(db, c.id, id, ctx.userId);
    });
  }

  @Post(':id/enable')
  @HttpCode(HttpStatus.OK)
  enable(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<PortalUser> {
    return this.tdb.run(ctx, async (db) => {
      const c = await new PortalRepository(db).company();
      await this.one(db, c.id, id, ctx.userId);
      await db.query(`UPDATE users SET status = 'active' WHERE id = $1`, [id]);
      return this.one(db, c.id, id, ctx.userId);
    });
  }

  /* ------------------------------------------------------------------ */

  private item(x: Record<string, any>, selfId: string | null): PortalUser {
    const invited = x.status === 'active' && !x.last_login_at && x.no_password;
    return {
      id: x.id,
      name: x.name,
      email: x.email,
      phone: x.phone,
      role: x.role as CarrierRole | null,
      status: x.status !== 'active' ? 'disabled' : invited ? 'invited' : 'active',
      lastLoginAt: iso(x.last_login_at),
      inviteExpiresAt: iso(x.invite_expires_at),
      isSelf: x.id === selfId,
    };
  }

  /** Usuário da própria empresa; de outra empresa responde "não encontrado". */
  private async one(db: Db, companyId: string, id: string, selfId: string | null): Promise<PortalUser> {
    const r = await db.query(`${LIST} AND u.id = $3`, [companyId, CARRIER_ROLES, id]);
    if (!r.rows[0]) throw notFound();
    return this.item(r.rows[0], selfId);
  }

  /** Instalações em que a gestora tem perfil de transportadora (o convidado recebe as mesmas). */
  private async myFacilities(db: Db, userId: string): Promise<(string | null)[]> {
    const r = await db.query(
      `SELECT DISTINCT ur.facility_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = $1 AND r.tenant_id IS NULL AND r.code = ANY($2::text[])
          AND (ur.valid_until IS NULL OR ur.valid_until > now())`,
      [userId, CARRIER_ROLES],
    );
    const ids = r.rows.map((x) => x.facility_id as string | null);
    // perfil sem instalação definida = todas as instalações: o convidado recebe igual
    return ids.includes(null) ? [null] : ids;
  }

  private async roleId(db: Db, code: CarrierRole): Promise<string> {
    const r = await db.query(`SELECT id FROM roles WHERE tenant_id IS NULL AND code = $1`, [code]);
    if (!r.rows[0]) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { role: 'users.invalidRole' });
    return r.rows[0].id;
  }
}

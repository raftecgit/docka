import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import * as argon2 from 'argon2';
import type { AccessToken, LastAccess, Locale, LoginResult, Me, SessionOption } from '@docka/shared';
import { AuthDb } from '../db/auth-db.service';
import { AppError } from '../common/errors';
import { hashToken, newToken } from './session-token';
import { assertNewPassword, hashPassword, policyFor, storePassword } from './passwords';
import { accessLink, createAccessToken, queueEmail } from '../notifications/access';
import { NotificationDispatcher } from '../notifications/dispatcher';

/** Sessão válida, já conferida no banco. É o que o guard pendura na requisição. */
export interface Session {
  id: string;
  tenantId: string;
  tenantName: string;
  userId: string;
  userName: string;
  email: string;
  locale: Locale;
  facility: { id: string; code: string; name: string } | null;
  role: { id: string; code: string; name: string } | null;
  permissions: string[];
  expiresAt: string;
}

interface Candidate {
  id: string;
  tenant_id: string;
  tenant_name: string;
  name: string;
  status: string;
  password_hash: string | null;
  mfa_enabled: boolean;
  locked_minutes: number;
  lockout_threshold: number;
  lockout_minutes: number;
  mfa_required: boolean;
  session_max_hours: number;
  remember_me_days: number;
  ip_allowed: boolean;
  must_change: boolean;
}

export interface LoginOutcome {
  token: string | null;
  /** null = cookie de sessão do navegador; número = segundos ("manter conectado"). */
  maxAge: number | null;
  result: LoginResult;
}

const invalid = () => new AppError('login.invalidGeneric', HttpStatus.UNAUTHORIZED);
const locked = (minutes: number) => new AppError('login.locked.retry', 423, undefined, { minutes: Math.max(1, minutes) });

@Injectable()
export class AuthService implements OnModuleInit {
  /** Hash usado quando o e-mail não existe, para a resposta levar o mesmo tempo (não revela quem tem conta). */
  private dummyHash = '';

  constructor(
    private readonly db: AuthDb,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await argon2.hash('docka-dummy-password', { type: argon2.argon2id });
  }

  /* ------------------------------------------------------------------ */
  /* Login                                                               */
  /* ------------------------------------------------------------------ */

  async login(
    input: { email: string; password: string; remember: boolean; tenantId?: string; newPassword?: string },
    ip: string | null,
    userAgent: string | null,
  ): Promise<LoginOutcome> {
    const blocked = await this.db.query<{ b: boolean }>('SELECT is_ip_blocked($1::inet, NULL) AS b', [ip]);
    if (blocked.rows[0]?.b) {
      await this.attempt(null, null, input.email, 'ip_blocked', ip, userAgent);
      throw new AppError('login.ipBlocked', HttpStatus.FORBIDDEN);
    }

    const { rows: candidates } = await this.db.query<Candidate>(
      `SELECT u.id, u.tenant_id, t.name AS tenant_name, u.name, u.status, u.password_hash, u.mfa_enabled,
              GREATEST(0, ceil(extract(epoch FROM (u.locked_until - now())) / 60))::int AS locked_minutes,
              COALESCE(sp.lockout_threshold, 5)  AS lockout_threshold,
              COALESCE(sp.lockout_minutes, 15)   AS lockout_minutes,
              COALESCE(sp.mfa_required, true)    AS mfa_required,
              COALESCE(sp.session_max_hours, 12) AS session_max_hours,
              COALESCE(sp.remember_me_days, 14)  AS remember_me_days,
              (sp.allowed_ip_ranges IS NULL OR $3::inet IS NULL OR $3::inet <<= ANY (sp.allowed_ip_ranges)) AS ip_allowed,
              (u.must_change_password
                OR (sp.password_max_age_days IS NOT NULL
                    AND COALESCE(u.password_changed_at, u.created_at) < now() - make_interval(days => sp.password_max_age_days))) AS must_change
         FROM users u
         JOIN tenants t ON t.id = u.tenant_id AND t.active
         LEFT JOIN security_policies sp ON sp.tenant_id = u.tenant_id
        WHERE lower(u.email) = $1 AND u.deleted_at IS NULL
          AND ($2::uuid IS NULL OR u.tenant_id = $2::uuid)
        ORDER BY t.name`,
      [input.email, input.tenantId ?? null, ip],
    );

    if (candidates.length === 0) {
      await argon2.verify(this.dummyHash, input.password).catch(() => false);
      await this.attempt(null, null, input.email, 'unknown_user', ip, userAgent);
      throw invalid();
    }

    const matched: Candidate[] = [];
    for (const c of candidates) {
      if (c.password_hash && (await argon2.verify(c.password_hash, input.password).catch(() => false))) matched.push(c);
    }

    // Senha errada: conta a tentativa em cada conta com esse e-mail (bloqueio contra força bruta).
    if (matched.length === 0) {
      let left = Infinity;
      let lockedNow: number | null = null;
      for (const c of candidates) {
        if (c.locked_minutes > 0) {
          lockedNow = c.locked_minutes;
          continue;
        }
        if (c.status !== 'active') continue;
        const r = await this.db.tx(async (db) => {
          const q = await db.query<{ left: number }>('SELECT register_login_failure($1, $2::inet) AS left', [c.id, ip]);
          await db.query(
            `UPDATE login_attempts SET email_entered = $1, user_agent = $2
              WHERE user_id = $3 AND email_entered IS NULL AND occurred_at > now() - interval '5 seconds'`,
            [input.email, userAgent, c.id],
          );
          return q.rows[0].left;
        }, ip);
        if (r === 0) {
          lockedNow = c.lockout_minutes;
          // avisa a pessoa por e-mail: alguém errou a senha várias vezes na conta dela
          await queueEmail(this.db, {
            tenantId: c.tenant_id,
            userId: c.id,
            template: 'account_locked',
            payload: { tentativas: String(c.lockout_threshold), minutos: String(c.lockout_minutes) },
            locale: null,
          }).catch(() => undefined);
          this.dispatcher.kick();
        }
        left = Math.min(left, r);
      }
      if (candidates.length === 1) {
        if (lockedNow !== null) throw locked(lockedNow);
        if (left <= 2) throw new AppError('login.invalid', HttpStatus.UNAUTHORIZED, undefined, { left });
      }
      throw invalid();
    }

    if (matched.length > 1 && !input.tenantId) {
      return {
        token: null,
        maxAge: null,
        result: { step: 'tenant', tenants: matched.map((m) => ({ id: m.tenant_id, name: m.tenant_name })) },
      };
    }

    const u = matched[0];
    if (u.locked_minutes > 0) {
      await this.attempt(u.tenant_id, u.id, input.email, 'locked', ip, userAgent);
      throw locked(u.locked_minutes);
    }
    if (u.status !== 'active') {
      await this.attempt(u.tenant_id, u.id, input.email, 'disabled', ip, userAgent);
      throw new AppError('login.disabled', HttpStatus.FORBIDDEN);
    }
    const tenantBlocked = await this.db.query<{ b: boolean }>('SELECT is_ip_blocked($1::inet, $2) AS b', [ip, u.tenant_id]);
    if (!u.ip_allowed || tenantBlocked.rows[0]?.b) {
      await this.attempt(u.tenant_id, u.id, input.email, 'ip_blocked', ip, userAgent);
      throw new AppError('login.ipBlocked', HttpStatus.FORBIDDEN);
    }
    // Primeiro acesso (senha temporária) ou senha vencida: troca antes de entrar.
    if (u.must_change) {
      const policy = await policyFor(this.db, u.tenant_id);
      if (!input.newPassword) {
        const first = (await this.db.query<{ m: boolean }>('SELECT must_change_password AS m FROM users WHERE id = $1', [u.id])).rows[0].m;
        return { token: null, maxAge: null, result: { step: 'password', reason: first ? 'first' : 'expired', name: u.name, policy } };
      }
      await assertNewPassword(this.db, u.id, policy, input.newPassword, u.password_hash);
      const hash = await hashPassword(input.newPassword);
      await this.db.tx(async (db) => {
        await storePassword(db, u.id, u.tenant_id, hash, false);
        await db.query(
          `INSERT INTO login_attempts (tenant_id, user_id, email_entered, result, auth_method, ip, user_agent)
           VALUES ($1, $2, $3, 'reset_completed', 'password', $4::inet, $5)`,
          [u.tenant_id, u.id, input.email, ip, userAgent],
        );
      }, ip, u.id);
    }

    // Verificação em duas etapas: ainda não implementada. Se a política exige, NÃO deixa entrar.
    if (u.mfa_required || u.mfa_enabled) {
      await this.attempt(u.tenant_id, u.id, input.email, 'mfa_required', ip, userAgent);
      throw new AppError('login.mfaUnavailable', HttpStatus.FORBIDDEN);
    }

    const options = await this.options(u.id, u.tenant_id);
    if (options.length === 0) throw new AppError('login.noRole', HttpStatus.FORBIDDEN);

    const lastAccess = await this.lastAccess(u.id);
    const token = newToken();
    const lifetimeSeconds = input.remember ? u.remember_me_days * 86400 : u.session_max_hours * 3600;
    const auto = options.length === 1 ? options[0] : null;

    await this.db.tx(
      async (db) => {
        await db.query('SELECT register_login_success($1, $2::inet, $3)', [u.id, ip, 'password']);
        await db.query(
          `UPDATE login_attempts SET email_entered = $1, user_agent = $2
            WHERE user_id = $3 AND result = 'success' AND email_entered IS NULL AND occurred_at > now() - interval '5 seconds'`,
          [input.email, userAgent, u.id],
        );
        await db.query(
          `INSERT INTO user_sessions (tenant_id, user_id, facility_id, role_id, auth_method, mfa_passed,
                                      refresh_token_hash, ip, user_agent, expires_at, remember)
           VALUES ($1, $2, $3, $4, 'password', false, $5, $6::inet, $7, now() + make_interval(secs => $8), $9)`,
          [u.tenant_id, u.id, auto?.facilityId ?? null, auto?.roleId ?? null, hashToken(token), ip, userAgent, lifetimeSeconds, input.remember],
        );
      },
      ip,
      u.id,
    );

    const maxAge = input.remember ? lifetimeSeconds : null;
    if (auto) {
      const session = await this.resolve(token);
      return { token, maxAge, result: { step: 'done', me: await this.me(session!) } };
    }
    return { token, maxAge, result: { step: 'select', name: u.name, options, lastAccess } };
  }

  /* ------------------------------------------------------------------ */
  /* Escolha de instalação e perfil                                      */
  /* ------------------------------------------------------------------ */

  async options(userId: string, tenantId: string): Promise<SessionOption[]> {
    const { rows } = await this.db.query<SessionOption>(
      `SELECT DISTINCT f.id AS "facilityId", f.code AS "facilityCode", f.name AS "facilityName",
              r.id AS "roleId", r.code AS "roleCode", r.name AS "roleName"
         FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
         LEFT JOIN facilities f ON f.tenant_id = $2 AND f.active AND (ur.facility_id IS NULL OR f.id = ur.facility_id)
        WHERE ur.user_id = $1
          AND (ur.valid_until IS NULL OR ur.valid_until > now())
          AND (ur.facility_id IS NULL OR f.id IS NOT NULL)
        ORDER BY "facilityName" NULLS FIRST, "roleName"`,
      [userId, tenantId],
    );
    return rows;
  }

  async select(session: Session, facilityId: string | null, roleId: string): Promise<Me> {
    const options = await this.options(session.userId, session.tenantId);
    const ok = options.some((o) => o.roleId === roleId && o.facilityId === facilityId);
    if (!ok) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    await this.db.query('UPDATE user_sessions SET facility_id = $1, role_id = $2, last_seen_at = now() WHERE id = $3', [
      facilityId,
      roleId,
      session.id,
    ]);
    const fresh = await this.resolveById(session.id);
    return this.me(fresh!);
  }

  /* ------------------------------------------------------------------ */
  /* Sessão                                                              */
  /* ------------------------------------------------------------------ */

  resolve(token: string): Promise<Session | null> {
    return this.load('s.refresh_token_hash = $1', hashToken(token));
  }

  private resolveById(id: string): Promise<Session | null> {
    return this.load('s.id = $1', id);
  }

  private async load(where: string, param: string): Promise<Session | null> {
    const { rows } = await this.db.query<{
      id: string; tenant_id: string; tenant_name: string; tenant_active: boolean; user_id: string; name: string;
      email: string; locale: Locale; user_ok: boolean; expired: boolean; idle: boolean; touch: boolean; expires_at: Date;
      facility_id: string | null; facility_code: string | null; facility_name: string | null;
      role_id: string | null; role_code: string | null; role_name: string | null; permissions: string[];
    }>(
      `SELECT s.id, s.tenant_id, t.name AS tenant_name, t.active AS tenant_active, s.user_id, u.name, u.email, u.locale,
              (u.status = 'active' AND u.deleted_at IS NULL AND (u.locked_until IS NULL OR u.locked_until < now())) AS user_ok,
              (s.expires_at <= now()) AS expired,
              (NOT s.remember AND s.last_seen_at < now() - make_interval(mins => COALESCE(sp.session_idle_minutes, 30))) AS idle,
              (s.last_seen_at < now() - interval '60 seconds') AS touch,
              s.expires_at, s.facility_id, f.code AS facility_code, f.name AS facility_name,
              s.role_id, r.code AS role_code, r.name AS role_name,
              COALESCE((SELECT array_agg(rp.permission_code ORDER BY rp.permission_code)
                          FROM role_permissions rp
                         WHERE rp.role_id = s.role_id
                           AND EXISTS (SELECT 1 FROM user_roles ur
                                        WHERE ur.user_id = s.user_id AND ur.role_id = s.role_id
                                          AND (ur.facility_id IS NULL OR ur.facility_id = s.facility_id)
                                          AND (ur.valid_until IS NULL OR ur.valid_until > now()))), '{}') AS permissions
         FROM user_sessions s
         JOIN users u   ON u.id = s.user_id
         JOIN tenants t ON t.id = s.tenant_id
         LEFT JOIN security_policies sp ON sp.tenant_id = s.tenant_id
         LEFT JOIN facilities f ON f.id = s.facility_id
         LEFT JOIN roles r      ON r.id = s.role_id
        WHERE ${where} AND s.revoked_at IS NULL`,
      [param],
    );
    const s = rows[0];
    if (!s) return null;

    const reason = s.expired ? 'max_age' : s.idle ? 'idle_timeout' : !s.user_ok || !s.tenant_active ? 'user_disabled' : null;
    if (reason) {
      await this.revoke(s.id, reason);
      return null;
    }
    if (s.touch) await this.db.query('UPDATE user_sessions SET last_seen_at = now() WHERE id = $1', [s.id]);

    return {
      id: s.id,
      tenantId: s.tenant_id,
      tenantName: s.tenant_name,
      userId: s.user_id,
      userName: s.name,
      email: s.email,
      locale: s.locale,
      facility: s.facility_id ? { id: s.facility_id, code: s.facility_code!, name: s.facility_name! } : null,
      role: s.role_id ? { id: s.role_id, code: s.role_code!, name: s.role_name! } : null,
      permissions: s.permissions,
      expiresAt: new Date(s.expires_at).toISOString(),
    };
  }

  async me(s: Session): Promise<Me> {
    const options = await this.options(s.userId, s.tenantId);
    return {
      user: { id: s.userId, name: s.userName, email: s.email, locale: s.locale },
      tenant: { id: s.tenantId, name: s.tenantName },
      facility: s.facility,
      role: s.role,
      permissions: s.permissions,
      canSwitch: options.length > 1,
      expiresAt: s.expiresAt,
    };
  }

  async switchOptions(s: Session): Promise<{ name: string; options: SessionOption[]; lastAccess: LastAccess | null }> {
    return { name: s.userName, options: await this.options(s.userId, s.tenantId), lastAccess: null };
  }

  async revoke(sessionId: string, reason: 'logout' | 'idle_timeout' | 'max_age' | 'user_disabled'): Promise<void> {
    await this.db.query('UPDATE user_sessions SET revoked_at = now(), revoke_reason = $2 WHERE id = $1 AND revoked_at IS NULL', [
      sessionId,
      reason,
    ]);
  }

  /** Troca de senha pelo próprio usuário. Encerra as outras sessões dele. */
  async changePassword(s: Session, currentPassword: string, newPassword: string, ip: string | null): Promise<void> {
    const r = await this.db.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [s.userId]);
    const current = r.rows[0]?.password_hash ?? null;
    if (!current || !(await argon2.verify(current, currentPassword).catch(() => false))) {
      throw new AppError('login.reset.wrongCurrent', HttpStatus.BAD_REQUEST, { currentPassword: 'login.reset.wrongCurrent' });
    }
    const policy = await policyFor(this.db, s.tenantId);
    await assertNewPassword(this.db, s.userId, policy, newPassword, current);
    const hash = await hashPassword(newPassword);
    await this.db.tx(async (db) => {
      await storePassword(db, s.userId, s.tenantId, hash, false);
      await db.query(
        `UPDATE user_sessions SET revoked_at = now(), revoke_reason = 'password_change'
          WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [s.userId, s.id],
      );
      await db.query(
        `INSERT INTO login_attempts (tenant_id, user_id, email_entered, result, auth_method, ip)
         VALUES ($1, $2, $3, 'reset_completed', 'password', $4::inet)`,
        [s.tenantId, s.userId, s.email, ip],
      );
    }, ip, s.userId);
  }

  passwordPolicy(s: Session) {
    return policyFor(this.db, s.tenantId);
  }

  async setLocale(s: Session, locale: Locale): Promise<void> {
    await this.db.tx((db) => db.query('UPDATE users SET locale = $1 WHERE id = $2', [locale, s.userId]), null, s.userId);
  }

  /* ------------------------------------------------------------------ */
  /* Autoatendimento: esqueci minha senha, convite                       */
  /* ------------------------------------------------------------------ */

  /**
   * "Esqueci minha senha". A resposta é sempre a mesma (não revela se o e-mail tem conta).
   * Para cada conta ativa com esse e-mail (pode haver uma por cliente) sai um e-mail com um link de uso único.
   * No máximo 3 pedidos por conta a cada 15 minutos.
   */
  async forgot(email: string, ip: string | null, userAgent: string | null): Promise<void> {
    const blocked = await this.db.query<{ b: boolean }>('SELECT is_ip_blocked($1::inet, NULL) AS b', [ip]);
    if (blocked.rows[0]?.b) return;
    const { rows } = await this.db.query<{ id: string; tenant_id: string; name: string; locale: string; recent: number }>(
      `SELECT u.id, u.tenant_id, u.name, u.locale,
              (SELECT count(*) FROM auth_tokens t WHERE t.user_id = u.id AND t.purpose = 'password_reset'
                  AND t.created_at > now() - interval '15 minutes')::int AS recent
         FROM users u JOIN tenants t ON t.id = u.tenant_id AND t.active
        WHERE lower(u.email) = $1 AND u.deleted_at IS NULL AND u.status = 'active'
          AND u.user_type IN ('staff', 'carrier', 'customer', 'authority')`,
      [email],
    );
    for (const u of rows) {
      if (u.recent >= 3) continue;
      await this.db.tx(
        async (db) => {
          const tk = await createAccessToken(db, { tenantId: u.tenant_id, userId: u.id, purpose: 'password_reset', ip });
          await queueEmail(db, {
            tenantId: u.tenant_id,
            userId: u.id,
            template: 'password_reset',
            payload: { nome: u.name.split(' ')[0], minutos: String(tk.minutes), link: accessLink(u.locale, tk.token) },
            locale: u.locale,
          });
          await db.query(
            `INSERT INTO login_attempts (tenant_id, user_id, email_entered, result, auth_method, ip, user_agent)
             VALUES ($1, $2, $3, 'reset_requested', 'password', $4::inet, $5)`,
            [u.tenant_id, u.id, email, ip, userAgent],
          );
        },
        ip,
        u.id,
      );
    }
    this.dispatcher.kick();
  }

  private async findToken(token: string) {
    const { rows } = await this.db.query<{
      id: string; user_id: string; tenant_id: string; purpose: 'invite' | 'password_reset'; expired: boolean;
      expires_at: Date; name: string; email: string; password_hash: string | null; tenant: string;
    }>(
      `SELECT t.id, t.user_id, t.tenant_id, t.purpose, (t.expires_at <= now()) AS expired, t.expires_at,
              u.name, u.email, u.password_hash, tn.name AS tenant
         FROM auth_tokens t
         JOIN users u ON u.id = t.user_id AND u.deleted_at IS NULL AND u.status = 'active'
         JOIN tenants tn ON tn.id = t.tenant_id AND tn.active
        WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.purpose IN ('invite', 'password_reset')`,
      [hashToken(token)],
    );
    const t = rows[0];
    if (!t) throw new AppError('access.invalid', HttpStatus.NOT_FOUND);
    if (t.expired) throw new AppError(t.purpose === 'invite' ? 'access.inviteExpired' : 'access.expired', HttpStatus.GONE);
    return t;
  }

  /** O que a tela de criar senha mostra ao abrir o link. */
  async checkToken(token: string): Promise<AccessToken> {
    const t = await this.findToken(token);
    const [user, domain] = t.email.split('@');
    return {
      purpose: t.purpose,
      name: t.name,
      tenant: t.tenant,
      emailMasked: `${user.slice(0, 2)}•••@${domain}`,
      expiresAt: new Date(t.expires_at).toISOString(),
      policy: await policyFor(this.db, t.tenant_id),
    };
  }

  /** Cria a senha a partir do link (convite ou redefinição). Encerra as sessões abertas da conta. */
  async useToken(token: string, newPassword: string, ip: string | null, userAgent: string | null): Promise<void> {
    const t = await this.findToken(token);
    const policy = await policyFor(this.db, t.tenant_id);
    await assertNewPassword(this.db, t.user_id, policy, newPassword, t.password_hash);
    const hash = await hashPassword(newPassword);
    await this.db.tx(
      async (db) => {
        const used = await db.query(`UPDATE auth_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL`, [t.id]);
        if (!used.rowCount) throw new AppError('access.invalid', HttpStatus.NOT_FOUND);
        await storePassword(db, t.user_id, t.tenant_id, hash, false);
        await db.query(
          `UPDATE user_sessions SET revoked_at = now(), revoke_reason = 'password_change' WHERE user_id = $1 AND revoked_at IS NULL`,
          [t.user_id],
        );
        await db.query(
          `INSERT INTO login_attempts (tenant_id, user_id, email_entered, result, auth_method, ip, user_agent)
           VALUES ($1, $2, $3, $4, 'password', $5::inet, $6)`,
          [t.tenant_id, t.user_id, t.email, t.purpose === 'invite' ? 'invite_accepted' : 'reset_completed', ip, userAgent],
        );
      },
      ip,
      t.user_id,
    );
  }

  /* ------------------------------------------------------------------ */

  private async lastAccess(userId: string): Promise<LastAccess | null> {
    const { rows } = await this.db.query<{ at: Date; ip: string | null; place: string | null }>(
      `SELECT occurred_at AS at, host(ip) AS ip, geo_label AS place FROM login_attempts
        WHERE user_id = $1 AND result IN ('success', 'sso_success')
        ORDER BY occurred_at DESC LIMIT 1`,
      [userId],
    );
    return rows[0] ? { at: new Date(rows[0].at).toISOString(), ip: rows[0].ip, place: rows[0].place } : null;
  }

  private async attempt(
    tenantId: string | null,
    userId: string | null,
    email: string,
    result: string,
    ip: string | null,
    userAgent: string | null,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO login_attempts (tenant_id, user_id, email_entered, result, auth_method, ip, user_agent)
       VALUES ($1, $2, $3, $4, 'password', $5::inet, $6)`,
      [tenantId, userId, email, result, ip, userAgent],
    );
  }
}

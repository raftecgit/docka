import { HttpStatus, Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { DriverCodeSent, DriverVerifyResult } from '@docka/shared';
import { AuthDb } from '../db/auth-db.service';
import { TenantDb } from '../db/tenant-db.service';
import { AppError } from '../common/errors';
import { hashToken, newToken } from '../auth/session-token';
import { NotificationDispatcher } from '../notifications/dispatcher';

const CODE_MINUTES = 5;
const MAX_CODES_15MIN = 3;

interface DriverRow {
  id: string;
  tenant_id: string;
  tenant: string;
  full_name: string;
  phone: string;
  locale: string;
  user_id: string | null;
}

/** "•••• 1107": só os 4 últimos dígitos do celular. */
export const maskPhone = (phone: string) => `•••• ${phone.replace(/\D/g, '').slice(-4)}`;
const codeHash = (driverId: string, code: string) => hashToken(`driver:${driverId}:${code}`);

/**
 * Entrada do motorista no app: documento + código de 6 dígitos por SMS (vale 5 minutos, 5 tentativas).
 * Sem provedor de SMS contratado, a mensagem fica retida na Caixa de saída do terminal; com
 * DRIVER_CODE_ON_SCREEN=true (só demonstração) o código também aparece na tela do app.
 * No primeiro acesso o Docka cria o usuário do motorista (tipo "driver", perfil Motorista).
 */
@Injectable()
export class DriverAuthService {
  constructor(
    private readonly db: AuthDb,
    private readonly tdb: TenantDb,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  private get demo() {
    return process.env.DRIVER_CODE_ON_SCREEN === 'true';
  }

  /** Motoristas ativos com este CPF ou documento (um por cliente do Docka). */
  private async find(document: string): Promise<DriverRow[]> {
    const digits = document.replace(/\D/g, '');
    const plain = document.replace(/[\s.\-/]/g, '').toUpperCase();
    const { rows } = await this.db.query<DriverRow>(
      `SELECT d.id, d.tenant_id, t.name AS tenant, d.full_name, d.phone, d.locale, d.user_id
         FROM drivers d JOIN tenants t ON t.id = d.tenant_id AND t.active
        WHERE d.deleted_at IS NULL AND d.status = 'active'
          AND ((length($1) = 11 AND d.cpf = $1) OR upper(regexp_replace(d.id_document_number, '[\\s.\\-/]', '', 'g')) = $2)
        ORDER BY t.name`,
      [digits, plain],
    );
    return rows;
  }

  async sendCode(document: string, ip: string | null): Promise<DriverCodeSent> {
    const drivers = await this.find(document);
    if (!drivers.length) return { phoneMasked: null, minutes: CODE_MINUTES };
    const recent = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM auth_tokens WHERE driver_id = ANY($1::uuid[]) AND purpose = 'driver_otp' AND created_at > now() - interval '15 minutes'`,
      [drivers.map((d) => d.id)],
    );
    if (recent.rows[0].n >= MAX_CODES_15MIN * drivers.length) throw new AppError('driverApp.errors.tooMany', HttpStatus.TOO_MANY_REQUESTS);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const first = drivers[0];
    await this.db.tx(async (db) => {
      for (const d of drivers) {
        await db.query(`UPDATE auth_tokens SET used_at = now() WHERE driver_id = $1 AND purpose = 'driver_otp' AND used_at IS NULL`, [d.id]);
        await db.query(
          `INSERT INTO auth_tokens (tenant_id, driver_id, purpose, token_hash, channel, sent_to_masked, expires_at, max_attempts, requested_ip)
           VALUES ($1, $2, 'driver_otp', $3, 'sms', $4, now() + make_interval(mins => $5), 5, $6::inet)`,
          [d.tenant_id, d.id, codeHash(d.id, code), maskPhone(d.phone), CODE_MINUTES, ip],
        );
      }
      // um SMS só, mesmo que o motorista esteja em mais de um cliente
      await db.query(
        `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale, recipient)
         VALUES ($1, $2, 'sms', 'driver_otp', $3::jsonb, $4, $5)`,
        [first.tenant_id, first.user_id, JSON.stringify({ codigo: code, motorista: first.full_name }), first.locale, first.phone],
      );
    }, ip);
    this.dispatcher.kick();
    return { phoneMasked: maskPhone(first.phone), minutes: CODE_MINUTES, ...(this.demo ? { demoCode: code } : {}) };
  }

  /** Confere o código e abre a sessão do app. Devolve o token do cookie e por quanto tempo vale. */
  async verify(
    document: string,
    code: string,
    tenantId: string | undefined,
    ip: string | null,
    userAgent: string | null,
  ): Promise<{ result: DriverVerifyResult; token: string | null; maxAge: number | null }> {
    const drivers = await this.find(document);
    const bad = () => new AppError('driverApp.errors.badCode', HttpStatus.UNAUTHORIZED, { code: 'driverApp.errors.badCode' });
    if (!drivers.length) throw bad();
    const { rows: tokens } = await this.db.query<{ id: string; driver_id: string; token_hash: string; attempts: number; max_attempts: number }>(
      `SELECT id, driver_id, token_hash, attempts, max_attempts FROM auth_tokens
        WHERE driver_id = ANY($1::uuid[]) AND purpose = 'driver_otp' AND used_at IS NULL AND expires_at > now()`,
      [drivers.map((d) => d.id)],
    );
    const good = tokens.filter((t) => t.token_hash === codeHash(t.driver_id, code));
    if (!good.length) {
      // tentativa errada: conta em todos os códigos abertos; no limite, o código deixa de valer
      await this.db.query(
        `UPDATE auth_tokens SET attempts = attempts + 1, used_at = CASE WHEN attempts + 1 >= max_attempts THEN now() ELSE used_at END
          WHERE id = ANY($1::uuid[])`,
        [tokens.map((t) => t.id)],
      );
      throw bad();
    }
    const matched = drivers.filter((d) => good.some((t) => t.driver_id === d.id));
    if (matched.length > 1 && !tenantId) {
      return { result: { step: 'tenant', tenants: matched.map((d) => ({ id: d.tenant_id, name: d.tenant })) }, token: null, maxAge: null };
    }
    const d = tenantId ? matched.find((x) => x.tenant_id === tenantId) : matched[0];
    if (!d) throw bad();

    const userId = await this.ensureUser(d);
    const pol = await this.db.query<{ days: number }>(
      `SELECT GREATEST(COALESCE(sp.remember_me_days, 14), 30) AS days FROM (SELECT 1) x LEFT JOIN security_policies sp ON sp.tenant_id = $1`,
      [d.tenant_id],
    );
    const seconds = pol.rows[0].days * 86400;
    const token = newToken();
    await this.db.tx(
      async (db) => {
        await db.query(`UPDATE auth_tokens SET used_at = now() WHERE driver_id = ANY($1::uuid[]) AND purpose = 'driver_otp' AND used_at IS NULL`, [
          matched.map((x) => x.id),
        ]);
        await db.query('SELECT register_login_success($1, $2::inet, $3)', [userId, ip, 'driver_otp']);
        await db.query(
          `INSERT INTO user_sessions (tenant_id, user_id, facility_id, role_id, auth_method, mfa_passed, refresh_token_hash, ip, user_agent, expires_at, remember)
           SELECT $1, $2, NULL, r.id, 'driver_otp', false, $3, $4::inet, $5, now() + make_interval(secs => $6), true
             FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'driver'`,
          [d.tenant_id, userId, hashToken(token), ip, userAgent, seconds],
        );
      },
      ip,
      userId,
    );
    return { result: { step: 'done' }, token, maxAge: seconds };
  }

  /**
   * Usuário do app para o motorista (criado no primeiro acesso). O e-mail é técnico, no domínio
   * reservado .invalid: o motorista não entra com e-mail e nunca recebe e-mail por ele.
   */
  private async ensureUser(d: DriverRow): Promise<string> {
    return this.tdb.run({ tenantId: d.tenant_id, userId: null, clientIp: null, locale: d.locale }, async (db) => {
      let userId = d.user_id;
      if (userId) {
        const u = await db.query(`SELECT status, deleted_at FROM users WHERE id = $1`, [userId]);
        if (!u.rows[0] || u.rows[0].deleted_at || u.rows[0].status !== 'active') throw new AppError('login.disabled', HttpStatus.FORBIDDEN);
        await db.query(`UPDATE users SET name = $2, phone = $3 WHERE id = $1 AND (name <> $2 OR phone IS DISTINCT FROM $3)`, [userId, d.full_name, d.phone]);
      } else {
        const r = await db.query(
          `INSERT INTO users (tenant_id, user_type, name, email, phone, locale, status, must_change_password)
           VALUES ($1, 'driver', $2, $3, $4, $5, 'active', false) RETURNING id`,
          [d.tenant_id, d.full_name, `motorista-${d.id}@app.docka.invalid`, d.phone, d.locale],
        );
        userId = r.rows[0].id as string;
        await db.query(`UPDATE drivers SET user_id = $2 WHERE id = $1`, [d.id, userId]);
      }
      await db.query(
        `INSERT INTO user_roles (user_id, role_id, facility_id)
         SELECT $1, r.id, NULL FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'driver'
            AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = $1 AND ur.role_id = r.id)`,
        [userId],
      );
      return userId;
    });
  }
}

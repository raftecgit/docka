import { Body, Controller, Get, HttpStatus, Put } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { securityPolicySchema, type SecurityPolicy } from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';

const COLUMNS: Record<string, string> = {
  passwordMinLength: 'password_min_length',
  requireUpperLower: 'require_upper_lower',
  requireDigit: 'require_digit',
  requireSymbol: 'require_symbol',
  passwordHistoryCount: 'password_history_count',
  passwordMaxAgeDays: 'password_max_age_days',
  lockoutThreshold: 'lockout_threshold',
  lockoutMinutes: 'lockout_minutes',
  sessionIdleMinutes: 'session_idle_minutes',
  sessionMaxHours: 'session_max_hours',
  rememberMeDays: 'remember_me_days',
  allowedIpRanges: 'allowed_ip_ranges',
};

/** Política de segurança do cliente: senha, bloqueio por tentativas, sessão e redes permitidas. */
@Controller('security-policy')
@RequirePermission('security.manage')
export class SecurityPolicyController {
  constructor(private readonly tdb: TenantDb) {}

  @Get()
  get(@Ctx() ctx: RequestContext): Promise<SecurityPolicy> {
    return this.tdb.run(ctx, (db) => this.load(db));
  }

  @Put()
  save(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown): Promise<SecurityPolicy> {
    const input = parse(securityPolicySchema, body);
    if (input.sessionIdleMinutes > input.sessionMaxHours * 60) {
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { sessionIdleMinutes: 'security.idleOverMax' });
    }
    return this.tdb.run(ctx, async (db) => {
      // não deixa quem está salvando se trancar fora pela lista de redes
      if (input.allowedIpRanges?.length && ctx.clientIp) {
        const r = await db.query(`SELECT $1::inet <<= ANY ($2::cidr[]) AS ok`, [ctx.clientIp, input.allowedIpRanges]);
        if (!r.rows[0].ok) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { allowedIpRanges: 'security.lockoutSelf' });
      }
      const entries = Object.entries(input);
      const cols = entries.map(([k]) => COLUMNS[k]);
      const vals = entries.map(([, v]) => (Array.isArray(v) && v.length === 0 ? null : v));
      await db.query(
        // mfa_required: a verificação em duas etapas ainda não existe; ligar travaria todos os acessos do cliente
        `INSERT INTO security_policies (tenant_id, mfa_required, ${cols.join(', ')})
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, false, ${cols.map((_, i) => `$${i + 1}`).join(', ')})
         ON CONFLICT (tenant_id) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, updated_at = now()`,
        vals,
      );
      void s;
      return this.load(db);
    });
  }

  private async load(db: PoolClient): Promise<SecurityPolicy> {
    const r = await db.query(
      `SELECT sp.* FROM (SELECT 1) x LEFT JOIN security_policies sp ON sp.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`,
    );
    const p = r.rows[0] ?? {};
    return {
      passwordMinLength: p.password_min_length ?? 12,
      requireUpperLower: p.require_upper_lower ?? true,
      requireDigit: p.require_digit ?? true,
      requireSymbol: p.require_symbol ?? true,
      passwordHistoryCount: p.password_history_count ?? 5,
      passwordMaxAgeDays: p.password_max_age_days ?? null,
      lockoutThreshold: p.lockout_threshold ?? 5,
      lockoutMinutes: p.lockout_minutes ?? 15,
      sessionIdleMinutes: p.session_idle_minutes ?? 30,
      sessionMaxHours: p.session_max_hours ?? 12,
      rememberMeDays: p.remember_me_days ?? 14,
      allowedIpRanges: p.allowed_ip_ranges ?? null,
      mfaRequired: p.mfa_required ?? true,
      updatedAt: p.updated_at ? new Date(p.updated_at).toISOString() : null,
    };
  }
}

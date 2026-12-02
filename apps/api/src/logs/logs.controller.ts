import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  LOGIN_RESULTS,
  LOG_PERIODS,
  type AccessLogEntry,
  type ActiveSession,
  type ChangeLogEntry,
  type LogPage,
  type SecurityAlert,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { FOLD, foldJs } from '../common/audit-history';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';

/** Tabelas que aparecem em "Alterações" (as demais são internas). */
export const CHANGE_ENTITIES = [
  'companies', 'company_contacts', 'drivers', 'driver_documents', 'vehicles', 'trailers', 'vehicle_certificates',
  'users', 'user_roles', 'roles', 'role_permissions', 'security_policies', 'facilities',
] as const;

const PERIOD_SQL: Record<(typeof LOG_PERIODS)[number], string> = {
  today: `date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'`,
  '7d': `now() - interval '7 days'`,
  '30d': `now() - interval '30 days'`,
  '90d': `now() - interval '90 days'`,
};

const page = {
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(50),
  format: z.enum(['json', 'csv']).optional().default('json'),
};
const accessQuery = z.object({
  period: z.enum(LOG_PERIODS).optional().default('7d'),
  result: z.enum([...LOGIN_RESULTS, 'failures'] as [string, ...string[]]).optional(),
  q: z.string().trim().max(100).optional().default(''),
  ...page,
});
const changesQuery = z.object({
  period: z.enum(LOG_PERIODS).optional().default('7d'),
  entity: z.enum(CHANGE_ENTITIES).optional(),
  q: z.string().trim().max(100).optional().default(''),
  ...page,
});
const alertsQuery = z.object({ status: z.enum(['open', 'all']).optional().default('open') });

const NOISE = new Set(['id', 'tenant_id', 'created_at', 'updated_at', 'last_login_at', 'last_login_ip', 'failed_attempts', 'last_seen_at', 'locked_until']);
const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const uuid = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });

/** CSV com ";" e BOM: abre direto no Excel em português. */
function sendCsv(res: Response, name: string, header: string[], rows: unknown[][]) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // evita fórmulas maliciosas no Excel
    return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send('﻿' + [header, ...rows].map((r) => r.map(esc).join(';')).join('\r\n'));
}

@Controller('logs')
export class LogsController {
  constructor(private readonly tdb: TenantDb) {}

  /** Tentativas de entrada (sucesso, senha errada, bloqueio…) do cliente. */
  @RequirePermission('audit.view')
  @Get('access')
  async access(@Ctx() ctx: RequestContext, @Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    const q = parse(accessQuery, query);
    const params: unknown[] = [];
    const conds = [`la.occurred_at >= ${PERIOD_SQL[q.period]}`];
    if (q.result === 'failures') conds.push(`la.result NOT IN ('success', 'sso_success', 'mfa_success')`);
    else if (q.result) {
      params.push(q.result);
      conds.push(`la.result = $${params.length}`);
    }
    if (q.q) {
      params.push(`%${foldJs(q.q)}%`);
      conds.push(`(${FOLD("coalesce(u.name, '')")} LIKE $${params.length} OR lower(coalesce(la.email_entered, u.email, '')) LIKE $${params.length} OR host(la.ip) LIKE $${params.length})`);
    }
    const csv = q.format === 'csv';
    const { rows, total } = await this.tdb.run(ctx, async (db) => {
      const where = conds.join(' AND ');
      const t = await db.query(`SELECT count(*)::int AS n FROM login_attempts la LEFT JOIN users u ON u.id = la.user_id WHERE ${where}`, params);
      const r = await db.query(
        `SELECT la.id, la.occurred_at, la.user_id, u.name AS user_name, coalesce(la.email_entered, u.email) AS email,
                la.result, host(la.ip) AS ip, la.user_agent
           FROM login_attempts la LEFT JOIN users u ON u.id = la.user_id
          WHERE ${where}
          ORDER BY la.occurred_at DESC
          LIMIT ${csv ? 10000 : q.pageSize} OFFSET ${csv ? 0 : (q.page - 1) * q.pageSize}`,
        params,
      );
      return { rows: r.rows, total: t.rows[0].n as number };
    });
    const items: AccessLogEntry[] = rows.map((r) => ({
      id: String(r.id),
      at: new Date(r.occurred_at).toISOString(),
      userId: r.user_id,
      userName: r.user_name,
      email: r.email,
      result: r.result,
      ip: r.ip,
      userAgent: r.user_agent,
    }));
    if (csv) {
      return sendCsv(res, 'acessos.csv', ['data_hora', 'usuario', 'email', 'resultado', 'ip', 'navegador'],
        items.map((i) => [i.at, i.userName, i.email, i.result, i.ip, i.userAgent]));
    }
    return { items, total, page: q.page, pageSize: q.pageSize } satisfies LogPage<AccessLogEntry>;
  }

  /** Sessões abertas agora. */
  @RequirePermission('audit.view')
  @Get('sessions')
  async sessions(@Ctx() ctx: RequestContext, @CurrentSession() me: Session): Promise<ActiveSession[]> {
    const r = await this.tdb.run(ctx, (db) =>
      db.query(
        `SELECT s.id, s.user_id, u.name, u.email, f.code AS facility, r.code AS role_code, r.name AS role_name,
                host(s.ip) AS ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, s.remember
           FROM user_sessions s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN facilities f ON f.id = s.facility_id
           LEFT JOIN roles r ON r.id = s.role_id
          WHERE s.revoked_at IS NULL AND s.expires_at > now()
          ORDER BY s.last_seen_at DESC
          LIMIT 500`,
      ),
    );
    return r.rows.map((s) => ({
      id: s.id,
      userId: s.user_id,
      userName: s.name,
      email: s.email,
      facility: s.facility,
      roleCode: s.role_code,
      roleName: s.role_name,
      ip: s.ip,
      userAgent: s.user_agent,
      createdAt: new Date(s.created_at).toISOString(),
      lastSeenAt: new Date(s.last_seen_at).toISOString(),
      expiresAt: new Date(s.expires_at).toISOString(),
      remember: s.remember,
      current: s.id === me.id,
    }));
  }

  /** Encerra a sessão de outra pessoa (ex.: computador esquecido aberto, suspeita de acesso indevido). */
  @RequirePermission('security.manage')
  @Post('sessions/:id/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(@Ctx() ctx: RequestContext, @CurrentSession() me: Session, @Param('id', uuid) id: string): Promise<void> {
    if (id === me.id) throw new AppError('logs.cannotRevokeOwn', HttpStatus.CONFLICT);
    const r = await this.tdb.run(ctx, (db) =>
      db.query(`UPDATE user_sessions SET revoked_at = now(), revoke_reason = 'admin' WHERE id = $1 AND revoked_at IS NULL`, [id]),
    );
    if (!r.rowCount) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
  }

  /** Alterações em cadastros, usuários e perfis (auditoria automática do banco). */
  @RequirePermission('audit.view')
  @Get('changes')
  async changes(@Ctx() ctx: RequestContext, @Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    const q = parse(changesQuery, query);
    const params: unknown[] = [q.entity ? [q.entity] : [...CHANGE_ENTITIES]];
    const conds = [`a.entity_type = ANY($1::text[])`, `a.occurred_at >= ${PERIOD_SQL[q.period]}`];
    const label = `COALESCE(d->>'legal_name', d->>'full_name', d->>'plate', d->>'name', d->>'email', d->>'code', d->>'doc_type', d->>'cert_type')`;
    if (q.q) {
      params.push(`%${foldJs(q.q)}%`);
      conds.push(`(${FOLD("coalesce(u.name, '')")} LIKE $${params.length} OR ${FOLD(`coalesce(${label}, '')`)} LIKE $${params.length})`);
    }
    const csv = q.format === 'csv';
    const { rows, total } = await this.tdb.run(ctx, async (db) => {
      const from = `FROM audit_log a
                    LEFT JOIN users u ON u.id = a.actor_user_id
                    CROSS JOIN LATERAL (SELECT COALESCE(a.after_data, a.before_data) AS d) x
                    WHERE ${conds.join(' AND ')}`;
      const t = await db.query(`SELECT count(*)::int AS n ${from}`, params);
      const r = await db.query(
        `SELECT a.id, a.occurred_at, a.action, a.entity_type, a.entity_id, a.before_data, a.after_data,
                u.name AS actor_name, ${label} AS label
           ${from}
          ORDER BY a.occurred_at DESC, a.id DESC
          LIMIT ${csv ? 10000 : q.pageSize} OFFSET ${csv ? 0 : (q.page - 1) * q.pageSize}`,
        params,
      );
      return { rows: r.rows, total: t.rows[0].n as number };
    });
    const items: ChangeLogEntry[] = rows.map((r) => {
      const before = r.before_data ?? {};
      const after = r.after_data ?? {};
      const changes: ChangeLogEntry['changes'] = [];
      for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (NOISE.has(k) || k.endsWith('_id') || k.endsWith('_by') || k === 'sha256' || k === 'file_url') continue;
        if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue;
        if (r.action === 'insert' && (after[k] === null || after[k] === false || (Array.isArray(after[k]) && !after[k].length))) continue;
        changes.push({ field: camel(k), before: before[k] ?? null, after: after[k] ?? null });
      }
      return {
        id: Number(r.id),
        at: new Date(r.occurred_at).toISOString(),
        actorName: r.actor_name,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        label: r.label,
        changes,
      };
    });
    if (csv) {
      return sendCsv(res, 'alteracoes.csv', ['data_hora', 'usuario', 'acao', 'tabela', 'registro', 'alteracoes'],
        items.map((i) => [i.at, i.actorName, i.action, i.entityType, i.label ?? i.entityId,
          i.changes.map((c) => `${c.field}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`).join(' | ')]));
    }
    return { items, total, page: q.page, pageSize: q.pageSize } satisfies LogPage<ChangeLogEntry>;
  }

  /** Alertas de segurança: conta bloqueada, "não fui eu", dispositivo novo… */
  @RequirePermission('audit.view')
  @Get('alerts')
  async alerts(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<SecurityAlert[]> {
    const q = parse(alertsQuery, query);
    const r = await this.tdb.run(ctx, (db) =>
      db.query(
        `SELECT a.id, a.created_at, a.alert_type, a.status, a.details, u.name, u.email
           FROM security_alerts a LEFT JOIN users u ON u.id = a.user_id
          WHERE ($1 = 'all' OR a.status <> 'closed')
          ORDER BY a.created_at DESC LIMIT 300`,
        [q.status],
      ),
    );
    return r.rows.map((a) => ({
      id: a.id,
      at: new Date(a.created_at).toISOString(),
      alertType: a.alert_type,
      userName: a.name,
      email: a.email,
      status: a.status,
      details: a.details,
    }));
  }

  @RequirePermission('security.manage')
  @Post('alerts/:id/close')
  @HttpCode(HttpStatus.NO_CONTENT)
  async closeAlert(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<void> {
    const r = await this.tdb.run(ctx, (db) =>
      db.query(`UPDATE security_alerts SET status = 'closed', closed_by = $2 WHERE id = $1 AND status <> 'closed'`, [id, ctx.userId]),
    );
    if (!r.rowCount) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
  }
}

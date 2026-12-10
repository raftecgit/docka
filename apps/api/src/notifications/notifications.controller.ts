import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  EMAIL_BY_DEFAULT,
  NOTIFY_EVENTS,
  OUTBOX_FILTERS,
  markReadSchema,
  preferencesSchema,
  type Inbox,
  type NotifyPreference,
  type OutboxDetail,
  type OutboxFilter,
  type OutboxItem,
  type OutboxPage,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { MailService } from './mail';
import { NotificationDispatcher } from './dispatcher';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const notFound = () => new AppError('notify.outbox.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });

const inboxQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).optional().default(15) });
const outboxQuery = z.object({
  q: z.string().trim().max(100).optional().default(''),
  filter: z.enum(OUTBOX_FILTERS).optional().default('all'),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(25),
});

/** queued/sent/held/failed; "skipped" (pessoa desativada, sem e-mail) aparece como falha com o motivo. */
const OUTBOX_STATUS_SQL = `CASE WHEN n.status = 'skipped' THEN 'failed' ELSE n.status END`;
const FILTER_SQL: Record<OutboxFilter, string> = {
  all: 'true',
  queued: `n.status = 'queued'`,
  sent: `n.status = 'sent'`,
  held: `n.status = 'held'`,
  failed: `n.status IN ('failed', 'skipped')`,
};

function outboxItem(r: Record<string, any>): OutboxItem {
  return {
    id: r.id,
    channel: r.channel,
    event: r.template_code,
    recipient: r.recipient,
    userName: r.user_name,
    subject: r.subject,
    status: r.st,
    attempts: r.attempts,
    error: r.error,
    createdAt: iso(r.created_at)!,
    sentAt: iso(r.sent_at),
  };
}

/**
 * Avisos da pessoa logada (sininho), preferências de e-mail e, para o administrador, a caixa de saída.
 * Cada pessoa só vê os próprios avisos; a caixa de saída mostra os e-mails do cliente inteiro.
 */
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly mail: MailService,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  @Get()
  inbox(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown): Promise<Inbox> {
    const { limit } = parse(inboxQuery, q);
    return this.tdb.run(ctx, async (db) => {
      const [items, unread] = await Promise.all([
        db.query(
          `SELECT n.id, n.template_code, n.subject, n.body, n.created_at, n.read_at,
                  n.payload->>'requestId' AS request_id, a.id AS appt_id, to_char(s.starts_at AT TIME ZONE f.timezone, 'YYYY-MM-DD') AS appt_date
             FROM notifications n
             LEFT JOIN appointments a ON a.id = CASE WHEN n.payload->>'appointmentId' ~ '^[0-9a-f-]{36}$' THEN (n.payload->>'appointmentId')::uuid END
             LEFT JOIN time_slots s ON s.id = a.slot_id
             LEFT JOIN facilities f ON f.id = a.facility_id
            WHERE n.user_id = $1 AND n.channel = 'in_app' AND n.status IN ('delivered', 'read')
            ORDER BY n.created_at DESC
            LIMIT $2`,
          [ctx.userId, limit],
        ),
        db.query(
          `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND channel = 'in_app' AND status = 'delivered' AND read_at IS NULL`,
          [ctx.userId],
        ),
      ]);
      const canAppts = s.permissions.includes('appointments.view');
      const portal = s.permissions.includes('carrier.portal');
      return {
        unread: unread.rows[0].n,
        items: items.rows.map((r) => ({
          id: r.id,
          event: r.template_code,
          subject: r.subject ?? '',
          body: r.body ?? '',
          createdAt: iso(r.created_at)!,
          readAt: iso(r.read_at),
          href:
            r.appt_id && canAppts
              ? `/agendamentos?id=${r.appt_id}&date=${r.appt_date}`
              : r.template_code === 'driver_pending'
                ? s.permissions.includes('registry.view')
                  ? '/cadastros/motoristas'
                  : null
                : r.template_code === 'request_update'
                ? s.permissions.includes('requests.create')
                  ? `/solicitacoes?id=${r.request_id}`
                  : null
                : r.template_code === 'slot_notice'
                ? portal
                  ? '/portal'
                  : s.permissions.includes('slots.view')
                    ? '/janelas/gate'
                    : null
                : null,
        })),
      };
    });
  }

  @Post('read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async read(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    const x = parse(markReadSchema, body);
    await this.tdb.run(ctx, (db) =>
      db.query(
        `UPDATE notifications SET read_at = now()
          WHERE user_id = $1 AND channel = 'in_app' AND read_at IS NULL AND ($2::boolean OR id = ANY($3::uuid[]))`,
        [ctx.userId, !!x.all, x.ids ?? []],
      ),
    );
  }

  @Get('preferences')
  preferences(@Ctx() ctx: RequestContext): Promise<NotifyPreference[]> {
    return this.tdb.run(ctx, async (db) => {
      const r = await db.query(`SELECT event_code, email FROM notification_preferences WHERE user_id = $1`, [ctx.userId]);
      const saved = new Map(r.rows.map((x) => [x.event_code as string, x.email as boolean]));
      return NOTIFY_EVENTS.map((event) => ({ event, email: saved.get(event) ?? EMAIL_BY_DEFAULT.includes(event) }));
    });
  }

  @Put('preferences')
  savePreferences(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<NotifyPreference[]> {
    const { items } = parse(preferencesSchema, body);
    return this.tdb.run(ctx, async (db) => {
      for (const it of items) {
        await db.query(
          `INSERT INTO notification_preferences (tenant_id, user_id, event_code, email)
           VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3)
           ON CONFLICT (user_id, event_code) DO UPDATE SET email = EXCLUDED.email WHERE notification_preferences.email <> EXCLUDED.email`,
          [ctx.userId, it.event, it.email],
        );
      }
      const r = await db.query(`SELECT event_code, email FROM notification_preferences WHERE user_id = $1`, [ctx.userId]);
      const saved = new Map(r.rows.map((x) => [x.event_code as string, x.email as boolean]));
      return NOTIFY_EVENTS.map((event) => ({ event, email: saved.get(event) ?? EMAIL_BY_DEFAULT.includes(event) }));
    });
  }

  /* ---------------- caixa de saída ---------------- */

  @RequirePermission('notifications.outbox')
  @Get('outbox')
  outbox(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<OutboxPage> {
    const q = parse(outboxQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const search = q.q ? `%${q.q.toLowerCase()}%` : null;
      const where = `n.channel IN ('email', 'sms') AND ($1::text IS NULL OR lower(coalesce(n.recipient, '')) LIKE $1 OR lower(coalesce(n.subject, '')) LIKE $1 OR lower(coalesce(u.name, '')) LIKE $1)`;
      const [rows, counts] = await Promise.all([
        db.query(
          `SELECT n.*, u.name AS user_name, ${OUTBOX_STATUS_SQL} AS st
             FROM notifications n LEFT JOIN users u ON u.id = n.user_id
            WHERE ${where} AND ${FILTER_SQL[q.filter]}
            ORDER BY n.created_at DESC
            LIMIT $2 OFFSET $3`,
          [search, q.pageSize, (q.page - 1) * q.pageSize],
        ),
        db.query(
          `SELECT ${OUTBOX_FILTERS.map((f) => `count(*) FILTER (WHERE ${FILTER_SQL[f]})::int AS "${f}"`).join(', ')}
             FROM notifications n LEFT JOIN users u ON u.id = n.user_id WHERE ${where}`,
          [search],
        ),
      ]);
      const c = counts.rows[0] as Record<OutboxFilter, number>;
      return { mail: this.mail.status(), items: rows.rows.map(outboxItem), total: c[q.filter], page: q.page, pageSize: q.pageSize, counts: c };
    });
  }

  @RequirePermission('notifications.outbox')
  @Get('outbox/:id')
  outboxItem(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<OutboxDetail> {
    return this.tdb.run(ctx, async (db) => {
      const r = await db.query(
        `SELECT n.*, u.name AS user_name, ${OUTBOX_STATUS_SQL} AS st, t.name AS tenant_name
           FROM notifications n LEFT JOIN users u ON u.id = n.user_id JOIN tenants t ON t.id = n.tenant_id
          WHERE n.id = $1 AND n.channel IN ('email', 'sms')`,
        [id],
      );
      const n = r.rows[0];
      if (!n) throw notFound();
      const locale = n.locale ?? 'pt-BR';
      return {
        ...outboxItem(n),
        body: n.body,
        locale: n.locale,
        html: n.channel === 'email' && n.subject && n.body ? this.dispatcher.html(locale, n.tenant_name, n.template_code, n.subject, n.body) : null,
      };
    });
  }

  /** Põe de novo na fila um e-mail retido ou que falhou. */
  @RequirePermission('notifications.outbox')
  @Post('outbox/:id/resend')
  @HttpCode(HttpStatus.NO_CONTENT)
  async resend(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<void> {
    await this.tdb.run(ctx, async (db) => {
      const r = await db.query(`SELECT status, template_code, body FROM notifications WHERE id = $1 AND channel IN ('email', 'sms')`, [id]);
      const n = r.rows[0];
      if (!n) throw notFound();
      if (!['held', 'failed', 'skipped'].includes(n.status)) throw new AppError('notify.outbox.notResendable', HttpStatus.CONFLICT);
      await db.query(
        `UPDATE notifications SET status = 'queued', attempts = 0, error = NULL, next_attempt_at = now() WHERE id = $1`,
        [id],
      );
    });
    this.dispatcher.kick();
  }
}

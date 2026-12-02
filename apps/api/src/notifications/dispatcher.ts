import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { EMAIL_BY_DEFAULT, NOTIFY_EVENTS } from '@docka/shared';
import { AuthDb } from '../db/auth-db.service';
import { TenantDb } from '../db/tenant-db.service';
import { I18nService } from '../common/i18n.service';
import { MailService, mailHtml, publicUrl } from './mail';
import { WebPushService } from './web-push';

const MAX_ATTEMPTS = 5;
const ACCOUNT_TEMPLATES = ['password_reset', 'invite'];

interface Row {
  id: string;
  tenant_id: string;
  tenant_name: string;
  user_id: string | null;
  channel: string;
  template_code: string;
  payload: Record<string, unknown>;
  locale: string | null;
  recipient: string | null;
  attempts: number;
  user_email: string | null;
  user_locale: string | null;
  user_active: boolean | null;
  pref_email: boolean | null;
}

/** Texto do botão do e-mail, quando o modelo leva um link. */
const BUTTON: Record<string, string> = { password_reset: 'notify.mail.buttonReset', invite: 'notify.mail.buttonInvite' };

/** Tira o token do link depois que o e-mail saiu (o banco não guarda link de acesso válido). */
export const redactLink = (s: string) => s.replace(/(redefinir-senha\?t=)[A-Za-z0-9_%-]+/g, '$1•••');

/**
 * Entrega das notificações em segundo plano.
 * - in_app (sininho): monta o texto no idioma da pessoa e deixa disponível; se a pessoa quer este aviso
 *   por e-mail (preferência ou padrão), cria o e-mail correspondente.
 * - email: envia por SMTP; sem SMTP fica "retido" (held) na caixa de saída.
 * - push/sms/whatsapp: ainda não há app do motorista nem provedor contratado → "skipped", com o motivo.
 * Cada cliente é processado com o isolamento por cliente (RLS) ligado.
 */
@Injectable()
export class NotificationDispatcher implements OnModuleInit, OnModuleDestroy {
  readonly intervalSeconds = Math.max(0, Number(process.env.NOTIFY_INTERVAL_SECONDS ?? 5) || 0);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private readonly log = new Logger('Notificações');

  constructor(
    private readonly authDb: AuthDb,
    private readonly tdb: TenantDb,
    private readonly mail: MailService,
    private readonly i18n: I18nService,
    private readonly push: WebPushService,
  ) {}

  onModuleInit() {
    if (!this.intervalSeconds) return;
    this.timer = setInterval(() => this.kick(), this.intervalSeconds * 1000);
    this.timer.unref();
    this.kick();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Processa a fila agora (ou logo depois da rodada em andamento). */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.drain()
      .catch((e) => this.log.error(`fila: ${(e as Error).message}`))
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Para os testes e para quem precisa esperar: termina a rodada atual. */
  async settle(): Promise<void> {
    while (this.running) await this.running;
  }

  private async drain(): Promise<void> {
    for (let round = 0; round < 10; round++) {
      const { rows } = await this.authDb.query<{ tenant_id: string }>(
        `SELECT DISTINCT tenant_id FROM notifications WHERE status = 'queued' AND next_attempt_at <= now()`,
      );
      if (!rows.length) return;
      let processed = 0;
      for (const { tenant_id } of rows) {
        for (let i = 0; i < 50; i++) {
          const done = await this.tdb.run({ tenantId: tenant_id, userId: null, clientIp: null, locale: 'pt-BR' }, (db) => this.one(db));
          if (!done) break;
          processed++;
        }
      }
      if (!processed) return;
    }
  }

  /** Pega uma notificação da fila (sem disputar com outra instância) e entrega. */
  private async one(db: PoolClient): Promise<boolean> {
    const { rows } = await db.query<Row>(
      `SELECT n.id, n.tenant_id, t.name AS tenant_name, n.user_id, n.channel, n.template_code, n.payload, n.locale, n.recipient, n.attempts,
              u.email AS user_email, u.locale AS user_locale,
              (u.status = 'active' AND u.deleted_at IS NULL) AS user_active,
              p.email AS pref_email
         FROM notifications n
         JOIN tenants t ON t.id = n.tenant_id
         LEFT JOIN users u ON u.id = n.user_id
         LEFT JOIN notification_preferences p ON p.user_id = n.user_id AND p.event_code = n.template_code
        WHERE n.status = 'queued' AND n.next_attempt_at <= now()
        ORDER BY n.next_attempt_at
        LIMIT 1
        FOR UPDATE OF n SKIP LOCKED`,
    );
    const n = rows[0];
    if (!n) return false;
    const locale = n.locale ?? n.user_locale ?? 'pt-BR';

    if (n.channel === 'in_app') {
      const text = await this.render(db, n.template_code, 'in_app', locale, n.tenant_id, n.payload);
      if (!text) {
        await this.finish(db, n.id, 'failed', { error: 'template_missing' });
        return true;
      }
      await this.finish(db, n.id, 'delivered', { subject: text.subject, body: text.body });
      const wantsEmail = n.pref_email ?? EMAIL_BY_DEFAULT.includes(n.template_code as never);
      if (n.user_id && n.user_active && wantsEmail && (NOTIFY_EVENTS as readonly string[]).includes(n.template_code)) {
        await db.query(
          `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale, recipient, source_id)
           VALUES ($1, $2, 'email', $3, $4, $5, $6, $7)`,
          [n.tenant_id, n.user_id, n.template_code, JSON.stringify(n.payload), locale, n.user_email, n.id],
        );
      }
      return true;
    }

    if (n.channel === 'push') {
      // aviso do app do motorista: fica na lista de avisos do app e, se o celular está inscrito, chega como notificação
      const text = await this.render(db, n.template_code, 'push', locale, n.tenant_id, n.payload);
      if (!text) {
        await this.finish(db, n.id, 'failed', { error: 'template_missing' });
        return true;
      }
      await this.finish(db, n.id, 'delivered', { subject: text.subject, body: text.body });
      if (n.user_id && n.user_active) {
        const sent = await this.push.send(db, n.user_id, { title: text.subject, body: text.body, url: `/${locale}/motorista`, tag: n.id });
        if (sent) await db.query(`UPDATE notifications SET status = 'sent', provider_msg_id = $2 WHERE id = $1`, [n.id, `web-push:${sent}`]);
      }
      return true;
    }

    if (n.channel === 'sms') {
      // ainda sem provedor de SMS contratado: o texto fica montado e retido na caixa de saída
      const text = await this.render(db, n.template_code, 'sms', locale, n.tenant_id, n.payload);
      await this.finish(db, n.id, text ? 'held' : 'failed', { subject: text?.subject ?? undefined, body: text?.body, error: text ? undefined : 'template_missing' });
      return true;
    }

    if (n.channel !== 'email') {
      await this.finish(db, n.id, 'skipped', { error: 'channel_unavailable' });
      return true;
    }

    const to = n.recipient ?? n.user_email;
    if (!to || (n.user_id && !n.user_active)) {
      await this.finish(db, n.id, 'skipped', { error: 'no_recipient' });
      return true;
    }
    const text = await this.render(db, n.template_code, 'email', locale, n.tenant_id, { cliente: n.tenant_name, ...n.payload });
    if (!text) {
      await this.finish(db, n.id, 'failed', { error: 'template_missing', recipient: to });
      return true;
    }
    if (!this.mail.enabled) {
      await this.finish(db, n.id, 'held', { subject: text.subject, body: text.body, recipient: to });
      return true;
    }
    try {
      const msgId = await this.mail.send({
        to,
        subject: text.subject,
        text: `${text.body}\n\n—\n${this.footer(locale, n.tenant_name)}`,
        html: this.html(locale, n.tenant_name, n.template_code, text.subject, text.body),
      });
      const account = ACCOUNT_TEMPLATES.includes(n.template_code);
      await this.finish(db, n.id, 'sent', {
        subject: text.subject,
        body: account ? redactLink(text.body) : text.body,
        recipient: to,
        providerId: msgId,
        redactPayload: account,
      });
    } catch (e) {
      const attempts = n.attempts + 1;
      const error = String((e as Error).message ?? e).slice(0, 500);
      this.log.warn(`e-mail ${n.id} para ${to}: ${error}`);
      await db.query(
        `UPDATE notifications SET attempts = $2, error = $3, subject = $4, body = $5, recipient = $6,
                status = CASE WHEN $2 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END,
                next_attempt_at = now() + make_interval(mins => power(2, $2)::int)
          WHERE id = $1`,
        [n.id, attempts, error, text.subject, text.body, to],
      );
    }
    return true;
  }

  footer(locale: string, tenant: string): string {
    return this.i18n.t(locale, 'notify.mail.footer', { tenant, url: publicUrl() });
  }

  html(locale: string, tenant: string, template: string, subject: string, body: string): string {
    const button = BUTTON[template] ? this.i18n.t(locale, BUTTON[template]) : null;
    return mailHtml(subject, body, this.footer(locale, tenant), button);
  }

  private async render(db: PoolClient, code: string, channel: string, locale: string, tenantId: string, payload: Record<string, unknown>) {
    await db.query('SAVEPOINT render');
    try {
      const r = await db.query<{ subject: string | null; body: string }>(
        `SELECT subject, body FROM render_template($1, $2, $3, $4, $5::jsonb)`,
        [code, channel, locale, tenantId, JSON.stringify(payload)],
      );
      await db.query('RELEASE SAVEPOINT render');
      return { subject: r.rows[0].subject ?? '', body: r.rows[0].body };
    } catch {
      await db.query('ROLLBACK TO SAVEPOINT render');
      return null;
    }
  }

  private async finish(
    db: PoolClient,
    id: string,
    status: string,
    x: { subject?: string; body?: string; recipient?: string; error?: string; providerId?: string | null; redactPayload?: boolean },
  ) {
    await db.query(
      `UPDATE notifications
          SET status = $2, subject = COALESCE($3, subject), body = COALESCE($4, body), recipient = COALESCE($5, recipient),
              error = $6, provider_msg_id = COALESCE($7, provider_msg_id),
              sent_at = CASE WHEN $2 IN ('sent', 'delivered') THEN now() ELSE sent_at END,
              attempts = attempts + CASE WHEN $2 = 'sent' THEN 1 ELSE 0 END,
              payload = CASE WHEN $8 THEN payload - 'link' ELSE payload END
        WHERE id = $1`,
      [id, status, x.subject ?? null, x.body ?? null, x.recipient ?? null, x.error ?? null, x.providerId ?? null, !!x.redactPayload],
    );
  }
}

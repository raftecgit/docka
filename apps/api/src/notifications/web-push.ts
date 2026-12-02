import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import * as webpush from 'web-push';

interface Keys {
  publicKey: string;
  privateKey: string;
}

/**
 * Notificações no celular pelo navegador (Web Push, padrão aberto: Chrome/Android, Edge, Firefox e,
 * no iPhone, o app adicionado à tela inicial a partir do iOS 16.4).
 * O par de chaves VAPID é gerado na primeira vez e fica no banco (server_keys), igual para todos os clientes.
 */
@Injectable()
export class WebPushService {
  private readonly log = new Logger('WebPush');
  private keys: Keys | null = null;

  /** Contato exigido pelo padrão (o serviço de push usa se houver abuso). */
  private subject(): string {
    const m = /<?([^<>\s]+@[^<>\s]+)>?/.exec(process.env.MAIL_FROM ?? process.env.SMTP_USER ?? '');
    return `mailto:${m ? m[1] : 'no-reply@docka.invalid'}`;
  }

  async publicKey(db: PoolClient): Promise<string> {
    return (await this.load(db)).publicKey;
  }

  private async load(db: PoolClient): Promise<Keys> {
    if (this.keys) return this.keys;
    let r = await db.query(`SELECT public_key, private_key FROM server_keys WHERE name = 'vapid'`);
    if (!r.rowCount) {
      const k = webpush.generateVAPIDKeys();
      await db.query(
        `INSERT INTO server_keys (name, public_key, private_key) VALUES ('vapid', $1, $2) ON CONFLICT (name) DO NOTHING`,
        [k.publicKey, k.privateKey],
      );
      r = await db.query(`SELECT public_key, private_key FROM server_keys WHERE name = 'vapid'`);
    }
    this.keys = { publicKey: r.rows[0].public_key, privateKey: r.rows[0].private_key };
    return this.keys;
  }

  /**
   * Manda o aviso para todos os aparelhos inscritos da pessoa. Devolve quantos receberam.
   * Inscrição que o navegador já descartou (404/410) é apagada.
   */
  async send(db: PoolClient, userId: string, payload: { title: string; body: string; url: string; tag: string }): Promise<number> {
    const subs = await db.query(`SELECT id, endpoint, p256dh, auth FROM web_push_subscriptions WHERE user_id = $1`, [userId]);
    if (!subs.rowCount) return 0;
    const keys = await this.load(db);
    let ok = 0;
    for (const s of subs.rows) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), {
          vapidDetails: { subject: this.subject(), publicKey: keys.publicKey, privateKey: keys.privateKey },
          TTL: 3600,
          urgency: 'high',
          timeout: 10_000,
        });
        ok++;
        await db.query(`UPDATE web_push_subscriptions SET last_used_at = now() WHERE id = $1`, [s.id]);
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await db.query(`DELETE FROM web_push_subscriptions WHERE id = $1`, [s.id]);
        else this.log.warn(`push para ${userId}: ${(e as Error).message}`);
      }
    }
    return ok;
  }
}

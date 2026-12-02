import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import type { MailStatus } from '@docka/shared';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Envio de e-mail por SMTP (variáveis SMTP_*).
 * Sem SMTP_HOST o Docka funciona em modo "caixa de saída": os e-mails não saem do servidor e ficam
 * visíveis para o administrador (Cadastros › Caixa de saída). Bom para demonstração, nunca para produção.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private readonly host = (process.env.SMTP_HOST ?? '').trim();
  private readonly from = (process.env.MAIL_FROM ?? process.env.SMTP_USER ?? '').trim();
  private transport: nodemailer.Transporter | null = null;

  constructor() {
    if (!this.host) return;
    const port = Number(process.env.SMTP_PORT ?? 587);
    this.transport = nodemailer.createTransport({
      host: this.host,
      port,
      // 465 = TLS direto; 587 = STARTTLS (exigido: nunca manda a senha sem criptografia)
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      requireTLS: process.env.SMTP_REQUIRE_TLS !== 'false',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    this.log.log(`E-mails por SMTP em ${this.host}:${port}, remetente ${this.from || '(não definido)'}`);
  }

  status(): MailStatus {
    return this.transport ? { mode: 'smtp', host: this.host, from: this.from || null } : { mode: 'outbox', host: null, from: null };
  }

  get enabled(): boolean {
    return this.transport !== null;
  }

  /** Envia e devolve o identificador do servidor de e-mail. Lança erro se o servidor recusar. */
  async send(mail: OutgoingMail): Promise<string | null> {
    if (!this.transport) throw new Error('SMTP não configurado');
    const info = await this.transport.sendMail({ from: this.from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html });
    return info.messageId ?? null;
  }
}

/** Endereço público da web, usado nos links dos e-mails. */
export function publicUrl(): string {
  const raw = process.env.PUBLIC_URL || (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',')[0];
  return raw.trim().replace(/\/+$/, '');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const URL_RE = /(https?:\/\/[^\s<>"]+)/g;

/**
 * E-mail em HTML simples a partir do texto do modelo: o link vira botão e o endereço aparece por extenso
 * logo abaixo (para quem não consegue clicar). Sem imagens nem rastreamento.
 */
export function mailHtml(subject: string, body: string, footer: string, buttonLabel: string | null): string {
  const para = (t: string) => (t.trim() ? `<p style="font-size:15px;line-height:1.5;margin:0 0 12px">${esc(t.trim())}</p>` : '');
  const m = URL_RE.exec(body);
  URL_RE.lastIndex = 0;
  let content: string;
  if (m && buttonLabel) {
    const link = m[1];
    content = `${para(body.slice(0, m.index))}
<p style="margin:20px 0"><a href="${esc(link)}" style="background:#1f5fae;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:600">${esc(buttonLabel)}</a></p>
<p style="font-size:12px;color:#5b6573;word-break:break-all;margin:0 0 16px">${esc(link)}</p>
${para(body.slice(m.index + link.length))}`;
  } else {
    content = `<p style="font-size:15px;line-height:1.5;margin:0">${esc(body).replace(URL_RE, (u) => `<a href="${u}">${u}</a>`)}</p>`;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f6f8;font-family:Segoe UI,Arial,sans-serif;color:#1d2733">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #dfe3e8;border-radius:8px;padding:28px">
<div style="font-weight:700;font-size:18px;color:#1f5fae;margin-bottom:16px">Docka</div>
<h1 style="font-size:18px;margin:0 0 12px">${esc(subject)}</h1>
${content}
<p style="font-size:12px;color:#5b6573;margin-top:28px;border-top:1px solid #eef0f3;padding-top:12px">${esc(footer)}</p>
</div></body></html>`;
}

import { hashToken, newToken } from '../auth/session-token';
import { publicUrl } from './mail';

/** Qualquer coisa que execute SQL (conexão do login ou transação do cliente). */
export interface Q {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
}

export type AccessPurpose = 'invite' | 'password_reset';

/** Link da tela "criar senha" (serve para convite e para redefinição). */
export const accessLink = (locale: string, token: string) => `${publicUrl()}/${locale}/redefinir-senha?t=${encodeURIComponent(token)}`;

/**
 * Cria o link de uso único (convite ou redefinição de senha). No banco fica só o SHA-256 do token.
 * Um link novo anula os anteriores do mesmo tipo para a mesma pessoa.
 * Prazos vêm da política de segurança do cliente (30 min para senha, 72 h para convite, por padrão).
 */
export async function createAccessToken(
  db: Q,
  p: { tenantId: string; userId: string; purpose: AccessPurpose; ip: string | null },
): Promise<{ token: string; expiresAt: string; minutes: number }> {
  const pol = await db.query(
    `SELECT COALESCE(sp.reset_token_minutes, 30) AS reset, COALESCE(sp.invite_token_hours, 72) AS invite
       FROM (SELECT 1) x LEFT JOIN security_policies sp ON sp.tenant_id = $1`,
    [p.tenantId],
  );
  const minutes = p.purpose === 'invite' ? pol.rows[0].invite * 60 : pol.rows[0].reset;
  await db.query(
    `UPDATE auth_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [p.userId, p.purpose],
  );
  const token = newToken();
  const r = await db.query(
    `INSERT INTO auth_tokens (tenant_id, user_id, purpose, token_hash, channel, sent_to_masked, expires_at, requested_ip)
     SELECT $1, u.id, $3, $4, 'email', regexp_replace(u.email, '^(.)[^@]*(@.*)$', '\\1•••\\2'),
            now() + make_interval(mins => $5), $6::inet
       FROM users u WHERE u.id = $2
     RETURNING expires_at`,
    [p.tenantId, p.userId, p.purpose, hashToken(token), minutes, p.ip],
  );
  return { token, expiresAt: new Date(r.rows[0].expires_at).toISOString(), minutes };
}

/**
 * Põe um e-mail na fila (a entrega é feita pelo NotificationDispatcher, em segundo plano).
 * O texto é montado no idioma da pessoa na hora do envio.
 */
export async function queueEmail(
  db: Q,
  p: { tenantId: string; userId: string; template: string; payload: Record<string, unknown>; locale: string | null },
): Promise<string> {
  const r = await db.query(
    `INSERT INTO notifications (tenant_id, user_id, channel, template_code, payload, locale, recipient)
     SELECT $1, u.id, 'email', $3, $4::jsonb, COALESCE($5, u.locale), u.email FROM users u WHERE u.id = $2
     RETURNING id`,
    [p.tenantId, p.userId, p.template, JSON.stringify(p.payload), p.locale],
  );
  return r.rows[0].id;
}

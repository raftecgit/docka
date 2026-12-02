import { accessLink, createAccessToken, queueEmail, type Q } from '../notifications/access';

/**
 * Convite por e-mail: link de uso único (prazo da política do cliente, 72 h por padrão) para a pessoa criar a senha.
 * "empresa" no texto é a transportadora/cliente da pessoa; sem empresa, o nome do cliente do Docka.
 */
export async function sendInvite(
  db: Q,
  p: { tenantId: string; tenantName: string; userId: string; inviter: string; ip: string | null },
): Promise<{ expiresAt: string }> {
  const u = (
    await db.query(
      `SELECT u.locale, COALESCE(c.trade_name, c.legal_name) AS company
         FROM users u LEFT JOIN companies c ON c.id = u.company_id WHERE u.id = $1`,
      [p.userId],
    )
  ).rows[0];
  const tk = await createAccessToken(db, { tenantId: p.tenantId, userId: p.userId, purpose: 'invite', ip: p.ip });
  await db.query(`UPDATE users SET invited_at = now() WHERE id = $1`, [p.userId]);
  await queueEmail(db, {
    tenantId: p.tenantId,
    userId: p.userId,
    template: 'invite',
    payload: {
      convidante: p.inviter,
      empresa: u.company ?? p.tenantName,
      horas: String(Math.round(tk.minutes / 60)),
      link: accessLink(u.locale, tk.token),
    },
    locale: u.locale,
  });
  return { expiresAt: tk.expiresAt };
}

/** Link de redefinição de senha mandado pelo administrador (mesmo e-mail do "esqueci minha senha"). */
export async function sendResetLink(db: Q, p: { tenantId: string; userId: string; ip: string | null }): Promise<{ expiresAt: string }> {
  const u = (await db.query(`SELECT name, locale FROM users WHERE id = $1`, [p.userId])).rows[0];
  const tk = await createAccessToken(db, { tenantId: p.tenantId, userId: p.userId, purpose: 'password_reset', ip: p.ip });
  await queueEmail(db, {
    tenantId: p.tenantId,
    userId: p.userId,
    template: 'password_reset',
    payload: { nome: String(u.name).split(' ')[0], minutos: String(tk.minutes), link: accessLink(u.locale, tk.token) },
    locale: u.locale,
  });
  return { expiresAt: tk.expiresAt };
}

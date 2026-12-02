import { HttpStatus } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import * as argon2 from 'argon2';
import { passwordOk, type PasswordPolicy } from '@docka/shared';
import { AppError } from '../common/errors';

/** Qualquer coisa que execute SQL (conexão do login ou transação do cliente). */
interface Q {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
}

export const hashPassword = (pwd: string) => argon2.hash(pwd, { type: argon2.argon2id });

export async function policyFor(db: Q, tenantId: string): Promise<PasswordPolicy> {
  const r = await db.query(
    `SELECT COALESCE(sp.password_min_length, 12) AS min, COALESCE(sp.require_upper_lower, true) AS ul,
            COALESCE(sp.require_digit, true) AS d, COALESCE(sp.require_symbol, true) AS s,
            COALESCE(sp.password_history_count, 5) AS h
       FROM (SELECT 1) x LEFT JOIN security_policies sp ON sp.tenant_id = $1`,
    [tenantId],
  );
  const p = r.rows[0];
  return { minLength: p.min, requireUpperLower: p.ul, requireDigit: p.d, requireSymbol: p.s, historyCount: p.h };
}

/**
 * Confere a nova senha: regras do cliente e diferente das últimas N.
 * Erro no campo newPassword com a chave do catálogo.
 */
export async function assertNewPassword(db: Q, userId: string, policy: PasswordPolicy, pwd: string, currentHash: string | null) {
  if (!passwordOk(policy, pwd)) {
    throw new AppError('login.reset.weak', HttpStatus.BAD_REQUEST, { newPassword: 'login.reset.weak' });
  }
  const r = await db.query(
    `SELECT password_hash FROM password_history WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, Math.max(policy.historyCount, 1)],
  );
  const previous = [currentHash, ...r.rows.map((x) => x.password_hash as string)].filter(Boolean) as string[];
  for (const h of previous) {
    if (await argon2.verify(h, pwd).catch(() => false)) {
      throw new AppError('login.reset.reused', HttpStatus.BAD_REQUEST, { newPassword: 'login.reset.reused' }, { n: policy.historyCount });
    }
  }
}

/** Grava a senha (hash), registra no histórico e define se precisa trocar no próximo acesso. */
export async function storePassword(db: Q, userId: string, tenantId: string, hash: string, mustChange: boolean) {
  await db.query(
    `UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = $3,
            failed_attempts = 0, locked_until = NULL
      WHERE id = $1`,
    [userId, hash, mustChange],
  );
  await db.query(`INSERT INTO password_history (tenant_id, user_id, password_hash) VALUES ($1, $2, $3)`, [tenantId, userId, hash]);
}

/**
 * Senha temporária legível (sem 0/O, 1/l/I), que cumpre a política.
 * Mostrada uma única vez para o administrador repassar; o usuário troca no primeiro acesso.
 */
export function temporaryPassword(policy: PasswordPolicy): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?';
  const all = upper + lower + digits + symbols;
  const pick = (s: string) => s[randomInt(s.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < Math.max(policy.minLength, 14)) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

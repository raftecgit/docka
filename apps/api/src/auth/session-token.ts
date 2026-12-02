import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';

export const SESSION_COOKIE = 'docka_session';

/** Valor aleatório do cookie (256 bits). No banco fica só o SHA-256. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export function readSessionCookie(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) {
      const v = decodeURIComponent(part.slice(i + 1).trim());
      return /^[A-Za-z0-9_-]{20,100}$/.test(v) ? v : null;
    }
  }
  return null;
}

/**
 * HttpOnly: o JavaScript da página não lê o cookie (protege contra roubo por XSS).
 * SameSite=Lax: o navegador não envia o cookie em POST/PATCH/DELETE vindos de outros sites (CSRF).
 * Secure: só por HTTPS — ligar em produção com COOKIE_SECURE=true.
 * Sem "manter conectado", é cookie de sessão do navegador (some ao fechar).
 */
export function setSessionCookie(res: Response, token: string, maxAgeSeconds: number | null): void {
  const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (maxAgeSeconds !== null) parts.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
  if (process.env.COOKIE_SECURE === 'true') parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response): void {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (process.env.COOKIE_SECURE === 'true') parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

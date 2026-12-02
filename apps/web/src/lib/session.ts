import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import type { Me } from '@docka/shared';

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';

/**
 * Sessão de quem está acessando, conferida na API (uma vez por requisição, compartilhada entre layout e página).
 * null = sem sessão válida. `pending` = entrou mas ainda não escolheu instalação/perfil.
 */
export const getMe = cache(async (locale: string): Promise<{ me: Me | null; pending: boolean }> => {
  const token = (await cookies()).get('docka_session')?.value;
  if (!token) return { me: null, pending: false };
  const res = await fetch(`${API}/api/auth/me`, {
    headers: { cookie: `docka_session=${token}`, 'accept-language': locale },
    cache: 'no-store',
  }).catch(() => null);
  if (!res || !res.ok) return { me: null, pending: false };
  const me = (await res.json()) as Me;
  return { me, pending: me.role === null };
});

export const can = (me: Me | null, permission: string): boolean => !!me?.permissions.includes(permission);

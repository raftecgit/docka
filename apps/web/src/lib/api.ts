import type { ApiError } from '@docka/shared';

/** Erro devolvido pela API: `error.code` e `error.fields` são chaves dos catálogos. */
export class ApiFailure extends Error {
  constructor(public readonly status: number, public readonly error: ApiError & Record<string, unknown>) {
    super(error.code);
  }
}

/**
 * Chamada à API pela própria web (/api/*, mesma origem, cookie de sessão automático).
 * Sessão vencida no meio do uso → volta para o login e, depois de entrar, retorna à mesma tela.
 */
export async function apiRequest<T>(
  locale: string,
  path: string,
  init: { method?: string; body?: unknown; redirectOn401?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'Accept-Language': locale };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch('/api' + path, {
      method: init.method ?? 'GET',
      headers,
      credentials: 'same-origin',
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiFailure(0, { code: 'errors.offline', message: '' });
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (res.status === 401 && init.redirectOn401 !== false && typeof window !== 'undefined') {
    const here = window.location.pathname.replace(/^\/[^/]+/, '') + window.location.search;
    window.location.assign(`/${locale}/login?expired=1&next=${encodeURIComponent(here)}`);
  }
  if (!res.ok) throw new ApiFailure(res.status, data ?? { code: 'errors.generic', message: '' });
  return data as T;
}

/** Envio de arquivo (multipart). Mesmo tratamento de erro e sessão do apiRequest. */
export async function apiUpload<T>(locale: string, path: string, form: FormData): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/api' + path, { method: 'POST', headers: { 'Accept-Language': locale }, credentials: 'same-origin', body: form });
  } catch {
    throw new ApiFailure(0, { code: 'errors.offline', message: '' });
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && typeof window !== 'undefined') {
    const here = window.location.pathname.replace(/^\/[^/]+/, '') + window.location.search;
    window.location.assign(`/${locale}/login?expired=1&next=${encodeURIComponent(here)}`);
  }
  if (!res.ok) throw new ApiFailure(res.status, data ?? { code: 'errors.generic', message: '' });
  return data as T;
}

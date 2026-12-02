/**
 * Utilitários dos testes de ponta a ponta.
 * Pré-requisitos: banco com as migrações 001–008, scripts/dev-seed.sql e a API rodando
 * (API_URL, padrão http://localhost:3001/api).
 */
export const API = process.env.API_URL ?? 'http://localhost:3001/api';
export const PASSWORD = 'Docka@2026!';
export const T1 = '11111111-1111-1111-1111-111111111111';
export const T2 = '22222222-2222-2222-2222-222222222222';
export const STS01 = 'f1111111-0000-0000-0000-000000000001';

export interface CallResult {
  status: number;
  body: any;
  setCookie: string | null;
}

export async function call(
  path: string,
  opts: { method?: string; cookie?: string; lang?: string; body?: unknown } = {},
): Promise<CallResult> {
  const headers: Record<string, string> = { 'Accept-Language': opts.lang ?? 'pt-BR' };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: res.headers.get('set-cookie') };
}

export const cookieOf = (r: CallResult): string => {
  if (!r.setCookie) throw new Error('sem cookie de sessão');
  return r.setCookie.split(';')[0];
};

/** Entra e, se preciso, escolhe a primeira instalação/perfil (ou a instalação indicada). */
export async function login(email: string, opts: { tenantId?: string; facilityId?: string } = {}): Promise<string> {
  const r = await call('/auth/login', { method: 'POST', body: { email, password: PASSWORD, tenantId: opts.tenantId } });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  const cookie = cookieOf(r);
  if (r.body.step === 'select') {
    const opt = r.body.options.find((o: any) => !opts.facilityId || o.facilityId === opts.facilityId);
    const s = await call('/auth/select', { method: 'POST', cookie, body: { facilityId: opt.facilityId, roleId: opt.roleId } });
    if (s.status !== 200) throw new Error(`select: ${s.status}`);
  }
  return cookie;
}

export const uniqueCnpj = (): string => {
  const base = String(Date.now() + Math.floor(Math.random() * 1000)).slice(-8).padStart(8, '0') + '0001';
  const d = base.split('').map(Number);
  for (const w of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const r = w.reduce((s, x, i) => s + x * d[i], 0) % 11;
    d.push(r < 2 ? 0 : 11 - r);
  }
  return d.join('');
};

/** Envio multipart (documentos e certificados). */
export async function upload(
  path: string,
  cookie: string,
  fields: Record<string, string>,
  file?: { name: string; type: string; bytes: Uint8Array },
  lang = 'pt-BR',
): Promise<CallResult> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (file) form.append('file', new Blob([file.bytes], { type: file.type }), file.name);
  const res = await fetch(API + path, { method: 'POST', headers: { Cookie: cookie, 'Accept-Language': lang }, body: form });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: null };
}

/** PDF mínimo válido (começa com %PDF-). */
export const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
/** Gera CPF e CNH válidos e diferentes a cada execução. */
export function validCpf(): string {
  for (;;) {
    const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
    for (const len of [9, 10]) {
      let s = 0;
      for (let i = 0; i < len; i++) s += d[i] * (len + 1 - i);
      d.push(((s * 10) % 11) % 10);
    }
    const v = d.join('');
    if (!/^(\d)\1{10}$/.test(v)) return v;
  }
}
export function validPlate(): string {
  const L = () => String.fromCharCode(65 + Math.floor(Math.random() * 26));
  const N = () => String(Math.floor(Math.random() * 10));
  return L() + L() + L() + N() + L() + N() + N();
}

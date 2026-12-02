import createIntlMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import { routing } from './i18n/routing';

const intl = createIntlMiddleware(routing);
const SESSION_COOKIE = 'docka_session';

/**
 * 1. Idioma: detecta (URL → cookie → Accept-Language) e redireciona "/" para "/pt-BR", "/es" ou "/en".
 * 2. Acesso: sem cookie de sessão, qualquer tela (menos o login) vai para o login, guardando o destino.
 *    A validade da sessão é conferida pela API em cada chamada; aqui é só um atalho para não piscar a tela.
 */
export default function middleware(req: NextRequest) {
  const res = intl(req);
  if (res.headers.get('location')) return res; // o next-intl já está redirecionando (ex.: "/" → "/pt-BR")

  const [, locale, ...rest] = req.nextUrl.pathname.split('/');
  const path = '/' + rest.join('/');
  // telas abertas: login, o link do e-mail (convite / esqueci minha senha) e a entrada do app do motorista
  if (path === '/login' || path === '/redefinir-senha' || path === '/motorista/entrar' || req.cookies.has(SESSION_COOKIE)) return res;

  const url = req.nextUrl.clone();
  // app do motorista: sem sessão, vai para a entrada do próprio app (CPF + código)
  if (path === '/motorista' || path.startsWith('/motorista/')) {
    url.pathname = `/${locale}/motorista/entrar`;
    url.search = '';
    return NextResponse.redirect(url);
  }
  url.pathname = `/${locale}/login`;
  url.search = '';
  if (path !== '/') url.searchParams.set('next', path + req.nextUrl.search);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!api|_next|_vercel|.*\\..*).*)'],
};

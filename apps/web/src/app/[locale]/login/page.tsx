import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { getMe } from '@/lib/session';
import LoginScreen from '@/features/auth/LoginScreen';

// Depende do cookie de sessão: sempre renderizada na hora, nunca pré-gerada.
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'login' });
  return { title: t('title') };
}

/** Só aceita destinos internos ("/cadastros/empresas"), nunca outro site. Sem destino: a página inicial do perfil. */
const safeNext = (v: string | undefined) => (v && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v : '/');

export default async function LoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);
  const next = safeNext(sp.next);
  const { me, pending } = await getMe(locale);

  // Já está dentro e não veio trocar de perfil: segue para o sistema.
  if (me && !pending && !sp.select) redirect({ href: next, locale });

  const notice = sp.expired ? 'expired' : sp.signedOut ? 'signedOut' : null;
  return (
    <LoginScreen
      next={next}
      notice={me ? null : notice}
      startAtSelect={!!me && (pending || !!sp.select)}
      startAtForgot={!!sp.forgot}
      devHint={process.env.NODE_ENV !== 'production' || process.env.SHOW_DEV_HINT === 'true'}
    />
  );
}

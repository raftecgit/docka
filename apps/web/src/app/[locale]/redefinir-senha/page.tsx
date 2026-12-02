import { getTranslations, setRequestLocale } from 'next-intl/server';
import AccessScreen from '@/features/auth/AccessScreen';

// O link traz um token de uso único: nunca guardar em cache nem mandar como "Referer" para outro site.
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'login.reset' });
  return { title: t('title'), referrer: 'no-referrer' as const, robots: { index: false, follow: false } };
}

/** Link do e-mail de convite ou de "esqueci minha senha". Aberto sem sessão. */
export default async function AccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);
  const token = typeof sp.t === 'string' ? sp.t.slice(0, 200) : '';
  return <AccessScreen token={token} />;
}

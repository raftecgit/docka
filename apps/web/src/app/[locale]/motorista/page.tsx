import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { can, getMe } from '@/lib/session';
import DriverApp from '@/features/driver/DriverApp';

// Depende do cookie de sessão: sempre renderizada na hora.
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'driverApp' });
  return { title: t('trips.title') };
}

export default async function DriverHomePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  if (!can(me, 'driver.app')) redirect({ href: '/motorista/entrar', locale });
  return <DriverApp />;
}

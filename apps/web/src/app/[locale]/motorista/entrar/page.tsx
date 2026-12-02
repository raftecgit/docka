import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { can, getMe } from '@/lib/session';
import DriverLogin from '@/features/driver/DriverLogin';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'driverApp.login' });
  return { title: t('title') };
}

export default async function DriverLoginPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  // motorista já conectado vai direto para as viagens
  if (can(me, 'driver.app')) redirect({ href: '/motorista', locale });
  return <DriverLogin otherUser={me?.user.name ?? null} />;
}

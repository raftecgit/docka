import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import DriversScreen from '@/features/drivers/DriversScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'drivers' });
  return { title: t('title') };
}

export default async function DriversPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="drivers" />
      {can(me, 'registry.view') ? (
        <DriversScreen canManage={can(me, 'registry.manage')} canApprove={can(me, 'drivers.approve')} />
      ) : (
        <Forbidden />
      )}
    </main>
  );
}

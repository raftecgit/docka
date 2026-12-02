import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import VehiclesScreen from '@/features/vehicles/VehiclesScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'vehicles' });
  return { title: t('title') };
}

export default async function VehiclesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="vehicles" />
      {can(me, 'registry.view') ? <VehiclesScreen canManage={can(me, 'registry.manage')} /> : <Forbidden />}
    </main>
  );
}

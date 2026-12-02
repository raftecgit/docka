import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import FacilitiesScreen from '@/features/facilities/FacilitiesScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'facilities' });
  return { title: t('title') };
}

export default async function FacilitiesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="facilities" />
      {can(me, 'registry.view') ? <FacilitiesScreen canManage={can(me, 'facilities.manage')} /> : <Forbidden />}
    </main>
  );
}

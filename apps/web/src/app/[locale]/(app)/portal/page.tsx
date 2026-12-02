import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import PortalScreen from '@/features/portal/PortalScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'portal' });
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page">
      {can(me, 'carrier.portal') ? <PortalScreen defaultFacilityId={me?.facility?.id ?? null} canBook={can(me, 'appointments.create')} canUsers={can(me, 'carrier.users')} /> : <Forbidden />}
    </main>
  );
}

import { getTranslations, setRequestLocale } from 'next-intl/server';
import WindowsSidebar from '@/components/WindowsSidebar';
import Forbidden from '@/components/Forbidden';
import VesselScheduleScreen from '@/features/visits/VesselScheduleScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'visits' });
  return { title: t('title') };
}

export default async function VesselSchedulePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);

  return (
    <main className="page page-with-sidebar">
      <WindowsSidebar current="vessels" />
      {can(me, 'vessels.view') ? (
        <VesselScheduleScreen canManage={can(me, 'vessels.manage')} defaultFacilityId={me?.facility?.id ?? null} />
      ) : (
        <Forbidden />
      )}
    </main>
  );
}

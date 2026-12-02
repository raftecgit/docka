import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import VesselExportScreen from '@/features/bookings/VesselExportScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'vesselExport' });
  return { title: t('title') };
}

export default async function VesselExportPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page">
      {can(me, 'bookings.view') ? <VesselExportScreen defaultFacilityId={me?.facility?.id ?? null} canManage={can(me, 'bookings.manage')} /> : <Forbidden />}
    </main>
  );
}

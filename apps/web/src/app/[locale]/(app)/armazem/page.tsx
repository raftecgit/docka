import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import WarehouseScreen from '@/features/warehouse/WarehouseScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'warehouse' });
  return { title: t('title') };
}

export default async function WarehousePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return <main className="page">{can(me, 'warehouse.operate') ? <WarehouseScreen defaultFacilityId={me?.facility?.id ?? null} /> : <Forbidden />}</main>;
}

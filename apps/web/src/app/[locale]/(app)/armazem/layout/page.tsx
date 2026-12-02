import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import LayoutScreen from '@/features/layout/LayoutScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'layout' });
  return { title: t('title') };
}

/** Armazém › Layout 3D: desenhar (quem tem warehouse.layout) e ver em 3D (quem opera o armazém). */
export default async function WarehouseLayoutPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  const ok = can(me, 'warehouse.operate') || can(me, 'warehouse.layout');
  return <main className="page">{ok ? <LayoutScreen defaultFacilityId={me?.facility?.id ?? null} /> : <Forbidden />}</main>;
}

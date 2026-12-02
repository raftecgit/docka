import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import LiquidBulkScreen from '@/features/operations/LiquidBulkScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'liquids' });
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return <main className="page">{can(me, 'liquid.operate') ? <LiquidBulkScreen defaultFacilityId={me?.facility?.id ?? null} /> : <Forbidden />}</main>;
}

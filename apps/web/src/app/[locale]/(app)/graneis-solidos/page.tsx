import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import DryBulkScreen from '@/features/operations/DryBulkScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'drybulk' });
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return <main className="page">{can(me, 'drybulk.operate') ? <DryBulkScreen defaultFacilityId={me?.facility?.id ?? null} /> : <Forbidden />}</main>;
}

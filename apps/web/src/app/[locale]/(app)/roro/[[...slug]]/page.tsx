import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import RoroApp from '@/features/roro/RoroApp';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'roro' });
  return { title: t('title') };
}

/** Ro-Ro / Terminal de Veículos. */
export default async function RoroPage({ params }: { params: Promise<{ locale: string; slug?: string[] }> }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page">
      {me && can(me, 'roro.view') ? <RoroApp slug={slug?.[0] ?? null} me={{ permissions: me.permissions, facilityId: me.facility?.id ?? null }} /> : <Forbidden />}
    </main>
  );
}

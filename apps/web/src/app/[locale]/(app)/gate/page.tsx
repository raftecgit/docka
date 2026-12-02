import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import GateScreen from '@/features/gate/GateScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'gate' });
  return { title: t('title') };
}

export default async function GatePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page">
      {can(me, 'gate.operate') ? <GateScreen defaultFacilityId={me?.facility?.id ?? null} canOverride={can(me, 'gate.override')} /> : <Forbidden />}
    </main>
  );
}

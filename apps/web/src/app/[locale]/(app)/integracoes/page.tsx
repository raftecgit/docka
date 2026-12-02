import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import IntegrationsScreen from '@/features/integrations/IntegrationsScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'integrations' });
  return { title: t('title') };
}

export default async function IntegrationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page">
      {can(me, 'integrations.view') ? <IntegrationsScreen defaultFacilityId={me?.facility?.id ?? null} canManage={can(me, 'integrations.manage')} /> : <Forbidden />}
    </main>
  );
}

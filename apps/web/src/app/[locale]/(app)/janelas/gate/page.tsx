import { getTranslations, setRequestLocale } from 'next-intl/server';
import WindowsSidebar from '@/components/WindowsSidebar';
import Forbidden from '@/components/Forbidden';
import SlotsScreen from '@/features/slots/SlotsScreen';
import { redirect } from '@/i18n/navigation';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'slots' });
  return { title: t('title') };
}

export default async function GateSlotsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  // quem vê só a programação de navios cai direto nela ao clicar em Janelas
  if (!can(me, 'slots.view') && can(me, 'vessels.view')) redirect({ href: '/janelas/navios', locale });

  return (
    <main className="page page-with-sidebar">
      <WindowsSidebar current="gate" />
      {can(me, 'slots.view') ? (
        <SlotsScreen canManage={can(me, 'slots.manage')} canSeeVessels={can(me, 'vessels.view')} defaultFacilityId={me?.facility?.id ?? null} />
      ) : (
        <Forbidden />
      )}
    </main>
  );
}

import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import LogsScreen from '@/features/logs/LogsScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'logs' });
  return { title: t('title') };
}

export default async function LogsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="logs" />
      {can(me, 'audit.view') ? <LogsScreen canSecurity={can(me, 'security.manage')} /> : <Forbidden />}
    </main>
  );
}

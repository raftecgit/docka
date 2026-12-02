import { getTranslations, setRequestLocale } from 'next-intl/server';
import PreferencesScreen from '@/features/notifications/PreferencesScreen';
import { getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'notify.prefs' });
  return { title: t('title') };
}

export default async function MyNotificationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page page-narrow">
      <PreferencesScreen email={me?.user.email ?? ''} />
    </main>
  );
}

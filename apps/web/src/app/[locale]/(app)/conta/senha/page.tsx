import { getTranslations, setRequestLocale } from 'next-intl/server';
import MyPasswordScreen from '@/features/auth/MyPasswordScreen';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'account.password' });
  return { title: t('title') };
}

export default async function MyPasswordPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <main className="page page-narrow">
      <MyPasswordScreen />
    </main>
  );
}

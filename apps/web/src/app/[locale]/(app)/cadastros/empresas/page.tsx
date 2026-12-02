import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import CompaniesScreen from '@/features/companies/CompaniesScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'companies' });
  return { title: t('title') };
}

export default async function CompaniesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);

  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="companies" />
      {can(me, 'registry.view') ? <CompaniesScreen canManage={can(me, 'registry.manage')} /> : <Forbidden />}
    </main>
  );
}

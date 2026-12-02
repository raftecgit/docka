import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import UsersScreen from '@/features/users/UsersScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'users' });
  return { title: t('title') };
}

export default async function UsersPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ perfil?: string }> }) {
  const { locale } = await params;
  const { perfil } = await searchParams;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  const roleId = perfil && /^[0-9a-f-]{36}$/i.test(perfil) ? perfil : undefined;
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="users" />
      {can(me, 'users.manage') ? <UsersScreen initialRoleId={roleId} /> : <Forbidden />}
    </main>
  );
}

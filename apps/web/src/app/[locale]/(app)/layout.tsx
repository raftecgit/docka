import type { ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import AppHeader from '@/components/AppHeader';
import { getMe } from '@/lib/session';

/** Área logada: confere a sessão na API antes de desenhar qualquer tela. */
// Depende do cookie de sessão: sempre renderizada na hora, nunca pré-gerada.
export const dynamic = 'force-dynamic';

export default async function AppLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me, pending } = await getMe(locale);
  if (pending) redirect({ href: '/login?select=1', locale });
  if (!me) redirect({ href: '/login?expired=1', locale });

  return (
    <>
      <AppHeader me={me!} />
      {children}
    </>
  );
}

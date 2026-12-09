import { redirect } from '@/i18n/navigation';
import { can, getMe } from '@/lib/session';

/** Página inicial: o painel para quem pode ver; senão a primeira tela que o perfil abre. */
export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const { me } = await getMe(locale);
  const href = !me
    ? '/login'
    : can(me, 'driver.app')
      ? '/motorista'
      : can(me, 'carrier.portal')
      ? '/portal'
      : can(me, 'partner.portal') && !can(me, 'dashboard.view')
      ? '/consultas'
      : can(me, 'dashboard.view')
      ? '/painel'
      : can(me, 'appointments.view')
        ? '/agendamentos'
        : can(me, 'gate.operate')
          ? '/gate'
          : '/cadastros/empresas';
  redirect({ href, locale });
}

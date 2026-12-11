'use client';

import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';

/**
 * Menu principal. "match" é o prefixo de caminho que acende o item; "perms" são as permissões que abrem a tela
 * (basta uma). O menu mostra só o que o perfil da sessão pode abrir.
 */
const NAV: { key: string; href: string | null; match?: string; perms: string[]; alt?: { perm: string; href: string }[] }[] = [
  { key: 'portal', href: '/portal', match: '/portal', perms: ['carrier.portal'] },
  { key: 'external', href: '/consultas', match: '/consultas', perms: ['partner.portal'] },
  { key: 'requests', href: '/solicitacoes', match: '/solicitacoes', perms: ['requests.create', 'requests.handle'] },
  { key: 'finance', href: '/financeiro', match: '/financeiro', perms: ['finance.portal', 'finance.manage'] },
  { key: 'sav', href: '/agendamento', match: '/agendamento/', perms: ['sav.registration', 'sav.nf', 'sav.booking', 'sav.averbacao', 'sav.release'] },
  { key: 'dashboard', href: '/painel', match: '/painel', perms: ['dashboard.view'] },
  { key: 'slots', href: '/janelas/gate', match: '/janelas', perms: ['slots.view', 'vessels.view'], alt: [{ perm: 'slots.view', href: '/janelas/gate' }, { perm: 'vessels.view', href: '/janelas/navios' }] },
  { key: 'vessels', href: '/navios', match: '/navios', perms: ['bookings.view'] },
  { key: 'appointments', href: '/agendamentos', match: '/agendamentos', perms: ['appointments.view'] },
  { key: 'gate', href: '/gate', match: '/gate', perms: ['gate.operate'] },
  { key: 'warehouse', href: '/armazem', match: '/armazem', perms: ['warehouse.operate'] },
  { key: 'vehicles', href: '/veiculos', match: '/veiculos', perms: ['vehicles.operate'] },
  { key: 'roro', href: '/roro/veiculos', match: '/roro', perms: ['roro.view'] },
  { key: 'liquidBulk', href: '/graneis-liquidos', match: '/graneis-liquidos', perms: ['liquid.operate'] },
  { key: 'dryBulk', href: '/graneis-solidos', match: '/graneis-solidos', perms: ['drybulk.operate'] },
  { key: 'rail', href: '/ferrovia', match: '/ferrovia', perms: ['rail.operate'] },
  { key: 'integrations', href: '/integracoes', match: '/integracoes', perms: ['integrations.view'] },
  {
    key: 'registry',
    href: '/cadastros/empresas',
    match: '/cadastros',
    perms: ['registry.view', 'users.manage', 'audit.view', 'security.manage', 'notifications.outbox', 'customs.docs'],
    alt: [
      { perm: 'registry.view', href: '/cadastros/empresas' },
      { perm: 'users.manage', href: '/cadastros/usuarios' },
      { perm: 'audit.view', href: '/cadastros/logs' },
      { perm: 'security.manage', href: '/cadastros/politica-seguranca' },
      { perm: 'notifications.outbox', href: '/cadastros/caixa-de-saida' },
      { perm: 'customs.docs', href: '/cadastros/documentos-aduaneiros' },
    ],
  },
  { key: 'reports', href: '/relatorios', match: '/relatorios', perms: ['reports.view'] },
];

export default function MainNav({ permissions }: { permissions: string[] }) {
  const t = useTranslations('nav');
  const path = usePathname();
  return (
    <nav aria-label="Principal" className="main-nav">
      {NAV.filter((item) => item.perms.some((p) => permissions.includes(p))).map((item) => {
        const href = item.alt?.find((a) => permissions.includes(a.perm))?.href ?? item.href;
        if (!href) {
          return (
            <span key={item.key} className="main-nav__item main-nav__item--soon">
              {t(item.key)}
            </span>
          );
        }
        const on = Boolean(item.match && path.startsWith(item.match));
        return (
          <Link key={item.key} href={href} className={on ? 'main-nav__item main-nav__item--active' : 'main-nav__item'} aria-current={on ? 'page' : undefined}>
            {t(item.key)}
          </Link>
        );
      })}
    </nav>
  );
}

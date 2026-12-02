import { getLocale, getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { can, getMe } from '@/lib/session';

const ITEMS = [
  { key: 'gate', label: 'windows.slots', href: '/janelas/gate', permission: 'slots.view' },
  { key: 'vessels', label: 'windows.vesselSchedule', href: '/janelas/navios', permission: 'vessels.view' },
];

/** Menu de Janelas: janelas do gate e programação de navios. Mostra só o que o perfil pode abrir. */
export default async function WindowsSidebar({ current }: { current: string }) {
  const t = await getTranslations();
  const { me } = await getMe(await getLocale());
  return (
    <nav aria-label={t('nav.slots')} className="sidebar">
      <div className="sidebar__group">
        <div className="sidebar__title">{t('windows.title')}</div>
        <ul>
          {ITEMS.filter((i) => can(me, i.permission)).map((i) => (
            <li key={i.key}>
              <Link href={i.href} className={current === i.key ? 'sidebar__link sidebar__link--current' : 'sidebar__link'} aria-current={current === i.key ? 'page' : undefined}>
                {t(i.label)}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

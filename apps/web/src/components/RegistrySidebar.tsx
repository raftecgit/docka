import { getLocale, getTranslations } from 'next-intl/server';
import { CATALOGS, type CatalogDef } from '@docka/shared';
import { Link } from '@/i18n/navigation';
import { can, getMe } from '@/lib/session';

type Item = { key: string; label: string; href: string; permission: string };
const cat = (key: keyof typeof CATALOGS): Item => {
  const d = CATALOGS[key] as CatalogDef;
  return { key: d.key, label: `catalog.${d.key}.title`, href: `/cadastros/${d.slug}`, permission: d.viewPermission };
};

/** Menu de Cadastros por assunto. Mostra só o que o perfil da sessão pode abrir. */
const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: 'catalog.groups.partners',
    items: [
      { key: 'companies', label: 'registry.companies', href: '/cadastros/empresas', permission: 'registry.view' },
      { key: 'drivers', label: 'registry.drivers', href: '/cadastros/motoristas', permission: 'registry.view' },
      { key: 'vehicles', label: 'registry.vehicles', href: '/cadastros/veiculos', permission: 'registry.view' },
      cat('blocklist'),
    ],
  },
  {
    title: 'catalog.groups.operation',
    items: [
      { key: 'facilities', label: 'registry.facilities', href: '/cadastros/instalacoes', permission: 'registry.view' },
      cat('areas'),
      cat('storageUnits'),
      cat('equipment'),
      cat('operationTypes'),
    ],
  },
  { title: 'catalog.groups.cargo', items: [cat('vessels'), cat('services'), cat('products'), { key: 'ncm', label: 'ncm.title', href: '/cadastros/ncm', permission: 'registry.view' }, { key: 'customsDocs', label: 'customs.title', href: '/cadastros/documentos-aduaneiros', permission: 'customs.docs' }, cat('qualitySpecs'), cat('ports'), cat('containerTypes')] },
  { title: 'catalog.groups.rail', items: [cat('wagonTypes'), cat('wagons'), cat('locomotives'), cat('railTracks')] },
  { title: 'catalog.groups.rules', items: [cat('requirements'), cat('tariffs')] },
  {
    title: 'catalog.groups.access',
    items: [
      { key: 'users', label: 'registry.users', href: '/cadastros/usuarios', permission: 'users.manage' },
      { key: 'roles', label: 'registry.roles', href: '/cadastros/perfis', permission: 'users.manage' },
      { key: 'securityPolicy', label: 'registry.securityPolicy', href: '/cadastros/politica-seguranca', permission: 'security.manage' },
      { key: 'logs', label: 'registry.logs', href: '/cadastros/logs', permission: 'audit.view' },
      { key: 'outbox', label: 'registry.outbox', href: '/cadastros/caixa-de-saida', permission: 'notifications.outbox' },
    ],
  },
];

export default async function RegistrySidebar({ current }: { current: string }) {
  const t = await getTranslations();
  const { me } = await getMe(await getLocale());
  return (
    <nav aria-label={t('nav.registry')} className="sidebar">
      {GROUPS.map((g) => {
        const items = g.items.filter((i) => can(me, i.permission));
        if (!items.length) return null;
        return (
          <div key={g.title} className="sidebar__group">
            <div className="sidebar__title">{t(g.title)}</div>
            <ul>
              {items.map((item) => (
                <li key={item.key}>
                  <Link
                    href={item.href}
                    className={item.key === current ? 'sidebar__link sidebar__link--current' : 'sidebar__link'}
                    aria-current={item.key === current ? 'page' : undefined}
                  >
                    {t(item.label)}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

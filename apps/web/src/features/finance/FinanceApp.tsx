'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { BillingArea } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { Link } from '@/i18n/navigation';
import { useLoader, useTr } from '@/components/registry/hooks';
import DocumentsScreen from './DocumentsScreen';
import FilesScreen from './FilesScreen';
import SimulationScreen from './SimulationScreen';
import BaseScreen from './BaseScreen';
import TariffsScreen from './TariffsScreen';

export interface FinanceMe {
  areas: BillingArea[];
  simulate: boolean;
  companies: { id: string; name: string; cnpj: string | null }[];
  fileKinds: string[];
}

const SLUGS = {
  import: 'notas-importacao',
  export: 'notas-exportacao',
  shipping_line: 'notas-armador',
  files: 'fatura-facil',
  simulation: 'simulacao',
  base: 'base',
  tariffs: 'tabela',
} as const;
type Tab = keyof typeof SLUGS;

/** Financeiro: cliente consulta notas, documentos e simula armazenagem; a equipe mantém a base e a tabela. */
export default function FinanceApp({ slug, me }: { slug: string | null; me: { permissions: string[]; facilityId: string | null } }) {
  const t = useTranslations('finance');
  const tr = useTr();
  const locale = useLocale();
  const staff = me.permissions.includes('finance.manage');
  const portal = useLoader<FinanceMe | null>(() => (staff ? Promise.resolve(null) : apiRequest(locale, '/finance/me')), [locale, staff]);

  const tabs: Tab[] = staff
    ? ['base', 'tariffs', 'simulation']
    : [...((portal.data?.areas ?? []).filter((a) => a !== 'other') as Tab[]), 'files', ...(portal.data?.simulate ? (['simulation'] as const) : [])];
  const current: Tab | undefined = (Object.entries(SLUGS).find(([, s]) => s === slug)?.[0] as Tab | undefined) ?? tabs[0];
  const active = current && tabs.includes(current) ? current : tabs[0];

  return (
    <div className="page-with-sidebar">
      <nav className="sidebar" aria-label={t('title')}>
        <div className="sidebar__group">
          <div className="sidebar__title">{t('title')}</div>
          <ul>
            {tabs.map((k) => (
              <li key={k}>
                <Link href={`/financeiro/${SLUGS[k]}`} className={`sidebar__link${k === active ? ' sidebar__link--current' : ''}`} aria-current={k === active ? 'page' : undefined}>
                  {t(`tabs.${k}`)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </nav>
      <section className="content content--wide">
        <div className="page-head">
          <div>
            <h1>{active ? t(`tabs.${active}`) : t('title')}</h1>
            {active && <p className="muted">{t(`hints.${active}`)}</p>}
          </div>
        </div>
        {portal.error && <div className="alert alert-error">{tr(portal.error)}</div>}
        {(active === 'import' || active === 'export' || active === 'shipping_line') && <DocumentsScreen key={active} area={active} me={portal.data ?? null} />}
        {active === 'files' && <FilesScreen me={portal.data ?? null} />}
        {active === 'simulation' && <SimulationScreen facilityId={me.facilityId ?? ''} staff={staff} />}
        {active === 'base' && <BaseScreen />}
        {active === 'tariffs' && <TariffsScreen facilityId={me.facilityId ?? ''} />}
      </section>
    </div>
  );
}

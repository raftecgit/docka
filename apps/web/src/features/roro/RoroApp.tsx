'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { RoroFacility } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { Link } from '@/i18n/navigation';
import { useLoader, useTr } from '@/components/registry/hooks';
import VehiclesScreen from './VehiclesScreen';
import YardScreen from './YardScreen';
import ManifestsScreen from './ManifestsScreen';
import RampScreen from './RampScreen';
import TallyScreen from './TallyScreen';
import MoveScreen from './MoveScreen';
import KeysScreen from './KeysScreen';
import TroublesScreen from './TroublesScreen';
import InspectionsScreen from './InspectionsScreen';
import DamageCasesScreen from './DamageCasesScreen';
import HoldsScreen from './HoldsScreen';
import CarriersScreen from './CarriersScreen';
import ServicesScreen from './ServicesScreen';
import BmsbScreen from './BmsbScreen';
import SupportScreen from './SupportScreen';
import TrackScreen from './TrackScreen';
import BillingScreen from './BillingScreen';

const SLUGS = {
  vehicles: 'veiculos',
  holds: 'bloqueios',
  carriers: 'cegonhas',
  manifests: 'manifestos',
  ramp: 'navio-e-rampa',
  tally: 'conferencia',
  yard: 'patio',
  move: 'movimentacao',
  keys: 'chaves',
  troubles: 'ocorrencias',
  services: 'servicos',
  bmsb: 'bmsb',
  support: 'apoio',
  track: 'rastreamento',
  billing: 'apuracao',
  inspections: 'vistorias',
  cases: 'avarias',
} as const;
/** Abas que dependem de uma permissão além de roro.view. */
const NEEDS: Partial<Record<keyof typeof SLUGS, string>> = { tally: 'roro.tally', move: 'roro.edit', billing: 'roro.billing' };
type Tab = keyof typeof SLUGS;
export interface RoroMe {
  permissions: string[];
  facilityId: string | null;
}

/** Ro-Ro / Terminal de Veículos: registro por VIN com histórico, pátio em faixas e bloqueios. */
export default function RoroApp({ slug, me }: { slug: string | null; me: RoroMe }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const facilities = useLoader<RoroFacility[]>(() => apiRequest(locale, '/roro/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState('');
  useEffect(() => {
    if (facilityId || !facilities.data?.length) return;
    setFacilityId(facilities.data.find((f) => f.id === me.facilityId)?.id ?? facilities.data[0].id);
  }, [facilities.data, facilityId, me.facilityId]);
  const facility = facilities.data?.find((f) => f.id === facilityId) ?? null;
  const active: Tab = (Object.entries(SLUGS).find(([, s]) => s === slug)?.[0] as Tab | undefined) ?? 'vehicles';

  return (
    <div className="page-with-sidebar">
      <nav className="sidebar" aria-label={t('title')}>
        <div className="sidebar__group">
          <div className="sidebar__title">{t('title')}</div>
          <ul>
            {(Object.keys(SLUGS) as Tab[]).filter((k) => !NEEDS[k] || me.permissions.includes(NEEDS[k]!)).map((k) => (
              <li key={k}>
                <Link href={`/roro/${SLUGS[k]}`} className={`sidebar__link${k === active ? ' sidebar__link--current' : ''}`} aria-current={k === active ? 'page' : undefined}>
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
            <h1>{t(`tabs.${active}`)}</h1>
            <p className="muted">{t(`hints.${active}`)}</p>
          </div>
          {facilities.data && facilities.data.length > 1 && (
            <label className="inline-field">
              <span>{t('facility')}</span>
              <select className="input" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
                {facilities.data.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.code} · {f.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {facilities.error && <div className="alert alert-error">{tr(facilities.error)}</div>}
        {facilities.data?.length === 0 && <div className="card pad empty">{t('noFacility')}</div>}
        {facility && active === 'vehicles' && <VehiclesScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'manifests' && <ManifestsScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'ramp' && <RampScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'tally' && <TallyScreen key={facility.id} facility={facility} />}
        {facility && active === 'yard' && <YardScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'move' && <MoveScreen key={facility.id} facility={facility} canEdit={me.permissions.includes('roro.edit')} />}
        {facility && active === 'keys' && <KeysScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'troubles' && <TroublesScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'inspections' && <InspectionsScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'cases' && <DamageCasesScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'track' && <TrackScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'billing' && <BillingScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'services' && <ServicesScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'bmsb' && <BmsbScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'support' && <SupportScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'carriers' && <CarriersScreen key={facility.id} facility={facility} me={me} />}
        {facility && active === 'holds' && <HoldsScreen key={facility.id} facility={facility} me={me} />}
      </section>
    </div>
  );
}

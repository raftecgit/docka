'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { SAV_OPERATIONS } from '@docka/shared';
import { Link, useRouter } from '@/i18n/navigation';
import RegistrationsScreen from './RegistrationsScreen';
import NfsScreen from './NfsScreen';
import BookingsScreen from './BookingsScreen';
import AverbacoesScreen from './AverbacoesScreen';
import ReleaseScreen from './ReleaseScreen';

export interface SavMe {
  permissions: string[];
  roleCode: string | null;
  facilityId: string | null;
}

/** Telas do SAV e quem vê cada uma (pela permissão). */
const SCREENS = [
  { key: 'operations', slug: 'operacoes', perm: null },
  { key: 'registrations', slug: 'registro-eletronico', perm: 'sav.registration' },
  { key: 'nfs', slug: 'notas-fiscais', perm: 'sav.nf' },
  { key: 'bookings', slug: 'booking-carga-solta', perm: 'sav.booking' },
  { key: 'averbacoes', slug: 'averbacao', perm: 'sav.averbacao' },
  { key: 'release', slug: 'liberacao-documental', perm: 'sav.release' },
] as const;

/**
 * SAV: os passos que liberam o agendamento. A transportadora faz o registro eletrônico,
 * o exportador cadastra booking de carga solta e notas, o despachante pede averbação e o
 * terminal confere tudo na liberação documental. O agendamento em si continua em Agendamentos.
 */
export default function SavApp({ slug, me }: { slug: string | null; me: SavMe }) {
  const t = useTranslations('sav');
  const router = useRouter();
  const screens = SCREENS.filter((s) => !s.perm || me.permissions.includes(s.perm));
  const current = screens.find((s) => s.slug === slug) ?? null;
  const carrier = me.roleCode?.startsWith('carrier') ?? false;

  useEffect(() => {
    if (!current) router.replace(`/agendamento/${(screens.find((s) => s.key !== 'operations') ?? screens[0]).slug}`);
  }, [current, screens, router]);

  return (
    <div className="page-with-sidebar">
      <nav aria-label={t('title')} className="sidebar">
        <div className="sidebar__group">
          <div className="sidebar__title">{t('title')}</div>
          <ul>
            {screens.map((s) => (
              <li key={s.key}>
                <Link href={`/agendamento/${s.slug}`} className={s.key === current?.key ? 'sidebar__link sidebar__link--current' : 'sidebar__link'} aria-current={s.key === current?.key ? 'page' : undefined}>
                  {t(`screens.${s.key}`)}
                </Link>
              </li>
            ))}
            {me.permissions.includes('appointments.create') && (
              <li>
                <Link href="/agendamentos" className="sidebar__link">
                  {t('screens.schedule')} →
                </Link>
              </li>
            )}
          </ul>
        </div>
      </nav>
      <section className="content content--wide">
        <div className="page-head">
          <div>
            <h1>{current ? t(`screens.${current.key}`) : t('title')}</h1>
            {current && <p className="muted">{t(`hints.${current.key}`)}</p>}
          </div>
        </div>
        {current?.key === 'operations' && <OperationsScreen />}
        {current?.key === 'registrations' && <RegistrationsScreen facilityId={me.facilityId ?? ''} />}
        {current?.key === 'nfs' && <NfsScreen facilityId={me.facilityId ?? ''} />}
        {current?.key === 'bookings' && <BookingsScreen />}
        {current?.key === 'averbacoes' && <AverbacoesScreen facilityId={me.facilityId ?? ''} carrier={carrier} />}
        {current?.key === 'release' && <ReleaseScreen />}
      </section>
    </div>
  );
}

/** As 26 operações: chave, passos obrigatórios antes de agendar e trânsito no terminal. */
function OperationsScreen() {
  const t = useTranslations('sav');
  return (
    <div className="sav-ops">
      {(['delivery', 'pickup'] as const).map((side) => (
        <div key={side} className="card table-wrap">
          <h3 className="ext-h3 pad">{t(`sides.${side}`)}</h3>
          <table className="table">
            <thead>
              <tr>
                <th>{t('opsTable.operation')}</th>
                <th>{t('opsTable.key')}</th>
                <th>{t('opsTable.before')}</th>
                <th>{t('opsTable.route')}</th>
              </tr>
            </thead>
            <tbody>
              {SAV_OPERATIONS.filter((o) => o.side === side).map((o) => (
                <tr key={o.code}>
                  <td>
                    <b>{t(`ops.${o.code}`)}</b>
                  </td>
                  <td className="small">
                    {t(`keys.${o.key}`)}
                    {o.docTypes ? <div className="muted mono">{o.docTypes.join(' / ')}</div> : null}
                  </td>
                  <td className="small">
                    <ol className="sav-steps">
                      {o.steps.map((x) => (
                        <li key={x}>{t(`steps.${x}`)}</li>
                      ))}
                      <li>{t('steps.appointment')}</li>
                    </ol>
                  </td>
                  <td className="small muted">{o.route.map((x) => t(`route.${x}`)).join(' › ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  EXTERNAL_GROUPS,
  EXTERNAL_SCREENS,
  QUERY_DEFS,
  formatCnpj,
  type CompanyLink,
  type ExternalMe,
  type OccupancyArea,
  type PerformanceKpis,
} from '@docka/shared';
import { Link, useRouter } from '@/i18n/navigation';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import QueryScreen from './QueryScreen';
import { FreightHoldsScreen, InspectorsScreen, JointsScreen, RailBookingScreen, RailVoyagesScreen } from './PartnerScreens';

/**
 * Portal externo (Consultas): menu conforme o perfil da empresa, cabeçalho com quem a pessoa
 * representa e as telas. As consultas de tabela vão pelo QueryScreen; as demais estão aqui.
 */
export default function ExternalApp({ slug }: { slug: string | null }) {
  const t = useTranslations('external');
  const tr = useTr();
  const locale = useLocale();
  const router = useRouter();
  const me = useLoader<ExternalMe>(() => apiRequest(locale, '/external/me'), [locale]);
  const screens = EXTERNAL_SCREENS.filter((s) => me.data?.screens.includes(s.key));
  const current = screens.find((s) => s.slug === slug) ?? null;

  useEffect(() => {
    if (me.data && !current && screens.length) router.replace(`/consultas/${screens[0].slug}`);
  }, [me.data, current, screens, router]);

  if (me.error) return <div className="content"><div className="alert alert-error">{tr(me.error)}</div></div>;
  if (!me.data) return <div className="content muted">…</div>;

  return (
    <div className="page-with-sidebar">
      <nav aria-label={t('title')} className="sidebar">
        {EXTERNAL_GROUPS.map((g) => {
          const items = screens.filter((s) => s.group === g);
          if (!items.length) return null;
          return (
            <div key={g} className="sidebar__group">
              <div className="sidebar__title">{t(`groups.${g}`)}</div>
              <ul>
                {items.map((s) => (
                  <li key={s.key}>
                    <Link
                      href={`/consultas/${s.slug}`}
                      className={s.key === current?.key ? 'sidebar__link sidebar__link--current' : 'sidebar__link'}
                      aria-current={s.key === current?.key ? 'page' : undefined}
                    >
                      {t(`screens.${s.key}`)}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>
      <section className="content content--wide">
        <div className="page-head">
          <div>
            <h1>{current ? t(`screens.${current.key}`) : t('title')}</h1>
            {current && <p className="muted">{t(`hints.${current.key}`)}</p>}
          </div>
          <div className="ext-who">
            <span className={`ext-profile ext-profile--${me.data.profile}`}>{t(`profiles.${me.data.profile}`)}</span>
            {me.data.company && (
              <span className="small">
                <b>{me.data.company.name}</b>
                {me.data.company.cnpj ? ` · ${formatCnpj(me.data.company.cnpj)}` : ''}
              </span>
            )}
            {me.data.profile === 'customs_broker' && <span className="small muted">{t('clientsCount', { n: me.data.clients.length })}</span>}
          </div>
        </div>
        {current && QUERY_DEFS[current.key] && <QueryScreen key={current.key} queryKey={current.key} me={me.data} />}
        {current?.key === 'support' && <SupportScreen />}
        {current?.key === 'performance' && <PerformanceScreen />}
        {current?.key === 'occupancy' && <OccupancyScreen />}
        {current?.key === 'joints' && <JointsScreen me={me.data} />}
        {current?.key === 'freightHolds' && <FreightHoldsScreen me={me.data} />}
        {current?.key === 'railVoyages' && <RailVoyagesScreen me={me.data} />}
        {current?.key === 'railBooking' && <RailBookingScreen me={me.data} />}
        {current?.key === 'inspectors' && <InspectorsScreen me={me.data} />}
        {current?.key === 'links' && <LinksScreen me={me.data} onChange={() => void me.reload()} />}
      </section>
    </div>
  );
}

/** Relação de portos (UN/LOCODE) e de TRAs. */
function SupportScreen() {
  const t = useTranslations('external');
  const locale = useLocale();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const d = useLoader<{ ports: { code: string; name: string; country: string }[]; tras: { id: string; name: string; cnpj: string | null; status: string }[] }>(
    () => apiRequest(locale, `/external/support?q=${encodeURIComponent(dq)}`),
    [locale, dq],
  );
  return (
    <>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('search.support')} aria-label={t('search.support')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="ext-two">
        <div className="card table-wrap">
          <h3 className="ext-h3 pad">{t('support.ports')}</h3>
          <table className="table">
            <thead>
              <tr>
                <th>{t('support.code')}</th>
                <th>{t('support.port')}</th>
                <th>{t('support.country')}</th>
              </tr>
            </thead>
            <tbody>
              {d.data?.ports.map((p) => (
                <tr key={p.code}>
                  <td className="mono">{p.code}</td>
                  <td>{p.name}</td>
                  <td>{p.country}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card table-wrap">
          <h3 className="ext-h3 pad">{t('support.tras')}</h3>
          <table className="table">
            <thead>
              <tr>
                <th>{t('support.tra')}</th>
                <th>CNPJ</th>
                <th>{t('support.status')}</th>
              </tr>
            </thead>
            <tbody>
              {d.data?.tras.map((x) => (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td className="mono">{x.cnpj ? formatCnpj(x.cnpj) : '—'}</td>
                  <td>{t(`support.statuses.${x.status === 'active' ? 'active' : 'inactive'}`)}</td>
                </tr>
              ))}
              {d.data?.tras.length === 0 && (
                <tr>
                  <td colSpan={3} className="empty">
                    {t('support.noTras')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/** Painel de performance do importador/exportador. */
function PerformanceScreen() {
  const t = useTranslations('external');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const d = useLoader<PerformanceKpis>(() => apiRequest(locale, `/external/performance?from=${from}&to=${to}`), [locale, from, to]);
  const k = d.data;
  const max = Math.max(1, ...(k?.byDay ?? []).map((x) => Math.max(x.gateIn, x.out)));
  return (
    <>
      <div className="ext-filters">
        <label className="inline-field">
          <span>{t('filter.from')}</span>
          <input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label className="inline-field">
          <span>{t('filter.to')}</span>
          <input className="input" type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
      </div>
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      {k && (
        <>
          <div className="ext-kpis">
            {(
              [
                ['gateIn', fmt.number(k.gateIn)],
                ['presence', fmt.number(k.presence)],
                ['roadOut', fmt.number(k.roadOut)],
                ['avgDwell', k.avgDwellDays === null ? '—' : t('unit.days', { n: fmt.number(k.avgDwellDays, { maximumFractionDigits: 1 }) })],
                ['avgTurn', k.avgTurnMin === null ? '—' : `${fmt.number(k.avgTurnMin)} min`],
              ] as const
            ).map(([key, v]) => (
              <div key={key} className="card ext-kpi">
                <b>{v}</b>
                <span>{t(`kpi.${key}`)}</span>
              </div>
            ))}
          </div>
          <div className="card pad">
            <h3 className="ext-h3">{t('kpi.byDay')}</h3>
            <div className="ext-bars" role="img" aria-label={t('kpi.byDay')}>
              {k.byDay.map((x) => (
                <div key={x.day} className="ext-bars__col" title={`${fmt.dateTime(new Date(`${x.day}T12:00:00`), { dateStyle: 'short' })}: ${t('kpi.in')} ${x.gateIn} · ${t('kpi.out')} ${x.out}`}>
                  <span className="ext-bars__in" style={{ height: `${(x.gateIn / max) * 100}%` }} />
                  <span className="ext-bars__out" style={{ height: `${(x.out / max) * 100}%` }} />
                </div>
              ))}
            </div>
            <div className="ext-legend small">
              <span>
                <i className="ext-bars__in" /> {t('kpi.in')}
              </span>
              <span>
                <i className="ext-bars__out" /> {t('kpi.out')}
              </span>
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** Ocupação do recinto por área (pátio em TEU, armazém em paletes). */
function OccupancyScreen() {
  const t = useTranslations('external');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const d = useLoader<OccupancyArea[]>(() => apiRequest(locale, '/external/occupancy'), [locale]);
  return (
    <>
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('occupancy.area')}</th>
              <th>{t('occupancy.kind')}</th>
              <th className="num">{t('occupancy.used')}</th>
              <th className="num">{t('occupancy.capacity')}</th>
              <th style={{ width: '35%' }}>{t('occupancy.pct')}</th>
            </tr>
          </thead>
          <tbody>
            {d.data?.map((a) => {
              const pct = a.capacity ? Math.min(100, (a.used / a.capacity) * 100) : 0;
              return (
                <tr key={a.id}>
                  <td>
                    <b className="mono">{a.code}</b> {a.name}
                  </td>
                  <td>{t(`occupancy.kinds.${a.kind}`)}</td>
                  <td className="num">{fmt.number(a.used)}</td>
                  <td className="num">
                    {fmt.number(a.capacity)} {t(`occupancy.uom.${a.uom}`)}
                  </td>
                  <td>
                    <div className="ext-meter" aria-label={`${Math.round(pct)}%`}>
                      <span style={{ width: `${pct}%` }} className={pct >= 85 ? 'ext-meter--hi' : undefined} />
                    </div>
                    <span className="small muted">{fmt.number(pct / 100, { style: 'percent', maximumFractionDigits: 0 })}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Vínculos: o importador/exportador autoriza despachantes; o despachante vê quem o autorizou. */
function LinksScreen({ me, onChange }: { me: ExternalMe; onChange: () => void }) {
  const t = useTranslations('external');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [showAll, setShowAll] = useState(false);
  const list = useLoader<CompanyLink[]>(() => apiRequest(locale, `/external/links${showAll ? '?all=1' : ''}`), [locale, showAll]);
  const kind = me.profile === 'shipping_line' ? 'empty_carrier' : me.profile === 'bonded_terminal' ? 'tra_carrier' : 'customs_broker';
  const canGrant = me.canLinks && me.profile !== 'customs_broker' && me.profile !== 'staff';
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const targets = useLoader<{ id: string; name: string; cnpj: string | null }[]>(
    () => (canGrant && dq.length >= 2 ? apiRequest(locale, `/external/link-targets?kind=${kind}&q=${encodeURIComponent(dq)}`) : Promise.resolve([])),
    [locale, dq, canGrant, kind],
  );
  const [pick, setPick] = useState<{ id: string; name: string } | null>(null);
  const [until, setUntil] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const grant = async () => {
    if (!pick) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(locale, '/external/links', { method: 'POST', body: { kind, granteeId: pick.id, validUntil: until || null, notes } });
      setPick(null);
      setQ('');
      setUntil('');
      setNotes('');
      showToast(t('links.granted'));
      void list.reload();
      onChange();
    } catch (e) {
      const f = e instanceof ApiFailure ? Object.values(e.error.fields ?? {})[0] : undefined;
      setError(f ? tr(f) : e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (l: CompanyLink) => {
    if (!window.confirm(t('links.confirmRevoke', { name: l.grantee.name }))) return;
    await apiRequest(locale, `/external/links/${l.id}/revoke`, { method: 'POST' });
    showToast(t('links.revoked'));
    void list.reload();
    onChange();
  };

  return (
    <>
      {canGrant && (
        <div className="card pad ext-grant">
          <h3 className="ext-h3">{t(`links.grantTitle.${kind}`)}</h3>
          <p className="small muted">{t(`links.grantHint.${kind}`)}</p>
          <div className="ext-grant__row">
            <label className="field ext-grant__search">
              <span>{t('links.search')}</span>
              <input className="input" value={pick ? pick.name : q} onChange={(e) => (setPick(null), setQ(e.target.value))} placeholder={t('links.searchPlaceholder')} />
              {!pick && targets.data && targets.data.length > 0 && (
                <ul className="ncm-picker__list">
                  {targets.data.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="linklike" onClick={() => setPick({ id: c.id, name: c.name })}>
                        {c.name} {c.cnpj ? <span className="muted mono">· {formatCnpj(c.cnpj)}</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </label>
            <label className="field">
              <span>{t('links.until')}</span>
              <input className="input" type="date" value={until} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setUntil(e.target.value)} />
            </label>
            <label className="field ext-grant__notes">
              <span>{t('links.notes')}</span>
              <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <button type="button" className="btn btn-primary" disabled={!pick || busy} onClick={() => void grant()}>
              {t('links.grant')}
            </button>
          </div>
          {error && <div className="alert alert-error">{error}</div>}
        </div>
      )}
      <div className="ext-filters">
        <label className="check small">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
          {t('links.showRevoked')}
        </label>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('links.kind')}</th>
              <th>{t('links.grantor')}</th>
              <th>{t('links.grantee')}</th>
              <th>{t('links.period')}</th>
              <th>{t('links.notes')}</th>
              <th>{t('links.state')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data?.map((l) => (
              <tr key={l.id}>
                <td>{t(`links.kinds.${l.kind}`)}</td>
                <td>{l.grantor.name}</td>
                <td>{l.grantee.name}</td>
                <td className="small">
                  {fmt.dateTime(new Date(`${l.validFrom}T12:00:00`), { dateStyle: 'short' })} –{' '}
                  {l.validUntil ? fmt.dateTime(new Date(`${l.validUntil}T12:00:00`), { dateStyle: 'short' }) : t('links.noEnd')}
                </td>
                <td className="small">{l.notes ?? '—'}</td>
                <td>
                  <span className={l.active ? 'badge badge--active' : 'badge badge--suspended'}>{t(l.revokedAt ? 'links.states.revoked' : l.active ? 'links.states.active' : 'links.states.expired')}</span>
                </td>
                <td>
                  {canGrant && !l.revokedAt && l.grantor.id === me.company?.id && (
                    <button type="button" className="btn btn-small" onClick={() => void revoke(l)}>
                      {t('links.revoke')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  {t(me.profile === 'customs_broker' ? 'links.emptyBroker' : 'links.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

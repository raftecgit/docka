'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { DASH_PERIODS, type DashAlert, type DashPeriod, type DashboardData, type RefOption } from '@docka/shared';
import { Link } from '@/i18n/navigation';
import { apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import { hm } from '../slots/ztime';

/* cores: série "agendado" e "chegou" validadas (CVD); capacidade é marca neutra tracejada */
const PLANNED = '#5B9BD8';
const ARRIVED = '#0B5CAD';
const MIX: Record<string, string> = {
  completed: '#1E5B2C',
  onSite: '#0B5CAD',
  en_route: '#7FB0E3',
  confirmed: '#C9DDF2',
  pending: '#E79A4C',
  no_show: '#A8481A',
  cancelled: '#9AA3AF',
};
const LATE_MIN = 90;

export default function DashboardScreen({ defaultFacilityId }: { defaultFacilityId: string | null }) {
  const t = useTranslations('dashboard');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();

  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    if (!facilityId && facilities.data?.length) setFacilityId(facilities.data[0].id);
  }, [facilities.data, facilityId]);
  const [period, setPeriod] = useState<DashPeriod>('today');
  const dash = useLoader<DashboardData | null>(
    () => (facilityId ? apiRequest(locale, `/dashboard?facilityId=${facilityId}&period=${period}`) : Promise.resolve(null)),
    [locale, facilityId, period],
  );
  // tempo real: recarrega a cada minuto
  useEffect(() => {
    const h = setInterval(() => void dash.reload(), 60000);
    return () => clearInterval(h);
  });

  const [onlyLate, setOnlyLate] = useState(false);
  const [asTable, setAsTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);

  const d = dash.data;
  const tz = d?.timezone ?? 'America/Sao_Paulo';
  const k = d?.kpis;
  const num = (n: number) => fmt.number(n);
  const p1 = (n: number) => fmt.number(n, { maximumFractionDigits: 1 });
  const label = (key: string) =>
    d?.flowUnit === 'hour' ? t('flow.hour', { hour: key }) : fmt.dateTime(new Date(`${key}T12:00:00`), { day: '2-digit', month: '2-digit' });

  // indicadores (nota em verde quando bom, em laranja quando pede atenção)
  const kpis = k
    ? [
        { label: t('kpi.inTerminal'), value: num(k.inTerminal), note: t('kpi.preGate', { count: k.preGate }), tone: 'plain' },
        { label: period === 'today' ? t('kpi.scheduledToday') : t('kpi.scheduled'), value: num(k.scheduled), note: t('kpi.confirmed', { count: num(k.confirmed) }), tone: 'plain' },
        { label: t('kpi.served'), value: num(k.served), note: k.servedPct === null ? '—' : t('kpi.servedPct', { pct: p1(k.servedPct) }), tone: 'plain' },
        {
          label: t('kpi.turn'),
          value: k.avgTurnMin === null ? '—' : t('kpi.turnValue', { min: k.avgTurnMin }),
          note:
            k.avgTurnMin === null
              ? t('kpi.turnNone', { target: k.turnTargetMin })
              : k.avgTurnMin <= k.turnTargetMin
                ? t('kpi.turnBelow', { diff: k.turnTargetMin - k.avgTurnMin, target: k.turnTargetMin })
                : t('kpi.turnAbove', { diff: k.avgTurnMin - k.turnTargetMin, target: k.turnTargetMin }),
          tone: k.avgTurnMin === null ? 'plain' : k.avgTurnMin <= k.turnTargetMin ? 'good' : 'warn',
        },
        (() => {
          const diff = k.noShowPct !== null && k.noShowPrevPct !== null ? Math.round((k.noShowPct - k.noShowPrevPct) * 10) / 10 : null;
          return {
            label: t('kpi.noShow'),
            value: k.noShowPct === null ? '—' : `${p1(k.noShowPct)}%`,
            note: diff === null ? '—' : diff > 0 ? t('kpi.noShowUp', { diff: p1(diff) }) : diff < 0 ? t('kpi.noShowDown', { diff: p1(-diff) }) : t('kpi.noShowSame'),
            tone: diff === null || diff === 0 ? 'plain' : diff > 0 ? 'warn' : 'good',
          };
        })(),
        { label: t('kpi.occupancy'), value: k.occupancyPct === null ? '—' : `${Math.round(k.occupancyPct)}%`, note: t('kpi.fullSlots', { count: k.fullSlots }), tone: 'plain' },
      ]
    : [];

  const max = d ? Math.max(1, ...d.flow.map((b) => Math.max(b.planned, b.arrived, b.capacity))) : 1;
  const step = Math.max(1, Math.ceil(max / 4 / (max > 50 ? 10 : 1)) * (max > 50 ? 10 : 1));
  const top = step * 4;
  const ticks = [0, 1, 2, 3, 4].map((i) => i * step);
  const mixTotal = d ? d.statusMix.reduce((a, x) => a + x.count, 0) : 0;
  const trucks = d ? d.trucks.filter((x) => !onlyLate || x.dwellMin > LATE_MIN) : [];

  const alertText = (a: DashAlert) => {
    const v = { ...a.values };
    if (a.key === 'pendingRelease') v.types = String(v.types || '').split(',').filter(Boolean).map((h) => tAll(`appointments.holds.${h}`)).join(', ') || '—';
    return { title: t(`alerts.${a.key}.title`, v), text: t(`alerts.${a.key}.text`, v) };
  };

  return (
    <section className="content content--wide dash">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            <span className="date-label">{fmt.dateTime(new Date(), { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: tz })}</span>
            {d && ` · ${t('updated', { time: hm(d.generatedAt, tz) })} · ${t('live')}`}
          </p>
        </div>
        <div className="page-head__actions">
          <label className="inline-field">
            <span>{tAll('catalog.common.facility')}</span>
            <select className="input" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
              {facilities.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <div className="segmented" role="group" aria-label={t('title')}>
            {DASH_PERIODS.map((p) => (
              <button key={p} type="button" aria-pressed={period === p} className={period === p ? 'segmented__item segmented__item--on' : 'segmented__item'} onClick={() => setPeriod(p)}>
                {t(`periods.${p}`)}
              </button>
            ))}
          </div>
        </div>
      </div>
      {dash.error && <div className="alert alert-error">{tr(dash.error)}</div>}

      {d && (
        <>
          <div className="dash-kpis">
            {kpis.map((x) => (
              <div key={x.label} className="card kpi">
                <div className="muted small">{x.label}</div>
                <div className="kpi__value">{x.value}</div>
                <div className={`small kpi__note kpi__note--${x.tone}`}>{x.note}</div>
              </div>
            ))}
          </div>

          <div className="dash-layout">
            <div className="dash-main">
              {/* fluxo */}
              <div className="card dash-card">
                <div className="dash-card__head">
                  <strong>{d.flowUnit === 'hour' ? t('flow.titleHour') : t('flow.titleDay')}</strong>
                  <div className="dash-legend small">
                    <span><i style={{ background: PLANNED }} /> {t('flow.planned')}</span>
                    <span><i style={{ background: ARRIVED }} /> {t('flow.arrived')}</span>
                    <span><i className="dash-legend__cap" /> {t('flow.capacity')}</span>
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsTable(!asTable)}>
                      {asTable ? t('flow.chart') : t('flow.table')}
                    </button>
                  </div>
                </div>
                {d.flow.length === 0 && <p className="muted pad">{t('flow.empty')}</p>}
                {d.flow.length > 0 && !asTable && (
                  <div className="flow" onMouseLeave={() => setHover(null)}>
                    <div className="flow__axis" aria-hidden="true">
                      {[...ticks].reverse().map((v) => (
                        <span key={v}>{num(v)}</span>
                      ))}
                    </div>
                    <div className="flow__plot" role="img" aria-label={d.flowUnit === 'hour' ? t('flow.titleHour') : t('flow.titleDay')}>
                      {ticks.map((v) => (
                        <i key={v} className="flow__grid" style={{ bottom: `${(v / top) * 100}%` }} />
                      ))}
                      {d.flow.map((b, i) => (
                        <div key={b.key} className={`flow__col${hover === i ? ' flow__col--on' : ''}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0}>
                          <div className="flow__bars">
                            <i className="flow__bar" style={{ height: `${(b.planned / top) * 100}%`, background: PLANNED }} />
                            <i className="flow__bar" style={{ height: `${(b.arrived / top) * 100}%`, background: ARRIVED }} />
                          </div>
                          {b.capacity > 0 && <i className="flow__cap" style={{ bottom: `${(b.capacity / top) * 100}%` }} />}
                          <span className="flow__label">{label(b.key)}</span>
                          {hover === i && (
                            <span className="flow__tip" role="tooltip">
                              {t('flow.tip', { label: label(b.key), planned: num(b.planned), arrived: num(b.arrived), capacity: num(b.capacity) })}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {d.flow.length > 0 && asTable && (
                  <div className="table-wrap">
                    <table className="table table--compact">
                      <thead>
                        <tr>
                          <th>{t('flow.when')}</th>
                          <th className="num">{t('flow.planned')}</th>
                          <th className="num">{t('flow.arrived')}</th>
                          <th className="num">{t('flow.capacity')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.flow.map((b) => (
                          <tr key={b.key}>
                            <td>{label(b.key)}</td>
                            <td className="num">{num(b.planned)}</td>
                            <td className="num">{num(b.arrived)}</td>
                            <td className="num">{num(b.capacity)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* situação dos agendamentos */}
              <div className="card dash-card">
                <div className="dash-card__head">
                  <strong>{period === 'today' ? t('mix.titleToday') : t('mix.title')}</strong>
                  <Link href="/janelas/gate" className="small">
                    {t('mix.link')} →
                  </Link>
                </div>
                <div className="mix-bar" role="img" aria-label={d.statusMix.map((x) => `${t(`mix.${x.group}`)} ${x.count}`).join(', ')}>
                  {d.statusMix
                    .filter((x) => x.count > 0)
                    .map((x) => (
                      <i key={x.group} style={{ flex: x.count, background: MIX[x.group] }} title={`${t(`mix.${x.group}`)}: ${num(x.count)}`} />
                    ))}
                </div>
                <ul className="mix-legend">
                  {d.statusMix.map((x) => (
                    <li key={x.group}>
                      <i style={{ background: MIX[x.group] }} />
                      <span>{t(`mix.${x.group}`)}</span>
                      <strong>{num(x.count)}</strong>
                      <span className="muted small">{mixTotal ? `${Math.round((x.count / mixTotal) * 100)}%` : ''}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* caminhões no terminal */}
              <div className="card dash-card">
                <div className="dash-card__head">
                  <strong>{t('trucks.title')}</strong>
                  <label className="switch small">
                    <input type="checkbox" checked={onlyLate} onChange={(e) => setOnlyLate(e.target.checked)} />
                    <span>{t('trucks.onlyLate', { min: LATE_MIN })}</span>
                  </label>
                </div>
                {trucks.length === 0 ? (
                  <p className="muted pad">{t('trucks.empty')}</p>
                ) : (
                  <div className="table-wrap">
                    <table className="table table--compact">
                      <thead>
                        <tr>
                          <th>{t('trucks.plate')}</th>
                          <th>{t('trucks.company')}</th>
                          <th>{t('trucks.operation')}</th>
                          <th>{t('trucks.place')}</th>
                          <th>{t('trucks.inAt')}</th>
                          <th className="num">{t('trucks.dwell')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trucks.slice(0, 15).map((x) => (
                          <tr key={x.visitId}>
                            <td className="mono strong">{x.plate ?? '—'}</td>
                            <td>{x.company}</td>
                            <td>
                              {x.operation}
                              <div className="muted small mono">{x.reference}</div>
                            </td>
                            <td>{x.place ?? t('trucks.yard')}</td>
                            <td>{hm(x.gateInAt, tz)}</td>
                            <td className="num">
                              <span className={`dwell dwell--${x.dwellMin > d.dwellAlertMin ? 'bad' : x.dwellMin > 60 ? 'warn' : 'ok'}`}>{x.dwellMin} min</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {trucks.length > 15 && <p className="muted small pad">{t('trucks.more', { count: trucks.length - 15 })}</p>}
                  </div>
                )}
              </div>
            </div>

            <aside className="dash-side">
              <div className="card dash-card">
                <div className="dash-card__head">
                  <strong>{t('alerts.title')}</strong>
                </div>
                {d.alerts.length === 0 && <p className="muted small pad">{t('alerts.none')}</p>}
                <ul className="dash-alerts">
                  {d.alerts.map((a, i) => {
                    const x = alertText(a);
                    const body = (
                      <>
                        <strong>{x.title}</strong>
                        {x.text && <span>{x.text}</span>}
                      </>
                    );
                    return (
                      <li key={a.key + i} className={`dash-alert dash-alert--${a.level}`}>
                        {a.link ? <Link href={a.link}>{body}</Link> : body}
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className="card dash-card">
                <div className="dash-card__head">
                  <strong>{t('lanes.title')}</strong>
                </div>
                <ul className="dash-status">
                  {d.lanes.map((l) => (
                    <li key={l.id}>
                      <i className={`lane-dot lane-dot--${l.status === 'available' ? 'ok' : 'bad'}`} aria-hidden="true" />
                      <span>{l.name}</span>
                      <span className="muted small">
                        {l.status !== 'available'
                          ? t('lanes.down', { reason: l.statusReason ?? '—' })
                          : `${t(l.direction === 'in' ? 'lanes.in' : 'lanes.out', { count: l.passes })}${l.lastAt ? ` · ${t('lanes.last', { time: hm(l.lastAt, tz) })}` : ''}`}
                      </span>
                    </li>
                  ))}
                  <li>
                    <i className={`lane-dot lane-dot--${(d.preGate.avgWaitMin ?? 0) > 30 ? 'warn' : 'ok'}`} aria-hidden="true" />
                    <span>{t('lanes.preGate')}</span>
                    <span className="muted small">{t('lanes.preGateInfo', { count: d.preGate.count, wait: d.preGate.avgWaitMin ?? 0 })}</span>
                  </li>
                </ul>
              </div>

              <div className="card dash-card">
                <div className="dash-card__head">
                  <strong>{t('integrations.title')}</strong>
                </div>
                <ul className="dash-status">
                  {d.integrations.map((x) => (
                    <li key={x.name}>
                      <i className={`lane-dot lane-dot--${!x.active ? 'bad' : x.health === 'down' || x.health === 'error' ? 'bad' : x.health === 'degraded' ? 'warn' : 'ok'}`} aria-hidden="true" />
                      <span>{x.name}</span>
                      <span className="muted small">
                        {!x.active ? t('integrations.paused') : x.lastSuccessAt ? t('integrations.lastOk', { time: hm(x.lastSuccessAt, tz) }) : t('integrations.never')}
                      </span>
                    </li>
                  ))}
                  <li>
                    <i className={`lane-dot lane-dot--${d.notificationsPending > 50 ? 'warn' : 'ok'}`} aria-hidden="true" />
                    <span>{t('integrations.notifications')}</span>
                    <span className="muted small">{t('integrations.queued', { count: d.notificationsPending })}</span>
                  </li>
                </ul>
                {d.integrations.length === 0 && <p className="muted small pad-x">{t('integrations.none')}</p>}
              </div>

              <div className="card dash-card">
                <div className="dash-card__head">
                  <strong>{t('carriers.title')}</strong>
                </div>
                {d.carriers.length === 0 && <p className="muted small pad">{t('carriers.none')}</p>}
                <ul className="dash-carriers">
                  {d.carriers.map((c) => (
                    <li key={c.name} title={t('carriers.of', { punctual: c.punctual, total: c.total })}>
                      <span>{c.name}</span>
                      <span className="dash-carriers__bar" aria-hidden="true">
                        <i style={{ width: `${c.pct}%` }} />
                      </span>
                      <strong>{Math.round(c.pct)}%</strong>
                    </li>
                  ))}
                </ul>
                {d.carriers.length > 0 && <p className="muted small pad-x dash-hint">{t('carriers.hint')}</p>}
              </div>
            </aside>
          </div>
        </>
      )}
    </section>
  );
}

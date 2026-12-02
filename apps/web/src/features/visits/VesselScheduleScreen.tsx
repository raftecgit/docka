'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { VISIT_TABS, type BerthPlan as Plan, type RefOption, type VisitListItem, type VisitPage, type VisitTab } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import Pager from '@/components/registry/Pager';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import BerthPlan from './BerthPlan';
import VisitPanel, { type Options } from './VisitPanel';
import { dateInput, dayStart } from './time';

const SPANS = { week: 7, fortnight: 14, month: 30 } as const;

/** Situação do recebimento de exportação (lista): aberto até / abre em / encerrado. */
function useReceiving() {
  const t = useTranslations('visits.receiving');
  const fmt = useFormatter();
  const d = (iso: string) => fmt.dateTime(new Date(iso), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return (v: VisitListItem) => {
    const now = Date.now();
    if (!v.beginReceiveAt && !v.dryCutoffAt) return { tone: 'suspended', text: t('notSet') };
    if (v.isLocked || ['complete', 'departed', 'closed', 'canceled', 'archived'].includes(v.phase) || (v.dryCutoffAt && Date.parse(v.dryCutoffAt) < now))
      return { tone: 'suspended', text: v.dryCutoffAt ? t('closed', { date: d(v.dryCutoffAt) }) : t('notSet') };
    if (v.beginReceiveAt && Date.parse(v.beginReceiveAt) > now) return { tone: 'pending', text: t('notYet', { date: d(v.beginReceiveAt) }) };
    return { tone: 'active', text: v.dryCutoffAt ? t('open', { date: d(v.dryCutoffAt) }) : t('open', { date: '—' }) };
  };
}

export default function VesselScheduleScreen({ canManage, defaultFacilityId }: { canManage: boolean; defaultFacilityId: string | null }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const receiving = useReceiving();
  const [toast, showToast] = useToast();

  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    if (!facilityId && facilities.data?.length) setFacilityId(facilities.data[0].id);
  }, [facilities.data, facilityId]);

  const [view, setView] = useState<'list' | 'plan'>('plan');
  const [start, setStart] = useState(() => dateInput(dayStart(-1)));
  const [span, setSpan] = useState<keyof typeof SPANS>('week');
  const [tab, setTab] = useState<VisitTab>('active');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const from = useMemo(() => new Date(`${start}T00:00:00`), [start]);
  const to = useMemo(() => new Date(from.getTime() + SPANS[span] * 86400000), [from, span]);

  const list = useLoader<VisitPage | null>(
    () =>
      facilityId
        ? apiRequest(locale, `/vessel-visits?${new URLSearchParams({ facilityId, tab, q: dq, page: String(page), from: from.toISOString(), to: to.toISOString() })}`)
        : Promise.resolve(null),
    [locale, facilityId, tab, dq, page, from, to],
  );
  const plan = useLoader<Plan | null>(
    () =>
      facilityId && view === 'plan'
        ? apiRequest(locale, `/vessel-visits/berth-plan?${new URLSearchParams({ facilityId, from: from.toISOString(), to: to.toISOString() })}`)
        : Promise.resolve(null),
    [locale, facilityId, view, from, to],
  );

  // opções dos seletores do painel
  const vessels = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/vessels'), [locale]);
  const lines = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/companies?type=shipping_line'), [locale]);
  const services = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/shipping_services'), [locale]);
  const options: Options = { facilities: facilities.data ?? [], vessels: vessels.data ?? [], lines: lines.data ?? [], services: services.data ?? [] };

  const [panel, setPanel] = useState<{ id: string | null } | null>(null);
  const shift = (days: number) => setStart(dateInput(new Date(from.getTime() + days * 86400000)));
  const d = (iso: string | null) => (iso ? fmt.dateTime(new Date(iso), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
  const data = list.data;

  return (
    <section className="content content--wide">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{t('windows.title')}</div>
          <h1>{t('visits.title')}</h1>
          <p className="muted">{t('visits.subtitle')}</p>
        </div>
        {canManage && (
          <button type="button" className="btn btn-primary" disabled={!facilityId} onClick={() => setPanel({ id: null })}>
            + {t('visits.new')}
          </button>
        )}
      </div>

      <div className="card">
        <div className="toolbar">
          <label className="inline-field">
            <span>{t('catalog.common.facility')}</span>
            <select className="input" value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setPage(1); }}>
              {facilities.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <div className="segmented" role="tablist">
            {(['plan', 'list'] as const).map((v) => (
              <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? 'segmented__item segmented__item--on' : 'segmented__item'} onClick={() => setView(v)}>
                {t(`visits.views.${v}`)}
              </button>
            ))}
          </div>
          <div className="period">
            <button type="button" className="btn btn-small" aria-label="‹" onClick={() => shift(-SPANS[span] + 1)}>
              ‹
            </button>
            <input className="input input-date" type="date" value={start} aria-label={t('visits.from')} onChange={(e) => e.target.value && setStart(e.target.value)} />
            <button type="button" className="btn btn-small" aria-label="›" onClick={() => shift(SPANS[span] - 1)}>
              ›
            </button>
            <button type="button" className="btn btn-small" onClick={() => setStart(dateInput(dayStart(-1)))}>
              {t('visits.today')}
            </button>
            <select className="input input-small" value={span} aria-label={t('visits.period')} onChange={(e) => setSpan(e.target.value as keyof typeof SPANS)}>
              {Object.keys(SPANS).map((s) => (
                <option key={s} value={s}>
                  {t(`visits.periods.${s}`)}
                </option>
              ))}
            </select>
          </div>
          {view === 'list' && (
            <input type="search" className="input input-search toolbar__end" placeholder={t('visits.search')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          )}
        </div>

        {view === 'plan' && (
          <>
            {plan.error && <div className="alert alert-error">{tr(plan.error)}</div>}
            {plan.data && <BerthPlan plan={plan.data} from={from} days={SPANS[span]} selectedVisitId={panel?.id ?? null} onSelect={(id) => setPanel({ id })} />}
          </>
        )}

        {view === 'list' && (
          <>
            <div className="tabs" role="tablist">
              {VISIT_TABS.map((k) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tab tab--active' : 'tab'} onClick={() => { setTab(k); setPage(1); }}>
                  {t(`visits.tabs.${k}`)}
                  <span className="count">{data ? data.counts[k] : '–'}</span>
                </button>
              ))}
            </div>
            {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
            <div className="table-wrap">
              <table className="table" aria-busy={list.loading}>
                <thead>
                  <tr>
                    <th>{t('visits.columns.visit')}</th>
                    <th>{t('visits.columns.line')}</th>
                    <th>{t('visits.columns.voyage')}</th>
                    <th>{t('visits.columns.arrival')}</th>
                    <th>{t('visits.columns.departure')}</th>
                    <th>{t('visits.columns.quay')}</th>
                    <th>{t('visits.columns.receiving')}</th>
                    <th>{t('visits.columns.phase')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data?.items.map((v) => {
                    const rec = receiving(v);
                    return (
                      <tr key={v.id} className={v.id === panel?.id ? 'row row--selected' : 'row'} tabIndex={0} onClick={() => setPanel({ id: v.id })} onKeyDown={(e) => e.key === 'Enter' && setPanel({ id: v.id })}>
                        <td>
                          <div className="strong mono">
                            {v.isLocked && <span title={t('visits.locked')}>🔒 </span>}
                            {v.visitRef}
                          </div>
                          <div>{v.vesselName}</div>
                          {v.imoNumber && <div className="muted small">IMO {v.imoNumber}</div>}
                        </td>
                        <td className="small">
                          <div>{v.shippingLineName ?? '—'}</div>
                          <div className="muted">
                            {v.serviceCode ?? ''}
                            {v.lineCount > 1 && ` · ${t('visits.moreLines', { count: v.lineCount - 1 })}`}
                          </div>
                        </td>
                        <td className="mono small nowrap">
                          {v.voyageIn ?? '—'} / {v.voyageOut}
                        </td>
                        <td className="small nowrap">
                          {v.ata ? (
                            <>
                              <strong>{d(v.ata)}</strong> <span className="tag">{t('visits.actual')}</span>
                            </>
                          ) : (
                            <>
                              {d(v.eta)} <span className="tag tag--muted">{t('visits.estimated')}</span>
                            </>
                          )}
                        </td>
                        <td className="small nowrap">
                          {v.atd ? (
                            <>
                              <strong>{d(v.atd)}</strong> <span className="tag">{t('visits.actual')}</span>
                            </>
                          ) : (
                            <>
                              {d(v.etd)} <span className="tag tag--muted">{t('visits.estimated')}</span>
                            </>
                          )}
                        </td>
                        <td className="mono small">{v.quay ?? '—'}</td>
                        <td>
                          <span className={`badge badge--${rec.tone}`}>{rec.text}</span>
                        </td>
                        <td>
                          <span className={`badge phase phase--${v.phase}`}>{t(`visits.phases.${v.phase}`)}</span>
                        </td>
                      </tr>
                    );
                  })}
                  {data?.items.length === 0 && (
                    <tr>
                      <td colSpan={8} className="empty">
                        {t('common.noResults')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
          </>
        )}
      </div>

      {!panel && <p className="muted small hint-below">{t('visits.selectHint')}</p>}
      {panel && facilityId && (
        <VisitPanel
          key={panel.id ?? 'new'}
          visitId={panel.id}
          facilityId={facilityId}
          canManage={canManage}
          options={options}
          onToast={showToast}
          onClose={() => setPanel(null)}
          onSaved={(v) => {
            if (panel.id !== v.id) setPanel({ id: v.id });
            void list.reload();
            void plan.reload();
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

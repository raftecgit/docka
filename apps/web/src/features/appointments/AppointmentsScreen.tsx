'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { APPT_TABS, type AppointmentFormOptions, type AppointmentPage, type ApptTab, type RefOption } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import Pager from '@/components/registry/Pager';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import AppointmentPanel, { STATUS_TONE } from './AppointmentPanel';
import AppointmentForm from './AppointmentForm';
import { addDays, hm, todayIn } from '../slots/ztime';

const TZ = 'America/Sao_Paulo';

export default function AppointmentsScreen({
  canCreate,
  canCancel,
  defaultFacilityId,
  initial,
}: {
  canCreate: boolean;
  canCancel: boolean;
  defaultFacilityId: string | null;
  /** Abertura por link (ex.: do portal da transportadora): dia, busca e agendamento selecionado. */
  initial?: { date?: string; q?: string; id?: string };
}) {
  const t = useTranslations('appointments');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, showToast] = useToast();

  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    if (!facilityId && facilities.data?.length) setFacilityId(facilities.data[0].id);
  }, [facilities.data, facilityId]);
  const options = useLoader<AppointmentFormOptions | null>(
    () => (facilityId ? apiRequest(locale, `/appointments/options?facilityId=${facilityId}`) : Promise.resolve(null)),
    [locale, facilityId],
  );
  // fuso do terminal: os horários da tela são os do gate
  const tz = TZ;

  const [date, setDate] = useState(() => (initial?.date && /^\d{4}-\d{2}-\d{2}$/.test(initial.date) ? initial.date : todayIn(TZ)));
  const [tab, setTab] = useState<ApptTab>('all');
  const [q, setQ] = useState(initial?.q ?? '');
  const [op, setOp] = useState('');
  const [carrier, setCarrier] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const list = useLoader<AppointmentPage | null>(
    () =>
      facilityId
        ? apiRequest(locale, `/appointments?${new URLSearchParams({ facilityId, date, tab, q: dq, operationTypeId: op, companyId: carrier, page: String(page) })}`)
        : Promise.resolve(null),
    [locale, facilityId, date, tab, dq, op, carrier, page],
  );
  const [selected, setSelected] = useState<string | null>(initial?.id ?? null);
  const [form, setForm] = useState(false);
  useEffect(() => setPage(1), [date, tab, dq, op, carrier, facilityId]);

  const data = list.data;
  const own = options.data?.ownCompanyId ?? null;
  const dateLabel = fmt.dateTime(new Date(`${date}T12:00:00`), { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });

  return (
    <section className="content content--wide">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            <span className="date-label">{dateLabel}</span> · {t('count', { count: data?.counts.all ?? 0 })}
          </p>
        </div>
        <div className="page-head__actions">
          {canCreate && (
            <button type="button" className="btn btn-primary" disabled={!options.data?.operationTypes.length} onClick={() => setForm(true)}>
              + {t('new')}
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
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
          <div className="period">
            <button type="button" className="btn btn-small" aria-label={tAll('slots.prevDay')} onClick={() => setDate(addDays(date, -1))}>
              ‹
            </button>
            <input className="input input-date" type="date" value={date} aria-label={t('form.day')} onChange={(e) => e.target.value && setDate(e.target.value)} />
            <button type="button" className="btn btn-small" aria-label={tAll('slots.nextDay')} onClick={() => setDate(addDays(date, 1))}>
              ›
            </button>
            <button type="button" className="btn btn-small" disabled={date === todayIn(TZ)} onClick={() => setDate(todayIn(TZ))}>
              {tAll('slots.today')}
            </button>
          </div>
          <label className="inline-field">
            <span>{t('operation')}</span>
            <select className="input" value={op} onChange={(e) => setOp(e.target.value)}>
              <option value="">{t('allOps')}</option>
              {options.data?.operationTypes.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          {!own && (
            <label className="inline-field">
              <span>{t('carrier')}</span>
              <select className="input" value={carrier} onChange={(e) => setCarrier(e.target.value)}>
                <option value="">{t('allCarriers')}</option>
                {options.data?.carriers.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <input type="search" className="input input-search toolbar__end" placeholder={t('search')} aria-label={t('search')} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>

        <div className="status-tabs" role="tablist">
          {APPT_TABS.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(k)}>
              {t(`tabs.${k}`)} <span className="count">{data ? data.counts[k] : '–'}</span>
            </button>
          ))}
        </div>
        {list.error && <div className="alert alert-error">{tr(list.error)}</div>}

        <div className="appt-layout">
          <div className="table-wrap">
            <table className="table appt-table" aria-busy={list.loading}>
              <thead>
                <tr>
                  <th>{t('reference')}</th>
                  <th>{t('slot')}</th>
                  <th>{t('operation')}</th>
                  <th>{t('columns.carrierDriver')}</th>
                  <th>{t('plates')}</th>
                  <th>{t('unit')}</th>
                  <th>{t('release')}</th>
                  <th>{t('columns.status')}</th>
                </tr>
              </thead>
              <tbody>
                {data?.items.map((a) => (
                  <tr
                    key={a.id}
                    className={a.id === selected ? 'row row--selected' : 'row'}
                    tabIndex={0}
                    onClick={() => setSelected(a.id)}
                    onKeyDown={(e) => e.key === 'Enter' && setSelected(a.id)}
                  >
                    <td className="mono strong nowrap">
                      {a.reference}
                      {a.isPriority && <span title={t('detail.priority')}> ★</span>}
                    </td>
                    <td className="nowrap">
                      {hm(a.startsAt, tz)}–{hm(a.endsAt, tz, true)}
                    </td>
                    <td className="small">{a.operationTypeName}</td>
                    <td className="small">
                      <div>{a.companyName}</div>
                      <div className="muted">{a.driverName ?? '—'}</div>
                    </td>
                    <td className="mono small nowrap">
                      <div>{a.plate ?? '—'}</div>
                      {a.trailerPlate && <div className="muted">{a.trailerPlate}</div>}
                    </td>
                    <td className="small">
                      <div className="mono">{a.units ?? '—'}</div>
                      {a.docs && <div className="muted">{a.docs}</div>}
                    </td>
                    <td className="small">
                      {a.holds.length ? (
                        <span className="rel rel--held">{a.holds.map((h) => t(`holds.${h}`)).join(', ')}</span>
                      ) : (
                        <span className="rel">{t('released')}</span>
                      )}
                    </td>
                    <td>
                      <span className={`ap-status ap-status--${STATUS_TONE[a.status]}`}>{tAll(`slots.apptStatus.${a.status}`)}</span>
                    </td>
                  </tr>
                ))}
                {data?.items.length === 0 && (
                  <tr>
                    <td colSpan={8} className="empty">
                      {t('empty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {data && data.total > data.pageSize && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
          </div>

          {selected ? (
            <AppointmentPanel key={selected} id={selected} tz={tz} canCancel={canCancel} onChanged={() => void list.reload()} onToast={showToast} />
          ) : (
            <aside className="card appt-panel slot-panel--hint">
              <p className="muted">{t('detail.pick')}</p>
            </aside>
          )}
        </div>
      </div>

      {form && options.data && facilityId && (
        <AppointmentForm
          facilityId={facilityId}
          tz={tz}
          date={date >= todayIn(TZ) ? date : todayIn(TZ)}
          options={options.data}
          onClose={() => setForm(false)}
          onCreated={(a, msg) => {
            setForm(false);
            showToast(msg);
            setDate(new Date(a.startsAt).toLocaleDateString('en-CA', { timeZone: tz }));
            setTab('all');
            // mostra o novo na lista mesmo num dia cheio
            setQ(a.reference);
            setSelected(a.id);
            void list.reload();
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

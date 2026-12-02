'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { ExportBooking, ExportVesselCard, ExportVesselDetail, RefOption } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { hm } from '../slots/ztime';
import BookingDrawer from './BookingDrawer';

const PENDING_STATES = new Set(['partial', 'none', 'over']);

export default function VesselExportScreen({ defaultFacilityId, canManage }: { defaultFacilityId: string | null; canManage: boolean }) {
  const t = useTranslations('vesselExport');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();

  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    if (!facilityId && facilities.data?.length) setFacilityId(facilities.data[0].id);
  }, [facilities.data, facilityId]);

  const cards = useLoader<ExportVesselCard[]>(
    () => (facilityId ? apiRequest(locale, `/vessel-export?facilityId=${facilityId}`) : Promise.resolve([])),
    [locale, facilityId],
  );
  const [visitId, setVisitId] = useState<string | null>(null);
  useEffect(() => {
    const list = cards.data ?? [];
    if (!list.length) return;
    if (!visitId || !list.some((c) => c.visitId === visitId)) {
      // começa pelo navio com recebimento aberto e mais carga em booking
      const open = list.filter((c) => c.receiving === 'open').sort((a, b) => b.booked - a.booked);
      setVisitId((open[0] ?? list[0]).visitId);
    }
  }, [cards.data, visitId]);

  const detail = useLoader<ExportVesselDetail | null>(
    () => (visitId ? apiRequest(locale, `/vessel-export/${visitId}`) : Promise.resolve(null)),
    [locale, visitId],
  );
  const [pod, setPod] = useState<string | null>(null);
  const [onlyPending, setOnlyPending] = useState(false);
  const [open, setOpen] = useState<{ id: string | null } | null>(null);
  useEffect(() => setPod(null), [visitId]);

  const d = detail.data;
  const tz = d?.timezone ?? cards.data?.[0]?.timezone ?? 'America/Sao_Paulo';
  const num = (n: number) => fmt.number(n);
  const pct = (a: number, b: number) => (b > 0 ? `${fmt.number((a / b) * 100, { maximumFractionDigits: 0 })}%` : '—');
  const when = (iso: string | null) =>
    iso ? fmt.dateTime(new Date(iso), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz }) : '—';
  const portName = (code: string) => {
    const p = d?.portNames.find((x) => x.code === code);
    return p ? (p.names[locale] ?? p.names._ ?? code) : code;
  };

  /** Prazo do cartão: abre em, fecha em (destaque nas últimas 24 h) ou encerrado. */
  const deadline = (c: ExportVesselCard) => {
    if (c.receiving === 'closed') return { text: t('deadline.closed'), tone: 'muted' };
    if (c.receiving === 'notOpen') return { text: c.beginReceiveAt ? t('deadline.opens', { when: when(c.beginReceiveAt) }) : t('deadline.noOpening'), tone: 'muted' };
    if (!c.dryCutoffAt) return { text: t('deadline.noCutoff'), tone: 'muted' };
    const hours = (new Date(c.dryCutoffAt).getTime() - Date.now()) / 3600000;
    return {
      text: hours < 24 ? t('deadline.closesIn', { hours: Math.max(0, Math.round(hours)), when: when(c.dryCutoffAt) }) : t('deadline.closes', { when: when(c.dryCutoffAt) }),
      tone: hours < 24 ? 'warn' : 'plain',
    };
  };

  const bookings = useMemo(
    () => (d?.bookings ?? []).filter((b) => (!pod || b.pods.includes(pod)) && (!onlyPending || PENDING_STATES.has(b.state))),
    [d, pod, onlyPending],
  );
  const totals = useMemo(() => {
    const rows = d?.ports ?? [];
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0);
    return { booked: sum((r) => r.booked), received: sum((r) => r.received), missing: sum((r) => r.missing), scheduled: sum((r) => r.scheduled) };
  }, [d]);

  const kpis = d
    ? [
        { key: 'booked', value: num(d.kpis.booked), note: t('kpi.bookedNote', { teu: num(d.kpis.bookedTeu), count: d.kpis.bookings }), tone: 'plain' },
        { key: 'received', value: num(d.kpis.received), note: t('kpi.receivedNote', { pct: pct(d.kpis.received, d.kpis.booked), teu: num(d.kpis.receivedTeu) }), tone: 'plain' },
        { key: 'missing', value: num(d.kpis.missing), note: t('kpi.teu', { teu: num(d.kpis.missingTeu) }), tone: 'plain' },
        { key: 'scheduled', value: num(d.kpis.scheduled), note: t('kpi.scheduledNote'), tone: 'plain' },
        { key: 'unscheduled', value: num(d.kpis.unscheduled), note: t('kpi.unscheduledNote'), tone: d.kpis.unscheduled > 0 ? 'warn' : 'good' },
        { key: 'over', value: num(d.kpis.over), note: t('kpi.overNote'), tone: d.kpis.over > 0 ? 'warn' : 'good' },
      ]
    : [];

  /** Planilha (CSV com ;) dos bookings visíveis. */
  const exportCsv = () => {
    if (!d) return;
    const head = ['booking', 'line', 'shipper', 'pod', 'type', 'booked', 'received', 'missing', 'scheduled', 'over', 'state', 'source'].map((k) => t(`csv.${k}`));
    const esc = (v: string | number | null) => {
      const s = v === null ? '' : String(v);
      return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = bookings.map((b) => [
      b.bookingNumber, b.lineName, b.shipperName, b.pods.join(' '), b.lines.map((l) => `${l.quantity}×${l.isoType ?? l.group}`).join(' '),
      b.booked, b.received, b.missing, b.scheduled, b.over, t(`state.${b.state}`), t(`source.${b.source}`),
    ]);
    const csv = '﻿' + [head, ...rows].map((r) => r.map(esc).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `bookings-${d.visitRef}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const after = (msg: string) => {
    setToast(msg);
    void detail.reload();
    void cards.reload();
  };

  return (
    <section className="content content--wide vx">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            {t('subtitle')}
            {d && ` · ${t('updated', { time: hm(new Date().toISOString(), tz) })}`}
          </p>
        </div>
        <div className="page-head__actions">
          <label className="inline-field">
            <span>{tAll('catalog.common.facility')}</span>
            <select className="input" value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setVisitId(null); }}>
              {facilities.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" disabled={!d} onClick={exportCsv}>
            {t('export')}
          </button>
          {canManage && (
            <button type="button" className="btn btn-primary" disabled={!d} onClick={() => setOpen({ id: null })}>
              + {t('new')}
            </button>
          )}
        </div>
      </div>
      {(cards.error || detail.error) && <div className="alert alert-error">{tr((cards.error ?? detail.error)!)}</div>}

      {cards.data && cards.data.length === 0 && <div className="card pad muted">{t('noVessels')}</div>}

      {/* navios */}
      <div className="vx-cards" role="list">
        {(cards.data ?? []).map((c) => {
          const dl = deadline(c);
          const on = c.visitId === visitId;
          return (
            <button key={c.visitId} type="button" role="listitem" className={`card vx-card${on ? ' vx-card--on' : ''}`} aria-pressed={on} onClick={() => setVisitId(c.visitId)}>
              <div className="vx-card__name">{c.vesselName}</div>
              <div className="muted small">
                {t('voyage', { voyage: c.voyage ?? '—' })} · <span className="mono">{c.visitRef}</span>
              </div>
              <div className="muted small">
                {c.lineName ?? '—'} · ETA {when(c.eta)}
              </div>
              <div className="vx-bar" aria-hidden="true">
                <i style={{ width: c.booked ? `${Math.min(100, (c.received / c.booked) * 100)}%` : 0 }} />
              </div>
              <div className="small">{t('cardProgress', { received: num(c.received), booked: num(c.booked), pct: pct(c.received, c.booked) })}</div>
              <div className={`small vx-deadline vx-deadline--${dl.tone}`}>{dl.text}</div>
            </button>
          );
        })}
      </div>

      {d && (
        <>
          {/* navio selecionado */}
          <div className="card vx-sel">
            <div>
              <div className="muted small">{t('selected')}</div>
              <strong>
                {d.vesselName} / {d.voyage ?? '—'}
              </strong>
              <div className="muted small">
                {[d.lineName, d.serviceCode && t('service', { code: d.serviceCode }), d.quay && t('berth', { quay: d.quay })].filter(Boolean).join(' · ')}
              </div>
            </div>
            <dl className="vx-dates">
              <div>
                <dt>{t('dates.etaEtb')}</dt>
                <dd>
                  {when(d.eta)} / {when(d.etb)}
                </dd>
              </div>
              <div>
                <dt>{t('dates.open')}</dt>
                <dd>{when(d.beginReceiveAt)}</dd>
              </div>
              <div>
                <dt>{t('dates.cutoff')}</dt>
                <dd>{when(d.dryCutoffAt)}</dd>
              </div>
              <div>
                <dt>{t('dates.vgm')}</dt>
                <dd>
                  {when(d.vgmCutoffAt)} / {when(d.docCutoffAt)}
                </dd>
              </div>
            </dl>
          </div>

          <div className="vx-kpis">
            {kpis.map((x) => (
              <div key={x.key} className="card kpi">
                <div className="muted small">{t(`kpi.${x.key}`)}</div>
                <div className="kpi__value">{x.value}</div>
                <div className={`small kpi__note kpi__note--${x.tone}`}>{x.note}</div>
              </div>
            ))}
          </div>

          <div className="vx-layout">
            {/* porto × tipo */}
            <div className="card dash-card">
              <div className="dash-card__head">
                <div>
                  <strong>{t('matrix.title')}</strong>
                  <div className="muted small">{t('matrix.hint')}</div>
                </div>
              </div>
              {d.ports.length === 0 ? (
                <p className="muted pad">{t('matrix.empty')}</p>
              ) : (
                <div className="table-wrap">
                  <table className="table table--compact vx-matrix">
                    <thead>
                      <tr>
                        <th>{t('matrix.pod')}</th>
                        {d.groups.map((g) => (
                          <th key={g} className="num">
                            {g === 'OTHER' ? t('matrix.other') : g}
                          </th>
                        ))}
                        <th className="num">{t('matrix.booked')}</th>
                        <th className="num">{t('matrix.received')}</th>
                        <th className="num">{t('matrix.missing')}</th>
                        <th className="num">{t('matrix.scheduled')}</th>
                        <th>{t('matrix.pct')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.ports.map((p) => (
                        <tr
                          key={p.pod}
                          className={`vx-row${pod === p.pod ? ' vx-row--on' : ''}`}
                          tabIndex={0}
                          aria-selected={pod === p.pod}
                          onClick={() => setPod(pod === p.pod ? null : p.pod)}
                          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setPod(pod === p.pod ? null : p.pod))}
                        >
                          <td>
                            <strong>{portName(p.pod)}</strong> <span className="muted small mono">{p.pod}</span>
                          </td>
                          {d.groups.map((g) => {
                            const c = p.cells[g];
                            return (
                              <td key={g} className={`num${c && c.received > c.booked ? ' vx-over' : ''}`}>
                                {c ? `${num(c.received)} / ${num(c.booked)}` : <span className="muted">—</span>}
                              </td>
                            );
                          })}
                          <td className="num">{num(p.booked)}</td>
                          <td className="num">{num(p.received)}</td>
                          <td className="num">{num(p.missing)}</td>
                          <td className="num">{num(p.scheduled)}</td>
                          <td>
                            <span className="vx-pct">
                              <i style={{ width: p.booked ? `${Math.min(100, (p.received / p.booked) * 100)}%` : 0 }} />
                            </span>
                            <span className="small">{pct(p.received, p.booked)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th>{t('matrix.total')}</th>
                        {d.groups.map((g) => {
                          const b = d.ports.reduce((a, p) => a + (p.cells[g]?.booked ?? 0), 0);
                          const r = d.ports.reduce((a, p) => a + (p.cells[g]?.received ?? 0), 0);
                          return (
                            <th key={g} className="num">
                              {num(r)} / {num(b)}
                            </th>
                          );
                        })}
                        <th className="num">{num(totals.booked)}</th>
                        <th className="num">{num(totals.received)}</th>
                        <th className="num">{num(totals.missing)}</th>
                        <th className="num">{num(totals.scheduled)}</th>
                        <th className="small">{pct(totals.received, totals.booked)}</th>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>

            {/* EDI */}
            <aside className="card dash-card">
              <div className="dash-card__head">
                <div>
                  <strong>{t('edi.title')}</strong>
                  <div className="muted small">{t('edi.hint')}</div>
                </div>
              </div>
              {d.edi.length === 0 ? (
                <p className="muted small pad">{t('edi.empty')}</p>
              ) : (
                <ul className="vx-edi">
                  {d.edi.map((e, i) => (
                    <li key={i}>
                      <span className={`badge badge--edi-${e.result}`} title={t(`edi.results.${e.result}`)}>{t(`edi.actions.${e.action}`)}</span>
                      <span>
                        {e.bookingNumber ?? '—'}
                        {e.summary && <span className="muted small"> · {e.summary}</span>}
                      </span>
                      <span className="muted small">{when(e.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </aside>
          </div>

          {/* bookings */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <strong>
                {t('list.title')} · {pod ? `${portName(pod)} (${pod})` : t('list.allPorts')}
              </strong>
              <div className="vx-filters">
                {pod && (
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setPod(null)}>
                    {t('list.clearPort')} ✕
                  </button>
                )}
                <label className="switch small">
                  <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
                  <span>{t('list.onlyPending')}</span>
                </label>
              </div>
            </div>
            {bookings.length === 0 ? (
              <p className="muted pad">{t('list.empty')}</p>
            ) : (
              <div className="table-wrap">
                <table className="table table--compact vx-bookings">
                  <thead>
                    <tr>
                      <th>{t('list.booking')}</th>
                      <th>{t('list.shipper')}</th>
                      <th>{t('list.pod')}</th>
                      <th>{t('list.type')}</th>
                      <th className="num">{t('matrix.booked')}</th>
                      <th className="num">{t('matrix.received')}</th>
                      <th className="num">{t('matrix.missing')}</th>
                      <th className="num">{t('matrix.scheduled')}</th>
                      <th>{t('list.source')}</th>
                      <th>{t('list.state')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookings.map((b: ExportBooking) => (
                      <tr key={b.id} className="row-link" tabIndex={0} onClick={() => setOpen({ id: b.id })} onKeyDown={(e) => e.key === 'Enter' && setOpen({ id: b.id })}>
                        <td>
                          <span className="mono strong">{b.bookingNumber}</span>
                          <div className="muted small">{b.lineName}</div>
                        </td>
                        <td>{b.shipperName ?? '—'}</td>
                        <td>{b.pods.map(portName).join(', ') || '—'}</td>
                        <td className="mono small">{b.lines.map((l) => `${l.quantity}×${l.isoType ?? l.group}`).join(' ')}</td>
                        <td className="num">{num(b.booked)}</td>
                        <td className="num">{num(b.received)}</td>
                        <td className="num">{num(b.missing)}</td>
                        <td className="num">{num(b.scheduled)}</td>
                        <td className="small">
                          {t(`source.${b.source}`)}
                          {b.lastEdiAt && <div className="muted">{when(b.lastEdiAt)}</div>}
                        </td>
                        <td>
                          <span className={`badge badge--bk-${b.state}`}>{b.state === 'over' ? t('state.overBy', { count: b.over }) : t(`state.${b.state}`)}</span>
                          {b.overrideCutoff && <div className="muted small">{t('list.override')}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {open && d && (
        <BookingDrawer
          id={open.id}
          vessel={d}
          vessels={cards.data ?? []}
          canManage={canManage}
          portName={portName}
          when={when}
          onClose={() => setOpen(null)}
          onSaved={(msg, id) => {
            after(msg);
            setOpen(id ? { id } : null);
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

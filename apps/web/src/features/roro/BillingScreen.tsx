'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { CHARGE_DOCS, type ChargeLot, type ChargeLotDetail, type ChargeTotals, type ClosureDetail, type ClosureRow, type RoroFacility } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import { useDt } from './ServicesScreen';
import { Field, Vin, useApiErrors } from './ui';

const ymd = (s: string | null) => (s ? s.split('-').reverse().join('/') : '—');

/** Totais do lote ou do fechamento em uma linha: handling, excedente, PDI e serviços. */
function Totals({ s }: { s: ChargeTotals }) {
  const t = useTranslations('roro');
  const fmt = useFormatter();
  const parts = [
    s.handlingDischarge > 0 && `${t('billing.short.discharge')} ${fmt.number(s.handlingDischarge)}`,
    s.handlingLoad > 0 && `${t('billing.short.load')} ${fmt.number(s.handlingLoad)}`,
    s.excessDays > 0 && t('billing.excessN', { n: s.excessDays }),
    s.pdi > 0 && `PDI ${fmt.number(s.pdi)}`,
    ...Object.entries(s.services).map(([k, q]) => `${t(`services.steps.${k}`)} ${fmt.number(q)}`),
  ].filter(Boolean);
  return <span className="small">{parts.length ? parts.join(' · ') : <span className="muted">{t('billing.nothingPending')}</span>}</span>;
}

/** Apuração de quantidades: lotes com o que falta fechar e os fechamentos entregues ao billing. */
export default function BillingScreen({ facility }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const dt = useDt();
  const [toast, showToast] = useToast();
  const [view, setView] = useState<'lots' | 'closures'>('lots');
  const [f, setF] = useState({ asOf: '', flow: '', q: '' });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const qs = new URLSearchParams(Object.entries({ facilityId: facility.id, ...f }).filter(([, v]) => v !== '') as [string, string][]);
  const lots = useLoader<{ asOf: string; lots: ChargeLot[] }>(() => apiRequest(locale, `/roro/billing/lots?${qs}`), [locale, qs.toString()]);
  const closures = useLoader<ClosureRow[]>(
    () => apiRequest(locale, `/roro/billing/closures?facilityId=${facility.id}&status=${status}${f.q ? `&q=${encodeURIComponent(f.q)}` : ''}`),
    [locale, facility.id, status, f.q],
  );
  const [lot, setLot] = useState<string | null>(null);
  const [closure, setClosure] = useState<string | null>(null);
  const [onlyPending, setOnlyPending] = useState(true);
  const reload = (m?: string) => {
    if (m) showToast(m);
    void lots.reload();
    void closures.reload();
  };
  const shown = (lots.data?.lots ?? []).filter((l) => !onlyPending || l.pending.units > 0);
  return (
    <>
      <div className="ext-filters">
        <div className="roro-chips" role="tablist">
          {(['lots', 'closures'] as const).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} className={`roro-toggle${view === v ? ' roro-toggle--on' : ''}`} onClick={() => setView(v)}>
              {t(`billing.views.${v}`)}
            </button>
          ))}
        </div>
        <form
          className="inline-field"
          onSubmit={(e) => {
            e.preventDefault();
            setF((x) => ({ ...x, q: q.trim() }));
          }}
        >
          <input className="input" placeholder={t('billing.search')} aria-label={t('billing.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="submit" className="btn">
            {t('find.button')}
          </button>
        </form>
        {view === 'lots' ? (
          <>
            <label className="inline-field">
              <span>{t('billing.asOf')}</span>
              <input type="date" className="input" value={f.asOf || lots.data?.asOf || ''} max={lots.data?.asOf} onChange={(e) => setF((x) => ({ ...x, asOf: e.target.value }))} />
            </label>
            <label className="inline-field">
              <span>{t('fields.flow')}</span>
              <select className="input" value={f.flow} onChange={(e) => setF((x) => ({ ...x, flow: e.target.value }))}>
                <option value="">{t('services.allKinds')}</option>
                {['import', 'export', 'transshipment'].map((x) => (
                  <option key={x} value={x}>
                    {t(`flows.${x}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-field">
              <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
              <span>{t('billing.onlyPending')}</span>
            </label>
          </>
        ) : (
          <label className="inline-field">
            <span>{t('services.status')}</span>
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
              {['all', 'closed', 'billed', 'cancelled'].map((s) => (
                <option key={s} value={s}>
                  {s === 'all' ? t('services.filter.all') : t(`billing.statuses.${s}`)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {view === 'lots' && <p className="small muted">{t('billing.rule')}</p>}
      {(lots.error || closures.error) && <div className="alert alert-error">{tr((lots.error ?? closures.error)!)}</div>}

      {view === 'lots' && (
        <div className="card table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('fields.blBooking')}</th>
                <th>{t('billing.payer')}</th>
                <th>{t('fields.vessel')}</th>
                <th>{t('billing.vehicles')}</th>
                <th>{t('billing.pending')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((l) => (
                <tr key={l.key} className="row-link" onClick={() => setLot(l.key)}>
                  <td>
                    <button type="button" className="link-btn mono" onClick={() => setLot(l.key)}>
                      {l.bl ?? t('billing.noBl')}
                    </button>
                    <div className="muted small">{t(`flows.${l.flow}`)}</div>
                  </td>
                  <td>
                    {l.payer ?? <span className="roro-bad">{t('billing.noPayer')}</span>}
                    {l.payerCnpj && <div className="muted small mono">{l.payerCnpj}</div>}
                  </td>
                  <td className="small">{l.vessel ?? '—'}</td>
                  <td className="small">
                    {t('billing.vehiclesOf', { n: l.vehicles, yard: l.inYard })}
                    {l.freeDays != null && <div className="muted">{t('billing.freeDaysN', { n: l.freeDays })}</div>}
                  </td>
                  <td>
                    <Totals s={l.pending} />
                    {l.pending.units > 0 && <div className="muted small">{t('billing.unitsPending', { n: l.pending.units })}</div>}
                  </td>
                </tr>
              ))}
              {lots.data && shown.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    {t('billing.emptyLots')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {view === 'closures' && (
        <div className="card table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('billing.closure')}</th>
                <th>{t('fields.blBooking')}</th>
                <th>{t('billing.payer')}</th>
                <th>{t('billing.asOf')}</th>
                <th>{t('billing.quantities')}</th>
                <th>{t('services.status')}</th>
              </tr>
            </thead>
            <tbody>
              {closures.data?.map((c) => (
                <tr key={c.id} className="row-link" onClick={() => setClosure(c.id)}>
                  <td>
                    <button type="button" className="link-btn mono" onClick={() => setClosure(c.id)}>
                      {c.number}
                    </button>
                    <div className="muted small">{dt(c.createdAt)}</div>
                  </td>
                  <td>
                    <span className="mono">{c.bl ?? t('billing.noBl')}</span>
                    <div className="muted small">{t(`flows.${c.flow}`)}</div>
                  </td>
                  <td className="small">{c.payer ?? '—'}</td>
                  <td className="small">{ymd(c.asOf)}</td>
                  <td>
                    <Totals s={c.summary} />
                    <div className="muted small">{t('billing.unitsN', { n: fmt.number(c.units) })}</div>
                  </td>
                  <td>
                    <span className={`badge roro-closure roro-closure--${c.status}`}>{t(`billing.statuses.${c.status}`)}</span>
                    {c.billingRef && <div className="muted small mono">{c.billingRef}</div>}
                  </td>
                </tr>
              ))}
              {closures.data?.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">
                    {t('billing.emptyClosures')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {lot && (
        <LotDrawer
          facilityId={facility.id}
          lotKey={lot}
          asOf={f.asOf || null}
          onClose={() => setLot(null)}
          onClosed={(c) => {
            setLot(null);
            reload(t('billing.toast.closed', { number: c.number }));
            setView('closures');
            setClosure(c.id);
          }}
        />
      )}
      {closure && <ClosureDrawer id={closure} onClose={() => setClosure(null)} onChanged={(m) => reload(m)} />}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function LotDrawer({ facilityId, lotKey, asOf, onClose, onClosed }: { facilityId: string; lotKey: string; asOf: string | null; onClose: () => void; onClosed: (c: ClosureDetail) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const err = useApiErrors();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const d = useLoader<ChargeLotDetail>(
    () => apiRequest(locale, `/roro/billing/lot?facilityId=${facilityId}&key=${encodeURIComponent(lotKey)}${asOf ? `&asOf=${asOf}` : ''}`),
    [locale, facilityId, lotKey, asOf],
  );
  const l = d.data;
  const close = async () => {
    setBusy(true);
    err.clear();
    try {
      onClosed(await apiRequest<ClosureDetail>(locale, '/roro/billing/closures', { method: 'POST', body: { facilityId, key: lotKey, asOf: l?.asOf } }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const line = (k: string, code: string | null) => (k === 'service' ? t(`services.steps.${code}`) : t(`billing.kinds.${k}`));
  return (
    <Drawer
      title={l ? (l.bl ?? t('billing.noBl')) : '…'}
      sub={l ? `${t(`flows.${l.flow}`)} · ${l.payer ?? t('billing.noPayer')}${l.vessel ? ` · ${l.vessel}` : ''}` : undefined}
      onClose={onClose}
      closeLabel={t('cancel')}
    >
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      {l && (
        <div className="roro-svc-detail">
          <div className="card pad roro-panel">
            <div className="small">{t('billing.asOfLine', { date: ymd(l.asOf) })}</div>
            <Totals s={l.pending} />
          </div>
          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>VIN</th>
                  <th>{t('billing.stay')}</th>
                  <th>{t('billing.days')}</th>
                  <th>{t('billing.toClose')}</th>
                </tr>
              </thead>
              <tbody>
                {l.rows.map((r) => (
                  <tr key={r.vehicleId}>
                    <td>
                      <Vin vin={r.vin} />
                      <div className="muted small">{[r.make, r.model].filter(Boolean).join(' ')}</div>
                    </td>
                    <td className="small">
                      {ymd(r.arrivedOn)} → {r.departedOn ? ymd(r.departedOn) : t('billing.inYard')}
                    </td>
                    <td className="small">
                      {t('billing.daysLine', { days: r.days, free: r.freeDays, excess: r.excess })}
                      {r.billedExcess > 0 && <div className="muted">{t('billing.billedBefore', { n: r.billedExcess })}</div>}
                    </td>
                    <td className="small">{r.lines.length ? r.lines.map((x) => `${line(x.kind, x.code)}${x.qty !== 1 ? ` × ${x.qty}` : ''}`).join(', ') : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {err.general && <div className="alert alert-error">{err.general}</div>}
          {err.fields.asOf && <div className="alert alert-error">{err.fields.asOf}</div>}
          {l.pending.units > 0 &&
            (confirm ? (
              <div className="card pad roro-panel roro-review">
                <p className="small">{t('billing.confirmText', { n: l.pending.units, date: ymd(l.asOf) })}</p>
                <div className="roro-actions">
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void close()}>
                    {t('billing.confirmClose')}
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirm(false)}>
                    {t('cancel')}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setConfirm(true)} disabled={!l.payer}>
                {t('billing.close', { date: ymd(l.asOf) })}
              </button>
            ))}
          {!l.payer && <p className="small roro-bad">{t('billing.noPayerHint')}</p>}
        </div>
      )}
    </Drawer>
  );
}

function ClosureDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (m: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const dt = useDt();
  const err = useApiErrors();
  const d = useLoader<ClosureDetail>(() => apiRequest(locale, `/roro/billing/closures/${id}`), [locale, id]);
  const [c, setC] = useState<ClosureDetail | null>(null);
  const [panel, setPanel] = useState<null | 'billed' | 'cancel'>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (d.data) setC(d.data);
  }, [d.data]);
  const act = async (path: string, body: unknown, msg: string) => {
    setBusy(true);
    err.clear();
    try {
      setC(await apiRequest<ClosureDetail>(locale, `/roro/billing/closures/${id}/${path}`, { method: 'POST', body }));
      setPanel(null);
      setText('');
      onChanged(msg);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer title={c ? c.number : '…'} sub={c ? `${c.bl ?? t('billing.noBl')} · ${c.payer ?? ''}` : undefined} onClose={onClose} closeLabel={t('cancel')}>
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      {c && (
        <div className="roro-svc-detail">
          <div className="roro-insp__status">
            <span className={`badge roro-closure roro-closure--${c.status}`}>{t(`billing.statuses.${c.status}`)}</span>
            <span className="small muted">
              {[
                `${t('billing.asOf')}: ${ymd(c.asOf)}`,
                t('billing.unitsN', { n: fmt.number(c.units) }),
                c.createdBy && t('billing.closedBy', { name: c.createdBy, date: dt(c.createdAt) }),
                c.billedAt && t('billing.billedLine', { ref: c.billingRef ?? '', date: dt(c.billedAt), via: t(`billing.via.${c.billedVia}`) }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          {c.cancelReason && <div className="alert alert-info">{t('services.cancelledBecause', { reason: c.cancelReason })}</div>}
          <div className="card pad roro-panel">
            <Totals s={c.summary} />
            <div className="small muted">{c.fileWrittenAt ? t('billing.fileWritten', { date: dt(c.fileWrittenAt) }) : t('billing.fileMissing')}</div>
          </div>
          <div className="roro-docs">
            {CHARGE_DOCS.map((k) => (
              <div key={k} className="roro-docs__row">
                <span className="small">{t(`billing.docs.${k}`)}</span>
                <a className="btn btn-small" href={`/api/roro/billing/closures/${c.id}/doc?type=${k}&format=pdf`} target="_blank" rel="noreferrer">
                  PDF
                </a>
                <a className="btn btn-small" href={`/api/roro/billing/closures/${c.id}/doc?type=${k}&format=xlsx`}>
                  XLS
                </a>
              </div>
            ))}
          </div>
          {c.status === 'closed' && (
            <div className="roro-actions">
              <button type="button" className="btn btn-primary" onClick={() => setPanel(panel === 'billed' ? null : 'billed')}>
                {t('billing.markBilled')}
              </button>
              <button type="button" className="btn" onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')}>
                {t('billing.cancel')}
              </button>
            </div>
          )}
          {panel && (
            <div className="card pad roro-panel">
              <Field label={t(panel === 'billed' ? 'billing.billingRef' : 'services.cancelReason')} error={err.fields.billingRef ?? err.fields.reason} hint={panel === 'cancel' ? t('billing.cancelHint') : undefined}>
                <input className="input" maxLength={panel === 'billed' ? 60 : 300} value={text} onChange={(e) => setText(e.target.value)} />
              </Field>
              <button
                type="button"
                className={`btn ${panel === 'cancel' ? 'btn-danger' : 'btn-primary'}`}
                disabled={busy}
                onClick={() =>
                  void (panel === 'billed' ? act('billed', { billingRef: text }, t('billing.toast.billed')) : act('cancel', { reason: text }, t('billing.toast.cancelled')))
                }
              >
                {t(panel === 'billed' ? 'billing.markBilled' : 'billing.cancel')}
              </button>
            </div>
          )}
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>VIN</th>
                  <th>{t('billing.item')}</th>
                  <th>{t('billing.qty')}</th>
                  <th>{t('billing.period')}</th>
                </tr>
              </thead>
              <tbody>
                {c.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="mono small">{l.vin}</td>
                    <td className="small">{l.kind === 'service' ? t(`services.steps.${l.code}`) : t(`billing.kinds.${l.kind}`)}</td>
                    <td className="small">{fmt.number(l.qty)}</td>
                    <td className="small">{l.from === l.to ? ymd(l.from) : `${ymd(l.from)} – ${ymd(l.to)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Drawer>
  );
}

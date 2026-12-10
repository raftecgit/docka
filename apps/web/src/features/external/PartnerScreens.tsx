'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { formatCnpj, formatCpf, type ExternalMe } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

/** Erros da API → mensagem por campo + mensagem geral. */
function useErrors() {
  const tr = useTr();
  const tAll = useTranslations();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  return {
    fields,
    general,
    clear: () => (setFields({}), setGeneral(null)),
    take: (e: unknown) => {
      if (e instanceof ApiFailure) {
        const f = e.error.fields ?? {};
        setFields(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, tr(v)])));
        setGeneral(Object.keys(f).length ? null : e.error.message);
      } else setGeneral(tAll('errors.generic'));
    },
  };
}

function Toast({ msg }: { msg: string | null }) {
  return msg ? (
    <div className="toast" role="status">
      {msg}
    </div>
  ) : null;
}

const FieldErr = ({ m }: { m?: string }) => (m ? <span className="field__error">{m}</span> : null);

// ------------------------------------------------------------------ armador: viagens joint
type Joint = { id: string; jointVoyage: string; createdAt: string; visit: { id: string; vessel: string; voyage: string | null; operator: string | null; eta: string | null; etd: string | null; departed: boolean } };

export function JointsScreen({ me }: { me: ExternalMe }) {
  const t = useTranslations('partners');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const d = useLoader<{ items: Joint[]; visits: { id: string; label: string }[] }>(() => apiRequest(locale, '/external/ops/joints'), [locale]);
  const [visit, setVisit] = useState('');
  const [voyage, setVoyage] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useErrors();
  const can = me.ops.includes('line.ops');
  const dt = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: 'short', timeStyle: 'short' }) : '—');

  const add = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, '/external/ops/joints', { method: 'POST', body: { vesselVisitId: visit, jointVoyage: voyage } });
      setVisit('');
      setVoyage('');
      showToast(t('joints.added'));
      void d.reload();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (j: Joint) => {
    if (!window.confirm(t('joints.confirmRemove', { vessel: j.visit.vessel }))) return;
    await apiRequest(locale, `/external/ops/joints/${j.id}`, { method: 'DELETE' });
    showToast(t('joints.removed'));
    void d.reload();
  };

  return (
    <>
      {can && (
        <div className="card pad ext-grant">
          <h3 className="ext-h3">{t('joints.new')}</h3>
          <p className="small muted">{t('joints.newHint')}</p>
          <div className="ext-grant__row">
            <label className="field ext-grant__search">
              <span>{t('joints.visit')}</span>
              <select className="input" value={visit} onChange={(e) => setVisit(e.target.value)} aria-invalid={!!err.fields.vesselVisitId}>
                <option value="">{t('pick')}</option>
                {d.data?.visits.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
              <FieldErr m={err.fields.vesselVisitId} />
              {d.data?.visits.length === 0 && <span className="small muted">{t('joints.noVisits')}</span>}
            </label>
            <label className="field">
              <span>{t('joints.voyage')}</span>
              <input className="input mono" maxLength={20} value={voyage} onChange={(e) => setVoyage(e.target.value.toUpperCase())} aria-invalid={!!err.fields.jointVoyage} />
              <FieldErr m={err.fields.jointVoyage} />
            </label>
            <button type="button" className="btn btn-primary" disabled={!visit || !voyage || busy} onClick={() => void add()}>
              {t('joints.add')}
            </button>
          </div>
          {err.general && <div className="alert alert-error">{err.general}</div>}
        </div>
      )}
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('joints.vessel')}</th>
              <th>{t('joints.operatorVoyage')}</th>
              <th>{t('joints.operator')}</th>
              <th>{t('joints.voyage')}</th>
              <th>ETA</th>
              <th>ETD</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.data?.items.map((j) => (
              <tr key={j.id}>
                <td>{j.visit.vessel}</td>
                <td className="mono">{j.visit.voyage ?? '—'}</td>
                <td>{j.visit.operator ?? '—'}</td>
                <td className="mono">
                  <b>{j.jointVoyage}</b>
                </td>
                <td>{dt(j.visit.eta)}</td>
                <td>{dt(j.visit.etd)}</td>
                <td>
                  {can && !j.visit.departed && (
                    <button type="button" className="btn btn-small" onClick={() => void remove(j)}>
                      {t('remove')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {d.data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  {t('joints.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Toast msg={toast} />
    </>
  );
}

// ------------------------------------------------------------------ armador: desbloqueio de frete
type Hold = { id: string; container: string; bl: string | null; active: boolean; appliedAt: string; releasedAt: string | null; releaseNotes: string | null; releasedBy: string | null; vessel: string | null; voyage: string | null; isoType: string | null; arrivedAt: string | null };

export function FreightHoldsScreen({ me }: { me: ExternalMe }) {
  const t = useTranslations('partners');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const d = useLoader<Hold[]>(() => apiRequest(locale, `/external/ops/freight-holds?q=${encodeURIComponent(dq)}`), [locale, dq]);
  const [open, setOpen] = useState<Hold | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useErrors();
  const can = me.ops.includes('line.ops');
  const dt = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: 'short', timeStyle: 'short' }) : '—');

  const release = async () => {
    if (!open) return;
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/external/ops/freight-holds/${open.id}/release`, { method: 'POST', body: { notes: notes || null } });
      showToast(t('holds.released', { container: open.container }));
      setOpen(null);
      setNotes('');
      void d.reload();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('holds.search')} aria-label={t('holds.search')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      {open && (
        <div className="card pad ext-grant" role="region" aria-label={t('holds.releaseTitle', { container: open.container })}>
          <h3 className="ext-h3">{t('holds.releaseTitle', { container: open.container })}</h3>
          <p className="small muted">{t('holds.releaseHint')}</p>
          <div className="ext-grant__row">
            <label className="field ext-grant__notes">
              <span>{t('holds.notes')}</span>
              <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void release()}>
              {t('holds.confirm')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(null)}>
              {t('cancel')}
            </button>
          </div>
          {err.general && <div className="alert alert-error">{err.general}</div>}
        </div>
      )}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('holds.container')}</th>
              <th>ISO</th>
              <th>BL</th>
              <th>{t('holds.vessel')}</th>
              <th>{t('holds.appliedAt')}</th>
              <th>{t('holds.state')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.data?.map((h) => (
              <tr key={h.id}>
                <td className="mono">
                  <b>{h.container}</b>
                </td>
                <td className="mono">{h.isoType ?? '—'}</td>
                <td className="mono">{h.bl ?? '—'}</td>
                <td>{h.vessel ? `${h.vessel}${h.voyage ? ` · ${h.voyage}` : ''}` : '—'}</td>
                <td>{dt(h.appliedAt)}</td>
                <td>
                  {h.active ? (
                    <span className="badge badge--suspended">{t('holds.blocked')}</span>
                  ) : (
                    <span className="badge badge--active" title={h.releaseNotes ?? undefined}>
                      {t('holds.releasedAt', { when: dt(h.releasedAt), by: h.releasedBy ?? '—' })}
                    </span>
                  )}
                </td>
                <td>
                  {can && h.active && (
                    <button type="button" className="btn btn-small" onClick={() => (err.clear(), setNotes(''), setOpen(h))}>
                      {t('holds.release')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {d.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  {t('holds.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Toast msg={toast} />
    </>
  );
}

// ------------------------------------------------------------------ operador logístico: viagens ferroviárias
type Voyage = { id: string; voyage: string; operation: 'load' | 'discharge'; scheduledAt: string; status: string; plannedFull: number | null; plannedEmpty: number | null; plannedWagons: number | null; notes: string | null; carrier: string | null; facility: string; booked: number };
type RailData = { carriers: { id: string; name: string; cnpj: string | null }[]; facilities: { id: string; code: string; name: string }[]; voyages: Voyage[] };

const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function RailVoyagesScreen({ me }: { me: ExternalMe }) {
  const t = useTranslations('partners');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const d = useLoader<RailData>(() => apiRequest(locale, '/external/ops/rail'), [locale]);
  const can = me.ops.includes('rail.portal');
  const empty = { facilityId: '', railCarrierId: '', operation: 'load', voyage: '', scheduledAt: localInput(new Date(Date.now() + 86400000)), plannedFull: '0', plannedEmpty: '0', plannedWagons: '', notes: '' };
  const [f, setF] = useState(empty);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [busy, setBusy] = useState(false);
  const err = useErrors();
  const facilityId = f.facilityId || d.data?.facilities[0]?.id || '';

  const add = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, '/external/ops/rail/voyages', {
        method: 'POST',
        body: { ...f, facilityId, scheduledAt: f.scheduledAt ? new Date(f.scheduledAt).toISOString() : '', plannedWagons: f.plannedWagons || null, notes: f.notes || null },
      });
      setF(empty);
      showToast(t('rail.added'));
      void d.reload();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async (v: Voyage) => {
    if (!window.confirm(t('rail.confirmCancel', { voyage: v.voyage }))) return;
    try {
      await apiRequest(locale, `/external/ops/rail/voyages/${v.id}/cancel`, { method: 'POST' });
      showToast(t('rail.cancelled'));
    } catch (e) {
      err.take(e);
    }
    void d.reload();
  };

  return (
    <>
      {can && d.data && (
        <div className="card pad">
          <h3 className="ext-h3">{t('rail.new')}</h3>
          <p className="small muted">{t('rail.newHint')}</p>
          <div className="ext-ops-form">
            {d.data.facilities.length > 1 && (
              <label className="field">
                <span>{t('rail.facility')}</span>
                <select className="input" value={facilityId} onChange={set('facilityId')}>
                  {d.data.facilities.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.code} · {x.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>{t('rail.carrier')}</span>
              <select className="input" value={f.railCarrierId} onChange={set('railCarrierId')} aria-invalid={!!err.fields.railCarrierId}>
                <option value="">{t('pick')}</option>
                {d.data.carriers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <FieldErr m={err.fields.railCarrierId} />
            </label>
            <label className="field">
              <span>{t('rail.operation')}</span>
              <select className="input" value={f.operation} onChange={set('operation')}>
                <option value="load">{t('rail.ops.load')}</option>
                <option value="discharge">{t('rail.ops.discharge')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('rail.voyage')}</span>
              <input className="input mono" maxLength={20} value={f.voyage} onChange={(e) => setF((x) => ({ ...x, voyage: e.target.value.toUpperCase() }))} aria-invalid={!!err.fields.voyage} />
              <FieldErr m={err.fields.voyage} />
            </label>
            <label className="field">
              <span>{t('rail.scheduledAt')}</span>
              <input className="input" type="datetime-local" value={f.scheduledAt} onChange={set('scheduledAt')} aria-invalid={!!err.fields.scheduledAt} />
              <FieldErr m={err.fields.scheduledAt} />
            </label>
            <label className="field">
              <span>{t('rail.plannedFull')}</span>
              <input className="input" type="number" min={0} max={500} value={f.plannedFull} onChange={set('plannedFull')} aria-invalid={!!err.fields.plannedFull} />
              <FieldErr m={err.fields.plannedFull} />
            </label>
            <label className="field">
              <span>{t('rail.plannedEmpty')}</span>
              <input className="input" type="number" min={0} max={500} value={f.plannedEmpty} onChange={set('plannedEmpty')} aria-invalid={!!err.fields.plannedEmpty} />
              <FieldErr m={err.fields.plannedEmpty} />
            </label>
            <label className="field">
              <span>{t('rail.plannedWagons')}</span>
              <input className="input" type="number" min={0} max={200} value={f.plannedWagons} onChange={set('plannedWagons')} />
            </label>
            <label className="field form-grid__wide">
              <span>{t('rail.notes')}</span>
              <input className="input" maxLength={300} value={f.notes} onChange={set('notes')} />
            </label>
          </div>
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="ext-ops-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !f.voyage || !f.railCarrierId} onClick={() => void add()}>
              {t('rail.add')}
            </button>
          </div>
        </div>
      )}
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('rail.voyage')}</th>
              <th>{t('rail.operation')}</th>
              <th>{t('rail.carrier')}</th>
              <th>{t('rail.scheduledAt')}</th>
              <th className="num">{t('rail.plannedFull')}</th>
              <th className="num">{t('rail.plannedEmpty')}</th>
              <th className="num">{t('rail.booked')}</th>
              <th>{t('rail.status')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.data?.voyages.map((v) => (
              <tr key={v.id}>
                <td className="mono">
                  <b>{v.voyage}</b> <span className="muted small">{v.facility}</span>
                </td>
                <td>{t(`rail.ops.${v.operation}`)}</td>
                <td>{v.carrier ?? '—'}</td>
                <td>{fmt.dateTime(new Date(v.scheduledAt), { dateStyle: 'short', timeStyle: 'short' })}</td>
                <td className="num">{v.plannedFull ?? '—'}</td>
                <td className="num">{v.plannedEmpty ?? '—'}</td>
                <td className="num">{v.booked}</td>
                <td>{t(`rail.statuses.${v.status}`)}</td>
                <td>
                  {can && v.status === 'planned' && (
                    <button type="button" className="btn btn-small" onClick={() => void cancel(v)}>
                      {t('rail.cancel')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {d.data?.voyages.length === 0 && (
              <tr>
                <td colSpan={9} className="empty">
                  {t('rail.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Toast msg={toast} />
    </>
  );
}

// ------------------------------------------------------------------ operador logístico: agendamento ferroviário
type RailBooking = { id: string; container: string; booking: string | null; isoType: string | null; tareKg: number | null; full: boolean; wagon: string | null; serviceOrder: string | null; billingCnpj: string | null; notes: string | null; bookingInfo: { vessel: string | null; pod: string | null; fnd: string | null; lineCnpj: string | null; line: string | null } | null };
type Row = { container: string; booking: string; isoType: string; tareKg: string; full: boolean; wagon: string; serviceOrder: string; billingCnpj: string; notes: string };
const blankRow = (): Row => ({ container: '', booking: '', isoType: '', tareKg: '', full: true, wagon: '', serviceOrder: '', billingCnpj: '', notes: '' });
const CLOSED = ['departed', 'released', 'cancelled'];

export function RailBookingScreen({ me }: { me: ExternalMe }) {
  const t = useTranslations('partners');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const rail = useLoader<RailData>(() => apiRequest(locale, '/external/ops/rail'), [locale]);
  const open = rail.data?.voyages.filter((v) => !CLOSED.includes(v.status)) ?? [];
  const [trainId, setTrainId] = useState('');
  const train = open.find((v) => v.id === trainId) ?? open[0] ?? null;
  const list = useLoader<RailBooking[]>(() => (train ? apiRequest(locale, `/external/ops/rail/bookings?trainId=${train.id}`) : Promise.resolve([])), [locale, train?.id]);
  const [rows, setRows] = useState<Row[]>([blankRow()]);
  const [busy, setBusy] = useState(false);
  const err = useErrors();
  const can = me.ops.includes('rail.portal');
  const setCell = (i: number, k: keyof Row, v: string | boolean) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: typeof v === 'string' && k !== 'notes' && k !== 'serviceOrder' ? v.toUpperCase() : v } : x)));

  const send = async () => {
    if (!train) return;
    setBusy(true);
    err.clear();
    try {
      const units = rows.filter((r) => r.container.trim()).map((r) => ({ ...r, tareKg: r.tareKg || null, booking: r.booking || null }));
      const res = await apiRequest<{ added: number }>(locale, '/external/ops/rail/bookings', { method: 'POST', body: { trainId: train.id, units } });
      setRows([blankRow()]);
      showToast(t('railBooking.added', { n: res.added }));
      void list.reload();
      void rail.reload();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async (b: RailBooking) => {
    if (!window.confirm(t('railBooking.confirmCancel', { container: b.container }))) return;
    await apiRequest(locale, `/external/ops/rail/bookings/${b.id}/cancel`, { method: 'POST' });
    showToast(t('railBooking.cancelled'));
    void list.reload();
    void rail.reload();
  };

  if (rail.error) return <div className="alert alert-error">{tr(rail.error)}</div>;
  if (!rail.data) return <div className="muted">…</div>;
  if (!train) return <div className="card pad empty">{t('railBooking.noVoyage')}</div>;

  const cell = (i: number, k: keyof Row, cls = '', max = 30) => (
    <td>
      <input className={`input input--cell ${cls}`} maxLength={max} value={rows[i][k] as string} onChange={(e) => setCell(i, k, e.target.value)} aria-label={t(`railBooking.col.${k}`)} aria-invalid={!!err.fields[`units.${i}.${k}`]} />
      <FieldErr m={err.fields[`units.${i}.${k}`]} />
    </td>
  );

  return (
    <>
      <div className="ext-filters">
        <label className="inline-field">
          <span>{t('railBooking.voyage')}</span>
          <select className="input" value={train.id} onChange={(e) => (setTrainId(e.target.value), err.clear())}>
            {open.map((v) => (
              <option key={v.id} value={v.id}>
                {v.voyage} · {t(`rail.ops.${v.operation}`)} · {fmt.dateTime(new Date(v.scheduledAt), { dateStyle: 'short', timeStyle: 'short' })}
              </option>
            ))}
          </select>
        </label>
        <span className="small muted">
          {t('railBooking.summary', { booked: train.booked, full: train.plannedFull ?? 0, empty: train.plannedEmpty ?? 0, wagons: train.plannedWagons ?? '—', carrier: train.carrier ?? '—' })}
        </span>
      </div>
      {can && (
        <div className="card pad">
          <h3 className="ext-h3">{t('railBooking.new')}</h3>
          <p className="small muted">{t('railBooking.newHint')}</p>
          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  {(['container', 'booking', 'isoType', 'tareKg', 'full', 'wagon', 'serviceOrder', 'billingCnpj', 'notes'] as const).map((k) => (
                    <th key={k}>{t(`railBooking.col.${k}`)}</th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    {cell(i, 'container', 'mono', 11)}
                    {cell(i, 'booking', 'mono')}
                    {cell(i, 'isoType', 'mono', 4)}
                    {cell(i, 'tareKg', 'num', 5)}
                    <td>
                      <select className="input input--cell" value={r.full ? '1' : '0'} onChange={(e) => setCell(i, 'full', e.target.value === '1')} aria-label={t('railBooking.col.full')}>
                        <option value="1">{t('railBooking.fullYes')}</option>
                        <option value="0">{t('railBooking.fullNo')}</option>
                      </select>
                    </td>
                    {cell(i, 'wagon', 'mono', 20)}
                    {cell(i, 'serviceOrder')}
                    {cell(i, 'billingCnpj', 'mono', 18)}
                    {cell(i, 'notes', '', 200)}
                    <td>
                      {rows.length > 1 && (
                        <button type="button" className="btn btn-small" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} aria-label={t('railBooking.removeRow')}>
                          ×
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {err.fields.units && <div className="alert alert-error">{err.fields.units}</div>}
          {err.fields.trainId && <div className="alert alert-error">{err.fields.trainId}</div>}
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="ext-ops-actions">
            <button type="button" className="btn" onClick={() => setRows((x) => [...x, blankRow()])} disabled={rows.length >= 100}>
              {t('railBooking.addRow')}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy || !rows.some((r) => r.container.trim())} onClick={() => void send()}>
              {t('railBooking.send')}
            </button>
          </div>
        </div>
      )}
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('railBooking.col.container')}</th>
              <th>{t('railBooking.col.wagon')}</th>
              <th>{t('railBooking.col.full')}</th>
              <th>{t('railBooking.col.booking')}</th>
              <th>{t('railBooking.vessel')}</th>
              <th>POD / FND</th>
              <th>{t('railBooking.line')}</th>
              <th>{t('railBooking.col.billingCnpj')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data?.map((b) => (
              <tr key={b.id}>
                <td className="mono">
                  <b>{b.container}</b> <span className="muted small">{b.isoType ?? ''}</span>
                </td>
                <td className="mono">{b.wagon ?? '—'}</td>
                <td>{b.full ? t('railBooking.fullYes') : t('railBooking.fullNo')}</td>
                <td className="mono">{b.booking ?? '—'}</td>
                <td>{b.bookingInfo?.vessel ?? '—'}</td>
                <td className="mono">{b.bookingInfo ? `${b.bookingInfo.pod ?? '—'} / ${b.bookingInfo.fnd ?? '—'}` : '—'}</td>
                <td>{b.bookingInfo?.line ?? '—'}</td>
                <td className="mono">{b.billingCnpj ? (b.billingCnpj.length === 14 ? formatCnpj(b.billingCnpj) : formatCpf(b.billingCnpj)) : '—'}</td>
                <td>
                  {can && (
                    <button type="button" className="btn btn-small" onClick={() => void cancel(b)}>
                      {t('cancel')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={9} className="empty">
                  {t('railBooking.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Toast msg={toast} />
    </>
  );
}

// ------------------------------------------------------------------ TRA: conferentes
type Inspector = { id: string; company: string; cpf: string; name: string; rf: string | null; idIssuer: string | null; idIssuedOn: string | null; validUntil: string; validity: 'valid' | 'expiring' | 'expired' };

export function InspectorsScreen({ me }: { me: ExternalMe }) {
  const t = useTranslations('partners');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const d = useLoader<Inspector[]>(() => apiRequest(locale, '/external/ops/inspectors'), [locale]);
  const can = me.ops.includes('tra.inspectors') && me.profile === 'bonded_terminal';
  const empty = { cpf: '', name: '', rf: '', idIssuer: '', idIssuedOn: '', validUntil: '' };
  const [f, setF] = useState(empty);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [busy, setBusy] = useState(false);
  const err = useErrors();
  const day = (v: string | null) => (v ? fmt.dateTime(new Date(`${v}T12:00:00`), { dateStyle: 'short' }) : '—');

  const add = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, '/external/ops/inspectors', { method: 'POST', body: { ...f, rf: f.rf || null, idIssuer: f.idIssuer || null } });
      setF(empty);
      showToast(t('inspectors.added'));
      void d.reload();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (i: Inspector) => {
    if (!window.confirm(t('inspectors.confirmRemove', { name: i.name }))) return;
    await apiRequest(locale, `/external/ops/inspectors/${i.id}/remove`, { method: 'POST' });
    showToast(t('inspectors.removed'));
    void d.reload();
  };

  return (
    <>
      {can && (
        <div className="card pad">
          <h3 className="ext-h3">{t('inspectors.new')}</h3>
          <p className="small muted">{t('inspectors.newHint')}</p>
          <div className="ext-ops-form">
            <label className="field">
              <span>CPF</span>
              <input className="input mono" inputMode="numeric" maxLength={14} value={f.cpf} onChange={set('cpf')} aria-invalid={!!err.fields.cpf} />
              <FieldErr m={err.fields.cpf} />
            </label>
            <label className="field form-grid__wide">
              <span>{t('inspectors.name')}</span>
              <input className="input" maxLength={120} value={f.name} onChange={set('name')} aria-invalid={!!err.fields.name} />
              <FieldErr m={err.fields.name} />
            </label>
            <label className="field">
              <span>{t('inspectors.rf')}</span>
              <input className="input mono" maxLength={30} value={f.rf} onChange={set('rf')} />
            </label>
            <label className="field">
              <span>{t('inspectors.idIssuer')}</span>
              <input className="input" maxLength={30} value={f.idIssuer} onChange={set('idIssuer')} />
            </label>
            <label className="field">
              <span>{t('inspectors.idIssuedOn')}</span>
              <input className="input" type="date" value={f.idIssuedOn} onChange={set('idIssuedOn')} aria-invalid={!!err.fields.idIssuedOn} />
              <FieldErr m={err.fields.idIssuedOn} />
            </label>
            <label className="field">
              <span>{t('inspectors.validUntil')}</span>
              <input className="input" type="date" value={f.validUntil} onChange={set('validUntil')} aria-invalid={!!err.fields.validUntil} />
              <FieldErr m={err.fields.validUntil} />
            </label>
          </div>
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="ext-ops-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !f.cpf || !f.name || !f.validUntil} onClick={() => void add()}>
              {t('inspectors.add')}
            </button>
          </div>
        </div>
      )}
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              {me.profile === 'staff' && <th>{t('inspectors.company')}</th>}
              <th>{t('inspectors.name')}</th>
              <th>CPF</th>
              <th>{t('inspectors.rf')}</th>
              <th>{t('inspectors.idIssuer')}</th>
              <th>{t('inspectors.validUntil')}</th>
              <th>{t('inspectors.state')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.data?.map((i) => (
              <tr key={i.id}>
                {me.profile === 'staff' && <td>{i.company}</td>}
                <td>{i.name}</td>
                <td className="mono">{formatCpf(i.cpf)}</td>
                <td className="mono">{i.rf ?? '—'}</td>
                <td>
                  {i.idIssuer ?? '—'}
                  {i.idIssuedOn ? <span className="muted small"> · {day(i.idIssuedOn)}</span> : null}
                </td>
                <td>{day(i.validUntil)}</td>
                <td>
                  <span className={i.validity === 'valid' ? 'badge badge--active' : i.validity === 'expiring' ? 'badge badge--pending' : 'badge badge--suspended'}>{t(`inspectors.validity.${i.validity}`)}</span>
                </td>
                <td>
                  {can && (
                    <button type="button" className="btn btn-small" onClick={() => void remove(i)}>
                      {t('remove')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {d.data?.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('inspectors.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Toast msg={toast} />
    </>
  );
}

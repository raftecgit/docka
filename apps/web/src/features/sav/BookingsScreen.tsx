'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { BOOKING_CATEGORIES, BOOKING_PURPOSES, type BreakbulkBooking } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer, Field, sub } from './ui';

type Options = { visits: { id: string; label: string; line_id: string | null }[]; lines: { id: string; label: string }[] };
const STATE_CLASS: Record<string, string> = {
  incomplete: 'badge--pending',
  noNf: 'badge--pending',
  nf: 'badge--active',
  ovaEmptyNf: 'badge--info',
  ovaEmptyNoNf: 'badge--pending',
  ovaDone: 'badge--active',
  emptyScheduled: 'badge--info',
};

/** Booking de carga solta: finalidade (ova direta, via armazém, break-bulk…), categoria, navio, POD/FND e contêineres por tipo. */
export default function BookingsScreen() {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const list = useLoader<{ total: number; items: BreakbulkBooking[] }>(() => apiRequest(locale, `/sav/bookings?q=${encodeURIComponent(dq)}`), [locale, dq]);
  const options = useLoader<Options>(() => apiRequest(locale, '/sav/booking-options'), [locale]);
  const [form, setForm] = useState(false);
  const blank = { vesselVisitId: '', shippingLineId: '', bookingNumber: '', purpose: 'via_warehouse', category: 'normal', masterBookingNumber: '', reference: '', stuffingPlannedAt: '', podUnlocode: '', fndUnlocode: '', exporterCnpj: '', exporterName: '', billingCnpj: '', billingName: '' };
  const [v, setV] = useState(blank);
  const [lines, setLines] = useState([{ isoType: '22G1', quantity: '1', imoClass: '', unNumber: '' }]);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const f = (k: string) => fields[k];

  const save = async () => {
    setBusy(true);
    setFields({});
    setError(null);
    try {
      const b = await apiRequest<BreakbulkBooking>(locale, '/sav/bookings', {
        method: 'POST',
        body: { ...v, stuffingPlannedAt: v.stuffingPlannedAt ? new Date(v.stuffingPlannedAt).toISOString() : null, lines },
      });
      setForm(false);
      setV(blank);
      showToast(t('bk.saved', { number: b.bookingNumber }));
      void list.reload();
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('bk.search')} aria-label={t('bk.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="ext-filters__actions">
          <button type="button" className="btn btn-primary" onClick={() => setForm(true)}>
            + {t('bk.new')}
          </button>
        </div>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('bk.number')}</th>
              <th>{t('bk.purpose')}</th>
              <th>{t('bk.exporter')}</th>
              <th>{t('bk.vessel')}</th>
              <th>{t('bk.deadline')}</th>
              <th>{t('bk.lines')}</th>
              <th className="num">{t('bk.nfs')}</th>
              <th>{t('bk.state')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((b) => (
              <tr key={b.id}>
                <td>
                  <b className="mono">{b.bookingNumber}</b>
                  <div className="small muted">
                    {t(`bkCategory.${b.category}`)}
                    {b.masterBookingNumber ? ` · ${b.masterBookingNumber}` : ''}
                  </div>
                </td>
                <td>{t(`bkPurpose.${b.purpose}`)}</td>
                <td>{b.exporter.name ?? '—'}</td>
                <td className="small">{b.vessel?.label ?? '—'}</td>
                <td className="small">{b.vessel?.dryCutoffAt ? fmt.dateTime(new Date(b.vessel.dryCutoffAt), { dateStyle: 'short', timeStyle: 'short' }) : '—'}</td>
                <td className="small mono">{b.lines.map((l) => `${l.quantity}×${l.isoType}${l.imoClass ? ` IMO ${l.imoClass}` : ''}`).join(', ')}</td>
                <td className="num">{b.nfs}</td>
                <td>
                  <span className={`badge ${STATE_CLASS[b.state]}`}>{t(`bkState.${b.state}`)}</span>
                </td>
              </tr>
            ))}
            {list.data?.items.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('bk.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {form && (
        <Drawer title={t('bk.new')} sub={t('bk.newHint')} onClose={() => setForm(false)} closeLabel={tAll('common.close')}>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="form-grid">
            <Field label={t('bk.purpose')} error={f('purpose')}>
              <select className="input" value={v.purpose} onChange={set('purpose')}>
                {BOOKING_PURPOSES.map((p) => (
                  <option key={p} value={p}>
                    {t(`bkPurpose.${p}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('bk.number')} error={f('bookingNumber')}>
              <input className="input mono" value={v.bookingNumber} maxLength={30} onChange={set('bookingNumber')} />
            </Field>
            <Field label={t('bk.category')} error={f('category')}>
              <select className="input" value={v.category} onChange={set('category')}>
                {BOOKING_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`bkCategory.${c}`)}
                  </option>
                ))}
              </select>
            </Field>
            {v.category === 'child' && (
              <Field label={t('bk.master')} error={f('masterBookingNumber')}>
                <input className="input mono" value={v.masterBookingNumber} maxLength={30} onChange={set('masterBookingNumber')} />
              </Field>
            )}
            <Field label={t('bk.vessel')} error={f('vesselVisitId')} wide>
              <select
                className="input"
                value={v.vesselVisitId}
                onChange={(e) => {
                  const visit = options.data?.visits.find((x) => x.id === e.target.value);
                  setV((x) => ({ ...x, vesselVisitId: e.target.value, shippingLineId: x.shippingLineId || visit?.line_id || '' }));
                }}
              >
                <option value="">—</option>
                {options.data?.visits.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('bk.line')} error={f('shippingLineId')}>
              <select className="input" value={v.shippingLineId} onChange={set('shippingLineId')}>
                <option value="">—</option>
                {options.data?.lines.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('bk.reference')} error={f('reference')}>
              <input className="input" value={v.reference} maxLength={60} onChange={set('reference')} />
            </Field>
            <Field label={t('bk.stuffing')} error={f('stuffingPlannedAt')}>
              <input className="input" type="datetime-local" value={v.stuffingPlannedAt} onChange={set('stuffingPlannedAt')} />
            </Field>
            <Field label="POD" error={f('podUnlocode')} hint={t('bk.unlocodeHint')}>
              <input className="input mono" value={v.podUnlocode} maxLength={5} onChange={set('podUnlocode')} />
            </Field>
            <Field label="FND" error={f('fndUnlocode')}>
              <input className="input mono" value={v.fndUnlocode} maxLength={5} onChange={set('fndUnlocode')} />
            </Field>
            <Field label={t('bk.exporterCnpj')} error={f('exporterCnpj') ?? f('exporterCompanyId')} hint={t('bk.exporterHint')}>
              <input className="input mono" value={v.exporterCnpj} maxLength={18} onChange={set('exporterCnpj')} />
            </Field>
            <Field label={t('bk.exporterName')} error={f('exporterName')}>
              <input className="input" value={v.exporterName} maxLength={160} onChange={set('exporterName')} />
            </Field>
            <Field label={t('bk.billingCnpj')} error={f('billingCnpj')}>
              <input className="input mono" value={v.billingCnpj} maxLength={18} onChange={set('billingCnpj')} />
            </Field>
            <Field label={t('bk.billingName')} error={f('billingName')}>
              <input className="input" value={v.billingName} maxLength={160} onChange={set('billingName')} />
            </Field>
          </div>
          <h3 className="ext-h3">{t('bk.containersTitle')}</h3>
          {f('lines') && <div className="alert alert-error">{tr(f('lines'))}</div>}
          {lines.map((l, i) => {
            const e = sub(fields, `lines.${i}`);
            const setL = (k: keyof typeof l) => (ev: React.ChangeEvent<HTMLInputElement>) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, [k]: ev.target.value } : x)));
            return (
              <div key={i} className="form-grid sav-line">
                <Field label={t('bk.isoType')} error={e.isoType}>
                  <input className="input mono" value={l.isoType} maxLength={4} onChange={setL('isoType')} />
                </Field>
                <Field label={t('bk.quantity')} error={e.quantity}>
                  <input className="input" inputMode="numeric" value={l.quantity} onChange={setL('quantity')} />
                </Field>
                <Field label="IMO" error={e.imoClass}>
                  <input className="input" value={l.imoClass} maxLength={5} onChange={setL('imoClass')} />
                </Field>
                <Field label="ONU" error={e.unNumber}>
                  <input className="input mono" value={l.unNumber} maxLength={4} onChange={setL('unNumber')} />
                </Field>
              </div>
            );
          })}
          <button type="button" className="btn btn-small" onClick={() => setLines((cur) => [...cur, { isoType: '45G1', quantity: '1', imoClass: '', unNumber: '' }])}>
            + {t('bk.addLine')}
          </button>
          <div className="ext-filters__actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
              {busy ? tAll('common.loading') : t('bk.save')}
            </button>
          </div>
        </Drawer>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

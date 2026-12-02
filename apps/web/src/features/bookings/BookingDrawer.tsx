'use client';

import { useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { COMMON_ISO_TYPES, type BookingDetail, type ExportVesselCard, type ExportVesselDetail } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, errorCode, useTr } from '@/components/registry/hooks';

type Line = { podUnlocode: string; isoType: string; quantity: string; isDangerous: boolean; imoClass: string; commodity: string };
type Form = {
  vesselVisitId: string;
  shippingLineId: string;
  bookingNumber: string;
  shipperCompanyId: string | null;
  shipperName: string;
  overrideCutoff: boolean;
  lines: Line[];
};
const blankLine = (): Line => ({ podUnlocode: '', isoType: '45G1', quantity: '1', isDangerous: false, imoClass: '', commodity: '' });

export default function BookingDrawer({
  id,
  vessel,
  vessels,
  canManage,
  portName,
  when,
  onClose,
  onSaved,
}: {
  id: string | null;
  vessel: ExportVesselDetail;
  vessels: ExportVesselCard[];
  canManage: boolean;
  portName: (code: string) => string;
  when: (iso: string | null) => string;
  onClose: () => void;
  onSaved: (message: string, id: string | null) => void;
}) {
  const t = useTranslations('bookings');
  const tv = useTranslations('vesselExport');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();

  const [b, setB] = useState<BookingDetail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // o navio é recarregado depois de salvar; não pode zerar o que está aberto
  const vesselRef = useRef(vessel);
  vesselRef.current = vessel;

  useEffect(() => {
    const vessel = vesselRef.current;
    setErrors({});
    setError(null);
    setDirty(false);
    if (!id) {
      setB(null);
      setForm({
        vesselVisitId: vessel.visitId,
        shippingLineId: vessel.lines.length === 1 ? vessel.lines[0].id : '',
        bookingNumber: '',
        shipperCompanyId: null,
        shipperName: '',
        overrideCutoff: false,
        lines: [blankLine()],
      });
      return;
    }
    setForm(null);
    apiRequest<BookingDetail>(locale, `/bookings/${id}`)
      .then(setB)
      .catch((e) => setError(tr(errorCode(e))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, locale]);

  const edit = () => {
    if (!b) return;
    setErrors({});
    setForm({
      vesselVisitId: b.vesselVisitId ?? vessel.visitId,
      shippingLineId: b.lineId,
      bookingNumber: b.bookingNumber,
      shipperCompanyId: b.shipperCompanyId,
      shipperName: b.shipperCompanyId ? '' : (b.shipperName ?? ''),
      overrideCutoff: b.overrideCutoff,
      lines: b.lines.map((l) => ({
        podUnlocode: l.podUnlocode ?? '', isoType: l.isoType ?? '', quantity: String(l.quantity), isDangerous: l.isDangerous, imoClass: l.imoClass ?? '', commodity: l.commodity ?? '',
      })),
    });
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setDirty(true);
    setForm((f) => (f ? { ...f, [k]: v } : f));
  };
  const setLine = (i: number, patch: Partial<Line>) => {
    setDirty(true);
    setForm((f) => (f ? { ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) } : f));
  };
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const cls = (k: string) => `input${errors[k] ? ' input--error' : ''}`;

  const close = () => {
    if (confirmDiscard(dirty && Boolean(form), tAll('common.unsavedChanges'))) onClose();
  };

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const body = {
        ...form,
        shipperName: form.shipperCompanyId ? (b?.shipperName ?? null) : form.shipperName,
        lines: form.lines.map((l) => ({ ...l, quantity: Number(l.quantity), imoClass: l.isDangerous ? l.imoClass : null })),
      };
      const r = await apiRequest<BookingDetail>(locale, id ? `/bookings/${id}` : '/bookings', { method: id ? 'PATCH' : 'POST', body });
      setDirty(false);
      setForm(null);
      setB(r);
      const moved = r.vesselVisitId !== vessel.visitId;
      onSaved(moved ? t('saved.moved', { booking: r.bookingNumber, visit: r.visitRef ?? '—' }) : t(id ? 'saved.updated' : 'saved.created', { booking: r.bookingNumber }), moved ? null : r.id);
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const status = async (s: 'active' | 'cancelled' | 'closed') => {
    if (!b) return;
    if (s === 'cancelled' && !window.confirm(t('confirmCancel', { booking: b.bookingNumber }))) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiRequest<BookingDetail>(locale, `/bookings/${b.id}/status`, { method: 'POST', body: { status: s } });
      setB(r);
      onSaved(t(`saved.${s}`, { booking: r.bookingNumber }), r.id);
    } catch (e) {
      setError(tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const num = (n: number) => fmt.number(n);
  const title = form ? (id ? t('edit', { booking: b?.bookingNumber ?? '' }) : t('new')) : (b?.bookingNumber ?? '…');

  return (
    <aside className="drawer" aria-label={title}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2 className={form ? undefined : 'mono'}>{title}</h2>
          {b && !form && (
            <div className="muted small">
              {b.lineName} · {b.vesselName ?? '—'} <span className="mono">{b.visitRef}</span>
            </div>
          )}
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={close}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}

      <div className="drawer__body pad stack">
        {/* leitura */}
        {b && !form && (
          <>
            <div className="bk-head">
              <span className={`badge badge--bk-${b.state}`}>{b.state === 'over' ? tv('state.overBy', { count: b.over }) : tv(`state.${b.state}`)}</span>
              <span className="muted small">{tv(`source.${b.source}`)}</span>
              {b.overrideCutoff && <span className="badge badge--pending">{tv('list.override')}</span>}
            </div>
            <div className="bk-nums">
              {(['booked', 'received', 'missing', 'scheduled'] as const).map((k) => (
                <div key={k}>
                  <div className="muted small">{tv(`matrix.${k}`)}</div>
                  <strong>{num(b[k])}</strong>
                </div>
              ))}
            </div>
            <dl className="bk-dl">
              <dt>{t('fields.shipper')}</dt>
              <dd>{b.shipperName ?? '—'}</dd>
            </dl>
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>{t('fields.pod')}</th>
                  <th>{t('fields.isoType')}</th>
                  <th className="num">{t('fields.quantity')}</th>
                  <th>{t('fields.commodity')}</th>
                </tr>
              </thead>
              <tbody>
                {b.lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.podUnlocode ? portName(l.podUnlocode) : '—'} <span className="muted small mono">{l.podUnlocode}</span>
                    </td>
                    <td className="mono">
                      {l.isoType} <span className="muted small">{l.group}</span>
                      {l.isDangerous && <span className="badge badge--blocked">IMO {l.imoClass ?? ''}</span>}
                    </td>
                    <td className="num">{num(l.quantity)}</td>
                    <td>{l.commodity ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div>
              <strong>{t('containers.title')}</strong>
              {b.containers.length === 0 ? (
                <p className="muted small">{t('containers.empty')}</p>
              ) : (
                <table className="table table--compact">
                  <thead>
                    <tr>
                      <th>{t('containers.container')}</th>
                      <th>{t('fields.isoType')}</th>
                      <th>{t('containers.status')}</th>
                      <th>{t('containers.when')}</th>
                      <th>{t('containers.appointment')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.containers.map((c) => (
                      <tr key={c.reference + c.container}>
                        <td className="mono strong">{c.container}</td>
                        <td className="mono">{c.isoType ?? '—'}</td>
                        <td>
                          <span className={`badge ${c.status === 'received' ? 'badge--active' : 'badge--role'}`}>{t(`containers.${c.status}`)}</span>
                        </td>
                        <td>{when(c.at)}</td>
                        <td className="mono small">{c.reference}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {canManage && (
              <div className="row-actions">
                {b.status === 'active' && (
                  <>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={edit}>
                      {t('actions.edit')}
                    </button>
                    <button type="button" className="btn" disabled={busy} onClick={() => void status('closed')}>
                      {t('actions.close')}
                    </button>
                    <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void status('cancelled')}>
                      {t('actions.cancel')}
                    </button>
                  </>
                )}
                {b.status !== 'active' && (
                  <button type="button" className="btn" disabled={busy} onClick={() => void status('active')}>
                    {t('actions.reopen')}
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {/* formulário */}
        {form && (
          <fieldset className="stack" disabled={busy}>
            <div className="form-grid form-grid--flush">
              <label className="field">
                <span>
                  {t('fields.vessel')}
                  <b className="req"> *</b>
                </span>
                <select className={cls('vesselVisitId')} value={form.vesselVisitId} onChange={(e) => set('vesselVisitId', e.target.value)}>
                  {vessels.map((v) => (
                    <option key={v.visitId} value={v.visitId}>
                      {v.visitRef} · {v.vesselName}
                    </option>
                  ))}
                </select>
                {id && form.vesselVisitId !== (b?.vesselVisitId ?? vessel.visitId) && <small className="muted">{t('hints.rollover')}</small>}
                {err('vesselVisitId')}
              </label>
              <label className="field">
                <span>
                  {t('fields.line')}
                  <b className="req"> *</b>
                </span>
                <select className={cls('shippingLineId')} value={form.shippingLineId} onChange={(e) => set('shippingLineId', e.target.value)}>
                  <option value="">{tAll('catalog.common.choose')}</option>
                  {vessel.lines.concat(b && !vessel.lines.some((l) => l.id === b.lineId) ? [{ id: b.lineId, label: b.lineName }] : []).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
                {err('shippingLineId')}
              </label>
              <label className="field">
                <span>
                  {t('fields.number')}
                  <b className="req"> *</b>
                </span>
                <input className={`${cls('bookingNumber')} mono`} value={form.bookingNumber} maxLength={30} onChange={(e) => set('bookingNumber', e.target.value.toUpperCase())} />
                {err('bookingNumber')}
              </label>
              <label className="field">
                <span>{t('fields.shipper')}</span>
                {form.shipperCompanyId ? (
                  <div className="input input--readonly">
                    {b?.shipperName}{' '}
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => set('shipperCompanyId', null)}>
                      {t('actions.change')}
                    </button>
                  </div>
                ) : (
                  <input className={cls('shipperName')} value={form.shipperName} maxLength={120} onChange={(e) => set('shipperName', e.target.value)} />
                )}
                {err('shipperName')}
              </label>
              <label className="check field--wide">
                <input type="checkbox" checked={form.overrideCutoff} onChange={(e) => set('overrideCutoff', e.target.checked)} />
                <span>
                  {t('fields.overrideCutoff')}
                  <span className="muted small"> · {t('hints.overrideCutoff')}</span>
                </span>
              </label>
            </div>

            <div>
              <strong>{t('linesTitle')}</strong>
              {err('lines')}
            </div>
            <datalist id="bk-ports">
              {vessel.portNames.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.names[locale] ?? p.names._}
                </option>
              ))}
            </datalist>
            <datalist id="bk-iso">
              {COMMON_ISO_TYPES.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
            {form.lines.map((l, i) => (
              <div key={i} className="line-card bk-line">
                <div className="form-grid form-grid--flush form-grid--3">
                  <label className="field">
                    <span>{t('fields.pod')}</span>
                    <input className={`${cls(`lines.${i}.podUnlocode`)} mono`} list="bk-ports" maxLength={5} value={l.podUnlocode} onChange={(e) => setLine(i, { podUnlocode: e.target.value.toUpperCase() })} />
                    {l.podUnlocode.length === 5 && <small className="muted">{portName(l.podUnlocode)}</small>}
                    {err(`lines.${i}.podUnlocode`)}
                  </label>
                  <label className="field">
                    <span>{t('fields.isoType')}</span>
                    <input className={`${cls(`lines.${i}.isoType`)} mono`} list="bk-iso" maxLength={4} value={l.isoType} onChange={(e) => setLine(i, { isoType: e.target.value.toUpperCase() })} />
                    {err(`lines.${i}.isoType`)}
                  </label>
                  <label className="field">
                    <span>{t('fields.quantity')}</span>
                    <input className={cls(`lines.${i}.quantity`)} type="number" min={1} max={999} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                    {err(`lines.${i}.quantity`)}
                  </label>
                  <label className="field">
                    <span>{t('fields.commodity')}</span>
                    <input className="input" maxLength={120} value={l.commodity} onChange={(e) => setLine(i, { commodity: e.target.value })} />
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={l.isDangerous} onChange={(e) => setLine(i, { isDangerous: e.target.checked })} />
                    <span>{t('fields.dangerous')}</span>
                  </label>
                  {l.isDangerous && (
                    <label className="field">
                      <span>{t('fields.imoClass')}</span>
                      <input className="input" maxLength={5} value={l.imoClass} onChange={(e) => setLine(i, { imoClass: e.target.value })} />
                    </label>
                  )}
                </div>
                {form.lines.length > 1 && (
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => set('lines', form.lines.filter((_, j) => j !== i))}>
                    {t('actions.removeLine')}
                  </button>
                )}
              </div>
            ))}
            {form.lines.length < 20 && (
              <div>
                <button type="button" className="btn btn-small" onClick={() => set('lines', [...form.lines, blankLine()])}>
                  + {t('actions.addLine')}
                </button>
              </div>
            )}
            <div className="row-actions">
              <button type="button" className="btn btn-primary" onClick={() => void save()}>
                {busy ? tAll('common.loading') : tAll('common.save')}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  if (!id) return close();
                  if (confirmDiscard(dirty, tAll('common.unsavedChanges'))) {
                    setForm(null);
                    setDirty(false);
                    setErrors({});
                  }
                }}
              >
                {tAll('common.cancel')}
              </button>
            </div>
          </fieldset>
        )}
      </div>
    </aside>
  );
}

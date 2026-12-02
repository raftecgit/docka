'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { SLOT_MINUTES, type RefOption, type SlotTemplate, type TemplatesResponse } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useTr } from '@/components/registry/hooks';
import { todayIn } from './ztime';

type Form = {
  id: string | null;
  operationTypeId: string;
  weekdays: number[];
  startTime: string;
  endTime: string;
  slotMinutes: number;
  capacity: string;
  priorityReserved: string;
  validFrom: string;
  validTo: string;
  active: boolean;
  notes: string;
};
const DAYS = [1, 2, 3, 4, 5, 6, 0];

const blank = (tz: string): Form => ({
  id: null,
  operationTypeId: '',
  weekdays: [1, 2, 3, 4, 5, 6],
  startTime: '06:00',
  endTime: '22:00',
  slotMinutes: 60,
  capacity: '20',
  priorityReserved: '0',
  validFrom: todayIn(tz),
  validTo: '',
  active: true,
  notes: '',
});
const toForm = (x: SlotTemplate): Form => ({
  id: x.id,
  operationTypeId: x.operationTypeId,
  weekdays: x.weekdays,
  startTime: x.startTime,
  endTime: x.endTime,
  slotMinutes: x.slotMinutes,
  capacity: String(x.capacity),
  priorityReserved: String(x.priorityReserved),
  validFrom: x.validFrom,
  validTo: x.validTo ?? '',
  active: x.active,
  notes: x.notes ?? '',
});

export default function TemplatesDrawer({
  facilityId,
  facilityLabel,
  tz,
  canManage,
  onClose,
  onChanged,
  onToast,
}: {
  facilityId: string;
  facilityLabel: string;
  tz: string;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
  onToast: (m: string) => void;
}) {
  const t = useTranslations('slots');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [list, setList] = useState<SlotTemplate[] | null>(null);
  const [types, setTypes] = useState<RefOption[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiRequest<TemplatesResponse>(locale, `/slot-templates?facilityId=${facilityId}`).then((r) => setList(r.templates)).catch((e) => setError(tr(errorCode(e))));
    apiRequest<RefOption[]>(locale, '/catalog-options/operation_types').then(setTypes).catch(() => setTypes([]));
  }, [locale, facilityId, tr]);

  const done = (r: TemplatesResponse) => {
    setList(r.templates);
    setForm(null);
    onChanged();
    if (r.sync) onToast(t('templates.saved', r.sync));
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields as Record<string, string>);
    setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
  };

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setErrors({});
    setError(null);
    const body = {
      operationTypeId: form.operationTypeId,
      weekdays: form.weekdays,
      startTime: form.startTime,
      endTime: form.endTime,
      slotMinutes: form.slotMinutes,
      capacity: form.capacity,
      priorityReserved: form.priorityReserved || 0,
      validFrom: form.validFrom,
      validTo: form.validTo || null,
      active: form.active,
      notes: form.notes || null,
    };
    try {
      done(
        form.id
          ? await apiRequest<TemplatesResponse>(locale, `/slot-templates/${form.id}`, { method: 'PATCH', body })
          : await apiRequest<TemplatesResponse>(locale, '/slot-templates', { method: 'POST', body: { ...body, facilityId } }),
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (!window.confirm(t('templates.deleteConfirm'))) return;
    setBusy(true);
    setError(null);
    try {
      done(await apiRequest<TemplatesResponse>(locale, `/slot-templates/${id}`, { method: 'DELETE' }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const d = (ymd: string) => fmt.dateTime(new Date(`${ymd}T12:00:00`), { dateStyle: 'short' });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const days = (w: number[]) => DAYS.filter((x) => w.includes(x)).map((x) => t(`weekdays.${x}`)).join(' ');

  return (
    <aside className="drawer" aria-label={t('templates.title')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{t('templates.title')}</h2>
          <div className="muted small">{facilityLabel}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={onClose}>
          ✕
        </button>
      </div>
      <p className="muted small pad note--page">{t('templates.subtitle')}</p>
      {error && <div className="alert alert-error">{error}</div>}

      <div className="drawer__body pad stack">
        {canManage && !form && (
          <div>
            <button type="button" className="btn btn-primary btn-small" onClick={() => { setErrors({}); setError(null); setForm(blank(tz)); }}>
              + {t('templates.new')}
            </button>
          </div>
        )}

        {form && (
          <fieldset className="line-card tpl-form" disabled={busy}>
            <div className="form-grid form-grid--flush form-grid--3">
              <label className="field field--wide">
                <span>
                  {t('fields.operationTypeId')}
                  <b className="req"> *</b>
                </span>
                <select className={`input${errors.operationTypeId ? ' input--error' : ''}`} value={form.operationTypeId} onChange={(e) => set('operationTypeId', e.target.value)}>
                  <option value="">{tAll('catalog.common.choose')}</option>
                  {types.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {err('operationTypeId')}
              </label>
              <div className="field field--wide">
                <span>{t('fields.weekdays')}</span>
                <div className="day-picker" role="group" aria-label={t('fields.weekdays')}>
                  {DAYS.map((x) => {
                    const on = form.weekdays.includes(x);
                    return (
                      <button
                        key={x}
                        type="button"
                        aria-pressed={on}
                        className={on ? 'day-chip day-chip--on' : 'day-chip'}
                        onClick={() => set('weekdays', on ? form.weekdays.filter((y) => y !== x) : [...form.weekdays, x])}
                      >
                        {t(`weekdays.${x}`)}
                      </button>
                    );
                  })}
                </div>
                {err('weekdays')}
              </div>
              <label className="field">
                <span>{t('fields.startTime')}</span>
                <input className={`input${errors.startTime ? ' input--error' : ''}`} type="time" step={900} value={form.startTime} onChange={(e) => set('startTime', e.target.value)} />
                {err('startTime')}
              </label>
              <label className="field">
                <span>{t('fields.endTime')}</span>
                <input
                  className={`input${errors.endTime ? ' input--error' : ''}`}
                  list="end-times"
                  placeholder="HH:MM"
                  value={form.endTime}
                  onChange={(e) => set('endTime', e.target.value)}
                  title={t('hints.endTime')}
                />
                <datalist id="end-times">
                  {['12:00', '18:00', '22:00', '24:00'].map((x) => (
                    <option key={x} value={x} />
                  ))}
                </datalist>
                {err('endTime')}
              </label>
              <label className="field">
                <span>{t('fields.slotMinutes')}</span>
                <select className="input" value={form.slotMinutes} onChange={(e) => set('slotMinutes', Number(e.target.value))}>
                  {SLOT_MINUTES.map((m) => (
                    <option key={m} value={m}>
                      {t('minutes', { count: m })}
                    </option>
                  ))}
                </select>
                {err('slotMinutes')}
              </label>
              <label className="field">
                <span>
                  {t('fields.capacity')}
                  <b className="req"> *</b>
                </span>
                <input className={`input${errors.capacity ? ' input--error' : ''}`} inputMode="numeric" value={form.capacity} onChange={(e) => set('capacity', e.target.value.replace(/\D/g, ''))} />
                {err('capacity')}
              </label>
              <label className="field">
                <span>{t('fields.priorityReserved')}</span>
                <input className={`input${errors.priorityReserved ? ' input--error' : ''}`} inputMode="numeric" value={form.priorityReserved} onChange={(e) => set('priorityReserved', e.target.value.replace(/\D/g, ''))} title={t('hints.priorityReserved')} />
                {err('priorityReserved')}
              </label>
              <label className="field switch">
                <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
                <span>{t('fields.active')}</span>
              </label>
              <label className="field">
                <span>{t('fields.validFrom')}</span>
                <input className="input" type="date" value={form.validFrom} onChange={(e) => set('validFrom', e.target.value)} />
                {err('validFrom')}
              </label>
              <label className="field">
                <span>{t('fields.validTo')}</span>
                <input className={`input${errors.validTo ? ' input--error' : ''}`} type="date" value={form.validTo} onChange={(e) => set('validTo', e.target.value)} />
                {err('validTo')}
              </label>
              <span />
              <label className="field field--wide">
                <span>{t('fields.notes')}</span>
                <input className="input" maxLength={300} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
              </label>
            </div>
            <p className="muted small">{t('hints.endTime')}</p>
            <div className="button-row">
              <button type="button" className="btn" onClick={() => { setForm(null); setErrors({}); setError(null); }}>
                {tAll('common.cancel')}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void save()}>
                {busy ? tAll('common.loading') : tAll('common.save')}
              </button>
            </div>
          </fieldset>
        )}

        {list?.length === 0 && !form && <p className="note">{t('templates.none')}</p>}
        {list && list.length > 0 && (
          <div className="table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>{t('fields.operationTypeId')}</th>
                  <th>{t('fields.weekdays')}</th>
                  <th>{tAll('slots.hour')}</th>
                  <th>{tAll('slots.capacity')}</th>
                  <th>{t('fields.validFrom')}</th>
                  {canManage && <th />}
                </tr>
              </thead>
              <tbody>
                {list.map((x) => (
                  <tr key={x.id} className={x.active ? (form?.id === x.id ? 'row row--selected' : 'row') : 'row row--off'}>
                    <td>
                      <div className="strong">{x.operationTypeName}</div>
                      {!x.active && <span className="badge badge--suspended">{t('templates.inactive')}</span>}
                      {x.notes && <div className="muted small">{x.notes}</div>}
                    </td>
                    <td className="small nowrap">{days(x.weekdays)}</td>
                    <td className="small nowrap">
                      {x.startTime}–{x.endTime}
                      <div className="muted">{t('minutes', { count: x.slotMinutes })}</div>
                    </td>
                    <td className="small nowrap">
                      {t('templates.perSlot', { count: x.capacity })}
                      {x.priorityReserved > 0 && <div className="muted">{t('templates.priority', { count: x.priorityReserved })}</div>}
                    </td>
                    <td className="small nowrap">{x.validTo ? t('templates.validFromTo', { from: d(x.validFrom), to: d(x.validTo) }) : t('templates.validFromOnly', { from: d(x.validFrom) })}</td>
                    {canManage && (
                      <td className="nowrap">
                        <button type="button" className="btn btn-small" disabled={busy} onClick={() => { setErrors({}); setError(null); setForm(toForm(x)); }}>
                          {t('templates.edit')}
                        </button>{' '}
                        <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void remove(x.id)}>
                          {t('templates.delete')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </aside>
  );
}

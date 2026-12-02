'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { RailOptions, RailTrain } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, useLoader, useTr } from '@/components/registry/hooks';
import { zonedToIso } from '../slots/ztime';
import { errText } from '../operations/useFacilityDay';

/** Nova composição (chegada ou partida) com a programação da ferrovia. */
export default function TrainDrawer({
  facilityId,
  date,
  tz,
  onClose,
  onSaved,
}: {
  facilityId: string;
  date: string;
  tz: string;
  onClose: () => void;
  onSaved: (t: RailTrain) => void | Promise<void>;
}) {
  const t = useTranslations('rail');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const opts = useLoader<RailOptions>(() => apiRequest(locale, '/rail/options'), [locale]);
  const o = opts.data;
  const [f, setF] = useState({
    direction: 'outbound' as 'inbound' | 'outbound',
    trainCode: '',
    time: '20:00',
    operatorCompanyId: '',
    originStation: '',
    destinationStation: '',
    maxGrossT: '',
    locomotiveIds: [] as string[],
    notes: '',
  });
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setDirty(true);
    setF((x) => ({ ...x, [k]: v }));
  };
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const cls = (k: string) => `input${errors[k] ? ' input--error' : ''}`;
  const close = () => confirmDiscard(dirty, tAll('common.unsavedChanges')) && onClose();
  const locos = (o?.locomotives ?? []).filter((l) => !f.operatorCompanyId || l.operatorId === f.operatorCompanyId);

  const save = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const body = {
        facilityId,
        direction: f.direction,
        trainCode: f.trainCode,
        scheduledAt: zonedToIso(`${date}T${f.time || '00:00'}`, tz),
        operatorCompanyId: f.operatorCompanyId,
        originStation: f.originStation,
        destinationStation: f.destinationStation,
        maxGrossT: f.maxGrossT === '' ? null : Number(f.maxGrossT),
        locomotiveIds: f.locomotiveIds.filter((id) => locos.some((l) => l.id === id)),
        notes: f.notes,
      };
      await onSaved(await apiRequest<RailTrain>(locale, '/rail/trains', { method: 'POST', body }));
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(errText(e, tr));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="drawer" aria-label={t('drawer.title')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{t('drawer.title')}</h2>
          <div className="muted small">{t('drawer.subtitle')}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={close}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <fieldset className="drawer__body pad stack" disabled={busy || !o}>
        <div className="day-picker" role="radiogroup" aria-label={t('drawer.direction')}>
          {(['outbound', 'inbound'] as const).map((x) => (
            <button key={x} type="button" role="radio" aria-checked={f.direction === x} className={f.direction === x ? 'day-chip day-chip--on' : 'day-chip'} onClick={() => set('direction', x)}>
              {t(`train.dir.${x}`)}
            </button>
          ))}
        </div>
        <div className="form-grid form-grid--flush form-grid--3">
          <label className="field">
            <span>
              {t('drawer.code')}
              <b className="req"> *</b>
            </span>
            <input className={`${cls('trainCode')} mono`} value={f.trainCode} maxLength={20} placeholder="TRM-4550" onChange={(e) => set('trainCode', e.target.value.toUpperCase())} />
            {err('trainCode')}
          </label>
          <label className="field">
            <span>{t(`drawer.time.${f.direction}`)}</span>
            <input className="input" type="time" step={600} value={f.time} onChange={(e) => set('time', e.target.value)} />
          </label>
          <label className="field">
            <span>{t('drawer.maxGross')}</span>
            <input className={cls('maxGrossT')} type="number" min={100} value={f.maxGrossT} placeholder="t" onChange={(e) => set('maxGrossT', e.target.value)} />
            {err('maxGrossT')}
          </label>
          <label className="field">
            <span>{t('drawer.operator')}</span>
            <select className={cls('operatorCompanyId')} value={f.operatorCompanyId} onChange={(e) => set('operatorCompanyId', e.target.value)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {o?.operators.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            {err('operatorCompanyId')}
          </label>
          <label className="field">
            <span>{t('drawer.origin')}</span>
            <input className="input" value={f.originStation} maxLength={120} onChange={(e) => set('originStation', e.target.value)} />
          </label>
          <label className="field">
            <span>{t('drawer.destination')}</span>
            <input className="input" value={f.destinationStation} maxLength={120} onChange={(e) => set('destinationStation', e.target.value)} />
          </label>
          <fieldset className="field field--wide rl-locos">
            <legend>{t('drawer.locomotives')}</legend>
            {locos.length === 0 && <span className="small muted">{t('drawer.noLocos')}</span>}
            {locos.map((l) => (
              <label key={l.id} className="check">
                <input
                  type="checkbox"
                  checked={f.locomotiveIds.includes(l.id)}
                  onChange={(e) => set('locomotiveIds', e.target.checked ? [...f.locomotiveIds, l.id] : f.locomotiveIds.filter((x) => x !== l.id))}
                />{' '}
                LOC {l.label}
              </label>
            ))}
            {err('locomotiveIds')}
          </fieldset>
          <label className="field field--wide">
            <span>{t('drawer.notes')}</span>
            <input className="input" value={f.notes} maxLength={500} onChange={(e) => set('notes', e.target.value)} />
          </label>
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void save()}>
            {busy ? tAll('common.loading') : t('drawer.save')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {tAll('common.cancel')}
          </button>
        </div>
      </fieldset>
    </aside>
  );
}

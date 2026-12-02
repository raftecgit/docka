'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { DryOp, DryOptions } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, useLoader, useTr } from '@/components/registry/hooks';
import { zonedToIso } from '../slots/ztime';
import { errText } from './useFacilityDay';

/** Novo caminhão graneleiro: recebimento (tombador) ou expedição (bica/tulha). */
export default function DryOpDrawer({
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
  onSaved: (o: DryOp) => void | Promise<void>;
}) {
  const t = useTranslations('drybulk');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const opts = useLoader<DryOptions>(() => apiRequest(locale, '/dry-bulk/options'), [locale]);
  const o = opts.data;
  const [f, setF] = useState({ direction: 'unload' as 'load' | 'unload', time: '16:00', plate: '', productId: '', ownerCompanyId: '', carrierCompanyId: '', driverName: '', document: '', plannedT: '' });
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

  const save = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const body = {
        facilityId,
        direction: f.direction,
        scheduledAt: zonedToIso(`${date}T${f.time || '00:00'}`, tz),
        vehiclePlate: f.plate,
        productId: f.productId,
        ownerCompanyId: f.ownerCompanyId,
        carrierCompanyId: f.carrierCompanyId,
        driverName: f.driverName,
        document: f.document,
        plannedT: f.plannedT === '' ? undefined : Number(f.plannedT.replace(',', '.')),
      };
      await onSaved(await apiRequest<DryOp>(locale, '/dry-bulk/ops', { method: 'POST', body }));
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
          <div className="muted small">{t(`drawer.subtitle.${f.direction}`)}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={close}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <fieldset className="drawer__body pad stack" disabled={busy || !o}>
        <div className="day-picker" role="radiogroup" aria-label={t('drawer.direction')}>
          {(['unload', 'load'] as const).map((x) => (
            <button key={x} type="button" role="radio" aria-checked={f.direction === x} className={f.direction === x ? 'day-chip day-chip--on' : 'day-chip'} onClick={() => set('direction', x)}>
              {t(`dir.${x}`)}
            </button>
          ))}
        </div>
        <div className="form-grid form-grid--flush form-grid--3">
          <label className="field">
            <span>{t('drawer.time')}</span>
            <input className="input" type="time" step={900} value={f.time} onChange={(e) => set('time', e.target.value)} />
          </label>
          <label className="field">
            <span>
              {t('drawer.plate')}
              <b className="req"> *</b>
            </span>
            <input className={`${cls('vehiclePlate')} mono`} value={f.plate} maxLength={8} placeholder="ABC1D23" onChange={(e) => set('plate', e.target.value.toUpperCase())} />
            {err('vehiclePlate')}
          </label>
          <label className="field">
            <span>
              {t(`drawer.planned.${f.direction}`)}
              <b className="req"> *</b>
            </span>
            <input className={cls('plannedT')} inputMode="decimal" value={f.plannedT} placeholder="t" onChange={(e) => set('plannedT', e.target.value)} />
            {err('plannedT')}
          </label>
          <label className="field">
            <span>
              {t('drawer.product')}
              <b className="req"> *</b>
            </span>
            <select className={cls('productId')} value={f.productId} onChange={(e) => set('productId', e.target.value)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {o?.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            {err('productId')}
          </label>
          <label className="field field--wide">
            <span>{t('drawer.owner')}</span>
            <select className={cls('ownerCompanyId')} value={f.ownerCompanyId} onChange={(e) => set('ownerCompanyId', e.target.value)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {o?.owners.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            {err('ownerCompanyId')}
          </label>
          <label className="field">
            <span>{t('drawer.carrier')}</span>
            <select className="input" value={f.carrierCompanyId} onChange={(e) => set('carrierCompanyId', e.target.value)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {o?.carriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('drawer.driver')}</span>
            <input className="input" value={f.driverName} maxLength={120} onChange={(e) => set('driverName', e.target.value)} />
          </label>
          <label className="field">
            <span>{t('drawer.document')}</span>
            <input className="input" value={f.document} maxLength={120} placeholder={t(`drawer.documentHint.${f.direction}`)} onChange={(e) => set('document', e.target.value)} />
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

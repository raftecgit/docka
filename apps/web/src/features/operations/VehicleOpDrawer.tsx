'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { isVin, type VehicleOpDetail, type VehicleOptions } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, useLoader, useTr } from '@/components/registry/hooks';
import { zonedToIso } from '../slots/ztime';
import { errText } from './useFacilityDay';

const CATS = ['light', 'van', 'truck', 'bus', 'tractor', 'harvester', 'sprayer', 'construction', 'other_heavy'] as const;

/** Agendar cegonha (descarga de exportação) ou retirada de importação. */
export default function VehicleOpDrawer({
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
  onSaved: (o: VehicleOpDetail) => void | Promise<void>;
}) {
  const t = useTranslations('vehicleYard');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const opts = useLoader<VehicleOptions>(() => apiRequest(locale, `/vehicle-yard/options?facilityId=${facilityId}`), [locale, facilityId]);
  const o = opts.data;
  const [f, setF] = useState({ direction: 'unload' as 'unload' | 'load', time: '16:00', plate: '', carrierCompanyId: '', driverName: '', vesselVisitId: '', laneUnitId: '', vins: '', category: 'light' as (typeof CATS)[number] });
  const [picked, setPicked] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setDirty(true);
    setF((x) => ({ ...x, [k]: v }));
  };
  const lines = useMemo(
    () =>
      f.vins
        .split(/\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [vin, ...rest] = l.split(/[\s;,]+/);
          return { vin: vin.toUpperCase(), model: rest.join(' ') || null };
        }),
    [f.vins],
  );
  const badVins = lines.filter((l) => !isVin(l.vin)).map((l) => l.vin);
  const imports = (o?.importVehicles ?? []).filter((v) => !f.laneUnitId || o?.lanes.find((l) => l.id === f.laneUnitId)?.code === v.lane);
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
        carrierCompanyId: f.carrierCompanyId,
        driverName: f.driverName,
        vesselVisitId: f.vesselVisitId,
        laneUnitId: f.laneUnitId,
        vehicles: f.direction === 'unload' ? lines.map((l) => ({ ...l, category: f.category })) : [],
        vehicleIds: f.direction === 'load' ? picked : [],
      };
      await onSaved(await apiRequest<VehicleOpDetail>(locale, '/vehicle-yard/ops', { method: 'POST', body }));
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(errText(e, tr));
    } finally {
      setBusy(false);
    }
  };
  const vinErr = Object.entries(errors).find(([k]) => k.startsWith('vehicles'))?.[1];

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
          {(['unload', 'load'] as const).map((x) => (
            <button key={x} type="button" role="radio" aria-checked={f.direction === x} className={f.direction === x ? 'day-chip day-chip--on' : 'day-chip'} onClick={() => set('direction', x)}>
              {t(`dirLong.${x}`)}
            </button>
          ))}
        </div>
        <div className="form-grid form-grid--flush form-grid--3">
          <label className="field">
            <span>{t('drawer.time')}</span>
            <input className={cls('scheduledAt')} type="time" step={900} value={f.time} onChange={(e) => set('time', e.target.value)} />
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
            <span>{t('drawer.carrier')}</span>
            <select className={cls('carrierCompanyId')} value={f.carrierCompanyId} onChange={(e) => set('carrierCompanyId', e.target.value)}>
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
          <label className="field field--wide">
            <span>{t('drawer.vessel')}</span>
            <select className={cls('vesselVisitId')} value={f.vesselVisitId} onChange={(e) => set('vesselVisitId', e.target.value)}>
              <option value="">{t('drawer.noVessel')}</option>
              {o?.vessels.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field field--wide">
            <span>
              {t('drawer.lane')}
              {f.direction === 'unload' && <b className="req"> *</b>}
            </span>
            <select className={cls('laneUnitId')} value={f.laneUnitId} onChange={(e) => set('laneUnitId', e.target.value)}>
              <option value="">{f.direction === 'load' ? t('drawer.anyLane') : tAll('catalog.common.choose')}</option>
              {o?.lanes.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} · {l.label ?? t('flow.free')} · {t('drawer.free', { count: l.free })}
                </option>
              ))}
            </select>
            {err('laneUnitId')}
          </label>
        </div>

        {f.direction === 'unload' ? (
          <div className="stack">
            <label className="field">
              <span>
                {t('drawer.vins')}
                <b className="req"> *</b>
              </span>
              <textarea className={`input mono${vinErr || badVins.length ? ' input--error' : ''}`} rows={6} value={f.vins} placeholder={t('drawer.vinsHint')} onChange={(e) => set('vins', e.target.value)} />
              <small className="muted">{t('drawer.vinsCount', { count: lines.length })}</small>
              {badVins.length > 0 && <small className="field__error">{t('drawer.badVins', { vins: badVins.slice(0, 3).join(', ') })}</small>}
              {vinErr && <small className="field__error">{tr(vinErr)}</small>}
            </label>
            <label className="field">
              <span>{t('drawer.category')}</span>
              <select className="input" value={f.category} onChange={(e) => set('category', e.target.value as (typeof CATS)[number])}>
                {CATS.map((c) => (
                  <option key={c} value={c}>
                    {t(`cat.${c}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <div className="field">
            <span>
              {t('drawer.pick', { count: picked.length })}
              <b className="req"> *</b>
            </span>
            {err('vehicleIds')}
            <div className="ops-pick">
              {imports.length === 0 && <span className="small muted">{t('drawer.noImports')}</span>}
              {imports.slice(0, 120).map((v) => (
                <label key={v.id} className="check small">
                  <input
                    type="checkbox"
                    checked={picked.includes(v.id)}
                    disabled={!picked.includes(v.id) && picked.length >= 12}
                    onChange={(e) => {
                      setDirty(true);
                      setPicked((p) => (e.target.checked ? [...p, v.id] : p.filter((x) => x !== v.id)));
                    }}
                  />
                  <span>
                    <span className="mono">{v.vin}</span> · {v.model ?? '—'} · {v.lane ?? '—'}
                    {!v.released && <span className="badge badge--wh-st-blocked"> {t('notReleased')}</span>}
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="row-actions">
          <button type="button" className="btn btn-primary" disabled={f.direction === 'unload' && badVins.length > 0} onClick={() => void save()}>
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

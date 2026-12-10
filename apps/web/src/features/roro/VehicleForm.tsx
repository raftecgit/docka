'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  RORO_FLOWS,
  RORO_UNIT_TYPES,
  VEHICLE_FIELDS_AFTER_ARRIVAL,
  computeCeu,
  normalizeVin,
  type RoroFacility,
  type RoroUnitType,
  type RoroVehicle,
} from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useDebounced, useLoader } from '@/components/registry/hooks';

import { Field, useApiErrors } from './ui';

type Opt = { id: string; label: string };
type Options = { visits: Opt[]; owners: Opt[]; lines: Opt[]; ports: Opt[] } | null;
type VinCheck = { vin: string; format: boolean; checkDigitOk: boolean | null; expectedCheckDigit: string | null; make: string | null; country: string | null };

const s = (v: unknown) => (v == null ? '' : String(v));
const blank = {
  vin: '', tempId: false, make: '', model: '', color: '', plate: '', isUsed: false, unitType: 'car' as RoroUnitType, lengthM: '', widthM: '', heightM: '', weightKg: '',
  flow: 'export', vesselVisitId: '', pol: '', via: '', pod: '', blBooking: '', consigneeId: '', shipperId: '', lineId: '', freeDays: '', keyTag: '', keyLocation: '',
  keyCount: '', noKey: false,
};
type Form = typeof blank;
const fromVehicle = (v: RoroVehicle): Form => ({
  vin: v.vin, tempId: v.tempId, make: s(v.make), model: s(v.model), color: s(v.color), plate: s(v.plate), isUsed: v.isUsed, unitType: v.unitType, lengthM: s(v.lengthM),
  widthM: s(v.widthM), heightM: s(v.heightM), weightKg: s(v.weightKg), flow: v.flow, vesselVisitId: s(v.vesselVisitId), pol: s(v.pol), via: s(v.via), pod: s(v.pod),
  blBooking: s(v.blBooking), consigneeId: s(v.consignee?.id), shipperId: s(v.shipper?.id), lineId: s(v.line?.id), freeDays: s(v.freeDays), keyTag: s(v.keyTag),
  keyLocation: s(v.keyLocation), keyCount: s(v.keyCount), noKey: v.noKey,
});

/** Cadastro (aviso) e alteração de um veículo. Depois que chega, só placa, cor, chave e free days mudam. */
export default function VehicleForm({ facility, options, vehicle, onDone, onCancel }: { facility: RoroFacility; options: Options; vehicle: RoroVehicle | null; onDone: (v: RoroVehicle, msg: string) => void; onCancel: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const fmt = useFormatter();
  const initial = vehicle ? fromVehicle(vehicle) : blank;
  const [f, setF] = useState<Form>(initial);
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const flag = (k: keyof Form) => (e: { target: { checked: boolean } }) => setF((x) => ({ ...x, [k]: e.target.checked }));
  const advised = !vehicle || vehicle.status === 'expected';
  const locked = (k: keyof Form) => !advised && !(VEHICLE_FIELDS_AFTER_ARRIVAL as readonly string[]).includes(k);

  const vin = useDebounced(normalizeVin(f.vin), 300);
  const check = useLoader<VinCheck | null>(() => (!vehicle && !f.tempId && vin.length >= 3 ? apiRequest(locale, `/roro/vin-check?vin=${encodeURIComponent(vin)}`) : Promise.resolve(null)), [locale, vin, f.tempId, !!vehicle]);
  const c = check.data;
  const num = (v: string) => (v ? Number(v.replace(',', '.')) : null);
  const ceu = computeCeu(f.unitType, num(f.lengthM), num(f.widthM));

  const payload = () => {
    const all: Record<string, unknown> = {
      ...f,
      make: f.make || (c?.make ?? null),
      lengthM: f.lengthM || null, widthM: f.widthM || null, heightM: f.heightM || null, weightKg: f.weightKg || null, freeDays: f.freeDays || null, keyCount: f.keyCount || null,
    };
    if (!vehicle) return { ...all, facilityId: facility.id };
    // na alteração, só o que mudou e o que ainda pode mudar
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(blank) as (keyof Form)[]) {
      if (['vin', 'tempId', 'flow'].includes(k) || locked(k)) continue;
      if (String(f[k]) !== String(initial[k])) out[k] = all[k] === '' ? null : all[k];
    }
    return out;
  };
  const save = async () => {
    setBusy(true);
    err.clear();
    try {
      const v = vehicle
        ? await apiRequest<RoroVehicle>(locale, `/roro/vehicles/${vehicle.id}`, { method: 'PATCH', body: payload() })
        : await apiRequest<RoroVehicle>(locale, '/roro/vehicles', { method: 'POST', body: payload() });
      onDone(v, vehicle ? t('toast.updated') : t('toast.created', { vin: v.vin }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };

  const text = (k: keyof Form, max: number, cls = '') => (
    <input className={`input ${cls}`} maxLength={max} value={String(f[k])} onChange={set(k)} disabled={locked(k)} aria-invalid={!!err.fields[k]} />
  );
  const select = (k: keyof Form, opts: Opt[] | undefined) => (
    <select className="input" value={String(f[k])} onChange={set(k)} disabled={locked(k)} aria-invalid={!!err.fields[k]}>
      <option value="">—</option>
      {opts?.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
  const vinHint = f.tempId
    ? t('form.tempIdHint')
    : c && c.vin.length === 17
      ? !c.format
        ? null
        : c.checkDigitOk
          ? t('form.vinOk', { make: c.make ?? t('form.makeUnknown') })
          : t(facility.requireCheckDigit ? 'form.vinCheckDigitBlock' : 'form.vinCheckDigit', { expected: c.expectedCheckDigit ?? '?' })
      : t('form.vinHint');

  return (
    <div className="roro-form">
      {!advised && <div className="alert alert-warn">{t('form.lockedHint')}</div>}
      <fieldset className="roro-fieldset">
        <legend>{t('detail.identification')}</legend>
        <div className="form-grid form-grid--flush form-grid--3">
          <Field label={f.tempId ? t('fields.tempId') : 'VIN'} error={err.fields.vin} hint={vinHint} wide>
            <div className="input-row">
              <input
                className="input mono"
                maxLength={f.tempId ? 20 : 21}
                value={f.vin}
                onChange={(e) => (setF((x) => ({ ...x, vin: e.target.value.toUpperCase() })), err.fields.vin && err.clear())}
                disabled={!!vehicle}
                aria-invalid={!!err.fields.vin || (!!c && c.vin.length === 17 && c.checkDigitOk === false && facility.requireCheckDigit)}
                autoFocus={!vehicle}
              />
              {!vehicle && (
                <label className="check">
                  <input type="checkbox" checked={f.tempId} onChange={flag('tempId')} /> {t('fields.noVin')}
                </label>
              )}
            </div>
          </Field>
          <Field label={t('fields.make')} error={err.fields.make}>
            <input className="input" maxLength={60} value={f.make} placeholder={c?.make ?? ''} onChange={set('make')} disabled={locked('make')} />
          </Field>
          <Field label={t('fields.model')} error={err.fields.model}>
            {text('model', 80)}
          </Field>
          <Field label={t('fields.color')} error={err.fields.color}>
            {text('color', 40)}
          </Field>
          <Field label={t('fields.plate')} error={err.fields.plate}>
            {text('plate', 10, 'mono')}
          </Field>
          <Field label={t('fields.unitType')} error={err.fields.unitType}>
            <select className="input" value={f.unitType} onChange={set('unitType')} disabled={locked('unitType')}>
              {RORO_UNIT_TYPES.map((u) => (
                <option key={u} value={u}>
                  {t(`unitTypes.${u}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('fields.condition')}>
            <label className="check">
              <input type="checkbox" checked={f.isUsed} onChange={flag('isUsed')} disabled={locked('isUsed')} /> {t('fields.used')}
            </label>
          </Field>
          <Field label={t('fields.lengthM')} error={err.fields.lengthM}>
            {text('lengthM', 6, 'num')}
          </Field>
          <Field label={t('fields.widthM')} error={err.fields.widthM}>
            {text('widthM', 5, 'num')}
          </Field>
          <Field label={t('fields.heightM')} error={err.fields.heightM}>
            {text('heightM', 5, 'num')}
          </Field>
          <Field label={t('fields.weightKg')} error={err.fields.weightKg}>
            {text('weightKg', 7, 'num')}
          </Field>
          <Field label="CEU" hint={f.lengthM && f.widthM ? t('form.ceuCalc') : t('form.ceuDefault')}>
            <output className="input input--readonly">{fmt.number(ceu, { maximumFractionDigits: 2 })}</output>
          </Field>
        </div>
      </fieldset>
      <fieldset className="roro-fieldset">
        <legend>{t('detail.routing')}</legend>
        <div className="form-grid form-grid--flush form-grid--3">
          <Field label={t('fields.flow')} error={err.fields.flow}>
            <select className="input" value={f.flow} onChange={set('flow')} disabled={!!vehicle}>
              {RORO_FLOWS.map((x) => (
                <option key={x} value={x}>
                  {t(`flows.${x}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('fields.vessel')} error={err.fields.vesselVisitId}>
            {select('vesselVisitId', options?.visits)}
          </Field>
          <Field label={t('fields.blBooking')} error={err.fields.blBooking}>
            {text('blBooking', 30, 'mono')}
          </Field>
          <Field label="POL" error={err.fields.pol}>
            {select('pol', options?.ports)}
          </Field>
          <Field label={t('fields.via')} error={err.fields.via}>
            {select('via', options?.ports)}
          </Field>
          <Field label="POD" error={err.fields.pod}>
            {select('pod', options?.ports)}
          </Field>
          <Field label={t('fields.consignee')} error={err.fields.consigneeId}>
            {select('consigneeId', options?.owners)}
          </Field>
          <Field label={t('fields.shipper')} error={err.fields.shipperId}>
            {select('shipperId', options?.owners)}
          </Field>
          <Field label={t('fields.line')} error={err.fields.lineId}>
            {select('lineId', options?.lines)}
          </Field>
          <Field label={t('fields.freeDays')} error={err.fields.freeDays}>
            {text('freeDays', 3, 'num')}
          </Field>
        </div>
      </fieldset>
      <fieldset className="roro-fieldset">
        <legend>{t('detail.keys')}</legend>
        <div className="form-grid form-grid--flush form-grid--3">
          <Field label={t('fields.keyTag')} error={err.fields.keyTag}>
            {text('keyTag', 30, 'mono')}
          </Field>
          <Field label={t('fields.keyLocation')} error={err.fields.keyLocation}>
            {text('keyLocation', 60)}
          </Field>
          <Field label={t('fields.keyCount')} error={err.fields.keyCount}>
            <div className="input-row">
              <input className="input num" maxLength={1} value={f.keyCount} onChange={set('keyCount')} disabled={f.noKey} aria-invalid={!!err.fields.keyCount} />
              <label className="check">
                <input type="checkbox" checked={f.noKey} onChange={(e) => setF((x) => ({ ...x, noKey: e.target.checked, keyCount: e.target.checked ? '' : x.keyCount }))} /> {t('fields.noKey')}
              </label>
            </div>
          </Field>
        </div>
      </fieldset>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !f.vin.trim()} onClick={() => void save()}>
          {vehicle ? t('form.save') : t('form.create')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

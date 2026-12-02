'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CNH_CATEGORIES, ID_DOCUMENT_TYPES, NATIONALITIES, TRAILER_TYPES, VEHICLE_TYPES, type DriverDetail, type VehicleDetail } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, useTr } from '@/components/registry/hooks';
import { errText } from '../operations/useFacilityDay';

function useDrawerForm<T extends Record<string, string>>(initial: T) {
  const [f, setF] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof T, v: string) => {
    setDirty(true);
    setF((x) => ({ ...x, [k]: v }));
  };
  return { f, set, dirty, errors, setErrors, error, setError, busy, setBusy };
}

/** Cadastro de motorista pela transportadora: fica "em análise" até o terminal conferir os documentos. */
export function PortalDriverDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: (d: DriverDetail & { linked: boolean }) => void | Promise<void> }) {
  const t = useTranslations('portal');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const s = useDrawerForm({ fullName: '', nationality: 'BR', cpf: '', idDocumentType: 'DNI', idDocumentNumber: '', phone: '', cnhNumber: '', cnhCategory: 'E', cnhExpiresOn: '', moppExpiresOn: '' });
  const { f, set, errors } = s;
  const br = f.nationality === 'BR';
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const cls = (k: string) => `input${errors[k] ? ' input--error' : ''}`;
  const close = () => confirmDiscard(s.dirty, tAll('common.unsavedChanges')) && onClose();
  const save = async () => {
    s.setBusy(true);
    s.setErrors({});
    s.setError(null);
    try {
      const body = {
        fullName: f.fullName,
        nationality: f.nationality,
        ...(br ? { cpf: f.cpf } : { idDocumentType: f.idDocumentType, idDocumentNumber: f.idDocumentNumber }),
        phone: f.phone,
        cnhNumber: f.cnhNumber,
        cnhCategory: f.cnhCategory,
        cnhExpiresOn: f.cnhExpiresOn,
        licenseCountry: f.nationality,
        moppExpiresOn: f.moppExpiresOn,
        locale,
      };
      await onSaved(await apiRequest<DriverDetail & { linked: boolean }>(locale, '/portal/drivers', { method: 'POST', body }));
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) s.setErrors(e.error.fields);
      s.setError(errText(e, tr));
    } finally {
      s.setBusy(false);
    }
  };
  return (
    <aside className="drawer" aria-label={t('drivers.drawerTitle')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{t('drivers.drawerTitle')}</h2>
          <div className="muted small">{t('drivers.drawerHint')}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={close}>
          ✕
        </button>
      </div>
      {s.error && <div className="alert alert-error">{s.error}</div>}
      <fieldset className="drawer__body pad stack" disabled={s.busy}>
        <div className="form-grid form-grid--flush form-grid--3">
          <label className="field field--wide">
            <span>
              {tAll('drivers.fields.fullName')}
              <b className="req"> *</b>
            </span>
            <input className={cls('fullName')} value={f.fullName} maxLength={160} onChange={(e) => set('fullName', e.target.value)} />
            {err('fullName')}
          </label>
          <label className="field">
            <span>{tAll('drivers.fields.nationality')}</span>
            <select className="input" value={f.nationality} onChange={(e) => set('nationality', e.target.value)}>
              {NATIONALITIES.map((x) => (
                <option key={x} value={x}>
                  {tAll(`drivers.countries.${x}` as never)}
                </option>
              ))}
            </select>
          </label>
          {br ? (
            <label className="field">
              <span>
                CPF
                <b className="req"> *</b>
              </span>
              <input className={`${cls('cpf')} mono`} inputMode="numeric" value={f.cpf} maxLength={14} placeholder="000.000.000-00" onChange={(e) => set('cpf', e.target.value)} />
              {err('cpf')}
            </label>
          ) : (
            <>
              <label className="field">
                <span>{tAll('drivers.fields.idDocumentType')}</span>
                <select className="input" value={f.idDocumentType} onChange={(e) => set('idDocumentType', e.target.value)}>
                  {ID_DOCUMENT_TYPES.filter((x) => x !== 'CPF').map((x) => (
                    <option key={x} value={x}>
                      {tAll(`drivers.idTypes.${x}` as never)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>
                  {tAll('drivers.fields.idDocumentNumber')}
                  <b className="req"> *</b>
                </span>
                <input className={`${cls('idDocumentNumber')} mono`} value={f.idDocumentNumber} maxLength={30} onChange={(e) => set('idDocumentNumber', e.target.value)} />
                {err('idDocumentNumber')}
              </label>
            </>
          )}
          <label className="field">
            <span>
              {tAll('drivers.fields.phone')}
              <b className="req"> *</b>
            </span>
            <input className={cls('phone')} inputMode="tel" value={f.phone} maxLength={30} placeholder="(13) 99999-0000" onChange={(e) => set('phone', e.target.value)} />
            {err('phone')}
          </label>
          <label className="field">
            <span>
              {tAll('drivers.fields.cnhNumber')}
              <b className="req"> *</b>
            </span>
            <input className={`${cls('cnhNumber')} mono`} value={f.cnhNumber} maxLength={20} onChange={(e) => set('cnhNumber', e.target.value)} />
            {err('cnhNumber')}
          </label>
          <label className="field">
            <span>{tAll('drivers.fields.cnhCategory')}</span>
            <select className={cls('cnhCategory')} value={f.cnhCategory} onChange={(e) => set('cnhCategory', e.target.value)}>
              {CNH_CATEGORIES.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>
              {tAll('drivers.fields.cnhExpiresOn')}
              <b className="req"> *</b>
            </span>
            <input className={cls('cnhExpiresOn')} type="date" value={f.cnhExpiresOn} onChange={(e) => set('cnhExpiresOn', e.target.value)} />
            {err('cnhExpiresOn')}
          </label>
          <label className="field">
            <span>{t('drivers.mopp')}</span>
            <input className={cls('moppExpiresOn')} type="date" value={f.moppExpiresOn} onChange={(e) => set('moppExpiresOn', e.target.value)} />
            {err('moppExpiresOn')}
          </label>
        </div>
        <p className="small muted">{t('drivers.drawerNote')}</p>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void save()}>
            {s.busy ? tAll('common.loading') : t('save')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {tAll('common.cancel')}
          </button>
        </div>
      </fieldset>
    </aside>
  );
}

/** Cadastro de cavalo, caminhão ou carreta da transportadora. */
export function PortalVehicleDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: (v: VehicleDetail) => void | Promise<void> }) {
  const t = useTranslations('portal');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const s = useDrawerForm({ kind: 'vehicle', plate: '', type: 'tractor', renavam: '' });
  const { f, set, errors } = s;
  const types: readonly string[] = f.kind === 'vehicle' ? VEHICLE_TYPES : TRAILER_TYPES;
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const cls = (k: string) => `input${errors[k] ? ' input--error' : ''}`;
  const close = () => confirmDiscard(s.dirty, tAll('common.unsavedChanges')) && onClose();
  const save = async () => {
    s.setBusy(true);
    s.setErrors({});
    s.setError(null);
    try {
      const body = { kind: f.kind, plate: f.plate, type: f.type, renavam: f.renavam };
      await onSaved(await apiRequest<VehicleDetail>(locale, '/portal/vehicles', { method: 'POST', body }));
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) s.setErrors(e.error.fields);
      s.setError(errText(e, tr));
    } finally {
      s.setBusy(false);
    }
  };
  return (
    <aside className="drawer" aria-label={t('vehicles.drawerTitle')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{t('vehicles.drawerTitle')}</h2>
          <div className="muted small">{t('vehicles.drawerHint')}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={close}>
          ✕
        </button>
      </div>
      {s.error && <div className="alert alert-error">{s.error}</div>}
      <fieldset className="drawer__body pad stack" disabled={s.busy}>
        <div className="day-picker" role="radiogroup" aria-label={t('vehicles.kind')}>
          {(['vehicle', 'trailer'] as const).map((x) => (
            <button
              key={x}
              type="button"
              role="radio"
              aria-checked={f.kind === x}
              className={f.kind === x ? 'day-chip day-chip--on' : 'day-chip'}
              onClick={() => {
                set('kind', x);
                set('type', x === 'vehicle' ? 'tractor' : 'chassis_40');
              }}
            >
              {tAll(`vehicles.kinds.${x}`)}
            </button>
          ))}
        </div>
        <div className="form-grid form-grid--flush form-grid--3">
          <label className="field">
            <span>
              {tAll('vehicles.fields.plate')}
              <b className="req"> *</b>
            </span>
            <input className={`${cls('plate')} mono`} value={f.plate} maxLength={8} placeholder="ABC1D23" onChange={(e) => set('plate', e.target.value.toUpperCase())} />
            {err('plate')}
          </label>
          <label className="field">
            <span>{tAll('vehicles.fields.type')}</span>
            <select className={cls('type')} value={f.type} onChange={(e) => set('type', e.target.value)}>
              {types.map((x) => (
                <option key={x} value={x}>
                  {tAll(`vehicles.types.${x}` as never)}
                </option>
              ))}
            </select>
            {err('type')}
          </label>
          <label className="field">
            <span>{tAll('vehicles.fields.renavam')}</span>
            <input className={`${cls('renavam')} mono`} inputMode="numeric" value={f.renavam} maxLength={11} onChange={(e) => set('renavam', e.target.value)} />
            {err('renavam')}
          </label>
        </div>
        <p className="small muted">{t('vehicles.drawerNote')}</p>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void save()}>
            {s.busy ? tAll('common.loading') : t('save')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {tAll('common.cancel')}
          </button>
        </div>
      </fieldset>
    </aside>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CONSTRAINT_TYPES, type ConstraintType, type RefOption, type SlotType } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useTr } from '@/components/registry/hooks';
import { zonedToIso } from './ztime';

type Result = { id: string; affectedSlots: number; overbooked: number; notified: { companies: number; users: number } };

export default function ConstraintDrawer({
  facilityId,
  tz,
  date,
  types,
  onClose,
  onCreated,
  onToast,
}: {
  facilityId: string;
  tz: string;
  date: string;
  types: SlotType[];
  onClose: () => void;
  onCreated: () => void;
  onToast: (m: string) => void;
}) {
  const t = useTranslations('slots');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [kind, setKind] = useState<ConstraintType>('capacity_reduction');
  const [operationTypeId, setOperationTypeId] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [startsAt, setStartsAt] = useState(`${date}T08:00`);
  const [endsAt, setEndsAt] = useState(`${date}T10:00`);
  const [value, setValue] = useState('10');
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(false);
  const [carriers, setCarriers] = useState<RefOption[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiRequest<RefOption[]>(locale, '/catalog-options/companies?type=trucking').then(setCarriers).catch(() => setCarriers([]));
  }, [locale]);

  const save = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const r = await apiRequest<Result>(locale, '/capacity-constraints', {
        method: 'POST',
        body: {
          facilityId,
          constraintType: kind,
          operationTypeId: operationTypeId || null,
          companyId: kind === 'company_quota' ? companyId || null : null,
          startsAt: zonedToIso(startsAt, tz),
          endsAt: zonedToIso(endsAt, tz),
          value: kind === 'closure' ? null : value === '' ? null : Number(value),
          reason,
          notifyAffected: kind !== 'company_quota' && notify,
        },
      });
      let msg = t('constraints.created', { count: r.affectedSlots });
      if (r.overbooked) msg += ` ${t('constraints.overbooked', { count: r.overbooked })}`;
      if (kind !== 'company_quota' && notify) msg += ` ${t('panel.notified', r.notified)}`;
      onToast(msg);
      onCreated();
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields as Record<string, string>);
      setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const cls = (k: string) => `input${errors[k] ? ' input--error' : ''}`;

  return (
    <aside className="drawer drawer--narrow" aria-label={t('constraints.title')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{t('constraints.title')}</h2>
          <div className="muted small">{t('constraints.subtitle')}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={onClose}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <fieldset className="drawer__body form-grid" disabled={busy}>
        <div className="field field--wide">
          <span>{t('fields.constraintType')}</span>
          <div className="segmented">
            {CONSTRAINT_TYPES.map((k) => (
              <button key={k} type="button" className={kind === k ? 'segmented__item segmented__item--on' : 'segmented__item'} aria-pressed={kind === k} onClick={() => setKind(k)}>
                {t(`constraintTypes.${k}`)}
              </button>
            ))}
          </div>
          <small className="muted">{t(kind === 'closure' ? 'hints.closure' : kind === 'capacity_reduction' ? 'hints.reduction' : 'hints.quota')}</small>
        </div>
        <label className="field field--wide">
          <span>{t('fields.operationTypeId')}</span>
          <select className="input" value={operationTypeId} onChange={(e) => setOperationTypeId(e.target.value)}>
            <option value="">{t('fields.allTypes')}</option>
            {types.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        {kind === 'company_quota' && (
          <label className="field field--wide">
            <span>
              {t('fields.companyId')}
              <b className="req"> *</b>
            </span>
            <select className={cls('companyId')} value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {carriers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            {err('companyId')}
          </label>
        )}
        <label className="field">
          <span>{t('fields.startsAt')}</span>
          <input className={cls('startsAt')} type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          {err('startsAt')}
        </label>
        <label className="field">
          <span>{t('fields.endsAt')}</span>
          <input className={cls('endsAt')} type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
          {err('endsAt')}
        </label>
        {kind !== 'closure' && (
          <label className="field">
            <span>
              {t('fields.value')}
              <b className="req"> *</b>
            </span>
            <input className={cls('value')} inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))} />
            {err('value')}
          </label>
        )}
        <label className="field field--wide">
          <span>
            {t('fields.reason')}
            <b className="req"> *</b>
          </span>
          <input className={cls('reason')} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          {err('reason')}
        </label>
        {kind !== 'company_quota' && (
          <label className="field switch field--wide">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            <span>{t('fields.notifyAffected')}</span>
          </label>
        )}
      </fieldset>
      <div className="panel__foot">
        <button type="button" className="btn" onClick={onClose}>
          {tAll('common.cancel')}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? tAll('common.loading') : t('constraints.save')}
        </button>
      </div>
    </aside>
  );
}

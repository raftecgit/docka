'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { LOT_DOC_TYPES, WH_JOB_TYPES, WH_UOMS, usesContainer, type WhJob, type WhJobType, type WhOptions } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, errorCode, useLoader, useTr } from '@/components/registry/hooks';
import { hm, zonedToIso } from '../slots/ztime';

type Form = {
  jobType: WhJobType;
  time: string;
  clientCompanyId: string;
  lotId: string;
  description: string;
  packaging: string;
  customsDocType: (typeof LOT_DOC_TYPES)[number];
  customsDocNumber: string;
  grossWeightKg: string;
  isDangerous: boolean;
  imoClass: string;
  needsCold: boolean;
  qty: string;
  uom: (typeof WH_UOMS)[number];
  yardInventoryId: string;
  appointmentId: string;
  vehiclePlate: string;
  targetUnitId: string;
  team: string;
  notes: string;
};

/** Novo trabalho do armazém: entrega, retirada, ova ou desova. */
export default function JobDrawer({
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
  onSaved: (j: WhJob) => void | Promise<void>;
}) {
  const t = useTranslations('warehouse');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const opts = useLoader<WhOptions>(() => apiRequest(locale, `/warehouse/options?facilityId=${facilityId}&date=${date}`), [locale, facilityId, date]);
  const [form, setForm] = useState<Form>({
    jobType: 'receive',
    time: '15:00',
    clientCompanyId: '',
    lotId: '',
    description: '',
    packaging: '',
    customsDocType: 'none',
    customsDocNumber: '',
    grossWeightKg: '',
    isDangerous: false,
    imoClass: '',
    needsCold: false,
    qty: '',
    uom: 'vol',
    yardInventoryId: '',
    appointmentId: '',
    vehiclePlate: '',
    targetUnitId: '',
    team: '',
    notes: '',
  });
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const o = opts.data;
  const newLot = form.jobType === 'receive' || form.jobType === 'unstuff';
  const container = usesContainer(form.jobType);
  const lot = o?.lots.find((l) => l.id === form.lotId);
  const containers = useMemo(
    () =>
      (o?.containers ?? []).filter((c) =>
        form.jobType === 'unstuff' ? ['awaiting_unstuff', 'import_full', 'customs_hold'].includes(c.status) : ['empty_for_stuffing', 'unstuffed_empty', 'empty_available'].includes(c.status),
      ),
    [o, form.jobType],
  );
  useEffect(() => {
    // retirada/ova: origem padrão = onde o lote está; cliente = o do lote
    if (lot && !newLot) setForm((f) => ({ ...f, targetUnitId: f.targetUnitId || lot.unitId || '', clientCompanyId: lot.clientId ?? f.clientCompanyId }));
  }, [lot, newLot]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setDirty(true);
    setForm((f) => ({ ...f, [k]: v }));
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
        jobType: form.jobType,
        scheduledAt: zonedToIso(`${date}T${form.time || '00:00'}`, tz),
        clientCompanyId: form.clientCompanyId,
        lotId: newLot ? null : form.lotId,
        lot: newLot
          ? {
              description: form.description,
              packaging: form.packaging,
              customsDocType: form.customsDocType,
              customsDocNumber: form.customsDocNumber,
              grossWeightKg: form.grossWeightKg ? Number(form.grossWeightKg) : null,
              isDangerous: form.isDangerous,
              imoClass: form.imoClass,
              needsCold: form.needsCold,
            }
          : null,
        qty: form.qty,
        uom: form.uom,
        yardInventoryId: container ? form.yardInventoryId : null,
        appointmentId: container ? null : form.appointmentId,
        vehiclePlate: container ? null : form.vehiclePlate,
        targetUnitId: form.targetUnitId,
        team: form.team,
        notes: form.notes,
      };
      const j = await apiRequest<WhJob>(locale, '/warehouse/jobs', { method: 'POST', body });
      await onSaved(j);
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(e instanceof ApiFailure && e.error.message && !e.error.fields ? e.error.message : tr(errorCode(e)));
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
      {opts.error && <div className="alert alert-error">{tr(opts.error)}</div>}
      <fieldset className="drawer__body pad stack" disabled={busy || !o}>
        <div className="day-picker" role="radiogroup" aria-label={t('drawer.type')}>
          {WH_JOB_TYPES.map((x) => (
            <button key={x} type="button" role="radio" aria-checked={form.jobType === x} className={form.jobType === x ? 'day-chip day-chip--on' : 'day-chip'} onClick={() => set('jobType', x)}>
              {t(`types.${x}`)}
            </button>
          ))}
        </div>
        <p className="small muted">{t(`drawer.hint.${form.jobType}`)}</p>

        <div className="form-grid form-grid--flush form-grid--3">
          <label className="field">
            <span>{t('drawer.time')}</span>
            <input className={cls('scheduledAt')} type="time" step={900} value={form.time} onChange={(e) => set('time', e.target.value)} />
            {err('scheduledAt')}
          </label>
          {container ? (
            <label className="field field--wide">
              <span>
                {t('drawer.container')}
                <b className="req"> *</b>
              </span>
              <select className={cls('yardInventoryId')} value={form.yardInventoryId} onChange={(e) => set('yardInventoryId', e.target.value)}>
                <option value="">{containers.length ? tAll('catalog.common.choose') : t('drawer.noContainer')}</option>
                {containers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.container} · {c.iso ?? '—'} · {c.slot ?? '—'}
                  </option>
                ))}
              </select>
              {err('yardInventoryId')}
            </label>
          ) : (
            <>
              <label className="field">
                <span>{t('drawer.appointment')}</span>
                <select
                  className={cls('appointmentId')}
                  value={form.appointmentId}
                  onChange={(e) => {
                    set('appointmentId', e.target.value);
                    const a = o?.appointments.find((x) => x.id === e.target.value);
                    if (a?.plate) set('vehiclePlate', a.plate);
                    if (a) set('time', hm(a.startsAt, tz));
                  }}
                >
                  <option value="">{t('drawer.noAppointment')}</option>
                  {o?.appointments.map((a) => (
                    <option key={a.id} value={a.id}>
                      {hm(a.startsAt, tz)} · {a.reference} · {a.plate ?? '—'}
                    </option>
                  ))}
                </select>
                {err('appointmentId')}
              </label>
              <label className="field">
                <span>{t('drawer.plate')}</span>
                <input className={`${cls('vehiclePlate')} mono`} value={form.vehiclePlate} maxLength={8} placeholder="ABC1D23" onChange={(e) => set('vehiclePlate', e.target.value.toUpperCase())} />
                {err('vehiclePlate')}
              </label>
            </>
          )}
        </div>

        {newLot ? (
          <div className="line-card">
            <strong>{t('drawer.newLot')}</strong>
            <div className="form-grid form-grid--flush form-grid--3">
              <label className="field field--wide">
                <span>
                  {t('drawer.client')}
                  <b className="req"> *</b>
                </span>
                <select className={cls('clientCompanyId')} value={form.clientCompanyId} onChange={(e) => set('clientCompanyId', e.target.value)}>
                  <option value="">{tAll('catalog.common.choose')}</option>
                  {o?.clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
                {err('clientCompanyId')}
              </label>
              <label className="field field--wide">
                <span>
                  {t('drawer.description')}
                  <b className="req"> *</b>
                </span>
                <input className={cls('lot.description')} value={form.description} maxLength={200} onChange={(e) => set('description', e.target.value)} placeholder={t('drawer.descriptionHint')} />
                {err('lot.description')}
              </label>
              <label className="field">
                <span>{t('drawer.packaging')}</span>
                <input className="input" value={form.packaging} maxLength={40} onChange={(e) => set('packaging', e.target.value)} placeholder={t('drawer.packagingHint')} />
              </label>
              <label className="field">
                <span>{t('drawer.docType')}</span>
                <select className="input" value={form.customsDocType} onChange={(e) => set('customsDocType', e.target.value as Form['customsDocType'])}>
                  {LOT_DOC_TYPES.map((x) => (
                    <option key={x} value={x}>
                      {x === 'none' ? t('drawer.noDoc') : x}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t('drawer.docNumber')}</span>
                <input className="input mono" value={form.customsDocNumber} maxLength={40} disabled={form.customsDocType === 'none'} onChange={(e) => set('customsDocNumber', e.target.value)} />
              </label>
              <label className="field">
                <span>{t('drawer.weight')}</span>
                <input className={cls('lot.grossWeightKg')} type="number" min={0} value={form.grossWeightKg} onChange={(e) => set('grossWeightKg', e.target.value)} />
                {err('lot.grossWeightKg')}
              </label>
              <label className="check">
                <input type="checkbox" checked={form.isDangerous} onChange={(e) => set('isDangerous', e.target.checked)} />
                <span>{t('drawer.dangerous')}</span>
              </label>
              {form.isDangerous && (
                <label className="field">
                  <span>
                    {t('drawer.imoClass')}
                    <b className="req"> *</b>
                  </span>
                  <input className={cls('lot.imoClass')} value={form.imoClass} maxLength={5} onChange={(e) => set('imoClass', e.target.value)} />
                  {err('lot.imoClass')}
                </label>
              )}
              <label className="check">
                <input type="checkbox" checked={form.needsCold} onChange={(e) => set('needsCold', e.target.checked)} />
                <span>{t('drawer.cold')}</span>
              </label>
            </div>
          </div>
        ) : (
          <label className="field">
            <span>
              {t('drawer.lot')}
              <b className="req"> *</b>
            </span>
            <select className={cls('lotId')} value={form.lotId} onChange={(e) => set('lotId', e.target.value)}>
              <option value="">{o?.lots.length ? tAll('catalog.common.choose') : t('drawer.noLot')}</option>
              {o?.lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.number} · {l.label} · {t('drawer.onHand', { count: l.onHand })}
                </option>
              ))}
            </select>
            {err('lotId')}
          </label>
        )}

        <div className="form-grid form-grid--flush form-grid--3">
          <label className="field">
            <span>
              {t('drawer.qty')}
              <b className="req"> *</b>
            </span>
            <input className={cls('qty')} type="number" min={1} value={form.qty} onChange={(e) => set('qty', e.target.value)} />
            {lot && <small className="muted">{t('drawer.onHand', { count: lot.onHand })}</small>}
            {err('qty')}
          </label>
          <label className="field">
            <span>{t('drawer.uom')}</span>
            <select className="input" value={form.uom} onChange={(e) => set('uom', e.target.value as Form['uom'])}>
              {WH_UOMS.map((u) => (
                <option key={u} value={u}>
                  {t(`uoms.${u}`, { count: 2 })}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>
              {t(newLot ? 'jobs.destination' : 'jobs.origin')}
              {newLot && <b className="req"> *</b>}
            </span>
            <select className={cls('targetUnitId')} value={form.targetUnitId} onChange={(e) => set('targetUnitId', e.target.value)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {o?.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code}
                  {l.area ? ` · ${l.area}` : ''}
                </option>
              ))}
            </select>
            {err('targetUnitId')}
          </label>
          <label className="field field--wide">
            <span>{t('jobs.team')}</span>
            <input className="input" value={form.team} maxLength={120} onChange={(e) => set('team', e.target.value)} placeholder={t('drawer.teamHint')} />
          </label>
          <label className="field field--wide">
            <span>{t('drawer.notes')}</span>
            <input className="input" value={form.notes} maxLength={500} onChange={(e) => set('notes', e.target.value)} />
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

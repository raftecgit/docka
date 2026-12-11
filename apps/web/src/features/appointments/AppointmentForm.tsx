'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  COMMON_ISO_TYPES,
  CUSTOMS_DOC_TYPES,
  SAV_OPERATIONS,
  savOperation,
  containerSize,
  unitRule,
  type AppointmentDetail,
  type AppointmentFormOptions,
  type AppointmentResources,
  type CheckResult,
  type SlotOption,
} from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useTr } from '@/components/registry/hooks';
import SlotPicker from './SlotPicker';
import CheckList from './CheckList';
import { hm } from '../slots/ztime';

type Item = Record<string, string | boolean>;
const blankItem = (): Item => ({
  containerNumber: '', isoType: '', bookingNumber: '', blNumber: '', customsDocType: '', customsDocNumber: '',
  isReefer: false, isDangerous: false, imoClass: '', unNumber: '', description: '', packages: '', grossWeightKg: '', sealNumber: '', vgmKg: '',
});

export default function AppointmentForm({
  facilityId,
  tz,
  date: initialDate,
  options,
  onClose,
  onCreated,
}: {
  facilityId: string;
  tz: string;
  date: string;
  options: AppointmentFormOptions;
  onClose: () => void;
  onCreated: (a: AppointmentDetail, message: string) => void;
}) {
  const t = useTranslations('appointments');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [operationTypeId, setOp] = useState(options.operationTypes[0]?.id ?? '');
  // operação do SAV (as 26 do escopo): escolhe o tipo de operação e diz o que precisa antes
  const [savCode, setSav] = useState('');
  const savOps = useMemo(() => SAV_OPERATIONS.filter((o) => options.operationTypes.some((x) => x.code === o.base)), [options.operationTypes]);
  const sav = savOperation(savCode);
  const pickSav = (code: string) => {
    setSav(code);
    const o = savOperation(code);
    const base = o && options.operationTypes.find((x) => x.code === o.base);
    if (base) setOp(base.id);
  };
  const [companyId, setCompany] = useState(options.ownCompanyId ?? (options.carriers.length === 1 ? options.carriers[0].id : ''));
  const [isPriority, setPriority] = useState(false);
  const [items, setItems] = useState<Item[]>([blankItem()]);
  const [vesselVisitId, setVessel] = useState('');
  const [res, setRes] = useState<AppointmentResources | null>(null);
  const [driverId, setDriver] = useState('');
  const [vehicleId, setVehicle] = useState('');
  const [trailerId, setTrailer] = useState('');
  const [notes, setNotes] = useState('');
  const [date, setDate] = useState(initialDate);
  const [slot, setSlot] = useState<SlotOption | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const op = options.operationTypes.find((o) => o.id === operationTypeId);
  const rule = useMemo(() => (op ? unitRule(op.code, op.cargoKind) : null), [op]);
  const askVessel = rule?.vessel === 'export' || rule?.vessel === 'empty_pickup';
  // terminal de veículos: a cegonha leva a lista de VINs
  const roroVins = Boolean(options.roro && rule?.itemKind === 'vehicle');
  const [vinsText, setVinsText] = useState('');
  const vins = roroVins ? vinsText.split(/[\s,;]+/).map((v) => v.trim().toUpperCase()).filter(Boolean) : [];

  // ao trocar de operação, a carga e a janela recomeçam
  useEffect(() => {
    setItems([blankItem()]);
    setSlot(null);
    setVessel('');
    setFields({});
    setVinsText('');
  }, [operationTypeId]);

  useEffect(() => {
    setRes(null);
    setDriver('');
    setVehicle('');
    setTrailer('');
    setSlot(null);
    if (!companyId) return;
    apiRequest<AppointmentResources>(locale, `/appointments/resources?companyId=${companyId}`).then(setRes).catch(() => setRes({ drivers: [], vehicles: [], trailers: [] }));
  }, [companyId, locale]);

  const draft = () => ({
    facilityId,
    operationTypeId,
    companyId: companyId || null,
    driverId: driverId || null,
    vehicleId: vehicleId || null,
    trailerId: trailerId || null,
    slotId: slot?.slotId ?? null,
    vesselVisitId: vesselVisitId || null,
    isPriority,
    notes: notes || null,
    savOperation: savCode || null,
    items: items.map((it) => ({ ...it, customsDocType: it.customsDocType || (sav?.docTypes?.length === 1 ? sav.docTypes[0] : null) || null })),
    vins,
  });

  // conferência ao vivo (com uma pequena espera depois de digitar)
  const filled = Boolean(operationTypeId && companyId && (vins.length || items.some((it) => it.containerNumber || it.bookingNumber || it.description)));
  const draftKey = JSON.stringify(draft());
  useEffect(() => {
    if (!filled) {
      setCheck(null);
      return;
    }
    const my = ++seq.current;
    setChecking(true);
    const h = setTimeout(async () => {
      try {
        const r = await apiRequest<CheckResult>(locale, '/appointments/check', { method: 'POST', body: draft() });
        if (my !== seq.current) return;
        setCheck(r);
        setFields({});
      } catch (e) {
        if (my !== seq.current) return;
        setCheck(null);
        setFields(e instanceof ApiFailure && e.error.fields ? (e.error.fields as Record<string, string>) : {});
        // tipo ISO que o servidor achou no pátio: mostra no campo em branco
        const iso = e instanceof ApiFailure ? (e.error.details as { isoTypes?: (string | null)[] } | undefined)?.isoTypes : undefined;
        if (iso?.some((x, i) => x && !items[i]?.isoType)) setItems((xs) => xs.map((x, i) => (!x.isoType && iso[i] ? { ...x, isoType: iso[i]! } : x)));
      } finally {
        if (my === seq.current) setChecking(false);
      }
    }, 450);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, filled, locale]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const a = await apiRequest<AppointmentDetail>(locale, '/appointments', { method: 'POST', body: draft() });
      const when = `${fmt.dateTime(new Date(a.startsAt), { day: '2-digit', month: '2-digit', timeZone: tz })} ${hm(a.startsAt, tz)}`;
      onCreated(a, t(a.status === 'pending_release' ? 'done.createdPending' : 'done.created', { ref: a.reference, slot: when }));
    } catch (e) {
      if (e instanceof ApiFailure) {
        if (e.error.fields) setFields(e.error.fields as Record<string, string>);
        if (Array.isArray(e.error.details) && check) setCheck({ ...check, checks: e.error.details as CheckResult['checks'], blocking: true });
        setError(e.error.message || tr(errorCode(e)));
      } else setError(tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const setItem = (i: number, k: string, v: string | boolean) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const err = (k: string) => fields[k] && <small className="field__error">{tr(fields[k])}</small>;
  const cls = (k: string) => `input${fields[k] ? ' input--error' : ''}`;
  const req = <b className="req"> *</b>;
  const opt = <span className="muted"> ({t('form.optional')})</span>;
  const label = (o: { label: string; status?: string | null }) => (o.status ? `${o.label} — ${t(`resourceStatus.${o.status}`)}` : o.label);
  const booking = check?.booking;
  const canSubmit = Boolean(slot && driverId && vehicleId && check && !check.blocking && !checking && !busy);

  return (
    <aside className="drawer appt-form" aria-label={t('form.title')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{t('form.title')}</h2>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={onClose}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}

      <div className="drawer__body pad stack">
        {savOps.length > 0 && (
          <div className="sav-pick">
            <label className="field">
              <span>{tAll('sav.pick.label')}</span>
              <select className={cls('savOperation')} value={savCode} onChange={(e) => pickSav(e.target.value)}>
                <option value="">{tAll('sav.pick.none')}</option>
                {(['delivery', 'pickup'] as const).map((side) => (
                  <optgroup key={side} label={tAll(`sav.sides.${side}`)}>
                    {savOps
                      .filter((o) => o.side === side)
                      .map((o) => (
                        <option key={o.code} value={o.code}>
                          {tAll(`sav.ops.${o.code}`)}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
              {err('savOperation')}
            </label>
            {sav && (
              <div className="sav-pick__info small">
                <div>
                  <b>{tAll('sav.pick.key')}:</b> {tAll(`sav.keys.${sav.key}`)}
                  {sav.docTypes ? ` (${sav.docTypes.join(' / ')})` : ''}
                </div>
                <div>
                  <b>{tAll('sav.pick.before')}:</b>{' '}
                  {sav.steps.length ? sav.steps.map((x) => tAll(`sav.steps.${x}`)).join(' → ') : tAll('sav.pick.nothing')}
                </div>
                <div className="muted">
                  <b>{tAll('sav.pick.route')}:</b> {sav.route.map((x) => tAll(`sav.route.${x}`)).join(' › ')}
                </div>
              </div>
            )}
          </div>
        )}
        <div className="form-grid form-grid--flush">
          <label className="field">
            <span>
              {t('operation')}
              {req}
            </span>
            <select
              className={cls('operationTypeId')}
              value={operationTypeId}
              onChange={(e) => {
                setOp(e.target.value);
                // outro tipo de operação: a operação do SAV escolhida deixa de valer
                const code = options.operationTypes.find((o) => o.id === e.target.value)?.code;
                if (sav && sav.base !== code) setSav('');
              }}
            >
              {options.operationTypes.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>
              {t('carrier')}
              {req}
            </span>
            <select className={cls('companyId')} value={companyId} disabled={Boolean(options.ownCompanyId)} onChange={(e) => setCompany(e.target.value)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {options.carriers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            {err('companyId')}
          </label>
          {!options.ownCompanyId && (
            <label className="field switch field--wide">
              <input type="checkbox" checked={isPriority} onChange={(e) => setPriority(e.target.checked)} />
              <span>{t('form.priority')}</span>
            </label>
          )}
        </div>

        {rule && (
          <section className="appt-form__section">
            <h3 className="section-title">{t('form.cargo')}</h3>
            {roroVins && (
              <label className="field field--wide appt-vins">
                <span>
                  {t('form.vins', { max: options.roro!.maxVins })}
                  {req}
                </span>
                <textarea
                  className={`${cls('vins')} mono`}
                  rows={4}
                  value={vinsText}
                  placeholder={t('form.vinsPlaceholder')}
                  onChange={(e) => setVinsText(e.target.value.toUpperCase())}
                />
                {err('vins') || <small className="muted">{t('form.vinsHint', { n: vins.length })}</small>}
              </label>
            )}
            {!roroVins && items.map((it, i) => (
              <div key={i} className="form-grid form-grid--flush form-grid--3 appt-item">
                {rule.container !== 'none' && (
                  <label className="field">
                    <span>
                      {t('form.containerNumber')}
                      {rule.container === 'required' ? req : opt}
                    </span>
                    <input
                      className={`${cls(`items.${i}.containerNumber`)} mono`}
                      placeholder="MSKU1234565"
                      maxLength={11}
                      value={String(it.containerNumber)}
                      onChange={(e) => setItem(i, 'containerNumber', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                    />
                    {err(`items.${i}.containerNumber`) || (rule.itemKind === 'empty_container' && rule.container === 'optional' && <small className="muted">{t('form.emptyPickupHint')}</small>)}
                  </label>
                )}
                {rule.container !== 'none' && (
                  <label className="field">
                    <span>
                      {t('form.isoType')}
                      {items.length > 1 ? req : <span className="muted"> ({t('form.isoFromYard')})</span>}
                    </span>
                    <input
                      className={`${cls(`items.${i}.isoType`)} mono`}
                      list="iso-types"
                      maxLength={4}
                      value={String(it.isoType)}
                      onChange={(e) => setItem(i, 'isoType', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                    />
                    {err(`items.${i}.isoType`) || (items.length > 1 && <small className="muted">{t('form.isoHint')}</small>)}
                  </label>
                )}
                {rule.booking !== 'none' && (
                  <label className="field">
                    <span>
                      {t('form.bookingNumber')}
                      {rule.booking === 'required' && !vesselVisitId ? req : opt}
                    </span>
                    <input className={`${cls(`items.${i}.bookingNumber`)} mono`} value={String(it.bookingNumber)} onChange={(e) => setItem(i, 'bookingNumber', e.target.value.toUpperCase())} />
                    {err(`items.${i}.bookingNumber`)}
                  </label>
                )}
                {rule.bl !== 'none' && (
                  <label className="field">
                    <span>
                      {t('form.blNumber')}
                      {opt}
                    </span>
                    <input className="input mono" value={String(it.blNumber)} onChange={(e) => setItem(i, 'blNumber', e.target.value.toUpperCase())} />
                  </label>
                )}
                {rule.description !== 'none' && (
                  <>
                    <label className="field field--wide">
                      <span>
                        {t('form.description')}
                        {req}
                      </span>
                      <input className={cls(`items.${i}.description`)} value={String(it.description)} onChange={(e) => setItem(i, 'description', e.target.value)} />
                      {err(`items.${i}.description`)}
                    </label>
                    <label className="field">
                      <span>{t('form.packages')}</span>
                      <input className={cls(`items.${i}.packages`)} inputMode="numeric" value={String(it.packages)} onChange={(e) => setItem(i, 'packages', e.target.value.replace(/\D/g, ''))} />
                      {err(`items.${i}.packages`)}
                    </label>
                    <label className="field">
                      <span>{t('form.grossWeightKg')}</span>
                      <input className={cls(`items.${i}.grossWeightKg`)} inputMode="decimal" value={String(it.grossWeightKg)} onChange={(e) => setItem(i, 'grossWeightKg', e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} />
                    </label>
                  </>
                )}
                {rule.customsDoc !== 'none' && (
                  <>
                    <label className="field">
                      <span>
                        {t('form.customsDocType')}
                        {opt}
                      </span>
                      <select className={cls(`items.${i}.customsDocType`)} value={String(it.customsDocType)} onChange={(e) => setItem(i, 'customsDocType', e.target.value)}>
                        <option value="">—</option>
                        {CUSTOMS_DOC_TYPES.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>
                      {err(`items.${i}.customsDocType`)}
                    </label>
                    <label className="field">
                      <span>{t('form.customsDocNumber')}</span>
                      <input className="input mono" value={String(it.customsDocNumber)} onChange={(e) => setItem(i, 'customsDocNumber', e.target.value)} />
                    </label>
                  </>
                )}
                {rule.vessel === 'export' && (
                  <>
                    <label className="field">
                      <span>
                        {t('form.sealNumber')}
                        {opt}
                      </span>
                      <input className={`${cls(`items.${i}.sealNumber`)} mono`} value={String(it.sealNumber)} onChange={(e) => setItem(i, 'sealNumber', e.target.value.toUpperCase())} />
                    </label>
                    <label className="field">
                      <span>
                        {t('form.vgmKg')}
                        {opt}
                      </span>
                      <input className={cls(`items.${i}.vgmKg`)} inputMode="numeric" value={String(it.vgmKg)} onChange={(e) => setItem(i, 'vgmKg', e.target.value.replace(/\D/g, ''))} />
                      {err(`items.${i}.vgmKg`)}
                    </label>
                  </>
                )}
                {rule.vessel === 'export' && (
                  <div className="field appt-item__flags">
                    <label className="switch">
                      <input type="checkbox" checked={Boolean(it.isReefer)} onChange={(e) => setItem(i, 'isReefer', e.target.checked)} />
                      <span>{t('form.isReefer')}</span>
                    </label>
                    <label className="switch">
                      <input type="checkbox" checked={Boolean(it.isDangerous)} onChange={(e) => setItem(i, 'isDangerous', e.target.checked)} />
                      <span>{t('form.isDangerous')}</span>
                    </label>
                  </div>
                )}
                {items.length > 1 && (
                  <div className="field appt-item__remove">
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}>
                      ✕ {t('form.removeItem')}
                    </button>
                  </div>
                )}
              </div>
            ))}
            {fields.items && <small className="field__error">{tr(fields.items)}</small>}
            <datalist id="iso-types">
              {COMMON_ISO_TYPES.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
            {/* uma carreta leva até dois contêineres de 20'; com um de 40'/45' não cabe outro */}
            {rule.container !== 'none' && items.length < rule.maxItems && (containerSize(String(items[0].isoType)) ?? 20) === 20 && (
              <div>
                <button type="button" className="btn btn-small" onClick={() => setItems((xs) => [...xs, { ...blankItem(), isoType: '22G1', bookingNumber: xs[0].bookingNumber }])}>
                  + {t('form.addContainer')}
                </button>
              </div>
            )}
            {askVessel && (
              <label className="field">
                <span>
                  {t('form.vessel')}
                  {opt}
                </span>
                <select className={cls('vesselVisitId')} value={vesselVisitId} onChange={(e) => setVessel(e.target.value)}>
                  <option value="">{booking?.visitRef ? `${booking.visitRef} · ${booking.vesselName}` : t('form.chooseVessel')}</option>
                  {options.vessels.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <small className="muted">
                  {booking?.dryCutoffAt
                    ? t('form.bookingInfo', { line: booking.lineName, vessel: `${booking.visitRef} ${booking.vesselName}`, cutoff: fmt.dateTime(new Date(booking.dryCutoffAt), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz }) })
                    : t('form.vesselHint')}
                </small>
              </label>
            )}
          </section>
        )}

        <section className="appt-form__section">
          <h3 className="section-title">{t('form.truck')}</h3>
          <div className="form-grid form-grid--flush form-grid--3">
            <label className="field">
              <span>
                {t('driver')}
                {req}
              </span>
              <select className={cls('driverId')} value={driverId} disabled={!res} onChange={(e) => setDriver(e.target.value)}>
                <option value="">{tAll('catalog.common.choose')}</option>
                {res?.drivers.map((o) => (
                  <option key={o.id} value={o.id}>
                    {label(o)}
                  </option>
                ))}
              </select>
              {res && res.drivers.length === 0 && <small className="field__warn">{t('form.noDrivers')}</small>}
            </label>
            <label className="field">
              <span>
                {t('form.vehicle')}
                {req}
              </span>
              <select className={cls('vehicleId')} value={vehicleId} disabled={!res} onChange={(e) => setVehicle(e.target.value)}>
                <option value="">{tAll('catalog.common.choose')}</option>
                {res?.vehicles.map((o) => (
                  <option key={o.id} value={o.id}>
                    {label(o)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('form.trailer')}</span>
              <select className="input" value={trailerId} disabled={!res} onChange={(e) => setTrailer(e.target.value)}>
                <option value="">{t('form.noTrailer')}</option>
                {res?.trailers.map((o) => (
                  <option key={o.id} value={o.id}>
                    {label(o)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        {operationTypeId && companyId && (
          <section className="appt-form__section">
            <h3 className="section-title">{t('form.slots')}</h3>
            <SlotPicker
              query={{
                facilityId,
                operationTypeId,
                companyId,
                priority: isPriority,
                vesselVisitId: check?.vesselVisitId ?? (vesselVisitId || null),
                lineId: check?.lineId ?? null,
                kind: check?.vesselKind ?? null,
              }}
              tz={tz}
              date={date}
              onDate={setDate}
              value={slot?.slotId ?? null}
              onPick={setSlot}
            />
            {fields.slotId && <small className="field__error">{tr(fields.slotId)}</small>}
          </section>
        )}

        <section className="appt-form__section">
          <h3 className="section-title">
            {t('form.validation')} {checking && <span className="muted small">{t('form.checking')}</span>}
          </h3>
          {!filled && <p className="muted small">{t('form.fillToCheck')}</p>}
          {check && <CheckList checks={check.checks} />}
          {check && !check.blocking && check.status === 'pending_release' && <div className="note note--warn">{t('form.willBePending')}</div>}
        </section>

        <label className="field">
          <span>{t('detail.notes')}</span>
          <textarea className="input" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>

      <div className="panel__foot">
        <button type="button" className="btn" onClick={onClose}>
          {tAll('common.cancel')}
        </button>
        <button type="button" className="btn btn-primary" disabled={!canSubmit} title={!slot ? t('pickSlot') : undefined} onClick={() => void submit()}>
          {busy ? tAll('common.loading') : t('confirm')}
        </button>
      </div>
    </aside>
  );
}

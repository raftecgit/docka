'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CONNECTOR_PROTOCOLS, CONNECTOR_SYSTEMS, FILE_PROTOCOLS, HTTP_PROTOCOLS, type ConnectorCard, type ConnectorProtocol, type ConnectorSystem, type RefOption } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, errorCode, useTr } from '@/components/registry/hooks';

type Form = {
  facilityId: string;
  name: string;
  systemType: ConnectorSystem | '';
  protocol: ConnectorProtocol | '';
  vendor: string;
  baseUrl: string;
  credentialsRef: string;
  staleAfterMin: string;
  active: boolean;
  companyId: string;
  unbSenderId: string;
  unbReceiverId: string;
  inboundPath: string;
  outboundPath: string;
  locode: string;
  sendCodeco: boolean;
};

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

export default function ConnectorDrawer({
  connector,
  facilities,
  defaultFacilityId,
  onClose,
  onSaved,
}: {
  connector: ConnectorCard | null;
  facilities: RefOption[];
  defaultFacilityId: string | null;
  onClose: () => void;
  onSaved: (c: ConnectorCard, created: boolean) => void;
}) {
  const t = useTranslations('integrations');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const c = connector;
  const [lines, setLines] = useState<RefOption[]>([]);
  const [form, setForm] = useState<Form>({
    facilityId: c ? (c.facilityId ?? '') : (defaultFacilityId ?? ''),
    name: c?.name ?? '',
    systemType: c?.systemType ?? '',
    protocol: c?.protocol ?? '',
    vendor: c?.vendor ?? '',
    baseUrl: c?.baseUrl ?? '',
    credentialsRef: c?.credentialsRef ?? '',
    staleAfterMin: c?.staleAfterMin ? String(c.staleAfterMin) : '',
    active: c?.active ?? true,
    companyId: c?.edi?.companyId ?? '',
    unbSenderId: c?.edi?.unbSenderId ?? '',
    unbReceiverId: c?.edi?.unbReceiverId ?? '',
    inboundPath: c?.edi?.inboundPath ?? '',
    outboundPath: c?.edi?.outboundPath ?? '',
    locode: c?.edi?.locode ?? '',
    sendCodeco: c?.edi?.sendCodeco ?? true,
  });
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiRequest<RefOption[]>(locale, '/catalog-options/companies?type=shipping_line').then(setLines).catch(() => setLines([]));
  }, [locale]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setDirty(true);
    setForm((f) => {
      const next = { ...f, [k]: v };
      // EDI: sugere protocolo, pastas e remetente a partir do armador
      if (k === 'systemType' && v === 'EDI' && !f.protocol) next.protocol = 'sftp_edi';
      if (k === 'companyId' && next.systemType === 'EDI') {
        const label = lines.find((l) => l.id === v)?.label ?? '';
        const s = slug(label);
        if (!f.inboundPath && s) next.inboundPath = `${s}/entrada`;
        if (!f.outboundPath && s) next.outboundPath = `${s}/saida`;
        if (!f.name && label) next.name = `${label} · EDI`;
        if (!f.unbReceiverId) {
          const fac = facilities.find((x) => x.id === next.facilityId)?.label ?? '';
          next.unbReceiverId = fac.split(' ')[0] ?? '';
        }
      }
      return next;
    });
  };
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const cls = (k: string) => `input${errors[k] ? ' input--error' : ''}`;
  const edi = form.systemType === 'EDI';
  const fileProto = FILE_PROTOCOLS.includes(form.protocol as ConnectorProtocol);
  const http = HTTP_PROTOCOLS.includes(form.protocol as ConnectorProtocol);

  const save = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const body = {
        facilityId: form.facilityId,
        name: form.name,
        systemType: form.systemType,
        protocol: form.protocol,
        vendor: form.vendor,
        baseUrl: form.baseUrl,
        credentialsRef: form.credentialsRef,
        staleAfterMin: form.staleAfterMin ? Number(form.staleAfterMin) : null,
        active: form.active,
        edi: edi
          ? {
              companyId: form.companyId,
              unbSenderId: form.unbSenderId,
              unbReceiverId: form.unbReceiverId,
              inboundPath: form.inboundPath,
              outboundPath: form.outboundPath,
              locode: form.locode,
              sendCodeco: form.sendCodeco,
            }
          : null,
      };
      const r = await apiRequest<ConnectorCard>(locale, c ? `/integrations/connectors/${c.id}` : '/integrations/connectors', { method: c ? 'PATCH' : 'POST', body });
      onSaved(r, !c);
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="drawer" aria-label={c ? t('drawer.edit') : t('drawer.new')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{c ? t('drawer.edit') : t('drawer.new')}</h2>
          <div className="muted small">{t('drawer.subtitle')}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={() => confirmDiscard(dirty, tAll('common.unsavedChanges')) && onClose()}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <fieldset className="drawer__body pad stack" disabled={busy}>
        <div className="form-grid form-grid--flush">
          <label className="field">
            <span>
              {t('fields.systemType')}
              <b className="req"> *</b>
            </span>
            <select className={cls('systemType')} value={form.systemType} onChange={(e) => set('systemType', e.target.value as ConnectorSystem)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {CONNECTOR_SYSTEMS.map((s) => (
                <option key={s} value={s}>
                  {t(`systems.${s}`)}
                </option>
              ))}
            </select>
            {err('systemType')}
          </label>
          <label className="field">
            <span>
              {t('fields.protocol')}
              <b className="req"> *</b>
            </span>
            <select className={cls('protocol')} value={form.protocol} onChange={(e) => set('protocol', e.target.value as ConnectorProtocol)}>
              <option value="">{tAll('catalog.common.choose')}</option>
              {CONNECTOR_PROTOCOLS.map((p) => (
                <option key={p} value={p}>
                  {t(`protocols.${p}`)}
                </option>
              ))}
            </select>
            {err('protocol')}
          </label>
          {edi && (
            <label className="field">
              <span>
                {t('fields.company')}
                <b className="req"> *</b>
              </span>
              <select className={cls('edi.companyId')} value={form.companyId} onChange={(e) => set('companyId', e.target.value)}>
                <option value="">{tAll('catalog.common.choose')}</option>
                {lines.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
              {err('edi.companyId')}
            </label>
          )}
          <label className="field">
            <span>
              {t('fields.name')}
              <b className="req"> *</b>
            </span>
            <input className={cls('name')} value={form.name} maxLength={80} onChange={(e) => set('name', e.target.value)} />
            {err('name')}
          </label>
          <label className="field">
            <span>{tAll('catalog.common.facility')}</span>
            <select className="input" value={form.facilityId} onChange={(e) => set('facilityId', e.target.value)}>
              <option value="">{t('allFacilities')}</option>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('fields.vendor')}</span>
            <input className="input" value={form.vendor} maxLength={80} onChange={(e) => set('vendor', e.target.value)} placeholder={t('hints.vendor')} />
          </label>
          {(http || !edi) && (
            <label className="field field--wide">
              <span>
                {t('fields.baseUrl')}
                {http && <b className="req"> *</b>}
              </span>
              <input className={cls('baseUrl')} value={form.baseUrl} maxLength={300} placeholder="https://" onChange={(e) => set('baseUrl', e.target.value)} />
              {err('baseUrl')}
            </label>
          )}
          <label className="field">
            <span>{t('fields.credentialsRef')}</span>
            <input className={`${cls('credentialsRef')} mono`} value={form.credentialsRef} maxLength={80} onChange={(e) => set('credentialsRef', e.target.value)} placeholder="TOS_N4_API" />
            <small className="muted">{t('hints.credentialsRef')}</small>
            {err('credentialsRef')}
          </label>
          <label className="field">
            <span>{t('fields.staleAfterMin')}</span>
            <input className={cls('staleAfterMin')} type="number" min={5} max={10080} value={form.staleAfterMin} onChange={(e) => set('staleAfterMin', e.target.value)} />
            <small className="muted">{t('hints.staleAfterMin')}</small>
            {err('staleAfterMin')}
          </label>
          <label className="check field--wide">
            <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
            <span>{t('fields.active')}</span>
          </label>
        </div>

        {edi && (
          <div className="line-card">
            <strong>{t('drawer.ediTitle')}</strong>
            <p className="muted small">{fileProto ? t('hints.folders') : t('hints.as2')}</p>
            <div className="form-grid form-grid--flush">
              <label className="field">
                <span>
                  {t('fields.unbSenderId')}
                  <b className="req"> *</b>
                </span>
                <input className={`${cls('edi.unbSenderId')} mono`} value={form.unbSenderId} maxLength={35} onChange={(e) => set('unbSenderId', e.target.value.toUpperCase())} />
                <small className="muted">{t('hints.unbSenderId')}</small>
                {err('edi.unbSenderId')}
              </label>
              <label className="field">
                <span>
                  {t('fields.unbReceiverId')}
                  <b className="req"> *</b>
                </span>
                <input className={`${cls('edi.unbReceiverId')} mono`} value={form.unbReceiverId} maxLength={35} onChange={(e) => set('unbReceiverId', e.target.value.toUpperCase())} />
                {err('edi.unbReceiverId')}
              </label>
              <label className="field">
                <span>{t('fields.inboundPath')}</span>
                <input className={`${cls('edi.inboundPath')} mono`} value={form.inboundPath} maxLength={120} onChange={(e) => set('inboundPath', e.target.value.toLowerCase())} />
                {err('edi.inboundPath')}
              </label>
              <label className="field">
                <span>{t('fields.outboundPath')}</span>
                <input className={`${cls('edi.outboundPath')} mono`} value={form.outboundPath} maxLength={120} onChange={(e) => set('outboundPath', e.target.value.toLowerCase())} />
                {err('edi.outboundPath')}
              </label>
              <label className="field">
                <span>{t('fields.locode')}</span>
                <input className={`${cls('edi.locode')} mono`} value={form.locode} maxLength={5} placeholder="BRSSZ" onChange={(e) => set('locode', e.target.value.toUpperCase())} />
                <small className="muted">{t('hints.locode')}</small>
                {err('edi.locode')}
              </label>
              <label className="check">
                <input type="checkbox" checked={form.sendCodeco} onChange={(e) => set('sendCodeco', e.target.checked)} />
                <span>{t('fields.sendCodeco')}</span>
              </label>
            </div>
          </div>
        )}

        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void save()}>
            {busy ? tAll('common.loading') : tAll('common.save')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => confirmDiscard(dirty, tAll('common.unsavedChanges')) && onClose()}>
            {tAll('common.cancel')}
          </button>
        </div>
      </fieldset>
    </aside>
  );
}

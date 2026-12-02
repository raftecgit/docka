'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { SECURITY_LIMITS, type SecurityPolicy } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';

type Form = Record<string, string | boolean>;
const NUMBER_FIELDS = ['passwordMinLength', 'passwordHistoryCount', 'passwordMaxAgeDays', 'lockoutThreshold', 'lockoutMinutes', 'sessionIdleMinutes', 'sessionMaxHours', 'rememberMeDays'];

const toForm = (p: SecurityPolicy): Form => ({
  passwordMinLength: String(p.passwordMinLength),
  requireUpperLower: p.requireUpperLower,
  requireDigit: p.requireDigit,
  requireSymbol: p.requireSymbol,
  passwordHistoryCount: String(p.passwordHistoryCount),
  passwordMaxAgeDays: p.passwordMaxAgeDays === null ? '' : String(p.passwordMaxAgeDays),
  lockoutThreshold: String(p.lockoutThreshold),
  lockoutMinutes: String(p.lockoutMinutes),
  sessionIdleMinutes: String(p.sessionIdleMinutes),
  sessionMaxHours: String(p.sessionMaxHours),
  rememberMeDays: String(p.rememberMeDays),
  allowedIpRanges: (p.allowedIpRanges ?? []).join('\n'),
});

export default function SecurityPolicyScreen() {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, showToast] = useToast();
  const policy = useLoader<SecurityPolicy>(() => apiRequest(locale, '/security-policy'), [locale]);
  const [form, setForm] = useState<Form | null>(null);
  const [initial, setInitial] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (policy.data) {
      setForm(toForm(policy.data));
      setInitial(toForm(policy.data));
    }
  }, [policy.data]);
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  if (!form) return <section className="content"><p className="muted">{policy.error ? tr(policy.error) : t('common.loading')}</p></section>;
  const set = (k: string, v: string | boolean) => setForm((f) => ({ ...f!, [k]: v }));

  const save = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(form)) {
      if (NUMBER_FIELDS.includes(k)) body[k] = v === '' ? (k === 'passwordMaxAgeDays' ? null : NaN) : Number(v);
      else if (k === 'allowedIpRanges') {
        const list = String(v).split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
        body[k] = list.length ? list : null;
      } else body[k] = v;
    }
    try {
      const p = await apiRequest<SecurityPolicy>(locale, '/security-policy', { method: 'PUT', body });
      setForm(toForm(p));
      setInitial(toForm(p));
      showToast(t('security.saved'));
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) {
        // erros de itens da lista de redes chegam como allowedIpRanges.0, .1…
        const f: Record<string, string> = {};
        for (const [k, v] of Object.entries(e.error.fields)) f[k.split('.')[0]] = v;
        setErrors(f);
      }
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  const num = (k: string, suffix?: string) => {
    const [min, max] = SECURITY_LIMITS[k];
    return (
      <label className="field">
        <span>{t(`security.fields.${k}`)}</span>
        <div className="input-suffix">
          <input className={`input${errors[k] ? ' input--error' : ''}`} inputMode="numeric" value={String(form[k])} onChange={(e) => set(k, e.target.value.replace(/\D/g, ''))} />
          {suffix && <span className="muted">{suffix}</span>}
        </div>
        {errors[k] ? (
          <small className="field__error">{tr(errors[k])}</small>
        ) : (
          <small className="muted">{t.has(`security.hints.${k}`) ? t(`security.hints.${k}`) : t('security.hints.range', { min, max })}</small>
        )}
      </label>
    );
  };
  const check = (k: string) => (
    <label className="field switch">
      <input type="checkbox" checked={Boolean(form[k])} onChange={(e) => set(k, e.target.checked)} />
      <span>{t(`security.fields.${k}`)}</span>
    </label>
  );

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{`${t('nav.registry')} › ${t('catalog.groups.access')}`}</div>
          <h1>{t('security.title')}</h1>
          <p className="muted">{t('security.subtitle')}</p>
        </div>
      </div>
      <div className="card policy">
        {error && <div className="alert alert-error">{tr(error)}</div>}
        <div className="policy__section">
          <h3>{t('security.sections.password')}</h3>
          <div className="form-grid form-grid--flush">
            {num('passwordMinLength')}
            {num('passwordHistoryCount', t('security.passwords'))}
            {check('requireUpperLower')}
            {check('requireDigit')}
            {check('requireSymbol')}
            {num('passwordMaxAgeDays')}
          </div>
        </div>
        <div className="policy__section">
          <h3>{t('security.sections.lockout')}</h3>
          <div className="form-grid form-grid--flush">
            {num('lockoutThreshold')}
            {num('lockoutMinutes')}
          </div>
        </div>
        <div className="policy__section">
          <h3>{t('security.sections.session')}</h3>
          <div className="form-grid form-grid--flush">
            {num('sessionIdleMinutes')}
            {num('sessionMaxHours')}
            {num('rememberMeDays')}
          </div>
        </div>
        <div className="policy__section">
          <h3>{t('security.sections.network')}</h3>
          <label className="field">
            <span>{t('security.fields.allowedIpRanges')}</span>
            <textarea className={`input mono${errors.allowedIpRanges ? ' input--error' : ''}`} rows={3} value={String(form.allowedIpRanges)} onChange={(e) => set('allowedIpRanges', e.target.value)} />
            {errors.allowedIpRanges ? <small className="field__error">{tr(errors.allowedIpRanges)}</small> : <small className="muted">{t('security.hints.allowedIpRanges')}</small>}
          </label>
        </div>
        <div className="policy__section">
          <h3>{t('security.sections.mfa')}</h3>
          <p className="note">{t('security.mfaStatus')}</p>
        </div>
        <div className="panel__foot">
          {policy.data?.updatedAt && <span className="muted small policy__updated">{t('security.lastUpdate', { date: fmt.dateTime(new Date(policy.data.updatedAt), { dateStyle: 'short', timeStyle: 'short' }) })}</span>}
          <button type="button" className="btn" disabled={!dirty || busy} onClick={() => { setForm(initial); setErrors({}); setError(null); }}>
            {t('common.discard')}
          </button>
          <button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
            {busy ? t('common.loading') : t('common.save')}
          </button>
        </div>
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

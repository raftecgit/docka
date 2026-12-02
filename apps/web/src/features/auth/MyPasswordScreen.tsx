'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { passwordOk, type PasswordPolicy } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import PasswordRules from '@/components/registry/PasswordRules';
import { errorCode, useLoader, useTr } from '@/components/registry/hooks';

/** Troca de senha pelo próprio usuário (menu do usuário › Minha senha). */
export default function MyPasswordScreen() {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const policy = useLoader<PasswordPolicy>(() => apiRequest(locale, '/auth/password-policy'), [locale]);
  const [current, setCurrent] = useState('');
  const [pwd, setPwd] = useState('');
  const [pwd2, setPwd2] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setFields({});
    setAlert(null);
    if (pwd !== pwd2) return setFields({ newPassword2: 'login.reset.mismatch' });
    setBusy(true);
    try {
      await apiRequest(locale, '/auth/password', { method: 'POST', body: { currentPassword: current, newPassword: pwd } });
      setCurrent('');
      setPwd('');
      setPwd2('');
      setAlert({ tone: 'info', text: t('account.password.done') });
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setFields(e.error.fields);
      setAlert({ tone: 'error', text: e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="content">
      <div className="card narrow-card">
        <h1>{t('account.password.title')}</h1>
        <p className="muted">{t('account.password.subtitle')}</p>
        {alert && <div className={`alert ${alert.tone === 'error' ? 'alert-error' : 'alert-info'}`}>{alert.text}</div>}
        <form
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="field">
            <span>{t('account.password.current')}</span>
            <input className={`input${fields.currentPassword ? ' input--error' : ''}`} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            {fields.currentPassword && <small className="field__error">{tr(fields.currentPassword)}</small>}
          </label>
          <label className="field">
            <span>{t('login.change.new')}</span>
            <input className={`input${fields.newPassword ? ' input--error' : ''}`} type="password" autoComplete="new-password" value={pwd} onChange={(e) => setPwd(e.target.value)} />
          </label>
          {policy.data && <PasswordRules policy={policy.data} value={pwd} />}
          <label className="field">
            <span>{t('login.change.confirm')}</span>
            <input className={`input${fields.newPassword2 ? ' input--error' : ''}`} type="password" autoComplete="new-password" value={pwd2} onChange={(e) => setPwd2(e.target.value)} />
            {fields.newPassword2 && <small className="field__error">{tr(fields.newPassword2)}</small>}
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !current || !pwd2 || !policy.data || !passwordOk(policy.data, pwd)}>
            {busy ? t('common.loading') : t('account.password.submit')}
          </button>
        </form>
      </div>
    </section>
  );
}

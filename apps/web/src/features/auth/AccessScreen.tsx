'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { passwordOk, type AccessToken } from '@docka/shared';
import PasswordRules from '@/components/registry/PasswordRules';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import { ApiFailure, apiRequest } from '@/lib/api';

type State =
  | { kind: 'checking' }
  | { kind: 'bad'; code: string }
  | { kind: 'form'; info: AccessToken }
  | { kind: 'done'; purpose: AccessToken['purpose'] };

/**
 * Tela aberta pelo link do e-mail: convite (criar a primeira senha) ou "esqueci minha senha".
 * Não exige sessão. O link vale uma vez só e tem prazo.
 */
export default function AccessScreen({ token }: { token: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const [state, setState] = useState<State>({ kind: 'checking' });
  const [pwd, setPwd] = useState('');
  const [pwd2, setPwd2] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tr = (code: string, values?: Record<string, string | number>) => (t.has(code) ? t(code, values) : t('errors.generic'));

  useEffect(() => {
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) return setState({ kind: 'bad', code: 'access.invalid' });
    apiRequest<AccessToken>(locale, '/auth/access/check', { method: 'POST', body: { token }, redirectOn401: false })
      .then((info) => setState({ kind: 'form', info }))
      .catch((e) =>
        setState({ kind: 'bad', code: e instanceof ApiFailure ? (e.status === 400 ? 'access.invalid' : e.error.code) : 'errors.generic' }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const submit = async () => {
    if (state.kind !== 'form') return;
    setFields({});
    setAlert(null);
    if (pwd !== pwd2) return setFields({ newPassword2: 'login.reset.mismatch' });
    setBusy(true);
    try {
      await apiRequest(locale, '/auth/access/use', { method: 'POST', body: { token, newPassword: pwd }, redirectOn401: false });
      setState({ kind: 'done', purpose: state.info.purpose });
    } catch (e) {
      if (e instanceof ApiFailure && (e.status === 404 || e.status === 410)) return setState({ kind: 'bad', code: e.error.code });
      if (e instanceof ApiFailure && e.error.fields) setFields(e.error.fields);
      setAlert(e instanceof ApiFailure && e.error.message ? e.error.message : tr('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <aside className="login__brand">
        <div className="login__logo">Docka</div>
        <p className="login__tagline">{t('login.brandTagline')}</p>
      </aside>
      <section className="login__panel">
        <div className="login__lang">
          <LanguageSwitcher />
        </div>
        <div className="login__card">
          {state.kind === 'checking' && <p className="muted">{t('common.loading')}</p>}

          {state.kind === 'bad' && (
            <div className="stack">
              <h1>{t('access.badTitle')}</h1>
              <div className="alert alert-error" role="alert">
                {tr(state.code)}
              </div>
              <a className="btn btn-primary btn-block" href={`/${locale}/login?forgot=1`}>
                {t('access.askNew')}
              </a>
              <a className="btn btn-ghost btn-block" href={`/${locale}/login`}>
                {t('access.toLogin')}
              </a>
            </div>
          )}

          {state.kind === 'form' && (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <h1>{t(state.info.purpose === 'invite' ? 'access.inviteTitle' : 'login.reset.title')}</h1>
              <p className="muted">
                {t(state.info.purpose === 'invite' ? 'access.inviteText' : 'access.resetText', {
                  name: state.info.name.split(' ')[0],
                  tenant: state.info.tenant,
                  email: state.info.emailMasked,
                })}
              </p>
              {alert && (
                <div className="alert alert-error" role="alert">
                  {alert}
                </div>
              )}
              <label className="field">
                <span>{t('login.change.new')}</span>
                <input
                  className={`input${fields.newPassword ? ' input--error' : ''}`}
                  type="password"
                  name="newPassword"
                  autoComplete="new-password"
                  autoFocus
                  value={pwd}
                  onChange={(e) => setPwd(e.target.value)}
                />
              </label>
              <PasswordRules policy={state.info.policy} value={pwd} />
              <label className="field">
                <span>{t('login.change.confirm')}</span>
                <input
                  className={`input${fields.newPassword2 ? ' input--error' : ''}`}
                  type="password"
                  name="newPassword2"
                  autoComplete="new-password"
                  value={pwd2}
                  onChange={(e) => setPwd2(e.target.value)}
                />
                {fields.newPassword2 && <small className="field__error">{tr(fields.newPassword2)}</small>}
              </label>
              <button type="submit" className="btn btn-primary btn-block" disabled={busy || !passwordOk(state.info.policy, pwd) || !pwd2}>
                {busy ? t('common.loading') : t('access.submit')}
              </button>
              <p className="muted small login__last">
                {t('access.validUntil', { date: fmt.dateTime(new Date(state.info.expiresAt), { dateStyle: 'short', timeStyle: 'short' }) })}
              </p>
            </form>
          )}

          {state.kind === 'done' && (
            <div className="stack">
              <h1>{t(state.purpose === 'invite' ? 'access.doneInviteTitle' : 'access.doneResetTitle')}</h1>
              <p className="muted">{t('access.doneText')}</p>
              <a className="btn btn-primary btn-block" href={`/${locale}/login`}>
                {t('access.toLogin')}
              </a>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

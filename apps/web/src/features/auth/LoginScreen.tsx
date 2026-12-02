'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { passwordOk, type LastAccess, type LoginResult, type PasswordPolicy, type SessionOption } from '@docka/shared';
import PasswordRules from '@/components/registry/PasswordRules';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import { ApiFailure, apiRequest } from '@/lib/api';

type Step =
  | { kind: 'form' }
  | { kind: 'forgot' }
  | { kind: 'forgotSent'; email: string }
  | { kind: 'tenant'; tenants: { id: string; name: string }[] }
  | { kind: 'password'; reason: 'first' | 'expired'; name: string; policy: PasswordPolicy; tenantId?: string }
  | { kind: 'select'; name: string; options: SessionOption[]; lastAccess: LastAccess | null; firstTime: boolean };

type Alert = { tone: 'error' | 'info'; title?: string; text: string } | null;

export default function LoginScreen({
  next,
  notice,
  startAtSelect,
  startAtForgot = false,
  devHint,
}: {
  next: string;
  notice: 'expired' | 'signedOut' | null;
  startAtSelect: boolean;
  startAtForgot?: boolean;
  devHint: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();

  const [step, setStep] = useState<Step>(startAtForgot && !startAtSelect ? { kind: 'forgot' } : { kind: 'form' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [showPwd, setShowPwd] = useState(false);
  const [caps, setCaps] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState<Alert>(
    notice === 'expired'
      ? { tone: 'info', text: t('errors.sessionExpired') }
      : notice === 'signedOut'
        ? { tone: 'info', text: t('login.signedOut') }
        : null,
  );
  const [busy, setBusy] = useState(false);
  const [facilityId, setFacilityId] = useState<string>('');
  const [roleId, setRoleId] = useState<string>('');
  const [newPwd, setNewPwd] = useState('');
  const [newPwd2, setNewPwd2] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);

  const go = () => window.location.assign(`/${locale}${next}`);
  const roleName = (o: SessionOption) => (t.has(`roles.${o.roleCode}`) ? t(`roles.${o.roleCode}`) : o.roleName);
  const tr = (code: string, values?: Record<string, string | number>) => (t.has(code) ? t(code, values) : t('errors.generic'));

  /* Trocar perfil / sessão sem perfil: busca as opções da sessão atual */
  useEffect(() => {
    if (!startAtSelect) {
      emailRef.current?.focus();
      return;
    }
    apiRequest<{ name: string; options: SessionOption[] }>(locale, '/auth/options', { redirectOn401: false })
      .then((r) => openSelect(r.name, r.options, null, false))
      .catch(() => setStep({ kind: 'form' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openSelect(name: string, options: SessionOption[], lastAccess: LastAccess | null, firstTime: boolean) {
    const first = options[0];
    setFacilityId(first?.facilityId ?? '');
    setRoleId(first?.roleId ?? '');
    setStep({ kind: 'select', name, options, lastAccess, firstTime });
    setAlert(null);
  }

  function handle(result: LoginResult, tenantId?: string) {
    if (result.step === 'done') return go();
    if (result.step === 'password') {
      setStep({ kind: 'password', reason: result.reason, name: result.name, policy: result.policy, tenantId });
      setAlert(null);
      return;
    }
    if (result.step === 'tenant') {
      setStep({ kind: 'tenant', tenants: result.tenants });
      setAlert(null);
      return;
    }
    openSelect(result.name, result.options, result.lastAccess, result.lastAccess === null);
  }

  function fail(e: unknown, keepPassword = false) {
    if (!keepPassword) setPassword('');
    if (!(e instanceof ApiFailure)) return setAlert({ tone: 'error', text: t('errors.generic') });
    const { code, fields: f, message } = e.error;
    if (f) setFields(f);
    if (e.status === 423) {
      return setAlert({ tone: 'error', title: t('login.locked.title'), text: message || tr(code) });
    }
    // A API já devolve a mensagem traduzida e com os números (tentativas, minutos).
    setAlert({ tone: 'error', text: message || tr(code) });
  }

  async function submit(tenantId?: string, newPassword?: string) {
    setBusy(true);
    setFields({});
    setAlert(null);
    try {
      const r = await apiRequest<LoginResult>(locale, '/auth/login', {
        method: 'POST',
        body: { email, password, remember, tenantId, newPassword },
        redirectOn401: false,
      });
      handle(r, tenantId);
    } catch (e) {
      // senha nova recusada (fraca ou repetida): continua na troca de senha
      if (newPassword && e instanceof ApiFailure && e.status === 400) {
        fail(e, true);
      } else {
        fail(e);
        setStep({ kind: 'form' });
      }
    } finally {
      setBusy(false);
    }
  }

  /** "Esqueci minha senha": a resposta é sempre a mesma, tenha ou não conta com esse e-mail. */
  async function forgot() {
    setBusy(true);
    setFields({});
    setAlert(null);
    try {
      await apiRequest(locale, '/auth/forgot', { method: 'POST', body: { email }, redirectOn401: false });
      setStep({ kind: 'forgotSent', email: email.trim().toLowerCase() });
    } catch (e) {
      fail(e, true);
    } finally {
      setBusy(false);
    }
  }

  async function choose() {
    setBusy(true);
    setAlert(null);
    try {
      await apiRequest(locale, '/auth/select', {
        method: 'POST',
        body: { facilityId: facilityId || null, roleId },
        redirectOn401: false,
      });
      go();
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401) {
        setStep({ kind: 'form' });
        setAlert({ tone: 'info', text: t('errors.sessionExpired') });
      } else fail(e);
    } finally {
      setBusy(false);
    }
  }

  /* --- seleção: instalações e perfis disponíveis --- */
  const sel = step.kind === 'select' ? step : null;
  const facilities = useMemo(() => {
    if (!sel) return [];
    const seen = new Map<string, string>();
    for (const o of sel.options) seen.set(o.facilityId ?? '', o.facilityName ? `${o.facilityCode} · ${o.facilityName}` : t('login.select.allFacilities'));
    return [...seen.entries()];
  }, [sel, t]);
  const roles = useMemo(() => (sel ? sel.options.filter((o) => (o.facilityId ?? '') === facilityId) : []), [sel, facilityId]);
  useEffect(() => {
    if (sel && !roles.some((r) => r.roleId === roleId)) setRoleId(roles[0]?.roleId ?? '');
  }, [sel, roles, roleId]);
  const facilityName = sel?.options.find((o) => (o.facilityId ?? '') === facilityId)?.facilityName ?? sel?.name ?? '';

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
          {alert && (
            <div className={`alert ${alert.tone === 'error' ? 'alert-error' : 'alert-info'}`} role={alert.tone === 'error' ? 'alert' : 'status'}>
              {alert.title && <div className="strong">{alert.title}</div>}
              {alert.text}
            </div>
          )}

          {step.kind === 'form' && (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <h1>{t('login.title')}</h1>
              <p className="muted">{t('login.subtitle')}</p>

              <label className="field">
                <span>{t('login.email')}</span>
                <input
                  ref={emailRef}
                  className={`input${fields.email ? ' input--error' : ''}`}
                  type="email"
                  name="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={!!fields.email}
                />
                {fields.email && <small className="field__error">{tr(fields.email)}</small>}
              </label>

              <label className="field">
                <span>{t('login.password')}</span>
                <div className="password">
                  <input
                    className={`input${fields.password ? ' input--error' : ''}`}
                    type={showPwd ? 'text' : 'password'}
                    name="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyUp={(e) => setCaps(e.getModifierState('CapsLock'))}
                    aria-invalid={!!fields.password}
                  />
                  <button type="button" className="password__toggle" onClick={() => setShowPwd((s) => !s)}>
                    {showPwd ? t('login.hidePassword') : t('login.showPassword')}
                  </button>
                </div>
                {fields.password && <small className="field__error">{tr(fields.password)}</small>}
                {caps && <small className="field__warn">{t('login.capsLock')}</small>}
              </label>

              <div className="login__row">
                <label className="check login__remember">
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                  {t('login.remember')}
                </label>
                <button
                  type="button"
                  className="login__forgot"
                  onClick={() => {
                    setAlert(null);
                    setFields({});
                    setStep({ kind: 'forgot' });
                  }}
                >
                  {t('login.forgotLink')}
                </button>
              </div>

              <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
                {busy ? t('common.loading') : t('login.submit')}
              </button>

              {devHint && <p className="login__dev">{t('login.devHint')}</p>}
            </form>
          )}

          {step.kind === 'forgot' && (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void forgot();
              }}
            >
              <h1>{t('login.forgot.title')}</h1>
              <p className="muted">{t('login.forgot.text')}</p>
              <label className="field">
                <span>{t('login.email')}</span>
                <input
                  className={`input${fields.email ? ' input--error' : ''}`}
                  type="email"
                  name="email"
                  autoComplete="username"
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={!!fields.email}
                />
                {fields.email && <small className="field__error">{tr(fields.email)}</small>}
              </label>
              <button type="submit" className="btn btn-primary btn-block" disabled={busy || !email.trim()}>
                {busy ? t('common.loading') : t('login.forgot.submit')}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setStep({ kind: 'form' })}>
                ‹ {t('login.forgot.back')}
              </button>
            </form>
          )}

          {step.kind === 'forgotSent' && (
            <div className="stack">
              <h1>{t('login.forgot.sent')}</h1>
              <p>{t('login.forgot.sentText', { email: step.email })}</p>
              <p className="muted small">{t('login.forgot.sentHint')}</p>
              <button type="button" className="btn btn-primary btn-block" onClick={() => { setPassword(''); setStep({ kind: 'form' }); }}>
                {t('login.forgot.back')}
              </button>
            </div>
          )}

          {step.kind === 'password' && (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (newPwd !== newPwd2) return setFields({ newPassword2: 'login.reset.mismatch' });
                void submit(step.tenantId, newPwd);
              }}
            >
              <h1>{t(step.reason === 'first' ? 'login.change.titleFirst' : 'login.change.titleExpired')}</h1>
              <p className="muted">
                {t(step.reason === 'first' ? 'login.change.textFirst' : 'login.change.textExpired', { name: step.name.split(' ')[0] })}
              </p>
              <label className="field">
                <span>{t('login.change.new')}</span>
                <input
                  className={`input${fields.newPassword ? ' input--error' : ''}`}
                  type="password"
                  autoComplete="new-password"
                  autoFocus
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                />
              </label>
              <PasswordRules policy={step.policy} value={newPwd} />
              <label className="field">
                <span>{t('login.change.confirm')}</span>
                <input
                  className={`input${fields.newPassword2 ? ' input--error' : ''}`}
                  type="password"
                  autoComplete="new-password"
                  value={newPwd2}
                  onChange={(e) => setNewPwd2(e.target.value)}
                />
                {fields.newPassword2 && <small className="field__error">{tr(fields.newPassword2)}</small>}
              </label>
              <button type="submit" className="btn btn-primary btn-block" disabled={busy || !passwordOk(step.policy, newPwd) || !newPwd2}>
                {busy ? t('common.loading') : t('login.change.submit')}
              </button>
            </form>
          )}

          {step.kind === 'tenant' && (
            <div>
              <h1>{t('login.chooseTenant.title')}</h1>
              <p className="muted">{t('login.chooseTenant.text')}</p>
              <div className="choice-list">
                {step.tenants.map((tn) => (
                  <button key={tn.id} type="button" className="choice" disabled={busy} onClick={() => void submit(tn.id)}>
                    {tn.name}
                  </button>
                ))}
              </div>
              <button type="button" className="btn btn-ghost" onClick={() => setStep({ kind: 'form' })}>
                ‹ {t('common.back')}
              </button>
            </div>
          )}

          {sel && (
            <div>
              <h1>{t('login.select.hello', { name: sel.name.split(' ')[0] })}</h1>
              <p className="muted">{t('login.select.subtitle')}</p>

              <label className="field">
                <span>{t('login.select.facility')}</span>
                <select className="input" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
                  {facilities.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>{t('login.select.role')}</span>
                <select className="input" value={roleId} onChange={(e) => setRoleId(e.target.value)} disabled={roles.length < 2}>
                  {roles.map((o) => (
                    <option key={o.roleId} value={o.roleId}>
                      {roleName(o)}
                    </option>
                  ))}
                </select>
              </label>

              <button type="button" className="btn btn-primary btn-block" disabled={busy || !roleId} onClick={() => void choose()}>
                {t('login.select.enter', { facility: facilityName })}
              </button>

              {sel.lastAccess ? (
                <p className="muted small login__last">
                  {t('login.select.lastAccess', {
                    date: fmt.dateTime(new Date(sel.lastAccess.at), { dateStyle: 'short' }),
                    time: fmt.dateTime(new Date(sel.lastAccess.at), { timeStyle: 'short' }),
                    place: sel.lastAccess.place ?? sel.lastAccess.ip ?? t('login.select.unknownPlace'),
                  })}
                </p>
              ) : (
                sel.firstTime && <p className="muted small login__last">{t('login.select.firstAccess')}</p>
              )}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { DriverCodeSent, DriverVerifyResult } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import DriverLangs from './DriverLangs';

type Step = { kind: 'doc' } | { kind: 'code'; sent: DriverCodeSent } | { kind: 'tenant'; tenants: { id: string; name: string }[] };

/** Entrada do motorista: CPF (ou documento estrangeiro) e o código de 6 dígitos que chega por SMS. */
export default function DriverLogin({ otherUser }: { otherUser: string | null }) {
  const t = useTranslations('driverApp');
  const tAll = useTranslations();
  const locale = useLocale();
  const [step, setStep] = useState<Step>({ kind: 'doc' });
  const [doc, setDoc] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const h = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(h);
  }, [wait]);

  const msg = (e: unknown) => {
    if (!(e instanceof ApiFailure)) return tAll('errors.generic');
    const f = e.error.fields ? Object.values(e.error.fields)[0] : null;
    if (f && tAll.has(f)) return tAll(f);
    return e.error.message || (tAll.has(e.error.code) ? tAll(e.error.code) : tAll('errors.generic'));
  };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const sent = await apiRequest<DriverCodeSent>(locale, '/driver/login/code', { method: 'POST', body: { document: doc }, redirectOn401: false });
      setStep({ kind: 'code', sent });
      setCode('');
      setWait(30);
      setTimeout(() => codeRef.current?.focus(), 50);
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (tenantId?: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiRequest<DriverVerifyResult>(locale, '/driver/login/verify', {
        method: 'POST',
        body: { document: doc, code, tenantId },
        redirectOn401: false,
      });
      if (r.step === 'tenant') return setStep({ kind: 'tenant', tenants: r.tenants });
      window.location.assign(`/${locale}/motorista`);
    } catch (e) {
      setError(msg(e));
      setCode('');
      codeRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="drv-login">
      <header className="drv-login__brand">
        <div className="drv-logo" aria-hidden>
          <svg viewBox="0 0 32 32" width="34" height="34">
            <rect x="3" y="10" width="15" height="11" rx="1.5" fill="#4FA3FF" />
            <path d="M18 13h5l4 4v4h-9z" fill="#fff" />
            <circle cx="8" cy="23" r="2.5" fill="#fff" />
            <circle cx="23" cy="23" r="2.5" fill="#fff" />
          </svg>
        </div>
        <div>
          <div className="drv-login__name">Docka</div>
          <div className="drv-login__sub">{t('login.tagline')}</div>
        </div>
      </header>

      <section className="drv-card drv-login__card">
        {otherUser && step.kind === 'doc' && <div className="drv-note">{t('login.otherUser', { name: otherUser })}</div>}
        {error && (
          <div className="drv-alert" role="alert">
            {error}
          </div>
        )}

        {step.kind === 'doc' && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <h1>{t('login.title')}</h1>
            <p className="drv-muted">{t('login.text')}</p>
            <label className="drv-field">
              <span>{t('login.document')}</span>
              <input
                className="drv-input"
                name="document"
                inputMode="text"
                autoComplete="off"
                autoCapitalize="characters"
                placeholder="000.000.000-00"
                value={doc}
                onChange={(e) => setDoc(e.target.value)}
              />
              <small className="drv-muted">{t('login.documentHint')}</small>
            </label>
            <button type="submit" className="drv-btn drv-btn--primary" disabled={busy || doc.trim().length < 3}>
              {busy ? tAll('common.loading') : t('login.send')}
            </button>
          </form>
        )}

        {step.kind === 'code' && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            <h1>{t('login.codeTitle')}</h1>
            <p className="drv-muted">
              {step.sent.phoneMasked ? t('login.codeSent', { phone: step.sent.phoneMasked, minutes: step.sent.minutes }) : t('login.codeMaybe', { minutes: step.sent.minutes })}
            </p>
            {step.sent.demoCode && (
              <div className="drv-demo" role="status">
                <span>{t('login.demo')}</span>
                <strong className="drv-demo__code">{step.sent.demoCode}</strong>
              </div>
            )}
            <label className="drv-field">
              <span>{t('login.code')}</span>
              <input
                ref={codeRef}
                className="drv-input drv-input--code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            </label>
            <button type="submit" className="drv-btn drv-btn--primary" disabled={busy || code.length !== 6}>
              {busy ? tAll('common.loading') : t('login.enter')}
            </button>
            <div className="drv-login__links">
              <button type="button" className="drv-link" disabled={busy || wait > 0} onClick={() => void send()}>
                {wait > 0 ? t('login.resendIn', { seconds: wait }) : t('login.resend')}
              </button>
              <button
                type="button"
                className="drv-link"
                onClick={() => {
                  setStep({ kind: 'doc' });
                  setError(null);
                }}
              >
                {t('login.otherDocument')}
              </button>
            </div>
          </form>
        )}

        {step.kind === 'tenant' && (
          <div>
            <h1>{t('login.tenantTitle')}</h1>
            <p className="drv-muted">{t('login.tenantText')}</p>
            <div className="drv-stack">
              {step.tenants.map((x) => (
                <button key={x.id} type="button" className="drv-btn" disabled={busy} onClick={() => void verify(x.id)}>
                  {x.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
      <DriverLangs path="/motorista/entrar" />
      <p className="drv-login__foot">{t('login.privacy')}</p>
    </main>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { DriverDocument, DriverHome } from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import DriverLangs from './DriverLangs';

type PushState = 'loading' | 'unsupported' | 'ios' | 'denied' | 'off' | 'on';
type InstallPrompt = Event & { prompt: () => Promise<void> };

const DOC_TYPES = ['cnh', 'id_document', 'mopp', 'selfie'] as const;

/** A chave pública VAPID vem em base64url; o navegador quer os bytes. */
function keyBytes(base64: string): Uint8Array {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export default function ProfileTab({ home, onToast }: { home: DriverHome; onToast: (msg: string) => void }) {
  const t = useTranslations('driverApp');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const d = home.driver;
  const [docs, setDocs] = useState<DriverDocument[] | null>(null);
  const [docType, setDocType] = useState<(typeof DOC_TYPES)[number]>('cnh');
  const [busy, setBusy] = useState(false);
  const [push, setPush] = useState<PushState>('loading');
  const [install, setInstall] = useState<InstallPrompt | null>(null);
  const [standalone, setStandalone] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    apiRequest<DriverDocument[]>(locale, '/driver/documents').then(setDocs).catch(() => setDocs([]));
  }, [locale]);

  useEffect(() => {
    setStandalone(window.matchMedia('(display-mode: standalone)').matches);
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallPrompt);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    void (async () => {
      const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return setPush(ios ? 'ios' : 'unsupported');
      if (Notification.permission === 'denied') return setPush('denied');
      const reg = await navigator.serviceWorker.ready;
      setPush((await reg.pushManager.getSubscription()) ? 'on' : 'off');
    })();
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  const enablePush = async () => {
    if (!home.pushKey) return;
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return setPush(perm === 'denied' ? 'denied' : 'off');
      const reg = await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(home.pushKey) as BufferSource }));
      await apiRequest(locale, '/driver/push', { method: 'POST', body: sub.toJSON() });
      setPush('on');
      onToast(t('profile.pushOn'));
    } catch {
      onToast(t('profile.pushFailed'));
    } finally {
      setBusy(false);
    }
  };

  const disablePush = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await apiRequest(locale, '/driver/push', { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => undefined);
        await sub.unsubscribe();
      }
      setPush('off');
    } finally {
      setBusy(false);
    }
  };

  const upload = async (f: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('docType', docType);
      form.append('file', f);
      setDocs(await apiUpload<DriverDocument[]>(locale, '/driver/documents', form));
      onToast(t('profile.docSent'));
    } catch (e) {
      onToast(e instanceof ApiFailure && e.error.message ? e.error.message : tAll('errors.generic'));
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };

  const signOut = async () => {
    setBusy(true);
    if (push === 'on') await disablePush().catch(() => undefined);
    await apiRequest(locale, '/auth/logout', { method: 'POST', redirectOn401: false }).catch(() => undefined);
    window.location.assign(`/${locale}/motorista/entrar`);
  };

  const cnhDays = d.cnhExpiresOn ? Math.floor((Date.parse(`${d.cnhExpiresOn}T12:00:00`) - Date.now()) / 86_400_000) : null;

  return (
    <div className="drv-stack">
      <section className="drv-card">
        <h2 className="drv-h2 drv-h2--in">{d.name}</h2>
        <dl className="drv-facts">
          <dt>{t('profile.document')}</dt>
          <dd className="drv-mono">{d.document}</dd>
          <dt>{t('profile.phone')}</dt>
          <dd>{d.phoneMasked}</dd>
          <dt>{t('profile.companies')}</dt>
          <dd>{d.companies.join(', ') || '—'}</dd>
          <dt>{t('profile.terminal')}</dt>
          <dd>{d.tenant}</dd>
          <dt>{t('profile.cnh')}</dt>
          <dd className={cnhDays !== null && cnhDays < 30 ? 'drv-warn' : undefined}>
            {d.cnhExpiresOn ? fmt.dateTime(new Date(`${d.cnhExpiresOn}T12:00:00`), { dateStyle: 'short' }) : '—'}
            {cnhDays !== null && cnhDays < 30 && ` · ${cnhDays < 0 ? tAll('common.expired') : tAll('common.expiresIn', { days: cnhDays })}`}
          </dd>
          <dt>{t('profile.status')}</dt>
          <dd>{t(`profile.identity.${d.identityStatus}` as never)}</dd>
        </dl>
      </section>

      <section className="drv-card">
        <h2 className="drv-h2 drv-h2--in">{t('profile.notifications')}</h2>
        {push === 'on' && <p>✅ {t('profile.pushActive')}</p>}
        {push === 'off' && <p className="drv-muted">{t('profile.pushHint')}</p>}
        {push === 'denied' && <p className="drv-warn">{t('profile.pushDenied')}</p>}
        {push === 'ios' && <p className="drv-muted">{t('profile.pushIos')}</p>}
        {push === 'unsupported' && <p className="drv-muted">{t('profile.pushUnsupported')}</p>}
        {push === 'off' && (
          <button type="button" className="drv-btn drv-btn--primary" disabled={busy || !home.pushKey} onClick={() => void enablePush()}>
            🔔 {t('profile.pushEnable')}
          </button>
        )}
        {push === 'on' && (
          <button type="button" className="drv-btn" disabled={busy} onClick={() => void disablePush()}>
            {t('profile.pushDisable')}
          </button>
        )}
        {!standalone && (
          <div className="drv-install">
            {install ? (
              <button
                type="button"
                className="drv-btn"
                onClick={() => {
                  void install.prompt();
                  setInstall(null);
                }}
              >
                📲 {t('profile.install')}
              </button>
            ) : (
              <p className="drv-muted drv-small">{t('profile.installHint')}</p>
            )}
          </div>
        )}
      </section>

      <section className="drv-card">
        <h2 className="drv-h2 drv-h2--in">{t('profile.documents')}</h2>
        <p className="drv-muted drv-small">{t('profile.documentsHint')}</p>
        <ul className="drv-docs">
          {docs?.length === 0 && <li className="drv-muted">{t('profile.noDocs')}</li>}
          {docs?.map((x) => (
            <li key={x.id}>
              <span>{tAll(`drivers.docTypes.${x.docType}` as never)}</span>
              <span className={`drv-doc drv-doc--${x.reviewStatus}`}>{tAll(`drivers.review.${x.reviewStatus}` as never)}</span>
            </li>
          ))}
        </ul>
        <div className="drv-upload">
          <select className="drv-input" name="docType" value={docType} onChange={(e) => setDocType(e.target.value as (typeof DOC_TYPES)[number])}>
            {DOC_TYPES.map((x) => (
              <option key={x} value={x}>
                {tAll(`drivers.docTypes.${x}` as never)}
              </option>
            ))}
          </select>
          <label className={`drv-btn drv-btn--primary${busy ? ' drv-btn--off' : ''}`}>
            📷 {t('profile.photo')}
            <input
              ref={file}
              type="file"
              name="file"
              accept="image/*,application/pdf"
              capture="environment"
              hidden
              disabled={busy}
              onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
            />
          </label>
        </div>
      </section>

      <section className="drv-card">
        <h2 className="drv-h2 drv-h2--in">{tAll('common.language')}</h2>
        <DriverLangs path="/motorista" persist />
      </section>

      <button type="button" className="drv-btn drv-btn--ghost" disabled={busy} onClick={() => void signOut()}>
        {tAll('common.signOut')}
      </button>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { DriverHome, DriverTrip, Inbox } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import TripCard from './TripCard';
import ProfileTab from './ProfileTab';

type Tab = 'trips' | 'inbox' | 'profile';
const POLL_MS = 20_000;

/** App do motorista: viagens (com QR Code e "Cheguei"), avisos do terminal e perfil. */
export default function DriverApp() {
  const t = useTranslations('driverApp');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const [tab, setTab] = useState<Tab>('trips');
  const [home, setHome] = useState<DriverHome | null>(null);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setHome(await apiRequest<DriverHome>(locale, '/driver'));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiFailure && e.status === 0 ? tAll('errors.offline') : tAll('errors.generic'));
    }
  }, [locale, tAll]);
  const loadInbox = useCallback(async () => {
    try {
      setInbox(await apiRequest<Inbox>(locale, '/driver/inbox'));
    } catch {
      /* a lista de avisos tenta de novo na próxima atualização */
    }
  }, [locale]);

  useEffect(() => {
    void load();
    const h = setInterval(() => document.visibilityState === 'visible' && void load(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && void load();
    const onMsg = (e: MessageEvent) => e.data?.type === 'docka:refresh' && void load();
    document.addEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => {
      clearInterval(h);
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onMsg);
    };
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(h);
  }, [toast]);

  // abrir a aba de avisos marca todos como lidos
  useEffect(() => {
    if (tab !== 'inbox') return;
    void (async () => {
      await loadInbox();
      await apiRequest(locale, '/driver/inbox/read', { method: 'POST', body: { all: true } }).catch(() => undefined);
      await load();
    })();
  }, [tab, locale, load, loadInbox]);

  const replace = (trip: DriverTrip) => setHome((h) => (h ? { ...h, trips: h.trips.map((x) => (x.id === trip.id ? trip : x)) } : h));
  const trips = home?.trips ?? [];
  const current = trips.filter((x) => !['done', 'cancelled', 'no_show', 'rejected'].includes(x.state));
  const past = trips.filter((x) => ['done', 'cancelled', 'no_show', 'rejected'].includes(x.state));
  const first = home?.driver.name.split(' ')[0] ?? '';

  return (
    <div className="drv-app">
      <header className="drv-top">
        <div>
          <div className="drv-top__hello">{home ? t('hello', { name: first }) : 'Docka'}</div>
          <div className="drv-top__sub">{home?.driver.companies.join(' · ') || home?.driver.tenant || ''}</div>
        </div>
        <button type="button" className="drv-top__refresh" aria-label={tAll('common.refresh')} onClick={() => void load()}>
          ↻
        </button>
      </header>

      <main className="drv-main">
        {error && (
          <div className="drv-alert" role="alert">
            {error}
          </div>
        )}

        {tab === 'trips' && (
          <>
            {!home && !error && <p className="drv-muted drv-pad">{tAll('common.loading')}</p>}
            {home && current.length === 0 && (
              <div className="drv-card drv-empty">
                <strong>{t('trips.emptyTitle')}</strong>
                <p className="drv-muted">{t('trips.empty')}</p>
              </div>
            )}
            {current.map((trip, i) => (
              <TripCard key={trip.id} trip={trip} expanded={i === 0} onChange={replace} onToast={setToast} />
            ))}
            {past.length > 0 && (
              <>
                <h2 className="drv-h2">{t('trips.earlier')}</h2>
                {past.map((trip) => (
                  <TripCard key={trip.id} trip={trip} expanded={false} onChange={replace} onToast={setToast} />
                ))}
              </>
            )}
          </>
        )}

        {tab === 'inbox' && (
          <>
            <h2 className="drv-h2">{t('inbox.title')}</h2>
            {!inbox && <p className="drv-muted drv-pad">{tAll('common.loading')}</p>}
            {inbox?.items.length === 0 && <p className="drv-muted drv-pad">{t('inbox.empty')}</p>}
            <ul className="drv-inbox">
              {inbox?.items.map((n) => (
                <li key={n.id} className={n.readAt ? 'drv-card drv-msg' : 'drv-card drv-msg drv-msg--new'}>
                  <strong>{n.subject}</strong>
                  <span>{n.body}</span>
                  <small className="drv-muted">{fmt.dateTime(new Date(n.createdAt), { dateStyle: 'short', timeStyle: 'short' })}</small>
                </li>
              ))}
            </ul>
          </>
        )}

        {tab === 'profile' && home && <ProfileTab home={home} onToast={setToast} />}
      </main>

      <nav className="drv-tabs" aria-label={t('tabs.label')}>
        {(['trips', 'inbox', 'profile'] as const).map((x) => (
          <button key={x} type="button" className={tab === x ? 'drv-tab drv-tab--on' : 'drv-tab'} aria-current={tab === x ? 'page' : undefined} onClick={() => setTab(x)}>
            <span className="drv-tab__icon" aria-hidden>
              {x === 'trips' ? '🚚' : x === 'inbox' ? '🔔' : '👤'}
            </span>
            <span>{t(`tabs.${x}`)}</span>
            {x === 'inbox' && (home?.unread ?? 0) > 0 && <span className="drv-tab__badge">{home!.unread}</span>}
          </button>
        ))}
      </nav>
      {toast && (
        <div className="drv-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

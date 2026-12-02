'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { Inbox, InboxItem } from '@docka/shared';
import { apiRequest } from '@/lib/api';

const POLL_MS = 60_000;

/** Sininho do cabeçalho: avisos da pessoa logada, com contador de não lidos. */
export default function NotificationBell() {
  const t = useTranslations('notify');
  const locale = useLocale();
  const fmt = useFormatter();
  const [open, setOpen] = useState(false);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setInbox(await apiRequest<Inbox>(locale, '/notifications?limit=15'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [locale]);

  useEffect(() => {
    void load();
    const id = setInterval(() => document.visibilityState === 'visible' && void load(), POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    void load();
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open, load]);

  const markRead = async (body: { ids?: string[]; all?: boolean }) => {
    await apiRequest(locale, '/notifications/read', { method: 'POST', body }).catch(() => undefined);
    await load();
  };

  const openItem = async (n: InboxItem) => {
    if (!n.readAt) await markRead({ ids: [n.id] });
    if (n.href) window.location.assign(`/${locale}${n.href}`);
  };

  const unread = inbox?.unread ?? 0;
  const when = (iso: string) => {
    const d = new Date(iso);
    return Date.now() - d.getTime() < 86_400_000 ? fmt.relativeTime(d, new Date()) : fmt.dateTime(d, { dateStyle: 'short', timeStyle: 'short' });
  };

  return (
    <div className="bell" ref={box}>
      <button
        type="button"
        className="bell__button"
        aria-expanded={open}
        aria-label={unread ? t('bell.unread', { count: unread }) : t('bell.title')}
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 && <span className="bell__count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="bell__panel" role="dialog" aria-label={t('bell.title')}>
          <div className="bell__head">
            <strong>{t('bell.title')}</strong>
            {unread > 0 && (
              <button type="button" className="link-button small" onClick={() => void markRead({ all: true })}>
                {t('bell.markAll')}
              </button>
            )}
          </div>
          {failed && !inbox ? (
            <p className="muted pad small">{t('bell.error')}</p>
          ) : !inbox ? (
            <p className="muted pad small">…</p>
          ) : inbox.items.length === 0 ? (
            <p className="muted pad small">{t('bell.empty')}</p>
          ) : (
            <ul className="bell__list">
              {inbox.items.map((n) => (
                <li key={n.id}>
                  <button type="button" className={n.readAt ? 'bell__item' : 'bell__item bell__item--new'} onClick={() => void openItem(n)}>
                    <span className="bell__subject">
                      {!n.readAt && <span className="bell__dot" aria-label={t('bell.new')} />}
                      {n.subject}
                    </span>
                    <span className="bell__body">{n.body}</span>
                    <span className="bell__time">{when(n.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <a className="bell__foot" href={`/${locale}/conta/notificacoes`}>
            {t('bell.preferences')}
          </a>
        </div>
      )}
    </div>
  );
}

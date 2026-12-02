'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { apiRequest } from '@/lib/api';

export default function UserMenu(props: {
  name: string;
  email: string;
  tenant: string;
  facility: string | null;
  role: string;
  canSwitch: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const signOut = async () => {
    setBusy(true);
    await apiRequest(locale, '/auth/logout', { method: 'POST', redirectOn401: false }).catch(() => undefined);
    window.location.assign(`/${locale}/login?signedOut=1`);
  };

  const initials = props.name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="user-menu" ref={box}>
      <button type="button" className="user-menu__button" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden>
          {initials}
        </span>
        <span className="user-menu__text">
          <span className="user-menu__name">{props.name}</span>
          <span className="user-menu__sub">{props.facility ?? props.tenant}</span>
        </span>
      </button>
      {open && (
        <div className="user-menu__panel" role="menu">
          <div className="user-menu__info">
            <div className="strong">{props.name}</div>
            <div className="muted small">{props.email}</div>
            <div className="small">{props.tenant}</div>
            {props.facility && <div className="small">{props.facility}</div>}
            <div className="small">
              <span className="badge badge--role">{props.role}</span>
            </div>
          </div>
          <a role="menuitem" className="user-menu__item" href={`/${locale}/conta/senha`}>
            {t('nav.myPassword')}
          </a>
          <a role="menuitem" className="user-menu__item" href={`/${locale}/conta/notificacoes`}>
            {t('nav.myNotifications')}
          </a>
          {props.canSwitch && (
            <a role="menuitem" className="user-menu__item" href={`/${locale}/login?select=1`}>
              {t('nav.switchRole')}
            </a>
          )}
          <button role="menuitem" type="button" className="user-menu__item" disabled={busy} onClick={() => void signOut()}>
            {t('common.signOut')}
          </button>
        </div>
      )}
    </div>
  );
}

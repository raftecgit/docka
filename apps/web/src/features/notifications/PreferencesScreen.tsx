'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { NotifyPreference } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';

/** Minha conta › Notificações: quais avisos também chegam por e-mail (no sininho chegam todos). */
export default function PreferencesScreen({ email }: { email: string }) {
  const t = useTranslations('notify');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [toast, showToast] = useToast();
  const prefs = useLoader<NotifyPreference[]>(() => apiRequest(locale, '/notifications/preferences'), [locale]);
  const [rows, setRows] = useState<NotifyPreference[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (prefs.data) setRows(prefs.data);
  }, [prefs.data]);
  const dirty = !!prefs.data && rows.some((r, i) => r.email !== prefs.data![i]?.email);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      prefs.setData(await apiRequest<NotifyPreference[]>(locale, '/notifications/preferences', { method: 'PUT', body: { items: rows } }));
      showToast(t('prefs.saved'));
    } catch (e) {
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="content">
      <div className="card narrow-card">
        <h1>{t('prefs.title')}</h1>
        <p className="muted">{t('prefs.subtitle', { email })}</p>
        {(error || prefs.error) && <div className="alert alert-error">{tr((error ?? prefs.error)!)}</div>}
        <table className="table prefs-table">
          <thead>
            <tr>
              <th>{t('prefs.event')}</th>
              <th>{t('prefs.byEmail')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.event}>
                <td>
                  <div className="strong">{t(`events.${r.event}`)}</div>
                  <div className="muted small">{t(`eventHints.${r.event}`)}</div>
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${t(`events.${r.event}`)}: ${t('prefs.byEmail')}`}
                    checked={r.email}
                    onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, email: e.target.checked } : x)))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">{t('prefs.accountNote')}</p>
        <div className="button-row">
          <button type="button" className="btn" disabled={!dirty || busy} onClick={() => prefs.data && setRows(prefs.data)}>
            {tAll('common.discard')}
          </button>
          <button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
            {busy ? tAll('common.loading') : tAll('common.save')}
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

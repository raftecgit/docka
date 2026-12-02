'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { MESSAGE_TABS, type IntegrationMessageDetail, type IntegrationMessagePage, type MessageTab } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { errorCode, useLoader, useTr } from '@/components/registry/hooks';

const TONE: Record<string, string> = { acked: 'ok', sent: 'info', pending: 'info', paused: 'grey', failed: 'warn', dead_letter: 'bad', discarded: 'grey' };
const SYSTEMS = ['TOS', 'WMS', 'GOS', 'TAS', 'CUSTOMS', 'ERP', 'TMS', 'RAIL'];

/** Leituras e envios com TOS, WMS, GOS…: o que está na fila, o que falhou e o que foi para a DLQ. */
export default function MessagesPanel({ canManage, when, onChanged }: { canManage: boolean; when: (iso: string | null) => string; onChanged: (message: string) => void }) {
  const t = useTranslations('integrations.messages');
  const tI = useTranslations('integrations');
  const locale = useLocale();
  const tr = useTr();
  const [tab, setTab] = useState<MessageTab>('all');
  const [system, setSystem] = useState('');
  const page = useLoader<IntegrationMessagePage>(() => apiRequest(locale, `/integrations/messages?tab=${tab}&system=${system}`), [locale, tab, system]);
  const [sel, setSel] = useState<string | null>(null);
  const detail = useLoader<IntegrationMessageDetail | null>(() => (sel ? apiRequest(locale, `/integrations/messages/${sel}`) : Promise.resolve(null)), [locale, sel]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (page.data && !page.data.rows.some((r) => r.id === sel)) setSel(page.data.rows.find((r) => ['dead_letter', 'failed'].includes(r.status))?.id ?? page.data.rows[0]?.id ?? null);
  }, [page.data, sel]);

  const act = async (action: 'retry' | 'discard') => {
    if (!sel) return;
    if (action === 'discard' && !window.confirm(t('confirmDiscard'))) return;
    setBusy(true);
    setError(null);
    try {
      const m = await apiRequest<IntegrationMessageDetail>(locale, `/integrations/messages/${sel}/${action}`, { method: 'POST', body: {} });
      onChanged(t(action === 'retry' ? 'retried' : 'discarded', { type: m.messageType }));
      void page.reload();
      void detail.reload();
    } catch (e) {
      setError(tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const m = detail.data;
  const total = page.data ? page.data.counts.all : 0;

  return (
    <div className="card dash-card">
      <div className="dash-card__head">
        <strong>{t('title')}</strong>
        <div className="intg-files__tools">
          <label className="inline-field small">
            <span>{t('system')}</span>
            <select className="input input--small" value={system} onChange={(e) => setSystem(e.target.value)}>
              <option value="">{t('allSystems')}</option>
              {SYSTEMS.map((s) => (
                <option key={s} value={s}>
                  {tI(`systems.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <div className="type-chips" role="tablist" aria-label={t('title')}>
            {MESSAGE_TABS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(k)}>
                {t(`tabs.${k}`)} <span className="muted">{page.data?.counts[k] ?? ''}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
      {page.error && <div className="alert alert-error">{tr(page.error)}</div>}
      {page.data && page.data.rows.length === 0 ? (
        <p className="muted pad">{total === 0 && tab === 'all' && !system ? t('empty') : t('emptyFilter')}</p>
      ) : (
        <div className="intg-split">
          <div className="table-wrap">
            <table className="table table--compact intg-table">
              <thead>
                <tr>
                  <th>{t('time')}</th>
                  <th>{t('direction')}</th>
                  <th>{t('system')}</th>
                  <th>{t('type')}</th>
                  <th>{t('reference')}</th>
                  <th className="num">{t('attempts')}</th>
                  <th>{t('status')}</th>
                </tr>
              </thead>
              <tbody>
                {page.data?.rows.map((r) => (
                  <tr key={r.id} className={r.id === sel ? 'is-on' : undefined} tabIndex={0} onClick={() => setSel(r.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(r.id)}>
                    <td className="small">{when(r.createdAt)}</td>
                    <td>
                      <span className={`badge badge--dir-${r.direction}`}>{t(`dir.${r.direction}`)}</span>
                    </td>
                    <td>{tI(`systems.${r.systemType}`)}</td>
                    <td className="mono small">{r.messageType}</td>
                    <td className="small">{r.correlationId ?? '—'}</td>
                    <td className="num">{r.attempts}</td>
                    <td>
                      <span className={`badge badge--tone-${TONE[r.status] ?? 'grey'}`}>{t(`statuses.${r.status}`)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="intg-detail">
            {m && (
              <>
                <div className="intg-detail__head">
                  <div>
                    <div className="mono strong">{m.messageType}</div>
                    <div className="small muted">{[m.connector, m.queue, `id ${m.id.slice(0, 8)}`].filter(Boolean).join(' · ')}</div>
                  </div>
                  <span className={`badge badge--tone-${TONE[m.status] ?? 'grey'}`}>{t(`statuses.${m.status}`)}</span>
                </div>
                {error && <div className="alert alert-error">{error}</div>}
                {m.lastError && ['failed', 'dead_letter'].includes(m.status) && (
                  <div className="alert alert-error small">
                    <strong>{t('error')}</strong> {m.lastError}
                  </div>
                )}
                <div>
                  <div className="small strong">{t('payload')}</div>
                  <pre className="edi-raw edi-raw--json">{typeof m.payload === 'string' ? m.payload : JSON.stringify(m.payload, null, 2)}</pre>
                </div>
                {m.attemptsLog.length > 0 && (
                  <ul className="small muted intg-attempts">
                    {m.attemptsLog.map((a) => (
                      <li key={a.no}>
                        #{a.no} · {when(a.at)} · {a.ok ? t('attemptOk') : (a.error ?? t('attemptFail'))}
                        {a.httpStatus ? ` · HTTP ${a.httpStatus}` : ''}
                        {a.latencyMs !== null ? ` · ${a.latencyMs} ms` : ''}
                      </li>
                    ))}
                  </ul>
                )}
                {m.actions.length > 0 && (
                  <ul className="small muted intg-attempts">
                    {m.actions.map((a, i) => (
                      <li key={i}>{t('actionLog', { action: t(`actionNames.${a.action}`), user: a.user ?? '—', when: when(a.at) })}</li>
                    ))}
                  </ul>
                )}
                {canManage && (
                  <div className="row-actions">
                    {['failed', 'dead_letter'].includes(m.status) && (
                      <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void act('retry')}>
                        {m.status === 'dead_letter' ? t('moveFromDlq') : t('retry')}
                      </button>
                    )}
                    {['failed', 'dead_letter', 'pending', 'paused'].includes(m.status) && (
                      <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void act('discard')}>
                        {t('discard')}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

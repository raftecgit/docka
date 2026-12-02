'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { OUTBOX_FILTERS, type OutboxDetail, type OutboxFilter, type OutboxPage, type OutboxStatus } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import Pager from '@/components/registry/Pager';
import { errorCode, useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

const BADGE: Record<OutboxStatus, string> = { queued: 'pending', sent: 'active', held: 'role', failed: 'blocked' };

/**
 * Caixa de saída: todos os e-mails do cliente (convites, senhas, avisos), com a situação de cada um.
 * Sem servidor de e-mail configurado, é aqui que eles ficam ("retidos") — útil na demonstração.
 */
export default function OutboxScreen() {
  const t = useTranslations();
  const tn = useTranslations('notify.outbox');
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, showToast] = useToast();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<OutboxFilter>('all');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const dq = useDebounced(q);

  const list = useLoader<OutboxPage>(
    () => apiRequest(locale, `/notifications/outbox?q=${encodeURIComponent(dq)}&filter=${filter}&page=${page}`),
    [locale, dq, filter, page],
  );
  const detail = useLoader<OutboxDetail | null>(
    () => (selected ? apiRequest(locale, `/notifications/outbox/${selected}`) : Promise.resolve(null)),
    [locale, selected],
  );
  const data = list.data;
  const d = detail.data;
  const date = (iso: string | null) => (iso ? fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const event = (code: string) => (t.has(`notify.events.${code}`) ? t(`notify.events.${code}` as never) : code);
  const errorText = (code: string | null) => (code ? (t.has(`notify.errors.${code}`) ? t(`notify.errors.${code}` as never) : code) : null);

  const resend = async () => {
    if (!d) return;
    setBusy(true);
    setPanelError(null);
    try {
      await apiRequest(locale, `/notifications/outbox/${d.id}/resend`, { method: 'POST' });
      showToast(tn('resent'));
      await new Promise((r) => setTimeout(r, 1200));
      await Promise.all([list.reload(), detail.reload()]);
    } catch (e) {
      setPanelError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  // links do e-mail abrem em outra aba (a prévia fica isolada, sem scripts)
  const preview = d?.html?.replace('<head>', '<head><base target="_blank">') ?? null;

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{`${t('nav.registry')} › ${t('catalog.groups.access')}`}</div>
          <h1>{tn('title')}</h1>
          <p className="muted">{tn('subtitle')}</p>
        </div>
        <button type="button" className="btn" onClick={() => void list.reload()}>
          ↻ {t('common.refresh')}
        </button>
      </div>

      {data && (
        <div className={data.mail.mode === 'smtp' ? 'alert alert-info outbox-mode' : 'alert alert-warn outbox-mode'} role="status">
          {data.mail.mode === 'smtp' ? (
            tn('modeSmtp', { host: data.mail.host ?? '', from: data.mail.from ?? '—' })
          ) : (
            <>
              <div className="strong">{tn('modeOutboxTitle')}</div>
              {tn('modeOutbox')}
            </>
          )}
        </div>
      )}

      <div className={selected ? 'split split--open' : 'split'}>
        <div className="card">
          <div className="toolbar">
            <input
              type="search"
              className="input input-search"
              placeholder={tn('search')}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="tabs" role="tablist">
            {OUTBOX_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                role="tab"
                aria-selected={filter === f}
                className={`tab${filter === f ? ' tab--active' : ''}${f === 'failed' && (data?.counts.failed ?? 0) > 0 ? ' tab--attention' : ''}`}
                onClick={() => {
                  setFilter(f);
                  setPage(1);
                }}
              >
                {tn(`filters.${f}`)}
                <span className="count">{data ? data.counts[f] : '–'}</span>
              </button>
            ))}
          </div>
          {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
          <table className="table" aria-busy={list.loading}>
            <thead>
              <tr>
                <th>{tn('columns.when')}</th>
                <th>{tn('columns.to')}</th>
                <th>{tn('columns.subject')}</th>
                <th>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((m) => (
                <tr key={m.id} className={m.id === selected ? 'row row--selected' : 'row'} tabIndex={0} onClick={() => setSelected(m.id)} onKeyDown={(e) => e.key === 'Enter' && setSelected(m.id)}>
                  <td className="small nowrap">{date(m.createdAt)}</td>
                  <td>
                    <div className="strong">{m.userName ?? '—'}</div>
                    <div className="muted small">{m.recipient ?? '—'}</div>
                  </td>
                  <td>
                    <div>
                      {m.channel === 'sms' && <span className="badge badge--role">{tn('sms')}</span>} {m.subject || <span className="muted">{event(m.event)}</span>}
                    </div>
                    <div className="muted small">{event(m.event)}</div>
                  </td>
                  <td>
                    <span className={`badge badge--${BADGE[m.status]}`}>{tn(`status.${m.status}`)}</span>
                  </td>
                </tr>
              ))}
              {data?.items.length === 0 && (
                <tr>
                  <td colSpan={4} className="empty">
                    {q || filter !== 'all' ? t('common.noResults') : tn('empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </div>

        {selected ? (
          <aside className="card panel" aria-label={t('common.details')}>
            <div className="panel__head">
              <div>
                <h2>{d?.subject ?? (d ? event(d.event) : '…')}</h2>
                {d && (
                  <div className="muted small">
                    {tn('toLine', { to: d.recipient ?? '—' })} · {event(d.event)}
                  </div>
                )}
              </div>
              <button type="button" className="btn btn-ghost" onClick={() => setSelected(null)} aria-label={t('common.close')}>
                ✕
              </button>
            </div>
            {(panelError || detail.error) && <div className="alert alert-error">{tr((panelError ?? detail.error)!)}</div>}
            {d && (
              <div className="pad stack">
                <dl className="facts">
                  <dt>{t('common.status')}</dt>
                  <dd>
                    <span className={`badge badge--${BADGE[d.status]}`}>{tn(`status.${d.status}`)}</span>
                    {d.status === 'held' && <div className="muted small">{tn(d.channel === 'sms' ? 'smsHeld' : 'heldHint')}</div>}
                  </dd>
                  <dt>{tn('columns.when')}</dt>
                  <dd>{date(d.createdAt)}</dd>
                  {d.sentAt && (
                    <>
                      <dt>{tn('sentAt')}</dt>
                      <dd>{date(d.sentAt)}</dd>
                    </>
                  )}
                  {d.attempts > 0 && (
                    <>
                      <dt>{tn('attempts')}</dt>
                      <dd>{d.attempts}</dd>
                    </>
                  )}
                  {d.error && (
                    <>
                      <dt>{tn('error')}</dt>
                      <dd className="warn-text">{errorText(d.error)}</dd>
                    </>
                  )}
                </dl>
                {d.channel === 'sms' ? (
                  <div className="sms-preview">{d.body ?? '—'}</div>
                ) : preview ? (
                  <iframe className="mail-preview" title={tn('preview')} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={preview} />
                ) : (
                  <p className="muted">{tn('noPreview')}</p>
                )}
                {(d.status === 'held' || d.status === 'failed') && (
                  <div className="button-row">
                    <button type="button" className="btn" disabled={busy} onClick={() => void resend()}>
                      {busy ? t('common.loading') : tn('resend')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </aside>
        ) : (
          <aside className="card panel panel--hint">
            <p className="muted">{tn('selectHint')}</p>
          </aside>
        )}
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

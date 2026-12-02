'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { ConnectorCard, IntegrationOverview, PollResult, RefOption, TestResult, CodecoResult } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { hm } from '../slots/ztime';
import ConnectorDrawer from './ConnectorDrawer';
import EdiFilesPanel from './EdiFilesPanel';
import MessagesPanel from './MessagesPanel';

const TZ = 'America/Sao_Paulo';

export default function IntegrationsScreen({ defaultFacilityId, canManage }: { defaultFacilityId: string | null; canManage: boolean }) {
  const t = useTranslations('integrations');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();

  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  const ov = useLoader<IntegrationOverview>(() => apiRequest(locale, `/integrations?facilityId=${facilityId}`), [locale, facilityId]);
  useEffect(() => {
    const h = setInterval(() => void ov.reload(), 60000);
    return () => clearInterval(h);
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<{ connector: ConnectorCard | null } | null>(null);
  const [filesKey, setFilesKey] = useState(0);
  const [openFile, setOpenFile] = useState<string | null>(null);

  const d = ov.data;
  const k = d?.kpis;
  const num = (n: number) => fmt.number(n);
  const when = (iso: string | null) => {
    if (!iso) return '—';
    const dt = new Date(iso);
    const today = new Date().toDateString() === dt.toDateString();
    return today ? hm(iso, TZ) : fmt.dateTime(dt, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: TZ });
  };
  const refresh = () => {
    void ov.reload();
    setFilesKey((x) => x + 1);
  };

  const act = async <T,>(key: string, run: () => Promise<T>, done: (r: T) => string) => {
    setBusy(key);
    try {
      const r = await run();
      setToast(done(r));
      refresh();
    } catch (e) {
      setToast(tr(errorCode(e)));
    } finally {
      setBusy(null);
    }
  };

  const poll = (connectorId?: string) =>
    act('poll', () => apiRequest<PollResult>(locale, '/integrations/poll', { method: 'POST', body: connectorId ? { connectorId } : {} }), (r) =>
      r.connectors === 0
        ? t('poll.noConnectors')
        : r.found === 0
          ? t('poll.nothing')
          : t('poll.done', { processed: r.processed, duplicates: r.duplicates, errors: r.errors.length }),
    );

  const kpis = k
    ? [
        { key: 'messages', value: num(k.messagesToday), note: t('kpi.messagesNote'), warn: false },
        { key: 'success', value: k.successPct === null ? '—' : `${fmt.number(k.successPct, { maximumFractionDigits: 1 })}%`, note: k.successPct === null ? t('kpi.successNone') : t('kpi.successNote'), warn: k.successPct !== null && k.successPct < 98 },
        { key: 'dlq', value: num(k.dlq), note: t('kpi.dlqNote'), warn: k.dlq > 0 },
        { key: 'files', value: num(k.filesToday), note: t('kpi.filesNote', { count: k.filesWithErrors }), warn: k.filesWithErrors > 0 },
        { key: 'bookings', value: `+${num(k.bookingsCreated)}`, note: t('kpi.bookingsNote', { updated: k.bookingsUpdated, cancelled: k.bookingsCancelled }), warn: false },
        { key: 'openErrors', value: num(k.openErrors), note: t('kpi.openErrorsNote'), warn: k.openErrors > 0 },
      ]
    : [];

  return (
    <section className="content content--wide intg">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            {t('subtitle')}
            {d && ` · ${t('updated', { time: hm(d.generatedAt, TZ) })}`}
          </p>
        </div>
        <div className="page-head__actions">
          <label className="inline-field">
            <span>{tAll('catalog.common.facility')}</span>
            <select className="input" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
              <option value="">{t('allFacilities')}</option>
              {facilities.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          {canManage && (
            <>
              <button type="button" className="btn" disabled={busy === 'poll'} onClick={() => void poll()}>
                {busy === 'poll' ? tAll('common.loading') : t('pollNow')}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setDrawer({ connector: null })}>
                + {t('newConnector')}
              </button>
            </>
          )}
        </div>
      </div>
      {ov.error && <div className="alert alert-error">{tr(ov.error)}</div>}

      {d && (
        <>
          <div className="dash-kpis">
            {kpis.map((x) => (
              <div key={x.key} className="card kpi">
                <div className="muted small">{t(`kpi.${x.key}`)}</div>
                <div className={`kpi__value${x.warn ? ' kpi__value--warn' : ''}`}>{x.value}</div>
                <div className={`small kpi__note${x.warn ? ' kpi__note--warn' : ''}`}>{x.note}</div>
              </div>
            ))}
          </div>

          <div className="intg-top">
            {/* conectores */}
            <div className="card dash-card">
              <div className="dash-card__head">
                <strong>{t('connectors.title')}</strong>
                <span className="muted small">{d.pollSeconds ? t('connectors.autoPoll', { seconds: d.pollSeconds }) : t('connectors.autoPollOff')}</span>
              </div>
              {d.connectors.length === 0 ? (
                <p className="muted pad">{t('connectors.empty')}</p>
              ) : (
                <div className="conn-grid">
                  {d.connectors.map((c) => (
                    <div key={c.id} className={`conn conn--${c.state}`}>
                      <div className="conn__head">
                        <i className={`conn__dot conn__dot--${c.state}`} aria-hidden="true" />
                        <strong className="conn__name">{c.name}</strong>
                        <span className={`badge badge--conn-${c.state}`}>{t(`state.${c.state}`)}</span>
                      </div>
                      <div className="muted small">
                        {t(`systems.${c.systemType}`)} · {t(`protocols.${c.protocol}`)}
                        {c.edi?.companyName && ` · ${c.edi.companyName}`}
                      </div>
                      {c.edi && (
                        <div className="muted small mono conn__path" title={d.exchangeDir}>
                          {c.edi.unbSenderId} → {c.edi.unbReceiverId}
                          {c.edi.inboundPath && ` · ${c.edi.inboundPath}`}
                          {c.edi.waiting !== null && c.edi.waiting > 0 && <span className="conn__waiting"> · {t('connectors.waiting', { count: c.edi.waiting })}</span>}
                        </div>
                      )}
                      <dl className="conn__stats">
                        <div>
                          <dt>{t('connectors.today')}</dt>
                          <dd>{num(c.today)}</dd>
                        </div>
                        <div>
                          <dt>{t('connectors.errors')}</dt>
                          <dd className={c.errorsToday ? 'warn-text' : undefined}>{num(c.errorsToday)}</dd>
                        </div>
                        <div>
                          <dt>{t('connectors.lastOk')}</dt>
                          <dd>{when(c.lastOkAt)}</dd>
                        </div>
                      </dl>
                      {c.lastTestAt && (
                        <div className="small muted">
                          {t(c.lastTestOk ? 'connectors.testedOk' : 'connectors.testedFail', { when: when(c.lastTestAt) })}
                        </div>
                      )}
                      {canManage && (
                        <div className="conn__actions">
                          <button
                            type="button"
                            className="btn btn-small"
                            disabled={busy === c.id}
                            onClick={() =>
                              void act(c.id, () => apiRequest<ConnectorCard>(locale, `/integrations/connectors/${c.id}/${c.paused ? 'resume' : 'pause'}`, { method: 'POST' }), () =>
                                t(c.paused ? 'connectors.resumed' : 'connectors.paused', { name: c.name }),
                              )
                            }
                          >
                            {c.paused ? t('connectors.resume') : t('connectors.pause')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-small"
                            disabled={busy === c.id}
                            onClick={() =>
                              void act(c.id, () => apiRequest<TestResult>(locale, `/integrations/connectors/${c.id}/test`, { method: 'POST' }), (r) =>
                                `${c.name}: ${tr(r.detail, r.values as Record<string, string | number>)}`,
                              )
                            }
                          >
                            {t('connectors.test')}
                          </button>
                          {c.edi && c.edi.inboundPath && !c.paused && (
                            <button type="button" className="btn btn-small" disabled={busy === 'poll'} onClick={() => void poll(c.id)}>
                              {t('connectors.fetch')}
                            </button>
                          )}
                          {c.edi?.sendCodeco && (
                            <button
                              type="button"
                              className="btn btn-small"
                              disabled={busy === c.id}
                              onClick={() =>
                                void act(c.id, () => apiRequest<CodecoResult>(locale, '/integrations/codeco', { method: 'POST', body: { connectorId: c.id } }), (r) =>
                                  r.fileId ? t('connectors.codecoDone', { count: r.messages }) : t('connectors.codecoNothing'),
                                )
                              }
                            >
                              {t('connectors.codeco')}
                            </button>
                          )}
                          <button type="button" className="btn btn-small btn-ghost" onClick={() => setDrawer({ connector: c })}>
                            {tAll('common.edit')}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* filas do broker */}
            <aside className="card dash-card">
              <div className="dash-card__head">
                <strong>{t('queues.title')}</strong>
              </div>
              {d.queues.length === 0 ? (
                <p className="muted small pad">{t('queues.empty')}</p>
              ) : (
                <div className="table-wrap">
                  <table className="table table--compact">
                    <thead>
                      <tr>
                        <th>{t('queues.queue')}</th>
                        <th className="num">{t('queues.pending')}</th>
                        <th className="num">{t('queues.consumers')}</th>
                        <th className="num">{t('queues.today')}</th>
                        <th className="num">DLQ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.queues.map((q) => (
                        <tr key={q.broker + q.queue}>
                          <td className="mono small">{q.queue}</td>
                          <td className={`num${q.pending > 2 ? ' warn-text' : ''}`}>{num(q.pending)}</td>
                          <td className="num">{num(q.consumers)}</td>
                          <td className="num">{q.today === null ? '—' : num(q.today)}</td>
                          <td className="num">{q.dlq ? <span className="badge badge--blocked">{num(q.dlq)}</span> : 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="muted small pad">{t('queues.sampled', { broker: d.queues[0].broker, time: hm(d.queues[0].sampledAt, TZ) })}</p>
                </div>
              )}
              <p className="muted small pad intg-dir">
                {t('exchangeDir')}
                <br />
                <code>{d.exchangeDir}</code>
              </p>
            </aside>
          </div>

          <EdiFilesPanel
            key={filesKey}
            connectors={d.connectors}
            canManage={canManage}
            when={when}
            openId={openFile}
            onOpen={setOpenFile}
            onChanged={(msg) => {
              setToast(msg);
              void ov.reload();
            }}
          />
          <MessagesPanel canManage={canManage} when={when} onChanged={(msg) => { setToast(msg); void ov.reload(); }} />
        </>
      )}

      {drawer && (
        <ConnectorDrawer
          connector={drawer.connector}
          facilities={facilities.data ?? []}
          defaultFacilityId={facilityId || defaultFacilityId}
          onClose={() => setDrawer(null)}
          onSaved={(c, created) => {
            setDrawer(null);
            setToast(t(created ? 'connectors.created' : 'connectors.saved', { name: c.name }));
            refresh();
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

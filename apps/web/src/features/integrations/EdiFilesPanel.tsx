'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EDI_FILE_TABS, type ConnectorCard, type EdiErrorRow, type EdiFileDetail, type EdiFilePage, type EdiFileTab } from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { errorCode, useDebounced, useLoader, useTr } from '@/components/registry/hooks';

const IN_STATUS: Record<string, string> = { processed: 'ok', partial: 'warn', error: 'bad', rejected: 'bad', received: 'info', parsing: 'info', parsed: 'info' };
const OUT_STATUS: Record<string, string> = { sent: 'info', queued_out: 'warn', awaiting_ack: 'warn', acknowledged: 'ok' };

export default function EdiFilesPanel({
  connectors,
  canManage,
  when,
  openId,
  onOpen,
  onChanged,
}: {
  connectors: ConnectorCard[];
  canManage: boolean;
  when: (iso: string | null) => string;
  openId: string | null;
  onOpen: (id: string | null) => void;
  onChanged: (message: string) => void;
}) {
  const t = useTranslations('integrations.files');
  const tI = useTranslations('integrations');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();

  const [tab, setTab] = useState<EdiFileTab>('all');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const page = useLoader<EdiFilePage>(() => apiRequest(locale, `/integrations/edi-files?tab=${tab}&q=${encodeURIComponent(dq)}`), [locale, tab, dq]);
  const detail = useLoader<EdiFileDetail | null>(() => (openId ? apiRequest(locale, `/integrations/edi-files/${openId}`) : Promise.resolve(null)), [locale, openId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mapValue, setMapValue] = useState<Record<string, string>>({});
  const [mapError, setMapError] = useState<Record<string, string>>({});
  const [focus, setFocus] = useState<{ from: number; to: number } | null>(null);
  const [upload, setUpload] = useState(false);
  const rawRef = useRef<HTMLDivElement>(null);

  // abre o primeiro com problema (ou o mais recente) quando a lista chega ou quando o aberto não está na aba
  const [pinned, setPinned] = useState<string | null>(openId);
  useEffect(() => {
    const rows = page.data?.rows;
    if (!rows?.length) return;
    if (openId && (rows.some((r) => r.id === openId) || openId === pinned)) return;
    onOpen((rows.find((r) => ['partial', 'error', 'rejected'].includes(r.status)) ?? rows[0]).id);
  }, [page.data, openId, onOpen, pinned]);
  useEffect(() => setPinned(null), [tab, dq]);
  useEffect(() => {
    setFocus(null);
    setError(null);
    setMapError({});
  }, [openId]);

  const f = detail.data;
  const partners = connectors.filter((c) => c.edi);
  const errorLines = useMemo(() => new Set((f?.problems ?? []).filter((e) => e.status === 'open' && e.lineNo).map((e) => e.lineNo!)), [f]);

  const status = (s: string, dir: string) => ({ tone: (dir === 'in' ? IN_STATUS : OUT_STATUS)[s] ?? 'grey', label: t(`status.${s}`) });
  const result = (r: { direction: string; messageType: string; status: string; total: number; created: number; updated: number; cancelled: number; errors: number }) =>
    r.direction === 'out'
      ? t(r.messageType === 'CODECO' ? 'resultCodeco' : 'resultAperak', { count: r.total })
      : r.status === 'rejected'
        ? t('resultRejected')
        : t('resultIn', { created: r.created, updated: r.updated, cancelled: r.cancelled, errors: r.errors });

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onChanged(done);
      void page.reload();
      void detail.reload();
    } catch (e) {
      setError(tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const fixMapping = (e: EdiErrorRow) => {
    const v = (mapValue[e.id] ?? '').trim().toUpperCase();
    setMapError((m) => ({ ...m, [e.id]: '' }));
    return run(
      async () => {
        try {
          await apiRequest(locale, '/integrations/edi-mappings', { method: 'POST', body: { errorId: e.id, internalValue: v } });
        } catch (err) {
          if (err instanceof ApiFailure && err.error.fields?.internalValue) setMapError((m) => ({ ...m, [e.id]: err.error.fields!.internalValue }));
          throw err;
        }
      },
      t('mapped', { from: e.mapping!.externalCode, to: v }),
    );
  };

  const showLines = (from: number | null, to: number | null) => {
    if (!from) return;
    setFocus({ from, to: to ?? from });
    requestAnimationFrame(() => rawRef.current?.querySelector(`[data-line="${from}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  };

  return (
    <div className="card dash-card intg-files">
      <div className="dash-card__head">
        <strong>{t('title')}</strong>
        <div className="intg-files__tools">
          <div className="type-chips" role="tablist" aria-label={t('title')}>
            {EDI_FILE_TABS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(k)}>
                {t(`tabs.${k}`)} <span className="muted">{page.data?.counts[k] ?? ''}</span>
              </button>
            ))}
          </div>
          <input className="input input--search" type="search" placeholder={t('search')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('search')} />
          {canManage && partners.length > 0 && (
            <button type="button" className="btn btn-small" onClick={() => setUpload(true)}>
              {t('upload')}
            </button>
          )}
        </div>
      </div>
      {page.error && <div className="alert alert-error">{tr(page.error)}</div>}

      {page.data && page.data.rows.length === 0 ? (
        <p className="muted pad">{tab === 'all' && !dq ? t('empty') : tAll('common.noResults')}</p>
      ) : (
        <div className="intg-split">
          <div className="table-wrap">
            <table className="table table--compact intg-table">
              <thead>
                <tr>
                  <th>{t('file')}</th>
                  <th>{t('partner')}</th>
                  <th>{t('at')}</th>
                  <th>{t('result')}</th>
                  <th>{t('statusCol')}</th>
                </tr>
              </thead>
              <tbody>
                {page.data?.rows.map((r) => {
                  const st = status(r.status, r.direction);
                  return (
                    <tr key={r.id} className={r.id === openId ? 'is-on' : undefined} tabIndex={0} onClick={() => onOpen(r.id)} onKeyDown={(e) => e.key === 'Enter' && onOpen(r.id)}>
                      <td>
                        <span className={`badge badge--edi-type-${r.messageType}`}>{r.messageType}</span>{' '}
                        <span className="muted small">{t(r.direction === 'in' ? 'received' : 'sent')}</span>
                        <div className="mono small intg-fname">{r.fileName}</div>
                      </td>
                      <td>{r.partner ?? '—'}</td>
                      <td className="small">{when(r.at)}</td>
                      <td className="small">{result(r)}</td>
                      <td>
                        <span className={`badge badge--tone-${st.tone}`}>{st.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* detalhe */}
          <div className="intg-detail">
            {detail.error && <div className="alert alert-error">{tr(detail.error)}</div>}
            {f && (
              <>
                <div className="intg-detail__head">
                  <div>
                    <div className="small muted">
                      {t('detailKind', { type: f.messageType })} · {t(f.direction === 'in' ? 'received' : 'sent')}
                    </div>
                    <div className="mono strong intg-fname">{f.fileName}</div>
                    <div className="small muted">
                      {[f.partner, f.channelPath, when(f.at), f.interchangeRef && t('controlRef', { ref: f.interchangeRef })].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <span className={`badge badge--tone-${status(f.status, f.direction).tone}`}>{status(f.status, f.direction).label}</span>
                </div>
                {error && <div className="alert alert-error">{error}</div>}

                <div className="intg-counts">
                  {(f.direction === 'in'
                    ? [
                        ['created', f.created, false],
                        ['updated', f.updated, false],
                        ['cancelled', f.cancelled, false],
                        ['errors', f.errors + (f.status === 'rejected' ? f.openErrors : 0), true],
                      ]
                    : [['messages', f.total, false]]
                  ).map(([k, v, bad]) => (
                    <div key={k as string}>
                      <strong className={bad && (v as number) > 0 ? 'warn-text' : undefined}>{v as number}</strong>
                      <span className="muted small">{t(`counts.${k}`)}</span>
                    </div>
                  ))}
                </div>

                {/* problemas */}
                {f.problems.filter((e) => e.status === 'open').length > 0 && (
                  <ul className="intg-problems">
                    {f.problems
                      .filter((e) => e.status === 'open')
                      .map((e) => (
                        <li key={e.id}>
                          <button type="button" className="link-btn mono small" onClick={() => showLines(e.lineNo, e.lineNo)} disabled={!e.lineNo}>
                            {e.lineNo ? t('line', { n: e.lineNo }) : '—'}
                          </button>
                          <span>{tr(e.code, e.values)}</span>
                          {canManage && e.mapping && (
                            <span className="intg-map">
                              <span className="mono">{e.mapping.externalCode} →</span>
                              <input
                                className={`input input--small mono${mapError[e.id] ? ' input--error' : ''}`}
                                aria-label={t(e.mapping.codeList === 'locode' ? 'mapPort' : 'mapIso')}
                                placeholder={e.mapping.codeList === 'locode' ? 'BEANR' : '45G1'}
                                maxLength={e.mapping.codeList === 'locode' ? 5 : 4}
                                value={mapValue[e.id] ?? ''}
                                onChange={(ev) => setMapValue((m) => ({ ...m, [e.id]: ev.target.value.toUpperCase() }))}
                              />
                              <button type="button" className="btn btn-small btn-primary" disabled={busy || !(mapValue[e.id] ?? '').trim()} onClick={() => void fixMapping(e)}>
                                {t('fixAndReprocess')}
                              </button>
                              {mapError[e.id] && <small className="field__error">{tr(mapError[e.id])}</small>}
                            </span>
                          )}
                        </li>
                      ))}
                  </ul>
                )}

                {/* mensagens do arquivo */}
                {f.messages.length > 0 && (
                  <div>
                    <div className="small strong">{t('messagesTitle')}</div>
                    <ul className="intg-msgs">
                      {f.messages.slice(0, 300).map((m) => (
                        <li key={m.seq} className={focus && focus.from === m.lineStart ? 'is-on' : undefined}>
                          <button type="button" className="link-btn mono small" onClick={() => showLines(m.lineStart, m.lineEnd)}>
                            #{m.seq}
                          </button>
                          <span>
                            <strong className="mono">{m.businessKey ?? '—'}</strong> · {t(`actions.${m.action}`)}
                            {m.summary && <span className="muted small"> · {m.summary}</span>}
                          </span>
                          <span className={`badge badge--tone-${m.result === 'ok' ? 'ok' : m.result === 'error' ? 'bad' : 'grey'}`}>{t(`results.${m.result}`)}</span>
                        </li>
                      ))}
                    </ul>
                    {f.messages.length > 300 && <p className="muted small">{t('moreMessages', { count: f.messages.length - 300 })}</p>}
                  </div>
                )}

                {/* conteúdo original */}
                <div>
                  <div className="small strong">{t('raw')}</div>
                  <div className="edi-raw" ref={rawRef} role="region" aria-label={t('raw')} tabIndex={0}>
                    {f.lines.length === 0 && <span className="muted small">{t('rawMissing')}</span>}
                    {f.lines.map((l, i) => {
                      const n = i + 1;
                      const bad = errorLines.has(n);
                      const on = focus && n >= focus.from && n <= focus.to;
                      return (
                        <div key={n} data-line={n} className={`edi-raw__line${bad ? ' edi-raw__line--bad' : ''}${on ? ' edi-raw__line--on' : ''}`}>
                          <span className="edi-raw__n">{n}</span>
                          <span className="edi-raw__t">{l}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {(f.runs.length > 1 || f.acks.length > 0) && (
                  <div className="small muted">
                    {f.runs.length > 1 && <div>{t('runs', { count: f.runs.length })}: {f.runs.map((r) => `${t(`triggers.${r.trigger}`)} ${when(r.at)}`).join(' · ')}</div>}
                    {f.acks.map((a, i) => (
                      <div key={i}>
                        {t('ack', { type: a.type, result: t(`ackResults.${a.result}`), when: when(a.at) })}{' '}
                        {a.fileId && (
                          <button type="button" className="link-btn small" onClick={() => { setPinned(a.fileId); onOpen(a.fileId); }}>
                            {t('openAck')}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="row-actions">
                  {canManage && f.canReprocess && (
                    <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(() => apiRequest(locale, `/integrations/edi-files/${f.id}/reprocess`, { method: 'POST' }), t('reprocessed', { name: f.fileName }))}>
                      {t('reprocess')}
                    </button>
                  )}
                  <a className="btn btn-small" href={`/api/integrations/edi-files/${f.id}/raw`} download>
                    {t('download')}
                  </a>
                  {canManage && f.canAperak && (
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={busy}
                      onClick={() => void run(() => apiRequest(locale, `/integrations/edi-files/${f.id}/aperak`, { method: 'POST' }), t('aperakSent', { partner: f.partner ?? '' }))}
                    >
                      {t('aperak')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {upload && (
        <UploadDrawer
          partners={partners}
          onClose={() => setUpload(false)}
          onDone={(id, duplicate) => {
            setUpload(false);
            setPinned(id);
            onOpen(id);
            onChanged(duplicate ? t('uploadDuplicate') : t('uploaded'));
            void page.reload();
            void detail.reload();
          }}
          title={t('upload')}
          tI={tI}
        />
      )}
    </div>
  );
}

function UploadDrawer({
  partners,
  onClose,
  onDone,
  title,
  tI,
}: {
  partners: ConnectorCard[];
  onClose: () => void;
  onDone: (id: string, duplicate: boolean) => void;
  title: string;
  tI: ReturnType<typeof useTranslations>;
}) {
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [partnerId, setPartnerId] = useState(partners.length === 1 ? partners[0].edi!.partnerId : '');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const form = new FormData();
      form.append('partnerId', partnerId);
      if (file) form.append('file', file);
      const r = await apiUpload<{ fileId: string; duplicate: boolean }>(locale, '/integrations/edi-files', form);
      onDone(r.fileId, r.duplicate);
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="drawer drawer--narrow" aria-label={title}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{title}</h2>
          <div className="muted small">{tI('files.uploadHint')}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={onClose}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="drawer__body pad stack">
        <label className="field">
          <span>{tI('files.partner')}</span>
          <select className={`input${errors.partnerId ? ' input--error' : ''}`} value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">{tAll('catalog.common.choose')}</option>
            {partners.map((c) => (
              <option key={c.id} value={c.edi!.partnerId}>
                {c.name} ({c.edi!.unbSenderId})
              </option>
            ))}
          </select>
          {errors.partnerId && <small className="field__error">{tr(errors.partnerId)}</small>}
        </label>
        <label className="field">
          <span>{tI('files.file')}</span>
          <input className="input" type="file" accept=".edi,.txt,.dat,.edifact,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          {errors.file && <small className="field__error">{tr(errors.file)}</small>}
        </label>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" disabled={busy || !file} onClick={() => void send()}>
            {busy ? tAll('common.loading') : tI('files.uploadSend')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {tAll('common.cancel')}
          </button>
        </div>
      </div>
    </aside>
  );
}

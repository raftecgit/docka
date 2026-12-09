'use client';

import { useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { formatNcm, type NcmCode, type NcmDetail, type NcmImportInfo, type NcmStatus } from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

const LEVEL: Record<number, string> = { 2: 'chapter', 4: 'heading', 5: 'subheading', 6: 'subheading', 7: 'item', 8: 'subitem' };

/**
 * Cadastros › Tabela NCM: a tabela oficial (Classif/Siscomex) usada nas mercadorias.
 * Navegar por capítulos, buscar por código ou palavras, importar o arquivo novo e ver
 * as mercadorias cujo NCM deixou de valer.
 */
export default function NcmScreen() {
  const t = useTranslations('ncm');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const status = useLoader<NcmStatus>(() => apiRequest(locale, '/ncm/status'), [locale]);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [code, setCode] = useState<string | null>(null);
  const list = useLoader<NcmCode[]>(
    () => (dq.length >= 2 ? apiRequest(locale, `/ncm?q=${encodeURIComponent(dq)}&limit=100`) : apiRequest(locale, '/ncm?limit=200')),
    [locale, dq, status.data?.total],
  );
  const detail = useLoader<NcmDetail | null>(() => (code ? apiRequest(locale, `/ncm/${code}`) : Promise.resolve(null)), [locale, code, status.data?.total]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<NcmImportInfo | null>(null);

  useEffect(() => {
    if (dq.length >= 2) setCode(null);
  }, [dq]);

  const upload = async (file: File) => {
    setBusy(true);
    setImportError(null);
    setResult(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const r = await apiUpload<NcmImportInfo>(locale, '/ncm/import', form);
      setResult(r);
      showToast(t('import.done', { total: r.total }));
      void status.reload();
    } catch (e) {
      const f = e instanceof ApiFailure ? e.error.fields?.file : undefined;
      setImportError(f ? tr(f) : e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const s = status.data;
  const last = s?.last;
  const empty = s && s.total === 0;

  return (
    <section className="content ncm">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">{t('subtitle')}</p>
        </div>
        {s?.canImport && (
          <div className="page-head__actions">
            <input ref={fileRef} type="file" accept=".json,.csv,application/json,text/csv" hidden onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? t('import.busy') : t('import.button')}
            </button>
          </div>
        )}
      </div>

      <div className="ncm-status card pad">
        {s ? (
          <>
            <div className="ncm-kpis">
              <div>
                <b>{fmt.number(s.leaves)}</b>
                <span>{t('kpi.leaves')}</span>
              </div>
              <div>
                <b>{fmt.number(s.total)}</b>
                <span>{t('kpi.total')}</span>
              </div>
              <div>
                <b>{fmt.number(s.expired)}</b>
                <span>{t('kpi.expired')}</span>
              </div>
            </div>
            <div className="ncm-last small">
              {last ? (
                <>
                  <div>{t('last', { date: fmt.dateTime(new Date(last.importedAt), { dateStyle: 'short', timeStyle: 'short' }), name: last.userName ?? '—' })}</div>
                  <div className="muted">
                    {last.fileName}
                    {last.tableDate ? ` · ${last.tableDate}` : ''}
                    {last.legalAct ? ` · ${last.legalAct}` : ''}
                  </div>
                </>
              ) : (
                <span className="muted">{t('never')}</span>
              )}
            </div>
          </>
        ) : (
          <span className="muted">{tAll('common.loading')}</span>
        )}
      </div>

      {empty && (
        <div className="note ncm-howto">
          <b>{t('howto.title')}</b>
          <ol>
            <li>{t('howto.step1')}</li>
            <li>{t('howto.step2')}</li>
            <li>{t('howto.step3')}</li>
          </ol>
          <span className="small muted">{t('howto.note')}</span>
        </div>
      )}
      {importError && (
        <div className="alert alert-error" role="alert">
          {importError}
        </div>
      )}
      {result && (
        <div className="alert alert-ok" role="status">
          {t('import.result', { total: result.total, added: result.added, changed: result.changed, expired: result.expired })}
          {!result.fullTable && <div className="small">{t('import.partial')}</div>}
        </div>
      )}
      {!!s?.issues.length && (
        <div className="alert alert-warn">
          <b>{t('issues.title', { n: s.issues.length })}</b>
          <ul className="ncm-issues">
            {s.issues.map((p) => (
              <li key={p.id}>
                <a href={`/${locale}/cadastros/produtos?id=${p.id}`}>
                  <span className="mono">{p.code}</span> · {p.name}
                </a>{' '}
                — <span className="mono">{formatNcm(p.ncm)}</span> {t(`issues.${p.problem}`)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!empty && (
        <div className="ncm-body">
          <div className="card ncm-list">
            <div className="pad">
              <input className="input" type="search" placeholder={t('search')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('search')} />
            </div>
            {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
            <ul>
              {list.data?.map((n) => (
                <li key={n.code}>
                  <button type="button" className={n.code === code ? 'ncm-row ncm-row--on' : 'ncm-row'} onClick={() => setCode(n.code)}>
                    <b className="mono">{formatNcm(n.code)}</b>
                    <span>
                      {dq.length >= 2 && n.level === 8 ? n.fullText : n.description}
                      {n.expired && <em className="ncm-tag ncm-tag--old">{t('expired')}</em>}
                    </span>
                  </button>
                </li>
              ))}
              {list.data?.length === 0 && <li className="empty">{tAll('common.noResults')}</li>}
            </ul>
          </div>

          <div className="card pad ncm-detail">
            {!detail.data ? (
              <p className="muted">{t('pick')}</p>
            ) : (
              <>
                <nav className="ncm-path" aria-label={t('path')}>
                  {detail.data.path.map((p, i) => (
                    <span key={p.code}>
                      {i > 0 && ' › '}
                      <button type="button" className="linklike" onClick={() => setCode(p.code)}>
                        {formatNcm(p.code)}
                      </button>
                    </span>
                  ))}
                </nav>
                <h2>
                  <span className="mono">{formatNcm(detail.data.code)}</span> <small className="muted">{t(`levels.${LEVEL[detail.data.level] ?? 'item'}`)}</small>
                </h2>
                <p className="ncm-desc">{detail.data.description}</p>
                {detail.data.level === 8 && <p className="small muted">{detail.data.fullText}</p>}
                <dl className="facts small">
                  <dt>{t('fields.start')}</dt>
                  <dd>{detail.data.startDate ? fmt.dateTime(new Date(`${detail.data.startDate}T12:00:00`), { dateStyle: 'short' }) : '—'}</dd>
                  <dt>{t('fields.end')}</dt>
                  <dd>
                    {detail.data.endDate ? fmt.dateTime(new Date(`${detail.data.endDate}T12:00:00`), { dateStyle: 'short' }) : t('fields.current')}
                    {detail.data.expired && <em className="ncm-tag ncm-tag--old">{t('expired')}</em>}
                  </dd>
                  {detail.data.legalAct && (
                    <>
                      <dt>{t('fields.act')}</dt>
                      <dd>{detail.data.legalAct}</dd>
                    </>
                  )}
                  <dt>{t('fields.products')}</dt>
                  <dd>{fmt.number(detail.data.products)}</dd>
                </dl>
                {detail.data.items.length > 0 && (
                  <>
                    <h3>{t('below')}</h3>
                    <ul className="ncm-children">
                      {detail.data.items.map((n) => (
                        <li key={n.code}>
                          <button type="button" className="ncm-row" onClick={() => setCode(n.code)}>
                            <b className="mono">{formatNcm(n.code)}</b>
                            <span>
                              {n.description}
                              {n.expired && <em className="ncm-tag ncm-tag--old">{t('expired')}</em>}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

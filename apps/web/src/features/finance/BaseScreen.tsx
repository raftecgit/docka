'use client';

import { useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { BILLING_COLUMNS, BILLING_FILE_KINDS, type BillingDocument } from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer, Field } from '@/features/sav/ui';
import DocumentsScreen from './DocumentsScreen';

interface Imp {
  id: string;
  source: 'upload' | 'folder';
  fileName: string;
  rowsTotal: number;
  rowsOk: number;
  filesOk: number;
  errors: { line: number; column?: string; code: string; ref?: string }[];
  by: string | null;
  createdAt: string;
}

/** Equipe: recebe a carga do billing (tela ou pasta no servidor), vê o histórico e a base que os clientes consultam. */
export default function BaseScreen() {
  const t = useTranslations('finance');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const imports = useLoader<{ folder: string; pollSeconds: number; items: Imp[] }>(() => apiRequest(locale, '/finance/admin/imports'), [locale]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<Imp | null>(null);
  const [attach, setAttach] = useState<BillingDocument | null>(null);
  const [kind, setKind] = useState('boleto');
  const [refresh, setRefresh] = useState(0);

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', f, f.name);
      const r = await apiUpload<Imp>(locale, '/finance/admin/import', form);
      setLast(r);
      void imports.reload();
      setRefresh((x) => x + 1);
    } catch (e) {
      setError(e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const poll = async () => {
    setBusy(true);
    try {
      const r = await apiRequest<{ imports: Imp[] }>(locale, '/finance/admin/poll', { method: 'POST' });
      showToast(t('base.polled', { n: r.imports.length }));
      void imports.reload();
      setRefresh((x) => x + 1);
    } catch (e) {
      showToast(e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  const ImpLine = ({ i }: { i: Imp }) => (
    <li>
      <b>{i.fileName}</b> <span className="small muted">· {t(`base.source.${i.source}`)} · {fmt.dateTime(new Date(i.createdAt), { dateStyle: 'short', timeStyle: 'short' })}{i.by ? ` · ${i.by}` : ''}</span>
      <div className="small">
        {i.filesOk ? t('base.filesResult', { ok: i.filesOk, total: i.rowsTotal }) : t('base.result', { ok: i.rowsOk, total: i.rowsTotal })}
      </div>
      {i.errors.length > 0 && (
        <ul className="fin-errors small">
          {i.errors.slice(0, 8).map((e, k) => (
            <li key={k}>
              {e.line > 0 && `${t('base.errorLine', { line: e.line })} · `}
              {e.column && <span className="mono">{e.column} · </span>}
              {tr(e.code)}
              {e.ref && <span className="mono muted"> ({e.ref})</span>}
            </li>
          ))}
          {i.errors.length > 8 && <li className="muted">+{i.errors.length - 8}</li>}
        </ul>
      )}
    </li>
  );

  return (
    <>
      <div className="fin-base">
        <div className="card pad">
          <h3 className="ext-h3">{t('base.upload')}</h3>
          <p className="small muted">{t('base.uploadHint')}</p>
          <details className="small">
            <summary>{t('base.columns')}</summary>
            <p className="mono fin-columns">{BILLING_COLUMNS.join(';')}</p>
          </details>
          {error && <div className="alert alert-error">{error}</div>}
          <label className={`btn btn-primary${busy ? ' is-disabled' : ''}`}>
            {t('base.upload')}
            <input ref={fileRef} type="file" accept=".csv,.json,.txt,text/csv,application/json" hidden disabled={busy} onChange={(e) => void upload(e.target.files?.[0])} />
          </label>
          {last && (
            <ul className="fin-imports">
              <ImpLine i={last} />
            </ul>
          )}
        </div>
        <div className="card pad">
          <h3 className="ext-h3">{t('base.folder')}</h3>
          <p className="mono small fin-folder">{imports.data?.folder ?? '…'}</p>
          <p className="small muted">{t('base.folderHint', { s: imports.data?.pollSeconds ?? 60 })}</p>
          <div className="ext-filters__actions">
            <a className="btn btn-small" href="/api/finance/admin/approvals.csv">
              {t('base.approvals')}
            </a>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void poll()}>
              {t('base.pollNow')}
            </button>
          </div>
        </div>
      </div>
      <h3 className="ext-h3">{t('base.imports')}</h3>
      {imports.error && <div className="alert alert-error">{tr(imports.error)}</div>}
      <ul className="fin-imports card pad">
        {imports.data?.items.slice(0, 6).map((i) => <ImpLine key={i.id} i={i} />)}
        {imports.data?.items.length === 0 && <li className="muted small">—</li>}
      </ul>
      <h3 className="ext-h3">{t('base.documents')}</h3>
      <DocumentsScreen key={refresh} area="all" me={null} staff onAttach={setAttach} />
      {attach && (
        <Drawer title={t('base.attach')} sub={`${attach.number ?? attach.externalId} · ${attach.payer.name ?? ''}`} onClose={() => setAttach(null)} closeLabel={tAll('common.close')}>
          <div className="form-grid">
            <Field label={t('filters.kind')}>
              <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
                {BILLING_FILE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`kinds.${k}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('cols.file')}>
              <input
                className="input"
                type="file"
                accept="application/pdf,image/*,.xml,.xls,.xlsx"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const form = new FormData();
                  form.append('kind', kind);
                  form.append('file', f, f.name);
                  try {
                    await apiUpload(locale, `/finance/admin/documents/${attach.id}/files`, form);
                    showToast(t('base.attached'));
                    setAttach(null);
                    setRefresh((x) => x + 1);
                  } catch (err) {
                    showToast(err instanceof ApiFailure ? err.error.message : tAll('errors.generic'));
                  }
                }}
              />
            </Field>
          </div>
        </Drawer>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

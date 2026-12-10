'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { BILLING_FILE_KINDS } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import { Field } from '@/features/sav/ui';
import { DocStatus, useMoney } from './DocumentsScreen';
import type { FinanceMe } from './FinanceApp';

interface FileRow {
  id: string;
  kind: string;
  fileName: string;
  sizeBytes: number;
  document: { id: string; number: string | null; series: string | null; issuedOn: string | null; dueOn: string | null; paidOn: string | null; amount: number; currency: string; payer: { cnpj: string; name: string | null }; status: string };
}
const EMPTY = { kind: '', issuedFrom: '', issuedTo: '', dueFrom: '', dueTo: '', unpaid: false };

/** "Fatura Fácil": todos os documentos emitidos para as empresas da pessoa, por tipo e por datas. */
export default function FilesScreen({ me }: { me: FinanceMe | null }) {
  const t = useTranslations('finance');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const money = useMoney();
  const [form, setForm] = useState(EMPTY);
  const [query, setQuery] = useState(EMPTY);
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)]))).toString();
  const list = useLoader<{ total: number; items: FileRow[] }>(() => apiRequest(locale, `/finance/files?${qs}`), [locale, qs]);
  const date = (v: string | null) => (v ? fmt.dateTime(new Date(`${v}T12:00:00`), { dateStyle: 'short' }) : '—');
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value }));

  return (
    <>
      <form
        className="card pad fin-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(form);
        }}
      >
        <div className="form-grid">
          <Field label={t('filters.kind')}>
            <select className="input" value={form.kind} onChange={set('kind')}>
              <option value="">{t('filters.allKinds')}</option>
              {(me?.fileKinds ?? BILLING_FILE_KINDS).map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('filters.issuedFrom')}>
            <input className="input" type="date" value={form.issuedFrom} onChange={set('issuedFrom')} />
          </Field>
          <Field label={t('filters.issuedTo')}>
            <input className="input" type="date" value={form.issuedTo} onChange={set('issuedTo')} />
          </Field>
          <Field label={t('filters.dueFrom')}>
            <input className="input" type="date" value={form.dueFrom} onChange={set('dueFrom')} />
          </Field>
          <Field label={t('filters.dueTo')}>
            <input className="input" type="date" value={form.dueTo} onChange={set('dueTo')} />
          </Field>
        </div>
        <label className="check small">
          <input type="checkbox" checked={form.unpaid} onChange={set('unpaid')} /> {t('filters.unpaid')}
        </label>
        <div className="ext-filters__actions">
          <button type="submit" className="btn btn-primary">
            {t('filters.search')}
          </button>
        </div>
      </form>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('cols.kind')}</th>
              <th>{t('cols.number')}</th>
              <th>{t('cols.payer')}</th>
              <th>{t('cols.issuedOn')}</th>
              <th>{t('cols.dueOn')}</th>
              <th className="num">{t('cols.amount')}</th>
              <th>{t('cols.status')}</th>
              <th>{t('cols.file')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((f) => (
              <tr key={f.id}>
                <td>{t(`kinds.${f.kind}`)}</td>
                <td className="mono">{f.document.number ?? '—'}</td>
                <td className="small">
                  {f.document.payer.name}
                  <div className="mono muted">{f.document.payer.cnpj}</div>
                </td>
                <td className="small">{date(f.document.issuedOn)}</td>
                <td className="small">{date(f.document.dueOn)}</td>
                <td className="num">{money(f.document.amount, f.document.currency)}</td>
                <td>
                  <DocStatus d={{ status: f.document.status as never, overdue: !f.document.paidOn && f.document.status === 'issued' && !!f.document.dueOn && f.document.dueOn < new Date().toISOString().slice(0, 10) }} />
                </td>
                <td>
                  <a href={`/api/finance/documents/${f.document.id}/files/${f.id}`} target="_blank" rel="noreferrer">
                    {f.fileName}
                  </a>{' '}
                  <span className="small muted">{Math.max(1, Math.round(f.sizeBytes / 1024))} KB</span>
                </td>
              </tr>
            ))}
            {list.data?.items.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('ui.noFiles')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

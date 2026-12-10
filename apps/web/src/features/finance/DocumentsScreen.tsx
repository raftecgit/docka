'use client';

import { Fragment, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { ROW_LINK_KINDS, type BillingArea, type BillingDocument, type BillingPage } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Field } from '@/features/sav/ui';
import type { FinanceMe } from './FinanceApp';

const STATUS_CLASS: Record<string, string> = {
  pre_invoice: 'badge--info',
  issued: 'badge--pending',
  approved: 'badge--info',
  paid: 'badge--active',
  cancelled: 'badge--suspended',
  overdue: 'badge--warn',
};

export function useMoney() {
  const fmt = useFormatter();
  return (v: number, currency = 'BRL') => fmt.number(v, { style: 'currency', currency });
}

export function DocStatus({ d }: { d: Pick<BillingDocument, 'status' | 'overdue'> }) {
  const t = useTranslations('finance');
  const k = d.overdue ? 'overdue' : d.status;
  return <span className={`badge ${STATUS_CLASS[k]}`}>{t(`status.${k}`)}</span>;
}

const EMPTY = { docType: '', docNumber: '', number: '', nfe: '', vessel: '', voyage: '', draft: '', serviceOrder: '', from: '', to: '', payerCnpj: '', payerName: '', root: false, status: 'all' };

/**
 * Notas de importação, exportação ou do armador (escopo 5.2.2, 4.2 e 8.4): consulta específica
 * (documento, NF, navio, draft, OS) ou por período e sacado. Na equipe (staff), lista a base inteira.
 */
export default function DocumentsScreen({ area, me, staff, onAttach }: { area: BillingArea | 'all'; me: FinanceMe | null; staff?: boolean; onAttach?: (d: BillingDocument) => void }) {
  const t = useTranslations('finance');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const money = useMoney();
  const [toast, showToast] = useToast();
  const [form, setForm] = useState(EMPTY);
  const [query, setQuery] = useState(EMPTY);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const qs = new URLSearchParams({ area, page: String(page), ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])) }).toString();
  const list = useLoader<BillingPage>(() => apiRequest(locale, `${staff ? '/finance/admin/documents' : '/finance/documents'}?${qs}`), [locale, qs, staff]);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value }));
  const fileUrl = (d: BillingDocument, id: string) => `/api/finance/${staff ? 'admin/' : ''}documents/${d.id}/files/${id}`;
  const date = (v: string | null) => (v ? fmt.dateTime(new Date(`${v}T12:00:00`), { dateStyle: 'short' }) : '—');

  const answer = async (d: BillingDocument, decision: 'approved' | 'contested') => {
    const notes = decision === 'contested' ? window.prompt(t('ui.contestPrompt')) : null;
    if (decision === 'contested' && !notes?.trim()) return;
    try {
      await apiRequest(locale, `/finance/documents/${d.id}/approval`, { method: 'POST', body: { decision, notes } });
      showToast(t('ui.answerSent'));
      void list.reload();
    } catch (e) {
      showToast(e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    }
  };

  const showImport = area === 'import' || area === 'all';
  const showExport = area !== 'import';
  return (
    <>
      <form
        className="card pad fin-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setQuery(form);
        }}
      >
        <fieldset>
          <legend className="small muted">{t('filters.specific')}</legend>
          <div className="form-grid">
            {showImport && (
              <>
                <Field label={t('filters.docType')}>
                  <select className="input" value={form.docType} onChange={set('docType')}>
                    <option value="">—</option>
                    {['DI', 'DTA', 'DTAP', 'DSI', 'PCI', 'PCI-TRA', 'DA', 'DUIMP'].map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                </Field>
                <Field label={t('filters.docNumber')}>
                  <input className="input mono" value={form.docNumber} onChange={set('docNumber')} maxLength={40} />
                </Field>
              </>
            )}
            {showExport && (
              <>
                <Field label={t('filters.vessel')}>
                  <input className="input" value={form.vessel} onChange={set('vessel')} maxLength={60} />
                </Field>
                <Field label={t('filters.voyage')}>
                  <input className="input mono" value={form.voyage} onChange={set('voyage')} maxLength={20} />
                </Field>
                <Field label={t('filters.draft')}>
                  <input className="input mono" value={form.draft} onChange={set('draft')} maxLength={30} />
                </Field>
                <Field label={t('filters.serviceOrder')}>
                  <input className="input mono" value={form.serviceOrder} onChange={set('serviceOrder')} maxLength={30} />
                </Field>
              </>
            )}
            <Field label={t('filters.number')}>
              <input className="input mono" value={form.number} onChange={set('number')} maxLength={20} />
            </Field>
            <Field label={t('filters.nfe')}>
              <input className="input mono" value={form.nfe} onChange={set('nfe')} maxLength={60} />
            </Field>
          </div>
        </fieldset>
        <fieldset>
          <legend className="small muted">{t('filters.period')}</legend>
          <div className="form-grid">
            <Field label={t('filters.from')}>
              <input className="input" type="date" value={form.from} onChange={set('from')} />
            </Field>
            <Field label={t('filters.to')}>
              <input className="input" type="date" value={form.to} onChange={set('to')} />
            </Field>
            <Field label={t('filters.payerCnpj')}>
              <input className="input mono" value={form.payerCnpj} onChange={set('payerCnpj')} maxLength={18} list="fin-companies" />
            </Field>
            <Field label={t('filters.payerName')}>
              <input className="input" value={form.payerName} onChange={set('payerName')} maxLength={80} />
            </Field>
            <Field label={t('filters.status')}>
              <select className="input" value={form.status} onChange={set('status')}>
                <option value="all">{t('statusFilter.all')}</option>
                <option value="open">{t('statusFilter.open')}</option>
                {['pre_invoice', 'issued', 'approved', 'paid', 'cancelled'].map((s) => (
                  <option key={s} value={s}>
                    {t(`status.${s}`)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {!staff && (
            <label className="check small">
              <input type="checkbox" checked={form.root} onChange={set('root')} /> {t('filters.root')}
            </label>
          )}
          <datalist id="fin-companies">
            {me?.companies.map((c) => (
              <option key={c.id} value={c.cnpj ?? ''}>
                {c.name}
              </option>
            ))}
          </datalist>
        </fieldset>
        <div className="ext-filters__actions">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setForm(EMPTY);
              setQuery(EMPTY);
              setPage(1);
            }}
          >
            {t('filters.clear')}
          </button>
          <button type="submit" className="btn btn-primary">
            {t('filters.search')}
          </button>
        </div>
      </form>

      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      {list.data && <p className="small muted">{t('ui.summary', { n: list.data.total, sum: money(list.data.sum) })}</p>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('cols.number')}</th>
              <th>{t('cols.nfe')}</th>
              {showImport ? <th>{t('cols.doc')}</th> : <th>{t('cols.vessel')}</th>}
              {showExport && <th>{t('cols.draft')}</th>}
              <th>{t('cols.service')}</th>
              <th>{t('cols.issuedOn')}</th>
              <th className="num">{t('cols.amount')}</th>
              <th>{t('cols.payer')}</th>
              <th>{t('cols.dueOn')}</th>
              <th>{t('cols.status')}</th>
              <th>{t('cols.links')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((d) => (
              <Fragment key={d.id}>
                <tr className="ext-row--click" onClick={() => setOpen(open === d.id ? null : d.id)} aria-expanded={open === d.id}>
                  <td className="mono">
                    <b>{d.number ?? '—'}</b>
                    {d.series && <span className="muted">/{d.series}</span>}
                  </td>
                  <td className="mono small">{d.nfe ?? '—'}</td>
                  {showImport ? (
                    <td className="small">
                      {d.customsDoc.number ? (
                        <>
                          {d.customsDoc.type} <span className="mono">{d.customsDoc.number}</span>
                        </>
                      ) : (
                        d.bl ?? '—'
                      )}
                    </td>
                  ) : (
                    <td className="small">{d.vessel ? `${d.vessel}${d.voyage ? ` · ${d.voyage}` : ''}` : '—'}</td>
                  )}
                  {showExport && <td className="mono small">{d.draft ?? '—'}</td>}
                  <td className="small">{d.service ?? '—'}</td>
                  <td className="small">{date(d.issuedOn)}</td>
                  <td className="num">{money(d.amount, d.currency)}</td>
                  <td className="small">
                    {d.payer.name}
                    <div className="mono muted">{d.payer.cnpj}</div>
                  </td>
                  <td className="small">{d.paidOn ? `${t('status.paid')} ${date(d.paidOn)}` : date(d.dueOn)}</td>
                  <td>
                    <DocStatus d={d} />
                  </td>
                  <td className="fin-links" onClick={(e) => e.stopPropagation()}>
                    {ROW_LINK_KINDS.map((k) => {
                      const f = d.files.find((x) => x.kind === k);
                      return f ? (
                        <a key={k} href={fileUrl(d, f.id)} target="_blank" rel="noreferrer" className="small">
                          {t(`kinds.${k}`)}
                        </a>
                      ) : null;
                    })}
                  </td>
                </tr>
                {open === d.id && (
                  <tr className="fin-detail">
                    <td colSpan={showExport && showImport ? 11 : 10}>
                      <dl className="facts small">
                        {d.bl && (
                          <div className="facts__row">
                            <dt>BL</dt>
                            <dd className="mono">{d.bl}</dd>
                          </div>
                        )}
                        {d.booking && (
                          <div className="facts__row">
                            <dt>Booking</dt>
                            <dd className="mono">{d.booking}</dd>
                          </div>
                        )}
                        {d.serviceOrder && (
                          <div className="facts__row">
                            <dt>{t('cols.serviceOrder')}</dt>
                            <dd className="mono">{d.serviceOrder}</dd>
                          </div>
                        )}
                        {d.po && (
                          <div className="facts__row">
                            <dt>{t('cols.po')}</dt>
                            <dd className="mono">{d.po}</dd>
                          </div>
                        )}
                        {d.containers.length > 0 && (
                          <div className="facts__row">
                            <dt>{t('ui.containers')}</dt>
                            <dd className="mono">{d.containers.join(' ')}</dd>
                          </div>
                        )}
                        {d.reference && (
                          <div className="facts__row">
                            <dt>{t('ui.reference')}</dt>
                            <dd>{d.reference}</dd>
                          </div>
                        )}
                        {staff && (
                          <div className="facts__row">
                            <dt>{t('ui.externalId')}</dt>
                            <dd className="mono">{d.externalId}</dd>
                          </div>
                        )}
                        <div className="facts__row">
                          <dt>{t('cols.links')}</dt>
                          <dd>
                            {d.files.length ? (
                              <ul className="fin-files">
                                {d.files.map((f) => (
                                  <li key={f.id}>
                                    <a href={fileUrl(d, f.id)} target="_blank" rel="noreferrer">
                                      {t(`kinds.${f.kind}`)}
                                    </a>{' '}
                                    <span className="muted">{f.fileName}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              '—'
                            )}
                          </dd>
                        </div>
                      </dl>
                      {d.approval && (
                        <p className={`small ${d.approval.status === 'contested' ? 'field__error' : 'muted'}`}>
                          {d.approval.status === 'approved'
                            ? t('ui.approved', { when: d.approval.at ? fmt.dateTime(new Date(d.approval.at), { dateStyle: 'short', timeStyle: 'short' }) : '' })
                            : t('ui.contested', { when: d.approval.at ? fmt.dateTime(new Date(d.approval.at), { dateStyle: 'short', timeStyle: 'short' }) : '', notes: d.approval.notes ?? '' })}
                        </p>
                      )}
                      <div className="ext-filters__actions">
                        {!staff && d.status === 'pre_invoice' && (
                          <>
                            <button type="button" className="btn btn-danger" onClick={() => void answer(d, 'contested')}>
                              {t('ui.contest')}
                            </button>
                            <button type="button" className="btn btn-primary" onClick={() => void answer(d, 'approved')}>
                              {t('ui.approve')}
                            </button>
                          </>
                        )}
                        {staff && onAttach && (
                          <button type="button" className="btn btn-small" onClick={() => onAttach(d)}>
                            {t('base.attach')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {list.data?.items.length === 0 && (
              <tr>
                <td colSpan={11} className="empty">
                  {t('ui.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.data && list.data.total > 50 && (
        <div className="pager fin-pager">
          <button type="button" className="btn btn-small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            ‹
          </button>
          <span className="small">
            {page} / {Math.ceil(list.data.total / 50)}
          </span>
          <button type="button" className="btn btn-small" disabled={page >= Math.ceil(list.data.total / 50)} onClick={() => setPage((p) => p + 1)}>
            ›
          </button>
        </div>
      )}
      <p className="small muted">{t('ui.source')}</p>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

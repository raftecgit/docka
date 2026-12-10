'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { CUSTOMS_CHANNELS, CUSTOMS_DIRECTIONS, CUSTOMS_DOCUMENT_TYPES, CUSTOMS_MILESTONES, type CustomsDocument, type CustomsMilestone } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import Pager from '@/components/registry/Pager';

type Row = {
  id: string;
  docType: string;
  number: string;
  direction: string;
  channel: string | null;
  consignee: string | null;
  broker: string | null;
  vessel: string | null;
  units: number;
  milestones: Record<CustomsMilestone, string | null>;
  cancelledAt: string | null;
  createdAt: string;
};
type Options = { owners: Opt[]; brokers: Opt[]; lines: Opt[]; tras: Opt[]; visits: { id: string; label: string }[] };
type Opt = { id: string; label: string; cnpj: string | null };
type Form = Record<string, string>;
const STATUSES = ['open', 'cleared', 'delivered', 'cancelled', 'all'] as const;
const PAGE = 50;

const empty = (facilityId: string): Form => ({
  facilityId,
  docType: 'DI',
  number: '',
  direction: 'import',
  consigneeCompanyId: '',
  consigneeCnpj: '',
  consigneeName: '',
  brokerCompanyId: '',
  bondedTerminalCompanyId: '',
  shippingLineId: '',
  vesselVisitId: '',
  regime: '',
  channel: '',
  cifValueUsd: '',
  presenceRef: '',
  issuedAt: '',
  notes: '',
  containers: '',
});
const toForm = (d: CustomsDocument, facilityId: string): Form => ({
  ...empty(facilityId),
  docType: d.docType,
  number: d.number,
  direction: d.direction,
  consigneeCompanyId: d.consignee.id ?? '',
  consigneeCnpj: d.consignee.id ? '' : d.consignee.cnpj ?? '',
  consigneeName: d.consignee.id ? '' : d.consignee.name ?? '',
  brokerCompanyId: d.broker?.id ?? '',
  bondedTerminalCompanyId: d.bondedTerminal?.id ?? '',
  shippingLineId: d.shippingLine?.id ?? '',
  vesselVisitId: d.vesselVisit?.id ?? '',
  regime: d.regime ?? '',
  channel: d.channel ?? '',
  cifValueUsd: d.cifValueUsd ?? '',
  presenceRef: d.presenceRef ?? '',
  issuedAt: d.issuedAt ?? '',
  notes: d.notes ?? '',
  containers: d.containers.join('\n'),
});

/**
 * Cadastros › Documentos aduaneiros (equipe do terminal). Liga contêineres e lotes ao dono,
 * ao despachante e ao navio, e registra as etapas que o portal externo mostra.
 */
export default function CustomsDocsScreen({ facilityId }: { facilityId: string }) {
  const t = useTranslations('customs');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [type, setType] = useState('');
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('open');
  const [page, setPage] = useState(1);
  const list = useLoader<{ total: number; items: Row[] }>(
    () => apiRequest(locale, `/customs-docs?q=${encodeURIComponent(dq)}&type=${type}&status=${status}&page=${page}&pageSize=${PAGE}`),
    [locale, dq, type, status, page],
  );
  const options = useLoader<Options>(() => apiRequest(locale, '/customs-docs/options'), [locale]);
  const [doc, setDoc] = useState<CustomsDocument | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [when, setWhen] = useState('');

  const open = async (id: string) => {
    const d = await apiRequest<CustomsDocument>(locale, `/customs-docs/${id}`);
    setDoc(d);
    setForm(toForm(d, facilityId));
    setErrors({});
    setError(null);
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiFailure) {
      setErrors(e.error.fields ?? {});
      setError(e.error.message);
    } else setError(tAll('errors.generic'));
  };
  const body = (f: Form): Record<string, unknown> => ({
    ...f,
    containers: f.containers
      .split(/[\s,;]+/)
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean),
  });
  const save = async () => {
    if (!form) return;
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const { facilityId: fid, docType, number, ...rest } = body(form);
      const d = doc
        ? await apiRequest<CustomsDocument>(locale, `/customs-docs/${doc.id}`, { method: 'PATCH', body: rest })
        : await apiRequest<CustomsDocument>(locale, '/customs-docs', { method: 'POST', body: { facilityId: fid, docType, number, ...rest } });
      setDoc(d);
      setForm(toForm(d, facilityId));
      showToast(t('saved'));
      void list.reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const milestone = async (m: CustomsMilestone, undo = false) => {
    if (!doc) return;
    setBusy(true);
    setError(null);
    try {
      const d = await apiRequest<CustomsDocument>(locale, `/customs-docs/${doc.id}/milestone`, {
        method: 'POST',
        body: { milestone: m, undo, ...(when && !undo ? { at: new Date(when).toISOString() } : {}) },
      });
      setDoc(d);
      setWhen('');
      void list.reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const cancelDoc = async () => {
    if (!doc || !window.confirm(t('confirmCancel', { doc: `${doc.docType} ${doc.number}` }))) return;
    const d = await apiRequest<CustomsDocument>(locale, `/customs-docs/${doc.id}/cancel`, { method: 'POST', body: {} });
    setDoc(d);
    void list.reload();
  };

  const field = (name: string, input: React.ReactNode, wide = false) => (
    <label className={`field${wide ? ' field--wide' : ''}`}>
      <span>{t(`fields.${name}`)}</span>
      {input}
      {errors[name] && <small className="field__error">{tr(errors[name])}</small>}
    </label>
  );
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f));
  const select = (k: string, opts: { id: string; label: string }[]) => (
    <select className="input" value={form?.[k] ?? ''} onChange={set(k)}>
      <option value="">—</option>
      {opts.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
  const dt = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: 'short', timeStyle: 'short' }) : '—');

  return (
    <section className="content content--wide">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">{t('subtitle')}</p>
        </div>
        <div className="page-head__actions">
          <button type="button" className="btn btn-primary" onClick={() => (setDoc(null), setForm(empty(facilityId)), setErrors({}), setError(null))}>
            + {t('new')}
          </button>
        </div>
      </div>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('search')} aria-label={t('search')} value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
        <select className="input" value={type} onChange={(e) => (setType(e.target.value), setPage(1))} aria-label={t('fields.docType')}>
          <option value="">{t('allTypes')}</option>
          {CUSTOMS_DOCUMENT_TYPES.map((x) => (
            <option key={x} value={x}>
              {t(`types.${x}`)}
            </option>
          ))}
        </select>
        <div className="type-chips" role="tablist">
          {STATUSES.map((s) => (
            <button key={s} type="button" role="tab" aria-selected={status === s} className={status === s ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => (setStatus(s), setPage(1))}>
              {t(`statuses.${s}`)}
            </button>
          ))}
        </div>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table" aria-busy={list.loading}>
          <thead>
            <tr>
              <th>{t('fields.number')}</th>
              <th>{t('fields.consignee')}</th>
              <th>{t('fields.brokerCompanyId')}</th>
              <th>{t('fields.vesselVisitId')}</th>
              <th className="num">{t('units')}</th>
              {CUSTOMS_MILESTONES.map((m) => (
                <th key={m}>{t(`milestones.${m}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((r) => (
              <tr key={r.id} className="ext-row--click" onClick={() => void open(r.id)} aria-selected={doc?.id === r.id}>
                <td>
                  <b className="mono">
                    {r.docType} {r.number}
                  </b>
                  {r.channel && <span className={`ext-channel ext-channel--${r.channel}`}>{tAll(`external.channel.${r.channel}`)}</span>}
                  {r.cancelledAt && <span className="badge badge--blocked">{t('cancelled')}</span>}
                </td>
                <td>{r.consignee ?? '—'}</td>
                <td>{r.broker ?? '—'}</td>
                <td className="small">{r.vessel ?? '—'}</td>
                <td className="num">{r.units}</td>
                {CUSTOMS_MILESTONES.map((m) => (
                  <td key={m} className="small">
                    {r.milestones[m] ? fmt.dateTime(new Date(r.milestones[m]!), { dateStyle: 'short' }) : '—'}
                  </td>
                ))}
              </tr>
            ))}
            {list.data?.items.length === 0 && (
              <tr>
                <td colSpan={10} className="empty">
                  {tAll('common.noResults')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.data && list.data.total > PAGE && <Pager page={page} pageSize={PAGE} total={list.data.total} onPage={setPage} />}

      {form && (
        <aside className="drawer" aria-label={doc ? `${doc.docType} ${doc.number}` : t('new')}>
          <div className="drawer__head">
            <div className="drawer__title">
              <h2>{doc ? `${doc.docType} ${doc.number}` : t('new')}</h2>
              {doc?.parent && (
                <p className="small muted">
                  {t('parent')}: {doc.parent.docType} {doc.parent.number}
                </p>
              )}
            </div>
            <button type="button" className="btn btn-small" onClick={() => (setForm(null), setDoc(null))} aria-label={tAll('common.close')}>
              ✕
            </button>
          </div>
          <div className="drawer__body pad">
            {error && <div className="alert alert-error">{error}</div>}
            {doc && !doc.cancelledAt && (
              <div className="card pad customs-steps">
                <h3 className="ext-h3">{t('stepsTitle')}</h3>
                <ol className="ext-steps">
                  {CUSTOMS_MILESTONES.map((m) => (
                    <li key={m} className={doc.milestones[m] ? 'ext-step ext-step--done' : 'ext-step'}>
                      <span className="ext-step__dot" aria-hidden />
                      <div className="customs-step">
                        <b>{t(`milestones.${m}`)}</b>
                        <span className="small muted">{dt(doc.milestones[m])}</span>
                        {doc.milestones[m] ? (
                          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void milestone(m, true)}>
                            {t('undo')}
                          </button>
                        ) : (
                          <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void milestone(m)}>
                            {t('confirm')}
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
                <label className="field">
                  <span>{t('when')}</span>
                  <input className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
                  <small className="muted">{t('whenHint')}</small>
                </label>
              </div>
            )}
            <div className="form-grid">
              {!doc &&
                field(
                  'docType',
                  <select className="input" value={form.docType} onChange={set('docType')}>
                    {CUSTOMS_DOCUMENT_TYPES.map((x) => (
                      <option key={x} value={x}>
                        {t(`types.${x}`)}
                      </option>
                    ))}
                  </select>,
                )}
              {!doc && field('number', <input className="input mono" value={form.number} maxLength={40} onChange={set('number')} />)}
              {field(
                'direction',
                <select className="input" value={form.direction} onChange={set('direction')}>
                  {CUSTOMS_DIRECTIONS.map((x) => (
                    <option key={x} value={x}>
                      {t(`directions.${x}`)}
                    </option>
                  ))}
                </select>,
              )}
              {field('consigneeCompanyId', select('consigneeCompanyId', options.data?.owners ?? []))}
              {!form.consigneeCompanyId && field('consigneeCnpj', <input className="input mono" value={form.consigneeCnpj} maxLength={18} onChange={set('consigneeCnpj')} />)}
              {!form.consigneeCompanyId && field('consigneeName', <input className="input" value={form.consigneeName} maxLength={160} onChange={set('consigneeName')} />)}
              {field('brokerCompanyId', select('brokerCompanyId', options.data?.brokers ?? []))}
              {field('shippingLineId', select('shippingLineId', options.data?.lines ?? []))}
              {(form.docType === 'DTA' || form.bondedTerminalCompanyId) && field('bondedTerminalCompanyId', select('bondedTerminalCompanyId', options.data?.tras ?? []))}
              {field('vesselVisitId', select('vesselVisitId', options.data?.visits ?? []), true)}
              {field(
                'regime',
                <select className="input" value={form.regime} onChange={set('regime')}>
                  <option value="">—</option>
                  <option value="FCL">FCL</option>
                  <option value="LCL">LCL</option>
                </select>,
              )}
              {field(
                'channel',
                <select className="input" value={form.channel} onChange={set('channel')}>
                  <option value="">—</option>
                  {CUSTOMS_CHANNELS.map((x) => (
                    <option key={x} value={x}>
                      {tAll(`external.channel.${x}`)}
                    </option>
                  ))}
                </select>,
              )}
              {field('cifValueUsd', <input className="input" inputMode="decimal" value={form.cifValueUsd} onChange={set('cifValueUsd')} />)}
              {field('presenceRef', <input className="input mono" value={form.presenceRef} maxLength={40} onChange={set('presenceRef')} />)}
              {field('issuedAt', <input className="input" type="date" value={form.issuedAt} onChange={set('issuedAt')} />)}
              {field('containers', <textarea className="input mono" rows={4} value={form.containers} onChange={set('containers')} placeholder="MSKU7654328" />, true)}
              {doc && doc.lots.length > 0 && (
                <div className="field field--wide">
                  <span>{t('lots')}</span>
                  <div className="small mono">{doc.lots.map((l) => l.number).join(', ')}</div>
                </div>
              )}
              {field('notes', <textarea className="input" rows={2} maxLength={1000} value={form.notes} onChange={set('notes')} />, true)}
            </div>
            <div className="ext-filters__actions">
              <button type="button" className="btn btn-primary" disabled={busy || !!doc?.cancelledAt} onClick={() => void save()}>
                {tAll('common.save')}
              </button>
              {doc && !doc.cancelledAt && (
                <button type="button" className="btn" disabled={busy} onClick={() => void cancelDoc()}>
                  {t('cancel')}
                </button>
              )}
            </div>
            {doc && doc.events.length > 0 && (
              <>
                <h3 className="ext-h3">{t('history')}</h3>
                <ul className="ext-docs small">
                  {doc.events.map((e, i) => (
                    <li key={i}>
                      <span>{dt(e.at)}</span> · <b>{t(`events.${e.event}`)}</b>
                      {e.notes ? ` · ${e.notes}` : ''}
                      {e.user ? <span className="muted"> · {e.user}</span> : null}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </aside>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

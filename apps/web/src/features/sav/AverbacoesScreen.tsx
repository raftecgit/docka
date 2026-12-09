'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { AVERBACAO_KINDS, type AverbacaoKind, type AverbacaoRequest } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer, Field, today } from './ui';

const DOC_TYPES: Record<AverbacaoKind, string[]> = { declaration: ['DI', 'DUIMP', 'DSI', 'DA'], cabotage: ['CTAC', 'CE'], pci: ['PCI'] };
const STATUS_FILTERS = ['open', 'approved', 'denied', 'all'] as const;

/** Situação da averbação nas cores do escopo (aguardando, divergência, liberado p/ transportadora, negado). */
export function AvStatus({ a }: { a: AverbacaoRequest }) {
  const t = useTranslations('sav');
  const key = a.status === 'approved' ? (a.transportReleased ? 'released' : 'approved') : a.status;
  const cls = key === 'released' || key === 'approved' ? 'badge--active' : key === 'requested' ? 'badge--pending' : key === 'divergent' ? 'badge--warn' : 'badge--suspended';
  return <span className={`badge ${cls}`}>{t(`avStatus.${key}`)}</span>;
}

export function AverbacaoTable({ rows, onOpen, requester, action }: { rows: AverbacaoRequest[] | undefined; onOpen?: (a: AverbacaoRequest) => void; requester?: boolean; action?: (a: AverbacaoRequest) => React.ReactNode }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const fmt = useFormatter();
  return (
    <div className="card table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{t('av.number')}</th>
            {requester && <th>{t('av.requester')}</th>}
            <th>{t('av.document')}</th>
            <th>{t('av.importer')}</th>
            <th>{t('av.containers')}</th>
            <th>{t('av.requestedAt')}</th>
            <th>{t('av.status')}</th>
            {action && <th />}
          </tr>
        </thead>
        <tbody>
          {rows?.map((a) => (
            <tr key={a.id} className={onOpen ? 'ext-row--click' : undefined} onClick={onOpen ? () => onOpen(a) : undefined}>
              <td>
                <b className="mono">{a.number}</b>
                <div className="small muted">{t(`avKind.${a.kind}`)}</div>
              </td>
              {requester && <td>{a.requester.name}</td>}
              <td className="mono">
                {a.docType} {a.docNumber}
              </td>
              <td>
                {a.importer.name}
                <div className="small muted mono">{a.importer.cnpj}</div>
              </td>
              <td className="mono small">{a.containers.join(' ') || a.ceNumbers.join(' ') || '—'}</td>
              <td className="small">{fmt.dateTime(new Date(a.createdAt), { dateStyle: 'short', timeStyle: 'short' })}</td>
              <td>
                <AvStatus a={a} />
                {a.decisionNotes && <div className="small muted">{a.decisionNotes}</div>}
              </td>
              {action && <td onClick={(e) => e.stopPropagation()}>{action(a)}</td>}
            </tr>
          ))}
          {rows?.length === 0 && (
            <tr>
              <td colSpan={8} className="empty">
                {tAll('common.noResults')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Solicitação de averbação: despachante (DI/DA/DSI/DUIMP, cabotagem, PCI) ou transportadora (só PCI). */
export default function AverbacoesScreen({ facilityId, carrier }: { facilityId: string; carrier: boolean }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const [toast, showToast] = useToast();
  const [status, setStatus] = useState<(typeof STATUS_FILTERS)[number]>('open');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const list = useLoader<{ total: number; items: AverbacaoRequest[] }>(() => apiRequest(locale, `/sav/averbacoes?status=${status}&q=${encodeURIComponent(dq)}`), [locale, status, dq]);
  const kinds = carrier ? (['pci'] as const) : AVERBACAO_KINDS;
  const [form, setForm] = useState(false);
  const blank = {
    kind: (carrier ? 'pci' : 'declaration') as AverbacaoKind,
    docType: carrier ? 'PCI' : 'DI',
    docNumber: '',
    presenceRef: '',
    importerCnpj: '',
    importerName: '',
    agentCnpj: '',
    reference: '',
    clearedOn: today(),
    mode: 'road',
    carrierCnpj: '',
    ceNumbers: '',
    containers: '',
    notes: '',
  };
  const [v, setV] = useState(blank);
  const [flags, setFlags] = useState({ trading: false, icmsLinked: false });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const f = (k: string) => fields[k] ?? Object.entries(fields).find(([x]) => x.startsWith(`${k}.`))?.[1];
  const split = (s: string) =>
    s
      .split(/[\s,;]+/)
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean);

  const save = async () => {
    setBusy(true);
    setFields({});
    setError(null);
    try {
      const a = await apiRequest<AverbacaoRequest>(locale, '/sav/averbacoes', {
        method: 'POST',
        body: { facilityId, ...v, ...flags, ceNumbers: split(v.ceNumbers), containers: split(v.containers), clearedOn: v.clearedOn || null },
      });
      setForm(false);
      setV(blank);
      showToast(t('av.saved', { number: a.number }));
      void list.reload();
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('av.search')} aria-label={t('av.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="type-chips" role="tablist">
          {STATUS_FILTERS.map((s) => (
            <button key={s} type="button" role="tab" aria-selected={status === s} className={status === s ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setStatus(s)}>
              {t(`avFilter.${s}`)}
            </button>
          ))}
        </div>
        <div className="ext-filters__actions">
          <button type="button" className="btn btn-primary" onClick={() => setForm(true)}>
            + {t('av.new')}
          </button>
        </div>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <AverbacaoTable
        rows={list.data?.items}
        action={(a) =>
          a.status === 'requested' || a.status === 'divergent' ? (
            <button
              type="button"
              className="btn btn-small"
              onClick={async () => {
                if (!window.confirm(t('av.confirmCancel', { number: a.number }))) return;
                try {
                  await apiRequest(locale, `/sav/averbacoes/${a.id}/cancel`, { method: 'POST' });
                  void list.reload();
                } catch (e) {
                  showToast(e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
                }
              }}
            >
              {t('av.cancel')}
            </button>
          ) : null
        }
      />
      <p className="small muted">{t('av.legend')}</p>
      {form && (
        <Drawer title={t('av.new')} sub={t('av.newHint')} onClose={() => setForm(false)} closeLabel={tAll('common.close')}>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="form-grid">
            <Field label={t('av.kind')} error={f('kind')}>
              <select className="input" value={v.kind} disabled={carrier} onChange={(e) => setV((x) => ({ ...x, kind: e.target.value as AverbacaoKind, docType: DOC_TYPES[e.target.value as AverbacaoKind][0] }))}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {t(`avKind.${k}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('av.docType')} error={f('docType')}>
              <select className="input" value={v.docType} onChange={set('docType')}>
                {DOC_TYPES[v.kind].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('av.docNumber')} error={f('docNumber')}>
              <input className="input mono" value={v.docNumber} maxLength={40} onChange={set('docNumber')} />
            </Field>
            <Field label={t('av.presenceRef')} error={f('presenceRef')}>
              <input className="input mono" value={v.presenceRef} maxLength={40} onChange={set('presenceRef')} />
            </Field>
            <Field label={t('av.importerCnpj')} error={f('importerCnpj')}>
              <input className="input mono" value={v.importerCnpj} maxLength={18} onChange={set('importerCnpj')} />
            </Field>
            <Field label={t('av.importerName')} error={f('importerName')}>
              <input className="input" value={v.importerName} maxLength={160} onChange={set('importerName')} />
            </Field>
            {v.kind !== 'pci' && (
              <>
                <Field label={t('av.agentCnpj')} error={f('agentCnpj')}>
                  <input className="input mono" value={v.agentCnpj} maxLength={18} onChange={set('agentCnpj')} />
                </Field>
                <Field label={t('av.reference')} error={f('reference')}>
                  <input className="input" value={v.reference} maxLength={60} onChange={set('reference')} />
                </Field>
                <Field label={t('av.clearedOn')} error={f('clearedOn')}>
                  <input className="input" type="date" value={v.clearedOn} max={today()} onChange={set('clearedOn')} />
                </Field>
              </>
            )}
            {v.kind === 'pci' && (
              <>
                <Field label={t('av.mode')} error={f('mode')}>
                  <select className="input" value={v.mode} onChange={set('mode')}>
                    <option value="road">{t('av.road')}</option>
                    <option value="rail">{t('av.rail')}</option>
                  </select>
                </Field>
                {!carrier && (
                  <Field label={t('av.carrierCnpj')} error={f('carrierCnpj')}>
                    <input className="input mono" value={v.carrierCnpj} maxLength={18} onChange={set('carrierCnpj')} />
                  </Field>
                )}
                <Field label={t('av.ceNumbers')} error={f('ceNumbers')} wide hint={t('av.ceHint')}>
                  <textarea className="input mono" rows={2} value={v.ceNumbers} onChange={set('ceNumbers')} />
                </Field>
              </>
            )}
            {v.kind !== 'pci' && (
              <Field label={t('av.containers')} error={f('containers')} wide hint={t('av.containersHint')}>
                <textarea className="input mono" rows={2} value={v.containers} onChange={set('containers')} />
              </Field>
            )}
            {v.kind !== 'pci' && (
              <div className="field field--wide check-grid">
                <label className="check small">
                  <input type="checkbox" checked={flags.trading} onChange={(e) => setFlags((x) => ({ ...x, trading: e.target.checked }))} /> {t('av.trading')}
                </label>
                <label className="check small">
                  <input type="checkbox" checked={flags.icmsLinked} onChange={(e) => setFlags((x) => ({ ...x, icmsLinked: e.target.checked }))} /> {t('av.icmsLinked')}
                </label>
              </div>
            )}
            <Field label={t('av.notes')} error={f('notes')} wide>
              <textarea className="input" rows={2} maxLength={300} value={v.notes} onChange={set('notes')} />
            </Field>
          </div>
          <div className="ext-filters__actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
              {busy ? tAll('common.loading') : t('av.save')}
            </button>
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

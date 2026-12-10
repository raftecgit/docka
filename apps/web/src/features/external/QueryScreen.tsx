'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { QUERY_DEFS, type ExternalMe, type QueryColumn, type QueryResult } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useTr } from '@/components/registry/hooks';
import Pager from '@/components/registry/Pager';
import TrackDrawer from './TrackDrawer';

const PAGE = 50;
const storageKey = (key: string) => `docka.ext.cols.${key}`;

/** Valor de uma célula conforme o tipo da coluna. */
export function useCell() {
  const t = useTranslations();
  const fmt = useFormatter();
  return (c: QueryColumn, v: unknown): string => {
    if (v === null || v === undefined || v === '') return '—';
    switch (c.type) {
      case 'date':
        return fmt.dateTime(new Date(String(v)), { dateStyle: 'short' });
      case 'datetime':
        return fmt.dateTime(new Date(String(v)), { dateStyle: 'short', timeStyle: 'short' });
      case 'int':
        return fmt.number(Number(v));
      case 'decimal':
        return fmt.number(Number(v), { maximumFractionDigits: 2 });
      case 'days':
        return t('external.unit.days', { n: fmt.number(Number(v), { maximumFractionDigits: 1 }) });
      case 'minutes': {
        const m = Number(v);
        return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`;
      }
      case 'bool':
        return v ? t('common.yes') : t('common.no');
      case 'enum':
        return t(`${c.enumKey}.${String(v)}`);
      default:
        return String(v);
    }
  };
}

/**
 * O "motor de consultas" na tela: filtros, abas, colunas escolhidas pela pessoa (guardadas no
 * navegador), ordenação, páginas e exportação em CSV, tudo a partir de QUERY_DEFS.
 */
export default function QueryScreen({ queryKey, me }: { queryKey: string; me: ExternalMe }) {
  const def = QUERY_DEFS[queryKey];
  const t = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const cell = useCell();
  const [tab, setTab] = useState(def.tabs?.[0] ?? '');
  const [filters, setFilters] = useState<Record<string, string>>(() =>
    Object.fromEntries(def.filters.filter((f) => f.default).map((f) => [f.key, f.default as string])),
  );
  const q = useDebounced(filters.q ?? '', 350);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState(def.sort);
  const [open, setOpen] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [cols, setCols] = useState<string[]>(() => def.columns.filter((c) => c.show).map((c) => c.key));

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey(queryKey)) ?? 'null');
      if (Array.isArray(saved) && saved.length) setCols(saved.filter((k) => def.columns.some((c) => c.key === k)));
    } catch {
      /* navegador sem armazenamento: fica o padrão */
    }
  }, [queryKey, def.columns]);
  const saveCols = (next: string[]) => {
    setCols(next);
    try {
      localStorage.setItem(storageKey(queryKey), JSON.stringify(next));
    } catch {
      /* ignora */
    }
  };

  const needsVisit = def.filters.some((f) => f.type === 'vesselVisit');
  const visitOptional = def.filters.some((f) => f.type === 'vesselVisit' && f.optional);
  const visits = useLoader<{ id: string; label: string }[]>(() => (needsVisit ? apiRequest(locale, '/external/visits') : Promise.resolve([])), [locale, needsVisit]);
  useEffect(() => {
    if (needsVisit && !visitOptional && !filters.visit && visits.data?.length) setFilters((f) => ({ ...f, visit: visits.data![0].id }));
  }, [needsVisit, visitOptional, visits.data, filters.visit]);

  const params = useMemo(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filters, q })) if (v) p.set(k, v);
    if (tab) p.set('tab', tab);
    p.set('sort', sort);
    return p;
  }, [filters, q, tab, sort]);
  useEffect(() => setPage(1), [params]);
  const ready = !needsVisit || visitOptional || !!filters.visit;
  const data = useLoader<QueryResult | null>(
    () => (ready ? apiRequest(locale, `/external/queries/${queryKey}?${params}&page=${page}&pageSize=${PAGE}`) : Promise.resolve(null)),
    [locale, queryKey, params, page, ready],
  );

  const shown = def.columns.filter((c) => cols.includes(c.key));
  const label = (k: string) => t(`external.col.${k}`);
  const set = (k: string, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const clickable = queryKey === 'tracking' || queryKey === 'stock' || queryKey === 'containers';

  const exportCsv = async () => {
    setExporting(true);
    try {
      const all = await apiRequest<QueryResult>(locale, `/external/queries/${queryKey}?${params}&page=1&pageSize=5000`);
      const esc = (s: string) => {
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
      };
      const lines = [shown.map((c) => esc(label(c.key))), ...all.rows.map((r) => shown.map((c) => esc(r[c.key] === null || r[c.key] === undefined ? '' : cell(c, r[c.key]))))];
      const blob = new Blob(['﻿' + lines.map((l) => l.join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${t(`external.screens.${queryKey}`)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } finally {
      setExporting(false);
    }
  };

  return (
    <section className="ext-query">
      {def.tabs && (
        <div className="type-chips" role="tablist">
          {def.tabs.map((x) => (
            <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(x)}>
              {t(`external.tabs.${x}`)}
            </button>
          ))}
        </div>
      )}
      <div className="ext-filters">
        {def.filters.map((f) => {
          if (f.type === 'client') {
            if (me.profile !== 'customs_broker' || me.clients.length < 2) return null;
            return (
              <label key={f.key} className="inline-field">
                <span>{t('external.filter.client')}</span>
                <select className="input" value={filters.client ?? ''} onChange={(e) => set('client', e.target.value)}>
                  <option value="">{t('external.allClients')}</option>
                  {me.clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          if (f.type === 'vesselVisit') {
            return (
              <label key={f.key} className="inline-field">
                <span>{t('external.filter.visit')}</span>
                <select className="input" value={filters.visit ?? ''} onChange={(e) => set('visit', e.target.value)}>
                  {f.optional && <option value="">{t('external.filter.allVisits')}</option>}
                  {visits.data?.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          if (f.type === 'enum') {
            return (
              <label key={f.key} className="inline-field">
                <span>{t(`external.filter.${f.key}`)}</span>
                <select className="input" value={filters[f.key] ?? f.default ?? ''} onChange={(e) => set(f.key, e.target.value)}>
                  {f.options!.map((o) => (
                    <option key={o} value={o}>
                      {t(`${f.enumKey}.${o}`)}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          if (f.type === 'date') {
            return (
              <label key={f.key} className="inline-field">
                <span>{t(`external.filter.${f.key}`)}</span>
                <input className="input" type="date" value={filters[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} />
              </label>
            );
          }
          return (
            <input
              key={f.key}
              className="input ext-filters__q"
              type="search"
              placeholder={t(`external.search.${queryKey}`)}
              aria-label={t(`external.search.${queryKey}`)}
              value={filters.q ?? ''}
              onChange={(e) => set('q', e.target.value)}
            />
          );
        })}
        <div className="ext-filters__actions">
          <button type="button" className="btn btn-small" aria-expanded={picking} onClick={() => setPicking((v) => !v)}>
            {t('external.columns')}
          </button>
          <button type="button" className="btn btn-small" disabled={exporting || !data.data?.total} onClick={() => void exportCsv()}>
            {exporting ? t('common.loading') : t('external.exportCsv')}
          </button>
        </div>
      </div>
      {picking && (
        <div className="card pad ext-colpick">
          {def.columns.map((c) => (
            <label key={c.key} className="check small">
              <input
                type="checkbox"
                checked={cols.includes(c.key)}
                onChange={(e) => saveCols(e.target.checked ? def.columns.filter((x) => x.key === c.key || cols.includes(x.key)).map((x) => x.key) : cols.filter((k) => k !== c.key))}
              />
              {label(c.key)}
            </label>
          ))}
          <button type="button" className="btn btn-small" onClick={() => saveCols(def.columns.filter((c) => c.show).map((c) => c.key))}>
            {t('external.defaultColumns')}
          </button>
        </div>
      )}
      {data.error && <div className="alert alert-error">{tr(data.error)}</div>}
      <div className="card table-wrap">
        <table className="table ext-table" aria-busy={data.loading}>
          <thead>
            <tr>
              {shown.map((c) => {
                const on = sort === c.key || sort === `-${c.key}`;
                return (
                  <th key={c.key} aria-sort={on ? (sort.startsWith('-') ? 'descending' : 'ascending') : undefined}>
                    {c.sort ? (
                      <button type="button" className="th-sort" onClick={() => setSort(sort === c.key ? `-${c.key}` : c.key)}>
                        {label(c.key)} {on ? (sort.startsWith('-') ? '↓' : '↑') : ''}
                      </button>
                    ) : (
                      label(c.key)
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {data.data?.rows.map((r, i) => (
              <tr
                key={i}
                className={clickable ? 'ext-row--click' : undefined}
                onClick={clickable ? () => setOpen(String(r.container)) : undefined}
                data-warn={r.weightDiff || r.hold ? 'true' : undefined}
              >
                {shown.map((c) => (
                  <td key={c.key} className={c.type === 'mono' ? 'mono' : c.type === 'int' || c.type === 'decimal' || c.type === 'days' || c.type === 'minutes' ? 'num' : undefined}>
                    {c.type === 'enum' && c.key === 'channel' && r[c.key] ? <span className={`ext-channel ext-channel--${r[c.key]}`}>{cell(c, r[c.key])}</span> : cell(c, r[c.key])}
                  </td>
                ))}
              </tr>
            ))}
            {data.data && data.data.rows.length === 0 && (
              <tr>
                <td colSpan={shown.length} className="empty">
                  {t('common.noResults')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data.data && data.data.total > PAGE && <Pager page={page} pageSize={PAGE} total={data.data.total} onPage={setPage} />}
      {queryKey === 'tracking' && <p className="muted small">{t('external.weightHint')}</p>}
      {open && <TrackDrawer container={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

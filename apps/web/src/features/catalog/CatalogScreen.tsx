'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  formatNcm,
  CATALOGS,
  type CatalogDef,
  type CatalogKey,
  type CatalogPage,
  type CatalogRecord,
  type Facility,
  type FieldDef,
  type HistoryEntry,
  type RefOption,
} from '@docka/shared';
import NcmPicker from '@/features/ncm/NcmPicker';
import { ApiFailure, apiRequest } from '@/lib/api';
import HistoryList from '@/components/registry/HistoryList';
import Pager from '@/components/registry/Pager';
import { confirmDiscard, errorCode, useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

type FormValues = Record<string, string | boolean>;

/* ------------------------------------------------------------------ */
/* Conversões entre o valor da API e o valor do formulário            */
/* ------------------------------------------------------------------ */

const pad = (n: number) => String(n).padStart(2, '0');
/** ISO → valor do <input type="datetime-local"> no horário local. */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function toForm(def: CatalogDef, values?: Record<string, unknown>): FormValues {
  const out: FormValues = {};
  for (const f of def.fields) {
    const v = values ? values[f.name] : f.default;
    if (f.type === 'bool') out[f.name] = v === undefined || v === null ? Boolean(f.default ?? false) : Boolean(v);
    else if (f.type === 'datetime') out[f.name] = v ? toLocalInput(String(v)) : !values && f.required ? toLocalInput(new Date().toISOString()) : '';
    else out[f.name] = v === undefined || v === null ? '' : String(v);
  }
  return out;
}

function toApi(def: CatalogDef, form: FormValues, initial: FormValues | null): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const f of def.fields) {
    if (f.name === def.version?.column) continue;
    if (initial && form[f.name] === initial[f.name]) continue; // edição: só o que mudou
    if (initial && f.immutable) continue;
    let v: unknown = form[f.name];
    if (f.type === 'datetime') v = v ? new Date(String(v)).toISOString() : '';
    body[f.name] = v;
  }
  return body;
}

/** Caminho NCM curto para a lista: posição › subitem ("Café, mesmo torrado… › Em grão"). */
const shortNcm = (full: string | null | undefined) => {
  if (!full) return null;
  const parts = full.split(' › ');
  return parts.length > 2 ? `${parts[1]} › ${parts[parts.length - 1]}` : full;
};

const visible = (f: FieldDef, form: FormValues) => !f.showIf || f.showIf.in.includes(String(form[f.showIf.field] ?? ''));

/** Cor do selo de situação. */
const STATUS_TONE: Record<string, string> = {
  available: 'active', active: 'active', in_use: 'pending', in_train: 'pending', maintenance: 'pending', cleaning: 'pending',
  blocked: 'blocked', damaged: 'blocked', inactive: 'suspended', retired: 'suspended',
};

export function useCatalogText(def: CatalogDef) {
  const t = useTranslations();
  const fmt = useFormatter();
  const fieldLabel = (f: FieldDef | string) => {
    const name = typeof f === 'string' ? f : f.name;
    const k = `catalog.${def.key}.fields.${name}`;
    return t.has(k) ? t(k) : name;
  };
  const enumLabel = (f: FieldDef, v: string) => (f.enumKey && t.has(`enums.${f.enumKey}.${v}`) ? t(`enums.${f.enumKey}.${v}`) : v);
  const show = (f: FieldDef, v: unknown, label?: string | null): string => {
    if (v === null || v === undefined || v === '') return f.type === 'ref' && f.name === 'facilityId' ? t('catalog.common.allFacilities') : '—';
    if (f.check === 'ncm') return formatNcm(String(v));
    switch (f.type) {
      case 'enum':
        return enumLabel(f, String(v));
      case 'multi': {
        const list = Array.isArray(v) ? v : String(v).split(',').filter(Boolean);
        return list.length ? list.map((x) => enumLabel(f, String(x))).join(', ') : '—';
      }
      case 'bool':
        return t(v ? 'common.yesShort' : 'common.noShort');
      case 'ref':
        return label ?? '…';
      case 'date':
        return fmt.dateTime(new Date(`${String(v).slice(0, 10)}T12:00:00`), { dateStyle: 'short' });
      case 'datetime':
        return fmt.dateTime(new Date(String(v)), { dateStyle: 'short', timeStyle: 'short' });
      case 'decimal':
      case 'int':
        return fmt.number(Number(v), { maximumFractionDigits: f.scale ?? 0 });
      default:
        return String(v);
    }
  };
  return { fieldLabel, enumLabel, show };
}

/* ------------------------------------------------------------------ */
/* Tela                                                                */
/* ------------------------------------------------------------------ */

export default function CatalogScreen({ catalog, canManage }: { catalog: CatalogKey; canManage: boolean }) {
  const def = CATALOGS[catalog] as CatalogDef;
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [toast, showToast] = useToast();
  const { fieldLabel, enumLabel, show } = useCatalogText(def);
  const editable = canManage && !def.global && !!def.managePermission;
  const k = (s: string) => `catalog.${def.key}.${s}`;

  const tabField = def.tabs && 'field' in def.tabs ? def.fields.find((f) => f.name === (def.tabs as { field: string }).field) : undefined;
  const namedTabs = def.tabs && 'named' in def.tabs ? def.tabs.named : undefined;
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<string>(namedTabs?.[0] ?? 'all');
  const [facilityId, setFacilityId] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const facilities = useLoader<Facility[]>(() => (def.facilityFilter ? apiRequest(locale, '/facilities') : Promise.resolve([])), [locale]);
  const list = useLoader<CatalogPage>(() => {
    const qs = new URLSearchParams({ q: dq, tab, page: String(page) });
    if (facilityId) qs.set('facilityId', facilityId);
    return apiRequest(locale, `/catalog/${def.key}?${qs}`);
  }, [locale, def.key, dq, tab, facilityId, page]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [record, setRecord] = useState<CatalogRecord | null>(null);
  const [form, setForm] = useState<FormValues>(() => toForm(def));
  const [initial, setInitial] = useState<FormValues>(() => toForm(def));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panelTab, setPanelTab] = useState<'data' | 'history'>('data');
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const open = creating || selectedId !== null;

  const load = (r: CatalogRecord) => {
    setRecord(r);
    setForm(toForm(def, r.values));
    setInitial(toForm(def, r.values));
  };
  // link direto para um registro (ex.: /cadastros/produtos?id=… vindo da tabela NCM)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('id');
    if (!id) return;
    apiRequest<CatalogRecord>(locale, `/catalog/${def.key}/${id}`)
      .then((r) => {
        setSelectedId(r.id);
        load(r);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def.key]);

  const select = async (r: CatalogRecord) => {
    if (r.id === selectedId || !confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    setCreating(false);
    setSelectedId(r.id);
    setErrors({});
    setPanelError(null);
    setPanelTab('data');
    load(r);
  };
  const startNew = () => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    const f = toForm(def);
    if (facilityId && def.fields.some((x) => x.name === 'facilityId')) f.facilityId = facilityId;
    setSelectedId(null);
    setRecord(null);
    setCreating(true);
    setForm(f);
    setInitial(f);
    setErrors({});
    setPanelError(null);
    setPanelTab('data');
  };
  const close = () => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    setSelectedId(null);
    setCreating(false);
    setRecord(null);
  };
  const save = async () => {
    setBusy(true);
    setErrors({});
    setPanelError(null);
    try {
      const r = creating
        ? await apiRequest<CatalogRecord>(locale, `/catalog/${def.key}`, { method: 'POST', body: toApi(def, form, null) })
        : await apiRequest<CatalogRecord>(locale, `/catalog/${def.key}/${selectedId}`, { method: 'PATCH', body: toApi(def, form, initial) });
      load(r);
      showToast(t(creating ? 'catalog.common.created' : 'catalog.common.saved'));
      if (creating) {
        setCreating(false);
        setSelectedId(r.id);
      }
      void list.reload();
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setPanelError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  const columns = def.fields.filter((f) => f.list && !f.virtual);
  const data = list.data;
  const title = (r: CatalogRecord) => {
    const f = def.fields.find((x) => x.name === def.titleField)!;
    return show(f, r.values[f.name], r.labels[f.name]);
  };
  const tabs = namedTabs
    ? namedTabs.map((n) => ({ key: n, label: t(k(`tabs.${n}`)) }))
    : tabField
      ? [
          { key: 'all', label: t('common.all') },
          ...(tabField.options ?? []).filter((o) => (data?.counts[o] ?? 0) > 0 || tab === o).map((o) => ({ key: o, label: enumLabel(tabField, o) })),
        ]
      : [];

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{`${t('nav.registry')} › ${t(`catalog.groups.${def.group}`)}`}</div>
          <h1>{t(k('title'))}</h1>
          <p className="muted">{t(k('subtitle'))}</p>
        </div>
        {editable ? (
          <button type="button" className="btn btn-primary" onClick={startNew}>
            + {t(k('new'))}
          </button>
        ) : (
          <span className="badge badge--suspended">{t('common.readOnly')}</span>
        )}
      </div>
      {def.global && <div className="note note--page">{t('catalog.common.globalHint')}</div>}

      <div className={open ? 'split split--open' : 'split'}>
        <div className="card">
          <div className="toolbar">
            {(def.search.length > 0 || def.fields.some((f) => f.type === 'ref')) && (
              <input type="search" className="input input-search" placeholder={t('common.search')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            )}
            {def.facilityFilter && (
              <label className="inline-field">
                <span>{t('catalog.common.facility')}</span>
                <select className="input" value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setPage(1); }}>
                  <option value="">{t('common.all')}</option>
                  {facilities.data?.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.code} · {f.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {tabs.length > 0 && (
            <div className="tabs" role="tablist">
              {tabs.map((x) => (
                <button key={x.key} type="button" role="tab" aria-selected={tab === x.key} className={tab === x.key ? 'tab tab--active' : 'tab'} onClick={() => { setTab(x.key); setPage(1); }}>
                  {x.label}
                  <span className="count">{data ? data.counts[x.key] ?? 0 : '–'}</span>
                </button>
              ))}
            </div>
          )}
          {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
          <div className="table-wrap">
            <table className="table" aria-busy={list.loading}>
              <thead>
                <tr>
                  {columns.map((f) => (
                    <th key={f.name}>{fieldLabel(f)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data?.items.map((r) => (
                  <tr key={r.id} className={r.id === selectedId ? 'row row--selected' : 'row'} tabIndex={0} onClick={() => void select(r)} onKeyDown={(e) => e.key === 'Enter' && void select(r)}>
                    {columns.map((f, i) => {
                      const text = show(f, r.values[f.name], r.labels[f.name]);
                      const isStatus = f.type === 'enum' && f.name === 'status';
                      return (
                        <td key={f.name} className={f.type === 'code' || f.type === 'country' ? 'mono' : f.type === 'textarea' ? 'small clamp' : f.type === 'ref' ? 'small' : undefined}>
                          {isStatus ? (
                            <span className={`badge badge--${STATUS_TONE[String(r.values[f.name])] ?? 'suspended'}`}>{text}</span>
                          ) : f.type === 'bool' ? (
                            r.values[f.name] ? '✓' : <span className="muted">—</span>
                          ) : f.check === 'ncm' && r.values[f.name] ? (
                            <span className="ncm-cell">
                              <b className="mono">{text}</b>
                              <small className="muted clamp" title={r.labels[f.name] ?? undefined}>
                                {shortNcm(r.labels[f.name]) ?? t('ncm.notInTable')}
                              </small>
                            </span>
                          ) : i === 0 ? (
                            <span className="strong">{text}</span>
                          ) : (
                            text
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {data?.items.length === 0 && (
                  <tr>
                    <td colSpan={columns.length} className="empty">
                      {t('common.noResults')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </div>

        {open ? (
          <aside className="card panel">
            <div className="panel__head">
              <div>
                <h2>{creating ? t(k('new')) : record ? title(record) : ''}</h2>
                {dirty && <div className="editing">{t('companies.editing')}</div>}
              </div>
              <button type="button" className="btn btn-ghost" aria-label={t('common.close')} onClick={close}>
                ✕
              </button>
            </div>
            {!creating && !def.global && (
              <div className="tabs" role="tablist">
                {(['data', 'history'] as const).map((x) => (
                  <button key={x} type="button" role="tab" aria-selected={panelTab === x} className={panelTab === x ? 'tab tab--active' : 'tab'} onClick={() => setPanelTab(x)}>
                    {t(`users.tabs.${x}`)}
                  </button>
                ))}
              </div>
            )}
            {panelError && <div className="alert alert-error">{tr(panelError)}</div>}
            {panelTab === 'data' && (
              <>
                <fieldset className="form-grid" disabled={!editable}>
                  {def.fields.filter((f) => visible(f, form)).map((f) => (
                    <FieldInput
                      key={f.name}
                      def={def}
                      field={f}
                      form={form}
                      record={record}
                      error={errors[f.name]}
                      locked={(!creating && !!f.immutable) || f.name === def.version?.column}
                      hidden={creating && f.name === def.version?.column}
                      onChange={(v) =>
                        setForm((s) => {
                          const next = { ...s, [f.name]: v };
                          // trocou a instalação: limpa a área (que pertence à instalação anterior)
                          for (const other of def.fields) if (other.refFilter?.field === f.name) next[other.name] = '';
                          return next;
                        })
                      }
                    />
                  ))}
                </fieldset>
                {editable && (
                  <div className="panel__foot">
                    <button type="button" className="btn" disabled={!dirty || busy} onClick={() => { setForm(initial); setErrors({}); setPanelError(null); }}>
                      {t('common.discard')}
                    </button>
                    <button type="button" className="btn btn-primary" disabled={(!dirty && !creating) || busy} onClick={() => void save()}>
                      {busy ? t('common.loading') : t('common.save')}
                    </button>
                  </div>
                )}
              </>
            )}
            {panelTab === 'history' && record && <CatalogHistory def={def} id={record.id} record={record} />}
          </aside>
        ) : (
          <aside className="card panel panel--hint">
            <p className="muted">{t('catalog.common.selectHint')}</p>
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

/* ------------------------------------------------------------------ */
/* Campo do formulário                                                 */
/* ------------------------------------------------------------------ */

function FieldInput({
  def,
  field: f,
  form,
  record,
  error,
  locked,
  hidden,
  onChange,
}: {
  def: CatalogDef;
  field: FieldDef;
  form: FormValues;
  record: CatalogRecord | null;
  error?: string;
  locked: boolean;
  hidden: boolean;
  onChange: (v: string | boolean) => void;
}) {
  const t = useTranslations();
  const tr = useTr();
  const { fieldLabel, enumLabel } = useCatalogText(def);
  if (hidden) return null;
  const value = form[f.name];
  const hintKey = `catalog.${def.key}.hints.${f.name}`;
  const hint = f.hint && t.has(hintKey) ? t(hintKey) : locked && f.immutable && record ? t('catalog.common.immutableHint') : undefined;
  const cls = `input${error ? ' input--error' : ''}`;
  let input: React.ReactNode;

  switch (f.type) {
    case 'bool':
      return (
        <label className="field field--wide switch">
          <input type="checkbox" checked={Boolean(value)} disabled={locked} onChange={(e) => onChange(e.target.checked)} />
          <span>{fieldLabel(f)}</span>
          {hint && <small className="muted">{hint}</small>}
        </label>
      );
    case 'enum':
      input = (
        <select className={cls} value={String(value)} disabled={locked} onChange={(e) => onChange(e.target.value)}>
          {(!f.required || value === '') && <option value="">{f.required ? t('catalog.common.choose') : '—'}</option>}
          {f.options!.map((o) => (
            <option key={o} value={o}>
              {enumLabel(f, o)}
            </option>
          ))}
        </select>
      );
      break;
    case 'ref':
      input = (
        <RefSelect
          field={f}
          value={String(value)}
          filterValue={f.refFilter ? String(form[f.refFilter.field] ?? '') : undefined}
          initialLabel={record?.labels[f.name] ?? null}
          disabled={locked}
          className={cls}
          onChange={onChange}
        />
      );
      break;
    case 'multi': {
      const set = new Set(String(value).split(',').filter(Boolean));
      input = (
        <div className={`check-grid${error ? ' check-grid--error' : ''}`} role="group">
          {f.options!.map((o) => (
            <label key={o} className="check small">
              <input
                type="checkbox"
                checked={set.has(o)}
                disabled={locked}
                onChange={(e) => {
                  const next = new Set(set);
                  if (e.target.checked) next.add(o);
                  else next.delete(o);
                  onChange(f.options!.filter((x) => next.has(x)).join(','));
                }}
              />
              {enumLabel(f, o)}
            </label>
          ))}
        </div>
      );
      break;
    }
    case 'textarea':
      input = <textarea className={cls} rows={f.max && f.max > 1000 ? 8 : 3} maxLength={f.max} value={String(value)} disabled={locked} onChange={(e) => onChange(e.target.value)} />;
      break;
    default: {
      if (f.check === 'ncm') {
        input = <NcmPicker value={String(value)} label={record?.labels[f.name] ?? null} disabled={locked} className={cls} onChange={onChange} />;
        break;
      }
      const type = f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : f.type === 'url' ? 'url' : 'text';
      const numeric = f.type === 'int' || f.type === 'decimal';
      input = (
        <input
          className={`${cls}${f.type === 'code' || f.type === 'country' || f.check ? ' mono' : ''}`}
          type={type}
          inputMode={numeric ? 'decimal' : undefined}
          maxLength={f.type === 'country' ? 2 : f.max && !numeric ? f.max : undefined}
          value={String(value)}
          disabled={locked}
          onChange={(e) => onChange(f.type === 'code' || f.type === 'country' ? e.target.value.toUpperCase() : e.target.value)}
        />
      );
    }
  }
  return (
    <label className={`field${f.wide || f.type === 'textarea' ? ' field--wide' : ''}`}>
      <span>
        {fieldLabel(f)}
        {f.required && !locked && <b className="req"> *</b>}
      </span>
      {input}
      {error ? <small className="field__error">{tr(error)}</small> : hint && <small className="muted">{hint}</small>}
    </label>
  );
}

/** Lista de opções de uma referência. Listas grandes (motoristas, placas, empresas) têm busca. */
function RefSelect({
  field: f,
  value,
  filterValue,
  initialLabel,
  disabled,
  className,
  onChange,
}: {
  field: FieldDef;
  value: string;
  filterValue?: string;
  initialLabel: string | null;
  disabled: boolean;
  className: string;
  onChange: (v: string) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const searchable = f.ref === 'drivers' || f.ref === 'vehicles' || f.ref === 'companies';
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [options, setOptions] = useState<RefOption[]>(value && initialLabel ? [{ id: value, label: initialLabel }] : []);
  const waiting = !!f.refFilter && !filterValue;

  useEffect(() => {
    if (disabled || waiting) return;
    const qs = new URLSearchParams();
    if (dq) qs.set('q', dq);
    if (f.refFilter && filterValue) qs.set(f.refFilter.param, filterValue);
    if (f.refQuery?.type) qs.set('type', f.refQuery.type);
    if (value) qs.set('ids', value);
    let alive = true;
    apiRequest<RefOption[]>(locale, `/catalog-options/${f.ref}?${qs}`).then((o) => alive && setOptions(o)).catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, dq, filterValue, disabled, waiting]);

  const none = f.name === 'facilityId' && !f.required ? t('catalog.common.allFacilities') : f.required ? t('catalog.common.choose') : '—';
  return (
    <div className={searchable && !disabled ? 'ref-select' : undefined}>
      {searchable && !disabled && (
        <input type="search" className="input input-small" placeholder={t('catalog.common.searchOptions')} value={q} onChange={(e) => setQ(e.target.value)} />
      )}
      <select className={className} value={value} disabled={disabled || waiting} onChange={(e) => onChange(e.target.value)}>
        <option value="">{none}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function CatalogHistory({ def, id, record }: { def: CatalogDef; id: string; record: CatalogRecord }) {
  const locale = useLocale();
  const { fieldLabel, show } = useCatalogText(def);
  return (
    <HistoryList
      load={() => apiRequest<HistoryEntry[]>(locale, `/catalog/${def.key}/${id}/history`)}
      entityLabel={() => null}
      fieldLabel={(name) => fieldLabel(name)}
      formatValue={(name, v) => {
        const f = def.fields.find((x) => x.name === name);
        if (!f) return String(v);
        // referências: o rótulo atual (se for o mesmo valor do registro)
        const label = f.type === 'ref' && record.values[name] === v ? record.labels[name] : null;
        return show(f, v, label ?? (f.type === 'ref' ? '…' : null));
      }}
    />
  );
}

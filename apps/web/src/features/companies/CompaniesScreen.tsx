'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  COMPANY_TYPES,
  LOCALES,
  STATUS_FILTERS,
  formatCnpj,
  type Company,
  type CompanyDetail,
  type CompanyInput,
  type CompanyPage,
  type CompanyType,
  type Contact,
  type HistoryEntry,
  type StatusFilter,
} from '@docka/shared';
import { ApiFailure, companiesApi } from './api';

/* ------------------------------------------------------------------ */
/* Tipos e utilidades                                                  */
/* ------------------------------------------------------------------ */

type Tab = 'data' | 'contacts' | 'history';
type FieldErrors = Record<string, string>;

/** Formulário: tudo como texto para os campos controlados. */
type Form = {
  companyType: CompanyType | '';
  legalName: string;
  tradeName: string;
  cnpj: string;
  status: Company['status'];
  stateRegistration: string;
  rntrc: string;
  scacCode: string;
  email: string;
  phone: string;
  addressLine: string;
  addressNumber: string;
  district: string;
  city: string;
  uf: string;
  postalCode: string;
  locale: (typeof LOCALES)[number];
};

const EMPTY: Form = {
  companyType: '',
  legalName: '',
  tradeName: '',
  cnpj: '',
  status: 'pending',
  stateRegistration: '',
  rntrc: '',
  scacCode: '',
  email: '',
  phone: '',
  addressLine: '',
  addressNumber: '',
  district: '',
  city: '',
  uf: '',
  postalCode: '',
  locale: 'pt-BR',
};

function toForm(c: CompanyDetail): Form {
  return {
    companyType: c.companyType,
    legalName: c.legalName,
    tradeName: c.tradeName ?? '',
    cnpj: formatCnpj(c.cnpj),
    status: c.status,
    stateRegistration: c.stateRegistration ?? '',
    rntrc: c.rntrc ?? '',
    scacCode: c.scacCode ?? '',
    email: c.email ?? '',
    phone: c.phone ?? '',
    addressLine: c.addressLine ?? '',
    addressNumber: c.addressNumber ?? '',
    district: c.district ?? '',
    city: c.city ?? '',
    uf: c.uf ?? '',
    postalCode: c.postalCode ?? '',
    locale: c.locale,
  };
}

/** Rótulo (chave de catálogo) de cada campo que aparece no histórico. */
const FIELD_LABEL: Record<string, string> = {
  companyType: 'companies.typeLabel',
  legalName: 'registry.legalName',
  tradeName: 'registry.tradeName',
  cnpj: 'registry.taxId',
  status: 'common.status',
  stateRegistration: 'companies.fields.stateRegistration',
  rntrc: 'companies.fields.rntrc',
  scacCode: 'companies.fields.scac',
  email: 'companies.fields.email',
  phone: 'companies.fields.phone',
  addressLine: 'companies.fields.address',
  addressNumber: 'companies.fields.number',
  district: 'companies.fields.district',
  city: 'companies.fields.city',
  uf: 'companies.fields.uf',
  postalCode: 'companies.fields.postalCode',
  locale: 'companies.fields.locale',
  name: 'companies.contacts.name',
  role: 'companies.contacts.role',
  isPrimary: 'companies.contacts.primary',
  receivesAlerts: 'companies.contacts.alerts',
};

const NATIVE_LOCALE: Record<string, string> = { 'pt-BR': 'Português', es: 'Español', en: 'English' };

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/* ------------------------------------------------------------------ */
/* Tela                                                                */
/* ------------------------------------------------------------------ */

export default function CompaniesScreen({ canManage }: { canManage: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const api = useMemo(() => companiesApi(locale), [locale]);

  // Lista
  const [q, setQ] = useState('');
  const [type, setType] = useState<CompanyType | ''>('');
  const [status, setStatus] = useState<StatusFilter>('active');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CompanyPage | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const dq = useDebounced(q);

  // Painel lateral
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<CompanyDetail | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [initial, setInitial] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<Tab>('data');
  const [toast, setToast] = useState<string | null>(null);

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const panelOpen = creating || selectedId !== null;

  /** Traduz um código de erro da API; se não for chave conhecida, usa a mensagem genérica. */
  const tr = useCallback((code: string) => (t.has(code) ? t(code) : t('errors.generic')), [t]);

  /* ---------- carga da lista ---------- */
  const reqSeq = useRef(0);
  const loadList = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const res = await api.list({ q: dq, type, status, page });
      if (seq === reqSeq.current) {
        setData(res);
        setListError(null);
      }
    } catch (e) {
      if (seq === reqSeq.current) setListError(e instanceof ApiFailure ? e.error.code : 'errors.generic');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [api, dq, type, status, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => setPage(1), [dq, type, status]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  /* ---------- seleção ---------- */
  const confirmDiscard = () => !dirty || window.confirm(t('common.unsavedChanges'));

  const openCompany = async (id: string) => {
    if (id === selectedId || !confirmDiscard()) return;
    setCreating(false);
    setSelectedId(id);
    setErrors({});
    setFormError(null);
    setTab('data');
    try {
      const d = await api.get(id);
      setDetail(d);
      setForm(toForm(d));
      setInitial(toForm(d));
    } catch (e) {
      setFormError(e instanceof ApiFailure ? e.error.code : 'errors.generic');
    }
  };

  const startNew = () => {
    if (!confirmDiscard()) return;
    setSelectedId(null);
    setDetail(null);
    setCreating(true);
    const fresh = { ...EMPTY, locale: locale as Form['locale'], companyType: type };
    setForm(fresh);
    setInitial(fresh);
    setErrors({});
    setFormError(null);
    setTab('data');
  };

  const closePanel = () => {
    if (!confirmDiscard()) return;
    setSelectedId(null);
    setCreating(false);
    setDetail(null);
    setForm(EMPTY);
    setInitial(EMPTY);
  };

  /* ---------- gravação ---------- */
  const save = async () => {
    setSaving(true);
    setErrors({});
    setFormError(null);
    const body = { ...form } as unknown as CompanyInput;
    try {
      const saved = creating ? await api.create(body) : await api.update(selectedId!, body);
      setDetail(saved);
      setForm(toForm(saved));
      setInitial(toForm(saved));
      const name = saved.tradeName ?? saved.legalName;
      setToast(t(creating ? 'companies.created' : 'companies.saved', { name }));
      if (creating) {
        setCreating(false);
        setSelectedId(saved.id);
      }
      void loadList();
    } catch (e) {
      if (e instanceof ApiFailure) {
        if (e.error.fields) setErrors(e.error.fields);
        setFormError(e.error.code);
      } else setFormError('errors.generic');
    } finally {
      setSaving(false);
    }
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  /* ---------- render ---------- */
  const fmt = useFormatter();
  const pageSize = data?.pageSize ?? 20;
  const total = data?.total ?? 0;
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{t('companies.breadcrumb')}</div>
          <h1>{t('companies.title')}</h1>
          <p className="muted">{t('companies.subtitle')}</p>
        </div>
        {canManage ? (
          <button type="button" className="btn btn-primary" onClick={startNew}>
            + {t('companies.new')}
          </button>
        ) : (
          <span className="badge badge--suspended">{t('common.readOnly')}</span>
        )}
      </div>

      <div className={panelOpen ? 'split split--open' : 'split'}>
        {/* ---------------- Lista ---------------- */}
        <div className="card">
          <div className="toolbar">
            <input
              type="search"
              className="input input-search"
              placeholder={t('companies.searchPlaceholder')}
              aria-label={t('common.search')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <label className="inline-field">
              <span>{t('companies.typeLabel')}</span>
              <select className="input" value={type} onChange={(e) => setType(e.target.value as CompanyType | '')}>
                <option value="">{t('common.all')}</option>
                {COMPANY_TYPES.map((ct) => (
                  <option key={ct} value={ct}>
                    {t(`companies.types.${ct}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="tabs" role="tablist">
            {STATUS_FILTERS.map((s) => (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={status === s}
                className={status === s ? 'tab tab--active' : 'tab'}
                onClick={() => setStatus(s)}
              >
                {t(`companies.statusTabs.${s}`)}
                <span className="count">{data ? fmt.number(data.counts[s]) : '–'}</span>
              </button>
            ))}
          </div>

          {listError && <div className="alert alert-error">{tr(listError)}</div>}

          <table className="table" aria-busy={loading}>
            <thead>
              <tr>
                <th>{t('companies.columns.company')}</th>
                <th>{t('registry.taxId')}</th>
                <th>{t('companies.typeLabel')}</th>
                <th>{t('companies.columns.city')}</th>
                <th>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((c) => (
                <tr
                  key={c.id}
                  className={c.id === selectedId ? 'row row--selected' : 'row'}
                  onClick={() => void openCompany(c.id)}
                  onKeyDown={(e) => e.key === 'Enter' && void openCompany(c.id)}
                  tabIndex={0}
                >
                  <td>
                    <div className="strong">{c.tradeName ?? c.legalName}</div>
                    {c.tradeName && <div className="muted small">{c.legalName}</div>}
                  </td>
                  <td className="mono">{formatCnpj(c.cnpj)}</td>
                  <td>{t(`companies.types.${c.companyType}`)}</td>
                  <td>{c.city ? `${c.city}${c.uf ? ' / ' + c.uf : ''}` : '—'}</td>
                  <td>
                    <span className={`badge badge--${c.status}`}>{t(`companies.status.${c.status}`)}</span>
                  </td>
                </tr>
              ))}
              {data && data.items.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    {t('common.noResults')}
                  </td>
                </tr>
              )}
              {!data && !listError && (
                <tr>
                  <td colSpan={5} className="empty">
                    {t('common.loading')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <div className="pager">
            <span className="muted">
              {t('common.pagination', { from: fmt.number(from), to: fmt.number(to), total: fmt.number(total) })}
            </span>
            <div className="pager__buttons">
              <button type="button" className="btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                ‹ {t('common.previous')}
              </button>
              <button type="button" className="btn" disabled={to >= total} onClick={() => setPage((p) => p + 1)}>
                {t('common.next')} ›
              </button>
            </div>
          </div>
        </div>

        {/* ---------------- Painel lateral ---------------- */}
        {panelOpen ? (
          <aside className="card panel" aria-label={t('common.details')}>
            <div className="panel__head">
              <div>
                <h2>{creating ? t('companies.new') : form.tradeName || form.legalName || t('companies.unnamed')}</h2>
                {dirty && <div className="editing">{t('companies.editing')}</div>}
              </div>
              <button type="button" className="btn btn-ghost" onClick={closePanel} aria-label={t('common.close')}>
                ✕
              </button>
            </div>

            <div className="tabs" role="tablist">
              {(['data', 'contacts', 'history'] as Tab[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={tab === k}
                  className={tab === k ? 'tab tab--active' : 'tab'}
                  onClick={() => setTab(k)}
                >
                  {t(`companies.tabs.${k}`)}
                  {k === 'contacts' && detail && <span className="count">{detail.contacts.length}</span>}
                </button>
              ))}
            </div>

            {formError && <div className="alert alert-error">{tr(formError)}</div>}

            {tab === 'data' && (
              <DataTab form={form} set={set} errors={errors} creating={creating} tr={tr} readOnly={!canManage} />
            )}
            {tab === 'contacts' && (
              <ContactsTab
                company={detail}
                readOnly={!canManage}
                api={api}
                tr={tr}
                onChange={(contacts) => detail && setDetail({ ...detail, contacts })}
              />
            )}
            {tab === 'history' && detail && <HistoryTab companyId={detail.id} api={api} tr={tr} />}
            {tab === 'history' && !detail && <p className="muted">{t('companies.history.none')}</p>}

            {tab === 'data' && canManage && (
              <div className="panel__foot">
                <button
                  type="button"
                  className="btn"
                  disabled={!dirty || saving}
                  onClick={() => {
                    setForm(initial);
                    setErrors({});
                    setFormError(null);
                  }}
                >
                  {t('common.discard')}
                </button>
                <button type="button" className="btn btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
                  {saving ? t('common.loading') : t('common.save')}
                </button>
              </div>
            )}
          </aside>
        ) : (
          <aside className="card panel panel--hint">
            <p className="muted">{t('companies.selectHint')}</p>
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
/* Aba Dados                                                           */
/* ------------------------------------------------------------------ */

function DataTab({
  form,
  set,
  errors,
  creating,
  tr,
  readOnly,
}: {
  form: Form;
  set: <K extends keyof Form>(k: K, v: Form[K]) => void;
  errors: FieldErrors;
  creating: boolean;
  tr: (code: string) => string;
  readOnly: boolean;
}) {
  const t = useTranslations();
  const isActive = form.status === 'active';

  const field = (
    k: keyof Form,
    label: string,
    opts: { required?: boolean; wide?: boolean; inputMode?: 'numeric' | 'email' | 'tel'; maxLength?: number; mono?: boolean } = {},
  ) => (
    <label className={opts.wide ? 'field field--wide' : 'field'}>
      <span>
        {label}
        {opts.required && <b className="req"> *</b>}
      </span>
      <input
        className={`input${errors[k] ? ' input--error' : ''}${opts.mono ? ' mono' : ''}`}
        value={form[k] as string}
        inputMode={opts.inputMode}
        maxLength={opts.maxLength}
        aria-invalid={!!errors[k]}
        onChange={(e) => set(k, e.target.value as never)}
      />
      {errors[k] && <small className="field__error">{tr(errors[k])}</small>}
    </label>
  );

  return (
    <fieldset className="form-grid" disabled={readOnly}>
      <label className="field field--wide">
        <span>
          {t('companies.typeLabel')}
          <b className="req"> *</b>
        </span>
        <select
          className={`input${errors.companyType ? ' input--error' : ''}`}
          value={form.companyType}
          onChange={(e) => set('companyType', e.target.value as CompanyType | '')}
        >
          <option value="">—</option>
          {COMPANY_TYPES.map((ct) => (
            <option key={ct} value={ct}>
              {t(`companies.types.${ct}`)}
            </option>
          ))}
        </select>
        {errors.companyType && <small className="field__error">{tr(errors.companyType)}</small>}
      </label>

      {field('cnpj', t('registry.taxId'), { required: true, inputMode: 'numeric', maxLength: 18, mono: true })}

      {!creating ? (
        <div className="field">
          <span>{t('common.status')}</span>
          <div className="status-line">
            {form.status === 'pending' || form.status === 'blocked' ? (
              <span className={`badge badge--${form.status}`}>{t(`companies.status.${form.status}`)}</span>
            ) : (
              <label className="switch">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => set('status', e.target.checked ? 'active' : 'suspended')}
                />
                <span>{t(isActive ? 'companies.status.active' : 'companies.status.suspended')}</span>
              </label>
            )}
          </div>
        </div>
      ) : (
        <div className="field">
          <span>{t('common.status')}</span>
          <div className="status-line">
            <span className="badge badge--pending">{t('companies.status.pending')}</span>
          </div>
        </div>
      )}

      {field('legalName', t('registry.legalName'), { required: true, wide: true })}
      {field('tradeName', t('registry.tradeName'), { wide: true })}
      {field('stateRegistration', t('companies.fields.stateRegistration'))}
      {form.companyType === 'trucking'
        ? field('rntrc', t('companies.fields.rntrc'), { inputMode: 'numeric' })
        : field('scacCode', t('companies.fields.scac'), { mono: true })}
      {field('email', t('companies.fields.email'), { inputMode: 'email' })}
      {field('phone', t('companies.fields.phone'), { inputMode: 'tel' })}
      {field('addressLine', t('companies.fields.address'), { wide: true })}
      {field('addressNumber', t('companies.fields.number'))}
      {field('district', t('companies.fields.district'))}
      {field('city', t('companies.fields.city'))}
      {field('uf', t('companies.fields.uf'), { maxLength: 2 })}
      {field('postalCode', t('companies.fields.postalCode'), { inputMode: 'numeric', maxLength: 9 })}

      <label className="field">
        <span>{t('companies.fields.locale')}</span>
        <select className="input" value={form.locale} onChange={(e) => set('locale', e.target.value as Form['locale'])}>
          {LOCALES.map((l) => (
            <option key={l} value={l} lang={l}>
              {NATIVE_LOCALE[l]}
            </option>
          ))}
        </select>
      </label>
    </fieldset>
  );
}

/* ------------------------------------------------------------------ */
/* Aba Contatos                                                        */
/* ------------------------------------------------------------------ */

function ContactsTab({
  company,
  readOnly,
  api,
  tr,
  onChange,
}: {
  company: CompanyDetail | null;
  readOnly: boolean;
  api: ReturnType<typeof companiesApi>;
  tr: (code: string) => string;
  onChange: (contacts: Contact[]) => void;
}) {
  const t = useTranslations();
  const [draft, setDraft] = useState({ name: '', role: '', email: '', phone: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!company) return <p className="muted">{t('companies.contacts.saveFirst')}</p>;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      if (e instanceof ApiFailure) {
        setErrors(e.error.fields ?? {});
        setError(e.error.code);
      } else setError('errors.generic');
    } finally {
      setBusy(false);
    }
  };

  const reload = async () => onChange((await api.get(company.id)).contacts);

  const add = () =>
    run(async () => {
      setErrors({});
      await api.addContact(company.id, { ...draft, isPrimary: company.contacts.length === 0 });
      setDraft({ name: '', role: '', email: '', phone: '' });
      await reload();
    });

  return (
    <div className="contacts">
      {error && <div className="alert alert-error">{tr(error)}</div>}
      {company.contacts.length === 0 && <p className="muted">{t('companies.contacts.none')}</p>}
      <ul className="contact-list">
        {company.contacts.map((c) => (
          <li key={c.id} className="contact">
            <div>
              <div className="strong">
                {c.name} {c.isPrimary && <span className="badge badge--active">{t('companies.contacts.primary')}</span>}
              </div>
              <div className="muted small">{[c.role, c.email, c.phone].filter(Boolean).join(' · ')}</div>
            </div>
            <div className="contact__actions" hidden={readOnly}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.receivesAlerts}
                  disabled={busy}
                  onChange={(e) =>
                    run(async () => {
                      await api.updateContact(company.id, c.id, { receivesAlerts: e.target.checked });
                      await reload();
                    })
                  }
                />
                {t('companies.contacts.alerts')}
              </label>
              {!c.isPrimary && (
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api.updateContact(company.id, c.id, { isPrimary: true });
                      await reload();
                    })
                  }
                >
                  {t('companies.contacts.primary')}
                </button>
              )}
              <button
                type="button"
                className="btn btn-small btn-danger"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api.deleteContact(company.id, c.id);
                    await reload();
                  })
                }
              >
                {t('companies.contacts.remove')}
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="form-grid contact-new" hidden={readOnly}>
        {(['name', 'role', 'email', 'phone'] as const).map((k) => (
          <label key={k} className="field">
            <span>
              {k === 'name' || k === 'role' ? t(`companies.contacts.${k}`) : t(`companies.fields.${k}`)}
              {k === 'name' && <b className="req"> *</b>}
            </span>
            <input
              className={`input${errors[k] ? ' input--error' : ''}`}
              value={draft[k]}
              onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
            />
            {errors[k] && <small className="field__error">{tr(errors[k])}</small>}
          </label>
        ))}
        <div className="field field--wide">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void add()}>
            + {t('companies.contacts.add')}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Aba Histórico                                                       */
/* ------------------------------------------------------------------ */

function HistoryTab({
  companyId,
  api,
  tr,
}: {
  companyId: string;
  api: ReturnType<typeof companiesApi>;
  tr: (code: string) => string;
}) {
  const t = useTranslations();
  const fmt = useFormatter();
  const [items, setItems] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .history(companyId)
      .then((h) => alive && setItems(h))
      .catch((e) => alive && setError(e instanceof ApiFailure ? e.error.code : 'errors.generic'));
    return () => {
      alive = false;
    };
  }, [api, companyId]);

  const show = (field: string, v: unknown): string => {
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'boolean') return t(v ? 'common.yes' : 'common.no');
    if (field === 'status' && typeof v === 'string' && t.has(`companies.status.${v}`)) return t(`companies.status.${v}`);
    if (field === 'companyType' && typeof v === 'string' && t.has(`companies.types.${v}`)) return t(`companies.types.${v}`);
    if (field === 'cnpj' && typeof v === 'string') return formatCnpj(v);
    if (field === 'locale' && typeof v === 'string') return NATIVE_LOCALE[v] ?? v;
    return String(v);
  };

  if (error) return <div className="alert alert-error">{tr(error)}</div>;
  if (!items) return <p className="muted">{t('common.loading')}</p>;
  if (items.length === 0) return <p className="muted">{t('companies.history.none')}</p>;

  return (
    <ol className="history">
      {items.map((h) => (
        <li key={h.id} className="history__item">
          <div className="history__head">
            <span className="strong">
              {h.entity === 'contact' && `${t('companies.history.contact')} · `}
              {t(`companies.history.${h.action}`)}
            </span>
            <span className="muted small">
              {fmt.dateTime(new Date(h.at), { dateStyle: 'short', timeStyle: 'short' })} ·{' '}
              {t('companies.history.by', { name: h.actorName ?? t('companies.history.system') })}
            </span>
          </div>
          {h.action === 'update' && h.changes.length > 0 && (
            <ul className="history__changes">
              {h.changes.map((c) => (
                <li key={c.field}>
                  <span className="muted">{FIELD_LABEL[c.field] ? t(FIELD_LABEL[c.field]) : c.field}:</span>{' '}
                  <del>{show(c.field, c.before)}</del> → <ins>{show(c.field, c.after)}</ins>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

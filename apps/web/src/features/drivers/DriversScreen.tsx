'use client';

import { useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  CNH_CATEGORIES,
  DRIVER_DOC_TYPES,
  DRIVER_FILTERS,
  DRIVER_STATUSES,
  ID_DOCUMENT_TYPES,
  LOCALES,
  NATIONALITIES,
  REJECTION_REASONS,
  TRUCK_CATEGORIES,
  UPLOAD_TYPES,
  formatCpf,
  type DriverDetail,
  type DriverDocument,
  type DriverFilter,
  type DriverPage,
  type HistoryEntry,
} from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import ExpiryBadge from '@/components/registry/ExpiryBadge';
import HistoryList from '@/components/registry/HistoryList';
import Pager from '@/components/registry/Pager';
import { confirmDiscard, errorCode, useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

type Tab = 'data' | 'documents' | 'history';
type Option = { id: string; name: string };

type Form = {
  fullName: string;
  nationality: (typeof NATIONALITIES)[number];
  cpf: string;
  idDocumentType: (typeof ID_DOCUMENT_TYPES)[number];
  idDocumentNumber: string;
  birthDate: string;
  phone: string;
  locale: (typeof LOCALES)[number];
  cnhNumber: string;
  cnhCategory: string;
  cnhExpiresOn: string;
  licenseCountry: (typeof NATIONALITIES)[number];
  moppExpiresOn: string;
  status: (typeof DRIVER_STATUSES)[number];
  companyIds: string[];
};

const empty = (locale: string): Form => ({
  fullName: '',
  nationality: 'BR',
  cpf: '',
  idDocumentType: 'CPF',
  idDocumentNumber: '',
  birthDate: '',
  phone: '',
  locale: (LOCALES as readonly string[]).includes(locale) ? (locale as Form['locale']) : 'pt-BR',
  cnhNumber: '',
  cnhCategory: 'E',
  cnhExpiresOn: '',
  licenseCountry: 'BR',
  moppExpiresOn: '',
  status: 'active',
  companyIds: [],
});

const toForm = (d: DriverDetail): Form => ({
  fullName: d.fullName,
  nationality: d.nationality as Form['nationality'],
  cpf: d.cpf ? formatCpf(d.cpf) : '',
  idDocumentType: d.idDocumentType as Form['idDocumentType'],
  idDocumentNumber: d.nationality === 'BR' ? '' : d.idDocumentNumber,
  birthDate: d.birthDate ?? '',
  phone: d.phone,
  locale: d.locale,
  cnhNumber: d.cnhNumber,
  cnhCategory: d.cnhCategory ?? '',
  cnhExpiresOn: d.cnhExpiresOn,
  licenseCountry: d.licenseCountry as Form['licenseCountry'],
  moppExpiresOn: d.moppExpiresOn ?? '',
  status: d.status,
  companyIds: d.companies.map((c) => c.id),
});

/** O que vai para a API: brasileiro manda CPF; estrangeiro manda o documento do país. */
function payload(f: Form) {
  const br = f.nationality === 'BR';
  return {
    fullName: f.fullName,
    nationality: f.nationality,
    cpf: br ? f.cpf : '',
    idDocumentType: br ? 'CPF' : f.idDocumentType === 'CPF' ? 'OTHER' : f.idDocumentType,
    idDocumentNumber: br ? '' : f.idDocumentNumber,
    birthDate: f.birthDate,
    phone: f.phone,
    locale: f.locale,
    cnhNumber: f.cnhNumber,
    cnhCategory: f.cnhCategory,
    cnhExpiresOn: f.cnhExpiresOn,
    licenseCountry: f.licenseCountry,
    moppExpiresOn: f.moppExpiresOn,
    status: f.status,
    companyIds: f.companyIds,
  };
}

const formatId = (d: { nationality: string; cpf: string | null; idDocumentType: string; idDocumentNumber: string }) =>
  d.nationality === 'BR' && d.cpf ? formatCpf(d.cpf) : `${d.idDocumentType} ${d.idDocumentNumber}`;

export default function DriversScreen({ canManage, canApprove }: { canManage: boolean; canApprove: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [toast, showToast] = useToast();

  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<DriverFilter>('all');
  const [companyId, setCompanyId] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);

  const companies = useLoader<Option[]>(() => apiRequest(locale, '/companies/options?type=trucking'), [locale]);
  const list = useLoader<DriverPage>(() => {
    const qs = new URLSearchParams({ q: dq, filter, page: String(page) });
    if (companyId) qs.set('companyId', companyId);
    return apiRequest(locale, `/drivers?${qs}`);
  }, [locale, dq, filter, companyId, page]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<DriverDetail | null>(null);
  const [form, setForm] = useState<Form>(empty(locale));
  const [initial, setInitial] = useState<Form>(empty(locale));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [panelError, setPanelError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<Tab>('data');
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const open = creating || selectedId !== null;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const loadDetail = (d: DriverDetail) => {
    setDetail(d);
    setForm(toForm(d));
    setInitial(toForm(d));
  };

  const select = async (id: string) => {
    if (id === selectedId || !confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    setCreating(false);
    setSelectedId(id);
    setErrors({});
    setPanelError(null);
    setTab('data');
    try {
      loadDetail(await apiRequest<DriverDetail>(locale, `/drivers/${id}`));
    } catch (e) {
      setPanelError(errorCode(e));
    }
  };

  const startNew = () => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    const f = { ...empty(locale), companyIds: companyId ? [companyId] : [] };
    setSelectedId(null);
    setDetail(null);
    setCreating(true);
    setForm(f);
    setInitial(f);
    setErrors({});
    setPanelError(null);
    setTab('data');
  };

  const close = () => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    setSelectedId(null);
    setCreating(false);
    setDetail(null);
  };

  const fail = (e: unknown) => {
    if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
    setPanelError(errorCode(e));
  };

  const save = async () => {
    setSaving(true);
    setErrors({});
    setPanelError(null);
    try {
      const d = creating
        ? await apiRequest<DriverDetail>(locale, '/drivers', { method: 'POST', body: payload(form) })
        : await apiRequest<DriverDetail>(locale, `/drivers/${selectedId}`, { method: 'PATCH', body: payload(form) });
      loadDetail(d);
      showToast(t(creating ? 'drivers.created' : 'drivers.saved', { name: d.fullName }));
      if (creating) {
        setCreating(false);
        setSelectedId(d.id);
        setTab('documents');
      }
      void list.reload();
    } catch (e) {
      fail(e);
    } finally {
      setSaving(false);
    }
  };

  const approveDriver = async () => {
    setPanelError(null);
    try {
      loadDetail(await apiRequest<DriverDetail>(locale, `/drivers/${selectedId}/approve`, { method: 'POST' }));
      showToast(t('drivers.approved'));
      void list.reload();
    } catch (e) {
      fail(e);
    }
  };

  const data = list.data;
  const companyName = (id: string) => companies.data?.find((c) => c.id === id)?.name ?? '…';

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{t('companies.breadcrumb')}</div>
          <h1>{t('drivers.title')}</h1>
          <p className="muted">{t('drivers.subtitle')}</p>
        </div>
        {canManage ? (
          <button type="button" className="btn btn-primary" onClick={startNew}>
            + {t('drivers.new')}
          </button>
        ) : (
          <span className="badge badge--suspended">{t('common.readOnly')}</span>
        )}
      </div>

      <div className={open ? 'split split--open' : 'split'}>
        <div className="card">
          <div className="toolbar">
            <input
              type="search"
              className="input input-search"
              placeholder={t('drivers.searchPlaceholder')}
              aria-label={t('common.search')}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
            <label className="inline-field">
              <span>{t('drivers.companyFilter')}</span>
              <select
                className="input"
                value={companyId}
                onChange={(e) => {
                  setCompanyId(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">{t('common.all')}</option>
                {companies.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="tabs" role="tablist">
            {DRIVER_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                role="tab"
                aria-selected={filter === f}
                className={`tab${filter === f ? ' tab--active' : ''}${f === 'pending' && (data?.counts.pending ?? 0) > 0 ? ' tab--attention' : ''}`}
                onClick={() => {
                  setFilter(f);
                  setPage(1);
                }}
              >
                {t(`drivers.filters.${f}`)}
                <span className="count">{data ? data.counts[f] : '–'}</span>
              </button>
            ))}
          </div>

          {list.error && <div className="alert alert-error">{tr(list.error)}</div>}

          <table className="table" aria-busy={list.loading}>
            <thead>
              <tr>
                <th>{t('drivers.columns.driver')}</th>
                <th>{t('drivers.columns.document')}</th>
                <th>{t('drivers.columns.license')}</th>
                <th>{t('drivers.columns.companies')}</th>
                <th>{t('drivers.columns.approval')}</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((d) => (
                <tr
                  key={d.id}
                  className={d.id === selectedId ? 'row row--selected' : 'row'}
                  tabIndex={0}
                  onClick={() => void select(d.id)}
                  onKeyDown={(e) => e.key === 'Enter' && void select(d.id)}
                >
                  <td>
                    <div className="strong">{d.fullName}</div>
                    {d.status !== 'active' && <span className={`badge badge--${d.status === 'blocked' ? 'blocked' : 'suspended'}`}>{t(`drivers.status.${d.status}`)}</span>}
                  </td>
                  <td className="mono nowrap">{formatId(d)}</td>
                  <td>
                    <div className="nowrap">
                      <span className="cat">{d.cnhCategory ?? '—'}</span> <ExpiryBadge date={d.cnhExpiresOn} compact />
                    </div>
                  </td>
                  <td className="small">{d.companies.map((c) => c.name).join(', ') || <span className="muted">—</span>}</td>
                  <td>
                    <span className={`badge badge--id-${d.identityStatus}`}>{t(`drivers.identity.${d.identityStatus}`)}</span>
                    {d.pendingDocs > 0 && <div className="small warn-text">{t('drivers.pendingDocs', { count: d.pendingDocs })}</div>}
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
              {!data && !list.error && (
                <tr>
                  <td colSpan={5} className="empty">
                    {t('common.loading')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </div>

        {open ? (
          <aside className="card panel" aria-label={t('common.details')}>
            <div className="panel__head">
              <div>
                <h2>{creating ? t('drivers.new') : form.fullName || t('companies.unnamed')}</h2>
                {detail && !creating && (
                  <div className="panel__sub">
                    <span className={`badge badge--id-${detail.identityStatus}`}>{t(`drivers.identity.${detail.identityStatus}`)}</span>
                    {detail.approvedByName && detail.approvedAt && detail.identityStatus === 'verified' && (
                      <ApprovedBy name={detail.approvedByName} at={detail.approvedAt} />
                    )}
                  </div>
                )}
                {dirty && <div className="editing">{t('companies.editing')}</div>}
              </div>
              <div className="panel__actions">
                {canApprove && detail && !creating && detail.identityStatus !== 'verified' && (
                  <button type="button" className="btn btn-success" onClick={() => void approveDriver()} disabled={dirty}>
                    ✓ {t('drivers.approve')}
                  </button>
                )}
                <button type="button" className="btn btn-ghost" onClick={close} aria-label={t('common.close')}>
                  ✕
                </button>
              </div>
            </div>

            <div className="tabs" role="tablist">
              {(['data', 'documents', 'history'] as Tab[]).map((k) => {
                const pending = k === 'documents' ? detail?.documents.filter((d) => d.current && d.reviewStatus === 'pending').length ?? 0 : 0;
                return (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tab tab--active' : 'tab'} onClick={() => setTab(k)}>
                    {t(`drivers.tabs.${k}`)}
                    {k === 'documents' && detail && <span className={`count${pending ? ' count--warn' : ''}`}>{detail.documents.filter((d) => d.current).length}</span>}
                  </button>
                );
              })}
            </div>

            {panelError && <div className="alert alert-error">{tr(panelError)}</div>}

            {tab === 'data' && (
              <>
                <DataTab form={form} set={set} errors={errors} readOnly={!canManage} creating={creating} wasVerified={detail?.identityStatus === 'verified'}
                  companies={companies.data ?? []} companyName={companyName} />
                {canManage && (
                  <div className="panel__foot">
                    <button type="button" className="btn" disabled={!dirty || saving} onClick={() => { setForm(initial); setErrors({}); setPanelError(null); }}>
                      {t('common.discard')}
                    </button>
                    <button type="button" className="btn btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
                      {saving ? t('common.loading') : t('common.save')}
                    </button>
                  </div>
                )}
              </>
            )}
            {tab === 'documents' &&
              (detail ? (
                <DocumentsTab
                  driver={detail}
                  canManage={canManage}
                  canApprove={canApprove}
                  onChange={(d, msg) => {
                    loadDetail(d);
                    if (msg) showToast(msg);
                    void list.reload();
                  }}
                />
              ) : (
                <p className="muted pad">{t('drivers.docs.saveFirst')}</p>
              ))}
            {tab === 'history' &&
              (detail ? <DriverHistory id={detail.id} /> : <p className="muted pad">{t('companies.history.none')}</p>)}
          </aside>
        ) : (
          <aside className="card panel panel--hint">
            <p className="muted">{t('drivers.selectHint')}</p>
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

function ApprovedBy({ name, at }: { name: string; at: string }) {
  const t = useTranslations('drivers');
  const fmt = useFormatter();
  return <span className="muted small">{t('approvedBy', { name, date: fmt.dateTime(new Date(at), { dateStyle: 'short' }) })}</span>;
}

/* ------------------------------------------------------------------ */
/* Dados                                                               */
/* ------------------------------------------------------------------ */

function DataTab({
  form,
  set,
  errors,
  readOnly,
  creating,
  wasVerified,
  companies,
  companyName,
}: {
  form: Form;
  set: <K extends keyof Form>(k: K, v: Form[K]) => void;
  errors: Record<string, string>;
  readOnly: boolean;
  creating: boolean;
  wasVerified: boolean;
  companies: Option[];
  companyName: (id: string) => string;
}) {
  const t = useTranslations();
  const tr = useTr();
  const br = form.nationality === 'BR';
  const truckOk = !form.cnhCategory || TRUCK_CATEGORIES.includes(form.cnhCategory);

  const input = (k: keyof Form, label: string, o: { required?: boolean; wide?: boolean; type?: string; inputMode?: 'numeric' | 'tel'; mono?: boolean; max?: number } = {}) => (
    <label className={o.wide ? 'field field--wide' : 'field'}>
      <span>
        {label}
        {o.required && <b className="req"> *</b>}
      </span>
      <input
        className={`input${errors[k] ? ' input--error' : ''}${o.mono ? ' mono' : ''}`}
        type={o.type ?? 'text'}
        inputMode={o.inputMode}
        maxLength={o.max}
        value={form[k] as string}
        aria-invalid={!!errors[k]}
        onChange={(e) => set(k, (k === 'cpf' ? formatCpf(e.target.value) : e.target.value) as never)}
      />
      {errors[k] && <small className="field__error">{tr(errors[k])}</small>}
    </label>
  );
  const select = (k: keyof Form, label: string, options: readonly string[], labelOf: (v: string) => string, required = false) => (
    <label className="field">
      <span>
        {label}
        {required && <b className="req"> *</b>}
      </span>
      <select className={`input${errors[k] ? ' input--error' : ''}`} value={form[k] as string} onChange={(e) => set(k, e.target.value as never)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {labelOf(o)}
          </option>
        ))}
      </select>
      {errors[k] && <small className="field__error">{tr(errors[k])}</small>}
    </label>
  );
  const native: Record<string, string> = { 'pt-BR': 'Português', es: 'Español', en: 'English' };

  return (
    <fieldset className="form-grid" disabled={readOnly}>
      <h3 className="section-title field--wide">{t('drivers.sections.person')}</h3>
      {input('fullName', t('drivers.fields.fullName'), { required: true, wide: true })}
      {select('nationality', t('drivers.fields.nationality'), NATIONALITIES, (v) => t(`drivers.countries.${v}`))}
      {br ? (
        input('cpf', t('drivers.fields.cpf'), { required: true, inputMode: 'numeric', mono: true, max: 14 })
      ) : (
        <>
          {select('idDocumentType', t('drivers.fields.idDocumentType'), ID_DOCUMENT_TYPES.filter((x) => x !== 'CPF'), (v) => t(`drivers.idTypes.${v}`))}
        </>
      )}
      {!br && input('idDocumentNumber', t('drivers.fields.idDocumentNumber'), { required: true, mono: true })}
      {input('phone', t('drivers.fields.phone'), { required: true, inputMode: 'tel' })}
      {input('birthDate', t('drivers.fields.birthDate'), { type: 'date' })}
      {select('locale', t('drivers.fields.locale'), LOCALES, (v) => native[v])}

      <h3 className="section-title field--wide">{t('drivers.sections.license')}</h3>
      {select('licenseCountry', t('drivers.fields.licenseCountry'), NATIONALITIES, (v) => t(`drivers.countries.${v}`))}
      {input('cnhNumber', t('drivers.fields.cnhNumber'), { required: true, mono: true, inputMode: form.licenseCountry === 'BR' ? 'numeric' : undefined })}
      {select('cnhCategory', t('drivers.fields.cnhCategory'), CNH_CATEGORIES, (v) => v, true)}
      {input('cnhExpiresOn', t('drivers.fields.cnhExpiresOn'), { required: true, type: 'date' })}
      {input('moppExpiresOn', t('drivers.fields.moppExpiresOn'), { type: 'date', wide: true })}
      {!truckOk && <div className="note note--warn field--wide">{t('drivers.categoryWarning', { category: form.cnhCategory })}</div>}
      {wasVerified && !readOnly && <div className="note field--wide">{t('drivers.reapprovalNotice')}</div>}

      <h3 className="section-title field--wide">{t('drivers.sections.companies')}</h3>
      <div className="field field--wide">
        <div className="chips">
          {form.companyIds.length === 0 && <span className="muted small">{t('drivers.noCompanies')}</span>}
          {form.companyIds.map((id) => (
            <span key={id} className="chip">
              {companyName(id)}
              {!readOnly && (
                <button type="button" aria-label={t('common.remove')} onClick={() => set('companyIds', form.companyIds.filter((x) => x !== id))}>
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
        {!readOnly && (
          <select
            className={`input${errors.companyIds ? ' input--error' : ''}`}
            value=""
            onChange={(e) => e.target.value && set('companyIds', [...form.companyIds, e.target.value])}
          >
            <option value="">+ {t('drivers.addCompany')}</option>
            {companies
              .filter((c) => !form.companyIds.includes(c.id))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        )}
        {errors.companyIds && <small className="field__error">{tr(errors.companyIds)}</small>}
      </div>

      {!creating && (
        <>
          <h3 className="section-title field--wide">{t('drivers.fields.status')}</h3>
          {select('status', t('drivers.fields.status'), DRIVER_STATUSES, (v) => t(`drivers.status.${v}`))}
        </>
      )}
    </fieldset>
  );
}

/* ------------------------------------------------------------------ */
/* Documentos                                                          */
/* ------------------------------------------------------------------ */

function DocumentsTab({
  driver,
  canManage,
  canApprove,
  onChange,
}: {
  driver: DriverDetail;
  canManage: boolean;
  canApprove: boolean;
  onChange: (d: DriverDetail, toast?: string) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [docType, setDocType] = useState<string>(driver.nationality === 'BR' ? 'cnh' : 'foreign_license');
  const [expiresOn, setExpiresOn] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState<string | null>(null);

  const current = driver.documents.filter((d) => d.current);
  const old = driver.documents.filter((d) => !d.current);

  const run = async (work: () => Promise<DriverDetail>, msg?: string) => {
    setBusy(true);
    setError(null);
    setFieldErr({});
    try {
      onChange(await work(), msg);
      return true;
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setFieldErr(e.error.fields);
      setError(errorCode(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const form = new FormData();
    form.append('docType', docType);
    if (expiresOn) form.append('expiresOn', expiresOn);
    if (file) form.append('file', file);
    const ok = await run(() => apiUpload<DriverDetail>(locale, `/drivers/${driver.id}/documents`, form), t('drivers.docs.uploaded'));
    if (ok) {
      setFile(null);
      setExpiresOn('');
      setFileKey((k) => k + 1);
    }
  };

  const review = (doc: DriverDocument, body: object) =>
    run(() => apiRequest<DriverDetail>(locale, `/drivers/${driver.id}/documents/${doc.id}/review`, { method: 'POST', body }));

  return (
    <div className="docs">
      {error && <div className="alert alert-error">{tr(error)}</div>}

      {canManage && (
        <div className="upload">
          <div className="upload__title strong">{t('drivers.docs.title')}</div>
          <div className="upload__row">
            <label className="field">
              <span>{t('drivers.docs.type')}</span>
              <select className="input" value={docType} onChange={(e) => setDocType(e.target.value)}>
                {DRIVER_DOC_TYPES.map((d) => (
                  <option key={d} value={d}>
                    {t(`drivers.docTypes.${d}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('drivers.docs.expiresOn')}</span>
              <input className="input" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
            </label>
          </div>
          <label className="field">
            <input
              key={fileKey}
              className={`input input-file${fieldErr.file ? ' input--error' : ''}`}
              type="file"
              accept={UPLOAD_TYPES.join(',')}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <small className={fieldErr.file ? 'field__error' : 'muted'}>{fieldErr.file ? tr(fieldErr.file) : t('files.hint')}</small>
          </label>
          <button type="button" className="btn btn-primary" disabled={busy || !file} onClick={() => void send()}>
            {busy ? t('common.loading') : t('files.upload')}
          </button>
        </div>
      )}

      {current.length === 0 && <p className="muted pad">{t('drivers.docs.none')}</p>}
      <ul className="doc-list">
        {current.map((d) => (
          <DocItem
            key={d.id}
            driverId={driver.id}
            doc={d}
            canApprove={canApprove}
            busy={busy}
            rejecting={rejecting === d.id}
            onApprove={() => void review(d, { decision: 'approve' })}
            onStartReject={() => setRejecting(d.id)}
            onCancelReject={() => setRejecting(null)}
            onReject={async (reason, note) => {
              if (await review(d, { decision: 'reject', reason, note })) setRejecting(null);
            }}
          />
        ))}
      </ul>
      {old.length > 0 && (
        <details className="doc-old">
          <summary className="muted small">
            {t('drivers.docs.superseded')} ({old.length})
          </summary>
          <ul className="doc-list doc-list--old">
            {old.map((d) => (
              <DocItem key={d.id} driverId={driver.id} doc={d} canApprove={false} busy={busy} rejecting={false} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function DocItem({
  driverId,
  doc,
  canApprove,
  busy,
  rejecting,
  onApprove,
  onStartReject,
  onCancelReject,
  onReject,
}: {
  driverId: string;
  doc: DriverDocument;
  canApprove: boolean;
  busy: boolean;
  rejecting: boolean;
  onApprove?: () => void;
  onStartReject?: () => void;
  onCancelReject?: () => void;
  onReject?: (reason: string, note: string) => void;
}) {
  const t = useTranslations();
  const fmt = useFormatter();
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const size = doc.sizeBytes ? (doc.sizeBytes > 1048576 ? `${(doc.sizeBytes / 1048576).toFixed(1)} MB` : `${Math.ceil(doc.sizeBytes / 1024)} KB`) : '';
  const date = (iso: string) => fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' });

  return (
    <li className={`doc doc--${doc.reviewStatus}`}>
      <div className="doc__main">
        <div className="doc__title">
          <span className="strong">{t(`drivers.docTypes.${doc.docType}`)}</span>
          <span className={`badge badge--review-${doc.reviewStatus}`}>{t(`drivers.review.${doc.reviewStatus}`)}</span>
        </div>
        <a className="doc__file" href={`/api/drivers/${driverId}/documents/${doc.id}/file`} target="_blank" rel="noopener noreferrer">
          📄 {doc.fileName ?? t('files.open')} {size && <span className="muted small">· {size}</span>}
        </a>
        <div className="muted small">
          {doc.expiresOn && (
            <>
              {t('drivers.docs.expiresOn')}: <ExpiryBadge date={doc.expiresOn} compact /> ·{' '}
            </>
          )}
          {t('drivers.docs.sentBy', { name: doc.uploadedByName ?? t('companies.history.system'), date: date(doc.createdAt) })}
        </div>
        {doc.reviewedAt && (
          <div className="muted small">{t('drivers.docs.reviewedBy', { name: doc.reviewedByName ?? '—', date: date(doc.reviewedAt) })}</div>
        )}
        {doc.reviewStatus === 'rejected' && doc.rejectionReason && (
          <div className="note note--bad">
            {t(`drivers.reasons.${doc.rejectionReason}`)}
            {doc.rejectionNote && <> — {doc.rejectionNote}</>}
          </div>
        )}
      </div>

      {canApprove && doc.current && doc.reviewStatus === 'pending' && !rejecting && (
        <div className="doc__actions">
          <button type="button" className="btn btn-small btn-success" disabled={busy} onClick={onApprove}>
            ✓ {t('drivers.docs.approve')}
          </button>
          <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={onStartReject}>
            ✕ {t('drivers.docs.reject')}
          </button>
        </div>
      )}
      {rejecting && (
        <div className="reject">
          <label className="field">
            <span>{t('drivers.docs.rejectTitle')}</span>
            <select className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">—</option>
              {REJECTION_REASONS.map((r) => (
                <option key={r} value={r}>
                  {t(`drivers.reasons.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('drivers.docs.note')}</span>
            <textarea className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="reject__buttons">
            <button type="button" className="btn btn-small" onClick={onCancelReject}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-small btn-danger-solid" disabled={!reason || busy} onClick={() => onReject?.(reason, note)}>
              {t('drivers.docs.confirmReject')}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Histórico                                                           */
/* ------------------------------------------------------------------ */

function DriverHistory({ id }: { id: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const enumLabel: Record<string, string> = {
    identityStatus: 'drivers.identity',
    status: 'drivers.status',
    docType: 'drivers.docTypes',
    reviewStatus: 'drivers.review',
    rejectionReason: 'drivers.reasons',
    nationality: 'drivers.countries',
    licenseCountry: 'drivers.countries',
    idDocumentType: 'drivers.idTypes',
  };
  return (
    <HistoryList
      load={() => apiRequest<HistoryEntry[]>(locale, `/drivers/${id}/history`)}
      entityLabel={(e) => (e === 'document' ? t('drivers.tabs.documents') : null)}
      fieldLabel={(f) =>
        t.has(`drivers.fields.${f}`) ? t(`drivers.fields.${f}`) : t.has(`drivers.docs.${f}`) ? t(`drivers.docs.${f}`) : f === 'docType' ? t('drivers.docs.type') : f === 'reviewStatus' ? t('drivers.columns.approval') : f === 'rejectionReason' ? t('drivers.docs.rejectTitle') : f === 'rejectionNote' ? t('drivers.docs.note') : f === 'fileName' ? t('files.file') : f
      }
      formatValue={(f, v) => {
        const ns = enumLabel[f];
        if (ns && t.has(`${ns}.${v}`)) return t(`${ns}.${v}`);
        if (f === 'cpf') return formatCpf(String(v));
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return fmt.dateTime(new Date(`${v}T12:00:00`), { dateStyle: 'short' });
        return String(v);
      }}
    />
  );
}

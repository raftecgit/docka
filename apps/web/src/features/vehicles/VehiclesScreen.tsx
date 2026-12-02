'use client';

import { useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  CERT_TYPES,
  TRAILER_TYPES,
  UPLOAD_TYPES,
  VEHICLE_FILTERS,
  VEHICLE_TYPES,
  formatPlate,
  normalizePlate,
  type Certificate,
  type HistoryEntry,
  type VehicleDetail,
  type VehicleFilter,
  type VehicleKind,
  type VehiclePage,
} from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import ExpiryBadge from '@/components/registry/ExpiryBadge';
import HistoryList from '@/components/registry/HistoryList';
import Pager from '@/components/registry/Pager';
import { confirmDiscard, errorCode, useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

type Tab = 'data' | 'certificates' | 'history';
type Option = { id: string; name: string };
type Form = { kind: VehicleKind; plate: string; type: string; renavam: string; companyId: string; status: 'active' | 'blocked' };

const empty = (kind: VehicleKind = 'vehicle', companyId = ''): Form => ({
  kind,
  plate: '',
  type: kind === 'vehicle' ? 'tractor' : 'chassis_40',
  renavam: '',
  companyId,
  status: 'active',
});
const toForm = (v: VehicleDetail): Form => ({
  kind: v.kind,
  plate: formatPlate(v.plate),
  type: v.type,
  renavam: v.renavam ?? '',
  companyId: v.companyId ?? '',
  status: v.status,
});

export default function VehiclesScreen({ canManage }: { canManage: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [toast, showToast] = useToast();

  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<VehicleFilter>('active');
  const [kind, setKind] = useState<VehicleKind | ''>('');
  const [companyId, setCompanyId] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);

  const companies = useLoader<Option[]>(() => apiRequest(locale, '/companies/options?type=trucking'), [locale]);
  const list = useLoader<VehiclePage>(() => {
    const qs = new URLSearchParams({ q: dq, filter, page: String(page) });
    if (kind) qs.set('kind', kind);
    if (companyId) qs.set('companyId', companyId);
    return apiRequest(locale, `/vehicles?${qs}`);
  }, [locale, dq, filter, kind, companyId, page]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<VehicleDetail | null>(null);
  const [form, setForm] = useState<Form>(empty());
  const [initial, setInitial] = useState<Form>(empty());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [panelError, setPanelError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<Tab>('data');
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const open = creating || selectedId !== null;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const load = (v: VehicleDetail) => {
    setDetail(v);
    setForm(toForm(v));
    setInitial(toForm(v));
  };

  const select = async (id: string) => {
    if (id === selectedId || !confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    setCreating(false);
    setSelectedId(id);
    setErrors({});
    setPanelError(null);
    setTab('data');
    try {
      load(await apiRequest<VehicleDetail>(locale, `/vehicles/${id}`));
    } catch (e) {
      setPanelError(errorCode(e));
    }
  };

  const startNew = () => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    const f = empty(kind || 'vehicle', companyId);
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

  const save = async () => {
    setSaving(true);
    setErrors({});
    setPanelError(null);
    const body = { plate: form.plate, type: form.type, renavam: form.renavam, companyId: form.companyId, status: form.status };
    try {
      const v = creating
        ? await apiRequest<VehicleDetail>(locale, '/vehicles', { method: 'POST', body: { ...body, kind: form.kind } })
        : await apiRequest<VehicleDetail>(locale, `/vehicles/${selectedId}`, { method: 'PATCH', body });
      load(v);
      showToast(t(creating ? 'vehicles.created' : 'vehicles.saved', { plate: formatPlate(v.plate) }));
      if (creating) {
        setCreating(false);
        setSelectedId(v.id);
        setTab('certificates');
      }
      void list.reload();
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setPanelError(errorCode(e));
    } finally {
      setSaving(false);
    }
  };

  const data = list.data;
  const typeLabel = (type: string) => (t.has(`vehicles.types.${type}`) ? t(`vehicles.types.${type}`) : type);

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{t('companies.breadcrumb')}</div>
          <h1>{t('vehicles.title')}</h1>
          <p className="muted">{t('vehicles.subtitle')}</p>
        </div>
        {canManage ? (
          <button type="button" className="btn btn-primary" onClick={startNew}>
            + {t('vehicles.new')}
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
              placeholder={t('vehicles.searchPlaceholder')}
              aria-label={t('common.search')}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
            <label className="inline-field">
              <span>{t('vehicles.kindLabel')}</span>
              <select className="input" value={kind} onChange={(e) => { setKind(e.target.value as VehicleKind | ''); setPage(1); }}>
                <option value="">{t('common.all')}</option>
                <option value="vehicle">{t('vehicles.kinds.vehicle')}</option>
                <option value="trailer">{t('vehicles.kinds.trailer')}</option>
              </select>
            </label>
            <label className="inline-field">
              <span>{t('vehicles.columns.company')}</span>
              <select className="input" value={companyId} onChange={(e) => { setCompanyId(e.target.value); setPage(1); }}>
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
            {VEHICLE_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                role="tab"
                aria-selected={filter === f}
                className={`tab${filter === f ? ' tab--active' : ''}${f === 'expiring' && (data?.counts.expiring ?? 0) > 0 ? ' tab--attention' : ''}`}
                onClick={() => { setFilter(f); setPage(1); }}
              >
                {t(`vehicles.filters.${f}`)}
                <span className="count">{data ? data.counts[f] : '–'}</span>
              </button>
            ))}
          </div>

          {list.error && <div className="alert alert-error">{tr(list.error)}</div>}

          <table className="table" aria-busy={list.loading}>
            <thead>
              <tr>
                <th>{t('vehicles.columns.plate')}</th>
                <th>{t('vehicles.columns.type')}</th>
                <th>{t('vehicles.columns.company')}</th>
                <th>{t('vehicles.columns.documents')}</th>
                <th>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((v) => (
                <tr
                  key={v.id}
                  className={v.id === selectedId ? 'row row--selected' : 'row'}
                  tabIndex={0}
                  onClick={() => void select(v.id)}
                  onKeyDown={(e) => e.key === 'Enter' && void select(v.id)}
                >
                  <td>
                    <span className="plate">{formatPlate(v.plate)}</span>
                  </td>
                  <td>
                    <div>{typeLabel(v.type)}</div>
                    <div className="muted small">{t(`vehicles.kinds.${v.kind}`)}</div>
                  </td>
                  <td className="small">{v.companyName ?? <span className="muted">{t('vehicles.noCompany')}</span>}</td>
                  <td className="small">
                    {v.nextExpiry ? (
                      <>
                        <div>{t(`vehicles.certTypes.${v.nextExpiry.certType}`)}</div>
                        <ExpiryBadge date={v.nextExpiry.validUntil} compact />
                      </>
                    ) : (
                      <span className="muted">{t('vehicles.noDocuments')}</span>
                    )}
                  </td>
                  <td>
                    <span className={`badge badge--${v.status === 'active' ? 'active' : 'blocked'}`}>{t(`vehicles.status.${v.status}`)}</span>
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
                <h2>
                  {creating ? t('vehicles.new') : <span className="plate plate--big">{form.plate}</span>}
                </h2>
                {detail && !creating && <div className="muted small">{t(`vehicles.kinds.${detail.kind}`)} · {typeLabel(detail.type)}</div>}
                {dirty && <div className="editing">{t('companies.editing')}</div>}
              </div>
              <button type="button" className="btn btn-ghost" onClick={close} aria-label={t('common.close')}>
                ✕
              </button>
            </div>

            <div className="tabs" role="tablist">
              {(['data', 'certificates', 'history'] as Tab[]).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tab tab--active' : 'tab'} onClick={() => setTab(k)}>
                  {t(`vehicles.tabs.${k}`)}
                  {k === 'certificates' && detail && <span className="count">{detail.certificates.length}</span>}
                </button>
              ))}
            </div>

            {panelError && <div className="alert alert-error">{tr(panelError)}</div>}

            {tab === 'data' && (
              <>
                <fieldset className="form-grid" disabled={!canManage}>
                  {creating && (
                    <div className="field field--wide">
                      <span>{t('vehicles.kindLabel')}</span>
                      <div className="segmented">
                        {(['vehicle', 'trailer'] as VehicleKind[]).map((k) => (
                          <button
                            key={k}
                            type="button"
                            className={form.kind === k ? 'segmented__item segmented__item--on' : 'segmented__item'}
                            onClick={() => setForm((f) => ({ ...f, kind: k, type: k === 'vehicle' ? 'tractor' : 'chassis_40' }))}
                          >
                            {t(`vehicles.kinds.${k}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <label className="field">
                    <span>
                      {t('vehicles.fields.plate')}
                      <b className="req"> *</b>
                    </span>
                    <input
                      className={`input plate-input${errors.plate ? ' input--error' : ''}`}
                      value={form.plate}
                      maxLength={8}
                      onChange={(e) => set('plate', formatPlate(normalizePlate(e.target.value).slice(0, 7)))}
                      aria-invalid={!!errors.plate}
                    />
                    <small className={errors.plate ? 'field__error' : 'muted'}>{errors.plate ? tr(errors.plate) : t('vehicles.plateHint')}</small>
                  </label>
                  <label className="field">
                    <span>
                      {t('vehicles.fields.type')}
                      <b className="req"> *</b>
                    </span>
                    <select className={`input${errors.type ? ' input--error' : ''}`} value={form.type} onChange={(e) => set('type', e.target.value)}>
                      {(form.kind === 'vehicle' ? VEHICLE_TYPES : TRAILER_TYPES).map((x) => (
                        <option key={x} value={x}>
                          {typeLabel(x)}
                        </option>
                      ))}
                    </select>
                    {errors.type && <small className="field__error">{tr(errors.type)}</small>}
                  </label>
                  <label className="field">
                    <span>{t('vehicles.fields.renavam')}</span>
                    <input
                      className={`input mono${errors.renavam ? ' input--error' : ''}`}
                      inputMode="numeric"
                      maxLength={11}
                      value={form.renavam}
                      onChange={(e) => set('renavam', e.target.value.replace(/\D/g, ''))}
                    />
                    {errors.renavam && <small className="field__error">{tr(errors.renavam)}</small>}
                  </label>
                  <label className="field">
                    <span>{t('vehicles.fields.company')}</span>
                    <select className={`input${errors.companyId ? ' input--error' : ''}`} value={form.companyId} onChange={(e) => set('companyId', e.target.value)}>
                      <option value="">{t('vehicles.noCompany')}</option>
                      {companies.data?.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    {errors.companyId && <small className="field__error">{tr(errors.companyId)}</small>}
                  </label>
                  {!creating && (
                    <label className="field field--wide switch switch--danger">
                      <input type="checkbox" checked={form.status === 'blocked'} onChange={(e) => set('status', e.target.checked ? 'blocked' : 'active')} />
                      <span>{t('vehicles.blockToggle')}</span>
                    </label>
                  )}
                </fieldset>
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
            {tab === 'certificates' &&
              (detail ? (
                <CertificatesTab
                  vehicle={detail}
                  canManage={canManage}
                  onChange={(v, msg) => {
                    load(v);
                    if (msg) showToast(msg);
                    void list.reload();
                  }}
                />
              ) : (
                <p className="muted pad">{t('vehicles.certs.saveFirst')}</p>
              ))}
            {tab === 'history' && (detail ? <VehicleHistory id={detail.id} companies={companies.data ?? []} /> : <p className="muted pad">{t('companies.history.none')}</p>)}
          </aside>
        ) : (
          <aside className="card panel panel--hint">
            <p className="muted">{t('vehicles.selectHint')}</p>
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

function CertificatesTab({ vehicle, canManage, onChange }: { vehicle: VehicleDetail; canManage: boolean; onChange: (v: VehicleDetail, msg?: string) => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [certType, setCertType] = useState<string>('CRLV');
  const [number, setNumber] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  // o mais recente de cada tipo vale; os anteriores aparecem como "Renovado"
  const latest = new Map<string, string>();
  for (const c of vehicle.certificates) if (!latest.has(c.certType)) latest.set(c.certType, c.id);

  const add = async () => {
    setBusy(true);
    setError(null);
    setFields({});
    const form = new FormData();
    form.append('certType', certType);
    if (number) form.append('number', number);
    form.append('validUntil', validUntil);
    if (file) form.append('file', file);
    try {
      onChange(await apiUpload<VehicleDetail>(locale, `/vehicles/${vehicle.id}/certificates`, form), t('vehicles.certs.added'));
      setNumber('');
      setValidUntil('');
      setFile(null);
      setFileKey((k) => k + 1);
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setFields(e.error.fields);
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (c: Certificate) => {
    if (!window.confirm(`${t('common.remove')}: ${t(`vehicles.certTypes.${c.certType}`)}?`)) return;
    setBusy(true);
    try {
      onChange(await apiRequest<VehicleDetail>(locale, `/vehicles/${vehicle.id}/certificates/${c.id}`, { method: 'DELETE' }));
    } catch (e) {
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="docs">
      {error && <div className="alert alert-error">{tr(error)}</div>}
      {canManage && (
        <div className="upload">
          <div className="upload__title strong">{t('vehicles.certs.add')}</div>
          <div className="upload__row">
            <label className="field">
              <span>{t('vehicles.certs.type')}</span>
              <select className="input" value={certType} onChange={(e) => setCertType(e.target.value)}>
                {CERT_TYPES.map((c) => (
                  <option key={c} value={c}>
                    {t(`vehicles.certTypes.${c}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('vehicles.certs.number')}</span>
              <input className="input" value={number} maxLength={40} onChange={(e) => setNumber(e.target.value)} />
            </label>
            <label className="field">
              <span>
                {t('vehicles.certs.validUntil')}
                <b className="req"> *</b>
              </span>
              <input className={`input${fields.validUntil ? ' input--error' : ''}`} type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            </label>
          </div>
          <label className="field">
            <span>{t('vehicles.certs.file')}</span>
            <input key={fileKey} className="input input-file" type="file" accept={UPLOAD_TYPES.join(',')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <small className={fields.file ? 'field__error' : 'muted'}>{fields.file ? tr(fields.file) : t('files.hint')}</small>
          </label>
          <button type="button" className="btn btn-primary" disabled={busy || !validUntil} onClick={() => void add()}>
            {busy ? t('common.loading') : t('vehicles.certs.add')}
          </button>
        </div>
      )}
      {vehicle.certificates.length === 0 && <p className="muted pad">{t('vehicles.certs.none')}</p>}
      <ul className="doc-list">
        {vehicle.certificates.map((c) => {
          const isLatest = latest.get(c.certType) === c.id;
          return (
            <li key={c.id} className={`doc${isLatest ? '' : ' doc--old'}`}>
              <div className="doc__main">
                <div className="doc__title">
                  <span className="strong">{t(`vehicles.certTypes.${c.certType}`)}</span>
                  {!isLatest && <span className="badge badge--suspended">{t('vehicles.certs.replaced')}</span>}
                </div>
                <div className="small">
                  {c.number && <span className="mono">{c.number} · </span>}
                  {t('vehicles.certs.validUntil')}: {isLatest ? <ExpiryBadge date={c.validUntil} compact /> : <span className="muted">{c.validUntil}</span>}
                </div>
                {c.fileName && (
                  <a className="doc__file" href={`/api/vehicles/${vehicle.id}/certificates/${c.id}/file`} target="_blank" rel="noopener noreferrer">
                    📄 {c.fileName}
                  </a>
                )}
              </div>
              {canManage && (
                <div className="doc__actions">
                  <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void remove(c)}>
                    {t('common.remove')}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function VehicleHistory({ id, companies }: { id: string; companies: Option[] }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  return (
    <HistoryList
      load={() => apiRequest<HistoryEntry[]>(locale, `/vehicles/${id}/history`)}
      entityLabel={(e) => (e === 'certificate' ? t('vehicles.tabs.certificates') : null)}
      fieldLabel={(f) => (t.has(`vehicles.fields.${f}`) ? t(`vehicles.fields.${f}`) : t.has(`vehicles.certs.${f}`) ? t(`vehicles.certs.${f}`) : f === 'certType' ? t('vehicles.certs.type') : f === 'fileName' ? t('files.file') : f)}
      formatValue={(f, v) => {
        const s = String(v);
        if (f === 'type' && t.has(`vehicles.types.${s}`)) return t(`vehicles.types.${s}`);
        if (f === 'status' && t.has(`vehicles.status.${s}`)) return t(`vehicles.status.${s}`);
        if (f === 'certType' && t.has(`vehicles.certTypes.${s}`)) return t(`vehicles.certTypes.${s}`);
        if (f === 'plate') return formatPlate(s);
        if (f === 'companyId') return companies.find((c) => c.id === s)?.name ?? '…';
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmt.dateTime(new Date(`${s}T12:00:00`), { dateStyle: 'short' });
        return s;
      }}
    />
  );
}

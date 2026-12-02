'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FACILITY_TYPES, TIMEZONES, type Facility, type FacilityType, type HistoryEntry } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import HistoryList from '@/components/registry/HistoryList';
import { confirmDiscard, errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';

type Form = { code: string; name: string; facilityType: FacilityType; customsCode: string; address: string; timezone: string; active: boolean };
const empty: Form = { code: '', name: '', facilityType: 'container_terminal', customsCode: '', address: '', timezone: 'America/Sao_Paulo', active: true };
const toForm = (f: Facility): Form => ({
  code: f.code,
  name: f.name,
  facilityType: f.facilityType,
  customsCode: f.customsCode ?? '',
  address: f.address ?? '',
  timezone: f.timezone,
  active: f.active,
});

export default function FacilitiesScreen({ canManage }: { canManage: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [toast, showToast] = useToast();
  const list = useLoader<Facility[]>(() => apiRequest(locale, '/facilities'), [locale]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Form>(empty);
  const [initial, setInitial] = useState<Form>(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'data' | 'history'>('data');
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const open = creating || selectedId !== null;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const select = (f: Facility) => {
    if (f.id === selectedId || !confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    setCreating(false);
    setSelectedId(f.id);
    setForm(toForm(f));
    setInitial(toForm(f));
    setErrors({});
    setError(null);
    setTab('data');
  };
  const startNew = () => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    setSelectedId(null);
    setCreating(true);
    setForm(empty);
    setInitial(empty);
    setErrors({});
    setError(null);
    setTab('data');
  };
  const save = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const f = creating
        ? await apiRequest<Facility>(locale, '/facilities', { method: 'POST', body: form })
        : await apiRequest<Facility>(locale, `/facilities/${selectedId}`, { method: 'PATCH', body: form });
      setCreating(false);
      setSelectedId(f.id);
      setForm(toForm(f));
      setInitial(toForm(f));
      showToast(t(creating ? 'facilities.created' : 'facilities.saved', { name: f.name }));
      void list.reload();
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  const field = (k: keyof Form, label: string, input: React.ReactNode, o: { required?: boolean; wide?: boolean; hint?: string } = {}) => (
    <label className={`field${o.wide ? ' field--wide' : ''}`}>
      <span>
        {label}
        {o.required && <b className="req"> *</b>}
      </span>
      {input}
      {errors[k] ? <small className="field__error">{tr(errors[k])}</small> : o.hint && <small className="muted">{o.hint}</small>}
    </label>
  );

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{`${t('nav.registry')} › ${t('catalog.groups.operation')}`}</div>
          <h1>{t('facilities.title')}</h1>
          <p className="muted">{t('facilities.subtitle')}</p>
        </div>
        {canManage ? (
          <button type="button" className="btn btn-primary" onClick={startNew}>
            + {t('facilities.new')}
          </button>
        ) : (
          <span className="badge badge--suspended">{t('common.readOnly')}</span>
        )}
      </div>
      <div className={open ? 'split split--open' : 'split'}>
        <div className="card">
          {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
          <table className="table" aria-busy={list.loading}>
            <thead>
              <tr>
                <th>{t('facilities.columns.facility')}</th>
                <th>{t('facilities.columns.type')}</th>
                <th>{t('facilities.columns.customs')}</th>
                <th>{t('facilities.columns.users')}</th>
                <th>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data?.map((f) => (
                <tr key={f.id} className={f.id === selectedId ? 'row row--selected' : 'row'} tabIndex={0} onClick={() => select(f)} onKeyDown={(e) => e.key === 'Enter' && select(f)}>
                  <td>
                    <span className="code-tag">{f.code}</span> <span className="strong">{f.name}</span>
                    {f.address && <div className="muted small">{f.address}</div>}
                  </td>
                  <td className="small">{t(`facilities.types.${f.facilityType}`)}</td>
                  <td className="mono small">{f.customsCode ?? '—'}</td>
                  <td>{f.userCount}</td>
                  <td>
                    <span className={`badge badge--${f.active ? 'active' : 'suspended'}`}>{f.active ? t('facilities.fields.active') : t('facilities.inactive')}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {open ? (
          <aside className="card panel">
            <div className="panel__head">
              <div>
                <h2>{creating ? t('facilities.new') : form.name}</h2>
                {dirty && <div className="editing">{t('companies.editing')}</div>}
              </div>
              <button type="button" className="btn btn-ghost" aria-label={t('common.close')} onClick={() => confirmDiscard(dirty, t('common.unsavedChanges')) && (setSelectedId(null), setCreating(false))}>
                ✕
              </button>
            </div>
            {!creating && (
              <div className="tabs" role="tablist">
                {(['data', 'history'] as const).map((k) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tab tab--active' : 'tab'} onClick={() => setTab(k)}>
                    {t(`users.tabs.${k}`)}
                  </button>
                ))}
              </div>
            )}
            {error && <div className="alert alert-error">{tr(error)}</div>}
            {tab === 'data' && (
              <>
                <fieldset className="form-grid" disabled={!canManage}>
                  {field('code', t('facilities.fields.code'), <input className="input mono" maxLength={12} value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} />, { required: true, hint: t('facilities.codeHint') })}
                  {field(
                    'facilityType',
                    t('facilities.fields.facilityType'),
                    <select className="input" value={form.facilityType} onChange={(e) => set('facilityType', e.target.value as FacilityType)}>
                      {FACILITY_TYPES.map((x) => (
                        <option key={x} value={x}>
                          {t(`facilities.types.${x}`)}
                        </option>
                      ))}
                    </select>,
                    { required: true },
                  )}
                  {field('name', t('facilities.fields.name'), <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} />, { required: true, wide: true })}
                  {field('customsCode', t('facilities.fields.customsCode'), <input className="input mono" value={form.customsCode} onChange={(e) => set('customsCode', e.target.value)} />)}
                  {field(
                    'timezone',
                    t('facilities.fields.timezone'),
                    <select className="input" value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                      {TIMEZONES.map((z) => (
                        <option key={z} value={z}>
                          {z.replace('America/', '').replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>,
                  )}
                  {field('address', t('facilities.fields.address'), <input className="input" value={form.address} onChange={(e) => set('address', e.target.value)} />, { wide: true })}
                  <label className="field field--wide switch">
                    <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
                    <span>{t('facilities.fields.active')}</span>
                  </label>
                </fieldset>
                {canManage && (
                  <div className="panel__foot">
                    <button type="button" className="btn" disabled={!dirty || busy} onClick={() => setForm(initial)}>
                      {t('common.discard')}
                    </button>
                    <button type="button" className="btn btn-primary" disabled={(!dirty && !creating) || busy} onClick={() => void save()}>
                      {busy ? t('common.loading') : t('common.save')}
                    </button>
                  </div>
                )}
              </>
            )}
            {tab === 'history' && selectedId && (
              <HistoryList
                load={() => apiRequest<HistoryEntry[]>(locale, `/facilities/${selectedId}/history`)}
                entityLabel={() => null}
                fieldLabel={(f) => (t.has(`facilities.fields.${f}`) ? t(`facilities.fields.${f}`) : f)}
                formatValue={(f, v) => (typeof v === 'boolean' ? t(v ? 'common.yes' : 'common.no') : f === 'facilityType' && t.has(`facilities.types.${v}`) ? t(`facilities.types.${v}`) : String(v))}
              />
            )}
          </aside>
        ) : (
          <aside className="card panel panel--hint">
            <p className="muted">{t('facilities.selectHint')}</p>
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

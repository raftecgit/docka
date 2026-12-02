'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  LOGIN_RESULTS,
  LOG_PERIODS,
  formatCpf,
  formatPlate,
  type AccessLogEntry,
  type ActiveSession,
  type ChangeLogEntry,
  type LogPage,
  type LogPeriod,
  type SecurityAlert,
} from '@docka/shared';
import { apiRequest } from '@/lib/api';
import Pager from '@/components/registry/Pager';
import { errorCode, useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

type Tab = 'access' | 'sessions' | 'changes' | 'alerts';

const ENTITIES = [
  'companies', 'company_contacts', 'drivers', 'driver_documents', 'vehicles', 'trailers', 'vehicle_certificates',
  'users', 'user_roles', 'roles', 'role_permissions', 'security_policies', 'facilities',
] as const;
const SUCCESS = new Set(['success', 'sso_success', 'mfa_success', 'reset_completed', 'invite_accepted']);

/** "Mozilla/5.0 (Windows NT 10.0…) Chrome/131…" → "Chrome · Windows". */
export function device(ua: string | null): string {
  if (!ua) return '—';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari' : /^curl/.test(ua) ? 'curl' : /node|undici/i.test(ua) ? 'Node.js' : ua.split(/[ /]/)[0];
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS'
    : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} · ${os}` : browser;
}

export default function LogsScreen({ canSecurity }: { canSecurity: boolean }) {
  const t = useTranslations();
  const [tab, setTab] = useState<Tab>('access');
  const [toast, showToast] = useToast();

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{`${t('nav.registry')} › ${t('catalog.groups.access')}`}</div>
          <h1>{t('logs.title')}</h1>
          <p className="muted">{t('logs.subtitle')}</p>
        </div>
      </div>
      <div className="card">
        <div className="tabs tabs--top" role="tablist">
          {(['access', 'sessions', 'changes', 'alerts'] as Tab[]).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tab tab--active' : 'tab'} onClick={() => setTab(k)}>
              {t(`logs.tabs.${k}`)}
            </button>
          ))}
        </div>
        {tab === 'access' && <AccessTab />}
        {tab === 'sessions' && <SessionsTab canSecurity={canSecurity} onToast={showToast} />}
        {tab === 'changes' && <ChangesTab />}
        {tab === 'alerts' && <AlertsTab canSecurity={canSecurity} onToast={showToast} />}
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

function PeriodSelect({ value, onChange }: { value: LogPeriod; onChange: (p: LogPeriod) => void }) {
  const t = useTranslations('common');
  return (
    <label className="inline-field">
      <span>{t('period')}</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value as LogPeriod)}>
        {LOG_PERIODS.map((p) => (
          <option key={p} value={p}>
            {t(`periods.${p}`)}
          </option>
        ))}
      </select>
    </label>
  );
}

const when = (fmt: ReturnType<typeof useFormatter>, iso: string) => fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'medium' });

/* ---------------- Acessos ---------------- */

function AccessTab() {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [period, setPeriod] = useState<LogPeriod>('7d');
  const [result, setResult] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const qs = new URLSearchParams({ period, q: dq, page: String(page) });
  if (result) qs.set('result', result);
  const list = useLoader<LogPage<AccessLogEntry>>(() => apiRequest(locale, `/logs/access?${qs}`), [locale, qs.toString()]);
  const csv = new URLSearchParams(qs);
  csv.set('format', 'csv');
  csv.delete('page');

  return (
    <>
      <div className="toolbar">
        <input type="search" className="input input-search" placeholder={t('logs.searchAccess')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <PeriodSelect value={period} onChange={(p) => { setPeriod(p); setPage(1); }} />
        <label className="inline-field">
          <span>{t('logs.resultFilter')}</span>
          <select className="input" value={result} onChange={(e) => { setResult(e.target.value); setPage(1); }}>
            <option value="">{t('common.all')}</option>
            <option value="failures">{t('logs.onlyFailures')}</option>
            {LOGIN_RESULTS.filter((r) => r !== 'unknown_user').map((r) => (
              <option key={r} value={r}>
                {t(`logs.results.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <a className="btn toolbar__end" href={`/api/logs/access?${csv}`} download>
          ⬇ {t('common.export')}
        </a>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <table className="table" aria-busy={list.loading}>
        <thead>
          <tr>
            <th>{t('logs.columns.when')}</th>
            <th>{t('logs.columns.user')}</th>
            <th>{t('logs.columns.result')}</th>
            <th>{t('logs.columns.ip')}</th>
            <th>{t('logs.columns.device')}</th>
          </tr>
        </thead>
        <tbody>
          {list.data?.items.map((i) => (
            <tr key={i.id}>
              <td className="nowrap">{when(fmt, i.at)}</td>
              <td>
                <div className="strong">{i.userName ?? <span className="muted">{t('logs.unknownUser')}</span>}</div>
                <div className="muted small">{i.email}</div>
              </td>
              <td>
                <span className={`badge ${SUCCESS.has(i.result) ? 'badge--active' : i.result === 'locked' ? 'badge--blocked' : 'badge--pending'}`}>
                  {t.has(`logs.results.${i.result}`) ? t(`logs.results.${i.result}`) : i.result}
                </span>
              </td>
              <td className="mono">{i.ip ?? '—'}</td>
              <td className="small">{device(i.userAgent)}</td>
            </tr>
          ))}
          {list.data?.items.length === 0 && (
            <tr>
              <td colSpan={5} className="empty">
                {t('common.noResults')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {list.data && <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
    </>
  );
}

/* ---------------- Sessões ---------------- */

function SessionsTab({ canSecurity, onToast }: { canSecurity: boolean; onToast: (m: string) => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const list = useLoader<ActiveSession[]>(() => apiRequest(locale, '/logs/sessions'), [locale]);
  const [error, setError] = useState<string | null>(null);
  const role = (s: ActiveSession) => (s.roleCode && t.has(`roles.${s.roleCode}`) ? t(`roles.${s.roleCode}`) : s.roleName ?? '—');

  const revoke = async (s: ActiveSession) => {
    if (!window.confirm(t('logs.revokeConfirm', { name: s.userName }))) return;
    setError(null);
    try {
      await apiRequest(locale, `/logs/sessions/${s.id}/revoke`, { method: 'POST' });
      onToast(t('logs.revoked'));
      void list.reload();
    } catch (e) {
      setError(errorCode(e));
    }
  };

  return (
    <>
      <div className="toolbar">
        <span className="muted">{list.data ? `${list.data.length} ${t('logs.tabs.sessions').toLowerCase()}` : ''}</span>
        <button type="button" className="btn toolbar__end" onClick={() => void list.reload()}>
          ↻ {t('common.refresh')}
        </button>
      </div>
      {(error || list.error) && <div className="alert alert-error">{tr((error || list.error)!)}</div>}
      <table className="table" aria-busy={list.loading}>
        <thead>
          <tr>
            <th>{t('logs.columns.user')}</th>
            <th>{t('logs.columns.facility')}</th>
            <th>{t('logs.columns.ip')}</th>
            <th>{t('logs.columns.started')}</th>
            <th>{t('logs.columns.lastSeen')}</th>
            <th>{t('logs.columns.expires')}</th>
            {canSecurity && <th />}
          </tr>
        </thead>
        <tbody>
          {list.data?.map((s) => (
            <tr key={s.id} className={s.current ? 'row--selected' : undefined}>
              <td>
                <div className="strong">{s.userName}</div>
                <div className="muted small">{s.email}</div>
                {s.current && <span className="badge badge--role">{t('logs.thisSession')}</span>}
              </td>
              <td className="small">
                <div>{s.facility ?? '—'}</div>
                <div className="muted">{role(s)}</div>
              </td>
              <td className="small">
                <div className="mono">{s.ip ?? '—'}</div>
                <div className="muted">{device(s.userAgent)}</div>
              </td>
              <td className="small nowrap">{when(fmt, s.createdAt)}</td>
              <td className="small nowrap">{fmt.relativeTime(new Date(s.lastSeenAt), new Date())}</td>
              <td className="small nowrap">
                {fmt.dateTime(new Date(s.expiresAt), { dateStyle: 'short', timeStyle: 'short' })}
                {s.remember && <div className="muted">{t('logs.remembered')}</div>}
              </td>
              {canSecurity && (
                <td>
                  {!s.current && (
                    <button type="button" className="btn btn-small btn-danger" onClick={() => void revoke(s)}>
                      {t('logs.revoke')}
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/* ---------------- Alterações ---------------- */

function ChangesTab() {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [period, setPeriod] = useState<LogPeriod>('7d');
  const [entity, setEntity] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const qs = new URLSearchParams({ period, q: dq, page: String(page) });
  if (entity) qs.set('entity', entity);
  const list = useLoader<LogPage<ChangeLogEntry>>(() => apiRequest(locale, `/logs/changes?${qs}`), [locale, qs.toString()]);
  const csv = new URLSearchParams(qs);
  csv.set('format', 'csv');
  csv.delete('page');

  /** Rótulo do campo: procura nos textos das telas de cadastro; se não achar, mostra o nome técnico. */
  const fieldLabel = (f: string) => {
    for (const key of [`logs.fields.${f}`, `drivers.fields.${f}`, `vehicles.fields.${f}`, `vehicles.certs.${f}`, `companies.fields.${f}`, `registry.${f}`, `drivers.docs.${f}`]) {
      if (t.has(key)) return t(key);
    }
    return f;
  };
  /** Valores de listas fixas (situação, tipo…) traduzidos conforme o cadastro alterado. */
  const ENUMS: Record<string, Record<string, string>> = {
    drivers: { identityStatus: 'drivers.identity', status: 'drivers.status', nationality: 'drivers.countries', licenseCountry: 'drivers.countries', idDocumentType: 'drivers.idTypes' },
    driver_documents: { docType: 'drivers.docTypes', reviewStatus: 'drivers.review', rejectionReason: 'drivers.reasons' },
    vehicles: { status: 'vehicles.status', vehicleType: 'vehicles.types' },
    trailers: { status: 'vehicles.status', trailerType: 'vehicles.types' },
    vehicle_certificates: { certType: 'vehicles.certTypes' },
    companies: { status: 'companies.status', companyType: 'companies.types' },
  };
  const NATIVE: Record<string, string> = { 'pt-BR': 'Português', es: 'Español', en: 'English' };
  const value = (entity: string, f: string, v: unknown) => {
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'boolean') return t(v ? 'common.yes' : 'common.no');
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    const ns = ENUMS[entity]?.[f];
    if (ns && t.has(`${ns}.${s}`)) return t(`${ns}.${s}`);
    if (f === 'locale' && NATIVE[s]) return NATIVE[s];
    if (f === 'plate') return formatPlate(s);
    if (f === 'cpf') return formatCpf(s);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmt.dateTime(new Date(`${s}T12:00:00`), { dateStyle: 'short' });
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return fmt.dateTime(new Date(s), { dateStyle: 'short', timeStyle: 'short' });
    return s.length > 60 ? s.slice(0, 57) + '…' : s;
  };

  return (
    <>
      <div className="toolbar">
        <input type="search" className="input input-search" placeholder={t('logs.searchChanges')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <PeriodSelect value={period} onChange={(p) => { setPeriod(p); setPage(1); }} />
        <label className="inline-field">
          <span>{t('logs.entityFilter')}</span>
          <select className="input" value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }}>
            <option value="">{t('common.all')}</option>
            {ENTITIES.map((e) => (
              <option key={e} value={e}>
                {t(`logs.entities.${e}`)}
              </option>
            ))}
          </select>
        </label>
        <a className="btn toolbar__end" href={`/api/logs/changes?${csv}`} download>
          ⬇ {t('common.export')}
        </a>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <table className="table" aria-busy={list.loading}>
        <thead>
          <tr>
            <th>{t('logs.columns.when')}</th>
            <th>{t('logs.columns.user')}</th>
            <th>{t('logs.columns.action')}</th>
            <th>{t('logs.columns.record')}</th>
            <th>{t('logs.columns.changes')}</th>
          </tr>
        </thead>
        <tbody>
          {list.data?.items.map((i) => (
            <tr key={i.id}>
              <td className="nowrap small">{when(fmt, i.at)}</td>
              <td className="small">{i.actorName ?? <span className="muted">{t('companies.history.system')}</span>}</td>
              <td>
                <span className={`badge badge--act-${i.action}`}>{t(`logs.actions.${i.action}`)}</span>
              </td>
              <td className="small">
                <div className="strong">{i.label ? (i.entityType === 'vehicles' || i.entityType === 'trailers' ? formatPlate(i.label) : i.label) : '—'}</div>
                <div className="muted">{t.has(`logs.entities.${i.entityType}`) ? t(`logs.entities.${i.entityType}`) : i.entityType}</div>
              </td>
              <td className="small changes-cell">
                {i.changes.slice(0, 4).map((c) => (
                  <div key={c.field}>
                    <span className="muted">{fieldLabel(c.field)}:</span>{' '}
                    {i.action !== 'insert' && (
                      <>
                        <del>{value(i.entityType, c.field, c.before)}</del> →{' '}
                      </>
                    )}
                    <ins>{value(i.entityType, c.field, c.after)}</ins>
                  </div>
                ))}
                {i.changes.length > 4 && <div className="muted">{t('logs.more', { count: i.changes.length - 4 })}</div>}
              </td>
            </tr>
          ))}
          {list.data?.items.length === 0 && (
            <tr>
              <td colSpan={5} className="empty">
                {t('common.noResults')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {list.data && <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
    </>
  );
}

/* ---------------- Alertas ---------------- */

function AlertsTab({ canSecurity, onToast }: { canSecurity: boolean; onToast: (m: string) => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [all, setAll] = useState(false);
  const list = useLoader<SecurityAlert[]>(() => apiRequest(locale, `/logs/alerts?status=${all ? 'all' : 'open'}`), [locale, all]);
  const [error, setError] = useState<string | null>(null);

  const close = async (a: SecurityAlert) => {
    setError(null);
    try {
      await apiRequest(locale, `/logs/alerts/${a.id}/close`, { method: 'POST' });
      onToast(t('logs.alertClosed'));
      void list.reload();
    } catch (e) {
      setError(errorCode(e));
    }
  };

  return (
    <>
      <div className="toolbar">
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          {t('logs.showClosed')}
        </label>
      </div>
      {(error || list.error) && <div className="alert alert-error">{tr((error || list.error)!)}</div>}
      {list.data?.length === 0 && <p className="empty">{t('logs.noAlerts')}</p>}
      {!!list.data?.length && (
        <table className="table">
          <thead>
            <tr>
              <th>{t('logs.columns.when')}</th>
              <th>{t('logs.columns.alert')}</th>
              <th>{t('logs.columns.user')}</th>
              <th>{t('common.status')}</th>
              {canSecurity && <th />}
            </tr>
          </thead>
          <tbody>
            {list.data.map((a) => (
              <tr key={a.id}>
                <td className="nowrap small">{when(fmt, a.at)}</td>
                <td>
                  <div className="strong">{t.has(`logs.alertTypes.${a.alertType}`) ? t(`logs.alertTypes.${a.alertType}`) : a.alertType}</div>
                  {a.details && <div className="muted small mono">{Object.entries(a.details).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>}
                </td>
                <td className="small">
                  <div>{a.userName ?? '—'}</div>
                  <div className="muted">{a.email}</div>
                </td>
                <td>
                  <span className={`badge ${a.status === 'closed' ? 'badge--active' : 'badge--blocked'}`}>{a.status === 'closed' ? '✓' : '!'}</span>
                </td>
                {canSecurity && (
                  <td>
                    {a.status !== 'closed' && (
                      <button type="button" className="btn btn-small" onClick={() => void close(a)}>
                        {t('logs.closeAlert')}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

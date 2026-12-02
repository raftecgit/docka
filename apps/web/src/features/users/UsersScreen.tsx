'use client';

import { useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  LOCALES,
  USER_FILTERS,
  USER_TYPES,
  type Facility,
  type HistoryEntry,
  type RoleSummary,
  type InviteResult,
  type TemporaryPassword,
  type UserCreated,
  type UserDetail,
  type UserFilter,
  type UserPage,
  type UserRoleInput,
  type UserType,
} from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import HistoryList from '@/components/registry/HistoryList';
import Pager from '@/components/registry/Pager';
import { confirmDiscard, errorCode, useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';

type Tab = 'data' | 'roles' | 'security' | 'history';
type Option = { id: string; name: string };
type Form = { name: string; email: string; phone: string; locale: (typeof LOCALES)[number]; userType: UserType; companyId: string; status: 'active' | 'disabled' };
type RoleRow = { roleId: string; facilityId: string; validUntil: string };

const NATIVE: Record<string, string> = { 'pt-BR': 'Português', es: 'Español', en: 'English' };
const empty = (locale: string): Form => ({
  name: '',
  email: '',
  phone: '',
  locale: (LOCALES as readonly string[]).includes(locale) ? (locale as Form['locale']) : 'pt-BR',
  userType: 'staff',
  companyId: '',
  status: 'active',
});
const toForm = (u: UserDetail): Form => ({
  name: u.name,
  email: u.email,
  phone: u.phone ?? '',
  locale: u.locale,
  userType: u.userType,
  companyId: u.companyId ?? '',
  status: u.status,
});
const toRows = (u: UserDetail): RoleRow[] => u.roles.map((r) => ({ roleId: r.roleId, facilityId: r.facilityId ?? '', validUntil: r.validUntil ?? '' }));
const rowsToApi = (rows: RoleRow[]): UserRoleInput[] =>
  rows.filter((r) => r.roleId).map((r) => ({ roleId: r.roleId, facilityId: r.facilityId || null, validUntil: r.validUntil || null }));

/** Nome do perfil: do sistema vem traduzido; o próprio do cliente, como foi escrito. */
export function useRoleName() {
  const t = useTranslations();
  return (r: { code: string; name: string; isSystem?: boolean }) => (r.isSystem !== false && t.has(`roles.${r.code}`) ? t(`roles.${r.code}`) : r.name);
}

export default function UsersScreen({ initialRoleId }: { initialRoleId?: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const fmt = useFormatter();
  const roleName = useRoleName();
  const [toast, showToast] = useToast();

  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<UserFilter>('active');
  const [roleFilter, setRoleFilter] = useState(initialRoleId ?? '');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);

  const roles = useLoader<RoleSummary[]>(() => apiRequest(locale, '/roles'), [locale]);
  const facilities = useLoader<Facility[]>(() => apiRequest(locale, '/facilities'), [locale]);
  const companies = useLoader<Option[]>(() => apiRequest(locale, '/companies/options'), [locale]);
  const list = useLoader<UserPage>(() => {
    const qs = new URLSearchParams({ q: dq, filter, page: String(page) });
    if (roleFilter) qs.set('roleId', roleFilter);
    return apiRequest(locale, `/users?${qs}`);
  }, [locale, dq, filter, roleFilter, page]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [form, setForm] = useState<Form>(empty(locale));
  const [initial, setInitial] = useState<Form>(empty(locale));
  const [rows, setRows] = useState<RoleRow[]>([]);
  const [initialRows, setInitialRows] = useState<RoleRow[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('data');
  const [temp, setTemp] = useState<{ name: string; password: string } | null>(null);
  const [sendInvite, setSendInvite] = useState(true);

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const rolesDirty = useMemo(() => JSON.stringify(rows) !== JSON.stringify(initialRows), [rows, initialRows]);
  const open = creating || selectedId !== null;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const load = (u: UserDetail) => {
    setDetail(u);
    setForm(toForm(u));
    setInitial(toForm(u));
    setRows(toRows(u));
    setInitialRows(toRows(u));
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
    setPanelError(errorCode(e));
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setErrors({});
    setPanelError(null);
    try {
      await work();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const select = async (id: string) => {
    if (id === selectedId || !confirmDiscard(dirty || rolesDirty, t('common.unsavedChanges'))) return;
    setCreating(false);
    setSelectedId(id);
    setTab('data');
    await run(async () => load(await apiRequest<UserDetail>(locale, `/users/${id}`)));
  };

  const startNew = () => {
    if (!confirmDiscard(dirty || rolesDirty, t('common.unsavedChanges'))) return;
    const f = empty(locale);
    setSelectedId(null);
    setDetail(null);
    setCreating(true);
    setSendInvite(true);
    setForm(f);
    setInitial(f);
    setRows([{ roleId: roleFilter, facilityId: '', validUntil: '' }]);
    setInitialRows([]);
    setErrors({});
    setPanelError(null);
    setTab('data');
  };

  const close = () => {
    if (!confirmDiscard(dirty || rolesDirty, t('common.unsavedChanges'))) return;
    setSelectedId(null);
    setCreating(false);
    setDetail(null);
  };

  const save = () =>
    run(async () => {
      if (creating) {
        const u = await apiRequest<UserCreated>(locale, '/users', {
          method: 'POST',
          body: { name: form.name, email: form.email, phone: form.phone, locale: form.locale, userType: form.userType, companyId: form.companyId, roles: rowsToApi(rows), sendInvite },
        });
        load(u);
        setCreating(false);
        setSelectedId(u.id);
        if (u.temporaryPassword) {
          setTemp({ name: u.name, password: u.temporaryPassword });
          showToast(t('users.created', { name: u.name }));
        } else {
          showToast(t(u.invite?.mail === 'smtp' ? 'users.invite.sent' : 'users.invite.held', { name: u.name }));
        }
      } else {
        const body: Record<string, unknown> = { name: form.name, phone: form.phone, locale: form.locale, userType: form.userType, companyId: form.companyId };
        if (!detail?.isSelf) body.status = form.status;
        const u = await apiRequest<UserDetail>(locale, `/users/${selectedId}`, { method: 'PATCH', body });
        load(u);
        showToast(t('users.saved', { name: u.name }));
      }
      void list.reload();
    });

  const saveRoles = () =>
    run(async () => {
      load(await apiRequest<UserDetail>(locale, `/users/${selectedId}/roles`, { method: 'PUT', body: { roles: rowsToApi(rows) } }));
      showToast(t('users.roles.saved'));
      void list.reload();
    });

  const action = (path: string, msg: string) =>
    run(async () => {
      load(await apiRequest<UserDetail>(locale, `/users/${selectedId}/${path}`, { method: 'POST' }));
      showToast(msg);
      void list.reload();
    });

  const resetPassword = () => {
    if (!detail || !window.confirm(t('users.security.resetConfirm', { name: detail.name }))) return;
    void run(async () => {
      const r = await apiRequest<TemporaryPassword>(locale, `/users/${selectedId}/reset-password`, { method: 'POST' });
      setTemp({ name: detail.name, password: r.temporaryPassword });
      load(await apiRequest<UserDetail>(locale, `/users/${selectedId}`));
    });
  };

  /** Reenviar convite ou mandar link de nova senha: o e-mail sai (ou fica na caixa de saída, sem SMTP). */
  const mailAction = (path: 'invite' | 'reset-link') =>
    run(async () => {
      const r = await apiRequest<InviteResult>(locale, `/users/${selectedId}/${path}`, { method: 'POST' });
      load(await apiRequest<UserDetail>(locale, `/users/${selectedId}`));
      const name = detail?.name ?? '';
      showToast(t(path === 'invite' ? (r.mail === 'smtp' ? 'users.invite.sent' : 'users.invite.held') : r.mail === 'smtp' ? 'users.resetLink.sent' : 'users.resetLink.held', { name }));
    });

  const data = list.data;
  const date = (iso: string | null) => (iso ? fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' }) : '—');

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{`${t('nav.registry')} › ${t('catalog.groups.access')}`}</div>
          <h1>{t('users.title')}</h1>
          <p className="muted">{t('users.subtitle')}</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={startNew}>
          + {t('users.new')}
        </button>
      </div>

      <div className={open ? 'split split--open' : 'split'}>
        <div className="card">
          <div className="toolbar">
            <input type="search" className="input input-search" placeholder={t('users.searchPlaceholder')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            <label className="inline-field">
              <span>{t('users.roleFilter')}</span>
              <select className="input" value={roleFilter} onChange={(e) => { setRoleFilter(e.target.value); setPage(1); }}>
                <option value="">{t('common.all')}</option>
                {roles.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {roleName(r)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="tabs" role="tablist">
            {USER_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                role="tab"
                aria-selected={filter === f}
                className={`tab${filter === f ? ' tab--active' : ''}${f === 'locked' && (data?.counts.locked ?? 0) > 0 ? ' tab--attention' : ''}`}
                onClick={() => { setFilter(f); setPage(1); }}
              >
                {t(`users.filters.${f}`)}
                <span className="count">{data ? data.counts[f] : '–'}</span>
              </button>
            ))}
          </div>
          {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
          <table className="table" aria-busy={list.loading}>
            <thead>
              <tr>
                <th>{t('users.columns.user')}</th>
                <th>{t('users.columns.roles')}</th>
                <th>{t('users.columns.lastLogin')}</th>
                <th>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((u) => (
                <tr key={u.id} className={u.id === selectedId ? 'row row--selected' : 'row'} tabIndex={0} onClick={() => void select(u.id)} onKeyDown={(e) => e.key === 'Enter' && void select(u.id)}>
                  <td>
                    <div className="strong">{u.name}</div>
                    <div className="muted small">{u.email}</div>
                    {u.userType !== 'staff' && <div className="small">{t(`users.types.${u.userType}`)}{u.companyName && ` · ${u.companyName}`}</div>}
                  </td>
                  <td className="small">
                    {u.roles.length === 0 && <span className="warn-text">{t('users.roles.none')}</span>}
                    {u.roles.map((r, i) => (
                      <div key={i}>
                        {t.has(`roles.${r.roleCode}`) ? t(`roles.${r.roleCode}`) : r.roleName}
                        <span className="muted"> · {r.facility ?? t('users.allFacilities')}</span>
                      </div>
                    ))}
                  </td>
                  <td className="small nowrap">{u.lastLoginAt ? date(u.lastLoginAt) : <span className="muted">{t('users.never')}</span>}</td>
                  <td>
                    <span className={`badge badge--${u.status === 'active' ? 'active' : 'suspended'}`}>{t(`users.status.${u.status}`)}</span>
                    {u.locked && <div><span className="badge badge--blocked">{t('users.badges.locked')}</span></div>}
                    {u.mustChangePassword && u.status === 'active' && <div><span className="badge badge--pending">{t('users.badges.firstAccess')}</span></div>}
                  </td>
                </tr>
              ))}
              {data?.items.length === 0 && (
                <tr>
                  <td colSpan={4} className="empty">
                    {t('common.noResults')}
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
                  {creating ? t('users.new') : form.name || t('companies.unnamed')}
                  {detail?.isSelf && <span className="muted small"> ({t('users.you')})</span>}
                </h2>
                {detail && !creating && <div className="muted small">{detail.email}</div>}
                {(dirty || rolesDirty) && <div className="editing">{t('companies.editing')}</div>}
              </div>
              <button type="button" className="btn btn-ghost" onClick={close} aria-label={t('common.close')}>
                ✕
              </button>
            </div>
            <div className="tabs" role="tablist">
              {(creating ? (['data'] as Tab[]) : (['data', 'roles', 'security', 'history'] as Tab[])).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tab tab--active' : 'tab'} onClick={() => setTab(k)}>
                  {t(`users.tabs.${k}`)}
                  {k === 'roles' && detail && <span className={`count${detail.roles.length ? '' : ' count--warn'}`}>{detail.roles.length}</span>}
                  {k === 'security' && detail?.locked && <span className="count count--warn">!</span>}
                </button>
              ))}
            </div>
            {panelError && <div className="alert alert-error">{tr(panelError)}</div>}

            {tab === 'data' && (
              <>
                <div className="form-grid">
                  <Field label={t('users.fields.name')} required wide error={errors.name}>
                    <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} />
                  </Field>
                  <Field label={t('users.fields.email')} required wide error={errors.email} hint={creating ? undefined : t('users.emailLocked')}>
                    <input className="input" type="email" value={form.email} disabled={!creating} onChange={(e) => set('email', e.target.value)} />
                  </Field>
                  <Field label={t('users.fields.phone')} error={errors.phone}>
                    <input className="input" type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
                  </Field>
                  <Field label={t('users.fields.locale')}>
                    <select className="input" value={form.locale} onChange={(e) => set('locale', e.target.value as Form['locale'])}>
                      {LOCALES.map((l) => (
                        <option key={l} value={l}>
                          {NATIVE[l]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t('users.fields.userType')}>
                    <select className="input" value={form.userType} onChange={(e) => set('userType', e.target.value as UserType)}>
                      {USER_TYPES.map((x) => (
                        <option key={x} value={x}>
                          {t(`users.types.${x}`)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {form.userType !== 'staff' && (
                    <Field label={t('users.fields.companyId')} required={form.userType === 'carrier'} error={errors.companyId}>
                      <select className="input" value={form.companyId} onChange={(e) => set('companyId', e.target.value)}>
                        <option value="">—</option>
                        {companies.data?.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                  {!creating && !detail?.isSelf && (
                    <label className="field field--wide switch">
                      <input type="checkbox" checked={form.status === 'active'} onChange={(e) => set('status', e.target.checked ? 'active' : 'disabled')} />
                      <span>{t('users.activeToggle')}</span>
                    </label>
                  )}
                  {creating && (
                    <fieldset className="field field--wide access-choice">
                      <legend>{t('users.invite.how')}</legend>
                      <label className="check">
                        <input type="radio" name="access" checked={sendInvite} onChange={() => setSendInvite(true)} />
                        <span>
                          <strong>{t('users.invite.byEmail')}</strong>
                          <small className="muted">{t('users.invite.byEmailHint')}</small>
                        </span>
                      </label>
                      <label className="check">
                        <input type="radio" name="access" checked={!sendInvite} onChange={() => setSendInvite(false)} />
                        <span>
                          <strong>{t('users.invite.temp')}</strong>
                          <small className="muted">{t('users.invite.tempHint')}</small>
                        </span>
                      </label>
                    </fieldset>
                  )}
                  {creating && (
                    <div className="field field--wide">
                      <h3 className="section-title">{t('users.tabs.roles')}</h3>
                      <RolesEditor rows={rows} setRows={setRows} roles={roles.data ?? []} facilities={facilities.data ?? []} error={errors.roles} />
                    </div>
                  )}
                </div>
                <div className="panel__foot">
                  <button type="button" className="btn" disabled={!dirty || busy} onClick={() => { setForm(initial); setErrors({}); setPanelError(null); }}>
                    {t('common.discard')}
                  </button>
                  <button type="button" className="btn btn-primary" disabled={(!dirty && !creating) || busy} onClick={() => void save()}>
                    {busy ? t('common.loading') : t('common.save')}
                  </button>
                </div>
              </>
            )}

            {tab === 'roles' && detail && (
              <>
                <div className="pad">
                  {detail.isSelf ? (
                    <div className="note note--warn">{t('users.roles.ownWarning')}</div>
                  ) : (
                    <RolesEditor rows={rows} setRows={setRows} roles={roles.data ?? []} facilities={facilities.data ?? []} error={errors.roles} />
                  )}
                  {detail.isSelf && (
                    <ul className="plain-list">
                      {detail.roles.map((r) => (
                        <li key={r.id}>
                          {roleName({ code: r.roleCode, name: r.roleName, isSystem: r.isSystem })} · {r.facilityCode ?? t('users.allFacilities')}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {!detail.isSelf && (
                  <div className="panel__foot">
                    <button type="button" className="btn" disabled={!rolesDirty || busy} onClick={() => setRows(initialRows)}>
                      {t('common.discard')}
                    </button>
                    <button type="button" className="btn btn-primary" disabled={!rolesDirty || busy} onClick={() => void saveRoles()}>
                      {t('users.roles.save')}
                    </button>
                  </div>
                )}
              </>
            )}

            {tab === 'security' && detail && (
              <div className="pad stack">
                <dl className="facts">
                  <dt>{t('users.security.lastLogin')}</dt>
                  <dd>{detail.lastLoginAt ? `${date(detail.lastLoginAt)}${detail.lastLoginIp ? ` · ${detail.lastLoginIp}` : ''}` : t('users.never')}</dd>
                  <dt>{t('users.security.passwordChanged')}</dt>
                  <dd>
                    {date(detail.passwordChangedAt)}
                    {detail.mustChangePassword && <span className="badge badge--pending">{t('users.badges.firstAccess')}</span>}
                  </dd>
                  <dt>{t('logs.tabs.sessions')}</dt>
                  <dd>{t('users.security.sessions', { count: detail.activeSessions })}</dd>
                </dl>
                {detail.invitedByName && <p className="muted small">{t('users.security.createdBy', { name: detail.invitedByName, date: date(detail.createdAt) })}</p>}
                {detail.inviteExpiresAt && (
                  <div className="note">{t('users.invite.pending', { date: date(detail.inviteExpiresAt) })}</div>
                )}
                {detail.locked && detail.lockedUntil && (
                  <div className="note note--bad">
                    {t('users.security.lockedUntil', { time: fmt.dateTime(new Date(detail.lockedUntil), { timeStyle: 'short' }) })}
                    <div>
                      <button type="button" className="btn btn-small" disabled={busy} onClick={() => void action('unlock', t('users.security.unlocked'))}>
                        {t('users.security.unlock')}
                      </button>
                    </div>
                  </div>
                )}
                {!detail.isSelf && (
                  <div className="button-row">
                    {!detail.lastLoginAt && (
                      <button type="button" className="btn" disabled={busy || detail.status !== 'active'} onClick={() => void mailAction('invite')}>
                        ✉ {t('users.invite.resend')}
                      </button>
                    )}
                    <button type="button" className="btn" disabled={busy || detail.status !== 'active'} onClick={() => void mailAction('reset-link')}>
                      ✉ {t('users.resetLink.button')}
                    </button>
                    <button type="button" className="btn" disabled={busy || detail.status !== 'active'} onClick={resetPassword}>
                      🔑 {t('users.security.resetPassword')}
                    </button>
                    <button type="button" className="btn btn-danger" disabled={busy || detail.activeSessions === 0} onClick={() => void action('revoke-sessions', t('users.security.revoked'))}>
                      {t('users.security.revoke')}
                    </button>
                  </div>
                )}
                {detail.isSelf && <p className="muted small">{t('users.useMyPassword')}</p>}
              </div>
            )}

            {tab === 'history' && detail && <UserHistory id={detail.id} roles={roles.data ?? []} facilities={facilities.data ?? []} companies={companies.data ?? []} />}
          </aside>
        ) : (
          <aside className="card panel panel--hint">
            <p className="muted">{t('users.selectHint')}</p>
          </aside>
        )}
      </div>

      {temp && <TempPasswordDialog name={temp.name} password={temp.password} onClose={() => setTemp(null)} />}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

function Field({ label, required, wide, error, hint, children }: { label: string; required?: boolean; wide?: boolean; error?: string; hint?: string; children: React.ReactNode }) {
  const tr = useTr();
  return (
    <label className={`field${wide ? ' field--wide' : ''}${error ? ' field--error' : ''}`}>
      <span>
        {label}
        {required && <b className="req"> *</b>}
      </span>
      {children}
      {error ? <small className="field__error">{tr(error)}</small> : hint && <small className="muted">{hint}</small>}
    </label>
  );
}

/** Linhas perfil + instalação + validade. */
function RolesEditor({ rows, setRows, roles, facilities, error }: { rows: RoleRow[]; setRows: (r: RoleRow[]) => void; roles: RoleSummary[]; facilities: Facility[]; error?: string }) {
  const t = useTranslations();
  const tr = useTr();
  const roleName = useRoleName();
  const update = (i: number, patch: Partial<RoleRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const system = roles.filter((r) => r.isSystem);
  const custom = roles.filter((r) => !r.isSystem);
  return (
    <div className="roles-editor">
      {rows.length === 0 && <p className="note note--warn">{t('users.roles.none')}</p>}
      {rows.map((r, i) => (
        <div key={i} className="roles-editor__row">
          <select className="input" value={r.roleId} onChange={(e) => update(i, { roleId: e.target.value })} aria-label={t('users.fields.roleId')}>
            <option value="">—</option>
            <optgroup label={t('rolesScreen.system')}>
              {system.map((x) => (
                <option key={x.id} value={x.id}>
                  {roleName(x)}
                </option>
              ))}
            </optgroup>
            {custom.length > 0 && (
              <optgroup label={t('rolesScreen.custom')}>
                {custom.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <select className="input" value={r.facilityId} onChange={(e) => update(i, { facilityId: e.target.value })} aria-label={t('users.roles.facility')}>
            <option value="">{t('users.roles.allFacilities')}</option>
            {facilities.filter((f) => f.active || f.id === r.facilityId).map((f) => (
              <option key={f.id} value={f.id}>
                {f.code} · {f.name}
              </option>
            ))}
          </select>
          <input className="input" type="date" value={r.validUntil} title={t('users.roles.validUntil')} aria-label={t('users.roles.validUntil')} onChange={(e) => update(i, { validUntil: e.target.value })} />
          <button type="button" className="btn btn-ghost" aria-label={t('common.remove')} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
            ✕
          </button>
        </div>
      ))}
      <button type="button" className="btn btn-small" onClick={() => setRows([...rows, { roleId: '', facilityId: '', validUntil: '' }])}>
        + {t('users.roles.add')}
      </button>
      {error && <small className="field__error">{tr(error)}</small>}
    </div>
  );
}

function TempPasswordDialog({ name, password, onClose }: { name: string; password: string; onClose: () => void }) {
  const t = useTranslations('users.temp');
  const [copied, setCopied] = useState(false);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="temp-title">
      <div className="modal">
        <h2 id="temp-title">🔑 {t('title', { name })}</h2>
        <p className="muted">{t('text')}</p>
        <div className="temp-password">
          <code>{password}</code>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void navigator.clipboard?.writeText(password);
              setCopied(true);
            }}
          >
            {copied ? t('copied') : t('copy')}
          </button>
        </div>
        <div className="modal__foot">
          <button type="button" className="btn btn-primary" onClick={onClose} autoFocus>
            {t('done')}
          </button>
        </div>
      </div>
    </div>
  );
}

function UserHistory({ id, roles, facilities, companies }: { id: string; roles: RoleSummary[]; facilities: Facility[]; companies: Option[] }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const roleName = useRoleName();
  return (
    <HistoryList
      load={() => apiRequest<HistoryEntry[]>(locale, `/users/${id}/history`)}
      entityLabel={(e) => (e === 'role' ? t('users.tabs.roles') : null)}
      fieldLabel={(f) => (t.has(`users.fields.${f}`) ? t(`users.fields.${f}`) : f)}
      formatValue={(f, v) => {
        const s = String(v);
        if (typeof v === 'boolean') return t(v ? 'common.yes' : 'common.no');
        if (f === 'roleId') {
          const r = roles.find((x) => x.id === s);
          return r ? roleName(r) : '…';
        }
        if (f === 'facilityId') return facilities.find((x) => x.id === s)?.code ?? '…';
        if (f === 'companyId') return companies.find((x) => x.id === s)?.name ?? '…';
        if (f === 'status' && t.has(`users.status.${s}`)) return t(`users.status.${s}`);
        if (f === 'userType' && t.has(`users.types.${s}`)) return t(`users.types.${s}`);
        if (f === 'locale') return NATIVE[s] ?? s;
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmt.dateTime(new Date(`${s}T12:00:00`), { dateStyle: 'short' });
        return s;
      }}
    />
  );
}

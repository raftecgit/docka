'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { CARRIER_ROLES, LOCALES, type CarrierRole, type InviteResult, type PortalUser, type PortalUsers } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, useLoader, useTr } from '@/components/registry/hooks';
import { errText } from '../operations/useFacilityDay';

const NATIVE: Record<string, string> = { 'pt-BR': 'Português', es: 'Español', en: 'English' };
const BADGE: Record<PortalUser['status'], string> = { active: 'active', invited: 'pending', disabled: 'suspended' };

/**
 * Equipe da transportadora no portal: a gestora convida colegas por e-mail (gestor ou operador)
 * e desativa quem saiu da empresa. Só a própria empresa; nunca mais acesso do que ela tem.
 */
export default function PortalUsersCard({ onToast }: { onToast: (msg: string) => void }) {
  const t = useTranslations('portal.users');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const users = useLoader<PortalUsers>(() => apiRequest(locale, '/portal/users'), [locale]);
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const date = (iso: string | null) => (iso ? fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const roleLabel = (r: CarrierRole | null) => (r ? tAll(`roles.${r}`) : '—');
  const mailToast = (r: InviteResult, name: string) => onToast(t(r.mail === 'smtp' ? 'inviteSent' : 'inviteHeld', { name }));

  const act = async (u: PortalUser, what: 'disable' | 'enable' | 'invite') => {
    if (what === 'disable' && !window.confirm(t('disableConfirm', { name: u.name }))) return;
    setBusy(u.id);
    try {
      const r = await apiRequest<PortalUser | InviteResult>(locale, `/portal/users/${u.id}/${what}`, { method: 'POST' });
      if (what === 'invite') mailToast(r as InviteResult, u.name);
      else onToast(t(what === 'disable' ? 'disabled' : 'enabled', { name: u.name }));
      await users.reload();
    } catch (e) {
      onToast(errText(e, tr));
    } finally {
      setBusy(null);
    }
  };

  const items = users.data?.items ?? [];
  return (
    <div className="card dash-card" id="equipe">
      <div className="dash-card__head">
        <div>
          <strong>{t('title')}</strong>
          <div className="muted small">{t('hint')}</div>
        </div>
        <button type="button" className="btn btn-small btn-primary" onClick={() => setInviting(true)}>
          + {t('invite')}
        </button>
      </div>
      {users.error && <div className="alert alert-error">{tr(users.error)}</div>}
      {items.length === 0 ? (
        <p className="muted pad">{users.loading ? tAll('common.loading') : t('empty')}</p>
      ) : (
        <div className="table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('columns.user')}</th>
                <th>{t('columns.role')}</th>
                <th>{t('columns.lastLogin')}</th>
                <th>{tAll('common.status')}</th>
                <th>
                  <span className="sr-only">{tAll('common.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((u) => (
                <tr key={u.id}>
                  <td>
                    <div className="strong">
                      {u.name}
                      {u.isSelf && <span className="muted small"> ({tAll('users.you')})</span>}
                    </div>
                    <div className="muted small">{u.email}</div>
                  </td>
                  <td className="small">{roleLabel(u.role)}</td>
                  <td className="small nowrap">{u.lastLoginAt ? date(u.lastLoginAt) : <span className="muted">{tAll('users.never')}</span>}</td>
                  <td>
                    <span className={`badge badge--${BADGE[u.status]}`}>{t(`status.${u.status}`)}</span>
                    {u.status === 'invited' && (
                      <div className="muted small">{u.inviteExpiresAt ? t('inviteUntil', { date: date(u.inviteExpiresAt) }) : t('inviteExpired')}</div>
                    )}
                  </td>
                  <td className="nowrap">
                    {!u.isSelf && u.status === 'invited' && (
                      <button type="button" className="btn btn-small" disabled={busy === u.id} onClick={() => void act(u, 'invite')}>
                        {t('resend')}
                      </button>
                    )}{' '}
                    {!u.isSelf && u.status !== 'disabled' && (
                      <button type="button" className="btn btn-small btn-ghost" disabled={busy === u.id} onClick={() => void act(u, 'disable')}>
                        {t('disable')}
                      </button>
                    )}
                    {u.status === 'disabled' && (
                      <button type="button" className="btn btn-small" disabled={busy === u.id} onClick={() => void act(u, 'enable')}>
                        {t('enable')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {inviting && (
        <InviteDrawer
          onClose={() => setInviting(false)}
          onSaved={async (u) => {
            setInviting(false);
            onToast(t('invited', { name: u.name, email: u.email }));
            await users.reload();
          }}
        />
      )}
    </div>
  );
}

function InviteDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: (u: PortalUser) => Promise<void> }) {
  const t = useTranslations('portal.users');
  const tAll = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const [f, setF] = useState({ name: '', email: '', phone: '', locale: (LOCALES as readonly string[]).includes(locale) ? locale : 'pt-BR', role: 'carrier_user' as CarrierRole });
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => {
    setDirty(true);
    setF((x) => ({ ...x, [k]: v }));
  };
  const err = (k: string) => errors[k] && <small className="field__error">{tr(errors[k])}</small>;
  const cls = (k: string) => `input${errors[k] ? ' input--error' : ''}`;
  const close = () => confirmDiscard(dirty, tAll('common.unsavedChanges')) && onClose();
  const save = async () => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      await onSaved(await apiRequest<PortalUser>(locale, '/portal/users', { method: 'POST', body: f }));
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(errText(e, tr));
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside className="drawer" aria-label={t('drawerTitle')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{t('drawerTitle')}</h2>
          <div className="muted small">{t('drawerHint')}</div>
        </div>
        <button type="button" className="btn btn-ghost" aria-label={tAll('common.close')} onClick={close}>
          ✕
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <fieldset className="drawer__body pad stack" disabled={busy}>
        <div className="form-grid form-grid--flush">
          <label className="field field--wide">
            <span>
              {tAll('users.fields.name')}
              <b className="req"> *</b>
            </span>
            <input className={cls('name')} name="name" value={f.name} maxLength={120} onChange={(e) => set('name', e.target.value)} />
            {err('name')}
          </label>
          <label className="field field--wide">
            <span>
              {tAll('users.fields.email')}
              <b className="req"> *</b>
            </span>
            <input className={cls('email')} name="email" type="email" value={f.email} maxLength={160} onChange={(e) => set('email', e.target.value)} />
            {err('email')}
          </label>
          <label className="field">
            <span>{tAll('users.fields.phone')}</span>
            <input className={cls('phone')} name="phone" type="tel" value={f.phone} maxLength={30} onChange={(e) => set('phone', e.target.value)} />
            {err('phone')}
          </label>
          <label className="field">
            <span>{tAll('users.fields.locale')}</span>
            <select className="input" name="locale" value={f.locale} onChange={(e) => set('locale', e.target.value)}>
              {LOCALES.map((l) => (
                <option key={l} value={l}>
                  {NATIVE[l]}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="field field--wide access-choice">
            <legend>{t('role')}</legend>
            {CARRIER_ROLES.map((r) => (
              <label key={r} className="check">
                <input type="radio" name="role" checked={f.role === r} onChange={() => set('role', r)} />
                <span>
                  <strong>{tAll(`roles.${r}`)}</strong>
                  <small className="muted">{t(`roleHints.${r}`)}</small>
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        <p className="small muted">{t('drawerNote')}</p>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void save()}>
            {busy ? tAll('common.loading') : t('send')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {tAll('common.cancel')}
          </button>
        </div>
      </fieldset>
    </aside>
  );
}

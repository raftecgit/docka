'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { LOW_RISK_PERMISSIONS, PERMISSION_MODULES, type Permission, type RoleSummary } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { confirmDiscard, errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { useRoleName } from '@/features/users/UsersScreen';

type Draft = { name: string; description: string; permissions: string[] };

/**
 * Perfis e permissões: lista à esquerda (do sistema e próprios), matriz de permissões por módulo à direita.
 * `myPermissions`: o que a pessoa logada tem — ela só consegue marcar essas (o resto aparece travado).
 */
export default function RolesScreen({ myPermissions }: { myPermissions: string[] }) {
  const t = useTranslations();
  const locale = useLocale();
  const tr = useTr();
  const roleName = useRoleName();
  const [toast, showToast] = useToast();
  const roles = useLoader<RoleSummary[]>(() => apiRequest(locale, '/roles'), [locale]);
  const catalog = useLoader<Permission[]>(() => apiRequest(locale, '/roles/permissions'), [locale]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<Draft>({ name: '', description: '', permissions: [] });
  const [initial, setInitial] = useState<Draft>({ name: '', description: '', permissions: [] });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selected = roles.data?.find((r) => r.id === selectedId) ?? null;
  const readOnly = !creating && (selected?.isSystem ?? true);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const modules = useMemo(() => {
    const by = new Map<string, string[]>();
    for (const p of catalog.data ?? []) by.set(p.module, [...(by.get(p.module) ?? []), p.code]);
    return [...by.entries()].sort((a, b) => PERMISSION_MODULES.indexOf(a[0] as never) - PERMISSION_MODULES.indexOf(b[0] as never));
  }, [catalog.data]);
  const canGrant = (code: string) => myPermissions.includes(code) || LOW_RISK_PERMISSIONS.includes(code);

  const open = (r: RoleSummary) => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    const d = { name: r.name, description: r.description ?? '', permissions: [...r.permissions] };
    setCreating(false);
    setSelectedId(r.id);
    setDraft(d);
    setInitial(d);
    setErrors({});
    setError(null);
  };

  const startCopy = (from?: RoleSummary) => {
    if (!confirmDiscard(dirty, t('common.unsavedChanges'))) return;
    const d = from
      ? {
          name: t('rolesScreen.copyName', { name: roleName(from) }),
          description: from.isSystem && t.has(`roles.descriptions.${from.code}`) ? t(`roles.descriptions.${from.code}`) : from.description ?? '',
          // só leva o que a pessoa pode conceder
          permissions: from.permissions.filter(canGrant),
        }
      : { name: '', description: '', permissions: [] };
    setCreating(true);
    setSelectedId(null);
    setDraft(d);
    setInitial({ name: '', description: '', permissions: [] });
    setErrors({});
    setError(null);
  };

  const toggle = (code: string) =>
    setDraft((d) => ({ ...d, permissions: d.permissions.includes(code) ? d.permissions.filter((p) => p !== code) : [...d.permissions, code] }));
  const toggleModule = (codes: string[], on: boolean) =>
    setDraft((d) => ({
      ...d,
      permissions: on ? [...new Set([...d.permissions, ...codes.filter(canGrant)])] : d.permissions.filter((p) => !codes.includes(p)),
    }));

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      await work();
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) setErrors(e.error.fields);
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const body = { name: draft.name, description: draft.description, permissions: draft.permissions };
      const r = creating
        ? await apiRequest<RoleSummary>(locale, '/roles', { method: 'POST', body })
        : await apiRequest<RoleSummary>(locale, `/roles/${selectedId}`, { method: 'PATCH', body });
      await roles.reload();
      const d = { name: r.name, description: r.description ?? '', permissions: r.permissions };
      setCreating(false);
      setSelectedId(r.id);
      setDraft(d);
      setInitial(d);
      showToast(t(creating ? 'rolesScreen.created' : 'rolesScreen.saved'));
    });

  const remove = () => {
    if (!selected || !window.confirm(t('rolesScreen.deleteConfirm', { name: selected.name }))) return;
    void run(async () => {
      await apiRequest(locale, `/roles/${selected.id}`, { method: 'DELETE' });
      setSelectedId(null);
      await roles.reload();
      showToast(t('rolesScreen.deleted'));
    });
  };

  const system = roles.data?.filter((r) => r.isSystem) ?? [];
  const custom = roles.data?.filter((r) => !r.isSystem) ?? [];
  const total = catalog.data?.length ?? 0;
  const show = creating || selected;

  const RoleItem = ({ r }: { r: RoleSummary }) => (
    <li>
      <button type="button" className={`role-item${r.id === selectedId ? ' role-item--on' : ''}`} onClick={() => open(r)}>
        <span className="strong">{roleName(r)}</span>
        <span className="muted small">
          {t('rolesScreen.users', { count: r.userCount })} · {r.permissions.length}/{total}
        </span>
      </button>
    </li>
  );

  return (
    <section className="content">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{`${t('nav.registry')} › ${t('catalog.groups.access')}`}</div>
          <h1>{t('rolesScreen.title')}</h1>
          <p className="muted">{t('rolesScreen.subtitle')}</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => startCopy()}>
          + {t('rolesScreen.new')}
        </button>
      </div>

      <div className="roles-layout">
        <nav className="card role-list" aria-label={t('rolesScreen.title')}>
          <div className="role-list__title">{t('rolesScreen.system')}</div>
          <ul>
            {system.map((r) => (
              <RoleItem key={r.id} r={r} />
            ))}
          </ul>
          <div className="role-list__title">{t('rolesScreen.custom')}</div>
          {custom.length === 0 && <p className="muted small pad">{t('rolesScreen.noCustom')}</p>}
          <ul>
            {custom.map((r) => (
              <RoleItem key={r.id} r={r} />
            ))}
          </ul>
        </nav>

        <div className="card role-detail">
          {!show && <p className="muted pad">{t('rolesScreen.readOnly')}</p>}
          {show && (
            <>
              <div className="role-detail__head">
                {readOnly && selected ? (
                  <div>
                    <h2>
                      {roleName(selected)} <span className="badge badge--suspended">{t('registry.systemRole')}</span>
                    </h2>
                    <p className="muted">{t.has(`roles.descriptions.${selected.code}`) ? t(`roles.descriptions.${selected.code}`) : selected.description}</p>
                  </div>
                ) : (
                  <div className="form-grid form-grid--flush">
                    <label className="field">
                      <span>
                        {t('rolesScreen.name')}
                        <b className="req"> *</b>
                      </span>
                      <input className={`input${errors.name ? ' input--error' : ''}`} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                      {errors.name && <small className="field__error">{tr(errors.name)}</small>}
                    </label>
                    <label className="field">
                      <span>{t('rolesScreen.description')}</span>
                      <input className="input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                    </label>
                  </div>
                )}
                <div className="role-detail__actions">
                  {selected && (
                    <a className="btn btn-small" href={`/${locale}/cadastros/usuarios?perfil=${selected.id}`}>
                      {t('rolesScreen.seeUsers')} ({selected.userCount})
                    </a>
                  )}
                  {selected && (
                    <button type="button" className="btn btn-small" onClick={() => startCopy(selected)}>
                      ⧉ {t('rolesScreen.copy')}
                    </button>
                  )}
                  {selected && !selected.isSystem && (
                    <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={remove}>
                      {t('rolesScreen.delete')}
                    </button>
                  )}
                </div>
              </div>

              {readOnly && <div className="note">{t('rolesScreen.readOnly')}</div>}
              {error && <div className="alert alert-error">{tr(error)}</div>}

              <div className="perm-summary muted small">
                {t('rolesScreen.permissions')}: {t('rolesScreen.selected', { count: draft.permissions.length, total })}
              </div>
              <div className="perm-grid">
                {modules.map(([mod, codes]) => {
                  const on = codes.filter((c) => draft.permissions.includes(c)).length;
                  return (
                    <fieldset key={mod} className="perm-module" disabled={readOnly}>
                      <legend>
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={on === codes.length}
                            ref={(el) => {
                              if (el) el.indeterminate = on > 0 && on < codes.length;
                            }}
                            onChange={(e) => toggleModule(codes, e.target.checked)}
                          />
                          <span className="strong">{t.has(`modules.${mod}`) ? t(`modules.${mod}`) : mod}</span>
                        </label>
                      </legend>
                      {codes.map((c) => {
                        const allowed = canGrant(c) || draft.permissions.includes(c);
                        return (
                          <label key={c} className={`check perm${allowed ? '' : ' perm--locked'}`} title={allowed ? c : t('rolesScreen.notYours')}>
                            <input type="checkbox" checked={draft.permissions.includes(c)} disabled={!allowed} onChange={() => toggle(c)} />
                            <span>{t.has(`permissions.${c}`) ? t(`permissions.${c}`) : c}</span>
                          </label>
                        );
                      })}
                    </fieldset>
                  );
                })}
              </div>

              {!readOnly && (
                <div className="panel__foot">
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || (!dirty && !creating)}
                    onClick={() => {
                      if (creating) {
                        setCreating(false);
                        setSelectedId(null);
                      } else setDraft(initial);
                    }}
                  >
                    {creating ? t('common.cancel') : t('common.discard')}
                  </button>
                  <button type="button" className="btn btn-primary" disabled={busy || !draft.name.trim() || (!dirty && !creating)} onClick={() => void save()}>
                    {busy ? t('common.loading') : t('common.save')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

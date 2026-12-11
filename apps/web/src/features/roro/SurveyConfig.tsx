'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DAMAGE_CODE_KINDS, INSPECTION_MOMENTS, ITEM_TYPES, labelOf, type DamageCode, type DamageCodeKind, type InspectionMoment, type InspectionTemplate, type ItemType, type TemplateItem } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import { Field, useApiErrors } from './ui';

/** Supervisor: modelos de vistoria por montadora/momento e códigos de avaria (AIAG/ECG). */
export default function SurveyConfig({ onToast }: { onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const [tab, setTab] = useState<'templates' | 'codes'>('templates');
  return (
    <div className="roro-config">
      <div className="roro-chips" role="tablist">
        {(['templates', 'codes'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`roro-toggle${tab === k ? ' roro-toggle--on' : ''}`} onClick={() => setTab(k)}>
            {t(`survey.configTabs.${k}`)}
          </button>
        ))}
      </div>
      {tab === 'templates' ? <Templates onToast={onToast} /> : <Codes onToast={onToast} />}
    </div>
  );
}

interface Draft {
  id: string | null;
  name: string;
  make: string;
  moments: InspectionMoment[];
  autoHold: boolean;
  active: boolean;
  items: (TemplateItem & { optionsText?: string; showIfText?: string })[];
}

function Templates({ onToast }: { onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const list = useLoader<InspectionTemplate[]>(() => apiRequest(locale, '/roro/survey/templates'), [locale]);
  const [d, setD] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const edit = (x: InspectionTemplate, copy: boolean) =>
    setD({
      id: copy ? null : x.id,
      name: copy ? `${x.name} (${t('survey.copy')})` : x.name,
      make: x.make ?? '',
      moments: x.moments,
      autoHold: x.autoHold,
      active: x.active,
      items: x.items.map((i) => ({
        ...i,
        label: labelOf(i.label, locale),
        options: i.options?.map((o) => ({ value: o.value, label: labelOf(o.label, locale) })),
        optionsText: i.options?.map((o) => `${o.value}=${labelOf(o.label, locale)}`).join('\n'),
        showIfText: i.showIf ? `${i.showIf.key}=${i.showIf.in.join(',')}` : '',
      })),
    });
  const setItem = (n: number, patch: Partial<Draft['items'][number]>) => setD((x) => x && { ...x, items: x.items.map((i, k) => (k === n ? { ...i, ...patch } : i)) });
  const move = (n: number, dir: -1 | 1) =>
    setD((x) => {
      if (!x || n + dir < 0 || n + dir >= x.items.length) return x;
      const items = [...x.items];
      [items[n], items[n + dir]] = [items[n + dir], items[n]];
      return { ...x, items };
    });
  const save = async () => {
    if (!d) return;
    setBusy(true);
    err.clear();
    try {
      const items: TemplateItem[] = d.items.map(({ optionsText, showIfText, ...i }) => {
        const out: TemplateItem = { key: i.key.trim(), type: i.type, label: String(i.label), required: i.required !== false };
        if (i.type === 'choice')
          out.options = (optionsText ?? '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => {
              const [v, ...rest] = l.split('=');
              return { value: v.trim(), label: (rest.join('=') || v).trim() };
            });
        if (i.type === 'number' || i.type === 'count') {
          if (i.min != null && !Number.isNaN(Number(i.min))) out.min = Number(i.min);
          if (i.max != null && !Number.isNaN(Number(i.max))) out.max = Number(i.max);
          if (i.unit) out.unit = i.unit;
        }
        const si = (showIfText ?? '').trim();
        if (si) {
          const [k, vals] = si.split('=');
          out.showIf = { key: k.trim(), in: (vals ?? '').split(',').map((v) => v.trim()).filter(Boolean) };
        }
        return out;
      });
      const body = { name: d.name, make: d.make || null, moments: d.moments, autoHold: d.autoHold, active: d.active, items };
      await apiRequest(locale, d.id ? `/roro/survey/templates/${d.id}` : '/roro/survey/templates', { method: d.id ? 'PUT' : 'POST', body });
      onToast(t('toast.templateSaved', { name: d.name }));
      setD(null);
      void list.reload();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  if (!d)
    return (
      <>
        {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
        <table className="table table--compact">
          <tbody>
            {list.data?.map((x) => (
              <tr key={x.id}>
                <td>
                  <b>{x.name}</b> {x.system && <span className="tag">{t('survey.systemTemplate')}</span>} {!x.active && <span className="badge badge--suspended">{t('survey.inactive')}</span>}
                  <div className="muted small">
                    {x.make ?? t('survey.anyMake')} · {x.moments.length ? x.moments.map((m) => t(`survey.moments.${m}`)).join(', ') : t('survey.anyMoment')} ·{' '}
                    {t('survey.itemsN', { n: x.items.length })}
                  </div>
                </td>
                <td className="roro-row-actions">
                  {!x.system && (
                    <button type="button" className="btn btn-small" onClick={() => edit(x, false)}>
                      {t('actions.edit')}
                    </button>
                  )}
                  <button type="button" className="btn btn-small" onClick={() => edit(x, true)}>
                    {t('survey.copyAction')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    );
  return (
    <div className="roro-tpl">
      <div className="form-grid form-grid--flush">
        <Field label={t('survey.templateName')} error={err.fields.name}>
          <input className="input" maxLength={80} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
        </Field>
        <Field label={t('survey.make')} hint={t('survey.makeHint')}>
          <input className="input" maxLength={60} value={d.make} onChange={(e) => setD({ ...d, make: e.target.value })} />
        </Field>
      </div>
      <fieldset className="roro-moments">
        <legend className="small">{t('survey.momentsLabel')}</legend>
        {INSPECTION_MOMENTS.map((m) => (
          <label key={m} className="check">
            <input type="checkbox" checked={d.moments.includes(m)} onChange={(e) => setD({ ...d, moments: e.target.checked ? [...d.moments, m] : d.moments.filter((x) => x !== m) })} />{' '}
            {t(`survey.moments.${m}`)}
          </label>
        ))}
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={d.autoHold} onChange={(e) => setD({ ...d, autoHold: e.target.checked })} /> {t('survey.autoHold')}
      </label>
      <label className="check">
        <input type="checkbox" checked={d.active} onChange={(e) => setD({ ...d, active: e.target.checked })} /> {t('survey.active')}
      </label>
      <h3 className="section-title">{t('survey.items')}</h3>
      {d.items.map((i, n) => (
        <div key={n} className="card pad roro-tpl-item">
          <div className="form-grid form-grid--flush form-grid--3">
            <Field label={t('survey.itemKey')}>
              <input className="input mono" maxLength={30} value={i.key} onChange={(e) => setItem(n, { key: e.target.value.toLowerCase() })} />
            </Field>
            <Field label={t('survey.itemType')}>
              <select className="input" value={i.type} onChange={(e) => setItem(n, { type: e.target.value as ItemType })}>
                {ITEM_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {t(`survey.itemTypes.${k}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('survey.itemLabel')}>
              <input className="input" maxLength={120} value={String(i.label)} onChange={(e) => setItem(n, { label: e.target.value })} />
            </Field>
            {i.type === 'choice' && (
              <Field label={t('survey.itemOptions')} hint={t('survey.itemOptionsHint')} wide>
                <textarea className="input" rows={3} value={i.optionsText ?? ''} onChange={(e) => setItem(n, { optionsText: e.target.value })} />
              </Field>
            )}
            {(i.type === 'number' || i.type === 'count') && (
              <>
                <Field label={t('survey.itemMin')}>
                  <input className="input num" value={i.min ?? ''} onChange={(e) => setItem(n, { min: e.target.value === '' ? undefined : Number(e.target.value) })} />
                </Field>
                <Field label={t('survey.itemMax')}>
                  <input className="input num" value={i.max ?? ''} onChange={(e) => setItem(n, { max: e.target.value === '' ? undefined : Number(e.target.value) })} />
                </Field>
                <Field label={t('survey.itemUnit')}>
                  <input className="input" maxLength={10} value={i.unit ?? ''} onChange={(e) => setItem(n, { unit: e.target.value })} />
                </Field>
              </>
            )}
            <Field label={t('survey.itemShowIf')} hint={t('survey.itemShowIfHint')} wide>
              <input className="input mono" value={i.showIfText ?? ''} onChange={(e) => setItem(n, { showIfText: e.target.value })} />
            </Field>
          </div>
          <div className="roro-actions">
            <label className="check">
              <input type="checkbox" checked={i.required !== false} onChange={(e) => setItem(n, { required: e.target.checked })} /> {t('survey.itemRequired')}
            </label>
            <button type="button" className="btn btn-small" disabled={n === 0} onClick={() => move(n, -1)} aria-label={t('survey.up')}>
              ↑
            </button>
            <button type="button" className="btn btn-small" disabled={n === d.items.length - 1} onClick={() => move(n, 1)} aria-label={t('survey.down')}>
              ↓
            </button>
            <button type="button" className="btn btn-small" onClick={() => setD({ ...d, items: d.items.filter((_, k) => k !== n) })}>
              {t('remove')}
            </button>
          </div>
        </div>
      ))}
      <button type="button" className="btn" onClick={() => setD({ ...d, items: [...d.items, { key: `item_${d.items.length + 1}`, type: 'okdamage', label: '' }] })}>
        + {t('survey.addItem')}
      </button>
      {(err.general || err.fields.items) && <div className="alert alert-error">{err.fields.items ?? err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
          {t('form.save')}
        </button>
        <button type="button" className="btn" onClick={() => setD(null)}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

function Codes({ onToast }: { onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [kind, setKind] = useState<DamageCodeKind>('area');
  const codes = useLoader<DamageCode[]>(() => apiRequest(locale, '/roro/survey/codes'), [locale]);
  const [edit, setEdit] = useState<{ code: string; label: Record<string, string>; active: boolean; isNew: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const save = async (c: { code: string; label: Record<string, string>; active: boolean }) => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, '/roro/survey/codes', { method: 'POST', body: { kind, ...c } });
      onToast(t('toast.codeSaved', { code: c.code }));
      setEdit(null);
      void codes.reload();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="small muted">{t('survey.codesHint')}</p>
      <div className="roro-chips" role="tablist">
        {DAMAGE_CODE_KINDS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k} className={`roro-toggle${kind === k ? ' roro-toggle--on' : ''}`} onClick={() => (setKind(k), setEdit(null))}>
            {t(`survey.codeKinds.${k}`)}
          </button>
        ))}
        <button type="button" className="btn btn-small" onClick={() => setEdit({ code: '', label: { 'pt-BR': '', es: '', en: '' }, active: true, isNew: true })}>
          + {t('survey.addCode')}
        </button>
      </div>
      {edit && (
        <div className="card pad roro-panel">
          <div className="form-grid form-grid--flush form-grid--3">
            <Field label={t('survey.code')} error={err.fields.code}>
              <input className="input mono" maxLength={4} disabled={!edit.isNew} value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} />
            </Field>
            {(['pt-BR', 'es', 'en'] as const).map((l) => (
              <Field key={l} label={`${t('survey.codeLabel')} (${l})`} error={l === 'pt-BR' ? err.fields.label : undefined}>
                <input className="input" maxLength={80} value={edit.label[l] ?? ''} onChange={(e) => setEdit({ ...edit, label: { ...edit.label, [l]: e.target.value } })} />
              </Field>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> {t('survey.active')}
          </label>
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="roro-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !edit.code} onClick={() => void save(edit)}>
              {t('form.save')}
            </button>
            <button type="button" className="btn" onClick={() => setEdit(null)}>
              {t('cancel')}
            </button>
          </div>
        </div>
      )}
      <table className="table table--compact">
        <tbody>
          {codes.data
            ?.filter((c) => c.kind === kind)
            .map((c) => (
              <tr key={c.code} className={c.active ? '' : 'roro-row--done'}>
                <td className="mono">{c.code}</td>
                <td>
                  {c.label[locale] ?? c.label['pt-BR']} {!c.system && <span className="tag">{t('survey.customCode')}</span>}
                  {!c.active && <span className="badge badge--suspended">{t('survey.inactive')}</span>}
                </td>
                <td>
                  <button type="button" className="btn btn-small" onClick={() => setEdit({ code: c.code, label: { ...c.label }, active: c.active, isNew: false })}>
                    {t('actions.edit')}
                  </button>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </>
  );
}

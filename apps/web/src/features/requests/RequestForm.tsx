'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { fieldVisible, filesRequired, requestSpec, type FieldSpec, type RequestType, type ServiceRequest } from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { useTr } from '@/components/registry/hooks';
import { Field } from '@/features/sav/ui';

export interface RequestOptions {
  types: RequestType[];
  company: { name: string | null; cnpj: string | null };
  clients: { id: string; name: string; cnpj: string | null }[];
  visits: { id: string; label: string }[];
  lines: { id: string; label: string }[];
}

type Values = Record<string, unknown>;

/** Rótulo de uma opção: traduzido quando há texto, senão o próprio código (DI, FCL…). */
export function useOptionLabel() {
  const t = useTranslations('requests');
  return (field: string, value: string) => (t.has(`o.${field}.${value}`) ? t(`o.${field}.${value}`) : value);
}

/** Valor de um campo para mostrar no detalhe. */
export function useShowValue(opts: Pick<RequestOptions, 'visits' | 'lines'> | null) {
  const tAll = useTranslations();
  const opt = useOptionLabel();
  return (f: FieldSpec, v: unknown): string | null => {
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return null;
    switch (f.kind) {
      case 'flag':
        return v ? tAll('sav.yes') : null;
      case 'select':
        return opt(f.name, String(v));
      case 'containers':
        return (v as string[]).join(' ');
      case 'vessel':
        return opts?.visits.find((x) => x.id === v)?.label ?? String(v);
      case 'line':
        return opts?.lines.find((x) => x.id === v)?.label ?? String(v);
      case 'datetime':
        return new Date(String(v)).toLocaleString();
      case 'rows':
        return (v as Values[]).map((row) => (f.of ?? []).map((sf) => row[sf.name]).filter(Boolean).join(' · ')).join('\n');
      default:
        return String(v);
    }
  };
}

/** Formulário de qualquer tipo de solicitação: os campos vêm da definição do tipo. */
export function RequestFields({
  type,
  values,
  setValues,
  fields,
  options,
}: {
  type: RequestType;
  values: Values;
  setValues: (fn: (v: Values) => Values) => void;
  fields: Record<string, string>;
  options: RequestOptions | null;
}) {
  const t = useTranslations('requests');
  const tr = useTr();
  const opt = useOptionLabel();
  const spec = requestSpec(type)!;
  const set = (name: string, v: unknown) => setValues((x) => ({ ...x, [name]: v }));
  const label = (f: FieldSpec) => (
    <>
      {t(`f.${f.name}`)}
      {f.required ? ' *' : ''}
    </>
  );
  const hint = (f: FieldSpec) => (t.has(`fh.${f.name}`) ? t(`fh.${f.name}`) : undefined);

  const input = (f: FieldSpec, v: unknown, onChange: (v: unknown) => void, id?: string) => {
    switch (f.kind) {
      case 'select':
        return (
          <select id={id} className="input" value={String(v ?? '')} onChange={(e) => onChange(e.target.value)}>
            <option value="">—</option>
            {f.options?.map((o) => (
              <option key={o} value={o}>
                {opt(f.name, o)}
              </option>
            ))}
          </select>
        );
      case 'vessel':
      case 'line': {
        const list = f.kind === 'vessel' ? options?.visits : options?.lines;
        return (
          <select id={id} className="input" value={String(v ?? '')} onChange={(e) => onChange(e.target.value)}>
            <option value="">—</option>
            {list?.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        );
      }
      case 'textarea':
      case 'containers':
        return (
          <textarea
            id={id}
            className={`input${f.kind === 'containers' ? ' mono' : ''}`}
            rows={f.kind === 'containers' ? 3 : 2}
            value={Array.isArray(v) ? v.join('\n') : String(v ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
        );
      case 'date':
        return <input id={id} className="input" type="date" value={String(v ?? '')} onChange={(e) => onChange(e.target.value)} />;
      case 'datetime':
        return <input id={id} className="input" type="datetime-local" value={String(v ?? '')} onChange={(e) => onChange(e.target.value)} />;
      case 'number':
        return <input id={id} className="input" inputMode="numeric" value={String(v ?? '')} onChange={(e) => onChange(e.target.value)} />;
      default:
        return (
          <input
            id={id}
            className={`input${['container', 'doc', 'unlocode'].includes(f.kind) ? ' mono' : ''}`}
            value={String(v ?? '')}
            maxLength={f.kind === 'container' ? 11 : f.kind === 'doc' ? 18 : f.kind === 'unlocode' ? 5 : f.max ?? 120}
            onChange={(e) => onChange(f.kind === 'container' || f.kind === 'unlocode' ? e.target.value.toUpperCase() : e.target.value)}
          />
        );
    }
  };

  return (
    <div className="form-grid">
      {spec.fields
        .filter((f) => fieldVisible(f, values))
        .map((f) => {
          const err = fields[`data.${f.name}`];
          if (f.kind === 'flag')
            return (
              <label key={f.name} className="check small field">
                <input type="checkbox" checked={values[f.name] === true} onChange={(e) => set(f.name, e.target.checked)} /> {t(`f.${f.name}`)}
              </label>
            );
          if (f.kind === 'rows') {
            const rows = (Array.isArray(values[f.name]) ? values[f.name] : [{}]) as Values[];
            return (
              <div key={f.name} className="field field--wide">
                <span>{label(f)}</span>
                {err && <small className="field__error">{tr(err)}</small>}
                {rows.map((row, i) => (
                  <div key={i} className="req-row">
                    {(f.of ?? []).map((sf) => (
                      <Field key={sf.name} label={label(sf)} error={fields[`data.${f.name}.${i}.${sf.name}`]}>
                        {input(sf, row[sf.name], (nv) => set(f.name, rows.map((r, j) => (j === i ? { ...r, [sf.name]: nv } : r))))}
                      </Field>
                    ))}
                    {rows.length > 1 && (
                      <button type="button" className="btn btn-small" onClick={() => set(f.name, rows.filter((_, j) => j !== i))}>
                        {t('ui.removeRow')}
                      </button>
                    )}
                  </div>
                ))}
                <button type="button" className="btn btn-small" onClick={() => set(f.name, [...rows, {}])}>
                  + {t('ui.addRow')}
                </button>
              </div>
            );
          }
          return (
            <Field key={f.name} label={label(f)} error={err} wide={f.wide || f.kind === 'textarea'} hint={hint(f)}>
              {input(f, values[f.name], (nv) => set(f.name, nv))}
            </Field>
          );
        })}
    </div>
  );
}

/** Valores do formulário a partir do que está gravado (para corrigir e reenviar). */
export function valuesFrom(type: RequestType, data: Values): Values {
  const spec = requestSpec(type)!;
  const out: Values = {};
  for (const f of spec.fields) {
    const v = data[f.name];
    if (v === undefined || v === null) continue;
    if (f.kind === 'datetime' && typeof v === 'string') {
      const d = new Date(v);
      out[f.name] = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    } else out[f.name] = v;
  }
  return out;
}

/** Converte o formulário para o que a API espera (datetime-local → ISO com fuso). */
export function payloadOf(type: RequestType, values: Values): Values {
  const spec = requestSpec(type)!;
  const out: Values = { ...values };
  for (const f of spec.fields) if (f.kind === 'datetime' && typeof out[f.name] === 'string' && out[f.name]) out[f.name] = new Date(String(out[f.name])).toISOString();
  return out;
}

/** Nova solicitação: cabeçalho da empresa, campos do tipo, termo, anexos e observações. */
export function NewRequest({
  type,
  facilityId,
  options,
  onSaved,
}: {
  type: RequestType;
  facilityId: string;
  options: RequestOptions | null;
  onSaved: (r: ServiceRequest) => void;
}) {
  const t = useTranslations('requests');
  const tAll = useTranslations();
  const locale = useLocale();
  const spec = requestSpec(type)!;
  const [values, setValues] = useState<Values>(() => (spec.fields.some((f) => f.kind === 'rows') ? Object.fromEntries(spec.fields.filter((f) => f.kind === 'rows').map((f) => [f.name, [{}]])) : {}));
  const [clientId, setClientId] = useState('');
  const [notes, setNotes] = useState('');
  const [term, setTerm] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needFiles = useMemo(() => filesRequired(spec, values), [spec, values]);

  const save = async () => {
    setBusy(true);
    setFields({});
    setError(null);
    const payload = { facilityId, type, clientCompanyId: clientId || null, termAccepted: term, notes: notes.trim() || null, data: payloadOf(type, values) };
    try {
      let r: ServiceRequest;
      if (files.length) {
        const form = new FormData();
        form.append('payload', JSON.stringify(payload));
        for (const f of files) form.append('file', f, f.name);
        r = await apiUpload<ServiceRequest>(locale, '/requests', form);
      } else r = await apiRequest<ServiceRequest>(locale, '/requests', { method: 'POST', body: payload });
      onSaved(r);
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <div className="alert alert-error">{error}</div>}
      <p className="small muted">{t(`typeHints.${type}`)}</p>
      <div className="req-header small">
        <span>
          {t('ui.header')}: <b>{options?.company.name ?? '—'}</b> {options?.company.cnpj && <span className="mono">· {options.company.cnpj}</span>}
        </span>
      </div>
      {options && options.clients.length > 0 && (
        <div className="form-grid">
          <Field label={t('ui.client')} error={fields.clientCompanyId} wide>
            <select className="input" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">{t('ui.ownCompany')}</option>
              {options.clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.cnpj ? `· ${c.cnpj}` : ''}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
      <RequestFields type={type} values={values} setValues={setValues} fields={fields} options={options} />
      <div className="form-grid">
        <Field label={t('ui.notes')} error={fields.notes} wide>
          <textarea className="input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Field label={`${t('ui.files')}${needFiles ? ' *' : ''}`} error={fields.file} wide hint={needFiles ? t('ui.filesRequired') : t('ui.filesHint')}>
          <input className="input" type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} />
        </Field>
      </div>
      {spec.term && (
        <div className={`req-term${fields.termAccepted ? ' req-term--error' : ''}`}>
          <p className="small">{t(`terms.${spec.term}`)}</p>
          <label className="check small">
            <input type="checkbox" checked={term} onChange={(e) => setTerm(e.target.checked)} /> <b>{t('terms.accept')}</b>
          </label>
          {fields.termAccepted && <small className="field__error">{t('errors.term')}</small>}
        </div>
      )}
      <div className="ext-filters__actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? tAll('common.loading') : t('ui.send')}
        </button>
      </div>
    </>
  );
}

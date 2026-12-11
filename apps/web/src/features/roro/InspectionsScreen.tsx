'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  INSPECTION_MOMENTS,
  INSPECTION_STATUSES,
  checkAnswers,
  labelOf,
  severityFromSize,
  visibleItems,
  type Answer,
  type FoundVehicle,
  type Inspection,
  type InspectionMoment,
  type InspectionRow,
  type InspectionTemplate,
  type RoroFacility,
  type SurveyKpis,
} from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import FindVehicle, { FoundCard } from './FindVehicle';
import SurveyConfig from './SurveyConfig';
import { ItemField, SignaturePad, toJpeg, useCodes } from './surveyUi';
import { Field, Vin, useApiErrors } from './ui';

const STATUS_BADGE = { draft: 'badge--pending', submitted: 'badge--warn', approved: 'badge--active' } as const;

/** Vistorias de avaria / PDI: lista, indicadores, nova vistoria e revisão do supervisor. */
export default function InspectionsScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const canInspect = me.permissions.includes('roro.inspect');
  const canReview = me.permissions.includes('roro.review');
  const [f, setF] = useState({ status: '', moment: '', q: '' });
  const [q, setQ] = useState('');
  const qs = new URLSearchParams({ facilityId: facility.id, ...(f.status && { status: f.status }), ...(f.moment && { moment: f.moment }), ...(f.q && { q: f.q }) });
  const list = useLoader<InspectionRow[]>(() => apiRequest(locale, `/roro/inspections?${qs}`), [locale, qs.toString()]);
  const kpis = useLoader<SurveyKpis>(() => apiRequest(locale, `/roro/inspections/kpis?facilityId=${facility.id}`), [locale, facility.id]);
  const codes = useCodes();
  const [open, setOpen] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [config, setConfig] = useState(false);
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const reload = () => (void list.reload(), void kpis.reload());
  const k = kpis.data;
  const pct = k && k.inspections ? Math.round((k.withDamage / k.inspections) * 100) : 0;

  return (
    <>
      {k && (
        <div className="kpis roro-kpis">
          <div className="card kpi">
            <div className="muted small">{t('survey.kpi.inspections')}</div>
            <div className="kpi__value">{fmt.number(k.inspections)}</div>
          </div>
          <div className="card kpi">
            <div className="muted small">{t('survey.kpi.withDamage')}</div>
            <div className={`kpi__value${k.withDamage ? ' kpi__value--warn' : ''}`}>
              {fmt.number(k.withDamage)} <span className="small muted">({pct}%)</span>
            </div>
          </div>
          <div className="card kpi">
            <div className="muted small">{t('survey.kpi.damages')}</div>
            <div className="kpi__value">{fmt.number(k.damages)}</div>
          </div>
          <div className="card kpi">
            <div className="muted small">{t('survey.kpi.openCases')}</div>
            <div className={`kpi__value${k.openCases ? ' kpi__value--warn' : ''}`}>{fmt.number(k.openCases)}</div>
          </div>
        </div>
      )}
      {k && k.damages > 0 && (
        <div className="roro-survey-top">
          {(
            [
              ['byMake', k.byMake.map((m) => ({ label: m.make, n: m.damages, sub: `${m.withDamage}/${m.inspections}` }))],
              ['byArea', k.byArea.map((a) => ({ label: codes.label('area', a.code), n: a.n }))],
              ['byType', k.byType.map((a) => ({ label: codes.label('type', a.code), n: a.n }))],
            ] as const
          ).map(([key, rows]) => (
            <div key={key} className="card pad">
              <h3 className="ext-h3">{t(`survey.kpi.${key}`)}</h3>
              {rows.slice(0, 5).map((r) => (
                <div key={r.label} className="roro-make">
                  <span>{r.label}</span>
                  <span className="small muted">{'sub' in r ? `${r.n} · ${r.sub}` : r.n}</span>
                  <div className="roro-bar">
                    <div className="roro-bar__fill" style={{ width: `${(r.n / Math.max(...rows.map((x) => x.n), 1)) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="ext-filters">
        <form
          className="inline-field"
          onSubmit={(e) => {
            e.preventDefault();
            setF((x) => ({ ...x, q: q.trim() }));
          }}
        >
          <input className="input mono" placeholder={t('survey.search')} aria-label={t('survey.search')} value={q} onChange={(e) => setQ(e.target.value.toUpperCase())} />
          <button type="submit" className="btn">
            {t('find.button')}
          </button>
        </form>
        <label className="inline-field">
          <span>{t('survey.status')}</span>
          <select className="input" value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))}>
            <option value="">{t('survey.allStatuses')}</option>
            {INSPECTION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`survey.statuses.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>{t('survey.moment')}</span>
          <select className="input" value={f.moment} onChange={(e) => setF((x) => ({ ...x, moment: e.target.value }))}>
            <option value="">{t('survey.allMoments')}</option>
            {INSPECTION_MOMENTS.map((m) => (
              <option key={m} value={m}>
                {t(`survey.moments.${m}`)}
              </option>
            ))}
          </select>
        </label>
        {canInspect && (
          <button type="button" className="btn btn-primary" onClick={() => setStarting(true)}>
            {t('survey.new')}
          </button>
        )}
        {canReview && (
          <button type="button" className="btn" onClick={() => setConfig(true)}>
            {t('survey.config')}
          </button>
        )}
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>{t('survey.number')}</th>
              <th>VIN</th>
              <th>{t('col.vehicle')}</th>
              <th>{t('survey.moment')}</th>
              <th>{t('survey.inspector')}</th>
              <th>{t('survey.startedAt')}</th>
              <th className="num">{t('survey.damagesCol')}</th>
              <th>{t('survey.status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.map((r) => (
              <tr key={r.id} className="row-link" onClick={() => setOpen(r.id)}>
                <td>
                  <button type="button" className="link-btn mono" onClick={() => setOpen(r.id)}>
                    {r.number}
                  </button>
                </td>
                <td>
                  <Vin vin={r.vin} />
                </td>
                <td>
                  {[r.make, r.model].filter(Boolean).join(' ')}
                  {r.vessel && <div className="muted small">{r.vessel}</div>}
                </td>
                <td>{t(`survey.moments.${r.moment}`)}</td>
                <td>{r.inspector ?? '—'}</td>
                <td>{dt(r.startedAt)}</td>
                <td className="num">{r.damages ? <b className="roro-dmg-n">{r.damages}</b> : 0}</td>
                <td>
                  <span className={`badge ${STATUS_BADGE[r.status]}`}>{t(`survey.statuses.${r.status}`)}</span>
                </td>
              </tr>
            ))}
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('survey.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {starting && (
        <Drawer title={t('survey.new')} onClose={() => setStarting(false)} closeLabel={tAll('common.close')}>
          <StartInspection facility={facility} onStarted={(id) => (setStarting(false), setOpen(id), reload())} />
        </Drawer>
      )}
      {open && <InspectionEditor id={open} me={me} onClose={() => (setOpen(null), reload())} onToast={showToast} />}
      {config && (
        <Drawer title={t('survey.config')} onClose={() => (setConfig(false), void codes.reload())} closeLabel={tAll('common.close')}>
          <SurveyConfig onToast={showToast} />
        </Drawer>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function StartInspection({ facility, onStarted }: { facility: RoroFacility; onStarted: (id: string) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [v, setV] = useState<FoundVehicle | null>(null);
  const [moment, setMoment] = useState<InspectionMoment>('pdi');
  const [templateId, setTemplateId] = useState('');
  const templates = useLoader<InspectionTemplate[]>(() => apiRequest(locale, '/roro/survey/templates'), [locale]);
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const usable = (templates.data ?? []).filter((x) => x.active && (!x.moments.length || x.moments.includes(moment)) && (!x.make || x.make.toLowerCase() === (v?.make ?? '').toLowerCase()));
  const go = async () => {
    if (!v) return;
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<Inspection>(locale, '/roro/inspections', { method: 'POST', body: { vehicleId: v.id, moment, templateId: templateId || null } });
      onStarted(r.id);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  if (!v) return <FindVehicle facility={facility} onPick={setV} />;
  return (
    <div className="roro-move">
      <FoundCard v={v} onClear={() => setV(null)} />
      <div className="card pad roro-panel">
        <div className="form-grid form-grid--flush">
          <Field label={t('survey.moment')}>
            <select className="input" value={moment} onChange={(e) => (setMoment(e.target.value as InspectionMoment), setTemplateId(''))}>
              {INSPECTION_MOMENTS.map((m) => (
                <option key={m} value={m}>
                  {t(`survey.moments.${m}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('survey.template')} error={err.fields.templateId} hint={t('survey.templateAuto')}>
            <select className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">{t('survey.templateAutoOption')}</option>
              {usable.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.make ? ` · ${x.make}` : ''}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {err.general && <div className="alert alert-error">{err.general}</div>}
        {err.fields.templateId && <div className="alert alert-error">{err.fields.templateId}</div>}
        <button type="button" className="btn btn-primary roro-move__confirm" disabled={busy} onClick={() => void go()}>
          {t('survey.start')}
        </button>
      </div>
    </div>
  );
}

/** Vistoria aberta: checklist, avarias com fotos, assinaturas, envio, revisão e laudo. */
export function InspectionEditor({ id, me, onClose, onToast }: { id: string; me: RoroMe; onClose: () => void; onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const d = useLoader<Inspection>(() => apiRequest(locale, `/roro/inspections/${id}`), [locale, id]);
  const codes = useCodes();
  const [x, setX] = useState<Inspection | null>(null);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [driver, setDriver] = useState({ name: '', doc: '' });
  const [itemErr, setItemErr] = useState<Record<string, string>>({});
  const err = useApiErrors();
  useEffect(() => {
    if (d.data) {
      setX(d.data);
      setAnswers(d.data.answers);
      setDirty(false);
      setDriver({ name: d.data.driverName ?? '', doc: d.data.driverDoc ?? '' });
    }
  }, [d.data]);
  const dt = (s: string | null) => (s ? fmt.dateTime(new Date(s), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  /** Chama a API e atualiza a tela; respostas ainda não salvas continuam na tela (clean = acabaram de ser salvas). */
  const call = async (fn: () => Promise<Inspection>, msg?: string, clean = false) => {
    setBusy(true);
    err.clear();
    try {
      const r = await fn();
      setX(r);
      setAnswers((a) => (clean ? r.answers : { ...r.answers, ...a }));
      if (clean) setDirty(false);
      if (msg) onToast(msg);
      return true;
    } catch (e) {
      err.take(e);
      if (e instanceof ApiFailure && e.error.code === 'roro.survey.errors.incomplete') setItemErr(Object.fromEntries(Object.entries(e.error.fields ?? {}).map(([k, v]) => [k, tr(v)])));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = () => call(() => apiRequest(locale, `/roro/inspections/${id}/answers`, { method: 'PUT', body: { answers } }), t('toast.inspectionSaved'), true);
  const submit = async () => {
    const local = x ? checkAnswers(x.items, answers) : {};
    setItemErr(Object.fromEntries(Object.entries(local).map(([k, v]) => [k, tr(v)])));
    if (Object.keys(local).length) return;
    if (dirty && !(await call(() => apiRequest(locale, `/roro/inspections/${id}/answers`, { method: 'PUT', body: { answers } }), undefined, true))) return;
    await call(() => apiRequest(locale, `/roro/inspections/${id}/submit`, { method: 'POST', body: { driverName: driver.name || null, driverDoc: driver.doc || null } }), t('toast.inspectionSubmitted'), true);
  };
  const sign = (who: 'inspector' | 'driver') => async (b: Blob) => {
    const form = new FormData();
    form.append('file', b, `${who}.jpg`);
    await call(() => apiUpload(locale, `/roro/inspections/${id}/signature/${who}`, form), t('toast.signed'));
  };
  if (!x) {
    return (
      <Drawer title="…" onClose={onClose} closeLabel={tAll('common.close')}>
        {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      </Drawer>
    );
  }
  const items = visibleItems(x.items, answers);
  const flagged = x.items.filter((i) => i.type === 'okdamage' && answers[i.key] === 'damage');
  const ro = !x.canEdit;
  return (
    <Drawer
      title={
        <>
          {x.number} · <Vin vin={x.vin} />
        </>
      }
      sub={`${[x.make, x.model].filter(Boolean).join(' ')} · ${t(`survey.moments.${x.moment}`)} · ${x.templateName}`}
      onClose={onClose}
      closeLabel={tAll('common.close')}
    >
      <div className="roro-insp">
        <div className="roro-insp__status">
          <span className={`badge ${STATUS_BADGE[x.status]}`}>{t(`survey.statuses.${x.status}`)}</span>
          <span className="muted small">
            {x.inspector ?? '—'} · {dt(x.startedAt)}
            {x.submittedAt ? ` · ${t('survey.submittedAt')} ${dt(x.submittedAt)}` : ''}
          </span>
          {x.holdApplied && <span className="badge badge--blocked">{t('survey.holdAppliedShort')}</span>}
          <a className="btn btn-small" href={`/api/roro/inspections/${x.id}/report.pdf`} target="_blank" rel="noreferrer">
            {t('survey.reportPdf')}
          </a>
        </div>
        {x.reviewNotes && <div className={`alert ${x.status === 'draft' ? 'alert-warn' : 'alert-info'}`}>{t('survey.reviewNoteLine', { by: x.reviewedBy ?? '', notes: x.reviewNotes })}</div>}

        <section>
          <h3 className="section-title">{t('survey.checklist')}</h3>
          <div className="roro-items">
            {items.map((i) => (
              <ItemField
                key={i.key}
                item={i}
                value={answers[i.key]}
                disabled={ro}
                error={itemErr[i.key]}
                onChange={(v) => (setAnswers((a) => ({ ...a, [i.key]: v })), setDirty(true), setItemErr((e) => ({ ...e, [i.key]: '' })))}
              />
            ))}
          </div>
          {!ro && (
            <button type="button" className="btn" disabled={!dirty || busy} onClick={() => void save()}>
              {t('survey.saveDraft')}
            </button>
          )}
        </section>

        <section>
          <h3 className="section-title">{t('survey.damagesN', { n: x.damageList.length })}</h3>
          {flagged.length > 0 && x.damageList.length === 0 && (
            <div className="alert alert-warn">{t('survey.damageNeeded', { items: flagged.map((i) => labelOf(i.label, locale)).join(', ') })}</div>
          )}
          <ol className="roro-dmg-list">
            {x.damageList.map((dm, n) => (
              <li key={dm.id} className="card pad roro-dmg">
                <div className="roro-dmg__head">
                  <b>
                    {n + 1}. {codes.label('area', dm.areaCode)}
                  </b>
                  <span>{codes.label('type', dm.typeCode)}</span>
                  <span className="roro-sev">{codes.label('severity', dm.severityCode)}</span>
                  {dm.sizeCm != null && <span className="muted small">{fmt.number(dm.sizeCm)} cm</span>}
                  {dm.caseNumber && <span className="tag">{dm.caseNumber}</span>}
                  {!ro && (
                    <button
                      type="button"
                      className="link-btn roro-dmg__del"
                      onClick={() => void call(() => apiRequest(locale, `/roro/inspection-damages/${dm.id}`, { method: 'DELETE' }), t('toast.damageRemoved'))}
                    >
                      {t('remove')}
                    </button>
                  )}
                </div>
                {dm.notes && <div className="small">{dm.notes}</div>}
                <div className="roro-photos">
                  {dm.photos.map((p) => (
                    <figure key={p.key} className="roro-photo">
                      <a href={`/api/roro/inspections/${x.id}/file?key=${encodeURIComponent(p.key)}`} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/api/roro/inspections/${x.id}/file?key=${encodeURIComponent(p.key)}`} alt={p.name} loading="lazy" />
                      </a>
                      {!ro && (
                        <button
                          type="button"
                          className="roro-photo__del"
                          aria-label={t('survey.photoRemove')}
                          onClick={() => void call(() => apiRequest(locale, `/roro/inspection-damages/${dm.id}/photos?key=${encodeURIComponent(p.key)}`, { method: 'DELETE' }))}
                        >
                          ×
                        </button>
                      )}
                    </figure>
                  ))}
                  {!ro && <PhotoInput damageId={dm.id} onDone={(r) => (setX(r), onToast(t('toast.photoAdded')))} onError={(m) => onToast(m)} />}
                </div>
              </li>
            ))}
          </ol>
          {!ro && <DamageForm id={x.id} codes={codes} onDone={(r) => (setX(r), onToast(t('toast.damageAdded')))} />}
        </section>

        <section>
          <h3 className="section-title">{t('survey.signatures')}</h3>
          {ro ? (
            <p className="small">
              {x.inspectorSigned ? `${t('survey.inspector')}: ${t('survey.signed')}` : `${t('survey.inspector')}: —`}
              {' · '}
              {x.driverSigned ? `${t('survey.driver')}: ${x.driverName ?? ''} (${t('survey.signed')})` : `${t('survey.driver')}: —`}
            </p>
          ) : (
            <div className="roro-signs">
              <SignaturePad label={t('survey.inspectorSign')} saved={x.inspectorSigned} busy={busy} onSave={(b) => void sign('inspector')(b)} />
              <div>
                <div className="form-grid form-grid--flush">
                  <Field label={t('survey.driverName')} error={err.fields.driverName}>
                    <input className="input" maxLength={80} value={driver.name} onChange={(e) => setDriver((v) => ({ ...v, name: e.target.value }))} />
                  </Field>
                  <Field label={t('survey.driverDoc')}>
                    <input className="input mono" maxLength={30} value={driver.doc} onChange={(e) => setDriver((v) => ({ ...v, doc: e.target.value }))} />
                  </Field>
                </div>
                <SignaturePad label={t('survey.driverSign')} saved={x.driverSigned} busy={busy} onSave={(b) => void sign('driver')(b)} />
              </div>
            </div>
          )}
        </section>

        {(err.general || err.fields.damages || err.fields.inspectorSign) && (
          <div className="alert alert-error" role="alert">
            {err.fields.damages ?? err.fields.inspectorSign ?? err.general}
          </div>
        )}
        {!ro && (
          <div className="roro-actions">
            <button type="button" className="btn btn-primary roro-move__confirm" disabled={busy} onClick={() => void submit()}>
              {t('survey.submit')}
            </button>
          </div>
        )}
        {!ro && x.autoHold && <p className="small muted">{t('survey.autoHoldHint')}</p>}
        {x.canReview && <ReviewPanel id={x.id} onDone={(r, msg) => (setX(r), onToast(msg))} />}
        {me.permissions.includes('roro.repair') && x.status !== 'draft' && x.damageList.some((dm) => !dm.caseId) && (
          <OpenCase vehicleId={x.vehicleId} damages={x.damageList.filter((dm) => !dm.caseId)} codes={codes} onDone={(msg) => (onToast(msg), void d.reload())} />
        )}
      </div>
    </Drawer>
  );
}

function PhotoInput({ damageId, onDone, onError }: { damageId: string; onDone: (r: Inspection) => void; onError: (m: string) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  return (
    <label className={`roro-photo roro-photo--add${busy ? ' roro-photo--busy' : ''}`}>
      <input
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        className="sr-only"
        disabled={busy}
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          setBusy(true);
          try {
            for (const f of files) {
              const form = new FormData();
              form.append('file', await toJpeg(f), f.name.replace(/\.[^.]+$/, '') + '.jpg');
              onDone(await apiUpload<Inspection>(locale, `/roro/inspection-damages/${damageId}/photos`, form));
            }
          } catch (err) {
            onError(err instanceof ApiFailure ? err.error.message : t('survey.photoError'));
          } finally {
            setBusy(false);
          }
        }}
      />
      <span>{busy ? '…' : `+ ${t('survey.photo')}`}</span>
    </label>
  );
}

function DamageForm({ id, codes, onDone }: { id: string; codes: ReturnType<typeof useCodes>; onDone: (r: Inspection) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [f, setF] = useState({ areaCode: '', typeCode: '', severityCode: '', sizeCm: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const suggested = severityFromSize(f.sizeCm ? Number(f.sizeCm.replace(',', '.')) : null);
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<Inspection>(locale, `/roro/inspections/${id}/damages`, {
        method: 'POST',
        body: { ...f, severityCode: f.severityCode || null, sizeCm: f.sizeCm || null, notes: f.notes || null },
      });
      setF({ areaCode: '', typeCode: '', severityCode: '', sizeCm: '', notes: '' });
      onDone(r);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const sel = (kind: 'area' | 'type' | 'severity', key: 'areaCode' | 'typeCode' | 'severityCode', placeholder: string) => (
    <select className="input" value={f[key]} onChange={(e) => setF((x) => ({ ...x, [key]: e.target.value }))} aria-invalid={!!err.fields[key]}>
      <option value="">{placeholder}</option>
      {codes.list(kind).map((c) => (
        <option key={c.code} value={c.code}>
          {c.code} · {c.label[locale] ?? c.label['pt-BR']}
        </option>
      ))}
    </select>
  );
  return (
    <div className="card pad roro-panel roro-dmg-form">
      <h3 className="ext-h3">{t('survey.addDamage')}</h3>
      <div className="form-grid form-grid--flush">
        <Field label={t('survey.area')} error={err.fields.areaCode}>
          {sel('area', 'areaCode', t('pick'))}
        </Field>
        <Field label={t('survey.type')} error={err.fields.typeCode}>
          {sel('type', 'typeCode', t('pick'))}
        </Field>
        <Field label={t('survey.size')} error={err.fields.sizeCm}>
          <input className="input num" inputMode="decimal" value={f.sizeCm} onChange={(e) => setF((x) => ({ ...x, sizeCm: e.target.value.replace(/[^\d,.]/g, '') }))} />
        </Field>
        <Field label={t('survey.severity')} error={err.fields.severityCode} hint={suggested && !f.severityCode ? t('survey.severitySuggested', { code: codes.label('severity', suggested) }) : undefined}>
          {sel('severity', 'severityCode', suggested ? t('survey.severityAuto') : t('pick'))}
        </Field>
        <Field label={t('survey.notes')} wide>
          <input className="input" maxLength={300} value={f.notes} onChange={(e) => setF((x) => ({ ...x, notes: e.target.value }))} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <button type="button" className="btn btn-primary" disabled={busy || !f.areaCode || !f.typeCode || (!f.severityCode && !suggested)} onClick={() => void go()}>
        {t('survey.addDamageButton')}
      </button>
      <p className="small muted">{t('survey.photoHint')}</p>
    </div>
  );
}

function ReviewPanel({ id, onDone }: { id: string; onDone: (r: Inspection, msg: string) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async (decision: 'approve' | 'return') => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<Inspection>(locale, `/roro/inspections/${id}/review`, { method: 'POST', body: { decision, notes: notes || null } });
      onDone(r, t(decision === 'approve' ? 'toast.inspectionApproved' : 'toast.inspectionReturned'));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel roro-review">
      <h3 className="ext-h3">{t('survey.review')}</h3>
      <Field label={t('survey.reviewNotes')} error={err.fields.notes} wide>
        <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} aria-invalid={!!err.fields.notes} />
      </Field>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void go('approve')}>
          {t('survey.approve')}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void go('return')}>
          {t('survey.return')}
        </button>
      </div>
    </div>
  );
}

function OpenCase({
  vehicleId,
  damages,
  codes,
  onDone,
}: {
  vehicleId: string;
  damages: Inspection['damageList'];
  codes: ReturnType<typeof useCodes>;
  onDone: (m: string) => void;
}) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [sel, setSel] = useState<string[]>(damages.map((d) => d.id));
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<{ number: string }>(locale, '/roro/damage-cases', { method: 'POST', body: { vehicleId, description, damageIds: sel } });
      onDone(t('toast.caseOpened', { number: r.number }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <h3 className="ext-h3">{t('cases.openFromInspection')}</h3>
      {damages.map((d, n) => (
        <label key={d.id} className="check">
          <input type="checkbox" checked={sel.includes(d.id)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, d.id] : s.filter((x) => x !== d.id)))} /> {n + 1}.{' '}
          {codes.label('area', d.areaCode)} · {codes.label('type', d.typeCode)}
        </label>
      ))}
      <Field label={t('cases.description')} error={err.fields.description} wide>
        <input className="input" maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} aria-invalid={!!err.fields.description} />
      </Field>
      {(err.general || err.fields.damageIds) && <div className="alert alert-error">{err.fields.damageIds ?? err.general}</div>}
      <button type="button" className="btn btn-primary" disabled={busy || description.trim().length < 3} onClick={() => void go()}>
        {t('cases.open')}
      </button>
    </div>
  );
}

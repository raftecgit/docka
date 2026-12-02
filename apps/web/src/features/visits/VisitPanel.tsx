'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  CLASSIFICATIONS,
  GATE_KINDS,
  LINE_WINDOW_FIELDS,
  PHASE_FLOW,
  SIDES,
  VISIT_TIME_FIELDS,
  type HistoryEntry,
  type RefOption,
  type VisitDetail,
  type VisitPhase,
} from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import HistoryList from '@/components/registry/HistoryList';
import { errorCode, useTr } from '@/components/registry/hooks';
import { isoToLocal, localToIso } from './time';

type Tab = 'visit' | 'times' | 'gate' | 'lines' | 'berthing' | 'docs' | 'history';
type Form = Record<string, string | boolean>;
export type Options = { facilities: RefOption[]; vessels: RefOption[]; lines: RefOption[]; services: RefOption[] };

const MAIN_FLOW: VisitPhase[] = ['created', 'inbound', 'arrived', 'working', 'complete', 'departed', 'closed'];
const TIME_LIST = Object.values(VISIT_TIME_FIELDS).flat() as string[];
const GATE_DT = ['beginReceiveAt', 'emptyPickupAt', 'dryCutoffAt', 'reeferCutoffAt', 'hazardCutoffAt', 'vgmCutoffAt', 'docCutoffAt', 'beginDeliveryAt'];
const DOC_TEXT = ['importManifestNbr', 'exportManifestNbr', 'inCustomsVoyage', 'outCustomsVoyage', 'inCaptain', 'outCaptain'];
const DOC_DATE = ['importManifestDate', 'exportManifestDate'];
const TEXT = ['visitRef', 'voyageIn', 'voyageOut', 'inCallNumber', 'outCallNumber', 'tosRef', 'notes', ...DOC_TEXT];
const REFS = ['facilityId', 'vesselId', 'shippingLineId', 'serviceId', 'nextFacilityId'];
const FLAGS = ['commonCarrier', 'drayOff', 'noClientAccess'];

const emptyForm = (facilityId: string): Form => {
  const f: Form = { classification: 'deepsea', firstFreeDay: '' };
  for (const k of [...TEXT, ...REFS, ...TIME_LIST, ...GATE_DT, ...DOC_DATE]) f[k] = '';
  for (const k of FLAGS) f[k] = false;
  f.facilityId = facilityId;
  return f;
};
const toForm = (v: VisitDetail): Form => {
  const f = emptyForm(v.facilityId);
  for (const k of ['visitRef', 'voyageIn', 'voyageOut', 'inCallNumber', 'outCallNumber', 'tosRef', 'notes']) f[k] = ((v as any)[k] as string) ?? '';
  for (const k of REFS) f[k] = ((v as any)[k] as string) ?? '';
  for (const k of FLAGS) f[k] = Boolean((v as any)[k]);
  for (const k of [...TIME_LIST, ...GATE_DT]) f[k] = isoToLocal(v.times[k]);
  for (const k of [...DOC_TEXT, ...DOC_DATE]) f[k] = v.docs[k] ?? '';
  f.classification = v.classification;
  f.firstFreeDay = v.firstFreeDay ?? '';
  return f;
};
/** Corpo para a API. Na edição, só o que mudou. */
function toBody(form: Form, initial: Form | null) {
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(form)) {
    if (initial && initial[k] === v) continue;
    if (initial && k === 'facilityId') continue;
    body[k] = TIME_LIST.includes(k) || GATE_DT.includes(k) ? localToIso(String(v)) : v;
  }
  return body;
}

/** Sugere a referência da visita: 4 letras do navio + viagem de saída (padrão comum no N4). */
const suggestRef = (vesselLabel: string, voyage: string) =>
  (vesselLabel.split(' · ')[0].replace(/[^A-Za-z0-9]/g, '').slice(0, 4) + voyage.replace(/[^A-Za-z0-9]/g, '')).toUpperCase();

export default function VisitPanel({
  visitId,
  facilityId,
  canManage,
  options,
  onSaved,
  onClose,
  onToast,
}: {
  visitId: string | null;
  facilityId: string;
  canManage: boolean;
  options: Options;
  onSaved: (v: VisitDetail) => void;
  onClose: () => void;
  onToast: (m: string) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const creating = visitId === null;
  const [visit, setVisit] = useState<VisitDetail | null>(null);
  const [form, setForm] = useState<Form>(() => emptyForm(facilityId));
  const [initial, setInitial] = useState<Form>(() => emptyForm(facilityId));
  const [refTouched, setRefTouched] = useState(false);
  const [tab, setTab] = useState<Tab>('visit');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lockReason, setLockReason] = useState('');

  const load = (v: VisitDetail) => {
    setVisit(v);
    setForm(toForm(v));
    setInitial(toForm(v));
    setRefTouched(true);
  };
  useEffect(() => {
    setErrors({});
    setError(null);
    setTab('visit');
    if (!visitId) {
      setVisit(null);
      setForm(emptyForm(facilityId));
      setInitial(emptyForm(facilityId));
      setRefTouched(false);
      return;
    }
    apiRequest<VisitDetail>(locale, `/vessel-visits/${visitId}`).then(load).catch((e) => setError(errorCode(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitId]);

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const set = (k: string, v: string | boolean) =>
    setForm((f) => {
      const next = { ...f, [k]: v };
      if (!refTouched && (k === 'vesselId' || k === 'voyageOut')) {
        const label = options.vessels.find((o) => o.id === next.vesselId)?.label;
        if (label && next.voyageOut) next.visitRef = suggestRef(label, String(next.voyageOut));
      }
      if (k === 'visitRef') setRefTouched(true);
      return next;
    });

  const run = async (work: () => Promise<VisitDetail | void>, msg?: string) => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const v = await work();
      if (v) {
        load(v);
        onSaved(v);
      }
      if (msg) onToast(msg);
      return true;
    } catch (e) {
      if (e instanceof ApiFailure && e.error.fields) {
        const f: Record<string, string> = {};
        for (const [k, val] of Object.entries(e.error.fields)) f[k.split('.').pop()!] = val;
        Object.assign(f, e.error.fields);
        setErrors(f);
      }
      setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const v = creating
        ? await apiRequest<VisitDetail>(locale, '/vessel-visits', { method: 'POST', body: toBody(form, null) })
        : await apiRequest<VisitDetail>(locale, `/vessel-visits/${visit!.id}`, { method: 'PATCH', body: toBody(form, initial) });
      return v;
    }, creating ? t('visits.created', { ref: String(form.visitRef).toUpperCase() }) : t('visits.saved'));

  const changePhase = (phase: VisitPhase) => {
    if (!visit || !window.confirm(t('visits.phaseConfirm', { ref: visit.visitRef, phase: t(`visits.phases.${phase}`) }))) return;
    void run(() => apiRequest<VisitDetail>(locale, `/vessel-visits/${visit.id}/phase`, { method: 'POST', body: { phase } }), t('visits.phaseChanged', { phase: t(`visits.phases.${phase}`) }));
  };
  const toggleLock = (locked: boolean) =>
    run(async () => {
      const v = await apiRequest<VisitDetail>(locale, `/vessel-visits/${visit!.id}/lock`, { method: 'POST', body: { locked, reason: lockReason } });
      setLockReason('');
      return v;
    });

  const date = (iso: string | null) => (iso ? fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const readOnly = !canManage || visit?.phase === 'archived';

  /* ---------------- campos ---------------- */
  const label = (k: string) => (t.has(`visits.fields.${k}`) ? t(`visits.fields.${k}`) : k);
  const wrap = (k: string, input: React.ReactNode, o: { required?: boolean; wide?: boolean; hint?: string } = {}) => (
    <label key={k} className={`field${o.wide ? ' field--wide' : ''}`}>
      <span>
        {label(k)}
        {o.required && <b className="req"> *</b>}
      </span>
      {input}
      {errors[k] ? <small className="field__error">{tr(errors[k])}</small> : o.hint && <small className="muted">{o.hint}</small>}
    </label>
  );
  const text = (k: string, o: { required?: boolean; wide?: boolean; hint?: string; upper?: boolean; area?: boolean } = {}) =>
    wrap(
      k,
      o.area ? (
        <textarea className={`input${errors[k] ? ' input--error' : ''}`} rows={3} value={String(form[k])} onChange={(e) => set(k, e.target.value)} />
      ) : (
        <input className={`input${errors[k] ? ' input--error' : ''}${o.upper ? ' mono' : ''}`} value={String(form[k])} onChange={(e) => set(k, o.upper ? e.target.value.toUpperCase() : e.target.value)} />
      ),
      o,
    );
  const dt = (k: string, o: { hint?: string } = {}) =>
    wrap(k, <input className={`input${errors[k] ? ' input--error' : ''}`} type="datetime-local" value={String(form[k])} onChange={(e) => set(k, e.target.value)} />, o);
  const day = (k: string) => wrap(k, <input className="input" type="date" value={String(form[k])} onChange={(e) => set(k, e.target.value)} />);
  const select = (k: string, opts: RefOption[], o: { required?: boolean; locked?: boolean } = {}) =>
    wrap(
      k,
      <select className={`input${errors[k] ? ' input--error' : ''}`} value={String(form[k])} disabled={o.locked} onChange={(e) => set(k, e.target.value)}>
        <option value="">{o.required ? t('catalog.common.choose') : '—'}</option>
        {opts.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>,
      o,
    );
  const flag = (k: string, hint?: string) => (
    <label key={k} className="field switch">
      <input type="checkbox" checked={Boolean(form[k])} onChange={(e) => set(k, e.target.checked)} />
      <span>{label(k)}</span>
      {hint && <small className="muted">{hint}</small>}
    </label>
  );

  const forward = visit ? PHASE_FLOW[visit.phase].filter((p) => p !== 'canceled' && MAIN_FLOW.indexOf(p) > MAIN_FLOW.indexOf(visit.phase)) : [];
  const backward = visit ? PHASE_FLOW[visit.phase].filter((p) => p !== 'canceled' && !forward.includes(p)) : [];
  const tabs: Tab[] = creating ? ['visit', 'times', 'gate', 'docs'] : ['visit', 'times', 'gate', 'lines', 'berthing', 'docs', 'history'];

  return (
    <aside className="drawer" aria-label={t('common.details')}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>
            {creating ? t('visits.new') : visit ? (
              <>
                <span className="mono">{visit.visitRef}</span> · {visit.vesselName}
              </>
            ) : (
              '…'
            )}
          </h2>
          {visit && (
            <div className="panel__sub">
              <span className={`badge phase phase--${visit.phase}`}>{t(`visits.phases.${visit.phase}`)}</span>
              {visit.isLocked && <span className="badge badge--blocked">🔒 {t('visits.locked')}</span>}
              <span className="muted small">{t('visits.bookings', { count: visit.bookingCount })}</span>
              {dirty && <span className="editing">{t('companies.editing')}</span>}
            </div>
          )}
        </div>
        <button type="button" className="btn btn-ghost" aria-label={t('common.close')} onClick={() => (!dirty || window.confirm(t('common.unsavedChanges'))) && onClose()}>
          ✕
        </button>
      </div>

      {visit && (
        <div className="phase-bar">
          <ol className="stepper">
            {MAIN_FLOW.map((p) => {
              const idx = MAIN_FLOW.indexOf(p);
              const cur = MAIN_FLOW.indexOf(visit.phase);
              return (
                <li key={p} className={`stepper__step${p === visit.phase ? ' stepper__step--current' : idx < cur && cur >= 0 ? ' stepper__step--done' : ''}`}>
                  {t(`visits.phases.${p}`)}
                </li>
              );
            })}
          </ol>
          {!readOnly && (
            <div className="phase-bar__actions">
              {forward.map((p) => (
                <button key={p} type="button" className="btn btn-primary btn-small" disabled={busy || dirty} onClick={() => changePhase(p)}>
                  {t(`visits.phaseActions.${p}`)} →
                </button>
              ))}
              {backward.map((p) => (
                <button key={p} type="button" className="btn btn-small" disabled={busy || dirty} onClick={() => changePhase(p)}>
                  ← {t('visits.phaseBack', { phase: t(`visits.phases.${p}`) })}
                </button>
              ))}
              {PHASE_FLOW[visit.phase].includes('canceled') && (
                <button type="button" className="btn btn-small btn-danger" disabled={busy || dirty} onClick={() => changePhase('canceled')}>
                  {t('visits.phaseActions.canceled')}
                </button>
              )}
            </div>
          )}
          {visit.isLocked && <div className="note note--bad">🔒 {t('visits.lockedBanner', { reason: visit.lockReason ?? '' })}</div>}
        </div>
      )}

      <div className="tabs" role="tablist">
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tab tab--active' : 'tab'} onClick={() => setTab(k)}>
            {t(`visits.tabs2.${k}`)}
            {k === 'lines' && visit && visit.lines.length > 0 && <span className="count">{visit.lines.length}</span>}
            {k === 'berthing' && visit && visit.conflicts.length > 0 && <span className="count count--warn">!</span>}
          </button>
        ))}
      </div>
      {error && <div className="alert alert-error">{error}</div>}

      <div className="drawer__body">
        {['visit', 'times', 'gate', 'docs'].includes(tab) && (
          <fieldset className="form-grid" disabled={readOnly}>
            {tab === 'visit' && (
              <>
                <h3 className="section-title field--wide">{t('visits.sections.identification')}</h3>
                {select('facilityId', options.facilities, { required: true, locked: !creating })}
                {select('vesselId', options.vessels, { required: true })}
                {text('voyageIn', { upper: true })}
                {text('voyageOut', { required: true, upper: true })}
                {text('visitRef', { required: true, upper: true, hint: t('visits.hints.visitRef') })}
                {wrap(
                  'classification',
                  <select className="input" value={String(form.classification)} onChange={(e) => set('classification', e.target.value)}>
                    {CLASSIFICATIONS.map((c) => (
                      <option key={c} value={c}>
                        {t(`visits.classifications.${c}`)}
                      </option>
                    ))}
                  </select>,
                )}
                {select('shippingLineId', options.lines)}
                {select('serviceId', options.services)}
                {text('inCallNumber')}
                {text('outCallNumber')}
                {select('nextFacilityId', options.facilities.filter((f) => f.id !== form.facilityId))}
                {text('tosRef', { upper: true })}
                <h3 className="section-title field--wide">{t('visits.sections.flags')}</h3>
                {flag('noClientAccess', t('visits.hints.noClientAccess'))}
                {flag('commonCarrier')}
                {flag('drayOff')}
                {text('notes', { wide: true, area: true })}
              </>
            )}
            {tab === 'times' && (
              <>
                {(Object.keys(VISIT_TIME_FIELDS) as (keyof typeof VISIT_TIME_FIELDS)[]).map((group) => (
                  <div key={group} className="field--wide time-group">
                    <h3 className="section-title">{t(`visits.sections.${group}`)}</h3>
                    <div className="form-grid form-grid--flush form-grid--3">{VISIT_TIME_FIELDS[group].map((k) => dt(k))}</div>
                  </div>
                ))}
                <p className="muted small field--wide">{t('visits.phaseStampHint')}</p>
              </>
            )}
            {tab === 'gate' && (
              <>
                <h3 className="section-title field--wide">{t('visits.sections.exportWindows')}</h3>
                {dt('beginReceiveAt')}
                {dt('dryCutoffAt')}
                {dt('reeferCutoffAt', { hint: t('visits.hints.cutoffFallback') })}
                {dt('hazardCutoffAt', { hint: t('visits.hints.cutoffFallback') })}
                {dt('emptyPickupAt')}
                <h3 className="section-title field--wide">{t('visits.sections.deadlines')}</h3>
                {dt('vgmCutoffAt')}
                {dt('docCutoffAt')}
                <h3 className="section-title field--wide">{t('visits.sections.importWindows')}</h3>
                {dt('beginDeliveryAt')}
                {day('firstFreeDay')}
                {visit && <GateNow visit={visit} />}
              </>
            )}
            {tab === 'docs' && (
              <>
                <h3 className="section-title field--wide">{t('visits.sections.manifests')}</h3>
                {text('importManifestNbr')}
                {day('importManifestDate')}
                {text('exportManifestNbr')}
                {day('exportManifestDate')}
                <h3 className="section-title field--wide">{t('visits.sections.customs')}</h3>
                {text('inCustomsVoyage')}
                {text('outCustomsVoyage')}
                {text('inCaptain')}
                {text('outCaptain')}
              </>
            )}
          </fieldset>
        )}

        {tab === 'lines' && visit && <LinesTab visit={visit} options={options} readOnly={readOnly} run={run} />}
        {tab === 'berthing' && visit && <BerthingTab visit={visit} readOnly={readOnly} run={run} />}
        {tab === 'history' && visit && (
          <HistoryList
            load={() => apiRequest<HistoryEntry[]>(locale, `/vessel-visits/${visit.id}/history`)}
            entityLabel={(e) => (e === 'line' ? t('visits.tabs2.lines') : e === 'berthing' ? t('visits.tabs2.berthing') : null)}
            fieldLabel={(f) => label(f)}
            formatValue={(f, v) => {
              const s = String(v);
              if (f === 'phase') return t(`visits.phases.${s}`);
              if (f === 'classification') return t(`visits.classifications.${s}`);
              if (f === 'sideTo') return t(`visits.sides.${s}`);
              if (typeof v === 'boolean') return t(v ? 'common.yesShort' : 'common.noShort');
              const opt = [...options.vessels, ...options.lines, ...options.services, ...options.facilities].find((o) => o.id === s);
              if (opt) return opt.label;
              const quay = visit.berthings.find((b) => b.quayAreaId === s);
              if (quay) return quay.quayCode;
              if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return date(s);
              if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmt.dateTime(new Date(`${s}T12:00:00`), { dateStyle: 'short' });
              return s;
            }}
          />
        )}
      </div>

      {['visit', 'times', 'gate', 'docs'].includes(tab) && !readOnly && (
        <div className="panel__foot">
          {visit && tab === 'visit' && (
            <div className="lock-box">
              {visit.isLocked ? (
                <button type="button" className="btn btn-small" disabled={busy || dirty} onClick={() => void toggleLock(false)}>
                  🔓 {t('visits.unlock')}
                </button>
              ) : (
                <>
                  <input className="input input-small" placeholder={t('visits.lockReason')} value={lockReason} onChange={(e) => setLockReason(e.target.value)} title={t('visits.lockHint')} />
                  <button type="button" className="btn btn-small btn-danger" disabled={busy || dirty || !lockReason.trim()} onClick={() => void toggleLock(true)} title={t('visits.lockHint')}>
                    🔒 {t('visits.lock')}
                  </button>
                </>
              )}
            </div>
          )}
          <button type="button" className="btn" disabled={!dirty || busy} onClick={() => { setForm(initial); setErrors({}); setError(null); }}>
            {t('common.discard')}
          </button>
          <button type="button" className="btn btn-primary" disabled={(!dirty && !creating) || busy} onClick={() => void save()}>
            {busy ? t('common.loading') : t('common.save')}
          </button>
        </div>
      )}
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* Situação do gate agora                                              */
/* ------------------------------------------------------------------ */

function GateNow({ visit }: { visit: VisitDetail }) {
  const t = useTranslations('visits');
  const fmt = useFormatter();
  const d = (iso: string | null) => (iso ? fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  return (
    <div className="field--wide gate-now">
      <h3 className="section-title">{t('sections.gateNow')}</h3>
      <div className="table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>{t('fields.lineCompanyId')}</th>
              {GATE_KINDS.map((k) => (
                <th key={k}>{t(`gate.kinds.${k}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visit.gate.map((g) => (
              <tr key={g.lineCompanyId ?? 'visit'}>
                <td>
                  <div className="strong">{g.lineName}</div>
                  <div className="muted small">
                    {t('gate.effective')}: {d(g.windows.beginReceiveAt)} → {d(g.windows.dryCutoffAt)}
                  </div>
                </td>
                {GATE_KINDS.map((k) => (
                  <td key={k}>
                    <span className={`badge ${g.checks[k] ? 'badge--blocked' : 'badge--active'}`}>{g.checks[k] ? t(`gate.${g.checks[k]}`) : t('gate.ok')}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">{t('gate.hint')}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Armadores                                                           */
/* ------------------------------------------------------------------ */

type LineRow = Record<string, string>;
const lineRow = (l?: VisitDetail['lines'][number]): LineRow => ({
  lineCompanyId: l?.lineCompanyId ?? '',
  inVoyage: l?.inVoyage ?? '',
  outVoyage: l?.outVoyage ?? '',
  ...Object.fromEntries(LINE_WINDOW_FIELDS.map((f) => [f, isoToLocal(l?.[f] ?? null)])),
});

function LinesTab({ visit, options, readOnly, run }: { visit: VisitDetail; options: Options; readOnly: boolean; run: (w: () => Promise<VisitDetail>, m?: string) => Promise<boolean> }) {
  const t = useTranslations();
  const locale = useLocale();
  const [rows, setRows] = useState<LineRow[]>(() => visit.lines.map(lineRow));
  useEffect(() => setRows(visit.lines.map(lineRow)), [visit]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(visit.lines.map(lineRow));
  const up = (i: number, k: string, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const save = () =>
    run(
      () =>
        apiRequest<VisitDetail>(locale, `/vessel-visits/${visit.id}/lines`, {
          method: 'PUT',
          body: {
            lines: rows
              .filter((r) => r.lineCompanyId)
              .map((r) => ({ ...r, ...Object.fromEntries(LINE_WINDOW_FIELDS.map((f) => [f, localToIso(r[f])])) })),
          },
        }),
      t('visits.lines.saved'),
    );
  return (
    <div className="pad stack">
      {rows.length === 0 && <p className="note">{t('visits.lines.none')}</p>}
      {rows.map((r, i) => (
        <fieldset key={i} className="line-card" disabled={readOnly}>
          <div className="line-card__head">
            <select className="input" value={r.lineCompanyId} onChange={(e) => up(i, 'lineCompanyId', e.target.value)} aria-label={t('visits.fields.lineCompanyId')}>
              <option value="">{t('catalog.common.choose')}</option>
              {options.lines.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <input className="input mono" placeholder={t('visits.fields.inVoyage')} value={r.inVoyage} onChange={(e) => up(i, 'inVoyage', e.target.value.toUpperCase())} />
            <input className="input mono" placeholder={t('visits.fields.outVoyage')} value={r.outVoyage} onChange={(e) => up(i, 'outVoyage', e.target.value.toUpperCase())} />
            {!readOnly && (
              <button type="button" className="btn btn-ghost" aria-label={t('common.remove')} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                ✕
              </button>
            )}
          </div>
          <details>
            <summary className="small muted">{t('visits.lines.overrides')}</summary>
            <div className="form-grid form-grid--flush form-grid--3">
              {LINE_WINDOW_FIELDS.map((f) => (
                <label key={f} className="field">
                  <span>{t(`visits.fields.${f}`)}</span>
                  <input className="input" type="datetime-local" value={r[f]} onChange={(e) => up(i, f, e.target.value)} />
                </label>
              ))}
            </div>
            <p className="muted small">{t('visits.hints.lineOverride')}</p>
          </details>
        </fieldset>
      ))}
      {!readOnly && (
        <div className="button-row">
          <button type="button" className="btn btn-small" onClick={() => setRows([...rows, lineRow()])}>
            + {t('visits.lines.add')}
          </button>
          <button type="button" className="btn btn-primary btn-small" disabled={!dirty} onClick={() => void save()}>
            {t('visits.lines.save')}
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Atracação                                                           */
/* ------------------------------------------------------------------ */

type BRow = Record<string, string>;
const B_DT = ['berthEta', 'berthEtd', 'berthAta', 'berthAtd', 'berthExitAt'];
const B_NUM = ['bollardFore', 'bollardAft', 'foreOffsetM', 'aftOffsetM'];
const bRow = (b?: VisitDetail['berthings'][number], seq = 1): BRow => ({
  quayAreaId: b?.quayAreaId ?? '',
  sequence: String(b?.sequence ?? seq),
  sideTo: b?.sideTo ?? 'port',
  ...Object.fromEntries(B_NUM.map((f) => [f, b?.[f as keyof typeof b] === null || b === undefined ? '' : String(b[f as keyof typeof b])])),
  ...Object.fromEntries(B_DT.map((f) => [f, isoToLocal((b?.[f as keyof typeof b] as string | null) ?? null)])),
});

function BerthingTab({ visit, readOnly, run }: { visit: VisitDetail; readOnly: boolean; run: (w: () => Promise<VisitDetail>, m?: string) => Promise<boolean> }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const [quays, setQuays] = useState<RefOption[] | null>(null);
  const [rows, setRows] = useState<BRow[]>(() => visit.berthings.map((b) => bRow(b)));
  useEffect(() => setRows(visit.berthings.map((b) => bRow(b))), [visit]);
  useEffect(() => {
    apiRequest<RefOption[]>(locale, `/catalog-options/quays?facilityId=${visit.facilityId}`).then(setQuays).catch(() => setQuays([]));
  }, [locale, visit.facilityId]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(visit.berthings.map((b) => bRow(b)));
  const up = (i: number, k: string, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const d = (iso: string) => fmt.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' });
  const save = () =>
    run(
      () =>
        apiRequest<VisitDetail>(locale, `/vessel-visits/${visit.id}/berthings`, {
          method: 'PUT',
          body: {
            berthings: rows.map((r) => ({
              quayAreaId: r.quayAreaId,
              sequence: Number(r.sequence),
              sideTo: r.sideTo,
              ...Object.fromEntries(B_NUM.map((f) => [f, r[f] === '' ? null : Number(r[f].replace(',', '.'))])),
              ...Object.fromEntries(B_DT.map((f) => [f, localToIso(r[f])])),
            })),
          },
        }),
      t('visits.berthing.saved'),
    );
  if (quays && quays.length === 0) return <p className="note pad">{t('visits.berthing.noQuays')}</p>;
  return (
    <div className="pad stack">
      {visit.conflicts.map((c, i) => (
        <div key={i} className="note note--warn">
          ⚠ {t('visits.berthing.conflict', { quay: c.quayCode, vessel: c.otherVesselName, ref: c.otherVisitRef, from: d(c.from), to: d(c.to) })}
        </div>
      ))}
      {rows.length === 0 && <p className="muted">{t('visits.berthing.none')}</p>}
      {rows.map((r, i) => (
        <fieldset key={i} className="line-card" disabled={readOnly}>
          <div className="line-card__head">
            <strong>
              {Number(r.sequence) > 1 ? `${t('visits.berthing.shift')} · ` : ''}#{r.sequence}
            </strong>
            {!readOnly && (
              <button type="button" className="btn btn-ghost" aria-label={t('common.remove')} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                ✕
              </button>
            )}
          </div>
          <div className="form-grid form-grid--flush form-grid--3">
            <label className="field">
              <span>
                {t('visits.fields.quayAreaId')}
                <b className="req"> *</b>
              </span>
              <select className="input" value={r.quayAreaId} onChange={(e) => up(i, 'quayAreaId', e.target.value)}>
                <option value="">{t('catalog.common.choose')}</option>
                {quays?.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('visits.fields.sideTo')}</span>
              <select className="input" value={r.sideTo} onChange={(e) => up(i, 'sideTo', e.target.value)}>
                {SIDES.map((s) => (
                  <option key={s} value={s}>
                    {t(`visits.sides.${s}`)}
                  </option>
                ))}
              </select>
            </label>
            <span />
            {B_NUM.map((f) => (
              <label key={f} className="field">
                <span>{t(`visits.fields.${f}`)}</span>
                <input className="input" inputMode="decimal" value={r[f]} onChange={(e) => up(i, f, e.target.value)} />
              </label>
            ))}
            {B_DT.map((f) => (
              <label key={f} className="field">
                <span>{t(`visits.fields.${f}`)}</span>
                <input className="input" type="datetime-local" value={r[f]} onChange={(e) => up(i, f, e.target.value)} />
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {!readOnly && (
        <div className="button-row">
          <button
            type="button"
            className="btn btn-small"
            onClick={() => setRows([...rows, bRow(undefined, rows.length ? Math.max(...rows.map((x) => Number(x.sequence))) + 1 : 1)])}
          >
            + {rows.length ? t('visits.berthing.shift') : t('visits.berthing.add')}
          </button>
          <button type="button" className="btn btn-primary btn-small" disabled={!dirty || rows.some((r) => !r.quayAreaId)} onClick={() => void save()}>
            {t('visits.berthing.save')}
          </button>
        </div>
      )}
    </div>
  );
}

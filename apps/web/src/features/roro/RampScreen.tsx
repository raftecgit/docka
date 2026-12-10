'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { RampBoard, RampGang, RampOp, RampPublicBoard, RampVisitRow, RoroFacility, TallyExceptionRow } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import DeckPlanScreen from './DeckPlanScreen';
import TallyPanel from './TallyPanel';
import { Field, Vin, useApiErrors } from './ui';

type View = { kind: 'list' } | { kind: 'op'; opId: string; visit: RampVisitRow } | { kind: 'deck'; visit: RampVisitRow };

/** Navio e rampa: escalas, operações de descarga/embarque, painel ao vivo, exceções e plano de convés. */
export default function RampScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const visits = useLoader<RampVisitRow[]>(() => apiRequest(locale, `/roro/ramp/visits?facilityId=${facility.id}`), [locale, facility.id]);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [opening, setOpening] = useState<{ visit: RampVisitRow; operation: 'discharge' | 'load' } | null>(null);
  const sup = me.permissions.includes('roro.ramp.supervise');
  const dt = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const back = () => (setView({ kind: 'list' }), void visits.reload());
  const toastEl = toast && (
    <div className="toast" role="status">
      {toast}
    </div>
  );

  if (view.kind === 'op')
    return (
      <>
        <OpView opId={view.opId} visit={view.visit} me={me} onBack={back} onToast={showToast} onDeck={() => setView({ kind: 'deck', visit: view.visit })} />
        {toastEl}
      </>
    );
  if (view.kind === 'deck')
    return (
      <>
        <DeckPlanScreen visit={view.visit} me={me} onBack={back} onToast={showToast} />
        {toastEl}
      </>
    );

  return (
    <>
      {visits.error && <div className="alert alert-error">{tr(visits.error)}</div>}
      <div className="roro-visits">
        {visits.data?.map((v) => (
          <section key={v.id} className="card pad roro-visit">
            <div className="roro-node">
              <h2>{v.vessel}</h2>
              <span className="mono muted">{v.visitRef}</span>
              <span className="muted small">
                {v.line ?? '—'} · ETA {dt(v.eta)} · ETD {dt(v.etd)}
              </span>
            </div>
            <div className="roro-visit__ops">
              {(['discharge', 'load'] as const).map((op) => {
                const planned = op === 'discharge' ? v.toDischarge : v.toLoad;
                const done = op === 'discharge' ? v.discharged : v.loaded;
                const ops = v.ops.filter((o) => o.operation === op);
                const open = ops.find((o) => o.status === 'open');
                if (!planned && !ops.length) return null;
                return (
                  <div key={op} className="roro-visit__op">
                    <div className="roro-visit__op-head">
                      <b>{t(`ramp.ops.${op}`)}</b>
                      <span className="small">{t('ramp.progress', { done, planned })}</span>
                    </div>
                    <div className="roro-bar">
                      <div className="roro-bar__fill" style={{ width: `${planned ? Math.min(100, (done / planned) * 100) : 0}%` }} />
                    </div>
                    <div className="roro-actions">
                      {ops.map((o) => (
                        <button key={o.id} type="button" className={`btn btn-small${o.status === 'open' ? ' btn-primary' : ''}`} onClick={() => setView({ kind: 'op', opId: o.id, visit: v })}>
                          {o.status === 'open' ? t('ramp.openOpButton') : t('ramp.closedOpButton', { when: dt(o.closedAt) })}
                        </button>
                      ))}
                      {sup && !open && planned > done && (
                        <button type="button" className="btn btn-small" onClick={() => setOpening({ visit: v, operation: op })}>
                          {t('ramp.start', { op: t(`ramp.ops.${op}`) })}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="roro-actions">
              <button type="button" className="btn btn-small" onClick={() => setView({ kind: 'deck', visit: v })}>
                {v.hasDeckPlan ? t('ramp.deckPlan') : t('ramp.deckPlanNone')}
              </button>
            </div>
          </section>
        ))}
        {visits.data?.length === 0 && <div className="card pad empty">{t('ramp.noVisits')}</div>}
      </div>
      {opening && (
        <Drawer title={t('ramp.start', { op: t(`ramp.ops.${opening.operation}`) })} sub={opening.visit.vessel} onClose={() => setOpening(null)} closeLabel={tAll('common.close')}>
          <OpForm
            visit={opening.visit}
            operation={opening.operation}
            onDone={(op) => {
              setOpening(null);
              showToast(t('ramp.toast.opened'));
              setView({ kind: 'op', opId: op.id, visit: opening.visit });
            }}
            onCancel={() => setOpening(null)}
          />
        </Drawer>
      )}
      {toastEl}
    </>
  );
}

/** Abrir operação (ou editar as gangues de uma aberta). */
function OpForm({ visit, operation, op, onDone, onCancel }: { visit: RampVisitRow; operation: 'discharge' | 'load'; op?: RampOp; onDone: (op: RampOp) => void; onCancel: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [rampMode, setRampMode] = useState<'stern' | 'side'>(op?.rampMode ?? 'stern');
  const [berth, setBerth] = useState(op?.berth ?? '');
  const [gangs, setGangs] = useState<{ code: string; lead: string; drivers: string }[]>(
    op?.gangs.map((g) => ({ code: g.code, lead: g.lead ?? '', drivers: g.drivers.join(', ') })) ?? [
      { code: 'A', lead: '', drivers: '' },
      { code: 'B', lead: '', drivers: '' },
    ],
  );
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const setG = (i: number, k: 'code' | 'lead' | 'drivers', v: string) => setGangs((g) => g.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => {
    setBusy(true);
    err.clear();
    const body = {
      rampMode,
      berth: berth || null,
      gangs: gangs
        .filter((g) => g.code.trim())
        .map((g): RampGang => ({ code: g.code.trim().toUpperCase(), lead: g.lead.trim() || null, drivers: g.drivers.split(',').map((d) => d.trim()).filter(Boolean) })),
    };
    try {
      onDone(
        op
          ? await apiRequest<RampOp>(locale, `/roro/ramp/ops/${op.id}`, { method: 'PATCH', body })
          : await apiRequest<RampOp>(locale, '/roro/ramp/ops', { method: 'POST', body: { ...body, vesselVisitId: visit.id, operation } }),
      );
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="roro-form">
      <p className="small muted">{t(operation === 'discharge' ? 'ramp.dischargeHint' : 'ramp.loadHint')}</p>
      <div className="form-grid form-grid--flush">
        <Field label={t('ramp.rampMode')}>
          <select className="input" value={rampMode} onChange={(e) => setRampMode(e.target.value as 'stern' | 'side')}>
            <option value="stern">{t('ramp.modes.stern')}</option>
            <option value="side">{t('ramp.modes.side')}</option>
          </select>
        </Field>
        <Field label={t('ramp.berth')}>
          <input className="input" maxLength={20} value={berth} onChange={(e) => setBerth(e.target.value)} />
        </Field>
      </div>
      <h3 className="section-title">{t('ramp.gangs')}</h3>
      {gangs.map((g, i) => (
        <div key={i} className="form-grid form-grid--flush form-grid--3 roro-gang">
          <Field label={t('ramp.gangCode')} error={err.fields[`gangs.${i}.code`]}>
            <input className="input mono" maxLength={3} value={g.code} onChange={(e) => setG(i, 'code', e.target.value)} />
          </Field>
          <Field label={t('ramp.gangLead')}>
            <input className="input" maxLength={80} value={g.lead} onChange={(e) => setG(i, 'lead', e.target.value)} />
          </Field>
          <Field label={t('ramp.gangDrivers')} hint={t('ramp.gangDriversHint')}>
            <input className="input" value={g.drivers} onChange={(e) => setG(i, 'drivers', e.target.value)} />
          </Field>
        </div>
      ))}
      {err.fields.gangs && <div className="alert alert-error">{err.fields.gangs}</div>}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn" onClick={() => setGangs((g) => [...g, { code: String.fromCharCode(65 + g.length), lead: '', drivers: '' }])} disabled={gangs.length >= 8}>
          {t('ramp.addGang')}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
          {op ? t('form.save') : t('ramp.startConfirm')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

function OpView({ opId, visit, me, onBack, onToast, onDeck }: { opId: string; visit: RampVisitRow; me: RoroMe; onBack: () => void; onToast: (m: string) => void; onDeck: () => void }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const b = useLoader<RampBoard>(() => apiRequest(locale, `/roro/ramp/ops/${opId}/board`), [locale, opId]);
  const ex = useLoader<TallyExceptionRow[]>(() => apiRequest(locale, `/roro/ramp/ops/${opId}/exceptions`), [locale, opId]);
  const [mode, setMode] = useState<'board' | 'tally' | 'tv'>('board');
  const [editing, setEditing] = useState(false);
  const sup = me.permissions.includes('roro.ramp.supervise');
  const canTally = me.permissions.includes('roro.tally');
  const reload = () => (void b.reload(), void ex.reload());
  useEffect(() => {
    const h = setInterval(reload, 20000);
    return () => clearInterval(h);
  });
  const x = b.data;
  const open = x?.op.status === 'open';
  const dt = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const hm = (v: string) => fmt.dateTime(new Date(v), { timeStyle: 'short' });
  const close = async () => {
    try {
      await apiRequest(locale, `/roro/ramp/ops/${opId}/close`, { method: 'POST' });
      onToast(t('ramp.toast.closed'));
      reload();
    } catch (e) {
      onToast(e instanceof ApiFailure ? e.error.message : tr('errors.generic'));
    }
  };

  if (mode === 'tv' && x) return <PublicBoard opId={opId} onExit={() => setMode('board')} />;
  return (
    <div className="roro-op">
      <div className="roro-actions">
        <button type="button" className="btn" onClick={onBack}>
          ‹ {t('ramp.back')}
        </button>
        {open && canTally && (
          <button type="button" className={`btn${mode === 'tally' ? ' btn-primary' : ''}`} onClick={() => setMode(mode === 'tally' ? 'board' : 'tally')}>
            {mode === 'tally' ? t('ramp.showBoard') : t('ramp.tallyHere')}
          </button>
        )}
        <button type="button" className="btn" onClick={() => setMode('tv')}>
          {t('ramp.tv')}
        </button>
        {x?.op.operation === 'load' && (
          <button type="button" className="btn" onClick={onDeck}>
            {t('ramp.deckPlan')}
          </button>
        )}
        <a className="btn" href={`/api/roro/ramp/ops/${opId}/report.pdf`} target="_blank" rel="noreferrer">
          {t('ramp.reportPdf')}
        </a>
        {x?.op.operation === 'discharge' && (
          <a className="btn" href={`/api/roro/ramp/ops/${opId}/key-receipt.pdf`} target="_blank" rel="noreferrer">
            {t('ramp.keyReceipt')}
          </a>
        )}
        {sup && open && (
          <>
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              {t('ramp.editGangs')}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void close()}>
              {t('ramp.closeOp')}
            </button>
          </>
        )}
      </div>
      {b.error && <div className="alert alert-error">{tr(b.error)}</div>}
      {x && (
        <>
          <div className="roro-node">
            <h2>
              {t(`ramp.ops.${x.op.operation}`)} · {x.vessel}
            </h2>
            <span className={`badge ${open ? 'badge--active' : 'badge--suspended'}`}>{t(`manifest.statuses.${x.op.status}`)}</span>
            <span className="muted small">
              {t(`ramp.modes.${x.op.rampMode}`)} · {x.op.berth ?? '—'} · {t('ramp.since', { when: dt(x.op.startedAt) })}
            </span>
          </div>
          <div className="kpis roro-kpis roro-op__kpis">
            {(
              [
                ['planned', x.planned],
                ['done', x.done],
                ['remaining', x.remaining],
                ['rate', x.ratePerHour],
                ['lastHour', x.lastHour],
                ['damages', x.damages],
                ['pending', x.pendingExceptions],
                ['troubles', x.troubles.length],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="card kpi">
                <div className="muted small">{t(`ramp.kpi.${k}`)}</div>
                <div className={`kpi__value${(k === 'pending' || k === 'damages' || k === 'troubles') && v ? ' kpi__value--warn' : ''}`}>{v == null ? '—' : fmt.number(v)}</div>
              </div>
            ))}
          </div>
          {mode === 'tally' && open && <TallyPanel opId={opId} op={x.op} visit={visit} onCounted={reload} />}
          <div className="roro-op__grid">
            <div className="card pad">
              <h3 className="ext-h3">{t('ramp.byGang')}</h3>
              <table className="table table--compact">
                <thead>
                  <tr>
                    <th>{t('ramp.gang')}</th>
                    <th>{t('ramp.gangLead')}</th>
                    <th className="num">{t('ramp.kpi.done')}</th>
                    <th className="num">{t('ramp.kpi.lastHour')}</th>
                  </tr>
                </thead>
                <tbody>
                  {x.op.gangs.map((g) => {
                    const s = x.byGang.find((y) => y.gang === g.code);
                    return (
                      <tr key={g.code}>
                        <td className="mono">{g.code}</td>
                        <td>
                          {g.lead ?? '—'} <span className="muted small">{g.drivers.length ? `· ${g.drivers.length} ${t('ramp.drivers')}` : ''}</span>
                        </td>
                        <td className="num">{s?.n ?? 0}</td>
                        <td className="num">{s?.lastHour ?? 0}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="card pad">
              <h3 className="ext-h3">{t('ramp.byMake')}</h3>
              {x.byMake.map((m) => (
                <div key={m.make} className="roro-make">
                  <span>{m.make}</span>
                  <span className="small muted">
                    {m.n} / {m.planned}
                  </span>
                  <div className="roro-bar">
                    <div className="roro-bar__fill" style={{ width: `${m.planned ? (m.n / m.planned) * 100 : 0}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
          {x.troubles.length > 0 && (
            <div className="card pad roro-troubles-box">
              <h3 className="ext-h3">{t('trouble.opHeading', { n: x.troubles.length })}</h3>
              <ul className="roro-trouble-list">
                {x.troubles.map((tb) => (
                  <li key={`${tb.vehicleId}-${tb.kind}`}>
                    <Vin vin={tb.vin} /> · <b>{t(`trouble.kinds.${tb.kind}`)}</b>
                    {tb.notes ? <span className="muted"> · {tb.notes}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Exceptions list={ex.data ?? []} opId={opId} open={!!open} sup={sup} operation={x.op.operation} onDone={(msg) => (onToast(msg), reload())} />
          <h3 className="section-title">{t('ramp.recent')}</h3>
          <div className="card table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>{t('ramp.at')}</th>
                  <th>VIN</th>
                  <th>{t('col.vehicle')}</th>
                  <th>POD</th>
                  <th>{t('ramp.gang')}</th>
                  <th>{t('ramp.driver')}</th>
                  <th>{t('ramp.readMode')}</th>
                  {x.op.operation === 'load' && <th>{t('ramp.stowed')}</th>}
                </tr>
              </thead>
              <tbody>
                {x.recent.map((r) => (
                  <tr key={r.id}>
                    <td>{hm(r.at)}</td>
                    <td>
                      <Vin vin={r.vin} />
                    </td>
                    <td>{[r.make, r.model].filter(Boolean).join(' ')}</td>
                    <td className="mono">{r.pod ?? '—'}</td>
                    <td className="mono">{r.gang ?? '—'}</td>
                    <td>{r.driver ?? '—'}</td>
                    <td>{t(`ramp.readModes.${r.mode}`)}</td>
                    {x.op.operation === 'load' && <td className="mono">{r.stowed ?? '—'}</td>}
                  </tr>
                ))}
                {x.recent.length === 0 && (
                  <tr>
                    <td colSpan={8} className="empty">
                      {t('ramp.noTallies')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      {editing && x && (
        <Drawer title={t('ramp.editGangs')} onClose={() => setEditing(false)} closeLabel={tAll('common.close')}>
          <OpForm visit={visit} operation={x.op.operation} op={x.op} onDone={() => (setEditing(false), onToast(t('ramp.toast.saved')), reload())} onCancel={() => setEditing(false)} />
        </Drawer>
      )}
    </div>
  );
}

function Exceptions({ list, opId, open, sup, operation, onDone }: { list: TallyExceptionRow[]; opId: string; open: boolean; sup: boolean; operation: 'discharge' | 'load'; onDone: (m: string) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const fmt = useFormatter();
  const [rev, setRev] = useState<TallyExceptionRow | null>(null);
  const [notes, setNotes] = useState('');
  const [unitType, setUnitType] = useState('car');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const decide = async (decision: 'accept' | 'reject') => {
    if (!rev) return;
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/ramp/exceptions/${rev.id}/review`, { method: 'POST', body: { decision, notes: notes || null, unitType } });
      setRev(null);
      setNotes('');
      onDone(t(decision === 'accept' ? 'ramp.toast.accepted' : 'ramp.toast.rejected'));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  if (!list.length) return null;
  void opId;
  return (
    <div className="card pad roro-exceptions">
      <h3 className="ext-h3">{t('ramp.exceptions')}</h3>
      <p className="small muted">{t('ramp.exceptionsHint')}</p>
      <table className="table table--compact">
        <thead>
          <tr>
            <th>{t('ramp.exceptionKind')}</th>
            <th>{t('ramp.read')}</th>
            <th>{t('ramp.detail')}</th>
            <th>{t('ramp.gang')}</th>
            <th>{t('ramp.at')}</th>
            <th>{t('col.status')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.map((e) => (
            <tr key={e.id} className={e.status === 'pending' ? 'roro-line--warn' : ''}>
              <td>{t(`ramp.kinds.${e.kind}`)}</td>
              <td className="mono">{e.vin ?? e.read}</td>
              <td>{e.detail ?? e.notes ?? '—'}</td>
              <td className="mono">{e.gang ?? '—'}</td>
              <td>{fmt.dateTime(new Date(e.createdAt), { dateStyle: 'short', timeStyle: 'short' })}</td>
              <td>
                {t(`ramp.exStatus.${e.status}`)}
                {e.reviewNotes && <div className="small muted">{e.reviewNotes}</div>}
              </td>
              <td>
                {sup && open && e.status === 'pending' && (
                  <button type="button" className="btn btn-small" onClick={() => (err.clear(), setNotes(''), setRev(e))}>
                    {t('ramp.review')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rev && (
        <div className="card pad roro-panel">
          <h3 className="ext-h3">
            {t(`ramp.kinds.${rev.kind}`)} · <span className="mono">{rev.vin ?? rev.read}</span>
          </h3>
          <p className="small muted">{t(`ramp.reviewHint.${rev.kind}`)}</p>
          <div className="form-grid form-grid--flush">
            {rev.kind === 'extra_unit' && operation === 'discharge' && (
              <Field label={t('fields.unitType')}>
                <select className="input" value={unitType} onChange={(e) => setUnitType(e.target.value)}>
                  {['car', 'van', 'truck', 'bus', 'mafi', 'static', 'high_heavy'].map((u) => (
                    <option key={u} value={u}>
                      {t(`unitTypes.${u}`)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={t('ramp.reviewNotes')} wide>
              <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="roro-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide('accept')}>
              {t('ramp.accept')}
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void decide('reject')}>
              {t('ramp.reject')}
            </button>
            <button type="button" className="btn" onClick={() => setRev(null)}>
              {t('cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Painel agregado do turno (TV): só números, atualiza a cada 15 s. */
function PublicBoard({ opId, onExit }: { opId: string; onExit: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const fmt = useFormatter();
  const b = useLoader<RampPublicBoard>(() => apiRequest(locale, `/roro/ramp/ops/${opId}/public`), [locale, opId]);
  useEffect(() => {
    const h = setInterval(() => void b.reload(), 15000);
    return () => clearInterval(h);
  });
  const x = b.data;
  return (
    <div className="roro-tv">
      <button type="button" className="btn roro-tv__exit" onClick={onExit}>
        ✕ {t('ramp.tvExit')}
      </button>
      {x && (
        <>
          <h2>
            {t(`ramp.ops.${x.operation}`)} · {x.vessel}
          </h2>
          <div className="roro-tv__grid">
            {(['done', 'planned', 'remaining', 'rate', 'lastHour'] as const).map((k) => (
              <div key={k} className="roro-tv__cell">
                <div className="roro-tv__label">{t(`ramp.kpi.${k}`)}</div>
                <div className="roro-tv__value">{fmt.number((k === 'rate' ? x.ratePerHour : x[k as 'done']) ?? 0)}</div>
              </div>
            ))}
          </div>
          <div className="roro-tv__gangs">
            {x.byGang.map((g) => (
              <div key={g.gang} className="roro-tv__cell">
                <div className="roro-tv__label">
                  {t('ramp.gang')} {g.gang}
                </div>
                <div className="roro-tv__value">{fmt.number(g.n)}</div>
              </div>
            ))}
          </div>
          <div className="roro-bar roro-tv__bar">
            <div className="roro-bar__fill" style={{ width: `${x.planned ? (x.done / x.planned) * 100 : 0}%` }} />
          </div>
          <p className="muted">{t('ramp.updatedAt', { when: fmt.dateTime(new Date(x.updatedAt), { timeStyle: 'medium' }) })}</p>
        </>
      )}
    </div>
  );
}

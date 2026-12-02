'use client';

import { useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  COUNTER_TYPES,
  DAMAGE_PARTS,
  type GateActivity,
  type GateLane,
  type GateQueueItem,
  type GateResult,
  type GateVisit,
  type RefOption,
} from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';
import CheckList from '../appointments/CheckList';
import { hm } from '../slots/ztime';

const TZ = 'America/Sao_Paulo';
type Input = { containerRead: string; sealRead: string; damages: string[]; scaleKg: string };

export default function GateScreen({ defaultFacilityId, canOverride }: { defaultFacilityId: string | null; canOverride: boolean }) {
  const t = useTranslations('gate');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, showToast] = useToast();

  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    if (!facilityId && facilities.data?.length) setFacilityId(facilities.data[0].id);
  }, [facilities.data, facilityId]);

  const lanes = useLoader<GateLane[]>(() => (facilityId ? apiRequest(locale, `/gate/lanes?facilityId=${facilityId}`) : Promise.resolve([])), [locale, facilityId]);
  const [laneId, setLaneId] = useState('');
  useEffect(() => {
    const ls = lanes.data ?? [];
    if (!ls.some((l) => l.id === laneId)) setLaneId(ls.find((l) => l.direction === 'in' && l.status === 'available')?.id ?? ls[0]?.id ?? '');
  }, [lanes.data, laneId]);
  const lane = lanes.data?.find((l) => l.id === laneId) ?? null;
  const stage = lane?.direction ?? 'in';

  const queue = useLoader<GateQueueItem[]>(
    () => (facilityId ? apiRequest(locale, `/gate/queue?facilityId=${facilityId}&stage=${stage}`) : Promise.resolve([])),
    [locale, facilityId, stage],
  );
  const activity = useLoader<GateActivity | null>(() => (facilityId ? apiRequest(locale, `/gate/activity?facilityId=${facilityId}`) : Promise.resolve(null)), [locale, facilityId]);
  // a fila e os movimentos andam sozinhos
  useEffect(() => {
    const h = setInterval(() => {
      void queue.reload();
      void activity.reload();
    }, 30000);
    return () => clearInterval(h);
  });

  const [visit, setVisit] = useState<GateVisit | null>(null);
  const [inputs, setInputs] = useState<Record<string, Input>>({});
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'none' | 'counter' | 'reject' | 'override'>('none');
  const [counterType, setCounterType] = useState<string>('customs');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const open = (v: GateVisit) => {
    setVisit(v);
    setMode('none');
    setReason('');
    setError(null);
    // a leitura da câmera lateral preenche o contêiner (aqui: o esperado); o lacre o operador digita
    const next: Record<string, Input> = {};
    for (const it of v.items.filter((i) => i.read)) next[it.itemId] = { containerRead: it.containerNumber ?? '', sealRead: '', damages: [], scaleKg: '' };
    setInputs(next);
  };
  const pick = async (visitId: string) => {
    setError(null);
    try {
      open(await apiRequest<GateVisit>(locale, `/gate/visits/${visitId}?laneId=${laneId}`));
    } catch (e) {
      setError(tr(errorCode(e)));
    }
  };
  useEffect(() => {
    setVisit(null);
  }, [laneId, facilityId]);

  const identify = async () => {
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const v = await apiRequest<GateVisit>(locale, '/gate/identify', { method: 'POST', body: { facilityId, code } });
      setCode('');
      void queue.reload();
      await pick(v.visitId);
    } catch (e) {
      setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const body = (override?: string) => ({
    laneId,
    items: Object.entries(inputs).map(([itemId, x]) => ({ itemId, containerRead: x.containerRead || null, sealRead: x.sealRead || null, damages: x.damages, scaleKg: x.scaleKg || null })),
    ...(override ? { override: { reason: override } } : {}),
  });

  // confere de novo a cada leitura (com uma pequena espera)
  const inputKey = JSON.stringify(inputs);
  useEffect(() => {
    if (!visit || !Object.keys(inputs).length) return;
    const my = ++seq.current;
    const h = setTimeout(async () => {
      try {
        const v = await apiRequest<GateVisit>(locale, `/gate/visits/${visit.visitId}/check`, { method: 'POST', body: body() });
        if (my === seq.current) setVisit(v);
      } catch {
        /* a conferência ao vivo não atrapalha a digitação */
      }
    }, 400);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputKey]);

  /** Chama o motorista pelo app para esta pista (aviso no celular dele). */
  const callDriver = async () => {
    if (!visit || !lane) return;
    setBusy(true);
    setError(null);
    try {
      const v = await apiRequest<GateVisit>(locale, `/gate/visits/${visit.visitId}/call`, { method: 'POST', body: { laneId } });
      setVisit(v);
      showToast(t('call.done', { lane: lane.name }));
      void queue.reload();
    } catch (e) {
      setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const after = (msg: string) => {
    showToast(msg);
    setVisit(null);
    setMode('none');
    setReason('');
    void queue.reload();
    void activity.reload();
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiFailure && Array.isArray(e.error.details) && visit) setVisit({ ...visit, checks: e.error.details as GateVisit['checks'], verdict: 'blocked' });
    setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
  };
  const pass = async (override?: string) => {
    if (!visit) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiRequest<GateResult>(locale, `/gate/visits/${visit.visitId}/gate-${stage}`, { method: 'POST', body: body(override) });
      let msg = stage === 'in' ? t('done.in', { plate: visit.plate ?? visit.reference, dest: visit.destination ?? '—' }) : t('done.out', { plate: visit.plate ?? visit.reference });
      if (r.eirs.length) msg += ` ${t('done.eirs', { eirs: r.eirs.join(', ') })}`;
      after(msg);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const send = async (path: 'counter' | 'reject') => {
    if (!visit) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest<GateVisit>(locale, `/gate/visits/${visit.visitId}/${path}`, { method: 'POST', body: path === 'counter' ? { laneId, counterType, reason } : { laneId, reason } });
      after(t(path === 'counter' ? 'done.counter' : 'done.rejected', { plate: visit.plate ?? visit.reference }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const setIn = (id: string, patch: Partial<Input>) => setInputs((x) => ({ ...x, [id]: { ...x[id], ...patch } }));
  const wait = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  const closed = lanes.data?.filter((l) => l.status !== 'available') ?? [];
  const now = fmt.dateTime(new Date(), { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ });
  const readItems = visit?.items.filter((i) => i.read) ?? [];
  const units = visit?.items.map((i) => i.containerNumber ?? i.bookingNumber ?? i.description).filter(Boolean).join(', ');

  return (
    <section className="content content--wide gate">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            <span className="date-label">{now}</span>
            {lane && ` · ${lane.name}`}
          </p>
        </div>
        <label className="inline-field">
          <span>{tAll('catalog.common.facility')}</span>
          <select className="input" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
            {facilities.data?.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="lane-tabs" role="tablist">
        {lanes.data?.map((l) => (
          <button key={l.id} type="button" role="tab" aria-selected={l.id === laneId} className={`lane-tab${l.id === laneId ? ' lane-tab--on' : ''}`} onClick={() => setLaneId(l.id)}>
            <i className={`lane-dot lane-dot--${l.status === 'available' ? 'ok' : 'bad'}`} aria-hidden="true" />
            {l.name}
            <span className="muted small">· {t(l.status in { available: 1, maintenance: 1, blocked: 1, inactive: 1 } ? `laneStatus.${l.status}` : 'laneStatus.inactive')}</span>
          </button>
        ))}
      </div>
      {closed.map((l) => (
        <div key={l.id} className="restriction restriction--closure">
          <div>
            <strong>{t('laneClosed', { lane: l.name, since: l.statusSince ? fmt.dateTime(new Date(l.statusSince), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '—' })}</strong>
            {l.statusReason && <span> {l.statusReason}</span>}
          </div>
        </div>
      ))}

      <div className="gate-layout">
        {/* fila */}
        <aside className="card gate-queue">
          <div className="gate-col__head">
            <strong>{t(stage === 'in' ? 'queue.in' : 'queue.out')}</strong>
            <span className="muted small">{t('queue.count', { count: queue.data?.length ?? 0 })}</span>
          </div>
          {queue.data?.length === 0 && <p className="muted small pad">{t('queue.empty')}</p>}
          <ul className="gate-queue__list">
            {queue.data?.map((q) => (
              <li key={q.visitId}>
                <button type="button" aria-pressed={visit?.visitId === q.visitId} className={`gate-q${visit?.visitId === q.visitId ? ' gate-q--on' : ''}`} onClick={() => void pick(q.visitId)}>
                  <span className="gate-q__top">
                    <strong className="mono">{q.plate ?? '—'}</strong>
                    <span className="small">{t('queue.wait', { min: wait(q.since) })}</span>
                  </span>
                  <span className="small gate-q__sub">
                    {q.reference} · {q.operationTypeName}
                  </span>
                  <span className="small gate-q__flag">
                    <i className={`flag-dot flag-dot--${q.flag}`} aria-hidden="true" /> {t(`flags.${q.flagKey}`)}
                  </span>
                  {q.driverApp && (
                    <span className="small gate-q__app">
                      📱 {q.calledAt ? t('call.calledShort', { time: hm(q.calledAt, TZ) }) : t('call.hasApp')}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </aside>

        {/* na pista */}
        <div className="card gate-lane">
          <form
            className="gate-identify"
            onSubmit={(e) => {
              e.preventDefault();
              void identify();
            }}
          >
            <label className="field">
              <span>{t('identify.label')}</span>
              <input className="input" autoFocus placeholder={t('identify.placeholder')} value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy || code.trim().length < 3}>
              {t('identify.button')}
            </button>
          </form>
          {error && <div className="alert alert-error">{error}</div>}

          {!visit && <p className="muted pad gate-empty">{t('noVisit')}</p>}
          {visit && (
            <>
              <div className="gate-truck">
                <div>
                  <div className="muted small">{lane && t('onLane', { lane: lane.name })}</div>
                  <div className="gate-truck__plates">
                    <span className="mono">{visit.plate ?? '—'}</span>
                    {visit.trailerPlate && <span className="mono muted"> / {visit.trailerPlate}</span>}
                  </div>
                  <div>
                    <span className="mono">{visit.reference}</span> · {visit.operationTypeName} · {visit.companyName}
                  </div>
                  <div className="muted small">
                    {visit.driverName}
                    {visit.driverDocument && ` · ${visit.driverDocument}`} · {t('window', { slot: `${hm(visit.startsAt, TZ)}–${hm(visit.endsAt, TZ, true)}` })}
                    {visit.method && ` · ${t('identifiedBy', { method: t(`methods.${visit.method}`) })}`}
                  </div>
                </div>
                <span className={`gate-verdict gate-verdict--${visit.verdict}`}>{t(`verdict.${visit.verdict}`)}</span>
              </div>
              {visit.stage === 'in' && visit.driverApp && (
                <div className="note gate-call-note">
                  📱 {visit.calledAt ? t('call.calledAt', { time: hm(visit.calledAt, TZ), lane: visit.calledLane ?? '—' }) : t('call.hint')}
                </div>
              )}
              {visit.counterReason && (
                <div className="note note--warn">{t('counterAt', { type: t(`counterTypes.${visit.counterType ?? 'standard'}`), reason: visit.counterReason })}</div>
              )}

              <section className="gate-section">
                <h3 className="section-title">{t('sections.checks')}</h3>
                <CheckList checks={visit.checks} />
              </section>

              <section className="gate-section">
                <h3 className="section-title">{t('sections.inspection')}</h3>
                {readItems.length === 0 && (
                  <p className="muted small">{visit.stage === 'in' && visit.direction !== 'in' ? t('entersEmpty', { units: units || '—' }) : visit.stage === 'out' ? t('leavesEmpty') : t('nothingToRead')}</p>
                )}
                {readItems.map((it) => {
                  const x = inputs[it.itemId];
                  if (!x) return null;
                  return (
                    <div key={it.itemId} className="gate-item">
                      <div className="form-grid form-grid--flush form-grid--3">
                        <label className="field">
                          <span>{t('fields.containerRead')}</span>
                          <input className="input mono" maxLength={11} value={x.containerRead} placeholder={it.containerNumber ?? t('fields.anyEmpty')} onChange={(e) => setIn(it.itemId, { containerRead: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} />
                        </label>
                        <label className="field">
                          <span>
                            {t('fields.sealRead')}
                            {it.sealExpected && <span className="muted"> ({t('fields.sealExpected', { seal: it.sealExpected })})</span>}
                          </span>
                          <input className="input mono" maxLength={30} value={x.sealRead} onChange={(e) => setIn(it.itemId, { sealRead: e.target.value.toUpperCase() })} />
                        </label>
                        {it.weigh ? (
                          <label className="field">
                            <span>{t('fields.scaleKg')}</span>
                            <input className="input" inputMode="numeric" value={x.scaleKg} onChange={(e) => setIn(it.itemId, { scaleKg: e.target.value.replace(/\D/g, '') })} />
                            {it.vgmKg !== null && <small className="muted">{t('fields.vgm', { vgm: fmt.number(it.vgmKg) })}</small>}
                          </label>
                        ) : (
                          <span />
                        )}
                      </div>
                      <div className="gate-damages" role="group" aria-label={t('fields.damages')}>
                        <span className="muted small">{t('fields.damages')}:</span>
                        {DAMAGE_PARTS.map((p) => {
                          const on = x.damages.includes(p);
                          return (
                            <button key={p} type="button" aria-pressed={on} className={`day-chip${on ? ' day-chip--on' : ''}`} onClick={() => setIn(it.itemId, { damages: on ? x.damages.filter((d) => d !== p) : [...x.damages, p] })}>
                              {t(`damageParts.${p}`)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </section>

              {visit.stage === 'in' && (
                <section className="gate-section gate-dest">
                  <h3 className="section-title">{t('sections.destination')}</h3>
                  <div className="strong">{visit.operationTypeName}</div>
                  <div className="gate-dest__place">{visit.destination ?? '—'}</div>
                  {units && <div className="muted small mono">{units}</div>}
                </section>
              )}

              {visit.stage && (
                <div className="gate-actions">
                  <button type="button" className="btn btn-primary btn-big" disabled={busy || visit.verdict === 'blocked'} onClick={() => void pass()}>
                    {visit.stage === 'out' ? t('actions.gateOut') : visit.verdict === 'warning' ? t('actions.gateInWarn') : t('actions.gateIn')}
                  </button>
                  {visit.stage === 'in' && visit.driverApp && lane?.direction === 'in' && (
                    <button type="button" className="btn" disabled={busy} onClick={() => void callDriver()}>
                      📱 {visit.calledAt ? t('call.again') : t('call.button', { lane: lane.name })}
                    </button>
                  )}
                  {visit.stage === 'in' && (
                    <>
                      <button type="button" className="btn" disabled={busy} onClick={() => setMode(mode === 'counter' ? 'none' : 'counter')}>
                        {t('actions.counter')}
                      </button>
                      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setMode(mode === 'reject' ? 'none' : 'reject')}>
                        {t('actions.reject')}
                      </button>
                    </>
                  )}
                  {visit.verdict === 'blocked' && canOverride && (
                    <button type="button" className="btn" disabled={busy} onClick={() => setMode(mode === 'override' ? 'none' : 'override')}>
                      {t('actions.override')}
                    </button>
                  )}
                </div>
              )}
              {mode !== 'none' && (
                <div className="appt-panel__box gate-box">
                  {mode === 'counter' && (
                    <select className="input" value={counterType} aria-label={t('actions.counter')} onChange={(e) => setCounterType(e.target.value)}>
                      {COUNTER_TYPES.map((c) => (
                        <option key={c} value={c}>
                          {t(`counterTypes.${c}`)}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    className="input"
                    placeholder={mode === 'override' ? t('actions.overrideReason') : t('actions.reason')}
                    aria-label={mode === 'override' ? t('actions.overrideReason') : t('actions.reason')}
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  {mode === 'override' && <small className="muted">{t('actions.overrideHint')}</small>}
                  <div className="button-row">
                    <button type="button" className="btn btn-small" onClick={() => setMode('none')}>
                      {t('actions.back')}
                    </button>
                    <button
                      type="button"
                      className={`btn btn-small ${mode === 'reject' ? 'btn-danger-solid' : 'btn-primary'}`}
                      disabled={busy || reason.trim().length < (mode === 'override' ? 5 : 3)}
                      onClick={() => void (mode === 'override' ? pass(reason) : send(mode))}
                    >
                      {t('actions.confirm')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* movimentos */}
        <aside className="card gate-activity">
          <div className="gate-stats">
            <div>
              <strong>{activity.data?.stats.in ?? '–'}</strong>
              <span className="muted small">{t('stats.in')}</span>
            </div>
            <div>
              <strong>{activity.data?.stats.avgTurnMin != null ? t('stats.min', { count: activity.data.stats.avgTurnMin }) : '–'}</strong>
              <span className="muted small">{t('stats.avg')}</span>
            </div>
            <div>
              <strong>{activity.data?.stats.rejected ?? '–'}</strong>
              <span className="muted small">{t('stats.rejected')}</span>
            </div>
            <div>
              <strong>{activity.data?.stats.inYard ?? '–'}</strong>
              <span className="muted small">{t('stats.inYard')}</span>
            </div>
          </div>
          <div className="gate-col__head">
            <strong>{t('activity.title')}</strong>
          </div>
          {activity.data?.recent.length === 0 && <p className="muted small pad">{t('activity.empty')}</p>}
          <ul className="gate-events">
            {activity.data?.recent.map((e, i) => (
              <li key={i} className={`gate-event gate-event--${e.kind}`}>
                <div>
                  <strong className="mono">{e.plate ?? '—'}</strong>
                  <span className="muted small"> · {hm(e.at, TZ)}</span>
                </div>
                <div className="small">
                  {e.kind === 'in' && t('activity.in')}
                  {e.kind === 'out' && t('activity.out', { min: e.detail ?? '—' })}
                  {e.kind === 'rejected' && t('activity.rejected', { reason: e.detail ?? '' })}
                  {e.kind === 'counter' && t('activity.counter', { reason: e.detail ?? '' })}
                  {e.overridden && <span className="tag tag--prio"> {t('activity.override')}</span>}
                </div>
                <div className="muted small">
                  {e.reference} · {e.operationTypeName}
                </div>
              </li>
            ))}
          </ul>
        </aside>
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

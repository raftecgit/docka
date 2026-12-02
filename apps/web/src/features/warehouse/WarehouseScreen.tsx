'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { WH_TABS, usesContainer, type WhBoard, type WhDock, type WhJob, type WhTab, type WhYardSlot } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { addDays, hm, todayIn } from '../slots/ztime';
import JobDrawer from './JobDrawer';

const TZ = 'America/Sao_Paulo';
const YARD_STATES: WhYardSlot['state'][] = ['wait', 'atDock', 'customs', 'empty', 'emptyDone', 'stuffed'];

export default function WarehouseScreen({ defaultFacilityId }: { defaultFacilityId: string | null }) {
  const t = useTranslations('warehouse');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();

  const facilities = useLoader<{ id: string; label: string }[]>(() => apiRequest(locale, '/warehouse/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState('');
  useEffect(() => {
    const list = facilities.data;
    if (!facilityId && list?.length) setFacilityId((list.find((f) => f.id === defaultFacilityId) ?? list[0]).id);
  }, [facilities.data, facilityId, defaultFacilityId]);
  const [date, setDate] = useState(() => todayIn(TZ));
  const board = useLoader<WhBoard | null>(
    () => (facilityId ? apiRequest(locale, `/warehouse?facilityId=${facilityId}&date=${date}`) : Promise.resolve(null)),
    [locale, facilityId, date],
  );
  useEffect(() => {
    const h = setInterval(() => void board.reload(), 60000);
    return () => clearInterval(h);
  });

  const [tab, setTab] = useState<WhTab>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [dockSel, setDockSel] = useState<string | null>(null);
  const [slotSel, setSlotSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [vols, setVols] = useState('');
  const [reason, setReason] = useState('');
  const [ask, setAsk] = useState<'block' | 'cancel' | 'dock' | null>(null);
  const [drawer, setDrawer] = useState(false);

  const d = board.data;
  const tz = d?.timezone ?? TZ;
  const jobs = d?.jobs ?? [];
  useEffect(() => {
    if (jobs.length && !jobs.some((j) => j.id === sel)) setSel((jobs.find((j) => j.state === 'running') ?? jobs.find((j) => j.state !== 'done') ?? jobs[0]).id);
  }, [jobs, sel]);
  useEffect(() => {
    setAsk(null);
    setReason('');
    setVols('');
  }, [sel, dockSel]);

  const rows = useMemo(() => jobs.filter((j) => tab === 'all' || (tab === 'scheduled' ? j.state === 'scheduled' || j.state === 'blocked' : j.state === tab)), [jobs, tab]);
  const count = (k: WhTab) => (k === 'all' ? jobs.length : jobs.filter((j) => (k === 'scheduled' ? j.state === 'scheduled' || j.state === 'blocked' : j.state === k)).length);
  const job = jobs.find((j) => j.id === sel) ?? null;
  const dockOf = (id: string | null) => d?.docks.find((x) => x.id === id) ?? null;
  const num = (n: number) => fmt.number(n, { maximumFractionDigits: 2 });
  const pct = (j: WhJob) => (j.qtyPlanned ? Math.round((j.qtyDone / j.qtyPlanned) * 100) : 0);
  const uom = (j: WhJob) => t(`uoms.${j.uom}`, { count: j.qtyPlanned });
  const blockText = (b: WhJob['blocks'][number]) =>
    b.kind === 'manual' ? (b.text ?? '') : b.code && tAll.has(`appointments.holds.${b.code}`) ? t(`blocks.${b.kind}`, { type: tAll(`appointments.holds.${b.code}`) }) : t(`blocks.${b.kind}`, { type: b.code ?? '' });
  const where = (j: WhJob) => {
    if (j.container) return j.state === 'running' ? t('pos.atDock', { dock: j.dock ?? '' }) : j.yardSlot ? t('pos.yard', { slot: j.yardSlot }) : '—';
    if (j.state === 'running') return t('pos.atDock', { dock: j.dock ?? '' });
    if (j.state === 'done') return t('pos.left');
    if (j.truckStatus) return t(`truck.${j.truckStatus}`);
    return t('pos.expected');
  };

  const act = async (path: string, body: unknown, done: string) => {
    if (!job) return;
    setBusy(true);
    try {
      await apiRequest(locale, `/warehouse/jobs/${job.id}/${path}`, { method: 'POST', body });
      setToast(done);
      setAsk(null);
      setReason('');
      setVols('');
      await board.reload();
    } catch (e) {
      setToast(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };
  const dockAct = async (dock: WhDock, status: 'available' | 'maintenance') => {
    setBusy(true);
    try {
      await apiRequest(locale, `/warehouse/docks/${dock.id}/status`, { method: 'POST', body: { status, reason } });
      setToast(t(status === 'maintenance' ? 'docks.blockedMsg' : 'docks.freedMsg', { dock: dock.short }));
      setAsk(null);
      setReason('');
      await board.reload();
    } catch (e) {
      setToast(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  const freeDocks = job
    ? (d?.docks ?? []).filter((x) => x.status !== 'maintenance' && x.status !== 'blocked' && !x.runningJobId && !x.reservedJobId && x.kind === (usesContainer(job.jobType) ? 'container' : 'truck'))
    : [];
  const k = d?.kpis;
  const kpis = k
    ? [
        { key: 'jobs', value: num(k.jobs), note: t('kpi.jobsNote', { count: k.done }), warn: false },
        { key: 'running', value: num(k.running), note: t('kpi.runningNote', { count: k.runningDocks }), warn: false },
        { key: 'waitingDock', value: num(k.waitingDock), note: t('kpi.waitingDockNote'), warn: false },
        { key: 'blocked', value: num(k.blocked), note: t('kpi.blockedNote'), warn: k.blocked > 0 },
        { key: 'occupancy', value: k.locationsTotal ? `${Math.round((k.locationsUsed / k.locationsTotal) * 100)}%` : '—', note: t('kpi.occupancyNote', { used: k.locationsUsed, total: k.locationsTotal }), warn: false },
        { key: 'yard', value: `${k.yardUsed} / ${k.yardTotal}`, note: t('kpi.yardNote', { count: k.yardTotal - k.yardUsed }), warn: false },
      ]
    : [];
  const selDock = dockOf(dockSel);
  const slot = d?.yard.rows.flatMap((r) => r.slots).find((s) => s.unitId === slotSel) ?? null;

  const dockState = (x: WhDock) => (x.status === 'maintenance' || x.status === 'blocked' ? 'blocked' : x.runningJobId ? 'running' : x.reservedJobId ? 'reserved' : 'free');

  return (
    <section className="content content--wide wh">
      <div className="page-head">
        <div>
          <h1>{d?.warehouse ?? t('title')}</h1>
          <p className="muted">
            {t('subtitle')} · <span className="date-label">{fmt.dateTime(new Date(`${date}T12:00:00`), { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })}</span>
            {d && date === todayIn(tz) && ` · ${hm(new Date().toISOString(), tz)}`}
          </p>
        </div>
        <div className="page-head__actions">
          <a className="btn btn-small" href={`/${locale}/armazem/layout`}>
            ◆ {t('layout3d')}
          </a>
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
          <div className="day-nav">
            <button type="button" className="btn btn-small" aria-label={t('prevDay')} onClick={() => setDate(addDays(date, -1))}>
              ‹
            </button>
            <button type="button" className="btn btn-small" disabled={date === todayIn(tz)} onClick={() => setDate(todayIn(tz))}>
              {tAll('common.today')}
            </button>
            <button type="button" className="btn btn-small" aria-label={t('nextDay')} onClick={() => setDate(addDays(date, 1))}>
              ›
            </button>
          </div>
          <button type="button" className="btn btn-primary" disabled={!d} onClick={() => setDrawer(true)}>
            + {t('newJob')}
          </button>
        </div>
      </div>
      {(facilities.error || board.error) && <div className="alert alert-error">{tr((facilities.error ?? board.error)!)}</div>}
      {facilities.data && facilities.data.length === 0 && <div className="card pad muted">{t('noWarehouse')}</div>}

      {d && (
        <>
          <div className="dash-kpis">
            {kpis.map((x) => (
              <div key={x.key} className="card kpi">
                <div className="muted small">{t(`kpi.${x.key}`)}</div>
                <div className={`kpi__value${x.warn ? ' kpi__value--warn' : ''}`}>{x.value}</div>
                <div className={`small kpi__note${x.warn ? ' kpi__note--warn' : ''}`}>{x.note}</div>
              </div>
            ))}
          </div>

          {/* docas */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <strong>{t('docks.title')}</strong>
              <div className="wh-legend small">
                {(['running', 'reserved', 'free', 'blocked'] as const).map((s) => (
                  <span key={s}>
                    <i className={`wh-dock-sw wh-dock-sw--${s}`} /> {t(`docks.${s}`)}
                  </span>
                ))}
              </div>
            </div>
            <div className="wh-docks">
              {d.docks.map((x) => {
                const st = dockState(x);
                const j = jobs.find((y) => y.id === (x.runningJobId ?? x.reservedJobId)) ?? null;
                return (
                  <button
                    key={x.id}
                    type="button"
                    className={`wh-dock wh-dock--${st}${dockSel === x.id ? ' wh-dock--sel' : ''}`}
                    aria-label={`${x.name}: ${t(`docks.${st}`)}${j ? `, ${j.number}` : ''}`}
                    onClick={() => {
                      setDockSel(x.id);
                      if (j) setSel(j.id);
                    }}
                  >
                    <span className="wh-dock__id">
                      {x.short} <span className="small">{t(`docks.kind.${x.kind}`)}</span>
                    </span>
                    {st === 'blocked' ? (
                      <>
                        <strong>{t('docks.blocked')}</strong>
                        <span className="small">{x.statusReason ?? ''}</span>
                      </>
                    ) : st === 'running' && j ? (
                      <>
                        <strong>
                          {t(`types.${j.jobType}`)} · {j.container ?? j.vehiclePlate ?? j.number}
                        </strong>
                        <span className="small">{j.client}</span>
                        <span className="wh-dock__bar">
                          <i style={{ width: `${pct(j)}%` }} />
                        </span>
                        <span className="small">
                          {num(j.qtyDone)} / {num(j.qtyPlanned)} · {pct(j)}%
                        </span>
                      </>
                    ) : st === 'reserved' && j ? (
                      <>
                        <strong>{t('docks.reservedAt', { time: hm(j.scheduledAt, tz) })}</strong>
                        <span className="small">
                          {t(`types.${j.jobType}`)} · {j.container ?? j.vehiclePlate ?? j.number}
                        </span>
                      </>
                    ) : (
                      <strong>{t('docks.free')}</strong>
                    )}
                  </button>
                );
              })}
            </div>
            {selDock && !selDock.runningJobId && (
              <div className="wh-dockbar small">
                <span>
                  {selDock.name}: {t(`docks.${dockState(selDock)}`)}
                  {selDock.statusReason ? ` · ${selDock.statusReason}` : ''}
                </span>
                {dockState(selDock) === 'blocked' ? (
                  <button type="button" className="btn btn-small" disabled={busy} onClick={() => void dockAct(selDock, 'available')}>
                    {t('docks.unblock')}
                  </button>
                ) : ask === 'dock' ? (
                  <>
                    <input className="input input--small" placeholder={t('docks.reason')} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} aria-label={t('docks.reason')} />
                    <button type="button" className="btn btn-small btn-danger" disabled={busy || reason.trim().length < 3} onClick={() => void dockAct(selDock, 'maintenance')}>
                      {t('docks.block')}
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk('dock')}>
                    {t('docks.blockAsk')}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* trabalhos do dia */}
          <div className="card dash-card wh-jobs">
            <div className="dash-card__head">
              <strong>{t('jobs.title')}</strong>
              <div className="type-chips" role="tablist" aria-label={t('jobs.title')}>
                {WH_TABS.map((x) => (
                  <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(x)}>
                    {t(`tabs.${x}`)} <span className="muted">{count(x)}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="intg-split wh-split">
              <div className="table-wrap">
                {rows.length === 0 ? (
                  <p className="muted pad">{jobs.length ? tAll('common.noResults') : t('jobs.empty')}</p>
                ) : (
                  <table className="table table--compact intg-table">
                    <thead>
                      <tr>
                        <th>{t('jobs.time')}</th>
                        <th>{t('jobs.job')}</th>
                        <th>{t('jobs.cargo')}</th>
                        <th>{t('jobs.client')}</th>
                        <th>{t('jobs.unit')}</th>
                        <th>{t('jobs.dock')}</th>
                        <th>{t('jobs.progress')}</th>
                        <th>{t('jobs.status')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((j) => (
                        <tr key={j.id} className={j.id === sel ? 'is-on' : undefined} tabIndex={0} onClick={() => setSel(j.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(j.id)}>
                          <td className="strong">{hm(j.scheduledAt, tz)}</td>
                          <td>
                            <span className={`badge badge--wh-${j.jobType}`}>{t(`types.${j.jobType}`)}</span>
                            <div className="mono small">{j.number}</div>
                          </td>
                          <td>
                            {j.cargo ?? '—'}
                            <div className="muted small">{j.doc ?? ''}</div>
                          </td>
                          <td>{j.client ?? '—'}</td>
                          <td>
                            <span className="mono">{j.container ?? j.vehiclePlate ?? '—'}</span>
                            <div className="muted small">{where(j)}</div>
                          </td>
                          <td>{j.dock ?? '—'}</td>
                          <td className="nowrap">
                            <span className="vx-pct">
                              <i style={{ width: `${pct(j)}%` }} />
                            </span>
                            <span className="small">
                              {num(j.qtyDone)} / {num(j.qtyPlanned)}
                            </span>
                          </td>
                          <td>
                            <span className={`badge badge--wh-st-${j.state}`}>{t(`states.${j.state}`)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* trabalho selecionado */}
              <div className="intg-detail wh-detail">
                {job && (
                  <>
                    <div>
                      <div className="small muted">{t('jobs.selected')}</div>
                      <div className="strong">
                        {t(`types.${job.jobType}`)} · {job.number}
                      </div>
                      <div className="small muted">
                        {hm(job.scheduledAt, tz)} · {job.client ?? '—'}
                      </div>
                    </div>
                    <dl className="wh-dl">
                      <dt>{t('jobs.cargo')}</dt>
                      <dd>
                        {job.cargo ?? '—'} · {num(job.qtyPlanned)} {uom(job)}
                        {job.isDangerous && <span className="badge badge--blocked"> IMO</span>}
                        {job.needsCold && <span className="badge badge--role"> {t('jobs.cold')}</span>}
                        {job.lotNumber && <div className="muted small mono">{job.lotNumber}</div>}
                      </dd>
                      <dt>{t('jobs.doc')}</dt>
                      <dd>{job.doc ?? '—'}</dd>
                      <dt>{t('jobs.unit')}</dt>
                      <dd>
                        <span className="mono">{job.container ? `${job.container}${job.containerIso ? ` · ${job.containerIso}` : ''}` : (job.vehiclePlate ?? '—')}</span>
                        {job.appointmentRef && <span className="muted small"> · {job.appointmentRef}</span>}
                      </dd>
                      <dt>{t('jobs.position')}</dt>
                      <dd>{where(job)}</dd>
                      <dt>{t(job.jobType === 'receive' || job.jobType === 'unstuff' ? 'jobs.destination' : 'jobs.origin')}</dt>
                      <dd>{job.area ?? '—'}</dd>
                      <dt>{t('jobs.team')}</dt>
                      <dd>{job.team || '—'}</dd>
                    </dl>
                    {job.blocks.length > 0 && job.state === 'blocked' && (
                      <div className="alert alert-error small">
                        <strong>{t('jobs.blockedTitle')}</strong> {job.blocks.map(blockText).join(' · ')}
                      </div>
                    )}
                    <div>
                      <div className="small muted">{t('jobs.progress')}</div>
                      <span className="wh-bar">
                        <i style={{ width: `${pct(job)}%` }} />
                      </span>
                      <div className="small">
                        {num(job.qtyDone)} / {num(job.qtyPlanned)} {uom(job)} · {pct(job)}%
                      </div>
                    </div>

                    {/* ações */}
                    {job.state !== 'done' && (
                      <div className="stack">
                        {(job.state === 'scheduled' || job.state === 'blocked') && !job.dockId && job.state !== 'blocked' && (
                          <div className="wh-free">
                            <span className="small muted">{t('actions.assign')}</span>
                            {freeDocks.length === 0 && <span className="small muted">{t('actions.noFreeDock')}</span>}
                            {freeDocks.map((x) => (
                              <button key={x.id} type="button" className="btn btn-small" disabled={busy} onClick={() => void act('dock', { dockId: x.id }, t('actions.assigned', { dock: x.short, job: job.number }))}>
                                {x.short}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="row-actions">
                          {job.state === 'scheduled' && job.dockId && (
                            <>
                              <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => void act('start', {}, t('actions.started', { job: job.number, dock: job.dock ?? '' }))}>
                                {t('actions.start', { dock: job.dock ?? '' })}
                              </button>
                              <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => void act('dock', { dockId: null }, t('actions.unassigned', { job: job.number }))}>
                                {t('actions.unassign')}
                              </button>
                            </>
                          )}
                          {job.state === 'running' && (
                            <>
                              <span className="wh-vols">
                                <input
                                  className="input input--small"
                                  type="number"
                                  min={1}
                                  value={vols}
                                  placeholder={t('actions.volsPlaceholder')}
                                  aria-label={t('actions.vols')}
                                  onChange={(e) => setVols(e.target.value)}
                                />
                                <button type="button" className="btn btn-small" disabled={busy || !(Number(vols) > 0)} onClick={() => void act('progress', { qty: Number(vols) }, t('actions.volsDone', { count: Number(vols) }))}>
                                  {t('actions.vols')}
                                </button>
                              </span>
                              <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => void act('finish', {}, t(`actions.finished.${job.jobType}`, { job: job.number, dock: job.dock ?? '', area: job.area ?? '' }))}>
                                {t('actions.finish')}
                              </button>
                            </>
                          )}
                        </div>
                        {job.state !== 'running' && (
                          <div className="row-actions">
                            {job.blocks.some((b) => b.kind === 'manual') ? (
                              <button type="button" className="btn btn-small" disabled={busy} onClick={() => void act('unblock', {}, t('actions.unblocked', { job: job.number }))}>
                                {t('actions.unblock')}
                              </button>
                            ) : (
                              ask !== 'block' && (
                                <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk('block')}>
                                  {t('actions.block')}
                                </button>
                              )
                            )}
                            {ask !== 'cancel' && (
                              <button type="button" className="btn btn-small btn-ghost btn-danger" onClick={() => setAsk('cancel')}>
                                {t('actions.cancel')}
                              </button>
                            )}
                          </div>
                        )}
                        {(ask === 'block' || ask === 'cancel') && (
                          <div className="wh-ask">
                            <input className="input input--small" value={reason} maxLength={300} placeholder={t(`actions.${ask}Reason`)} aria-label={t(`actions.${ask}Reason`)} onChange={(e) => setReason(e.target.value)} />
                            <button
                              type="button"
                              className={`btn btn-small ${ask === 'cancel' ? 'btn-danger' : 'btn-primary'}`}
                              disabled={busy || reason.trim().length < 3}
                              onClick={() => void act(ask, { reason }, t(ask === 'cancel' ? 'actions.cancelled' : 'actions.blockedMsg', { job: job.number }))}
                            >
                              {t(ask === 'cancel' ? 'actions.cancelConfirm' : 'actions.blockConfirm')}
                            </button>
                            <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk(null)}>
                              {tAll('common.cancel')}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {job.state === 'done' && job.finishedAt && <p className="small muted">{t('jobs.doneAt', { time: hm(job.finishedAt, tz) })}</p>}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* pátio reservado */}
          {d.yard.area && (
            <div className="card dash-card">
              <div className="dash-card__head">
                <strong>{d.yard.area}</strong>
                <div className="wh-legend small">
                  {YARD_STATES.map((s) => (
                    <span key={s}>
                      <i className={`wh-slot-sw wh-slot--${s}`} /> {t(`yard.${s}`)}
                    </span>
                  ))}
                </div>
              </div>
              <div className="wh-yard-wrap">
                <div className="wh-yard" role="grid" aria-label={d.yard.area}>
                  {d.yard.rows.map((r) => (
                    <div key={r.id} className="wh-yard__row" role="row">
                      <span className="wh-yard__label small muted">{t('yard.row', { row: r.id })}</span>
                      {r.slots.map((s) => (
                        <button
                          key={s.unitId}
                          type="button"
                          role="gridcell"
                          className={`wh-slot wh-slot--${s.state}${slotSel === s.unitId ? ' wh-slot--sel' : ''}`}
                          aria-label={`${s.code}: ${s.container ? `${s.container}, ${t(`yard.${s.state}`)}` : t('yard.free')}`}
                          onClick={() => setSlotSel(s.unitId)}
                        >
                          <span className="small mono">{s.container ? `${s.container.slice(0, 4)}…${s.container.slice(-3)}` : t('yard.freeShort')}</span>
                          {s.iso && <span className="wh-slot__iso">{s.iso}</span>}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
                <div className="wh-slot-detail">
                  {slot ? (
                    <>
                      <div className="small muted">{t('yard.position', { code: slot.code })}</div>
                      <div className="strong mono">{slot.container ? `${slot.container}${slot.iso ? ` · ${slot.iso}` : ''}` : t('yard.free')}</div>
                      <div className="small">{slot.container ? t(`yard.${slot.state}`) : t('yard.freeText')}</div>
                      {slot.jobId && (
                        <button
                          type="button"
                          className="link-btn small"
                          onClick={() => {
                            setTab('all');
                            setSel(slot.jobId);
                          }}
                        >
                          {t('yard.openJob', { job: slot.jobNumber ?? '' })}
                        </button>
                      )}
                    </>
                  ) : (
                    <p className="small muted">{t('yard.pick')}</p>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {drawer && d && (
        <JobDrawer
          facilityId={d.facilityId}
          date={date}
          tz={tz}
          onClose={() => setDrawer(false)}
          onSaved={async (j) => {
            setDrawer(false);
            setToast(t('created', { job: j.number }));
            setTab('all');
            await board.reload();
            setSel(j.id);
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

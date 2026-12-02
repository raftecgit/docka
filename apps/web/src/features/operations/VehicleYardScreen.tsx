'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { VEHICLE_TABS, type LaneVehicle, type Ramp, type TruckOp, type VehicleBoard, type VehicleOpDetail, type VinSearch } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { addDays, hm, todayIn } from '../slots/ztime';
import VehicleOpDrawer from './VehicleOpDrawer';
import { TZ, errText, useFacilityDay } from './useFacilityDay';

type Tab = (typeof VEHICLE_TABS)[number];
const inTab = (o: TruckOp, tab: Tab) => tab === 'all' || (tab === 'waiting' ? ['scheduled', 'waiting', 'blocked'].includes(o.state) : tab === 'running' ? o.status === 'running' : o.status === 'done');

export default function VehicleYardScreen({ defaultFacilityId }: { defaultFacilityId: string | null }) {
  const t = useTranslations('vehicleYard');
  const tO = useTranslations('operations');
  const tAll = useTranslations();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();
  const { locale, facilities, facilityId, setFacilityId, date, setDate, board } = useFacilityDay<VehicleBoard>(defaultFacilityId, '/vehicle-yard');
  const d = board.data;
  const tz = d?.timezone ?? TZ;
  const ops = d?.ops ?? [];

  const [tab, setTab] = useState<Tab>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [rampSel, setRampSel] = useState<string | null>(null);
  const [laneSel, setLaneSel] = useState<string | null>(null);
  const [spotSel, setSpotSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<'block' | 'cancel' | 'damage' | 'ramp' | null>(null);
  const [reason, setReason] = useState('');
  const [dmg, setDmg] = useState({ damageType: '', location: '', severity: 'minor' });
  const [drawer, setDrawer] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<VinSearch | null>(null);

  useEffect(() => {
    if (ops.length && !ops.some((o) => o.id === sel)) setSel((ops.find((o) => o.status === 'running') ?? ops[0]).id);
  }, [ops, sel]);
  useEffect(() => {
    if (!laneSel && d?.lanes.length) setLaneSel((d.lanes.find((l) => l.count > 0) ?? d.lanes[0]).id);
  }, [d, laneSel]);
  useEffect(() => {
    setAsk(null);
    setReason('');
  }, [sel, rampSel]);

  const detail = useLoader<VehicleOpDetail | null>(() => (sel ? apiRequest(locale, `/vehicle-yard/ops/${sel}`) : Promise.resolve(null)), [locale, sel, d]);
  const laneList = useLoader<LaneVehicle[]>(() => (laneSel ? apiRequest(locale, `/vehicle-yard/lanes/${laneSel}`) : Promise.resolve([])), [locale, laneSel, d]);
  const op = detail.data;
  const rows = useMemo(() => ops.filter((o) => inTab(o, tab)), [ops, tab]);
  const num = (n: number) => fmt.number(n);
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
  const blockText = (b: TruckOp['blocks'][number]) => (b.text ? b.text : tAll(b.code as never, (b.values ?? {}) as never));

  const run = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    try {
      await apiRequest(locale, path, { method: 'POST', body });
      setToast(done);
      setAsk(null);
      setReason('');
      await board.reload();
    } catch (e) {
      setToast(errText(e, tr));
    } finally {
      setBusy(false);
    }
  };
  const act = (path: string, body: unknown, done: string) => (op ? run(`/vehicle-yard/ops/${op.id}/${path}`, body, done) : Promise.resolve());

  const search = async () => {
    if (q.trim().length < 4) return;
    try {
      setFound(await apiRequest<VinSearch>(locale, `/vehicle-yard/search?q=${encodeURIComponent(q.trim())}`));
    } catch (e) {
      setToast(errText(e, tr));
    }
  };

  const rampState = (r: Ramp) => (r.status === 'maintenance' || r.status === 'blocked' ? 'blocked' : r.opId ? 'running' : 'free');
  const freeRamps = (d?.ramps ?? []).filter((r) => rampState(r) === 'free');
  const k = d?.kpis;
  const kpis = k
    ? [
        { key: 'inTerminal', value: num(k.inTerminal), note: t('kpi.inTerminalNote', { count: k.waiting }) },
        { key: 'unloaded', value: num(k.unloaded), note: t('kpi.unloadedNote') },
        { key: 'loaded', value: num(k.loaded), note: t('kpi.loadedNote') },
        { key: 'areaA', value: `${pct(k.laneUsed, k.laneCapacity)}%`, note: t('kpi.areaANote', { used: k.laneUsed, total: k.laneCapacity }) },
        { key: 'areaB', value: `${k.heavyUsed} / ${k.heavyTotal}`, note: t('kpi.areaBNote') },
        { key: 'damages', value: num(k.damages), note: t('kpi.damagesNote'), warn: k.damages > 0 },
      ]
    : [];
  const ramp = d?.ramps.find((r) => r.id === rampSel) ?? null;
  const lane = d?.lanes.find((l) => l.id === laneSel) ?? null;
  const spot = d?.heavy.rows.flatMap((r) => r.spots).find((s) => s.id === spotSel) ?? null;
  const when = (o: TruckOp) =>
    o.status === 'done' ? t('when.left', { time: hm(o.leftAt ?? o.finishedAt ?? o.scheduledAt, tz) }) : o.status === 'running' ? t('when.ramp', { time: hm(o.startedAt ?? o.scheduledAt, tz) }) : o.arrivedAt ? t('when.preGate', { time: hm(o.arrivedAt, tz) }) : t('when.scheduled', { time: hm(o.scheduledAt, tz) });

  return (
    <section className="content content--wide ops">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            {t('subtitle')} · {fmt.dateTime(new Date(`${date}T12:00:00`), { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })}
          </p>
        </div>
        <div className="page-head__actions">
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
            <button type="button" className="btn btn-small" aria-label={tO('prevDay')} onClick={() => setDate(addDays(date, -1))}>
              ‹
            </button>
            <button type="button" className="btn btn-small" disabled={date === todayIn(tz)} onClick={() => setDate(todayIn(tz))}>
              {tAll('common.today')}
            </button>
            <button type="button" className="btn btn-small" aria-label={tO('nextDay')} onClick={() => setDate(addDays(date, 1))}>
              ›
            </button>
          </div>
          <form
            className="ops-search"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <input className="input mono" value={q} maxLength={17} placeholder={t('search')} aria-label={t('search')} onChange={(e) => setQ(e.target.value.toUpperCase())} />
            <button type="submit" className="btn">
              {t('searchBtn')}
            </button>
          </form>
          <button type="button" className="btn btn-primary" disabled={!d} onClick={() => setDrawer(true)}>
            + {t('new')}
          </button>
        </div>
      </div>
      {(facilities.error || board.error) && <div className="alert alert-error">{tr((facilities.error ?? board.error)!)}</div>}
      {found && (
        <div className="card pad ops-found">
          <div className="row-actions">
            <strong>{t('found', { count: found.length })}</strong>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setFound(null)}>
              ✕
            </button>
          </div>
          {found.map((v) => (
            <div key={v.id} className="small">
              <span className="mono strong">{v.vin}</span> · {v.model ?? '—'} · {t(`vstatus.${v.status}`)}
              {v.where && ` · ${t('at', { where: v.where })}`}
              {v.vessel && ` · ${v.vessel}`}
              {!v.released && <span className="badge badge--wh-st-blocked"> {t('notReleased')}</span>}
              {v.op && <span className="muted"> · {v.op}</span>}
            </div>
          ))}
        </div>
      )}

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

          {/* rampas */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div>
                <strong>{t('ramps.title')}</strong>
                <div className="muted small">{t('ramps.hint')}</div>
              </div>
            </div>
            <div className="wh-docks">
              {d.ramps.map((r) => {
                const st = rampState(r);
                const o = ops.find((x) => x.id === r.opId);
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={`wh-dock wh-dock--${st}${rampSel === r.id ? ' wh-dock--sel' : ''}`}
                    aria-label={`${r.code}: ${t(`ramps.${st}`)}${o ? `, ${o.plate}` : ''}`}
                    onClick={() => {
                      setRampSel(r.id);
                      if (o) setSel(o.id);
                    }}
                  >
                    <span className="wh-dock__id">
                      {r.code} <span className="small">{t(`ramps.kind.${r.kind}`)}</span>
                    </span>
                    {st === 'blocked' ? (
                      <>
                        <strong>{t('ramps.blocked')}</strong>
                        <span className="small">{r.reason}</span>
                      </>
                    ) : o ? (
                      <>
                        <strong>
                          {o.plate} · {t(`dir.${o.direction}`)}
                        </strong>
                        <span className="small">{t('ramps.progress', { done: o.doneQty, total: o.plannedQty })}</span>
                        <span className="wh-dock__bar">
                          <i style={{ width: `${pct(o.doneQty, o.plannedQty)}%` }} />
                        </span>
                      </>
                    ) : (
                      <strong>{t('ramps.free')}</strong>
                    )}
                  </button>
                );
              })}
            </div>
            {ramp && !ramp.opId && (
              <div className="wh-dockbar small">
                <span>
                  {ramp.code}: {t(`ramps.${rampState(ramp)}`)}
                  {ramp.reason ? ` · ${ramp.reason}` : ''}
                </span>
                {rampState(ramp) === 'blocked' ? (
                  <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(`/vehicle-yard/ramps/${ramp.id}/status`, { status: 'available' }, tO('equipmentFreed', { equipment: ramp.code }))}>
                    {tO('unblockEquipment')}
                  </button>
                ) : ask === 'ramp' ? (
                  <>
                    <input className="input input--small" placeholder={tO('reason')} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} aria-label={tO('reason')} />
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      disabled={busy || reason.trim().length < 3}
                      onClick={() => void run(`/vehicle-yard/ramps/${ramp.id}/status`, { status: 'maintenance', reason }, tO('equipmentBlocked', { equipment: ramp.code }))}
                    >
                      {tO('blockEquipment')}
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk('ramp')}>
                    {tO('blockEquipmentAsk')}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* cegonhas */}
          <div className="card dash-card wh-jobs">
            <div className="dash-card__head">
              <strong>{t('ops.title')}</strong>
              <div className="type-chips" role="tablist" aria-label={t('ops.title')}>
                {VEHICLE_TABS.map((x) => (
                  <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(x)}>
                    {t(`tabs.${x}`)} <span className="muted">{ops.filter((o) => inTab(o, x)).length}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="intg-split wh-split">
              <div className="table-wrap">
                {rows.length === 0 ? (
                  <p className="muted pad">{ops.length ? tAll('common.noResults') : t('ops.empty')}</p>
                ) : (
                  <table className="table table--compact intg-table">
                    <thead>
                      <tr>
                        <th>{t('ops.truck')}</th>
                        <th>{t('ops.operation')}</th>
                        <th>{t('ops.carrier')}</th>
                        <th>{t('ops.lane')}</th>
                        <th>{t('ops.ramp')}</th>
                        <th>{t('ops.vehicles')}</th>
                        <th>{t('ops.status')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((o) => (
                        <tr key={o.id} className={o.id === sel ? 'is-on' : undefined} tabIndex={0} onClick={() => setSel(o.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(o.id)}>
                          <td>
                            <span className="mono strong">{o.plate}</span>
                            <div className="muted small">{when(o)}</div>
                          </td>
                          <td>
                            <span className={`badge badge--op-${o.direction}`}>{t(`dir.${o.direction}`)}</span>
                            <div className="small">{o.vessel ?? '—'}</div>
                          </td>
                          <td>
                            {o.carrier ?? '—'}
                            <div className="muted small">{o.driver ?? ''}</div>
                          </td>
                          <td>{o.lane ?? '—'}</td>
                          <td>{o.equipment ?? '—'}</td>
                          <td className="nowrap">
                            <span className="vx-pct">
                              <i style={{ width: `${pct(o.doneQty, o.plannedQty)}%` }} />
                            </span>
                            <span className="small">
                              {o.doneQty} / {o.plannedQty}
                              {o.damagedQty > 0 && ` · ${t('ops.damaged', { count: o.damagedQty })}`}
                            </span>
                          </td>
                          <td>
                            <span className={`badge badge--opst-${o.state}`}>{t(`states.${o.state}`)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="intg-detail wh-detail">
                {op && (
                  <>
                    <div className="intg-detail__head">
                      <div>
                        <div className="small muted">
                          {t('ops.selected')} · {op.number}
                        </div>
                        <div className="strong mono">{op.plate}</div>
                        <div className="small muted">
                          {t(`dir.${op.direction}`)} · {op.carrier ?? '—'} · {op.driver ?? '—'}
                        </div>
                      </div>
                      <span className={`badge badge--opst-${op.state}`}>{t(`states.${op.state}`)}</span>
                    </div>
                    {op.state === 'blocked' && (
                      <div className="alert alert-error small">
                        <strong>{tO('blockedTitle')}</strong> {op.blocks.map(blockText).join(' · ')}
                      </div>
                    )}
                    <dl className="wh-dl">
                      <dt>{t('ops.vessel')}</dt>
                      <dd>{op.vessel ?? '—'}</dd>
                      <dt>{t('ops.lane')}</dt>
                      <dd>{op.lane ?? t('ops.heavyAuto')}</dd>
                      <dt>{t('ops.ramp')}</dt>
                      <dd>{op.equipment ?? '—'}</dd>
                    </dl>
                    <div>
                      <div className="small strong">
                        {t('ops.vins')} · {op.doneQty} / {op.plannedQty}
                      </div>
                      <ul className="ops-vins">
                        {op.items.map((i) => (
                          <li key={i.id}>
                            <span className="mono small">{i.vin}</span>
                            <span className="small muted">{i.model ?? ''}</span>
                            <span className={`badge badge--vin-${i.status}`}>{t(`vin.${i.status}.${op.direction}`)}</span>
                            {!i.released && i.status === 'pending' && <span className="badge badge--wh-st-blocked">{t('notReleased')}</span>}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="stack">
                      {op.status === 'scheduled' && (
                        <div className="row-actions">
                          <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void act('arrive', {}, tO('arrived', { plate: op.plate }))}>
                            {tO('arrive')}
                          </button>
                        </div>
                      )}
                      {op.status === 'waiting' && op.state !== 'blocked' && (
                        <div className="wh-free">
                          <span className="small muted">{t('actions.assign')}</span>
                          {freeRamps.length === 0 && <span className="small muted">{t('actions.noFreeRamp')}</span>}
                          {freeRamps.map((r) => (
                            <button key={r.id} type="button" className="btn btn-small" disabled={busy} onClick={() => void act('ramp', { equipmentId: r.id }, t('actions.assigned', { plate: op.plate, ramp: r.code }))}>
                              {r.code}
                            </button>
                          ))}
                        </div>
                      )}
                      {op.status === 'running' && (
                        <div className="row-actions">
                          <button type="button" className="btn btn-small btn-primary" disabled={busy || op.items.every((i) => i.status !== 'pending')} onClick={() => void act('scan', {}, t('actions.scanned'))}>
                            {t('actions.scan')}
                          </button>
                          <button type="button" className="btn btn-small" disabled={busy || op.items.every((i) => i.status !== 'pending')} onClick={() => setAsk('damage')}>
                            {t('actions.damage')}
                          </button>
                          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void act('finish', {}, t('actions.finished', { plate: op.plate }))}>
                            {t('actions.finish')}
                          </button>
                        </div>
                      )}
                      {ask === 'damage' && (
                        <div className="wh-ask">
                          <input className="input input--small" placeholder={t('damage.type')} aria-label={t('damage.type')} value={dmg.damageType} maxLength={60} onChange={(e) => setDmg({ ...dmg, damageType: e.target.value })} />
                          <input className="input input--small" placeholder={t('damage.location')} aria-label={t('damage.location')} value={dmg.location} maxLength={60} onChange={(e) => setDmg({ ...dmg, location: e.target.value })} />
                          <select className="input input--small" aria-label={t('damage.severity')} value={dmg.severity} onChange={(e) => setDmg({ ...dmg, severity: e.target.value })}>
                            {['minor', 'major', 'critical'].map((s) => (
                              <option key={s} value={s}>
                                {t(`damage.severities.${s}`)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn btn-small btn-danger"
                            disabled={busy || dmg.damageType.trim().length < 2}
                            onClick={() => void act('damage', dmg, t(`actions.damaged.${op.direction}`)).then(() => setDmg({ damageType: '', location: '', severity: 'minor' }))}
                          >
                            {t('damage.save')}
                          </button>
                        </div>
                      )}
                      {['scheduled', 'waiting', 'at_bay'].includes(op.status) && (
                        <div className="row-actions">
                          {op.blocks.some((b) => b.code === 'operations.blocks.manual') ? (
                            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void act('unblock', {}, tO('unblocked', { plate: op.plate }))}>
                              {tO('unblock')}
                            </button>
                          ) : (
                            ask !== 'block' && (
                              <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk('block')}>
                                {tO('block')}
                              </button>
                            )
                          )}
                          {ask !== 'cancel' && (
                            <button type="button" className="btn btn-small btn-ghost btn-danger" onClick={() => setAsk('cancel')}>
                              {tO('cancel')}
                            </button>
                          )}
                        </div>
                      )}
                      {(ask === 'block' || ask === 'cancel') && (
                        <div className="wh-ask">
                          <input className="input input--small" value={reason} maxLength={300} placeholder={tO(`${ask}Reason`)} aria-label={tO(`${ask}Reason`)} onChange={(e) => setReason(e.target.value)} />
                          <button
                            type="button"
                            className={`btn btn-small ${ask === 'cancel' ? 'btn-danger' : 'btn-primary'}`}
                            disabled={busy || reason.trim().length < 3}
                            onClick={() => void act(ask, { reason }, tO(ask === 'cancel' ? 'cancelled' : 'blockedMsg', { plate: op.plate }))}
                          >
                            {tO(ask === 'cancel' ? 'cancelConfirm' : 'blockConfirm')}
                          </button>
                          <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk(null)}>
                            {tAll('common.cancel')}
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* área A */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div>
                <strong>{t('areaA.title')}</strong>
                <div className="muted small">{t('areaA.hint')}</div>
              </div>
              <span className="small">
                {t('areaA.used', { used: k!.laneUsed, total: k!.laneCapacity })}
              </span>
            </div>
            <div className="ops-lanes-wrap">
              <div className="ops-lanes">
                {d.lanes.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    className={`ops-lane ops-lane--${l.flow}${laneSel === l.id ? ' ops-lane--sel' : ''}`}
                    aria-label={`${l.code}: ${l.count} / ${l.capacity}, ${t(`flow.${l.flow}`)}`}
                    onClick={() => setLaneSel(l.id)}
                  >
                    <span className="ops-lane__head">
                      <strong>{l.code}</strong>
                      <span className="small">
                        {l.count}/{l.capacity}
                      </span>
                    </span>
                    <span className="ops-lane__bar">
                      <i className={l.count >= l.capacity ? 'full' : undefined} style={{ width: `${pct(l.count, l.capacity)}%` }} />
                    </span>
                    <span className="small">
                      {t(`flow.${l.flow}`)}
                      {l.label ? ` · ${l.label}` : ''}
                    </span>
                  </button>
                ))}
              </div>
              <div className="wh-slot-detail">
                {lane && (
                  <>
                    <div className="small muted">
                      {t('areaA.lane', { code: lane.code })} · {t(`flow.${lane.flow}`)}
                    </div>
                    <div className="small">{lane.label ?? t('areaA.noReserve')}</div>
                    {(laneList.data ?? []).slice(0, 6).map((v) => (
                      <div key={v.id} className="small">
                        <span className="mono">
                          {lane.code}-{String(v.slot).padStart(2, '0')} · {v.vin}
                        </span>
                        <div className="muted">
                          {v.model ?? ''}
                          {v.status === 'held' && ` · ${t('vstatus.held')}`}
                        </div>
                      </div>
                    ))}
                    {(laneList.data?.length ?? 0) > 6 && <div className="small muted">{t('areaA.more', { count: (laneList.data?.length ?? 0) - 6 })}</div>}
                    {laneList.data?.length === 0 && <div className="small muted">{t('areaA.empty')}</div>}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* área B */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div>
                <strong>{t('areaB.title')}</strong>
                <div className="muted small">{t('areaB.hint')}</div>
              </div>
              <span className="small">{t('areaB.used', { used: k!.heavyUsed, total: k!.heavyTotal })}</span>
            </div>
            <div className="wh-yard-wrap">
              <div className="wh-yard">
                {d.heavy.rows.map((r) => (
                  <div key={r.id} className="wh-yard__row ops-heavy__row">
                    <span className="wh-yard__label small muted">{r.id}</span>
                    {r.spots.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        className={`wh-slot ops-spot--${s.vehicle ? (s.vehicle.held ? 'hold' : s.vehicle.category) : 'free'}${spotSel === s.id ? ' wh-slot--sel' : ''}`}
                        aria-label={`${s.code}: ${s.vehicle ? (s.vehicle.model ?? s.vehicle.vin) : t('areaB.free')}`}
                        onClick={() => setSpotSel(s.id)}
                      >
                        <span className="small">{s.vehicle ? (s.vehicle.model ?? s.vehicle.vin.slice(-6)) : t('areaB.free')}</span>
                        <span className="wh-slot__iso">{s.vehicle ? (s.vehicle.size?.split(' · ')[1] ?? '') : s.code}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              <div className="wh-slot-detail">
                {spot ? (
                  <>
                    <div className="small muted">{t('areaB.spot', { code: spot.code, limit: spot.limit ?? '—' })}</div>
                    {spot.vehicle ? (
                      <>
                        <div className="strong">{spot.vehicle.model ?? '—'}</div>
                        <div className="small mono">{spot.vehicle.vin}</div>
                        <div className="small">
                          {t(`cat.${spot.vehicle.category}`)} · {spot.vehicle.size ?? '—'}
                        </div>
                        <div className="small">{spot.vehicle.held ? t('areaB.held') : (spot.vehicle.dest ?? '—')}</div>
                      </>
                    ) : (
                      <div className="small">{t('areaB.freeText')}</div>
                    )}
                  </>
                ) : (
                  <p className="small muted">{t('areaB.pick')}</p>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {drawer && d && (
        <VehicleOpDrawer
          facilityId={d.facilityId}
          date={date}
          tz={tz}
          onClose={() => setDrawer(false)}
          onSaved={async (o) => {
            setDrawer(false);
            setToast(t('created', { number: o.number, plate: o.plate }));
            setTab('all');
            await board.reload();
            setSel(o.id);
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

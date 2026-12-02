'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import type { RailBoard, RailTrack, RailTrain, RailWagon } from '@docka/shared';
import { useToast, useTr } from '@/components/registry/hooks';
import { apiRequest } from '@/lib/api';
import { addDays, hm, todayIn } from '../slots/ztime';
import { TZ, errText, useFacilityDay } from '../operations/useFacilityDay';
import TrainDrawer from './TrainDrawer';

const LEGEND = ['empty', 'loading', 'loaded', 'sealed', 'full', 'unloading', 'damaged'] as const;
const SHORT: Record<string, string> = { platform: 'PLAT', hopper: 'HOP', tank: 'TQ', boxcar: 'FEC', gondola: 'GON', car_carrier: 'CEG' };

export default function RailScreen({ defaultFacilityId, canRelease }: { defaultFacilityId: string | null; canRelease: boolean }) {
  const t = useTranslations('rail');
  const tO = useTranslations('operations');
  const tAll = useTranslations();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();
  const { locale, facilities, facilityId, setFacilityId, date, setDate, board } = useFacilityDay<RailBoard>(defaultFacilityId, '/rail');
  const d = board.data;
  const tz = d?.timezone ?? TZ;
  const trains = d?.trains ?? [];
  const tracks = d?.tracks ?? [];
  const wagons = tracks.flatMap((x) => x.wagons);

  const [trainSel, setTrainSel] = useState<string | null>(null);
  const [wagonSel, setWagonSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<'damage' | 'detach' | null>(null);
  const [qty, setQty] = useState('');
  const [seals, setSeals] = useState('');
  const [damage, setDamage] = useState({ damageType: '', location: '', severity: 'minor', notes: '' });
  const [reason, setReason] = useState('');
  const [addTo, setAddTo] = useState('');
  const [plan, setPlan] = useState('');
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    if (trains.length && !trains.some((x) => x.id === trainSel)) {
      setTrainSel((trains.find((x) => ['forming', 'ready', 'released'].includes(x.state)) ?? trains.find((x) => x.state !== 'departed') ?? trains[0]).id);
    }
  }, [trains, trainSel]);
  useEffect(() => {
    if (trainSel && wagons.length && !wagons.some((w) => w.id === wagonSel)) {
      const mine = wagons.filter((w) => w.trainId === trainSel);
      setWagonSel((mine.find((w) => w.state === 'loading') ?? mine[0] ?? wagons[0]).id);
    }
  }, [wagons, wagonSel, trainSel]);
  const train = trains.find((x) => x.id === trainSel) ?? null;
  const wagon = wagons.find((w) => w.id === wagonSel) ?? null;
  const wTrain = wagon?.trainId ? (trains.find((x) => x.id === wagon.trainId) ?? null) : null;
  const wTrack = tracks.find((x) => x.id === wagon?.trackId) ?? null;
  useEffect(() => {
    setAsk(null);
    setQty('');
    setSeals('');
    setReason('');
    setDamage({ damageType: '', location: '', severity: 'minor', notes: '' });
  }, [wagonSel, wagon?.state]);

  const num = (n: number, max = 1) => fmt.number(n, { maximumFractionDigits: max });
  const t1 = (n: number) => fmt.number(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pct = (a: number, b: number | null) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);

  const run = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    try {
      await apiRequest(locale, path, { method: 'POST', body });
      setToast(done);
      setAsk(null);
      setQty('');
      setSeals('');
      setReason('');
      await board.reload();
      return true;
    } catch (e) {
      setToast(errText(e, tr));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const onWagon = (path: string, body: unknown, done: string) => (wagon ? run(`/rail/wagons/${wagon.id}/${path}`, body, done) : Promise.resolve(false));
  const onTrain = (path: string, body: unknown, done: string) => (train ? run(`/rail/trains/${train.id}/${path}`, body, done) : Promise.resolve(false));

  const loadText = (w: RailWagon) =>
    w.category === 'platform' ? `${w.teuUsed}/${w.teuCapacity ?? 2} TEU` : w.bulkQty > 0 ? `${num(w.bulkQty, 0)} ${w.uom === 'm3' ? 'm³' : w.uom}` : t('wagon.emptyShort');
  const fill = (w: RailWagon) => (w.category === 'platform' ? pct(w.teuUsed, w.teuCapacity ?? 2) : pct(w.bulkQty, w.capacity));
  const cargoOf = (w: RailWagon) =>
    w.units.length ? w.units.map((u) => `${u.container} ${u.iso ?? ''}`).join(' + ') : w.bulkQty > 0 ? `${num(w.bulkQty, 0)} ${w.uom === 'm3' ? 'm³' : w.uom} ${w.product ?? ''}` : t('wagon.emptyShort');
  const pointOf = (x: RailTrack | null) => (x?.equipment ? `${x.equipment}${x.unit ? ` · ${x.unit}${x.unitProduct ? ` (${x.unitProduct})` : ''}` : ''}` : t('track.noEquipment'));
  const summary = (x: RailTrain) =>
    x.wagons === 0
      ? (x.notes ?? t('train.noWagons'))
      : t(`train.summary.${x.direction}`, { wagons: x.wagons, done: x.done, gross: num(x.grossT, 0) });
  const k = d?.kpis;
  const kpis = k
    ? [
        { key: 'inTerminal', value: num(k.inTerminal), note: t('kpi.inTerminalNote', { forming: k.forming, unloading: k.unloading }) },
        { key: 'wagons', value: num(k.wagonsInYard), note: t('kpi.damaged', { count: k.damaged }), warn: k.damaged > 0 },
        {
          key: 'next',
          value: k.nextDeparture ? hm(k.nextDeparture.at, tz) : '—',
          note: k.nextDeparture ? `${k.nextDeparture.code} · ${k.nextDeparture.ready ? t('kpi.ready') : t('kpi.pending', { count: k.nextDeparture.pending })}` : t('kpi.noDeparture'),
        },
        { key: 'queue', value: num(k.queue), note: k.queueTrain ? t('kpi.queueFor', { train: k.queueTrain }) : t('kpi.queueNone') },
        { key: 'grain', value: `${num(k.grainT, 0)} t`, note: t('kpi.grainNote') },
        { key: 'dispatched', value: `${num(k.dispatchedT, 0)} t`, note: t('kpi.dispatchedNote') },
      ]
    : [];
  const queue = wTrain ? (d?.queue[wTrain.id] ?? []) : [];
  const trainQueue = train ? (d?.queue[train.id] ?? []) : [];
  const trainWagons = train ? wagons.filter((w) => w.trainId === train.id).sort((a, b) => (a.trainPosition ?? 0) - (b.trainPosition ?? 0)) : [];
  const openOut = trains.filter((x) => x.direction === 'outbound' && ['planned', 'forming', 'ready'].includes(x.state));
  const outOpen = !!wTrain && wTrain.direction === 'outbound' && ['planned', 'forming', 'ready'].includes(wTrain.state);
  const inOpen = !!wTrain && wTrain.direction === 'inbound' && !['planned', 'departed'].includes(wTrain.state);
  const free = wagon ? (wagon.teuCapacity ?? 2) - wagon.teuUsed : 0;
  const sealList = seals
    .split(/[;,\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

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
          <button type="button" className="btn btn-primary" disabled={!d} onClick={() => setDrawer(true)}>
            + {t('new')}
          </button>
        </div>
      </div>
      {(facilities.error || board.error) && <div className="alert alert-error">{tr((facilities.error ?? board.error)!)}</div>}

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

          {/* composições */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <strong>{t('trains.title')}</strong>
            </div>
            {trains.length === 0 ? (
              <p className="muted pad">{t('trains.empty')}</p>
            ) : (
              <div className="rl-trains">
                {trains.map((x) => (
                  <button key={x.id} type="button" aria-pressed={trainSel === x.id} className={`rl-train${trainSel === x.id ? ' rl-train--on' : ''}`} onClick={() => setTrainSel(x.id)}>
                    <span className="rl-train__head">
                      <strong className="mono">{x.code}</strong>
                      <span className={`badge badge--train-${x.state}`}>{t(`train.state.${x.state}`)}</span>
                    </span>
                    <span className="small">
                      {t(`train.dir.${x.direction}`)} · {hm(x.departedAt ?? x.scheduledAt, tz)}
                    </span>
                    <span className="small">
                      {x.origin ?? '—'} → {x.destination ?? '—'}
                    </span>
                    <span className="small rl-train__sum">{summary(x)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* linhas */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div>
                <strong>{t('track.title')}</strong>
                <div className="muted small">{t('track.hint')}</div>
              </div>
              <div className="rl-legend small" aria-label={t('track.legend')}>
                {LEGEND.map((s) => (
                  <span key={s}>
                    <i className={`rl-sw rl-wagon--${s}`} /> {t(`wagon.state.${s}`)}
                  </span>
                ))}
              </div>
            </div>
            {tracks.length === 0 ? (
              <p className="muted pad">{t('track.empty')}</p>
            ) : (
              <div className="rl-tracks">
                {tracks.map((x) => {
                  const trainsHere = [...new Set(x.wagons.map((w) => w.train).filter(Boolean))];
                  return (
                    <div key={x.id} className="rl-track">
                      <div className="rl-track__head">
                        <div>
                          <strong>{x.code}</strong> <span className="small">{x.name}</span>
                          <div className="small muted">
                            {t(`track.purpose.${x.purpose}`)} · {pointOf(x)}
                            {x.status !== 'active' ? ` · ${t('track.blocked')}${x.reason ? `: ${x.reason}` : ''}` : ''}
                          </div>
                        </div>
                        <span className="small muted">{trainsHere.length ? trainsHere.join(', ') : t('track.noTrain')}</span>
                      </div>
                      <div className="rl-rail">
                        {x.wagons.length === 0 && <span className="small muted">{t('track.noWagons')}</span>}
                        {x.wagons.map((w) => (
                          <button
                            key={w.id}
                            type="button"
                            className={`rl-wagon rl-wagon--${w.state}${wagonSel === w.id ? ' rl-wagon--sel' : ''}`}
                            aria-label={t('wagon.aria', { number: w.number, type: w.typeName, state: t(`wagon.state.${w.state}`), load: loadText(w) })}
                            onClick={() => {
                              setWagonSel(w.id);
                              if (w.trainId) setTrainSel(w.trainId);
                            }}
                          >
                            <span className="rl-wagon__id">
                              {SHORT[w.category] ?? w.typeCode} {w.number.slice(-8, -2)}
                            </span>
                            <span className="rl-wagon__load">{loadText(w)}</span>
                            <span className="rl-wagon__bar">
                              <i style={{ width: `${fill(w)}%` }} />
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rl-detail">
            {/* vagão */}
            <div className="card dash-card">
              {wagon ? (
                <div className="pad stack">
                  <div className="intg-detail__head">
                    <div>
                      <div className="small muted">{t('wagon.title')}</div>
                      <div className="strong mono">{wagon.number}</div>
                      <div className="small muted">
                        {wagon.typeName} · {wagon.track ?? '—'} · {t('wagon.position', { pos: wagon.position ?? '—' })}
                      </div>
                    </div>
                    <span className={`badge badge--wagon-${wagon.state}`}>{t(`wagon.state.${wagon.state}`)}</span>
                  </div>
                  <dl className="wh-dl">
                    <dt>{t('wagon.train')}</dt>
                    <dd>{wagon.train ?? t('wagon.noTrain')}</dd>
                    <dt>{t('wagon.destination')}</dt>
                    <dd>{wagon.destination ?? '—'}</dd>
                    <dt>{t('wagon.tare')}</dt>
                    <dd>{t1(wagon.tareT)} t</dd>
                    <dt>{t('wagon.capacity')}</dt>
                    <dd>
                      {wagon.category === 'platform' ? `${wagon.teuCapacity ?? 2} TEU` : `${num(wagon.capacity ?? 0, 0)} ${wagon.uom === 'm3' ? 'm³' : wagon.uom}`}
                      {wagon.maxGrossT ? ` · ${t('wagon.maxGross', { t: num(wagon.maxGrossT, 0) })}` : ''}
                    </dd>
                    <dt>{t('wagon.cargo')}</dt>
                    <dd>{cargoOf(wagon)}</dd>
                    <dt>{t('wagon.gross')}</dt>
                    <dd className={wagon.maxGrossT && wagon.grossT > wagon.maxGrossT ? 'warn-text strong' : undefined}>{t1(wagon.grossT)} t</dd>
                    <dt>{t('wagon.point')}</dt>
                    <dd>{pointOf(wTrack)}</dd>
                    <dt>{t('wagon.seals')}</dt>
                    <dd className="mono">{wagon.seals.join(', ') || '—'}</dd>
                  </dl>
                  {wagon.damage && (
                    <div className="alert alert-error small">
                      <strong>{t('wagon.damageTitle')}</strong> {wagon.damage}
                    </div>
                  )}

                  {wagon.category === 'platform' && wagon.trainId && (
                    <div>
                      <div className="small strong">{t('wagon.units', { used: wagon.teuUsed, cap: wagon.teuCapacity ?? 2 })}</div>
                      {wagon.units.length === 0 ? (
                        <p className="small muted">{t('wagon.noUnits')}</p>
                      ) : (
                        <ul className="rl-units">
                          {wagon.units.map((u) => (
                            <li key={u.loadId}>
                              <span className="mono strong">{u.container}</span>
                              <span className="small">
                                {u.iso ?? '—'} · {t1(u.weightT)} t
                              </span>
                              {outOpen && wagon.state !== 'sealed' && (
                                <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => void onWagon(`containers/${u.loadId}/remove`, {}, t('wagon.removed', { container: u.container }))}>
                                  {t('wagon.remove')}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {outOpen && ['empty', 'loading'].includes(wagon.state) && (
                        <>
                          <div className="small strong">{t('wagon.queue', { train: wagon.train ?? '', equipment: wTrack?.equipment ?? '—' })}</div>
                          {queue.length === 0 ? (
                            <p className="small muted">{t('wagon.queueEmpty')}</p>
                          ) : (
                            <div className="wh-free">
                              {queue.map((q) => (
                                <button
                                  key={q.id}
                                  type="button"
                                  className="btn btn-small"
                                  disabled={busy || q.teu > free}
                                  title={q.teu > free ? t('wagon.noRoom') : undefined}
                                  onClick={() => void onWagon('containers', { yardInventoryId: q.id }, t('wagon.loadedUnit', { container: q.container, wagon: wagon.number }))}
                                >
                                  {q.container} · {q.iso ?? '—'} · {t1(q.weightT)} t
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  <div className="stack">
                    {outOpen && wagon.category === 'hopper' && ['empty', 'loading'].includes(wagon.state) && (
                      <div className="row-actions">
                        <span className="wh-vols">
                          <input className="input input--small" type="number" min={0.1} step={0.1} placeholder="t" value={qty} aria-label={t('wagon.loadQty')} onChange={(e) => setQty(e.target.value)} />
                          <button type="button" className="btn btn-small" disabled={busy || !(Number(qty) > 0)} onClick={() => void onWagon('load', { qty: Number(qty) }, t('wagon.loadedBulk', { qty: Number(qty), wagon: wagon.number }))}>
                            {t('wagon.loadBulk', { point: wTrack?.equipment ?? '—' })}
                          </button>
                        </span>
                        {wagon.state === 'loading' && (
                          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void onWagon('finish-loading', {}, t('wagon.finishedLoading', { wagon: wagon.number }))}>
                            {t('wagon.finishLoading')}
                          </button>
                        )}
                      </div>
                    )}
                    {inOpen && ['full', 'unloading'].includes(wagon.state) && (
                      <div className="row-actions">
                        <span className="wh-vols">
                          <input className="input input--small" type="number" min={0.1} step={0.1} placeholder={wagon.uom === 'm3' ? 'm³' : 't'} value={qty} aria-label={t('wagon.unloadQty')} onChange={(e) => setQty(e.target.value)} />
                          <button type="button" className="btn btn-small" disabled={busy || !(Number(qty) > 0)} onClick={() => void onWagon('unload', { qty: Number(qty) }, t('wagon.unloaded', { qty: `${Number(qty)} ${wagon.uom === 'm3' ? 'm³' : wagon.uom}`, unit: wTrack?.unit ?? '—' }))}>
                            {t('wagon.unload', { point: wTrack?.equipment ?? '—', unit: wTrack?.unit ?? '—' })}
                          </button>
                        </span>
                      </div>
                    )}
                    {outOpen && (wagon.state === 'loaded' || (wagon.state === 'loading' && wagon.category === 'platform' && wagon.units.length > 0)) && (
                      <div className="wh-ask">
                        <input className="input input--small mono" value={seals} placeholder={t('wagon.sealsHint')} aria-label={t('wagon.sealsLabel')} onChange={(e) => setSeals(e.target.value)} />
                        <button type="button" className="btn btn-small btn-primary" disabled={busy || sealList.length === 0} onClick={() => void onWagon('seal', { seals: sealList }, t('wagon.sealed', { wagon: wagon.number }))}>
                          {t(`wagon.seal.${wagon.category === 'platform' ? 'platform' : 'other'}`)}
                        </button>
                      </div>
                    )}
                    {!wagon.trainId && wagon.state !== 'damaged' && openOut.length > 0 && (
                      <div className="wh-ask">
                        <select className="input input--small" value={addTo} aria-label={t('wagon.addTo')} onChange={(e) => setAddTo(e.target.value)}>
                          <option value="">{t('wagon.addTo')}</option>
                          {openOut.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.code} · {hm(x.scheduledAt, tz)}
                            </option>
                          ))}
                        </select>
                        <button type="button" className="btn btn-small" disabled={busy || !addTo} onClick={() => void run(`/rail/trains/${addTo}/wagons`, { wagonId: wagon.id }, t('wagon.added', { wagon: wagon.number }))}>
                          {t('wagon.add')}
                        </button>
                      </div>
                    )}
                    {!wagon.trainId && wagon.state === 'damaged' && (
                      <div className="row-actions">
                        <button type="button" className="btn btn-small" disabled={busy} onClick={() => void onWagon('repair', {}, t('wagon.repaired', { wagon: wagon.number }))}>
                          {t('wagon.repair')}
                        </button>
                      </div>
                    )}
                    <div className="row-actions">
                      {!['sealed', 'damaged'].includes(wagon.state) && !(wTrain && ['released', 'departed'].includes(wTrain.state)) && ask !== 'damage' && (
                        <button type="button" className="btn btn-small btn-ghost btn-danger" onClick={() => setAsk('damage')}>
                          {t('wagon.damage')}
                        </button>
                      )}
                      {wagon.state === 'damaged' && wagon.trainId && ask !== 'detach' && (
                        <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk('detach')}>
                          {t('wagon.detach')}
                        </button>
                      )}
                    </div>
                    {ask === 'damage' && (
                      <div className="rl-form">
                        <input className="input input--small" value={damage.damageType} maxLength={60} placeholder={t('wagon.damageType')} aria-label={t('wagon.damageType')} onChange={(e) => setDamage({ ...damage, damageType: e.target.value })} />
                        <input className="input input--small" value={damage.location} maxLength={60} placeholder={t('wagon.damageWhere')} aria-label={t('wagon.damageWhere')} onChange={(e) => setDamage({ ...damage, location: e.target.value })} />
                        <select className="input input--small" value={damage.severity} aria-label={t('wagon.severity')} onChange={(e) => setDamage({ ...damage, severity: e.target.value })}>
                          {['minor', 'major', 'critical'].map((s) => (
                            <option key={s} value={s}>
                              {t(`wagon.sev.${s}`)}
                            </option>
                          ))}
                        </select>
                        <input className="input input--small" value={damage.notes} maxLength={300} placeholder={t('wagon.damageNotes')} aria-label={t('wagon.damageNotes')} onChange={(e) => setDamage({ ...damage, notes: e.target.value })} />
                        <button type="button" className="btn btn-small btn-danger" disabled={busy || damage.damageType.trim().length < 2} onClick={() => void onWagon('damage', damage, t('wagon.damaged', { wagon: wagon.number }))}>
                          {t('wagon.damageSave')}
                        </button>
                        <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk(null)}>
                          {tAll('common.cancel')}
                        </button>
                      </div>
                    )}
                    {ask === 'detach' && (
                      <div className="wh-ask">
                        <input className="input input--small" value={reason} maxLength={300} placeholder={t('wagon.detachReason')} aria-label={t('wagon.detachReason')} onChange={(e) => setReason(e.target.value)} />
                        <button type="button" className="btn btn-small btn-primary" disabled={busy || reason.trim().length < 3} onClick={() => void onWagon('detach', { reason }, t('wagon.detached', { wagon: wagon.number }))}>
                          {t('wagon.detach')}
                        </button>
                        <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk(null)}>
                          {tAll('common.cancel')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <p className="muted pad">{t('wagon.none')}</p>
              )}
            </div>

            {/* composição */}
            <div className="card dash-card">
              {train ? (
                <div className="pad stack">
                  <div className="intg-detail__head">
                    <div>
                      <div className="small muted">
                        {t('train.title')} · {t(`train.dir.${train.direction}`)} {hm(train.scheduledAt, tz)}
                      </div>
                      <div className="strong mono">{train.code}</div>
                      <div className="small muted">
                        {train.origin ?? '—'} → {train.destination ?? '—'} · {train.operator ?? '—'} · {train.locomotives.length ? train.locomotives.map((l) => `LOC ${l}`).join(' + ') : t('train.noLocos')}
                      </div>
                    </div>
                    <span className={`badge badge--train-${train.state}`}>{t(`train.state.${train.state}`)}</span>
                  </div>
                  {train.maxGrossT !== null && (
                    <div>
                      <div className="small">
                        {t('train.gross')}: <strong>{t('train.grossOf', { gross: t1(train.grossT), max: num(train.maxGrossT, 0) })}</strong>
                      </div>
                      <span className="rl-gross">
                        <i className={train.grossT > train.maxGrossT ? 'over' : undefined} style={{ width: `${pct(train.grossT, train.maxGrossT)}%` }} />
                      </span>
                    </div>
                  )}
                  {train.notes && <p className="small muted">{train.notes}</p>}
                  {train.direction === 'outbound' && ['planned', 'forming', 'ready'].includes(train.state) && (
                    <div className="stack">
                      {train.overweight > 0 && <p className="small warn-text">{t('train.overweight', { count: train.overweight })}</p>}
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || !train.ready || !canRelease}
                        title={!canRelease ? t('train.noPermission') : undefined}
                        onClick={() => void onTrain('release', {}, t('train.released', { train: train.code }))}
                      >
                        {train.ready ? t('train.release') : t('train.releasePending', { count: train.pending })}
                      </button>
                      <div className="wh-ask">
                        <input className="input input--small mono" value={plan} maxLength={13} placeholder={t('train.planHint')} aria-label={t('train.plan')} onChange={(e) => setPlan(e.target.value.toUpperCase())} />
                        <button type="button" className="btn btn-small" disabled={busy || plan.trim().length < 11} onClick={() => void onTrain('plan', { containerNumber: plan }, t('train.planned', { container: plan, train: train.code })).then((ok) => ok && setPlan(''))}>
                          {t('train.plan')}
                        </button>
                      </div>
                      <p className="small muted">{t('train.queueCount', { count: trainQueue.length })}</p>
                    </div>
                  )}
                  {train.state === 'released' && (
                    <button type="button" className="btn btn-primary" disabled={busy || !canRelease} onClick={() => void onTrain('depart', {}, t('train.departed', { train: train.code }))}>
                      {t('train.depart')}
                    </button>
                  )}
                  {train.direction === 'inbound' && train.state === 'planned' && (
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onTrain('arrive', {}, t('train.arrived', { train: train.code }))}>
                      {t('train.arrive')}
                    </button>
                  )}
                  {train.direction === 'inbound' && train.state === 'unloaded' && (
                    <button type="button" className="btn btn-primary" disabled={busy || !canRelease} onClick={() => void onTrain('depart', {}, t('train.departed', { train: train.code }))}>
                      {t('train.departEmpty')}
                    </button>
                  )}
                  {(train.documents.length > 0 || ['released', 'departed'].includes(train.state)) && (
                    <p className="small muted">
                      {train.documents.map((x) => `${x.type} ${x.number ?? ''} (${t(`doc.${x.status}`)})`).join(' · ') || '—'} · {t('train.docsNote')}
                    </p>
                  )}
                  {trainWagons.length > 0 ? (
                    <div className="table-wrap">
                      <table className="table table--compact">
                        <thead>
                          <tr>
                            <th>{t('train.col.pos')}</th>
                            <th>{t('train.col.wagon')}</th>
                            <th>{t('train.col.type')}</th>
                            <th>{t('train.col.cargo')}</th>
                            <th>{t('train.col.gross')}</th>
                            <th>{t('train.col.state')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {trainWagons.map((w) => (
                            <tr key={w.id} className={w.id === wagonSel ? 'is-on' : undefined} tabIndex={0} onClick={() => setWagonSel(w.id)} onKeyDown={(e) => e.key === 'Enter' && setWagonSel(w.id)}>
                              <td>{w.trainPosition ?? '—'}</td>
                              <td className="mono">{w.number}</td>
                              <td className="small">{w.typeName}</td>
                              <td className="small">{cargoOf(w)}</td>
                              <td className={w.maxGrossT && w.grossT > w.maxGrossT ? 'warn-text' : undefined}>{t1(w.grossT)} t</td>
                              <td>
                                <span className={`badge badge--wagon-${w.state}`}>{t(`wagon.state.${w.state}`)}</span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    train.state !== 'departed' && <p className="small muted">{t('train.noWagonsHere')}</p>
                  )}
                </div>
              ) : (
                <p className="muted pad">{t('trains.empty')}</p>
              )}
            </div>
          </div>
          <p className="small muted">{t('footNote')}</p>
        </>
      )}

      {drawer && d && (
        <TrainDrawer
          facilityId={d.facilityId}
          date={date}
          tz={tz}
          onClose={() => setDrawer(false)}
          onSaved={async (x) => {
            setDrawer(false);
            setToast(t('created', { train: x.code }));
            await board.reload();
            setTrainSel(x.id);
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

'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { LIQUID_TABS, type Bay, type LiquidBoard, type Tank, type TruckOp } from '@docka/shared';
import { useToast, useTr } from '@/components/registry/hooks';
import { apiRequest } from '@/lib/api';
import { addDays, hm, todayIn } from '../slots/ztime';
import LiquidOpDrawer from './LiquidOpDrawer';
import { TZ, errText, useFacilityDay } from './useFacilityDay';

type Tab = (typeof LIQUID_TABS)[number];
/** Cor fixa por produto (identidade, não ordem). */
const PRODUCT_COLOR: Record<string, string> = {
  DIESEL_S10: '#C9A227',
  DIESEL_S500: '#9C7A1E',
  GASOLINA_A: '#E0662A',
  ETANOL_HID: '#4FA3D9',
  ETANOL_ANI: '#7FB0E3',
  BIODIESEL: '#5E9B4C',
};
const color = (code: string | null) => (code && PRODUCT_COLOR[code]) || '#8A94A3';

export default function LiquidBulkScreen({ defaultFacilityId }: { defaultFacilityId: string | null }) {
  const t = useTranslations('liquids');
  const tO = useTranslations('operations');
  const tAll = useTranslations();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();
  const { locale, facilities, facilityId, setFacilityId, date, setDate, board } = useFacilityDay<LiquidBoard>(defaultFacilityId, '/liquid-bulk');
  const d = board.data;
  const tz = d?.timezone ?? TZ;
  const ops = d?.ops ?? [];

  const [tab, setTab] = useState<Tab>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [baySel, setBaySel] = useState<string | null>(null);
  const [tankSel, setTankSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<'block' | 'cancel' | 'skid' | null>(null);
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState('');
  const [gross, setGross] = useState('');
  const [check, setCheck] = useState({ ppe: false, extinguishers: false, mopp: false, seals: false, tareKg: '' });
  const [gauge, setGauge] = useState({ volumeM3: '', temperatureC: '', density20c: '' });
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    if (ops.length && !ops.some((o) => o.id === sel)) setSel((ops.find((o) => o.status === 'running') ?? ops[0]).id);
  }, [ops, sel]);
  useEffect(() => {
    if (!tankSel && d?.tanks.length) setTankSel(d.tanks[0].id);
  }, [d, tankSel]);
  const op = ops.find((o) => o.id === sel) ?? null;
  useEffect(() => {
    setAsk(null);
    setReason('');
    setQty('');
    setGross('');
    const c = op?.checklist ?? {};
    setCheck({ ppe: !!c.ppe, extinguishers: !!c.extinguishers, mopp: !!c.mopp, seals: !!c.seals, tareKg: op?.tareKg ? String(op.tareKg) : '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, op?.status]);
  useEffect(() => setGauge({ volumeM3: '', temperatureC: '', density20c: '' }), [tankSel]);

  const rows = useMemo(() => ops.filter((o) => tab === 'all' || o.direction === tab), [ops, tab]);
  const num = (n: number, max = 0) => fmt.number(n, { maximumFractionDigits: max });
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
  const blockText = (b: TruckOp['blocks'][number]) => (b.text ? b.text : tAll(b.code as never, (b.values ?? {}) as never));

  const run = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    try {
      await apiRequest(locale, path, { method: 'POST', body });
      setToast(done);
      setAsk(null);
      setReason('');
      setQty('');
      setGross('');
      await board.reload();
    } catch (e) {
      setToast(errText(e, tr));
    } finally {
      setBusy(false);
    }
  };
  const act = (path: string, body: unknown, done: string) => (op ? run(`/liquid-bulk/ops/${op.id}/${path}`, body, done) : Promise.resolve());

  const bayState = (b: Bay) => (!['available', 'in_use'].includes(b.status) ? 'blocked' : b.opId ? (ops.find((o) => o.id === b.opId)?.status === 'running' ? 'running' : 'reserved') : 'free');
  const freeBays = op ? (d?.bays ?? []).filter((b) => bayState(b) === 'free' && b.productId === op.productId && (b.mode === op.direction || b.mode === 'both')) : [];
  const checklistOk = check.ppe && check.extinguishers && check.mopp && check.seals && Number(check.tareKg) > 0;
  const savedOk = !!(op?.checklist.ppe && op.checklist.extinguishers && op.checklist.mopp && op.checklist.seals && op.tareKg);
  const k = d?.kpis;
  const kpis = k
    ? [
        { key: 'inTerminal', value: num(k.inTerminal), note: t('kpi.inTerminalNote', { count: k.waiting }) },
        { key: 'loaded', value: `${num(k.loadedM3)} m³`, note: t('kpi.loadedNote') },
        { key: 'unloaded', value: `${num(k.unloadedM3)} m³`, note: t('kpi.unloadedNote') },
        { key: 'stock', value: `${pct(k.storedM3, k.capacityM3)}%`, note: t('kpi.stockNote', { stored: num(k.storedM3), total: num(k.capacityM3) }) },
        { key: 'bays', value: `${(d?.bays ?? []).filter((b) => bayState(b) === 'running').length} / ${(d?.bays ?? []).length}`, note: t('kpi.baysNote', { count: (d?.bays ?? []).filter((b) => bayState(b) === 'blocked').length }) },
        { key: 'blocked', value: num(k.blocked), note: t('kpi.blockedNote'), warn: k.blocked > 0 },
      ]
    : [];
  const bay = d?.bays.find((b) => b.id === baySel) ?? null;
  const tank = d?.tanks.find((x) => x.id === tankSel) ?? null;

  // compartimentos preenchidos na ordem
  const comps = (o: TruckOp) => {
    let left = o.doneQty;
    return o.compartments.map((c, i) => {
      const v = Math.max(0, Math.min(c, left));
      left -= v;
      return { id: `C${i + 1}`, v, c };
    });
  };
  const tankBadge = (x: Tank) => `badge badge--tank-${x.state}`;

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

          {/* baias */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div>
                <strong>{t('bays.title')}</strong>
                <div className="muted small">{t('bays.hint')}</div>
              </div>
            </div>
            {d.bays.length === 0 ? (
              <p className="muted pad">{t('bays.empty')}</p>
            ) : (
              <div className="liq-bays">
                {d.bays.map((b) => {
                  const st = bayState(b);
                  const o = ops.find((x) => x.id === b.opId);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      className={`wh-dock liq-bay wh-dock--${st}${baySel === b.id ? ' wh-dock--sel' : ''}`}
                      aria-label={`${b.name}, ${b.mode ? t(`dir.${b.mode === 'both' ? 'load' : b.mode}`) : ''} ${b.product ?? ''}: ${t(`bays.${st}`)}${o ? `, ${o.plate}` : ''}`}
                      onClick={() => {
                        setBaySel(b.id);
                        if (o) setSel(o.id);
                      }}
                    >
                      <span className="wh-dock__id">
                        {b.name} <span className="small">{b.mode ? t(`mode.${b.mode}`) : ''}</span>
                      </span>
                      <span className="small liq-bay__prod">
                        <i style={{ background: color(b.productCode) }} /> {[b.skid, b.product, b.tank].filter(Boolean).join(' · ')}
                      </span>
                      {st === 'blocked' ? (
                        <>
                          <strong>{t('bays.blocked')}</strong>
                          <span className="small">{b.reason}</span>
                        </>
                      ) : o ? (
                        <>
                          <strong>
                            {o.plate} · {num(o.doneQty, 1)} / {num(o.plannedQty, 1)} m³
                          </strong>
                          <span className="small">{o.status === 'running' ? t('bays.flowing') : t('bays.positioned')}</span>
                          <span className="wh-dock__bar">
                            <i style={{ width: `${pct(o.doneQty, o.plannedQty)}%` }} />
                          </span>
                        </>
                      ) : (
                        <>
                          <strong>{t('bays.free')}</strong>
                          <span className="small">{t('bays.waitingTruck')}</span>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {bay && bay.skidId && !bay.opId && (
              <div className="wh-dockbar small">
                <span>
                  {bay.name} · {bay.skid}: {t(`bays.${bayState(bay)}`)}
                  {bay.reason ? ` · ${bay.reason}` : ''}
                </span>
                {bayState(bay) === 'blocked' ? (
                  <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(`/liquid-bulk/skids/${bay.skidId}/status`, { status: 'available' }, tO('equipmentFreed', { equipment: bay.skid ?? '' }))}>
                    {tO('unblockEquipment')}
                  </button>
                ) : ask === 'skid' ? (
                  <>
                    <input className="input input--small" placeholder={tO('reason')} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} aria-label={tO('reason')} />
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      disabled={busy || reason.trim().length < 3}
                      onClick={() => void run(`/liquid-bulk/skids/${bay.skidId}/status`, { status: 'maintenance', reason }, tO('equipmentBlocked', { equipment: bay.skid ?? '' }))}
                    >
                      {tO('blockEquipment')}
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk('skid')}>
                    {tO('blockEquipmentAsk')}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* caminhões-tanque */}
          <div className="card dash-card wh-jobs">
            <div className="dash-card__head">
              <strong>{t('ops.title')}</strong>
              <div className="type-chips" role="tablist" aria-label={t('ops.title')}>
                {LIQUID_TABS.map((x) => (
                  <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(x)}>
                    {t(`tabs.${x}`)} <span className="muted">{x === 'all' ? ops.length : ops.filter((o) => o.direction === x).length}</span>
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
                        <th>{t('ops.plates')}</th>
                        <th>{t('ops.operation')}</th>
                        <th>{t('ops.carrier')}</th>
                        <th>{t('ops.document')}</th>
                        <th>{t('ops.bay')}</th>
                        <th>{t('ops.volume')}</th>
                        <th>{t('ops.stage')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((o) => (
                        <tr key={o.id} className={o.id === sel ? 'is-on' : undefined} tabIndex={0} onClick={() => setSel(o.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(o.id)}>
                          <td>
                            <span className="mono strong">{o.plate}</span>
                            <div className="muted small">{t('ops.tank', { plate: o.trailerPlate ?? '—' })}</div>
                          </td>
                          <td>
                            <span className={`badge badge--op-${o.direction}`}>{t(`dir.${o.direction}`)}</span>
                            <div className="small">{o.product ?? '—'}</div>
                          </td>
                          <td>
                            {o.carrier ?? '—'}
                            <div className="muted small">{o.driver ?? ''}</div>
                          </td>
                          <td className="small">{o.document ?? '—'}</td>
                          <td>{o.bay ?? '—'}</td>
                          <td className="nowrap">
                            <span className="vx-pct">
                              <i style={{ width: `${pct(o.doneQty, o.plannedQty)}%` }} />
                            </span>
                            <span className="small">
                              {num(o.doneQty, 1)} / {num(o.plannedQty, 1)}
                            </span>
                          </td>
                          <td>
                            <span className={`badge badge--opst-${o.state}`}>{t(`states.${o.state}`)}</span>
                            <div className="muted small">{hm(o.scheduledAt, tz)}</div>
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
                        <div className="strong mono">
                          {op.plate} / {op.trailerPlate}
                        </div>
                        <div className="small muted">
                          {t(`dir.${op.direction}`)} · {op.product} · {op.carrier ?? '—'}
                        </div>
                      </div>
                      <span className={`badge badge--opst-${op.state}`}>{t(`states.${op.state}`)}</span>
                    </div>
                    {op.state === 'blocked' && (
                      <div className="alert alert-error small">
                        <strong>{tO('blockedTitle')}</strong> {op.blocks.map(blockText).join(' · ')}
                      </div>
                    )}
                    <div>
                      <div className="small strong">{t('ops.compartments')}</div>
                      <div className="liq-comps">
                        {comps(op).map((c) => (
                          <div key={c.id} className="liq-comp" aria-label={`${c.id}: ${c.v} / ${c.c} m³`}>
                            <span className="liq-comp__tank">
                              <i style={{ height: `${pct(c.v, c.c)}%`, background: color(op.productCode) }} />
                            </span>
                            <span className="small strong">{c.id}</span>
                            <span className="small">
                              {num(c.v, 1)}/{num(c.c, 1)}
                            </span>
                          </div>
                        ))}
                      </div>
                      <div className="small">
                        {t(`verb.${op.direction}`)}: {num(op.doneQty, 1)} / {num(op.plannedQty, 1)} m³ · {pct(op.doneQty, op.plannedQty)}%
                      </div>
                    </div>

                    {/* check-list */}
                    <div>
                      <div className="small strong">{t('check.title')}</div>
                      <ul className="liq-check">
                        <li>
                          <span>{t('check.cipp')}</span>
                          <strong className={op.blocks.some((b) => b.code.startsWith('liquids.blocks')) ? 'warn-text' : 'ok-text'}>
                            {op.blocks.find((b) => b.code.startsWith('liquids.blocks')) ? blockText(op.blocks.find((b) => b.code.startsWith('liquids.blocks'))!) : t('check.cippOk')}
                          </strong>
                        </li>
                        {(['mopp', 'ppe', 'extinguishers', 'seals'] as const).map((key) => (
                          <li key={key}>
                            <label className="check">
                              <input type="checkbox" checked={check[key]} disabled={!['scheduled', 'waiting', 'at_bay'].includes(op.status)} onChange={(e) => setCheck({ ...check, [key]: e.target.checked })} />
                              <span>{t(`check.${key}.${op.direction}`)}</span>
                            </label>
                          </li>
                        ))}
                        <li>
                          <span>{t('check.tare')}</span>
                          <input
                            className="input input--small"
                            type="number"
                            min={1000}
                            value={check.tareKg}
                            disabled={!['scheduled', 'waiting', 'at_bay'].includes(op.status)}
                            onChange={(e) => setCheck({ ...check, tareKg: e.target.value })}
                            aria-label={t('check.tare')}
                          />
                        </li>
                      </ul>
                      {['scheduled', 'waiting', 'at_bay'].includes(op.status) && (
                        <button
                          type="button"
                          className="btn btn-small"
                          disabled={busy}
                          onClick={() => void act('checklist', { ...check, tareKg: check.tareKg ? Number(check.tareKg) : null }, checklistOk ? t('check.savedOk') : t('check.savedPending'))}
                        >
                          {t('check.save')}
                        </button>
                      )}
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
                          <span className="small muted">{t('actions.freeBays', { product: op.product ?? '' })}</span>
                          {!savedOk && <span className="small warn-text">{t('actions.checklistFirst')}</span>}
                          {savedOk && freeBays.length === 0 && <span className="small muted">{t('actions.noFreeBay')}</span>}
                          {savedOk &&
                            freeBays.map((b) => (
                              <button key={b.id} type="button" className="btn btn-small" disabled={busy} onClick={() => void act('call', { equipmentId: b.skidId }, t('actions.called', { plate: op.plate, bay: b.name }))}>
                                {b.name} · {b.skid}
                              </button>
                            ))}
                        </div>
                      )}
                      {op.status === 'at_bay' && (
                        <div className="row-actions">
                          <button type="button" className="btn btn-small btn-primary" disabled={busy || op.state === 'blocked'} onClick={() => void act('start', {}, t('actions.started', { plate: op.plate }))}>
                            {t('actions.start')}
                          </button>
                        </div>
                      )}
                      {op.status === 'running' && (
                        <div className="row-actions">
                          <span className="wh-vols">
                            <input className="input input--small" type="number" min={0.1} step={0.1} value={qty} placeholder="m³" aria-label={t('actions.measure')} onChange={(e) => setQty(e.target.value)} />
                            <button type="button" className="btn btn-small" disabled={busy || !(Number(qty) > 0)} onClick={() => void act('measure', { qty: Number(qty) }, t('actions.measured', { qty: Number(qty) }))}>
                              {t('actions.measure')}
                            </button>
                          </span>
                          <button type="button" className="btn btn-small btn-primary" disabled={busy || op.doneQty <= 0} onClick={() => void act('finish', {}, t('actions.finished', { plate: op.plate }))}>
                            {t('actions.finish')}
                          </button>
                        </div>
                      )}
                      {op.status === 'weighing' && (
                        <div className="row-actions">
                          <span className="wh-vols">
                            <input className="input input--small" type="number" min={1000} value={gross} placeholder="kg" aria-label={t('actions.gross')} onChange={(e) => setGross(e.target.value)} />
                            <button type="button" className="btn btn-small btn-primary" disabled={busy || !(Number(gross) > 0)} onClick={() => void act('weigh', { grossKg: Number(gross) }, t('actions.weighed', { plate: op.plate }))}>
                              {t('actions.weigh')}
                            </button>
                          </span>
                        </div>
                      )}
                      {op.status === 'done' && (
                        <p className="small muted">
                          {t('ops.leftAt', { time: op.leftAt ? hm(op.leftAt, tz) : '—' })}
                          {op.grossKg && op.tareKg ? ` · ${t('ops.net', { kg: num(Math.abs(op.grossKg - op.tareKg)) })}` : ''}
                        </p>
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

          {/* tanques */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div>
                <strong>{t('tanks.title')}</strong>
                <div className="muted small">{t('tanks.hint')}</div>
              </div>
            </div>
            <div className="liq-tanks-wrap">
              <div className="liq-tanks">
                {d.tanks.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    className={`liq-tank${tankSel === x.id ? ' liq-tank--sel' : ''}`}
                    aria-label={`${x.code}, ${x.product ?? '—'}, ${x.pct}% (${num(x.volume)} / ${num(x.capacity)} m³), ${t(`tanks.state.${x.state}`)}`}
                    onClick={() => setTankSel(x.id)}
                  >
                    <strong>{x.code}</strong>
                    <span className="small">{x.product ?? t('tanks.noProduct')}</span>
                    <span className="liq-tank__body">
                      <i className="liq-tank__mark liq-tank__mark--high" style={{ bottom: `${x.highPct}%` }} />
                      <i className="liq-tank__mark" style={{ bottom: `${x.lowPct}%` }} />
                      <i className="liq-tank__fill" style={{ height: `${Math.min(100, x.pct)}%`, background: color(x.productCode) }} />
                    </span>
                    <span className="strong">{fmt.number(x.pct, { maximumFractionDigits: 0 })}%</span>
                    <span className="small">
                      {num(x.volume)} / {num(x.capacity)} m³
                    </span>
                    <span className={tankBadge(x)}>{t(`tanks.state.${x.state}`)}</span>
                  </button>
                ))}
              </div>
              <div className="wh-slot-detail">
                {tank && (
                  <>
                    <div className="small muted">{t('tanks.selected')}</div>
                    <div className="strong">
                      {tank.code} · {tank.product ?? t('tanks.noProduct')}
                    </div>
                    <dl className="wh-dl">
                      <dt>{t('tanks.volume')}</dt>
                      <dd>{num(tank.volume)} m³</dd>
                      <dt>{t('tanks.free')}</dt>
                      <dd>{num(Math.max(0, tank.capacity - tank.volume))} m³</dd>
                      <dt>{t('tanks.temperature')}</dt>
                      <dd>{tank.temperatureC === null ? '—' : `${fmt.number(tank.temperatureC, { maximumFractionDigits: 1 })} °C`}</dd>
                      <dt>{t('tanks.density')}</dt>
                      <dd>{tank.density === null ? '—' : fmt.number(tank.density, { minimumFractionDigits: 3, maximumFractionDigits: 4 })}</dd>
                      <dt>{t('tanks.skids')}</dt>
                      <dd>{tank.skids.join(', ') || '—'}</dd>
                      <dt>{t('tanks.measured')}</dt>
                      <dd>{tank.measuredAt ? fmt.dateTime(new Date(tank.measuredAt), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz }) : '—'}</dd>
                    </dl>
                    <p className="small muted">{t('tanks.note')}</p>
                    <div className="liq-gauge">
                      <strong className="small">{t('tanks.gauge')}</strong>
                      <input className="input input--small" type="number" min={0} placeholder="m³" aria-label={t('tanks.gaugeVolume')} value={gauge.volumeM3} onChange={(e) => setGauge({ ...gauge, volumeM3: e.target.value })} />
                      <input className="input input--small" type="number" step={0.1} placeholder="°C" aria-label={t('tanks.temperature')} value={gauge.temperatureC} onChange={(e) => setGauge({ ...gauge, temperatureC: e.target.value })} />
                      <input className="input input--small" type="number" step={0.001} placeholder={t('tanks.densityShort')} aria-label={t('tanks.density')} value={gauge.density20c} onChange={(e) => setGauge({ ...gauge, density20c: e.target.value })} />
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busy || gauge.volumeM3 === ''}
                        onClick={() =>
                          void run(
                            `/liquid-bulk/tanks/${tank.id}/gauge`,
                            { volumeM3: Number(gauge.volumeM3), temperatureC: gauge.temperatureC === '' ? null : Number(gauge.temperatureC), density20c: gauge.density20c === '' ? null : Number(gauge.density20c) },
                            t('tanks.gauged', { tank: tank.code }),
                          ).then(() => setGauge({ volumeM3: '', temperatureC: '', density20c: '' }))
                        }
                      >
                        {t('tanks.gaugeSave')}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
            <p className="small muted pad">{t('safetyNote')}</p>
          </div>
        </>
      )}

      {drawer && d && (
        <LiquidOpDrawer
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

'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { DRY_TABS, GRAIN_LIMITS, GRAIN_REJECT, type DryBoard, type DryOp, type DryPoint, type Silo } from '@docka/shared';
import { useToast, useTr } from '@/components/registry/hooks';
import { apiRequest } from '@/lib/api';
import { addDays, hm, todayIn } from '../slots/ztime';
import DryOpDrawer from './DryOpDrawer';
import { TZ, errText, useFacilityDay } from './useFacilityDay';

type Tab = (typeof DRY_TABS)[number];
/** Cor fixa por produto (identidade, não ordem). */
const PRODUCT_COLOR: Record<string, string> = { SOJA: '#C9A227', MILHO: '#E0A33A', FARELO_SOJA: '#9C7A1E', TRIGO: '#D8B96A' };
const color = (code: string | null) => (code && PRODUCT_COLOR[code]) || '#8A94A3';
const GRADES = ['moisture', 'impurity', 'damaged'] as const;
/** Situação mostrada: na fila, o recebimento sem laudo está "em classificação". */
const viewState = (o: DryOp) => (o.state === 'waiting' ? (o.direction === 'unload' && !o.sample ? 'classifying' : 'queue') : o.state);

export default function DryBulkScreen({ defaultFacilityId }: { defaultFacilityId: string | null }) {
  const t = useTranslations('drybulk');
  const tO = useTranslations('operations');
  const tAll = useTranslations();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();
  const { locale, facilities, facilityId, setFacilityId, date, setDate, board } = useFacilityDay<DryBoard>(defaultFacilityId, '/dry-bulk');
  const d = board.data;
  const tz = d?.timezone ?? TZ;
  const ops = d?.ops ?? [];

  const [tab, setTab] = useState<Tab>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [pointSel, setPointSel] = useState<string | null>(null);
  const [siloSel, setSiloSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<'block' | 'cancel' | 'point' | null>(null);
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState('');
  const [weight, setWeight] = useState('');
  const [grade, setGrade] = useState({ moisture: '', impurity: '', damaged: '' });
  const [unitForm, setUnitForm] = useState({ temp: '', stock: '', fill: '' });
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    if (ops.length && !ops.some((o) => o.id === sel)) setSel((ops.find((o) => o.status === 'waiting') ?? ops.find((o) => o.status === 'running') ?? ops[0]).id);
  }, [ops, sel]);
  useEffect(() => {
    if (!siloSel && d?.silos.length) setSiloSel((d.silos.find((s) => s.state === 'high' || s.state === 'hot') ?? d.silos[0]).id);
  }, [d, siloSel]);
  const op = ops.find((o) => o.id === sel) ?? null;
  useEffect(() => {
    setAsk(null);
    setReason('');
    setQty('');
    setWeight('');
    setGrade({ moisture: '', impurity: '', damaged: '' });
  }, [sel, op?.status]);
  useEffect(() => setUnitForm({ temp: '', stock: '', fill: '' }), [siloSel]);

  const rows = useMemo(() => ops.filter((o) => tab === 'all' || o.direction === tab), [ops, tab]);
  const num = (n: number, max = 1) => fmt.number(n, { maximumFractionDigits: max });
  const t1 = (n: number) => fmt.number(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pct = (a: number, b: number) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const blockText = (b: DryOp['blocks'][number]) => (b.text ? b.text : tAll(b.code as never, (b.values ?? {}) as never));

  const run = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    try {
      await apiRequest(locale, path, { method: 'POST', body });
      setToast(done);
      setAsk(null);
      setReason('');
      setQty('');
      setWeight('');
      await board.reload();
      return true;
    } catch (e) {
      setToast(errText(e, tr));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const act = (path: string, body: unknown, done: string) => (op ? run(`/dry-bulk/ops/${op.id}/${path}`, body, done) : Promise.resolve(false));

  const pointState = (p: DryPoint) => (!['available', 'in_use'].includes(p.status) ? 'blocked' : p.opId ? 'running' : 'free');
  const silos = d?.silos ?? [];
  const unitOf = (id: string | null) => silos.find((s) => s.id === id) ?? null;
  const freePoints =
    op && op.status === 'waiting'
      ? (d?.points ?? []).filter((p) => {
          if (pointState(p) !== 'free' || p.productId !== op.productId) return false;
          if ((op.direction === 'unload') !== (p.kind === 'dumper')) return false;
          const u = unitOf(p.unitId);
          const left = op.plannedQty - op.doneQty;
          return !!u && u.status === 'active' && (op.direction === 'unload' ? u.capacity - u.stock >= left : u.stock >= left);
        })
      : [];
  const k = d?.kpis;
  const alertText = (a: NonNullable<typeof k>['alerts'][number]) =>
    a.kind === 'high' ? t('kpi.alertHigh', { silo: a.code, pct: num(a.pct, 0) }) : t('kpi.alertHot', { silo: a.code, temp: num(a.temperatureC ?? 0) });
  const kpis = k
    ? [
        { key: 'inTerminal', value: num(k.inTerminal), note: t('kpi.inTerminalNote', { count: k.triage }) },
        { key: 'received', value: `${num(k.receivedT, 0)} t`, note: t('kpi.receivedNote') },
        { key: 'dispatched', value: `${num(k.dispatchedT, 0)} t`, note: t('kpi.dispatchedNote') },
        { key: 'stock', value: `${num(k.storedT, 0)} t`, note: t('kpi.stockNote', { pct: pct(k.storedT, k.capacityT) }) },
        {
          key: 'dumpers',
          value: `${k.dumpersFree} / ${k.dumpersTotal}`,
          note: k.dumpersDown.length ? t('kpi.dumpersDown', { list: k.dumpersDown.join(', ') }) : t('kpi.dumpersAllUp'),
          warn: k.dumpersDown.length > 0,
        },
        { key: 'alerts', value: num(k.alerts.length), note: k.alerts.length ? k.alerts.map(alertText).join(' · ') : t('kpi.alertsNone'), warn: k.alerts.length > 0 },
      ]
    : [];
  const point = d?.points.find((p) => p.id === pointSel) ?? null;
  const silo = silos.find((s) => s.id === siloSel) ?? null;
  const dumpers = (d?.points ?? []).filter((p) => p.kind === 'dumper');
  const loadouts = (d?.points ?? []).filter((p) => p.kind !== 'dumper');

  const gradeOf = (o: DryOp) => {
    if (o.direction !== 'unload') return { cls: 'muted small', text: t('grade.na') };
    if (!o.sample) return { cls: 'badge badge--gr-pending', text: t('grade.pending') };
    if (o.sample.decision === 'reject') return { cls: 'badge badge--gr-reject', text: t('grade.reject') };
    if (o.sample.withinSpec) return { cls: 'badge badge--gr-ok', text: t('grade.ok') };
    return { cls: 'badge badge--gr-discount', text: t('grade.discount', { pct: num(o.sample.discountPct, 2) }) };
  };
  const netT = (o: DryOp) => (o.grossKg && o.tareKg ? Math.abs(o.grossKg - o.tareKg) / 1000 : null);

  const pointTile = (p: DryPoint) => {
    const st = pointState(p);
    const o = ops.find((x) => x.id === p.opId);
    const u = unitOf(p.unitId);
    const isDumper = p.kind === 'dumper';
    return (
      <button
        key={p.id}
        type="button"
        className={`wh-dock gr-point wh-dock--${st}${pointSel === p.id ? ' wh-dock--sel' : ''}`}
        aria-label={`${p.code}, ${t(`kind.${p.kind}`)}, ${p.product ?? ''}: ${o ? `${o.plate} ${num(o.doneQty)} / ${num(o.plannedQty)} t` : t(`point.${st}`)}`}
        onClick={() => {
          setPointSel(p.id);
          if (o) setSel(o.id);
        }}
      >
        <span className="wh-dock__id">
          {p.code} <span className="small">{isDumper ? t(`point.phase.${st}`) : t(`kind.${p.kind}`)}</span>
        </span>
        <span className="small liq-bay__prod">
          <i style={{ background: color(p.productCode) }} /> {p.product ?? '—'}
        </span>
        {st === 'blocked' ? (
          <>
            <strong>{t('point.blocked')}</strong>
            <span className="small">{p.reason}</span>
          </>
        ) : o ? (
          <>
            <strong>
              {o.plate} · {t1(o.doneQty)} / {t1(o.plannedQty)} t
            </strong>
            <span className="wh-dock__bar">
              <i style={{ width: `${pct(o.doneQty, o.plannedQty)}%` }} />
            </span>
          </>
        ) : (
          <>
            <strong>{t('point.free')}</strong>
            <span className="small">{isDumper ? t('point.waitingDumper') : t('point.waitingLoad')}</span>
          </>
        )}
        {isDumper ? (
          <span className="gr-flow small">
            {p.hopper ? `${t('point.hopper', { hopper: p.hopper })}${p.hopperT ? ` · ${num(p.hopperT, 0)} t` : ''} → ` : ''}
            <b>{p.unit ?? '—'}</b>
            {o && p.rateTph ? ` · ${num(p.rateTph, 0)} t/h` : ''}
          </span>
        ) : (
          u && (
            <span className="gr-bin small">
              <span className="gr-bin__bar">
                <i style={{ width: `${pct(u.stock, u.capacity)}%`, background: color(u.productCode) }} />
              </span>
              {t('point.bin', { unit: u.code, stock: num(u.stock, 0), cap: num(u.capacity, 0) })} · {t('point.source', { silo: u.source ?? '—' })}
            </span>
          )
        )}
      </button>
    );
  };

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

          {d.points.length === 0 ? (
            <div className="card dash-card">
              <p className="muted pad">{t('point.empty')}</p>
            </div>
          ) : (
            <div className="gr-points">
              <div className="card dash-card">
                <div className="dash-card__head">
                  <div>
                    <strong>{t('dumpers.title')}</strong>
                    <div className="muted small">{t('dumpers.hint')}</div>
                  </div>
                </div>
                <div className="gr-tiles">{dumpers.map(pointTile)}</div>
              </div>
              <div className="card dash-card">
                <div className="dash-card__head">
                  <div>
                    <strong>{t('loadout.title')}</strong>
                    <div className="muted small">{t('loadout.hint')}</div>
                  </div>
                </div>
                <div className="gr-tiles gr-tiles--4">{loadouts.map(pointTile)}</div>
              </div>
            </div>
          )}
          {point && !point.opId && (
            <div className="card wh-dockbar small gr-pointbar">
              <span>
                {point.code}: {t(`point.${pointState(point)}`)}
                {point.reason ? ` · ${point.reason}` : ''}
              </span>
              {pointState(point) === 'blocked' ? (
                <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(`/dry-bulk/points/${point.id}/status`, { status: 'available' }, tO('equipmentFreed', { equipment: point.code }))}>
                  {tO('unblockEquipment')}
                </button>
              ) : ask === 'point' ? (
                <>
                  <input className="input input--small" placeholder={tO('reason')} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} aria-label={tO('reason')} />
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    disabled={busy || reason.trim().length < 3}
                    onClick={() => void run(`/dry-bulk/points/${point.id}/status`, { status: 'maintenance', reason }, tO('equipmentBlocked', { equipment: point.code }))}
                  >
                    {tO('blockEquipment')}
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsk('point')}>
                  {tO('blockEquipmentAsk')}
                </button>
              )}
            </div>
          )}

          {/* caminhões graneleiros */}
          <div className="card dash-card wh-jobs">
            <div className="dash-card__head">
              <strong>{t('ops.title')}</strong>
              <div className="type-chips" role="tablist" aria-label={t('ops.title')}>
                {DRY_TABS.map((x) => (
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
                        <th>{t('ops.plate')}</th>
                        <th>{t('ops.operation')}</th>
                        <th>{t('ops.owner')}</th>
                        <th>{t('ops.grade')}</th>
                        <th>{t('ops.point')}</th>
                        <th>{t('ops.weight')}</th>
                        <th>{t('ops.stage')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((o) => {
                        const g = gradeOf(o);
                        const vs = viewState(o);
                        return (
                          <tr key={o.id} className={o.id === sel ? 'is-on' : undefined} tabIndex={0} onClick={() => setSel(o.id)} onKeyDown={(e) => e.key === 'Enter' && setSel(o.id)}>
                            <td>
                              <span className="mono strong">{o.plate}</span>
                              <div className="muted small">{o.driver ?? ''}</div>
                            </td>
                            <td>
                              <span className={`badge badge--op-${o.direction}`}>{t(`dir.${o.direction}`)}</span>
                              <div className="small">{o.product ?? '—'}</div>
                            </td>
                            <td>
                              {o.owner ?? '—'}
                              <div className="muted small">{o.document ?? ''}</div>
                            </td>
                            <td>
                              <span className={g.cls}>{g.text}</span>
                            </td>
                            <td>{o.equipment ?? '—'}</td>
                            <td className="nowrap">
                              <span className="vx-pct">
                                <i style={{ width: `${pct(o.doneQty, o.plannedQty)}%` }} />
                              </span>
                              <span className="small">
                                {t1(o.doneQty)} / {t1(o.plannedQty)}
                              </span>
                            </td>
                            <td>
                              <span className={`badge badge--grst-${vs}`}>{t(`states.${vs}`)}</span>
                              <div className="muted small">{hm(o.scheduledAt, tz)}</div>
                            </td>
                          </tr>
                        );
                      })}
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
                          {t(`dir.${op.direction}`)} · {op.product} · {op.owner ?? '—'}
                          {op.carrier ? ` · ${op.carrier}` : ''}
                        </div>
                      </div>
                      <span className={`badge badge--grst-${viewState(op)}`}>{t(`states.${viewState(op)}`)}</span>
                    </div>
                    {op.state === 'blocked' && (
                      <div className="alert alert-error small">
                        <strong>{tO('blockedTitle')}</strong> {op.blocks.map(blockText).join(' · ')}
                      </div>
                    )}
                    <dl className="wh-dl gr-weights">
                      {op.direction === 'unload' ? (
                        <>
                          <dt>{t('weights.grossIn')}</dt>
                          <dd>{op.grossKg ? `${t1(op.grossKg / 1000)} t` : '—'}</dd>
                          <dt>{t('weights.nfe')}</dt>
                          <dd>{t1(op.plannedQty)} t</dd>
                          <dt>{t('weights.dumped')}</dt>
                          <dd>
                            {t1(op.doneQty)} t{op.unit ? ` → ${op.unit}` : ''}
                          </dd>
                          <dt>{t('weights.tareOut')}</dt>
                          <dd>{op.status === 'done' && op.tareKg ? `${t1(op.tareKg / 1000)} t` : '—'}</dd>
                        </>
                      ) : (
                        <>
                          <dt>{t('weights.tareIn')}</dt>
                          <dd>{op.tareKg ? `${t1(op.tareKg / 1000)} t` : '—'}</dd>
                          <dt>{t('weights.ordered')}</dt>
                          <dd>{t1(op.plannedQty)} t</dd>
                          <dt>{t('weights.loaded')}</dt>
                          <dd>
                            {t1(op.doneQty)} t{op.unit ? ` ← ${op.unit}` : ''}
                          </dd>
                          <dt>{t('weights.grossOut')}</dt>
                          <dd>{op.status === 'done' && op.grossKg ? `${t1(op.grossKg / 1000)} t` : '—'}</dd>
                        </>
                      )}
                      {op.status === 'done' && netT(op) !== null && (
                        <>
                          <dt>{t('weights.net')}</dt>
                          <dd className="strong">
                            {t1(netT(op)!)} t
                            {op.direction === 'unload' && op.sample && op.sample.discountPct > 0 && (
                              <span className="muted"> · {t('weights.afterDiscount', { t: t1((netT(op)! * (100 - op.sample.discountPct)) / 100) })}</span>
                            )}
                          </dd>
                        </>
                      )}
                    </dl>

                    {op.direction === 'unload' && (
                      <div className="gr-grade">
                        <div className="small strong">{t('grade.title')}</div>
                        {op.sample ? (
                          <>
                            <ul className="liq-check">
                              {GRADES.map((g) => {
                                const over = op.sample![g] > GRAIN_LIMITS[g];
                                return (
                                  <li key={g}>
                                    <span>
                                      {t(`grade.${g}`)} <span className="muted small">({t('grade.limit', { max: num(GRAIN_LIMITS[g]) })})</span>
                                    </span>
                                    <span className={over ? 'strong warn-text' : 'strong ok-text'}>{num(op.sample![g], 2)}%</span>
                                  </li>
                                );
                              })}
                            </ul>
                            <p className={`small ${op.sample.decision === 'accept' ? 'ok-text' : 'warn-text'}`}>
                              {t(`grade.decision.${op.sample.decision}`, { pct: num(op.sample.discountPct, 2) })} ·{' '}
                              <span className="muted">{t('grade.at', { time: hm(op.sample.at, tz) })}</span>
                            </p>
                          </>
                        ) : (
                          <p className="small muted">{op.status === 'scheduled' ? t('grade.afterArrival') : t('grade.waiting')}</p>
                        )}
                        {op.status === 'waiting' && (
                          <div className="gr-grade__form">
                            {GRADES.map((g) => (
                              <label key={g} className="field">
                                <span className="small">{t(`grade.${g}`)} (%)</span>
                                <input
                                  className="input input--small"
                                  type="number"
                                  min={0}
                                  step={0.1}
                                  value={grade[g]}
                                  aria-label={t(`grade.${g}`)}
                                  onChange={(e) => setGrade({ ...grade, [g]: e.target.value })}
                                />
                              </label>
                            ))}
                            <button
                              type="button"
                              className="btn btn-small"
                              disabled={busy || GRADES.some((g) => grade[g] === '')}
                              onClick={() =>
                                void act('classify', { moisture: Number(grade.moisture), impurity: Number(grade.impurity), damaged: Number(grade.damaged) }, t('grade.saved', { plate: op.plate })).then(
                                  (ok) => ok && setGrade({ moisture: '', impurity: '', damaged: '' }),
                                )
                              }
                            >
                              {op.sample ? t('grade.redo') : t('grade.save')}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="stack">
                      {op.status === 'scheduled' && (
                        <div className="row-actions">
                          <span className="wh-vols">
                            <input
                              className="input input--small"
                              type="number"
                              min={3000}
                              value={weight}
                              placeholder="kg"
                              aria-label={t(`actions.entryWeight.${op.direction}`)}
                              onChange={(e) => setWeight(e.target.value)}
                            />
                            <button type="button" className="btn btn-small btn-primary" disabled={busy || !(Number(weight) > 0)} onClick={() => void act('arrive', { weightKg: Number(weight) }, tO('arrived', { plate: op.plate }))}>
                              {t(`actions.arrive.${op.direction}`)}
                            </button>
                          </span>
                        </div>
                      )}
                      {op.status === 'waiting' && op.state !== 'blocked' && (op.direction === 'load' || op.sample) && (
                        <div className="wh-free">
                          <span className="small muted">{t(`actions.free.${op.direction}`, { product: op.product ?? '' })}</span>
                          {freePoints.length === 0 && <span className="small muted">{t('actions.noFree')}</span>}
                          {freePoints.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className="btn btn-small"
                              disabled={busy}
                              onClick={() => void act('call', { equipmentId: p.id }, t(`actions.called.${op.direction}`, { plate: op.plate, point: p.code }))}
                            >
                              {p.kind === 'dumper' ? `${p.code} → ${p.hopper ?? ''} → ${p.unit}` : `${p.code} · ${t(`kind.${p.kind}`)}`}
                            </button>
                          ))}
                        </div>
                      )}
                      {op.status === 'running' && (
                        <div className="row-actions">
                          <span className="wh-vols">
                            <input className="input input--small" type="number" min={0.1} step={0.1} value={qty} placeholder="t" aria-label={t(`actions.step.${op.direction}`)} onChange={(e) => setQty(e.target.value)} />
                            <button type="button" className="btn btn-small" disabled={busy || !(Number(qty) > 0)} onClick={() => void act('step', { qty: Number(qty) }, t('actions.stepped', { qty: Number(qty) }))}>
                              {t(`actions.step.${op.direction}`)}
                            </button>
                          </span>
                          <button type="button" className="btn btn-small btn-primary" disabled={busy || op.doneQty <= 0} onClick={() => void act('finish', {}, t(`actions.finished.${op.direction}`, { plate: op.plate }))}>
                            {t('actions.finish')}
                          </button>
                        </div>
                      )}
                      {op.status === 'weighing' && (
                        <div className="row-actions">
                          <span className="wh-vols">
                            <input className="input input--small" type="number" min={3000} value={weight} placeholder="kg" aria-label={t(`actions.exitWeight.${op.direction}`)} onChange={(e) => setWeight(e.target.value)} />
                            <button type="button" className="btn btn-small btn-primary" disabled={busy || !(Number(weight) > 0)} onClick={() => void act('weigh', { weightKg: Number(weight) }, t('actions.weighed', { plate: op.plate }))}>
                              {t(`actions.exitWeight.${op.direction}`)}
                            </button>
                          </span>
                        </div>
                      )}
                      {op.status === 'done' && <p className="small muted">{t('ops.leftAt', { time: op.leftAt ? hm(op.leftAt, tz) : '—' })}</p>}
                      {['scheduled', 'waiting'].includes(op.status) && (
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

          {/* silos */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div>
                <strong>{t('silos.title')}</strong>
                <div className="muted small">{t('silos.hint')}</div>
              </div>
            </div>
            <div className="liq-tanks-wrap">
              <div className="gr-silos">
                {silos.map((s: Silo) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`liq-tank gr-silo${s.kind !== 'silo' ? ' gr-silo--bin' : ''}${siloSel === s.id ? ' liq-tank--sel' : ''}`}
                    aria-label={`${s.code}, ${s.product ?? '—'}, ${num(s.pct, 0)}% (${num(s.stock, 0)} / ${num(s.capacity, 0)} t)${s.temperatureC !== null ? `, ${num(s.temperatureC)} °C` : ''}, ${t(`silos.state.${s.state}`)}`}
                    onClick={() => setSiloSel(s.id)}
                  >
                    <strong>{s.code}</strong>
                    <span className="small">{s.kind === 'silo' ? (s.product ?? t('silos.noProduct')) : t(`unitKind.${s.kind}`)}</span>
                    <span className="liq-tank__body gr-silo__body">
                      <i className="liq-tank__mark liq-tank__mark--high" style={{ bottom: `${s.highPct}%` }} />
                      <i className="liq-tank__fill" style={{ height: `${Math.min(100, s.pct)}%`, background: color(s.productCode) }} />
                    </span>
                    <span className="strong">{fmt.number(s.pct, { maximumFractionDigits: 0 })}%</span>
                    <span className="small">
                      {num(s.stock, 0)} / {num(s.capacity, 0)} t
                    </span>
                    {s.temperatureC !== null && <span className={`badge ${s.temperatureC >= s.maxTempC ? 'badge--gr-discount' : 'badge--gr-ok'}`}>{num(s.temperatureC)} °C</span>}
                    <span className={`badge badge--silo-${s.state}`}>{t(`silos.state.${s.state}`)}</span>
                  </button>
                ))}
              </div>
              <div className="wh-slot-detail">
                {silo && (
                  <>
                    <div className="small muted">{t(`unitKind.${silo.kind}`)}</div>
                    <div className="strong">
                      {silo.code} · {silo.product ?? t('silos.noProduct')}
                    </div>
                    <dl className="wh-dl">
                      <dt>{t('silos.stock')}</dt>
                      <dd>{num(silo.stock)} t</dd>
                      <dt>{t('silos.free')}</dt>
                      <dd>{num(Math.max(0, silo.capacity - silo.stock))} t</dd>
                      <dt>{t('silos.temperature')}</dt>
                      <dd>
                        {silo.temperatureC === null ? '—' : `${num(silo.temperatureC)} °C`}
                        {silo.temperatureC !== null && silo.temperatureC >= silo.maxTempC && <span className="warn-text"> · {t('silos.aerate')}</span>}
                      </dd>
                      <dt>{t('silos.thermoAt')}</dt>
                      <dd>{silo.thermoAt ? fmt.dateTime(new Date(silo.thermoAt), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz }) : '—'}</dd>
                      <dt>{t('silos.measured')}</dt>
                      <dd>{silo.measuredAt ? fmt.dateTime(new Date(silo.measuredAt), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz }) : '—'}</dd>
                      {silo.source && (
                        <>
                          <dt>{t('silos.source')}</dt>
                          <dd>{silo.source}</dd>
                        </>
                      )}
                    </dl>
                    <p className="small muted">{t('silos.note')}</p>
                    {silo.kind !== 'silo' && (
                      <div className="liq-gauge">
                        <strong className="small">{t('silos.fill', { silo: silo.source ?? '—' })}</strong>
                        <input className="input input--small" type="number" min={0.1} placeholder="t" aria-label={t('silos.fillQty')} value={unitForm.fill} onChange={(e) => setUnitForm({ ...unitForm, fill: e.target.value })} />
                        <button
                          type="button"
                          className="btn btn-small"
                          disabled={busy || !(Number(unitForm.fill) > 0)}
                          onClick={() => void run(`/dry-bulk/units/${silo.id}/fill`, { qty: Number(unitForm.fill) }, t('silos.filled', { unit: silo.code, qty: Number(unitForm.fill) }))}
                        >
                          {t('silos.fillSave')}
                        </button>
                      </div>
                    )}
                    <div className="liq-gauge">
                      <strong className="small">{t('silos.thermometry')}</strong>
                      <input className="input input--small" type="number" step={0.1} placeholder="°C" aria-label={t('silos.temperature')} value={unitForm.temp} onChange={(e) => setUnitForm({ ...unitForm, temp: e.target.value })} />
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busy || unitForm.temp === ''}
                        onClick={() => void run(`/dry-bulk/units/${silo.id}/thermometry`, { temperatureC: Number(unitForm.temp) }, t('silos.thermoSaved', { unit: silo.code }))}
                      >
                        {t('silos.save')}
                      </button>
                    </div>
                    <div className="liq-gauge">
                      <strong className="small">{t('silos.count')}</strong>
                      <input className="input input--small" type="number" min={0} placeholder="t" aria-label={t('silos.countQty')} value={unitForm.stock} onChange={(e) => setUnitForm({ ...unitForm, stock: e.target.value })} />
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busy || unitForm.stock === ''}
                        onClick={() => void run(`/dry-bulk/units/${silo.id}/stock`, { stockT: Number(unitForm.stock) }, t('silos.countSaved', { unit: silo.code }))}
                      >
                        {t('silos.save')}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
            <p className="small muted pad">
              {t('limitsNote', {
                moisture: num(GRAIN_LIMITS.moisture),
                impurity: num(GRAIN_LIMITS.impurity),
                damaged: num(GRAIN_LIMITS.damaged),
                rMoisture: num(GRAIN_REJECT.moisture),
                rImpurity: num(GRAIN_REJECT.impurity),
                rDamaged: num(GRAIN_REJECT.damaged),
              })}
            </p>
          </div>
        </>
      )}

      {drawer && d && (
        <DryOpDrawer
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

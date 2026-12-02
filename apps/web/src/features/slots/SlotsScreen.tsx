'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { RefOption, SlotCell, SlotDay, SlotVessel } from '@docka/shared';
import { Link } from '@/i18n/navigation';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import SlotPanel from './SlotPanel';
import TemplatesDrawer from './TemplatesDrawer';
import ConstraintDrawer from './ConstraintDrawer';
import { addDays, hm, todayIn } from './ztime';

const EVENT_ICON: Record<SlotVessel['events'][number]['kind'], string> = {
  beginReceive: '▶',
  dryCutoff: '✂',
  reeferCutoff: '✂',
  hazardCutoff: '✂',
  emptyPickup: '◇',
  beginDelivery: '⇩',
};

/** Faixa de cor da célula (mesmas do protótipo). */
const band = (s: SlotCell) => {
  if (s.isClosed) return 'closed';
  const pct = s.effectiveCapacity ? (s.booked / s.effectiveCapacity) * 100 : 100;
  if (pct >= 100) return 'full';
  if (pct >= 85) return 'high';
  if (pct >= 60) return 'mid';
  return 'low';
};

export default function SlotsScreen({
  canManage,
  canSeeVessels,
  defaultFacilityId,
}: {
  canManage: boolean;
  canSeeVessels: boolean;
  defaultFacilityId: string | null;
}) {
  const t = useTranslations('slots');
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

  const [date, setDate] = useState(() => todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone));
  const day = useLoader<SlotDay | null>(
    () => (facilityId ? apiRequest(locale, `/slots/day?facilityId=${facilityId}&date=${date}`) : Promise.resolve(null)),
    [locale, facilityId, date],
  );
  const data = day.data;
  const tz = data?.timezone ?? 'America/Sao_Paulo';

  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'templates' | 'constraint' | null>(null);
  useEffect(() => setSelected(null), [facilityId, date]);

  const visible = useMemo(() => (data?.types ?? []).filter((x) => !hidden.has(x.id)), [data, hidden]);

  /** Linhas da grade: cada início de janela; janelas mais longas ocupam várias linhas. */
  const grid = useMemo(() => {
    if (!data) return null;
    const vis = new Set(visible.map((x) => x.id));
    const slots = data.slots.filter((s) => vis.has(s.operationTypeId));
    const starts = [...new Set(slots.map((s) => s.startsAt))].sort();
    const rowEnd = starts.map((st, i) => {
      const ends = slots.filter((s) => s.startsAt === st).map((s) => s.endsAt);
      const min = ends.sort()[0];
      return i + 1 < starts.length && starts[i + 1] < min ? starts[i + 1] : min;
    });
    const placed = slots.map((s) => {
      const r0 = starts.indexOf(s.startsAt);
      let r1 = starts.findIndex((x) => x >= s.endsAt);
      if (r1 < 0) r1 = starts.length;
      return { s, col: visible.findIndex((x) => x.id === s.operationTypeId), r0, r1 };
    });
    const events = (data.vessels ?? []).flatMap((v) => v.events.map((e) => ({ ...e, v })));
    const rowEvents = starts.map((st, i) => events.filter((e) => e.at >= st && e.at < (starts[i + 1] ?? rowEnd[i])));
    const totals = visible.map((x) => {
      const ss = slots.filter((s) => s.operationTypeId === x.id && !s.isClosed);
      return { booked: ss.reduce((a, s) => a + s.booked, 0), cap: ss.reduce((a, s) => a + s.effectiveCapacity, 0) };
    });
    return { starts, rowEnd, placed, rowEvents, totals };
  }, [data, visible]);

  const sel = data?.slots.find((s) => s.id === selected) ?? null;
  const selType = sel ? data?.types.find((x) => x.id === sel.operationTypeId) : null;
  const dateLabel = fmt.dateTime(new Date(`${date}T12:00:00`), { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  const facilityLabel = facilities.data?.find((f) => f.id === facilityId)?.label ?? '';
  const pct = data && data.totals.capacity ? Math.round((data.totals.booked / data.totals.capacity) * 100) : 0;
  const dt = (iso: string) => fmt.dateTime(new Date(iso), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz });
  const isToday = date === todayIn(tz);
  /** "30/11 14:00–16:00" no mesmo dia; senão as duas datas. */
  const period = (a: string, b: string) => {
    const da = fmt.dateTime(new Date(a), { day: '2-digit', month: '2-digit', timeZone: tz });
    const db = fmt.dateTime(new Date(new Date(b).getTime() - 1), { day: '2-digit', month: '2-digit', timeZone: tz });
    return da === db ? `${da} ${hm(a, tz)}–${hm(b, tz, true)}` : `${dt(a)} – ${dt(b)}`;
  };

  const removeConstraint = async (id: string, reason: string) => {
    if (!window.confirm(t('constraints.removeConfirm', { reason }))) return;
    try {
      await apiRequest(locale, `/capacity-constraints/${id}/cancel`, { method: 'POST' });
      showToast(t('constraints.removed'));
      void day.reload();
    } catch (e) {
      showToast(tr((e as { error?: { code?: string } }).error?.code ?? 'errors.generic'));
    }
  };

  return (
    <section className="content content--wide">
      <div className="page-head">
        <div>
          <div className="breadcrumb">{tAll('windows.title')}</div>
          <h1>{tAll('slots.title')}</h1>
          <p className="muted">{t('subtitle')}</p>
        </div>
        <div className="page-head__actions">
          <button type="button" className="btn" disabled={!facilityId} onClick={() => setDrawer('templates')}>
            {tAll('slots.weeklyTemplate')}
          </button>
          {canManage && (
            <button type="button" className="btn btn-primary" disabled={!data} onClick={() => setDrawer('constraint')}>
              + {t('newConstraint')}
            </button>
          )}
        </div>
      </div>

      <div className="toolbar toolbar--bare">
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
        <div className="period">
          <button type="button" className="btn btn-small" aria-label={t('prevDay')} title={t('prevDay')} onClick={() => setDate(addDays(date, -1))}>
            ‹
          </button>
          <input className="input input-date" type="date" value={date} aria-label={tAll('slots.title')} onChange={(e) => e.target.value && setDate(e.target.value)} />
          <button type="button" className="btn btn-small" aria-label={t('nextDay')} title={t('nextDay')} onClick={() => setDate(addDays(date, 1))}>
            ›
          </button>
          <button type="button" className="btn btn-small" disabled={isToday} onClick={() => setDate(todayIn(tz))}>
            {t('today')}
          </button>
          <strong className="date-label">{dateLabel}</strong>
        </div>
      </div>

      {day.error && <div className="alert alert-error">{tr(day.error)}</div>}

      {data && (
        <>
          <div className="kpis">
            <div className="card kpi">
              <div className="muted small">{t('kpi.capacity')}</div>
              <div className="kpi__value">{fmt.number(data.totals.capacity)}</div>
              <div className="muted small">{t('kpi.unit')}</div>
            </div>
            <div className="card kpi">
              <div className="muted small">{tAll('slots.booked')}</div>
              <div className="kpi__value">{fmt.number(data.totals.booked)}</div>
              <div className="muted small">{t('kpi.freeCount', { count: data.totals.free })}</div>
            </div>
            <div className="card kpi">
              <div className="muted small">{tAll('slots.occupancy')}</div>
              <div className="kpi__value">{pct}%</div>
              <div className="kpi__bar" aria-hidden="true">
                <i style={{ width: `${Math.min(pct, 100)}%` }} className={pct >= 100 ? 'full' : pct >= 85 ? 'high' : ''} />
              </div>
            </div>
            <div className="card kpi">
              <div className="muted small">{t('kpi.closed')}</div>
              <div className="kpi__value">{data.totals.closed}</div>
              <div className="muted small">{t('kpi.constraints', { count: data.constraints.length })}</div>
            </div>
          </div>

          {data.constraints.map((c) => (
            <div key={c.id} className={`restriction restriction--${c.constraintType}`}>
              <div>
                <strong>{t(`constraintTypes.${c.constraintType}`)}</strong>
                {' · '}
                {c.operationTypeName ?? t('fields.allTypes')}
                {' · '}
                {period(c.startsAt, c.endsAt)}
                {c.value !== null && <> · {c.companyName ? `${c.companyName}: ` : ''}{t('constraints.toValue', { count: c.value })}</>}
                {c.reason && <span className="restriction__reason"> — {c.reason}</span>}
                {c.createdByName && <span className="muted small"> ({t('constraints.by', { name: c.createdByName })})</span>}
              </div>
              {canManage && (
                <button type="button" className="btn btn-small" onClick={() => void removeConstraint(c.id, c.reason ?? '')}>
                  {t('constraints.remove')}
                </button>
              )}
            </div>
          ))}

          {data.vessels.length > 0 && (
            <div className="card vessel-strip">
              <div className="vessel-strip__title">
                <strong>{t('vessels.title')}</strong>
                {canSeeVessels && (
                  <Link href="/janelas/navios" className="small">
                    {t('vessels.open')} →
                  </Link>
                )}
              </div>
              <ul>
                {data.vessels.map((v) => (
                  <li key={v.id}>
                    <span className="mono strong">{v.visitRef}</span> {v.vesselName}
                    <span className={`badge ${v.receivingOpen ? 'badge--active' : 'badge--suspended'}`}>
                      {v.isLocked ? `🔒 ${t('vessels.locked')}` : v.receivingOpen ? t('vessels.receivingOpen') : t('vessels.receivingClosed')}
                    </span>
                    {v.dryCutoffAt && <span className="muted small">{t('vessels.cutoffAt', { date: dt(v.dryCutoffAt) })}</span>}
                    {v.events.map((e) => (
                      <span key={e.kind + e.at} className="tag tag--event" title={t(`vessels.events.${e.kind}`)}>
                        {EVENT_ICON[e.kind]} {hm(e.at, tz)} {t(`vessels.events.${e.kind}`)}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="slots-layout">
            <div className="card slots-grid-card">
              <div className="slots-filters">
                <span className="muted small">{t('typesFilter')}</span>
                {data.types.map((x) => {
                  const on = !hidden.has(x.id);
                  return (
                    <button
                      key={x.id}
                      type="button"
                      aria-pressed={on}
                      className={on ? 'type-chip type-chip--on' : 'type-chip'}
                      onClick={() =>
                        setHidden((h) => {
                          const n = new Set(h);
                          if (on && visible.length > 1) n.add(x.id);
                          else n.delete(x.id);
                          return n;
                        })
                      }
                    >
                      {x.name}
                    </button>
                  );
                })}
                <div className="slots-legend small">
                  {(['low', 'mid', 'high', 'full', 'closed'] as const).map((b) => (
                    <span key={b} className="slots-legend__item">
                      <i className={`swatch swatch--${b}`} /> {t(`legend.${b}`)}
                    </span>
                  ))}
                </div>
              </div>

              {!data.hasTemplates && data.slots.length === 0 && (
                <div className="empty">
                  <p>{t('empty.noTemplates')}</p>
                  {canManage && (
                    <button type="button" className="btn btn-primary" onClick={() => setDrawer('templates')}>
                      {tAll('slots.weeklyTemplate')}
                    </button>
                  )}
                </div>
              )}
              {data.hasTemplates && data.slots.length === 0 && <p className="empty">{t('empty.noSlots')}</p>}

              {grid && grid.starts.length > 0 && (
                <div className="slots-scroll">
                  <div
                    className="slots-grid"
                    role="grid"
                    aria-label={tAll('slots.title')}
                    style={{ minWidth: 112 + visible.length * 84, gridTemplateColumns: `104px repeat(${visible.length}, minmax(76px, 1fr))`, gridTemplateRows: `auto repeat(${grid.starts.length}, minmax(46px, auto))` }}
                  >
                    <div className="slots-grid__head slots-grid__corner">{t('hour')}</div>
                    {visible.map((x, i) => (
                      <div key={x.id} className="slots-grid__head" style={{ gridColumn: i + 2 }}>
                        <div className="strong">{x.name}</div>
                        <div className="muted small">
                          {grid.totals[i].booked}/{grid.totals[i].cap}
                        </div>
                      </div>
                    ))}
                    {grid.starts.map((st, i) => (
                      <div key={st} className="slots-grid__hour" style={{ gridRow: i + 2 }}>
                        <span>
                          {hm(st, tz)}–{hm(grid.rowEnd[i], tz, true)}
                        </span>
                        {grid.rowEvents[i].length > 0 && (
                          <span className="slots-grid__events">
                            {grid.rowEvents[i].map((e) => (
                              <span key={e.v.id + e.kind} title={`${e.v.visitRef} ${e.v.vesselName}: ${t(`vessels.events.${e.kind}`)} ${hm(e.at, tz)}`}>
                                {EVENT_ICON[e.kind]} {e.v.visitRef}
                              </span>
                            ))}
                          </span>
                        )}
                      </div>
                    ))}
                    {grid.placed.map(({ s, col, r0, r1 }) => {
                      const typeName = visible[col].name;
                      const hour = `${hm(s.startsAt, tz)}–${hm(s.endsAt, tz, true)}`;
                      const p = s.effectiveCapacity ? Math.round((s.booked / s.effectiveCapacity) * 100) : 0;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          role="gridcell"
                          aria-selected={s.id === selected}
                          aria-label={s.isClosed ? t('cell.ariaClosed', { type: typeName, hour }) : t('cell.aria', { type: typeName, hour, booked: s.booked, capacity: s.effectiveCapacity })}
                          className={`slot-cell slot-cell--${band(s)}${s.past ? ' slot-cell--past' : ''}${s.id === selected ? ' slot-cell--selected' : ''}`}
                          style={{ gridColumn: col + 2, gridRow: `${r0 + 2} / ${r1 + 2}` }}
                          onClick={() => setSelected(s.id)}
                        >
                          {s.isClosed ? (
                            <span className="slot-cell__main">{t('cell.closed')}</span>
                          ) : (
                            <>
                              <span className="slot-cell__main">
                                {s.booked}/{s.effectiveCapacity}
                              </span>
                              <span className="slot-cell__sub">{p}%</span>
                            </>
                          )}
                          {(s.reducedTo !== null && s.reducedTo < s.capacity && !s.isClosed) || s.capacityOverride ? (
                            <span className="slot-cell__flags" title={s.capacityOverride ? t('cell.override') : t('cell.reduced', { count: s.reducedTo ?? 0 })}>
                              {s.capacityOverride ? '✎' : '↓'}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {sel && selType ? (
              <SlotPanel
                key={sel.id}
                slotId={sel.id}
                typeName={selType.name}
                tz={tz}
                dateLabel={dateLabel}
                canManage={canManage}
                onChanged={() => void day.reload()}
                onToast={showToast}
              />
            ) : (
              <aside className="card slot-panel slot-panel--hint">
                <p className="muted">{t('panel.pick')}</p>
              </aside>
            )}
          </div>
        </>
      )}

      {drawer === 'templates' && facilityId && (
        <TemplatesDrawer
          facilityId={facilityId}
          facilityLabel={facilityLabel}
          tz={tz}
          canManage={canManage}
          onClose={() => setDrawer(null)}
          onChanged={() => void day.reload()}
          onToast={showToast}
        />
      )}
      {drawer === 'constraint' && data && (
        <ConstraintDrawer
          facilityId={facilityId}
          tz={tz}
          date={date}
          types={data.types}
          onClose={() => setDrawer(null)}
          onCreated={() => {
            setDrawer(null);
            void day.reload();
          }}
          onToast={showToast}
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

'use client';

import type React from 'react';
import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { VEHICLE_HOLD_TYPES, YARD_FLAGS, YARD_KINDS, YARD_PARENT, holdPermission, type RoroFacility, type RoroLane, type RoroVehicleRow, type RoroYardNode, type YardFlag, type YardKind, type YardSearchResult } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import VehicleDetail from './VehicleDetail';
import { Field, HoldTags, StatusBadge, UseBar, Vin, useApiErrors } from './ui';

/** Todos os nós de um tipo, para escolher o pai de um novo nível. */
function nodesOf(nodes: RoroYardNode[], kind: YardKind, path: string[] = []): { id: string; label: string }[] {
  return nodes.flatMap((n) => [
    ...(n.kind === kind ? [{ id: n.id, label: [...path, n.code].join(' › ') + (n.name ? ` · ${n.name}` : '') }] : []),
    ...nodesOf(n.children, kind, [...path, n.code]),
  ]);
}

export default function YardScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const yard = useLoader<RoroYardNode[]>(() => apiRequest(locale, `/roro/yard?facilityId=${facility.id}`), [locale, facility.id]);
  const canYard = me.permissions.includes('roro.yard');
  const [lane, setLane] = useState<RoroLane | null>(null);
  const [adding, setAdding] = useState(false);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  // cor por POD: ordem fixa (alfabética) dos destinos presentes no pátio
  const pods = [...new Set(flatten(yard.data ?? []).flatMap((l) => l.pods))].sort();
  const podClass = (p: string) => `roro-pod roro-pod--${pods.indexOf(p) % 6}`;

  return (
    <>
      <YardSearch facility={facility} yard={yard.data ?? []} pods={pods} onOpen={setVehicleId} />
      <div className="ext-filters">
        {pods.length > 0 && (
          <div className="roro-legend" aria-label={t('yard.podLegend')}>
            <span className="muted small">{t('yard.podLegend')}:</span>
            {pods.map((p) => (
              <span key={p} className={podClass(p)}>
                {p}
              </span>
            ))}
          </div>
        )}
        {canYard && (
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            {t('yard.add')}
          </button>
        )}
      </div>
      {yard.error && <div className="alert alert-error">{tr(yard.error)}</div>}
      {yard.data?.length === 0 && <div className="card pad empty">{t('yard.empty')}</div>}
      {yard.data?.map((park) => (
        <section key={park.id} className="card pad roro-park">
          <NodeHead n={park} />
          {park.children.map((zone) => (
            <div key={zone.id} className="roro-zone">
              <NodeHead n={zone} small />
              {zone.children.map((block) => (
                <div key={block.id} className="roro-block">
                  <NodeHead n={block} small />
                  <div className="roro-lanes" style={gridOf(block.lanes)}>
                    {block.lanes.map((l) => (
                      <button
                        type="button"
                        key={l.id}
                        className={`roro-lane${l.status !== 'active' ? ' roro-lane--off' : ''}${l.duplicates ? ' roro-lane--dup' : ''}`}
                        style={cellOf(block.lanes, l)}
                        onClick={() => setLane(l)}
                        aria-label={t('yard.laneLabel', { code: l.code, n: l.vehicles })}
                      >
                        <div className="roro-lane__head">
                          <b className="mono">{l.code}</b>
                          <span className="muted small">{[l.rowLabel, l.colLabel].filter(Boolean).join(' · ')}</span>
                        </div>
                        <div className="small">
                          {t('yard.ceuOf', { used: fmt.number(l.usedCeu), cap: l.ceuCapacity == null ? '—' : fmt.number(l.ceuCapacity) })}
                        </div>
                        <UseBar used={l.usedCeu} cap={l.ceuCapacity} label="CEU" />
                        <div className="small">
                          {t('yard.mOf', { used: fmt.number(l.usedM), cap: l.lengthM == null ? '—' : fmt.number(l.lengthM) })}
                        </div>
                        <UseBar used={l.usedM} cap={l.lengthM} label="m" />
                        <div className="roro-lane__foot">
                          <span className="small">{t('yard.vehicles', { n: l.vehicles })}</span>
                          {l.pods.map((p) => (
                            <span key={p} className={podClass(p)}>
                              {p}
                            </span>
                          ))}
                          {l.covered && <span className="tag">{t('yard.covered')}</span>}
                          {l.troubles > 0 && <span className="roro-trouble">{t('yard.laneTroubles', { n: l.troubles })}</span>}
                          {l.duplicates > 0 && <span className="badge badge--blocked">{t('yard.laneDuplicates', { n: l.duplicates })}</span>}
                          {l.status !== 'active' && <span className="badge badge--blocked">{t(`yard.statuses.${l.status}`)}</span>}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </section>
      ))}
      {lane && !vehicleId && (
        <LaneDrawer
          lane={lane}
          canYard={canYard}
          onClose={() => setLane(null)}
          onOpen={(id) => setVehicleId(id)}
          onSaved={(msg) => (showToast(msg), void yard.reload(), setLane(null))}
        />
      )}
      {vehicleId && (
        <VehicleDetail
          id={vehicleId}
          facility={facility}
          canEdit={me.permissions.includes('roro.edit')}
          canHold={VEHICLE_HOLD_TYPES.some((h) => me.permissions.includes(holdPermission(h)))}
          permissions={me.permissions}
          onClose={() => setVehicleId(null)}
          onChanged={(msg) => (showToast(msg), void yard.reload())}
          onEdit={() => undefined}
        />
      )}
      {adding && (
        <Drawer title={t('yard.add')} onClose={() => setAdding(false)} closeLabel={tAll('common.close')}>
          <AddUnit facility={facility} yard={yard.data ?? []} onDone={(msg) => (setAdding(false), showToast(msg), void yard.reload())} onCancel={() => setAdding(false)} />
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

/** Mapa do bloco: faixas em filas × colunas quando todas têm os dois rótulos (R1..Rn, C1..Cn). */
const labelSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
function axes(lanes: RoroLane[]) {
  if (!lanes.length || lanes.some((l) => !l.rowLabel || !l.colLabel)) return null;
  const rows = [...new Set(lanes.map((l) => l.rowLabel!))].sort(labelSort);
  const cols = [...new Set(lanes.map((l) => l.colLabel!))].sort(labelSort);
  if (new Set(lanes.map((l) => `${l.rowLabel}|${l.colLabel}`)).size !== lanes.length) return null;
  return { rows, cols };
}
function gridOf(lanes: RoroLane[]): React.CSSProperties | undefined {
  const a = axes(lanes);
  return a ? { display: 'grid', gridTemplateColumns: `repeat(${a.cols.length}, minmax(180px, 1fr))` } : undefined;
}
function cellOf(lanes: RoroLane[], l: RoroLane): React.CSSProperties | undefined {
  const a = axes(lanes);
  return a ? { gridRow: a.rows.indexOf(l.rowLabel!) + 1, gridColumn: a.cols.indexOf(l.colLabel!) + 1 } : undefined;
}

/** Localizar no pátio: VIN ou últimos dígitos, situação, destino e local; mostra posição, ocorrências e chave. */
function YardSearch({ facility, yard, pods, onOpen }: { facility: RoroFacility; yard: RoroYardNode[]; pods: string[]; onOpen: (id: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const [q, setQ] = useState('');
  const [f, setF] = useState<{ q: string; flag: YardFlag | ''; pod: string; unitId: string; page: number }>({ q: '', flag: '', pod: '', unitId: '', page: 1 });
  const qs = new URLSearchParams({ facilityId: facility.id, page: String(f.page) });
  if (f.q) qs.set('q', f.q);
  if (f.flag) qs.set('flag', f.flag);
  if (f.pod) qs.set('pod', f.pod);
  if (f.unitId) qs.set('unitId', f.unitId);
  const res = useLoader<YardSearchResult>(() => apiRequest(locale, `/roro/yard/search?${qs.toString()}`), [locale, qs.toString()]);
  const units = [...nodesOf(yard, 'park'), ...nodesOf(yard, 'zone'), ...nodesOf(yard, 'block')].sort((a, b) => a.label.localeCompare(b.label));
  const showList = !!(f.q || f.flag || f.pod || f.unitId);
  const pages = Math.max(1, Math.ceil((res.data?.total ?? 0) / 50));
  return (
    <section className="card pad roro-ysearch">
      <div className="roro-ysearch__bar">
        <form
          className="inline-field"
          onSubmit={(e) => {
            e.preventDefault();
            setF((x) => ({ ...x, q: q.trim(), page: 1 }));
          }}
        >
          <input className="input mono" placeholder={t('yard.searchPlaceholder')} aria-label={t('yard.searchPlaceholder')} value={q} onChange={(e) => setQ(e.target.value.toUpperCase())} />
          <button type="submit" className="btn btn-primary">
            {t('find.button')}
          </button>
        </form>
        <label className="inline-field">
          <span>{t('yard.where')}</span>
          <select className="input" value={f.unitId} onChange={(e) => setF((x) => ({ ...x, unitId: e.target.value, page: 1 }))}>
            <option value="">{t('yard.everywhere')}</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>POD</span>
          <select className="input" value={f.pod} onChange={(e) => setF((x) => ({ ...x, pod: e.target.value, page: 1 }))}>
            <option value="">{t('yard.allPods')}</option>
            {pods.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        {showList && (
          <button type="button" className="btn" onClick={() => (setQ(''), setF({ q: '', flag: '', pod: '', unitId: '', page: 1 }))}>
            {t('yard.clear')}
          </button>
        )}
      </div>
      <div className="roro-chips roro-flags" role="radiogroup" aria-label={t('yard.flagsLabel')}>
        {YARD_FLAGS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={f.flag === k}
            className={`roro-toggle roro-flag roro-flag--${k}${f.flag === k ? ' roro-toggle--on' : ''}`}
            onClick={() => setF((x) => ({ ...x, flag: x.flag === k ? '' : k, page: 1 }))}
          >
            {t(`yard.flags.${k}`)} <b>{res.data?.counts[k] ?? '…'}</b>
          </button>
        ))}
      </div>
      {res.error && <div className="alert alert-error">{tr(res.error)}</div>}
      {showList && res.data && (
        <div className="table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>VIN</th>
                <th>{t('col.vehicle')}</th>
                <th>{t('fields.position')}</th>
                <th>POD</th>
                <th>{t('yard.situation')}</th>
                <th>{t('keys.where')}</th>
                <th>GPS</th>
              </tr>
            </thead>
            <tbody>
              {res.data.rows.map((r) => (
                <tr key={r.id} className="row-link" onClick={() => onOpen(r.id)}>
                  <td>
                    <button type="button" className="link-btn" onClick={() => onOpen(r.id)}>
                      <Vin vin={r.vin} />
                    </button>
                  </td>
                  <td>{[r.make, r.model, r.color].filter(Boolean).join(' · ')}</td>
                  <td className="mono small">
                    {r.position ?? t('find.noPosition')}
                    {r.slot != null ? ` · ${t('move.slotShort', { slot: r.slot })}` : ''}
                  </td>
                  <td className="mono">{r.pod ?? '—'}</td>
                  <td>
                    <span className="roro-flagtags">
                      {r.flags.filter((x) => x !== 'allocated').map((x) => (
                        <span key={x} className={`roro-flagtag roro-flag--${x}`}>
                          {t(`yard.flags.${x}`)}
                        </span>
                      ))}
                      {r.troubles.map((k) => (
                        <span key={k} className="roro-trouble">
                          {t(`trouble.kinds.${k}`)}
                        </span>
                      ))}
                      <HoldTags holds={r.holds} />
                    </span>
                    {r.duplicateOf.length > 0 && <div className="small">{t('yard.dupWith', { vins: r.duplicateOf.join(', ') })}</div>}
                  </td>
                  <td className="small">{r.key ?? '—'}</td>
                  <td>
                    {r.gps ? (
                      <a href={`https://www.google.com/maps?q=${r.gps.lat},${r.gps.lng}`} target="_blank" rel="noreferrer" className="small" onClick={(e) => e.stopPropagation()}>
                        {t('yard.map')}
                      </a>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
              {res.data.rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    {t('yard.searchEmpty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {pages > 1 && (
            <div className="roro-actions">
              <button type="button" className="btn btn-small" disabled={f.page <= 1} onClick={() => setF((x) => ({ ...x, page: x.page - 1 }))}>
                ‹
              </button>
              <span className="small">{t('yard.page', { page: f.page, pages })}</span>
              <button type="button" className="btn btn-small" disabled={f.page >= pages} onClick={() => setF((x) => ({ ...x, page: x.page + 1 }))}>
                ›
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function flatten(nodes: RoroYardNode[]): RoroLane[] {
  return nodes.flatMap((n) => [...n.lanes, ...flatten(n.children)]);
}

function NodeHead({ n, small }: { n: RoroYardNode; small?: boolean }) {
  const t = useTranslations('roro');
  const fmt = useFormatter();
  const pct = n.ceuCapacity ? Math.round((n.usedCeu / n.ceuCapacity) * 100) : 0;
  return (
    <div className={`roro-node${small ? ' roro-node--small' : ''}`}>
      {small ? <h3>{n.code}</h3> : <h2>{n.code}</h2>}
      {n.name && <span className="muted">{n.name}</span>}
      <span className="muted small">
        {t(`yard.kinds.${n.kind}`)} · {t('yard.summary', { n: n.vehicles, used: fmt.number(n.usedCeu), cap: fmt.number(n.ceuCapacity ?? 0), pct })}
      </span>
      {n.covered && <span className="tag">{t('yard.covered')}</span>}
      {n.status !== 'active' && <span className="badge badge--blocked">{t(`yard.statuses.${n.status}`)}</span>}
    </div>
  );
}

function LaneDrawer({ lane, canYard, onClose, onOpen, onSaved }: { lane: RoroLane; canYard: boolean; onClose: () => void; onOpen: (id: string) => void; onSaved: (m: string) => void }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const list = useLoader<RoroVehicleRow[]>(() => apiRequest(locale, `/roro/yard/lanes/${lane.id}`), [locale, lane.id]);
  const [f, setF] = useState({ ceuCapacity: lane.ceuCapacity == null ? '' : String(lane.ceuCapacity), laneLengthM: lane.lengthM == null ? '' : String(lane.lengthM), covered: lane.covered, status: lane.status, statusReason: '' });
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const save = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/yard/units/${lane.id}`, {
        method: 'PATCH',
        body: { ceuCapacity: f.ceuCapacity || null, laneLengthM: f.laneLengthM || null, covered: f.covered, status: f.status, statusReason: f.statusReason || null },
      });
      onSaved(t('toast.laneSaved', { lane: lane.code }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer title={lane.code} sub={lane.path} onClose={onClose} closeLabel={tAll('common.close')}>
      {canYard && (
        <div className="card pad roro-panel">
          <h3 className="ext-h3">{t('yard.capacity')}</h3>
          <div className="form-grid form-grid--flush form-grid--3">
            <Field label={t('yard.ceuCapacity')} error={err.fields.ceuCapacity}>
              <input className="input num" value={f.ceuCapacity} onChange={(e) => setF((x) => ({ ...x, ceuCapacity: e.target.value }))} aria-invalid={!!err.fields.ceuCapacity} />
            </Field>
            <Field label={t('yard.laneLengthM')} error={err.fields.laneLengthM}>
              <input className="input num" value={f.laneLengthM} onChange={(e) => setF((x) => ({ ...x, laneLengthM: e.target.value }))} aria-invalid={!!err.fields.laneLengthM} />
            </Field>
            <Field label={t('yard.status')} error={err.fields.status}>
              <select className="input" value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))}>
                {['active', 'blocked', 'maintenance', 'inactive'].map((x) => (
                  <option key={x} value={x}>
                    {t(`yard.statuses.${x}`)}
                  </option>
                ))}
              </select>
            </Field>
            {f.status !== 'active' && (
              <Field label={t('yard.statusReason')} wide>
                <input className="input" maxLength={200} value={f.statusReason} onChange={(e) => setF((x) => ({ ...x, statusReason: e.target.value }))} />
              </Field>
            )}
            <Field label={t('yard.covered')}>
              <label className="check">
                <input type="checkbox" checked={f.covered} onChange={(e) => setF((x) => ({ ...x, covered: e.target.checked }))} /> {t('yard.coveredYes')}
              </label>
            </Field>
          </div>
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="roro-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
              {t('form.save')}
            </button>
          </div>
        </div>
      )}
      <h3 className="section-title">{t('yard.inLane', { n: list.data?.length ?? 0 })}</h3>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <table className="table table--compact">
        <tbody>
          {list.data?.map((v) => (
            <tr key={v.id} className="row-link" onClick={() => onOpen(v.id)}>
              <td>
                <button type="button" className="link-btn" onClick={() => onOpen(v.id)}>
                  <Vin vin={v.vin} />
                </button>
              </td>
              <td>{[v.make, v.model].filter(Boolean).join(' ')}</td>
              <td className="mono">{v.pod ?? '—'}</td>
              <td>
                <StatusBadge status={v.status} /> <HoldTags holds={v.holds} />
              </td>
            </tr>
          ))}
          {list.data?.length === 0 && (
            <tr>
              <td className="empty">{t('yard.laneEmpty')}</td>
            </tr>
          )}
        </tbody>
      </table>
    </Drawer>
  );
}

function AddUnit({ facility, yard, onDone, onCancel }: { facility: RoroFacility; yard: RoroYardNode[]; onDone: (m: string) => void; onCancel: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [f, setF] = useState({ kind: 'lane' as YardKind, parentId: '', code: '', name: '', ceuCapacity: '', laneLengthM: '', covered: false, rowLabel: '', colLabel: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const parentKind = YARD_PARENT[f.kind];
  const parents = parentKind ? nodesOf(yard, parentKind) : [];
  const save = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, '/roro/yard/units', {
        method: 'POST',
        body: { ...f, facilityId: facility.id, parentId: f.parentId || null, ceuCapacity: f.ceuCapacity || null, laneLengthM: f.laneLengthM || null, name: f.name || null },
      });
      onDone(t('toast.unitAdded', { code: f.code.toUpperCase() }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="roro-form">
      <div className="form-grid form-grid--flush form-grid--3">
        <Field label={t('yard.kind')}>
          <select className="input" value={f.kind} onChange={(e) => setF((x) => ({ ...x, kind: e.target.value as YardKind, parentId: '' }))}>
            {YARD_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`yard.kinds.${k}`)}
              </option>
            ))}
          </select>
        </Field>
        {parentKind && (
          <Field label={t(`yard.kinds.${parentKind}`)} error={err.fields.parentId} wide>
            <select className="input" value={f.parentId} onChange={set('parentId')} aria-invalid={!!err.fields.parentId}>
              <option value="">{t('pick')}</option>
              {parents.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={t('yard.code')} error={err.fields.code}>
          <input className="input mono" maxLength={20} value={f.code} onChange={(e) => setF((x) => ({ ...x, code: e.target.value.toUpperCase() }))} aria-invalid={!!err.fields.code} />
        </Field>
        <Field label={t('yard.name')} error={err.fields.name}>
          <input className="input" maxLength={80} value={f.name} onChange={set('name')} />
        </Field>
        {f.kind === 'lane' && (
          <>
            <Field label={t('yard.ceuCapacity')} error={err.fields.ceuCapacity}>
              <input className="input num" value={f.ceuCapacity} onChange={set('ceuCapacity')} aria-invalid={!!err.fields.ceuCapacity} />
            </Field>
            <Field label={t('yard.laneLengthM')} error={err.fields.laneLengthM}>
              <input className="input num" value={f.laneLengthM} onChange={set('laneLengthM')} aria-invalid={!!err.fields.laneLengthM} />
            </Field>
            <Field label={t('yard.row')}>
              <input className="input mono" maxLength={10} value={f.rowLabel} onChange={set('rowLabel')} />
            </Field>
            <Field label={t('yard.col')}>
              <input className="input mono" maxLength={10} value={f.colLabel} onChange={set('colLabel')} />
            </Field>
          </>
        )}
        <Field label={t('yard.covered')}>
          <label className="check">
            <input type="checkbox" checked={f.covered} onChange={(e) => setF((x) => ({ ...x, covered: e.target.checked }))} /> {t('yard.coveredYes')}
          </label>
        </Field>
      </div>
      {f.kind === 'lane' && <p className="small muted">{t('yard.laneHint', { gap: facility.bumperGapM })}</p>}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !f.code} onClick={() => void save()}>
          {t('yard.create')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

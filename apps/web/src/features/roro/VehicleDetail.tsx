'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  RELEASE_DOC_TYPES,
  VEHICLE_HOLD_TYPES,
  holdPermission,
  type RoroEvent,
  type RoroFacility,
  type RoroHold,
  type RoroLane,
  type RoroVehicle,
  type RoroYardNode,
  type VehicleHoldType,
} from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import { Field, HoldTags, StatusBadge, Vin, useApiErrors } from './ui';
import MafiSection from './MafiSection';

const MOVABLE = ['expected', 'discharged', 'in_yard', 'held'];

/** Lanes abertas do pátio, para escolher o destino da movimentação. */
export function flattenLanes(nodes: RoroYardNode[]): RoroLane[] {
  return nodes.flatMap((n) => [...n.lanes, ...flattenLanes(n.children)]);
}

export default function VehicleDetail({
  id,
  facility,
  canEdit,
  canHold,
  permissions,
  onClose,
  onChanged,
  onEdit,
}: {
  id: string;
  facility: RoroFacility;
  canEdit: boolean;
  canHold: boolean;
  permissions: string[];
  onClose: () => void;
  onChanged: (msg: string) => void;
  onEdit: (v: RoroVehicle) => void;
}) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const d = useLoader<RoroVehicle>(() => apiRequest(locale, `/roro/vehicles/${id}`), [locale, id]);
  const [panel, setPanel] = useState<null | 'move' | 'hold' | 'cancel' | { release: RoroHold }>(null);
  const v = d.data;
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const done = (msg: string) => (setPanel(null), void d.reload(), onChanged(msg));
  const open = v && !['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status);

  return (
    <Drawer
      title={v ? <Vin vin={v.vin} /> : '…'}
      sub={v ? [v.make, v.model, v.color].filter(Boolean).join(' · ') : undefined}
      onClose={onClose}
      closeLabel={tAll('common.close')}
    >
      {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      {v && (
        <div className="roro-detail">
          <div className="roro-detail__status">
            <StatusBadge status={v.status} /> <HoldTags holds={v.holds} />
            {v.tempId && <span className="tag">{t('tempId')}</span>}
            {v.checkDigitOk === false && <span className="badge badge--warn">{t('detail.checkDigitBad')}</span>}
          </div>
          {open && (
            <div className="roro-actions">
              {canEdit && MOVABLE.includes(v.status) && (
                <button type="button" className="btn btn-primary" onClick={() => setPanel('move')}>
                  {v.laneId ? t('actions.move') : t('actions.park')}
                </button>
              )}
              {canEdit && (
                <button type="button" className="btn" onClick={() => onEdit(v)}>
                  {t('actions.edit')}
                </button>
              )}
              {canHold && (
                <button type="button" className="btn" onClick={() => setPanel('hold')}>
                  {t('actions.hold')}
                </button>
              )}
              {canEdit && v.status === 'expected' && (
                <button type="button" className="btn btn-danger" onClick={() => setPanel('cancel')}>
                  {t('actions.cancel')}
                </button>
              )}
            </div>
          )}
          {panel === 'move' && <MovePanel v={v} facility={facility} onDone={done} onClose={() => setPanel(null)} />}
          {panel === 'hold' && <HoldPanel v={v} permissions={permissions} onDone={done} onClose={() => setPanel(null)} />}
          {panel === 'cancel' && <CancelPanel v={v} onDone={done} onClose={() => setPanel(null)} />}
          {panel && typeof panel === 'object' && <ReleasePanel hold={panel.release} onDone={done} onClose={() => setPanel(null)} />}
          {v.status === 'cancelled' && <div className="alert alert-warn">{t('detail.cancelled', { when: dt(v.cancelledAt), reason: v.cancelReason ?? '' })}</div>}

          <section>
            <h3 className="section-title">{t('detail.identification')}</h3>
            <dl className="facts">
              <dt>VIN</dt>
              <dd className="mono">{v.vin}</dd>
              <dt>WMI</dt>
              <dd className="mono">{v.wmi ?? '—'}</dd>
              <dt>{t('fields.unitType')}</dt>
              <dd>
                {t(`unitTypes.${v.unitType}`)} {v.isUsed ? `· ${t('fields.used')}` : ''}
              </dd>
              <dt>{t('fields.plate')}</dt>
              <dd className="mono">{v.plate ?? '—'}</dd>
              <dt>{t('detail.dimensions')}</dt>
              <dd>
                {v.lengthM ? `${fmt.number(v.lengthM)} × ${fmt.number(v.widthM ?? 0)} × ${fmt.number(v.heightM ?? 0)} m` : '—'}
                {v.weightKg ? ` · ${fmt.number(v.weightKg)} kg` : ''} · {fmt.number(v.ceu, { maximumFractionDigits: 2 })} CEU
              </dd>
            </dl>
          </section>
          <section>
            <h3 className="section-title">{t('detail.routing')}</h3>
            <dl className="facts">
              <dt>{t('fields.flow')}</dt>
              <dd>{t(`flows.${v.flow}`)}</dd>
              <dt>{t('fields.vessel')}</dt>
              <dd>{v.vessel ?? '—'}</dd>
              <dt>POL · Via · POD</dt>
              <dd className="mono">{[v.pol ?? '—', v.via ?? '—', v.pod ?? '—'].join(' → ')}</dd>
              <dt>{t('fields.blBooking')}</dt>
              <dd className="mono">{v.blBooking ?? '—'}</dd>
              <dt>{t('fields.consignee')}</dt>
              <dd>{v.consignee?.name ?? '—'}</dd>
              <dt>{t('fields.shipper')}</dt>
              <dd>{v.shipper?.name ?? '—'}</dd>
              <dt>{t('fields.line')}</dt>
              <dd>{v.line?.name ?? '—'}</dd>
              <dt>{t('fields.freeDays')}</dt>
              <dd>{v.freeDays ?? '—'}</dd>
            </dl>
          </section>
          <section>
            <h3 className="section-title">{t('detail.yardKeys')}</h3>
            <dl className="facts">
              <dt>{t('fields.position')}</dt>
              <dd className="mono">{v.position ?? (MOVABLE.includes(v.status) && v.status !== 'expected' ? t('detail.noPosition') : '—')}</dd>
              <dt>{t('detail.arrivedAt')}</dt>
              <dd>{dt(v.arrivedAt)}</dd>
              <dt>{t('fields.keyTag')}</dt>
              <dd className="mono">{v.noKey ? t('fields.noKey') : v.keyTag ?? '—'}</dd>
              <dt>{t('fields.keyLocation')}</dt>
              <dd>{v.keyLocation ?? '—'}</dd>
              <dt>{t('fields.keyCount')}</dt>
              <dd>{v.noKey ? 0 : v.keyCount ?? '—'}</dd>
            </dl>
          </section>
          <MafiSection v={v} canRamp={permissions.includes('roro.tally')} onChanged={(msg) => (void d.reload(), onChanged(msg))} />
          <section>
            <h3 className="section-title">{t('detail.holds')}</h3>
            {v.holdList.length === 0 && <p className="muted small">{t('detail.noHolds')}</p>}
            <ul className="roro-holdlist">
              {v.holdList.map((h) => (
                <li key={h.id} className={h.releasedAt ? 'roro-holdlist__item roro-holdlist__item--released' : 'roro-holdlist__item'}>
                  <div>
                    <b>{t(`holdTypes.${h.type}`)}</b> — {h.reason}
                    <div className="muted small">
                      {t('detail.appliedBy', { when: dt(h.appliedAt), by: h.appliedBy ?? t('sources.system') })}
                      {h.releasedAt &&
                        ` · ${t('detail.releasedBy', { when: dt(h.releasedAt), by: h.releasedBy ?? t('sources.system') })}${h.releaseDocNumber ? ` (${h.releaseDocType ?? ''} ${h.releaseDocNumber})` : ''}`}
                    </div>
                  </div>
                  {h.canRelease && (
                    <button type="button" className="btn btn-small" onClick={() => setPanel({ release: h })}>
                      {t('actions.release')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3 className="section-title">{t('detail.history')}</h3>
            <ol className="timeline">
              {v.events.map((e) => (
                <li key={e.id} className={`timeline__item timeline__item--${e.type === 'cancelled' || e.type === 'held' || e.type === 'trouble' ? 'bad' : 'ok'}`}>
                  <div>{eventText(e, t)}</div>
                  <div className="muted small">
                    {dt(e.occurredAt)} · {e.user ?? t(`sources.${e.source}`)}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </Drawer>
  );
}

type T = ReturnType<typeof useTranslations>;
function eventText(e: RoroEvent, t: T): string {
  const x = e.data as Record<string, any>;
  const unit = e.unit?.split(' › ').pop() ?? '—';
  const from = e.fromUnit?.split(' › ').pop() ?? '—';
  switch (e.type) {
    case 'parked':
      return t('events.parked', { unit });
    case 'moved':
      return t('events.moved', { from, unit });
    case 'held':
      return t('events.held', { type: t(`holdTypes.${x.holdType}`), reason: String(x.reason ?? '') });
    case 'released':
      return t('events.released', { type: t(`holdTypes.${x.holdType}`) });
    case 'cancelled':
      return t('events.cancelled', { reason: String(x.reason ?? '') });
    case 'updated':
    case 'key':
      return t(`events.${e.type}`, { fields: Object.keys(x.changes ?? {}).map((k) => (t.has(`fields.${k}`) ? t(`fields.${k}`) : k)).join(', ') });
    default:
      return t(`events.${e.type}`);
  }
}

function MovePanel({ v, facility, onDone, onClose }: { v: RoroVehicle; facility: RoroFacility; onDone: (m: string) => void; onClose: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const fmt = useFormatter();
  const yard = useLoader<RoroYardNode[]>(() => apiRequest(locale, `/roro/yard?facilityId=${facility.id}`), [locale, facility.id]);
  const [laneId, setLaneId] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const lanes = flattenLanes(yard.data ?? []).filter((l) => l.status === 'active' && l.id !== v.laneId);
  // primeiro as faixas com o mesmo POD, depois as vazias, depois as demais
  const score = (l: RoroLane) => (v.pod && l.pods.includes(v.pod) ? 0 : l.vehicles === 0 ? 1 : 2);
  lanes.sort((a, b) => score(a) - score(b) || a.code.localeCompare(b.code));
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/vehicles/${v.id}/move`, { method: 'POST', body: { laneId, notes: notes || null } });
      const l = lanes.find((x) => x.id === laneId);
      onDone(t(v.laneId ? 'toast.moved' : 'toast.parked', { lane: l?.code ?? '' }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <h3 className="ext-h3">{v.laneId ? t('actions.move') : t('actions.park')}</h3>
      <div className="form-grid form-grid--flush">
        <Field label={t('move.lane')} error={err.fields.laneId} wide>
          <select className="input" value={laneId} onChange={(e) => setLaneId(e.target.value)} aria-invalid={!!err.fields.laneId}>
            <option value="">{t('pick')}</option>
            {lanes.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} · {t('move.free', { ceu: fmt.number(Math.max(0, (l.ceuCapacity ?? 0) - l.usedCeu), { maximumFractionDigits: 1 }), m: fmt.number(Math.max(0, (l.lengthM ?? 0) - l.usedM), { maximumFractionDigits: 1 }) })}
                {l.pods.length ? ` · ${l.pods.join('/')}` : ''}
                {l.covered ? ` · ${t('yard.covered')}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('move.notes')} wide>
          <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      {err.fields.laneId && <div className="alert alert-error" role="alert">{err.fields.laneId}</div>}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={!laneId || busy} onClick={() => void go()}>
          {t('move.confirm')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

function HoldPanel({ v, permissions, onDone, onClose }: { v: RoroVehicle; permissions: string[]; onDone: (m: string) => void; onClose: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const types = VEHICLE_HOLD_TYPES.filter((h) => permissions.includes(holdPermission(h)) && !v.holds.includes(h));
  const [holdType, setHoldType] = useState<VehicleHoldType | ''>(types[0] ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/vehicles/${v.id}/holds`, { method: 'POST', body: { holdType, reason } });
      onDone(t('toast.held', { type: t(`holdTypes.${holdType}`) }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <h3 className="ext-h3">{t('actions.hold')}</h3>
      {types.length === 0 ? (
        <p className="muted">{t('hold.none')}</p>
      ) : (
        <div className="form-grid form-grid--flush">
          <Field label={t('hold.type')} error={err.fields.holdType}>
            <select className="input" value={holdType} onChange={(e) => setHoldType(e.target.value as VehicleHoldType)}>
              {types.map((h) => (
                <option key={h} value={h}>
                  {t(`holdTypes.${h}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('hold.reason')} error={err.fields.reason} wide>
            <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!err.fields.reason} />
          </Field>
        </div>
      )}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={!holdType || reason.trim().length < 3 || busy} onClick={() => void go()}>
          {t('hold.apply')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

function ReleasePanel({ hold, onDone, onClose }: { hold: RoroHold; onDone: (m: string) => void; onClose: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [docType, setDocType] = useState(hold.type === 'customs' ? 'DI' : '');
  const [docNumber, setDocNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/holds/${hold.id}/release`, { method: 'POST', body: { docType: docType || null, docNumber: docNumber || null, notes: notes || null } });
      onDone(t('toast.released', { type: t(`holdTypes.${hold.type}`) }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <h3 className="ext-h3">{t('release.title', { type: t(`holdTypes.${hold.type}`) })}</h3>
      <p className="small muted">{hold.type === 'customs' ? t('release.customsHint') : t('release.hint')}</p>
      <div className="form-grid form-grid--flush form-grid--3">
        <Field label={t('release.docType')} error={err.fields.docType}>
          <select className="input" value={docType} onChange={(e) => setDocType(e.target.value)}>
            <option value="">—</option>
            {RELEASE_DOC_TYPES.map((x) => (
              <option key={x} value={x}>
                {x === 'other' ? t('release.other') : x}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('release.docNumber')} error={err.fields.docNumber}>
          <input className="input mono" maxLength={40} value={docNumber} onChange={(e) => setDocNumber(e.target.value)} aria-invalid={!!err.fields.docNumber} />
        </Field>
        <Field label={t('release.notes')}>
          <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void go()}>
          {t('release.confirm')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

function CancelPanel({ v, onDone, onClose }: { v: RoroVehicle; onDone: (m: string) => void; onClose: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/vehicles/${v.id}/cancel`, { method: 'POST', body: { reason } });
      onDone(t('toast.cancelled'));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <h3 className="ext-h3">{t('actions.cancel')}</h3>
      <p className="small muted">{t('cancelHint')}</p>
      <Field label={t('cancelReason')} error={err.fields.reason}>
        <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!err.fields.reason} />
      </Field>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-danger-solid" disabled={reason.trim().length < 3 || busy} onClick={() => void go()}>
          {t('actions.confirmCancel')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

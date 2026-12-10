'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { TROUBLE_KINDS, VEHICLE_HOLD_TYPES, holdPermission, type FoundVehicle, type RoroFacility, type RoroStatus, type TroubleRow } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import FindVehicle, { FoundCard } from './FindVehicle';
import { TroubleForm } from './MoveScreen';
import VehicleDetail from './VehicleDetail';
import { Field, StatusBadge, Vin, useApiErrors } from './ui';

/** Ocorrências operacionais: o veículo é o certo, mas não anda normalmente. Separadas das exceções do manifesto. */
export default function TroublesScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const canEdit = me.permissions.includes('roro.edit');
  const [status, setStatus] = useState<'open' | 'resolved' | 'all'>('open');
  const [kind, setKind] = useState('');
  const list = useLoader<TroubleRow[]>(() => apiRequest(locale, `/roro/troubles?facilityId=${facility.id}&status=${status}${kind ? `&kind=${kind}` : ''}`), [locale, facility.id, status, kind]);
  const [adding, setAdding] = useState(false);
  const [found, setFound] = useState<FoundVehicle | null>(null);
  const [resolving, setResolving] = useState<TroubleRow | null>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const done = (msg: string) => (showToast(msg), setAdding(false), setFound(null), setResolving(null), void list.reload());
  const rows = list.data ?? [];

  return (
    <>
      <div className="ext-filters">
        <div className="roro-chips" role="radiogroup" aria-label={t('trouble.status')}>
          {(['open', 'resolved', 'all'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={status === s} className={`roro-toggle${status === s ? ' roro-toggle--on' : ''}`} onClick={() => setStatus(s)}>
              {t(`trouble.statuses.${s}`)}
            </button>
          ))}
        </div>
        <label className="inline-field">
          <span>{t('trouble.kind')}</span>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{t('trouble.allKinds')}</option>
            {TROUBLE_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`trouble.kinds.${k}`)}
              </option>
            ))}
          </select>
        </label>
        {canEdit && (
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            {t('trouble.add')}
          </button>
        )}
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>{t('trouble.reportedAt')}</th>
              <th>VIN</th>
              <th>{t('col.vehicle')}</th>
              <th>{t('fields.position')}</th>
              <th>{t('trouble.kind')}</th>
              <th>{t('trouble.notes')}</th>
              <th>{t('trouble.resolvedAt')}</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.resolvedAt ? 'roro-row--done' : ''}>
                <td>
                  {dt(r.reportedAt)}
                  {r.reportedBy && <div className="muted small">{r.reportedBy}</div>}
                </td>
                <td>
                  <button type="button" className="link-btn" onClick={() => setVehicleId(r.vehicleId)}>
                    <Vin vin={r.vin} />
                  </button>
                </td>
                <td>
                  {[r.make, r.model].filter(Boolean).join(' ')} <StatusBadge status={r.status as RoroStatus} />
                  {r.vessel && <div className="muted small">{r.vessel}</div>}
                </td>
                <td className="mono small">{r.position?.split(' › ').pop() ?? '—'}</td>
                <td>
                  <span className={`roro-trouble roro-trouble--${r.kind}`}>{t(`trouble.kinds.${r.kind}`)}</span>
                </td>
                <td>{r.notes ?? '—'}</td>
                <td>
                  {r.resolvedAt ? (
                    <>
                      {dt(r.resolvedAt)}
                      <div className="muted small">
                        {r.resolution}
                        {r.resolvedBy ? ` · ${r.resolvedBy}` : ''}
                      </div>
                    </>
                  ) : (
                    <span className="badge badge--blocked">{t('trouble.open')}</span>
                  )}
                </td>
                {canEdit && (
                  <td>
                    {!r.resolvedAt && (
                      <button type="button" className="btn btn-small" onClick={() => setResolving(r)}>
                        {t('trouble.resolve')}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {list.data && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('trouble.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {adding && (
        <Drawer title={t('trouble.add')} onClose={() => (setAdding(false), setFound(null))} closeLabel={tAll('common.close')}>
          {!found && <FindVehicle facility={facility} onPick={setFound} />}
          {found && (
            <>
              <FoundCard v={found} onClear={() => setFound(null)} />
              <TroubleForm v={found} source="web" onDone={done} onCancel={() => setFound(null)} />
            </>
          )}
        </Drawer>
      )}
      {resolving && (
        <Drawer title={<Vin vin={resolving.vin} />} sub={t(`trouble.kinds.${resolving.kind}`)} onClose={() => setResolving(null)} closeLabel={tAll('common.close')}>
          <ResolveForm id={resolving.id} kind={resolving.kind} onDone={done} onCancel={() => setResolving(null)} />
        </Drawer>
      )}
      {vehicleId && (
        <VehicleDetail
          id={vehicleId}
          facility={facility}
          canEdit={canEdit}
          canHold={VEHICLE_HOLD_TYPES.some((h) => me.permissions.includes(holdPermission(h)))}
          permissions={me.permissions}
          onClose={() => setVehicleId(null)}
          onChanged={(msg) => (showToast(msg), void list.reload())}
          onEdit={() => undefined}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

export function ResolveForm({ id, kind, onDone, onCancel }: { id: string; kind: string; onDone: (msg: string) => void; onCancel?: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [resolution, setResolution] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/troubles/${id}/resolve`, { method: 'POST', body: { resolution } });
      onDone(t('toast.troubleResolved', { kind: t(`trouble.kinds.${kind}`) }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <Field label={t('trouble.resolution')} error={err.fields.resolution} wide>
        <input className="input" maxLength={300} value={resolution} onChange={(e) => setResolution(e.target.value)} aria-invalid={!!err.fields.resolution} />
      </Field>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy || resolution.trim().length < 3} onClick={() => void go()}>
          {t('trouble.resolve')}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('cancel')}
          </button>
        )}
      </div>
    </div>
  );
}

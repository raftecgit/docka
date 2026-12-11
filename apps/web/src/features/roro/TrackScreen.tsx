'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { VEHICLE_HOLD_TYPES, holdPermission, type RoroFacility, type RoroStatus, type TrackRow, type VehicleHoldType } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useToast } from '@/components/registry/hooks';
import type { RoroMe } from './RoroApp';
import { useDt } from './ServicesScreen';
import VehicleDetail from './VehicleDetail';
import { HoldTags, StatusBadge, Vin, useApiErrors } from './ui';

/** Track VIN: o chassi do aviso à saída — situação, posição, bloqueios, vistoria, cegonha, serviços e apuração. */
export default function TrackScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const dt = useDt();
  const [toast, showToast] = useToast();
  const err = useApiErrors();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<TrackRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const search = async () => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<TrackRow[]>(locale, `/roro/billing/track?facilityId=${facility.id}&q=${encodeURIComponent(q.trim())}`);
      setRows(r);
      if (r.length === 1) setOpen(r[0].vehicleId);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <form
        className="ext-filters"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          className="input mono roro-find__input"
          placeholder={t('track.placeholder')}
          aria-label={t('track.placeholder')}
          value={q}
          onChange={(e) => setQ(e.target.value.toUpperCase())}
        />
        <button type="submit" className="btn btn-primary" disabled={busy || q.trim().length < 3}>
          {t('find.button')}
        </button>
        <span className="small muted">{t('track.hint')}</span>
      </form>
      {(err.general || err.fields.q) && <div className="alert alert-error">{err.fields.q ?? err.general}</div>}
      {rows && (
        <div className="card table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>VIN</th>
                <th>{t('track.voyage')}</th>
                <th>{t('track.status')}</th>
                <th>{t('track.inspection')}</th>
                <th>{t('track.carrier')}</th>
                <th>{t('track.services')}</th>
                <th>{t('track.billing')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.vehicleId} className="row-link" onClick={() => setOpen(r.vehicleId)}>
                  <td>
                    <button type="button" className="link-btn" onClick={() => setOpen(r.vehicleId)}>
                      <Vin vin={r.vin} />
                    </button>
                    <div className="muted small">{[r.make, r.model, t(`flows.${r.flow}`)].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td>
                    {r.vessel ?? '—'}
                    <div className="muted small">
                      {[r.pol, r.pod].filter(Boolean).join(' → ')}
                      {r.bl && ` · ${r.bl}`}
                    </div>
                  </td>
                  <td>
                    <StatusBadge status={r.status as RoroStatus} />
                    <HoldTags holds={r.holds as VehicleHoldType[]} />
                    <div className="muted small">
                      {r.position?.split(' › ').pop() ?? ''}
                      {r.lastEvent && ` · ${t(`events.${r.lastEvent.type}`)} ${dt(r.lastEvent.at)}`}
                    </div>
                  </td>
                  <td className="small">
                    {r.inspection ? (
                      <>
                        {t(`survey.moments.${r.inspection.moment}`)}
                        <div className="muted">{t(`survey.statuses.${r.inspection.status}`)}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="small">
                    {r.carrier ? (
                      <>
                        <span className="mono">{r.carrier.reference}</span>
                        <div className="muted">{dt(r.carrier.at)}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="small">{r.services.length ? r.services.map((s) => `${t(`services.kinds.${s.kind}`)} (${t(`services.statuses.${s.status}`)})`).join(', ') : '—'}</td>
                  <td className="small mono">{r.closures.join(', ') || '—'}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    {t('track.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <VehicleDetail
          id={open}
          facility={facility}
          canEdit={me.permissions.includes('roro.edit')}
          canHold={VEHICLE_HOLD_TYPES.some((h) => me.permissions.includes(holdPermission(h)))}
          permissions={me.permissions}
          onClose={() => setOpen(null)}
          onChanged={(m) => (showToast(m), void search())}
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

'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { BMSB_STATES, type BmsbBoard, type BmsbRow, type BmsbState, type RoroFacility } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import { ServiceDrawer, useDt, useLeft } from './ServicesScreen';
import { Field, Vin, useApiErrors } from './ui';

const BAD: BmsbState[] = ['none', 'expired', 'risk'];

/** BMSB: exportação para Austrália / Nova Zelândia na temporada, com o prazo entre o tratamento e o embarque. */
export default function BmsbScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const dt = useDt();
  const left = useLeft();
  const [toast, showToast] = useToast();
  const board = useLoader<BmsbBoard>(() => apiRequest(locale, `/roro/services/bmsb?facilityId=${facility.id}`), [locale, facility.id]);
  const [state, setState] = useState<BmsbState | ''>('');
  const [sel, setSel] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [waive, setWaive] = useState<BmsbRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [skipped, setSkipped] = useState<string[]>([]);
  const canOrder = me.permissions.includes('roro.services');
  const rows = (board.data?.rows ?? []).filter((r) => !state || r.state === state);
  const count = (s: BmsbState) => board.data?.rows.filter((r) => r.state === s).length ?? 0;
  const selectable = (r: BmsbRow) => canOrder && ['none', 'expired', 'risk'].includes(r.state);
  const bulk = async () => {
    setBusy(true);
    try {
      const r = await apiRequest<{ created: number; skipped: { vehicleId: string; message: string }[] }>(locale, '/roro/services/bmsb/orders', {
        method: 'POST',
        body: { facilityId: facility.id, vehicleIds: sel },
      });
      setSkipped(r.skipped.map((s) => s.message));
      setSel([]);
      showToast(t('bmsb.created', { n: r.created }));
      void board.reload();
    } catch {
      showToast(t('bmsb.failed'));
    } finally {
      setBusy(false);
    }
  };
  const cfg = board.data?.config;
  return (
    <>
      {board.error && <div className="alert alert-error">{tr(board.error)}</div>}
      {board.data && (
        <div className={`alert ${board.data.season ? 'alert-info' : ''} roro-bmsb-season`}>
          {t(board.data.season ? 'bmsb.season' : 'bmsb.offSeason', {
            countries: cfg!.countries.join(', '),
            from: cfg!.seasonStart.split('-').reverse().join('/'),
            to: cfg!.seasonEnd.split('-').reverse().join('/'),
            hours: cfg!.windowHours,
          })}
        </div>
      )}
      <div className="roro-holdsum">
        {BMSB_STATES.map((s) => (
          <button
            key={s}
            type="button"
            className={`card pad roro-holdsum__card${state === s ? ' roro-holdsum__card--on' : ''}`}
            aria-pressed={state === s}
            onClick={() => setState(state === s ? '' : s)}
          >
            <span className={`badge roro-bmsb roro-bmsb--${s}`}>{t(`bmsb.states.${s}`)}</span>
            <b className="roro-holdsum__n">{fmt.number(count(s))}</b>
            <span className="small muted">{t(`bmsb.stateHints.${s}`)}</span>
          </button>
        ))}
      </div>
      {canOrder && (
        <div className="ext-filters">
          <button type="button" className="btn btn-primary" disabled={!sel.length || busy} onClick={() => void bulk()}>
            {t('bmsb.openN', { n: sel.length })}
          </button>
          <span className="small muted">{t('bmsb.openHint')}</span>
        </div>
      )}
      {skipped.length > 0 && (
        <div className="alert alert-info">
          {skipped.map((s, i) => (
            <div key={i}>{s}</div>
          ))}
        </div>
      )}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              {canOrder && <th aria-label={t('bmsb.select')} />}
              <th>VIN</th>
              <th>{t('bmsb.destination')}</th>
              <th>{t('fields.vessel')}</th>
              <th>{t('bmsb.treatment')}</th>
              <th>{t('bmsb.deadline')}</th>
              <th>{t('bmsb.state')}</th>
              {canOrder && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.vehicleId} className={BAD.includes(r.state) && board.data?.season ? 'roro-row--warn' : undefined}>
                {canOrder && (
                  <td>
                    {selectable(r) && (
                      <input
                        type="checkbox"
                        aria-label={t('bmsb.selectVin', { vin: r.vin })}
                        checked={sel.includes(r.vehicleId)}
                        onChange={(e) => setSel((xs) => (e.target.checked ? [...xs, r.vehicleId] : xs.filter((x) => x !== r.vehicleId)))}
                      />
                    )}
                  </td>
                )}
                <td>
                  <Vin vin={r.vin} />
                  <div className="muted small">{[r.make, r.model, r.position?.split(' › ').pop()].filter(Boolean).join(' · ')}</div>
                </td>
                <td>
                  {r.pod}
                  <div className="muted small">{t(`services.regulations.${r.regulation}`)}</div>
                </td>
                <td>
                  {r.vessel ?? '—'}
                  {r.etd && <div className="muted small">ETD {dt(r.etd)}</div>}
                </td>
                <td>
                  {r.orderNumber ? (
                    <button type="button" className="link-btn mono" onClick={() => setOpen(r.orderId)}>
                      {r.orderNumber}
                    </button>
                  ) : (
                    '—'
                  )}
                  {r.method && <div className="muted small">{t(`services.methods.${r.method}`)}</div>}
                  {r.phytoReleasedAt && <div className="muted small">{t('bmsb.cert', { cert: r.certificateNo ?? '' })}</div>}
                </td>
                <td className="small">
                  {r.validUntil ? (
                    <>
                      {dt(r.validUntil)}
                      <div className={r.state === 'expired' || r.state === 'risk' ? 'roro-bad' : 'muted'}>{left(r.validUntil)}</div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  <span className={`badge roro-bmsb roro-bmsb--${r.state}`}>{t(`bmsb.states.${r.state}`)}</span>
                  {r.waiverReason && <div className="muted small">{r.waiverReason}</div>}
                </td>
                {canOrder && (
                  <td>
                    {BAD.includes(r.state) && (
                      <button type="button" className="btn btn-small" onClick={() => setWaive(r)}>
                        {t('bmsb.waive')}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('bmsb.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {open && <ServiceDrawer id={open} onClose={() => setOpen(null)} onChanged={(m) => (showToast(m), void board.reload())} />}
      {waive && (
        <Drawer title={<Vin vin={waive.vin} />} sub={t('bmsb.waiveTitle')} onClose={() => setWaive(null)} closeLabel={t('cancel')}>
          <WaiveForm
            facilityId={facility.id}
            row={waive}
            onDone={() => {
              setWaive(null);
              showToast(t('bmsb.waived'));
              void board.reload();
            }}
          />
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

function WaiveForm({ facilityId, row, onDone }: { facilityId: string; row: BmsbRow; onDone: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const err = useApiErrors();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, '/roro/services/bmsb/waive', { method: 'POST', body: { facilityId, vehicleId: row.vehicleId, reason } });
      onDone();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="roro-form">
      <p className="small">{t('bmsb.waiveText')}</p>
      <Field label={t('bmsb.waiveReason')} error={err.fields.reason ?? err.general ?? undefined}>
        <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <button type="button" className="btn btn-primary" disabled={busy || reason.trim().length < 5} onClick={() => void go()}>
        {t('bmsb.waiveConfirm')}
      </button>
    </div>
  );
}

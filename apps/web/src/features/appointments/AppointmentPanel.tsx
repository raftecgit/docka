'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { UPCOMING_STATUSES, type AppointmentDetail, type SlotOption } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useTr } from '@/components/registry/hooks';
import CheckList from './CheckList';
import SlotPicker from './SlotPicker';
import { hm } from '../slots/ztime';

export const STATUS_TONE: Record<string, string> = {
  requested: 'pending',
  pending_release: 'pending',
  confirmed: 'confirmed',
  en_route: 'route',
  arrived: 'yard',
  in_process: 'yard',
  completed: 'done',
  no_show: 'noshow',
  cancelled: 'cancelled',
  rejected: 'cancelled',
};
const KIND: Record<string, string> = { EXP_FULL: 'export_dry', EMPTY_PICKUP: 'empty_pickup', IMP_FULL: 'import_delivery' };

export default function AppointmentPanel({
  id,
  tz,
  canCancel,
  onChanged,
  onToast,
}: {
  id: string;
  tz: string;
  canCancel: boolean;
  onChanged: () => void;
  onToast: (m: string) => void;
}) {
  const t = useTranslations('appointments');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [a, setA] = useState<AppointmentDetail | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [mode, setMode] = useState<'none' | 'cancel' | 'reschedule'>('none');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [slot, setSlot] = useState<SlotOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = (x: AppointmentDetail) => {
    setA(x);
    setDate(new Date(x.startsAt).toLocaleDateString('en-CA', { timeZone: tz }));
  };
  useEffect(() => {
    setA(null);
    setMode('none');
    setError(null);
    apiRequest<AppointmentDetail>(locale, `/appointments/${id}`).then(show).catch((e) => setError(tr(errorCode(e))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, locale]);
  useEffect(() => {
    setQr(null);
    if (a?.qrToken) QRCode.toDataURL(`DOCKA:${a.qrToken}`, { margin: 1, width: 168, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(null));
  }, [a?.qrToken]);

  const run = async (path: string, body: unknown, msg: (x: AppointmentDetail) => string) => {
    setBusy(true);
    setError(null);
    try {
      const x = await apiRequest<AppointmentDetail>(locale, `/appointments/${id}/${path}`, { method: 'POST', body });
      show(x);
      setMode('none');
      setReason('');
      setSlot(null);
      onChanged();
      onToast(msg(x));
    } catch (e) {
      setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  if (!a) return <aside className="card appt-panel">{error ? <div className="alert alert-error">{error}</div> : <p className="muted pad">…</p>}</aside>;

  const d = (iso: string) => fmt.dateTime(new Date(iso), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz });
  const slotLabel = `${hm(a.startsAt, tz)}–${hm(a.endsAt, tz, true)}`;
  const status = (s: string) => tAll(`slots.apptStatus.${s}`);
  const upcoming = UPCOMING_STATUSES.includes(a.status);
  const ended = Date.parse(a.endsAt) < Date.now();
  const firstVisit = a.items.find((i) => i.vesselVisitId)?.vesselVisitId ?? null;

  return (
    <aside className="card appt-panel" aria-label={t('detail.title')}>
      <div className="appt-panel__head">
        <div>
          <div className="muted small">{t('detail.title')}</div>
          <h2 className="mono">{a.reference}</h2>
          <div className="muted">
            {t('detail.opSlot', { op: a.operationTypeName, slot: `${fmt.dateTime(new Date(a.startsAt), { day: '2-digit', month: '2-digit', timeZone: tz })} ${slotLabel}` })}
          </div>
        </div>
        <span className={`ap-status ap-status--${STATUS_TONE[a.status]}`}>{status(a.status)}</span>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {a.cancelReason && <div className="note note--bad">{t('detail.cancelReason', { reason: a.cancelReason })}</div>}
      {a.holds.length > 0 && upcoming && <div className="note note--warn">{a.holds.map((h) => t(`holds.${h}`)).join(' · ')}</div>}

      <dl className="appt-facts">
        <dt>{t('driver')}</dt>
        <dd>
          {a.driverName ?? '—'}
          {a.driverDocument && <div className="muted small">{a.driverDocument}{a.driverPhone && ` · ${a.driverPhone}`}</div>}
        </dd>
        <dt>{t('carrier')}</dt>
        <dd>{a.companyName}</dd>
        <dt>{t('plates')}</dt>
        <dd className="mono">{[a.plate, a.trailerPlate].filter(Boolean).join(' / ') || '—'}</dd>
        <dt>{t('unit')}</dt>
        <dd>
          <span className="mono">{a.units ?? '—'}</span>
          {a.docs && <div className="muted small">{a.docs}</div>}
        </dd>
        {a.eta && a.status === 'en_route' && (
          <>
            <dt>{t('detail.eta')}</dt>
            <dd>{d(a.eta)}</dd>
          </>
        )}
        {a.isPriority && (
          <>
            <dt />
            <dd>
              <span className="tag tag--prio">{t('detail.priority')}</span>
            </dd>
          </>
        )}
      </dl>
      {a.notes && <p className="small pad-x">{a.notes}</p>}

      {(a.canChange || (upcoming && ended)) && (
        <div className="appt-actions">
          {a.canChange && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run('resend-qr', undefined, () => t('done.qrResent'))}>
              {t('resendQr')}
            </button>
          )}
          {a.canChange && (
            <button type="button" className={`btn btn-small${mode === 'reschedule' ? ' btn-primary' : ''}`} disabled={busy} onClick={() => setMode(mode === 'reschedule' ? 'none' : 'reschedule')}>
              {t('reschedule')}
            </button>
          )}
          {a.status === 'pending_release' && (
            <button
              type="button"
              className="btn btn-small"
              disabled={busy}
              onClick={() => void run('revalidate', undefined, (x) => t('done.revalidated', { status: status(x.status) }))}
            >
              {t('actions.revalidate')}
            </button>
          )}
          {upcoming && ended && (
            <button
              type="button"
              className="btn btn-small"
              disabled={busy}
              onClick={() => window.confirm(t('actions.noShowConfirm', { ref: a.reference })) && void run('no-show', undefined, () => t('done.noShow'))}
            >
              {t('actions.noShow')}
            </button>
          )}
          {canCancel && upcoming && (
            <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => setMode(mode === 'cancel' ? 'none' : 'cancel')}>
              {t('actions.cancel')}
            </button>
          )}
        </div>
      )}

      {mode === 'cancel' && (
        <div className="appt-panel__box">
          <input className="input" placeholder={t('actions.cancelReason')} aria-label={t('actions.cancelReason')} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          <div className="button-row">
            <button type="button" className="btn btn-small" onClick={() => setMode('none')}>
              {t('actions.keep')}
            </button>
            <button type="button" className="btn btn-small btn-danger-solid" disabled={busy || reason.trim().length < 3} onClick={() => void run('cancel', { reason }, () => t('done.cancelled'))}>
              {t('actions.cancelConfirm')}
            </button>
          </div>
        </div>
      )}
      {mode === 'reschedule' && (
        <div className="appt-panel__box">
          <SlotPicker
            query={{
              facilityId: a.facilityId,
              operationTypeId: a.operationTypeId,
              companyId: a.companyId,
              priority: a.isPriority,
              vesselVisitId: KIND[a.operationTypeCode] ? firstVisit : null,
              lineId: null,
              kind: KIND[a.operationTypeCode] ?? null,
              ignore: a.id,
            }}
            tz={tz}
            date={date}
            onDate={setDate}
            value={slot?.slotId ?? null}
            onPick={setSlot}
          />
          <div className="button-row">
            <button type="button" className="btn btn-small" onClick={() => setMode('none')}>
              {t('actions.keep')}
            </button>
            <button
              type="button"
              className="btn btn-small btn-primary"
              disabled={busy || !slot || slot.slotId === a.slotId}
              onClick={() => void run('reschedule', { slotId: slot!.slotId }, (x) => t('done.rescheduled', { slot: `${fmt.dateTime(new Date(x.startsAt), { day: '2-digit', month: '2-digit', timeZone: tz })} ${hm(x.startsAt, tz)}` }))}
            >
              {t('reschedule')}
            </button>
          </div>
        </div>
      )}

      {qr && (
        <section className="appt-panel__section appt-qr">
          <img src={qr} alt={t('detail.qr')} width={168} height={168} />
          <div>
            <h3 className="section-title">{t('detail.qr')}</h3>
            <p className="muted small">{t('detail.qrHint')}</p>
          </div>
        </section>
      )}

      {a.checks.length > 0 && (
        <section className="appt-panel__section">
          <h3 className="section-title">{t('detail.checks')}</h3>
          <CheckList checks={a.checks} />
        </section>
      )}

      <section className="appt-panel__section">
        <h3 className="section-title">{t('detail.cargo')}</h3>
        <ul className="appt-items">
          {a.items.map((i) => (
            <li key={i.id}>
              <span className="mono strong">{i.containerNumber ?? i.description ?? i.bookingNumber ?? '—'}</span>
              {i.isoType && <span className="muted"> · {i.isoType}</span>}
              {i.isReefer && <span className="tag"> Reefer</span>}
              {i.isDangerous && <span className="tag tag--prio"> IMO {i.imoClass ?? ''}</span>}
              <div className="muted small">
                {[i.bookingNumber && `Booking ${i.bookingNumber}`, i.sealNumber && `${t('form.sealNumber')} ${i.sealNumber}`, i.vgmKg && `VGM ${fmt.number(i.vgmKg)} kg`, i.blNumber && `BL ${i.blNumber}`, i.customsDocType && `${i.customsDocType} ${i.customsDocNumber ?? ''}`, i.visitRef, i.packages && `${i.packages} vol.`]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </li>
          ))}
        </ul>
        {a.roro && (
          <>
            <h4 className="appt-vins__title">
              {t('detail.vins', { n: a.roro.vehicles.length })}
              {a.roro.handoverAt && <span className="muted small"> · {t('detail.handover', { name: a.roro.handoverSigner ?? '', date: d(a.roro.handoverAt) })}</span>}
            </h4>
            <ul className="appt-items appt-vins">
              {a.roro.vehicles.map((v) => (
                <li key={v.id}>
                  <span className="mono strong">{v.vin}</span>
                  <span className="muted"> · {[v.make, v.model, v.color].filter(Boolean).join(' ')}</span>
                  {v.holds.length > 0 && <span className="tag tag--prio"> {t('detail.vinHeld', { holds: v.holds.map((h) => tAll(`roro.holdTypes.${h}`)).join(', ') })}</span>}
                  <div className="muted small">{t(`detail.vinStatus.${v.itemStatus}`)}{v.gateNote ? ` · ${v.gateNote}` : ''}</div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="appt-panel__section">
        <h3 className="section-title">{t('detail.history')}</h3>
        <ol className="timeline">
          {a.events.map((e) => (
            <li key={e.id} className={`timeline__item timeline__item--${e.event === 'cancelled' || e.toStatus === 'no_show' ? 'bad' : 'ok'}`}>
              <div>
                {e.event === 'created' && t('events.created')}
                {e.event === 'rescheduled' && t('events.rescheduled', { from: e.details.from ? d(String(e.details.from)) : '—', to: e.details.to ? d(String(e.details.to)) : '—' })}
                {e.event === 'cancelled' && t('events.cancelled', { reason: String(e.details.reason ?? '') })}
                {e.event === 'qrSent' && t('events.qrSent')}
                {e.event === 'status' && t('events.status', { from: e.fromStatus ? status(e.fromStatus) : '—', to: status(e.toStatus) })}
              </div>
              <div className="muted small">
                {d(e.occurredAt)} · {e.actorName ?? (t.has(`sources.${e.source}`) ? t(`sources.${e.source}`) : e.source)}
              </div>
            </li>
          ))}
        </ol>
        <p className="muted small">
          {t('detail.created', { name: a.createdByName ?? t(`via.${a.createdVia}`), via: t(`via.${a.createdVia}`), date: d(a.createdAt) })}
          {a.rescheduleCount > 0 && ` · ${t('detail.rescheduled', { count: a.rescheduleCount })}`}
        </p>
      </section>
    </aside>
  );
}

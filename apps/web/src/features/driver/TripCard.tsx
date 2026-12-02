'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import QRCode from 'qrcode';
import type { DriverTrip } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';

const TONE: Record<DriverTrip['state'], string> = {
  scheduled: 'info',
  en_route: 'info',
  waiting: 'warn',
  called: 'go',
  in_terminal: 'ok',
  done: 'muted',
  rejected: 'bad',
  cancelled: 'bad',
  no_show: 'bad',
};

/** QR Code em SVG, gerado no próprio celular (o conteúdo é o código DOCKA:… do agendamento). */
function Qr({ value, size }: { value: string; size: number }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    QRCode.toString(value, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', width: size })
      .then(setSvg)
      .catch(() => setSvg(''));
  }, [value, size]);
  return <div className="drv-qr" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** Pede a localização só na hora do "Cheguei" (até 8 s; sem permissão, segue sem ela). */
function position(): Promise<{ lat: number; lon: number; accuracy: number } | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 },
    );
  });
}

export default function TripCard({
  trip,
  expanded,
  onChange,
  onToast,
}: {
  trip: DriverTrip;
  expanded: boolean;
  onChange: (t: DriverTrip) => void;
  onToast: (msg: string) => void;
}) {
  const t = useTranslations('driverApp');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const [open, setOpen] = useState(expanded);
  const [qrFull, setQrFull] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const tz = trip.facility.timezone;
  const hm = (iso: string) => fmt.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit', timeZone: tz });
  const dayKey = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
  const today = dayKey(new Date());
  const tomorrow = dayKey(new Date(Date.now() + 86_400_000));
  const day = dayKey(new Date(trip.startsAt));
  const dayLabel = day === today ? t('trips.today') : day === tomorrow ? t('trips.tomorrow') : fmt.dateTime(new Date(trip.startsAt), { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: tz });

  const act = async (what: 'en-route' | 'check-in') => {
    setBusy(true);
    try {
      const body = what === 'check-in' ? ((await position()) ?? {}) : undefined;
      const r = await apiRequest<DriverTrip>(locale, `/driver/trips/${trip.id}/${what}`, { method: 'POST', body });
      onChange(r);
      onToast(t(what === 'en-route' ? 'trip.enRouteDone' : 'trip.checkInDone'));
    } catch (e) {
      onToast(e instanceof ApiFailure && e.error.message ? e.error.message : tAll('errors.generic'));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };

  const units = trip.items.map((i) => i.containerNumber ?? i.bookingNumber ?? i.description).filter(Boolean) as string[];
  const showQr = !!trip.qr && ['scheduled', 'en_route', 'waiting', 'called'].includes(trip.state);

  return (
    <article className={`drv-card drv-trip drv-trip--${TONE[trip.state]}`} aria-label={trip.reference}>
      <button type="button" className="drv-trip__head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <div>
          <div className="drv-trip__when">
            {dayLabel} · {hm(trip.startsAt)}–{hm(trip.endsAt)}
          </div>
          <div className="drv-trip__where">
            {trip.facility.code} · {trip.operationName}
          </div>
        </div>
        <span className={`drv-state drv-state--${TONE[trip.state]}`}>{t(`state.${trip.state}`)}</span>
      </button>

      {/* o que fazer agora */}
      {trip.state === 'called' && (
        <div className="drv-banner drv-banner--go" role="alert">
          <div className="drv-banner__big">{t('trip.goTo', { lane: trip.calledLane ?? '—' })}</div>
          <div>{t('trip.calledAt', { time: hm(trip.calledAt!) })}</div>
        </div>
      )}
      {trip.state === 'waiting' && <div className="drv-banner drv-banner--warn">{t('trip.waiting', { time: hm(trip.preGateAt!) })}</div>}
      {trip.state === 'in_terminal' && (
        <div className="drv-banner drv-banner--ok">
          <div className="drv-banner__big">{trip.destination ? t('trip.goToDest', { dest: trip.destination }) : t('trip.inside')}</div>
          <div>{t('trip.inSince', { time: hm(trip.gateInAt!) })}</div>
        </div>
      )}
      {trip.state === 'done' && trip.gateOutAt && <div className="drv-banner">{t('trip.doneAt', { time: hm(trip.gateOutAt) })}</div>}
      {['rejected', 'cancelled', 'no_show'].includes(trip.state) && (
        <div className="drv-banner drv-banner--bad">{trip.reason ? t('trip.reason', { reason: trip.reason }) : t(`state.${trip.state}`)}</div>
      )}

      {open && (
        <div className="drv-trip__body">
          {showQr && (
            <button type="button" className="drv-qr-box" onClick={() => setQrFull(true)} aria-label={t('trip.qrOpen')}>
              <Qr value={trip.qr!} size={176} />
              <span className="drv-muted">{t('trip.qrHint')}</span>
            </button>
          )}
          <dl className="drv-facts">
            <dt>{t('trip.reference')}</dt>
            <dd className="drv-mono">{trip.reference}</dd>
            <dt>{t('trip.terminal')}</dt>
            <dd>
              {trip.facility.name}
              {trip.facility.address && <div className="drv-muted">{trip.facility.address}</div>}
            </dd>
            <dt>{t('trip.vehicle')}</dt>
            <dd className="drv-mono">
              {trip.plate ?? '—'}
              {trip.trailerPlate && ` / ${trip.trailerPlate}`}
            </dd>
            {units.length > 0 && (
              <>
                <dt>{t('trip.cargo')}</dt>
                <dd className="drv-mono">{units.join(', ')}</dd>
              </>
            )}
            <dt>{t('trip.company')}</dt>
            <dd>{trip.companyName}</dd>
          </dl>

          <div className="drv-actions">
            {trip.canCheckIn &&
              (confirm ? (
                <div className="drv-confirm">
                  <span>{t('trip.checkInConfirm')}</span>
                  <button type="button" className="drv-btn drv-btn--primary" disabled={busy} onClick={() => void act('check-in')}>
                    {busy ? tAll('common.loading') : t('trip.checkInYes')}
                  </button>
                  <button type="button" className="drv-btn" disabled={busy} onClick={() => setConfirm(false)}>
                    {tAll('common.cancel')}
                  </button>
                </div>
              ) : (
                <button type="button" className="drv-btn drv-btn--primary" onClick={() => setConfirm(true)}>
                  📍 {t('trip.checkIn')}
                </button>
              ))}
            {trip.canEnRoute && !confirm && (
              <button type="button" className="drv-btn" disabled={busy} onClick={() => void act('en-route')}>
                🚚 {t('trip.enRoute')}
              </button>
            )}
            {trip.facility.mapsUrl && ['scheduled', 'en_route'].includes(trip.state) && (
              <a className="drv-btn drv-btn--ghost" href={trip.facility.mapsUrl} target="_blank" rel="noopener noreferrer">
                🧭 {t('trip.directions')}
              </a>
            )}
          </div>
          {trip.canCheckIn && <p className="drv-muted drv-small">{t('trip.checkInHint')}</p>}
        </div>
      )}

      {qrFull && trip.qr && (
        <div className="drv-qr-full" role="dialog" aria-modal="true" aria-label={t('trip.qrOpen')} onClick={() => setQrFull(false)}>
          <div className="drv-qr-full__ref drv-mono">{trip.reference}</div>
          <Qr value={trip.qr} size={300} />
          <div className="drv-qr-full__plate drv-mono">{trip.plate ?? ''}</div>
          <p>{t('trip.qrFullHint')}</p>
          <button type="button" className="drv-btn">
            {tAll('common.close')}
          </button>
        </div>
      )}
    </article>
  );
}

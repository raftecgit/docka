'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { DeckPlanView, RampOp, RampVisitRow, TallyResult } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import { Vin } from './ui';

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
declare global {
  interface Window {
    BarcodeDetector?: new (o: { formats: string[] }) => Detector;
  }
}

/**
 * Conferência na rampa (online). Lê pela câmera (QR, código de barras, DataMatrix, PDF417 — quando o
 * navegador suporta) ou pelos últimos 3 a 9 caracteres do VIN; a mesma unidade nunca conta duas vezes.
 */
export default function TallyPanel({ opId, op, visit, onCounted }: { opId: string; op: RampOp; visit: Pick<RampVisitRow, 'id'>; onCounted?: () => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const [gang, setGang] = useState(op.gangs[0]?.code ?? '');
  const [driver, setDriver] = useState('');
  const [read, setRead] = useState('');
  const [damaged, setDamaged] = useState(false);
  const [note, setNote] = useState('');
  const [laneId, setLaneId] = useState('');
  const [deck, setDeck] = useState('');
  const [hold, setHold] = useState('');
  const [facing, setFacing] = useState<'fwd' | 'aft'>('fwd');
  const [res, setRes] = useState<TallyResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const load = op.operation === 'load';
  const plan = useLoader<DeckPlanView | null>(() => (load ? apiRequest(locale, `/roro/ramp/visits/${visit.id}/deck-plan`) : Promise.resolve(null)), [locale, visit.id, load]);
  const lanes = plan.data?.decks.flatMap((d) => d.lanes.filter((l) => !l.noGo).map((l) => ({ ...l, deckNo: d.deckNo }))) ?? [];
  const drivers = op.gangs.find((g) => g.code === gang)?.drivers ?? [];
  const canScan = typeof window !== 'undefined' && !!window.BarcodeDetector && !!navigator.mediaDevices?.getUserMedia;

  const send = async (value: string, mode: 'scan' | 'manual', vehicleId?: string) => {
    if (!value.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await apiRequest<TallyResult>(locale, `/roro/ramp/ops/${opId}/tally`, {
        method: 'POST',
        body: {
          read: value, mode, vehicleId: vehicleId ?? null, gang: gang || null, driverName: driver || null, damaged, damageNote: note || null,
          laneId: load && laneId ? laneId : null, deck: load && !laneId && deck ? deck : null, hold: load && !laneId && hold ? hold : null, facing,
        },
      });
      setRes(r);
      if (r.outcome !== 'ambiguous') {
        setRead('');
        setDamaged(false);
        setNote('');
        if (r.outcome === 'ok') void plan.reload();
      }
      onCounted?.();
    } catch (e) {
      setErr(e instanceof ApiFailure ? (e.error.fields ? Object.values(e.error.fields).map((c) => (c === e.error.code ? e.error.message : tr(c))).join(' ') : e.error.message) : tr('errors.generic'));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };

  // câmera: lê o primeiro código e envia
  useEffect(() => {
    if (!scanning || !window.BarcodeDetector) return;
    let stop = false;
    let stream: MediaStream | null = null;
    const det = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'data_matrix', 'pdf417', 'ean_13', 'itf'] });
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        while (!stop) {
          const codes = await det.detect(video.current).catch(() => []);
          if (codes[0]?.rawValue) {
            setScanning(false);
            void send(codes[0].rawValue, 'scan');
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        setErr(t('ramp.cameraError'));
        setScanning(false);
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((tr) => tr.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);

  const tone = !res ? '' : res.outcome === 'ok' ? 'ok' : res.outcome === 'duplicate' || res.outcome === 'ambiguous' ? 'warn' : 'bad';
  return (
    <div className="card pad roro-tally">
      <div className="roro-tally__setup">
        <label className="field">
          <span>{t('ramp.gang')}</span>
          <select className="input" value={gang} onChange={(e) => (setGang(e.target.value), setDriver(''))}>
            <option value="">—</option>
            {op.gangs.map((g) => (
              <option key={g.code} value={g.code}>
                {g.code}
                {g.lead ? ` · ${g.lead}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('ramp.driver')}</span>
          <input className="input" list="roro-drivers" maxLength={80} value={driver} onChange={(e) => setDriver(e.target.value)} />
          <datalist id="roro-drivers">
            {drivers.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
        </label>
        {load && (
          <>
            <label className="field">
              <span>{t('ramp.lane')}</span>
              <select className="input" value={laneId} onChange={(e) => setLaneId(e.target.value)}>
                <option value="">{lanes.length ? t('ramp.stowLater') : t('ramp.noDeckPlan')}</option>
                {lanes.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.usedCeu}/{l.ceuCapacity ?? '—'} CEU
                  </option>
                ))}
              </select>
            </label>
            {!laneId && (
              <div className="roro-tally__text">
                <label className="field">
                  <span>{t('ramp.deck')}</span>
                  <input className="input mono" maxLength={10} value={deck} onChange={(e) => setDeck(e.target.value.toUpperCase())} />
                </label>
                <label className="field">
                  <span>{t('ramp.hold')}</span>
                  <input className="input mono" maxLength={10} value={hold} onChange={(e) => setHold(e.target.value.toUpperCase())} />
                </label>
              </div>
            )}
            <label className="field">
              <span>{t('ramp.facingLabel')}</span>
              <select className="input" value={facing} onChange={(e) => setFacing(e.target.value as 'fwd' | 'aft')}>
                <option value="fwd">{t('ramp.facing.fwd')}</option>
                <option value="aft">{t('ramp.facing.aft')}</option>
              </select>
            </label>
          </>
        )}
      </div>
      <form
        className="roro-tally__read"
        onSubmit={(e) => {
          e.preventDefault();
          void send(read, 'manual');
        }}
      >
        <input
          ref={input}
          className="input roro-tally__input mono"
          autoFocus
          autoComplete="off"
          inputMode="text"
          placeholder={t('ramp.readPlaceholder')}
          aria-label={t('ramp.readPlaceholder')}
          value={read}
          onChange={(e) => setRead(e.target.value.toUpperCase())}
        />
        <button type="submit" className="btn btn-primary roro-tally__go" disabled={busy || read.trim().length < 3}>
          {t('ramp.tallyButton')}
        </button>
        {canScan && (
          <button type="button" className="btn roro-tally__go" onClick={() => setScanning((s) => !s)}>
            {scanning ? t('ramp.cameraStop') : t('ramp.camera')}
          </button>
        )}
      </form>
      {scanning && <video ref={video} className="roro-tally__video" muted playsInline />}
      <label className="check">
        <input type="checkbox" checked={damaged} onChange={(e) => setDamaged(e.target.checked)} /> {t('ramp.damaged')}
      </label>
      {damaged && <input className="input" maxLength={200} placeholder={t('ramp.damageNote')} aria-label={t('ramp.damageNote')} value={note} onChange={(e) => setNote(e.target.value)} />}
      {err && (
        <div className="alert alert-error" role="alert">
          {err}
        </div>
      )}
      {res && (
        <div className={`roro-tally__result roro-tally__result--${tone}`} role="status" aria-live="polite">
          <div className="roro-tally__msg">{t(res.code.replace(/^roro\./, ''))}</div>
          {res.vehicle && (
            <div>
              <Vin vin={res.vehicle.vin} /> · {[res.vehicle.make, res.vehicle.model, res.vehicle.color].filter(Boolean).join(' · ')}
              {res.vehicle.pod ? ` · POD ${res.vehicle.pod}` : ''}
              {res.vehicle.keyTag ? ` · ${t('fields.keyTag')} ${res.vehicle.keyTag}` : ''}
            </div>
          )}
          {res.holds?.length ? <div>{t('ramp.holdsActive', { holds: res.holds.map((h) => t(`holdTypes.${h}`)).join(', ') })}</div> : null}
          {res.stowed && <div>{t('ramp.stowedAt', { lane: res.stowed })}</div>}
          {res.troubles?.length ? <div className="roro-trouble-warn">{t('trouble.tallyWarn', { kinds: res.troubles.map((k) => t(`trouble.kinds.${k}`)).join(', ') })}</div> : null}
          {res.outcome === 'ambiguous' && (
            <div className="roro-tally__cands">
              {res.candidates?.map((c) => (
                <button key={c.id} type="button" className="btn" onClick={() => void send(read, 'manual', c.id)}>
                  <Vin vin={c.vin} /> · {[c.make, c.model, c.color].filter(Boolean).join(' ')}
                </button>
              ))}
            </div>
          )}
          <div className="small">{t('ramp.counter', { done: res.done, remaining: res.remaining })}</div>
        </div>
      )}
    </div>
  );
}

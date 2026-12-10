'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { FoundVehicle, RoroFacility } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useTr } from '@/components/registry/hooks';
import { HoldTags, StatusBadge, Vin } from './ui';
import type { VehicleHoldType, RoroStatus } from '@docka/shared';

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

/**
 * Achar o veículo pelo que o operador leu: câmera (quando o navegador tem leitor nativo), VIN, últimos dígitos,
 * PIN, placa ou identificador provisório. Com mais de um resultado, mostra os candidatos para escolher.
 */
export default function FindVehicle({ facility, onPick, autoFocus = true }: { facility: RoroFacility; onPick: (v: FoundVehicle) => void; autoFocus?: boolean }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const [read, setRead] = useState('');
  const [list, setList] = useState<FoundVehicle[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const w = typeof window !== 'undefined' ? (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }) : null;
  const canScan = !!w?.BarcodeDetector && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

  const find = async (value: string) => {
    if (value.trim().length < 3) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await apiRequest<FoundVehicle[]>(locale, `/roro/find?facilityId=${facility.id}&read=${encodeURIComponent(value.trim())}`);
      if (r.length === 1) {
        setList(null);
        setRead('');
        onPick(r[0]);
      } else {
        setList(r);
        if (!r.length) setErr(t('find.none', { read: value.trim() }));
      }
    } catch (e) {
      setErr(e instanceof ApiFailure ? e.error.message : tr('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!scanning || !w?.BarcodeDetector) return;
    let stop = false;
    let stream: MediaStream | null = null;
    const det = new w.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'data_matrix', 'pdf417', 'ean_13', 'itf'] });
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
            void find(codes[0].rawValue);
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
      stream?.getTracks().forEach((x) => x.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);

  return (
    <div className="roro-find">
      <form
        className="roro-tally__read"
        onSubmit={(e) => {
          e.preventDefault();
          void find(read);
        }}
      >
        <input
          className="input roro-tally__input mono roro-find__input"
          autoFocus={autoFocus}
          autoComplete="off"
          placeholder={t('find.placeholder')}
          aria-label={t('find.placeholder')}
          value={read}
          onChange={(e) => setRead(e.target.value.toUpperCase())}
        />
        <button type="submit" className="btn btn-primary roro-tally__go" disabled={busy || read.trim().length < 3}>
          {t('find.button')}
        </button>
        {canScan && (
          <button type="button" className="btn roro-tally__go" onClick={() => setScanning((s) => !s)}>
            {scanning ? t('ramp.cameraStop') : t('ramp.camera')}
          </button>
        )}
      </form>
      {scanning && <video ref={video} className="roro-tally__video" muted playsInline />}
      {err && (
        <div className="alert alert-warn" role="alert">
          {err}
        </div>
      )}
      {list && list.length > 1 && (
        <div className="roro-tally__cands" aria-label={t('find.pick')}>
          <div className="small muted">{t('find.pick')}</div>
          {list.map((c) => (
            <button key={c.id} type="button" className="btn" onClick={() => (setList(null), setRead(''), onPick(c))}>
              <Vin vin={c.vin} /> · {[c.make, c.model, c.color].filter(Boolean).join(' ')} · {c.position?.split(' › ').pop() ?? t('find.noPosition')}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Cartão do veículo achado: onde está, bloqueios, ocorrências e chave. */
export function FoundCard({ v, onClear }: { v: FoundVehicle; onClear?: () => void }) {
  const t = useTranslations('roro');
  return (
    <div className="card pad roro-found">
      <div className="roro-found__head">
        <Vin vin={v.vin} />
        <StatusBadge status={v.status as RoroStatus} />
        <HoldTags holds={v.holds as VehicleHoldType[]} />
        {onClear && (
          <button type="button" className="link-btn roro-found__clear" onClick={onClear}>
            {t('find.other')}
          </button>
        )}
      </div>
      <div>{[v.make, v.model, v.color].filter(Boolean).join(' · ')}</div>
      <dl className="facts facts--compact">
        <dt>{t('fields.position')}</dt>
        <dd className="mono">
          {v.position ?? t('find.noPosition')}
          {v.slot != null ? ` · ${t('move.slotShort', { slot: v.slot })}` : ''}
        </dd>
        <dt>POD</dt>
        <dd className="mono">{v.pod ?? '—'}</dd>
        <dt>{t('keys.where')}</dt>
        <dd>{v.key ?? '—'}</dd>
      </dl>
      {v.troubles.length > 0 && (
        <div className="roro-trouble-warn">{t('trouble.openList', { kinds: v.troubles.map((k) => t(`trouble.kinds.${k}`)).join(', ') })}</div>
      )}
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { TROUBLE_KINDS, type FoundVehicle, type RoroFacility, type RoroLane, type RoroVehicle, type RoroYardNode, type TroubleKind } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader } from '@/components/registry/hooks';
import FindVehicle, { FoundCard } from './FindVehicle';
import { flattenLanes } from './VehicleDetail';
import { Field, useApiErrors } from './ui';

const DRIVER_KEY = 'docka.roro.driver';
const MOVABLE = ['expected', 'discharged', 'in_yard', 'held'];

/** Celular do operador de pátio: ler, escolher o destino e confirmar. Cada movimentação vira um evento novo no histórico. */
export default function MoveScreen({ facility, canEdit }: { facility: RoroFacility; canEdit: boolean }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [v, setV] = useState<FoundVehicle | null>(null);
  const [done, setDone] = useState<{ msg: string; dup: string[] } | null>(null);
  const [mode, setMode] = useState<'move' | 'trouble'>('move');
  const pick = (x: FoundVehicle) => (setV(x), setDone(null), setMode('move'));
  const finish = (msg: string, dup: string[] = []) => (setDone({ msg, dup }), setV(null));
  return (
    <div className="roro-move">
      {!v && <FindVehicle facility={facility} onPick={pick} />}
      {done && (
        <div className={`roro-tally__result roro-tally__result--${done.dup.length ? 'warn' : 'ok'}`} role="status" aria-live="polite">
          <div className="roro-tally__msg">{done.msg}</div>
          {done.dup.length > 0 && <div>{t('move.duplicate', { vins: done.dup.join(', ') })}</div>}
        </div>
      )}
      {v && (
        <>
          <FoundCard v={v} onClear={() => setV(null)} />
          {canEdit && (
            <div className="roro-chips" role="tablist">
              <button type="button" role="tab" aria-selected={mode === 'move'} className={`roro-toggle${mode === 'move' ? ' roro-toggle--on' : ''}`} onClick={() => setMode('move')}>
                {t('move.tab')}
              </button>
              <button type="button" role="tab" aria-selected={mode === 'trouble'} className={`roro-toggle${mode === 'trouble' ? ' roro-toggle--on' : ''}`} onClick={() => setMode('trouble')}>
                {t('trouble.add')}
              </button>
            </div>
          )}
          {canEdit && mode === 'move' && MOVABLE.includes(v.status) && <MoveForm locale={locale} facility={facility} v={v} onDone={finish} />}
          {canEdit && mode === 'move' && !MOVABLE.includes(v.status) && <div className="alert alert-warn">{t('move.notMovable')}</div>}
          {canEdit && mode === 'trouble' && <TroubleForm v={v} source="mobile" onDone={(msg) => finish(msg)} />}
        </>
      )}
    </div>
  );
}

function MoveForm({ locale, facility, v, onDone }: { locale: string; facility: RoroFacility; v: FoundVehicle; onDone: (msg: string, dup: string[]) => void }) {
  const t = useTranslations('roro');
  const fmt = useFormatter();
  const yard = useLoader<RoroYardNode[]>(() => apiRequest(locale, `/roro/yard?facilityId=${facility.id}`), [locale, facility.id]);
  const [laneId, setLaneId] = useState('');
  const [slot, setSlot] = useState('');
  const [driver, setDriver] = useState('');
  const [gps, setGps] = useState(false);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [gpsMsg, setGpsMsg] = useState<string | null>(null);
  const err = useApiErrors();
  useEffect(() => {
    try {
      setDriver(window.localStorage.getItem(DRIVER_KEY) ?? '');
    } catch {
      /* sem armazenamento: digita de novo */
    }
  }, []);
  const lanes = flattenLanes(yard.data ?? []).filter((l) => l.status === 'active');
  const score = (l: RoroLane) => (v.pod && l.pods.includes(v.pod) ? 0 : l.vehicles === 0 ? 1 : 2);
  lanes.sort((a, b) => score(a) - score(b) || a.code.localeCompare(b.code));
  const position = (): Promise<{ lat: number; lng: number } | null> =>
    new Promise((resolve) => {
      if (!gps || !navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: Math.round(p.coords.latitude * 1e6) / 1e6, lng: Math.round(p.coords.longitude * 1e6) / 1e6 }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
      );
    });
  const go = async () => {
    setBusy(true);
    err.clear();
    setGpsMsg(null);
    try {
      const p = await position();
      if (gps && !p) setGpsMsg(t('move.gpsFailed'));
      try {
        window.localStorage.setItem(DRIVER_KEY, driver);
      } catch {
        /* ignora */
      }
      const r = await apiRequest<RoroVehicle & { duplicateOf: string[] }>(locale, `/roro/vehicles/${v.id}/move`, {
        method: 'POST',
        body: { laneId, slot: slot || null, driver: driver || null, notes: notes || null, lat: p?.lat ?? null, lng: p?.lng ?? null },
      });
      const lane = lanes.find((l) => l.id === laneId)?.code ?? '';
      const extra = [slot ? t('move.slotShort', { slot }) : null, p ? t('move.gpsSaved') : null].filter(Boolean).join(' · ');
      const base = t(v.laneId ? 'toast.moved' : 'toast.parked', { lane });
      onDone(extra ? `${base.replace(/\.$/, '')} · ${extra}.` : base, r.duplicateOf ?? []);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <div className="form-grid form-grid--flush">
        <Field label={t('move.lane')} error={err.fields.laneId} wide>
          <select className="input" value={laneId} onChange={(e) => setLaneId(e.target.value)} aria-invalid={!!err.fields.laneId}>
            <option value="">{t('pick')}</option>
            {lanes.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code}
                {l.id === v.laneId ? ` · ${t('move.current')}` : ''} ·{' '}
                {t('move.free', { ceu: fmt.number(Math.max(0, (l.ceuCapacity ?? 0) - l.usedCeu), { maximumFractionDigits: 1 }), m: fmt.number(Math.max(0, (l.lengthM ?? 0) - l.usedM), { maximumFractionDigits: 1 }) })}
                {l.pods.length ? ` · ${l.pods.join('/')}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('move.slot')} error={err.fields.slot} hint={t('move.slotHint')}>
          <input className="input num" inputMode="numeric" maxLength={3} value={slot} onChange={(e) => setSlot(e.target.value.replace(/\D/g, ''))} aria-invalid={!!err.fields.slot} />
        </Field>
        <Field label={t('move.driver')} error={err.fields.driver}>
          <input className="input" maxLength={80} value={driver} onChange={(e) => setDriver(e.target.value)} />
        </Field>
        <Field label={t('move.notes')} wide>
          <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      <label className="check">
        <input type="checkbox" checked={gps} onChange={(e) => setGps(e.target.checked)} /> {t('move.useGps')}
      </label>
      {gpsMsg && <div className="alert alert-warn">{gpsMsg}</div>}
      {err.fields.laneId && (
        <div className="alert alert-error" role="alert">
          {err.fields.laneId}
        </div>
      )}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <button type="button" className="btn btn-primary roro-move__confirm" disabled={!laneId || busy} onClick={() => void go()}>
        {t('move.confirm')}
      </button>
    </div>
  );
}

/** Registrar ocorrência (não liga, pneu furado, sem chave, avariado, outros). */
export function TroubleForm({ v, source, onDone, onCancel }: { v: { id: string; troubles?: string[] }; source: 'web' | 'mobile'; onDone: (msg: string) => void; onCancel?: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const kinds = TROUBLE_KINDS.filter((k) => !v.troubles?.includes(k));
  const [kind, setKind] = useState<TroubleKind | ''>('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/vehicles/${v.id}/troubles?source=${source}`, { method: 'POST', body: { kind, notes: notes || null } });
      onDone(t('toast.troubleAdded', { kind: t(`trouble.kinds.${kind}`) }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <div className="roro-chips" role="radiogroup" aria-label={t('trouble.kind')}>
        {kinds.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={`roro-toggle${kind === k ? ' roro-toggle--on' : ''}`} onClick={() => setKind(k)}>
            {t(`trouble.kinds.${k}`)}
          </button>
        ))}
      </div>
      {err.fields.kind && <div className="alert alert-error">{err.fields.kind}</div>}
      <Field label={t('trouble.notes')} error={err.fields.notes} wide>
        <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={!kind || busy} onClick={() => void go()}>
          {t('trouble.save')}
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

'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { RoroVehicle } from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import { Vin } from './ui';

type Mafi = {
  trailer: { id: string; vin: string; lashingNotes: string | null; lashingFile: string | null } | null;
  level: number | null;
  lashingNotes: string | null;
  lashingFile: string | null;
  stack: { id: string; vin: string; make: string | null; model: string | null; unitType: string; level: number; weightT: number | null }[];
  options: { id: string; vin: string }[];
};

/** MAFI / roll-trailer: empilhamento até 4 níveis e instruções de peação (cargas pesadas). */
export default function MafiSection({ v, canRamp, onChanged }: { v: RoroVehicle; canRamp: boolean; onChanged: (m: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const m = useLoader<Mafi>(() => apiRequest(locale, `/roro/vehicles/${v.id}/mafi`), [locale, v.id]);
  const [parentId, setParentId] = useState('');
  const [level, setLevel] = useState('1');
  const [notes, setNotes] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const x = m.data;
  const lashable = ['mafi', 'high_heavy', 'static'].includes(v.unitType);
  if (!x || (!x.trailer && !lashable && !x.options.length)) return null;
  const open = !['delivered', 'loaded_on_vessel', 'cancelled'].includes(v.status);
  const fail = (e: unknown) => setErr(e instanceof ApiFailure ? (e.error.fields ? Object.values(e.error.fields).map((c) => (c === e.error.code ? e.error.message : tr(c))).join(' ') : e.error.message) : tr('errors.generic'));
  const stack = async () => {
    setErr(null);
    try {
      await apiRequest(locale, `/roro/vehicles/${v.id}/mafi`, { method: 'POST', body: { parentId, level } });
      void m.reload();
      onChanged(t('ramp.toast.stacked'));
    } catch (e) {
      fail(e);
    }
  };
  const unstack = async () => {
    await apiRequest(locale, `/roro/vehicles/${v.id}/mafi`, { method: 'DELETE' });
    void m.reload();
    onChanged(t('ramp.toast.unstacked'));
  };
  const saveLashing = async () => {
    setErr(null);
    try {
      const form = new FormData();
      form.append('notes', notes ?? x.lashingNotes ?? '');
      if (file) form.append('file', file);
      await apiUpload(locale, `/roro/vehicles/${v.id}/lashing`, form);
      setFile(null);
      setNotes(null);
      void m.reload();
      onChanged(t('ramp.toast.lashing'));
    } catch (e) {
      fail(e);
    }
  };
  const isTrailer = v.unitType === 'mafi';
  return (
    <section>
      <h3 className="section-title">{t('ramp.mafiTitle')}</h3>
      {x.trailer && !isTrailer && (
        <p className="small">
          {t('ramp.onTrailer', { level: x.level ?? '—' })} <span className="mono">{x.trailer.vin}</span>
        </p>
      )}
      {x.stack.length > 0 && (
        <table className="table table--compact">
          <thead>
            <tr>
              <th className="num">{t('ramp.level')}</th>
              <th>VIN</th>
              <th>{t('col.vehicle')}</th>
              <th className="num">t</th>
            </tr>
          </thead>
          <tbody>
            {x.stack.map((s) => (
              <tr key={s.id}>
                <td className="num">{s.level}</td>
                <td>
                  <Vin vin={s.vin} />
                </td>
                <td>{[s.make, s.model].filter(Boolean).join(' ')}</td>
                <td className="num">{s.weightT ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {isTrailer && x.stack.length === 0 && <p className="small muted">{t('ramp.emptyTrailer')}</p>}
      {canRamp && open && !isTrailer && x.options.length > 0 && (
        <div className="roro-actions">
          <select className="input" aria-label={t('ramp.trailer')} value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t('ramp.trailer')}</option>
            {x.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.vin}
              </option>
            ))}
          </select>
          <select className="input" aria-label={t('ramp.level')} value={level} onChange={(e) => setLevel(e.target.value)}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {t('ramp.levelN', { n })}
              </option>
            ))}
          </select>
          <button type="button" className="btn" disabled={!parentId} onClick={() => void stack()}>
            {t('ramp.stack')}
          </button>
          {x.trailer && (
            <button type="button" className="btn" onClick={() => void unstack()}>
              {t('ramp.unstack')}
            </button>
          )}
        </div>
      )}
      {lashable && (
        <div className="roro-lashing">
          <label className="field">
            <span>{t('ramp.lashing')}</span>
            <textarea
              className="input"
              rows={2}
              maxLength={1000}
              value={notes ?? x.lashingNotes ?? ''}
              onChange={(e) => setNotes(e.target.value)}
              disabled={!canRamp}
            />
          </label>
          {x.lashingFile && (
            <a className="link-btn" href={`/api/roro/vehicles/${v.id}/lashing-file`} target="_blank" rel="noreferrer">
              {t('ramp.lashingDrawing', { name: x.lashingFile })}
            </a>
          )}
          {canRamp && (
            <div className="roro-actions">
              <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" aria-label={t('ramp.lashingFile')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <button type="button" className="btn" disabled={notes == null && !file} onClick={() => void saveLashing()}>
                {t('ramp.saveLashing')}
              </button>
            </div>
          )}
        </div>
      )}
      {err && <div className="alert alert-error">{err}</div>}
    </section>
  );
}

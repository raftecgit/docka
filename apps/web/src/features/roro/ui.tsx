'use client';
import type React from 'react';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { VehicleHoldType, RoroStatus } from '@docka/shared';
import { ApiFailure } from '@/lib/api';
import { useTr } from '@/components/registry/hooks';

/** Erros da API por campo. Com valores, a mensagem já vem traduzida pelo servidor. */
export function useApiErrors() {
  const tr = useTr();
  const tAll = useTranslations();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  return {
    fields,
    general,
    clear: () => (setFields({}), setGeneral(null)),
    take: (e: unknown) => {
      if (e instanceof ApiFailure) {
        const f = e.error.fields ?? {};
        setFields(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === e.error.code ? e.error.message : tr(v)])));
        setGeneral(Object.keys(f).length ? null : e.error.message);
      } else setGeneral(tAll('errors.generic'));
    },
  };
}

const STATUS_BADGE: Record<RoroStatus, string> = {
  expected: 'badge--pending',
  discharged: 'badge--pending',
  in_yard: 'badge--active',
  held: 'badge--blocked',
  on_carrier: 'badge--active',
  loaded_on_vessel: 'badge--suspended',
  delivered: 'badge--suspended',
  cancelled: 'badge--suspended',
};
export function StatusBadge({ status }: { status: RoroStatus }) {
  const t = useTranslations('roro');
  return <span className={`badge ${STATUS_BADGE[status]}`}>{t(`status.${status}`)}</span>;
}
export function HoldTags({ holds }: { holds: VehicleHoldType[] }) {
  const t = useTranslations('roro');
  if (!holds.length) return null;
  return (
    <span className="roro-holds">
      {holds.map((h) => (
        <span key={h} className={`roro-hold roro-hold--${h}`} title={t(`holdTypes.${h}`)}>
          {t(`holdShort.${h}`)}
        </span>
      ))}
    </span>
  );
}

/** VIN com a cauda (últimos 6) em destaque, como o conferente procura. */
export function Vin({ vin }: { vin: string }) {
  if (vin.length !== 17) return <span className="mono">{vin}</span>;
  return (
    <span className="mono roro-vin">
      {vin.slice(0, 11)}
      <b>{vin.slice(11)}</b>
    </span>
  );
}

/** Barra de ocupação (0–100%) com aviso a partir de 90%. */
export function UseBar({ used, cap, label }: { used: number; cap: number | null; label: string }) {
  if (!cap) return null;
  const pct = Math.min(100, Math.round((used / cap) * 100));
  return (
    <div className="roro-bar" title={label}>
      <div className={`roro-bar__fill${pct >= 90 ? ' roro-bar__fill--full' : ''}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Campo com rótulo e erro já traduzido (vem de useApiErrors). */
export function Field({ label, error, wide, hint, children }: { label: React.ReactNode; error?: string; wide?: boolean; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className={`field${wide ? ' field--wide' : ''}`}>
      <span>{label}</span>
      {children}
      {error ? <small className="field__error">{error}</small> : hint ? <small className="muted">{hint}</small> : null}
    </label>
  );
}

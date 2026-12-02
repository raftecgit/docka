'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { SlotOption } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { errorCode, useTr } from '@/components/registry/hooks';
import { addDays, hm } from '../slots/ztime';

export type PickerQuery = {
  facilityId: string;
  operationTypeId: string;
  companyId: string;
  priority: boolean;
  vesselVisitId: string | null;
  lineId: string | null;
  kind: string | null;
  ignore?: string | null;
};

/** Janelas do dia com as vagas para a transportadora; janela lotada, fechada ou fora do navio não pode ser escolhida. */
export default function SlotPicker({
  query,
  tz,
  date,
  onDate,
  value,
  onPick,
}: {
  query: PickerQuery;
  tz: string;
  date: string;
  onDate: (d: string) => void;
  value: string | null;
  onPick: (s: SlotOption | null) => void;
}) {
  const t = useTranslations('appointments.form');
  const locale = useLocale();
  const tr = useTr();
  const [slots, setSlots] = useState<SlotOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify({ ...query, date });

  useEffect(() => {
    let alive = true;
    setSlots(null);
    setError(null);
    const p = new URLSearchParams({ facilityId: query.facilityId, operationTypeId: query.operationTypeId, date, companyId: query.companyId, priority: String(query.priority) });
    if (query.vesselVisitId) p.set('vesselVisitId', query.vesselVisitId);
    if (query.lineId) p.set('lineId', query.lineId);
    if (query.kind) p.set('kind', query.kind);
    if (query.ignore) p.set('ignore', query.ignore);
    apiRequest<SlotOption[]>(locale, `/appointments/availability?${p}`)
      .then((r) => {
        if (!alive) return;
        setSlots(r);
        // a janela escolhida deixou de valer (mudou o dia, o navio, a prioridade…)
        if (value) {
          const cur = r.find((s) => s.slotId === value);
          if (!cur || cur.reason || cur.vesselReason) onPick(null);
        }
      })
      .catch((e) => alive && setError(tr(errorCode(e))));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, locale]);

  return (
    <div className="slot-picker">
      <div className="period">
        <button type="button" className="btn btn-small" aria-label="‹" onClick={() => onDate(addDays(date, -1))}>
          ‹
        </button>
        <input className="input input-date" type="date" aria-label={t('day')} value={date} onChange={(e) => e.target.value && onDate(e.target.value)} />
        <button type="button" className="btn btn-small" aria-label="›" onClick={() => onDate(addDays(date, 1))}>
          ›
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {slots && slots.length === 0 && <p className="muted small">{t('noSlots')}</p>}
      <div className="slot-options" role="radiogroup" aria-label={t('slots')}>
        {slots?.map((s) => {
          const why = s.reason ? t(`slotReasons.${s.reason}`) : s.vesselReason ? t(`vesselReasons.${s.vesselReason}`) : null;
          const on = s.slotId === value;
          return (
            <button
              key={s.slotId}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={Boolean(why)}
              className={`slot-option${on ? ' slot-option--on' : ''}${why ? ' slot-option--off' : ''}`}
              onClick={() => onPick(s)}
              title={why ?? undefined}
            >
              <strong>
                {hm(s.startsAt, tz)}–{hm(s.endsAt, tz, true)}
              </strong>
              <span>{why ?? t('slotFree', { count: s.free })}</span>
            </button>
          );
        })}
      </div>
      {!slots && !error && <p className="muted small">…</p>}
    </div>
  );
}

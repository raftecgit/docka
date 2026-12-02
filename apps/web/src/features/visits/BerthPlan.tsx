'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import type { BerthPlan as Plan } from '@docka/shared';

const ROW_H = 150;
const PHASE_COLOR: Record<string, string> = {
  created: '#8a99ab', inbound: '#3f7fd0', arrived: '#0b5cad', working: '#1d7a46', complete: '#7a5bb5', departed: '#6b7785', closed: '#6b7785',
};

/**
 * Plano de atracação: cada berço é uma linha; o tempo corre da esquerda para a direita.
 * Dentro do berço, a altura da barra segue os cabeços ocupados (proa–popa); sem cabeços, as barras se empilham.
 */
export default function BerthPlan({
  plan,
  from,
  days,
  selectedVisitId,
  onSelect,
}: {
  plan: Plan;
  from: Date;
  days: number;
  selectedVisitId: string | null;
  onSelect: (visitId: string) => void;
}) {
  const t = useTranslations('visits');
  const tp = useTranslations('visits.phases');
  const fmt = useFormatter();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  const start = from.getTime();
  const span = days * 86400000;
  const pct = (t0: number) => ((t0 - start) / span) * 100;
  const dayMarks = useMemo(() => Array.from({ length: days }, (_, i) => new Date(start + i * 86400000)), [start, days]);
  const nowPct = pct(now);

  if (!plan.quays.length) return <p className="empty">{t('plan.noQuays')}</p>;

  return (
    <div className="berth-plan">
      <div className="berth-plan__legend small muted">
        <span className="legend legend--planned">{t('plan.legendPlanned')}</span>
        <span className="legend legend--actual">{t('plan.legendActual')}</span>
        {(['created', 'inbound', 'working', 'complete', 'departed'] as const).map((p) => (
          <span key={p} className="legend">
            <i style={{ background: PHASE_COLOR[p] }} /> {tp(p)}
          </span>
        ))}
      </div>
      <div className="berth-plan__grid">
        <div className="berth-plan__corner" />
        <div className="berth-plan__days">
          {dayMarks.map((d) => (
            <div key={d.getTime()} className={`berth-plan__day${d.getDay() === 0 || d.getDay() === 6 ? ' berth-plan__day--weekend' : ''}`} style={{ width: `${100 / days}%` }}>
              {fmt.dateTime(d, days > 14 ? { day: '2-digit', month: '2-digit' } : { weekday: 'short', day: '2-digit', month: '2-digit' })}
            </div>
          ))}
        </div>
        {plan.quays.map((q) => {
          const bars = plan.bars.filter((b) => b.quayAreaId === q.id);
          const hasBollards = q.bollardFirst !== null && q.bollardLast !== null && q.bollardLast > q.bollardFirst;
          // sem cabeços: empilha em faixas para não sobrepor
          const lanes: number[] = [];
          const laneOf = new Map<string, number>();
          for (const b of [...bars].sort((a, z) => a.from.localeCompare(z.from))) {
            const t0 = Date.parse(b.from);
            let lane = lanes.findIndex((end) => end <= t0);
            if (lane < 0) lane = lanes.length;
            lanes[lane] = Date.parse(b.to);
            laneOf.set(b.berthingId, lane);
          }
          const laneCount = Math.max(lanes.length, 1);
          return (
            <div key={q.id} className="berth-plan__row" style={{ height: ROW_H }}>
              <div className="berth-plan__quay">
                <div className="strong">{q.code}</div>
                <div className="small muted">{q.name}</div>
                {q.lengthM && <div className="small muted">{fmt.number(q.lengthM)} m</div>}
                {hasBollards && <div className="small muted">{t('plan.bollards', { from: q.bollardFirst!, to: q.bollardLast! })}</div>}
              </div>
              <div className="berth-plan__track">
                {dayMarks.map((d, i) => (
                  <div key={i} className={`berth-plan__col${d.getDay() === 0 || d.getDay() === 6 ? ' berth-plan__col--weekend' : ''}`} style={{ left: `${(i / days) * 100}%`, width: `${100 / days}%` }} />
                ))}
                {nowPct >= 0 && nowPct <= 100 && (
                  <div className="berth-plan__now" style={{ left: `${nowPct}%` }}>
                    <span>{t('plan.now')}</span>
                  </div>
                )}
                {bars.map((b) => {
                  const left = Math.max(pct(Date.parse(b.from)), 0);
                  const right = Math.min(pct(Date.parse(b.to)), 100);
                  if (right <= 0 || left >= 100) return null;
                  let top: number;
                  let height: number;
                  if (hasBollards && b.bollardFore !== null && b.bollardAft !== null) {
                    const lo = Math.min(b.bollardFore, b.bollardAft);
                    const hi = Math.max(b.bollardFore, b.bollardAft);
                    const total = q.bollardLast! - q.bollardFirst!;
                    top = ((lo - q.bollardFirst!) / total) * (ROW_H - 8) + 4;
                    height = Math.max(((hi - lo) / total) * (ROW_H - 8), 26);
                  } else {
                    const lane = laneOf.get(b.berthingId) ?? 0;
                    height = (ROW_H - 8) / laneCount - 4;
                    top = 4 + lane * (height + 4);
                  }
                  const color = PHASE_COLOR[b.phase] ?? '#6b7785';
                  const title = `${b.vesselName} · ${b.visitRef}\n${fmt.dateTime(new Date(b.from), { dateStyle: 'short', timeStyle: 'short' })} → ${fmt.dateTime(new Date(b.to), { dateStyle: 'short', timeStyle: 'short' })}${b.bollardFore !== null ? `\n${t('plan.bollards', { from: Math.min(b.bollardFore, b.bollardAft ?? b.bollardFore), to: Math.max(b.bollardFore, b.bollardAft ?? b.bollardFore) })}` : ''}\n${tp(b.phase)}`;
                  return (
                    <button
                      key={b.berthingId}
                      type="button"
                      title={title}
                      className={`berth-bar${b.actual ? ' berth-bar--actual' : ''}${b.visitId === selectedVisitId ? ' berth-bar--selected' : ''}`}
                      style={{ left: `${left}%`, width: `${Math.max(right - left, 0.8)}%`, top, height, borderColor: color, ['--bar' as string]: color }}
                      onClick={() => onSelect(b.visitId)}
                    >
                      <span className="berth-bar__name">{b.vesselName}</span>
                      <span className="berth-bar__ref">{b.visitRef}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {!plan.bars.length && <p className="empty">{t('plan.empty')}</p>}
    </div>
  );
}

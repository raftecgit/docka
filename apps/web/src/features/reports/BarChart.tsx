'use client';

import { useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';

/** Cores categóricas fixas (paleta validada): série 1 azul, série 2 laranja. */
const COLORS = ['#257de0', '#f47230'];
const W = 960;
const H = 240;
const PAD = { top: 12, right: 8, bottom: 34, left: 44 };

/** Barras agrupadas (até 2 séries, mesma unidade) com legenda, grade discreta e dica ao passar o mouse. */
export default function BarChart({ labels, series, title }: { labels: string[]; series: { name: string; values: number[] }[]; title: string }) {
  const fmt = useFormatter();
  const t = useTranslations('reports');
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const band = iw / labels.length;
  const gap = 2;
  const barW = Math.max(2, Math.min(28, (band * 0.7 - gap * (series.length - 1)) / series.length));
  const y = (v: number) => PAD.top + ih - (v / top) * ih;
  const every = Math.max(1, Math.ceil(labels.length / 16));
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const n = (v: number) => fmt.number(v, { maximumFractionDigits: 1 });

  return (
    <div className="rp-chart">
      <div className="rp-legend small" aria-hidden={series.length < 2}>
        {series.length > 1 &&
          series.map((s, i) => (
            <span key={s.name}>
              <i style={{ background: COLORS[i] }} /> {s.name}
            </span>
          ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('chartAria', { title })} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="#e6e9ee" strokeWidth={1} />
            <text x={PAD.left - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="#5b6574">
              {n(v)}
            </text>
          </g>
        ))}
        {labels.map((lab, i) => {
          const x0 = PAD.left + i * band + (band - (barW * series.length + gap * (series.length - 1))) / 2;
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect x={PAD.left + i * band} y={PAD.top} width={band} height={ih} fill={hover === i ? '#f1f4f8' : 'transparent'} />
              {series.map((s, k) => {
                const v = s.values[i] ?? 0;
                const h = Math.max(0, PAD.top + ih - y(v));
                const x = x0 + k * (barW + gap);
                const r = Math.min(4, barW / 2, h);
                return h > 0 ? (
                  <path
                    key={k}
                    d={`M${x},${PAD.top + ih} V${PAD.top + ih - h + r} Q${x},${PAD.top + ih - h} ${x + r},${PAD.top + ih - h} H${x + barW - r} Q${x + barW},${PAD.top + ih - h} ${x + barW},${PAD.top + ih - h + r} V${PAD.top + ih} Z`}
                    fill={COLORS[k]}
                  />
                ) : null;
              })}
              {i % every === 0 && (
                <text x={PAD.left + i * band + band / 2} y={H - PAD.bottom + 16} textAnchor="middle" fontSize={11} fill="#5b6574">
                  {lab}
                </text>
              )}
            </g>
          );
        })}
        <line x1={PAD.left} x2={W - PAD.right} y1={PAD.top + ih} y2={PAD.top + ih} stroke="#8a94a3" strokeWidth={1} />
      </svg>
      {hover !== null && (
        <div className="rp-tip small" style={{ left: `${((PAD.left + hover * band + band / 2) / W) * 100}%` }}>
          <strong>{labels[hover]}</strong>
          {series.map((s, k) => (
            <span key={s.name}>
              <i style={{ background: COLORS[k] }} /> {s.name}: {n(s.values[hover] ?? 0)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function niceStep(max: number) {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

'use client';

import { useFormatter, useTranslations } from 'next-intl';
import type { AppointmentCheck } from '@docka/shared';

const ICON = { ok: '✓', info: 'i', warn: '!', error: '✕' } as const;
const ORDER = { error: 0, warn: 1, info: 2, ok: 3 } as const;

/**
 * Lista das checagens: erros primeiro, depois avisos, depois o que está certo.
 * Aceita as do agendamento (driver.cnhOk → appointments.checks.*) e as do gate (gate.time.onTime → gate.checks.*).
 */
export default function CheckList({ checks }: { checks: AppointmentCheck[] }) {
  const t = useTranslations();
  const fmt = useFormatter();
  const keyOf = (k: string) => {
    if (k.startsWith('gate.') && t.has(`gate.checks.${k.slice(5)}`)) return `gate.checks.${k.slice(5)}`;
    if (t.has(`appointments.checks.${k}`)) return `appointments.checks.${k}`;
    return t.has(k) ? k : null;
  };
  const values = (v?: AppointmentCheck['values']) => {
    if (!v) return {};
    const out: Record<string, string | number> = { ...v };
    for (const [k, x] of Object.entries(v)) {
      // datas "AAAA-MM-DD" no formato do idioma; pesos com separador de milhar
      if (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)) out[k] = fmt.dateTime(new Date(`${x}T12:00:00`), { dateStyle: 'short' });
      if (typeof x === 'number' && ['scale', 'vgm', 'diff'].includes(k)) out[k] = fmt.number(x);
    }
    // avarias: códigos → nomes das partes
    if (typeof v.parts === 'string') out.parts = v.parts.split(',').map((p) => (t.has(`gate.damageParts.${p}`) ? t(`gate.damageParts.${p}`) : p)).join(', ');
    // Ro-Ro: bloqueios e situação do veículo pelo nome
    if (typeof v.holds === 'string') out.holds = v.holds.split(', ').map((h) => (t.has(`roro.holdTypes.${h}`) ? t(`roro.holdTypes.${h}`) : h)).join(', ');
    if (typeof v.status === 'string' && t.has(`roro.status.${v.status}`)) out.status = t(`roro.status.${v.status}`);
    return out;
  };
  const sorted = [...checks].sort((a, b) => ORDER[a.level] - ORDER[b.level]);
  return (
    <ul className="check-list">
      {sorted.map((c, i) => {
        const k = keyOf(c.key);
        return (
          <li key={c.key + i} className={`check check--${c.level}`}>
            <span className="check__icon" aria-hidden="true">
              {ICON[c.level]}
            </span>
            <span>{k ? t(k, values(c.values)) : c.key}</span>
          </li>
        );
      })}
    </ul>
  );
}

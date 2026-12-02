'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { daysUntil } from '@docka/shared';

/** Data de validade com destaque: vencido (vermelho), vence em até 30 dias (amarelo). */
export default function ExpiryBadge({ date, warnDays = 30, compact = false }: { date: string | null; warnDays?: number; compact?: boolean }) {
  const t = useTranslations('common');
  const fmt = useFormatter();
  if (!date) return <span className="muted">—</span>;
  const days = daysUntil(date)!;
  const label = fmt.dateTime(new Date(date + 'T12:00:00'), { dateStyle: 'short' });
  if (days < 0) {
    return (
      <span className="expiry expiry--bad" title={label}>
        {compact ? label : t('expiredDaysAgo', { days: -days })}
        {compact && <small> · {t('expired')}</small>}
      </span>
    );
  }
  if (days <= warnDays) {
    return (
      <span className="expiry expiry--warn" title={label}>
        {label} <small>· {t('expiresIn', { days })}</small>
      </span>
    );
  }
  return <span className="expiry">{label}</span>;
}

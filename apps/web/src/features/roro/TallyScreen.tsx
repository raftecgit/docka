'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { RampVisitRow, RoroFacility } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import TallyPanel from './TallyPanel';

/** Conferência (celular do conferente): escolhe a operação aberta e lê os veículos. */
export default function TallyScreen({ facility }: { facility: RoroFacility }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const visits = useLoader<RampVisitRow[]>(() => apiRequest(locale, `/roro/ramp/visits?facilityId=${facility.id}`), [locale, facility.id]);
  const open = (visits.data ?? []).flatMap((v) => v.ops.filter((o) => o.status === 'open').map((o) => ({ op: o, visit: v })));
  const [opId, setOpId] = useState('');
  const cur = open.find((o) => o.op.id === opId) ?? open[0];
  if (visits.error) return <div className="alert alert-error">{tr(visits.error)}</div>;
  if (!visits.data) return <div className="muted">…</div>;
  if (!cur) return <div className="card pad empty">{t('ramp.noOpenOps')}</div>;
  return (
    <div className="roro-tally-screen">
      <label className="field">
        <span>{t('ramp.operation')}</span>
        <select className="input" value={cur.op.id} onChange={(e) => setOpId(e.target.value)}>
          {open.map((o) => (
            <option key={o.op.id} value={o.op.id}>
              {t(`ramp.ops.${o.op.operation}`)} · {o.visit.vessel}
            </option>
          ))}
        </select>
      </label>
      <TallyPanel key={cur.op.id} opId={cur.op.id} op={cur.op} visit={cur.visit} />
    </div>
  );
}

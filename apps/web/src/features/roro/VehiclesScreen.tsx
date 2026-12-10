'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  RORO_FLOWS,
  RORO_STATUSES,
  VEHICLE_HOLD_TYPES,
  holdPermission,
  type RoroFacility,
  type RoroSummary,
  type RoroVehicle,
  type RoroVehicleRow,
} from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import { HoldTags, StatusBadge, Vin } from './ui';
import VehicleDetail from './VehicleDetail';
import VehicleForm from './VehicleForm';

type Options = { visits: { id: string; label: string }[]; owners: { id: string; label: string }[]; lines: { id: string; label: string }[]; ports: { id: string; label: string }[] };

export default function VehiclesScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const canEdit = me.permissions.includes('roro.edit');
  const canHold = VEHICLE_HOLD_TYPES.some((h) => me.permissions.includes(holdPermission(h)));
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [flow, setFlow] = useState('');
  const [visitId, setVisitId] = useState('');
  const [hold, setHold] = useState('');
  const [noPosition, setNoPosition] = useState(false);
  const [page, setPage] = useState(1);
  const dq = useDebounced(q.trim(), 300);
  const qs = new URLSearchParams({ facilityId: facility.id, q: dq, status, flow, visitId, hold, page: String(page), pageSize: '50', ...(noPosition ? { noPosition: '1' } : {}) });
  const list = useLoader<{ rows: RoroVehicleRow[]; total: number }>(() => apiRequest(locale, `/roro/vehicles?${qs}`), [locale, qs.toString()]);
  const summary = useLoader<RoroSummary>(() => apiRequest(locale, `/roro/summary?facilityId=${facility.id}`), [locale, facility.id]);
  const options = useLoader<Options>(() => apiRequest(locale, `/roro/options?facilityId=${facility.id}`), [locale, facility.id]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<{ mode: 'new' } | { mode: 'edit'; vehicle: RoroVehicle } | null>(null);
  const reset = <T,>(set: (v: T) => void) => (v: T) => (set(v), setPage(1));
  const reload = () => (void list.reload(), void summary.reload());

  const s = summary.data;
  const inYard = (s?.byStatus.in_yard ?? 0) + (s?.byStatus.held ?? 0) + (s?.byStatus.discharged ?? 0);
  const holds = s ? Object.values(s.activeHolds).reduce((a, b) => a + (b ?? 0), 0) : 0;
  const total = list.data?.total ?? 0;
  const from = total ? (page - 1) * 50 + 1 : 0;
  const to = Math.min(total, page * 50);

  return (
    <>
      {s && (
        <div className="kpis roro-kpis">
          <button type="button" className="card kpi kpi--link" onClick={() => (setStatus('active'), setNoPosition(false), setHold(''), setPage(1))}>
            <div className="muted small">{t('kpi.inYard')}</div>
            <div className="kpi__value">{fmt.number(inYard)}</div>
            <div className="muted small">{t('kpi.ceu', { used: fmt.number(s.usedCeu), cap: fmt.number(s.ceuCapacity) })}</div>
          </button>
          <button type="button" className="card kpi kpi--link" onClick={() => (setStatus('expected'), setNoPosition(false), setHold(''), setPage(1))}>
            <div className="muted small">{t('kpi.advised')}</div>
            <div className="kpi__value">{fmt.number(s.byStatus.expected ?? 0)}</div>
            <div className="muted small">{t('kpi.advisedHint')}</div>
          </button>
          <button type="button" className="card kpi kpi--link" onClick={() => (setStatus('active'), setHold('any'), setNoPosition(false), setPage(1))}>
            <div className="muted small">{t('kpi.holds')}</div>
            <div className="kpi__value">{fmt.number(holds)}</div>
            <div className="muted small">
              {VEHICLE_HOLD_TYPES.filter((h) => s.activeHolds[h]).map((h) => `${t(`holdTypes.${h}`)} ${s.activeHolds[h]}`).join(' · ') || '—'}
            </div>
          </button>
          <button type="button" className="card kpi kpi--link" onClick={() => (setStatus('active'), setNoPosition(true), setHold(''), setPage(1))}>
            <div className="muted small">{t('kpi.noPosition')}</div>
            <div className={`kpi__value${s.arrivedNoPosition ? ' kpi__value--warn' : ''}`}>{fmt.number(s.arrivedNoPosition)}</div>
            <div className="muted small">{t('kpi.noPositionHint')}</div>
          </button>
        </div>
      )}

      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('search')} aria-label={t('search')} value={q} onChange={(e) => reset(setQ)(e.target.value)} />
        <select className="input" aria-label={t('f.status')} value={status} onChange={(e) => reset(setStatus)(e.target.value)}>
          <option value="active">{t('f.statusActive')}</option>
          <option value="">{t('f.all')}</option>
          {RORO_STATUSES.map((x) => (
            <option key={x} value={x}>
              {t(`status.${x}`)}
            </option>
          ))}
        </select>
        <select className="input" aria-label={t('f.flow')} value={flow} onChange={(e) => reset(setFlow)(e.target.value)}>
          <option value="">{t('f.allFlows')}</option>
          {RORO_FLOWS.map((x) => (
            <option key={x} value={x}>
              {t(`flows.${x}`)}
            </option>
          ))}
        </select>
        <select className="input" aria-label={t('f.vessel')} value={visitId} onChange={(e) => reset(setVisitId)(e.target.value)}>
          <option value="">{t('f.allVessels')}</option>
          {options.data?.visits.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
        <select className="input" aria-label={t('f.hold')} value={hold} onChange={(e) => reset(setHold)(e.target.value)}>
          <option value="">{t('f.anyHold')}</option>
          <option value="any">{t('f.withHold')}</option>
          {VEHICLE_HOLD_TYPES.map((h) => (
            <option key={h} value={h}>
              {t(`holdTypes.${h}`)}
            </option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" checked={noPosition} onChange={(e) => reset(setNoPosition)(e.target.checked)} /> {t('f.noPosition')}
        </label>
        {canEdit && (
          <button type="button" className="btn btn-primary" onClick={() => setForm({ mode: 'new' })}>
            {t('new')}
          </button>
        )}
      </div>

      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>VIN</th>
              <th>{t('col.vehicle')}</th>
              <th>{t('col.flow')}</th>
              <th>{t('col.vessel')}</th>
              <th>POD</th>
              <th>{t('col.position')}</th>
              <th className="num">CEU</th>
              <th>{t('col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.rows.map((v) => (
              <tr key={v.id} className={`row-link${openId === v.id ? ' row--selected' : ''}`} onClick={() => setOpenId(v.id)}>
                <td>
                  <button type="button" className="link-btn" onClick={() => setOpenId(v.id)}>
                    <Vin vin={v.vin} />
                  </button>
                  {v.tempId && <span className="tag">{t('tempId')}</span>}
                </td>
                <td>
                  {[v.make, v.model].filter(Boolean).join(' ') || '—'}
                  {v.color && <span className="muted small"> · {v.color}</span>}
                  <div className="muted small">{t(`unitTypes.${v.unitType}`)}</div>
                </td>
                <td>{t(`flows.${v.flow}`)}</td>
                <td>{v.vessel ?? '—'}</td>
                <td className="mono">{v.pod ?? '—'}</td>
                <td className="mono">{v.position ? v.position.split(' › ').pop() : '—'}</td>
                <td className="num">{fmt.number(v.ceu, { maximumFractionDigits: 2 })}</td>
                <td>
                  <StatusBadge status={v.status} /> <HoldTags holds={v.holds} />
                </td>
              </tr>
            ))}
            {list.data?.rows.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {total > 50 && (
          <div className="pager">
            <span className="muted">{tAll('common.pagination', { from: fmt.number(from), to: fmt.number(to), total: fmt.number(total) })}</span>
            <div className="pager__buttons">
              <button type="button" className="btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                ‹ {tAll('common.previous')}
              </button>
              <button type="button" className="btn" disabled={to >= total} onClick={() => setPage((p) => p + 1)}>
                {tAll('common.next')} ›
              </button>
            </div>
          </div>
        )}
      </div>

      {openId && !form && (
        <VehicleDetail
          id={openId}
          facility={facility}
          canEdit={canEdit}
          canHold={canHold}
          permissions={me.permissions}
          onClose={() => setOpenId(null)}
          onChanged={(msg) => (showToast(msg), reload())}
          onEdit={(v) => setForm({ mode: 'edit', vehicle: v })}
        />
      )}
      {form && (
        <Drawer title={form.mode === 'new' ? t('form.newTitle') : t('form.editTitle', { vin: form.vehicle.vin })} onClose={() => setForm(null)} closeLabel={tAll('common.close')}>
          <VehicleForm
            facility={facility}
            options={options.data}
            vehicle={form.mode === 'edit' ? form.vehicle : null}
            onDone={(v, msg) => {
              setForm(null);
              setOpenId(v.id);
              showToast(msg);
              reload();
            }}
            onCancel={() => setForm(null)}
          />
        </Drawer>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

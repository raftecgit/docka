'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import {
  RELEASE_DOC_TYPES,
  VEHICLE_HOLD_TYPES,
  holdPermission,
  type HoldBulkResult,
  type HoldPanel,
  type HoldResolveResult,
  type HoldRow,
  type RampVisitRow,
  type RoroFacility,
  type VehicleHoldType,
} from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import VehicleDetail from './VehicleDetail';
import { Field, HoldTags, StatusBadge, Vin, useApiErrors } from './ui';
import type { RoroStatus } from '@docka/shared';

/** Painel de bloqueios por VIN: quem está preso, por quê, desde quando; aplicar e liberar em lote. */
export default function HoldsScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const now = useNow({ updateInterval: 60000 });
  const [toast, showToast] = useToast();
  const canTypes = VEHICLE_HOLD_TYPES.filter((h) => me.permissions.includes(holdPermission(h)));
  const [f, setF] = useState<{ status: 'active' | 'released' | 'all'; type: string; visitId: string; flow: string; q: string; page: number }>({
    status: 'active',
    type: '',
    visitId: '',
    flow: '',
    q: '',
    page: 1,
  });
  const [q, setQ] = useState('');
  const qs = new URLSearchParams(Object.entries({ facilityId: facility.id, ...f, page: String(f.page) }).filter(([, v]) => v !== '') as [string, string][]);
  const panel = useLoader<HoldPanel>(() => apiRequest(locale, `/roro/holds?${qs}`), [locale, qs.toString()]);
  const visits = useLoader<RampVisitRow[]>(() => apiRequest(locale, `/roro/ramp/visits?facilityId=${facility.id}`), [locale, facility.id]);
  const [sel, setSel] = useState<HoldRow[]>([]);
  const [panelOpen, setPanelOpen] = useState<null | 'apply' | 'release'>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [result, setResult] = useState<{ kind: 'apply' | 'release'; r: HoldBulkResult } | null>(null);
  const rows = panel.data?.rows ?? [];
  const releasable = sel.filter((h) => !h.releasedAt && canTypes.includes(h.type));
  const age = (iso: string) => {
    const h = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 3600000);
    return h < 48 ? t('holds.ageHours', { n: Math.floor(h) }) : t('holds.ageDays', { n: Math.floor(h / 24) });
  };
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const done = (kind: 'apply' | 'release', r: HoldBulkResult) => {
    setResult({ kind, r });
    setPanelOpen(null);
    setSel([]);
    showToast(t(kind === 'apply' ? 'holds.appliedN' : 'holds.releasedN', { n: r.ok.length }));
    void panel.reload();
  };
  const exportUrl = (format: 'xlsx' | 'csv') => `/api/roro/holds/export?${new URLSearchParams([...qs.entries()].filter(([k]) => k !== 'page')).toString()}&format=${format}`;
  const pages = Math.max(1, Math.ceil((panel.data?.total ?? 0) / 100));

  return (
    <>
      <div className="roro-holdsum">
        {panel.data?.summary.map((s) => (
          <button
            key={s.type}
            type="button"
            className={`card pad roro-holdsum__card${f.type === s.type ? ' roro-holdsum__card--on' : ''}`}
            onClick={() => setF((x) => ({ ...x, type: x.type === s.type ? '' : s.type, page: 1 }))}
            aria-pressed={f.type === s.type}
          >
            <span className={`roro-hold roro-hold--${s.type}`}>{t(`holdShort.${s.type}`)}</span>
            <span className="roro-holdsum__name">{t(`holdTypes.${s.type}`)}</span>
            <b className="roro-holdsum__n">{fmt.number(s.active)}</b>
            <span className="small muted">
              {s.oldestAt ? t('holds.oldest', { age: age(s.oldestAt) }) : t('holds.noneActive')}
            </span>
            <span className="small muted">{t('holds.today', { applied: s.appliedToday, released: s.releasedToday })}</span>
          </button>
        ))}
      </div>

      <div className="ext-filters">
        <form
          className="inline-field"
          onSubmit={(e) => {
            e.preventDefault();
            setF((x) => ({ ...x, q: q.trim(), page: 1 }));
          }}
        >
          <input className="input mono" placeholder={t('holds.search')} aria-label={t('holds.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="submit" className="btn">
            {t('find.button')}
          </button>
        </form>
        <div className="roro-chips" role="radiogroup" aria-label={t('holds.status')}>
          {(['active', 'released', 'all'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={f.status === s} className={`roro-toggle${f.status === s ? ' roro-toggle--on' : ''}`} onClick={() => setF((x) => ({ ...x, status: s, page: 1 }))}>
              {t(`holds.statuses.${s}`)}
            </button>
          ))}
        </div>
        <label className="inline-field">
          <span>{t('fields.vessel')}</span>
          <select className="input" value={f.visitId} onChange={(e) => setF((x) => ({ ...x, visitId: e.target.value, page: 1 }))}>
            <option value="">{t('holds.allVessels')}</option>
            {visits.data?.map((v) => (
              <option key={v.id} value={v.id}>
                {v.vessel} · {v.visitRef}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>{t('fields.flow')}</span>
          <select className="input" value={f.flow} onChange={(e) => setF((x) => ({ ...x, flow: e.target.value, page: 1 }))}>
            <option value="">{t('holds.allFlows')}</option>
            {(['import', 'export', 'transshipment'] as const).map((x) => (
              <option key={x} value={x}>
                {t(`flows.${x}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="ext-filters">
        {canTypes.length > 0 && (
          <button type="button" className="btn btn-primary" onClick={() => setPanelOpen('apply')}>
            {t('holds.apply')}
          </button>
        )}
        {canTypes.length > 0 && (
          <button type="button" className="btn" disabled={!releasable.length} onClick={() => setPanelOpen('release')}>
            {t('holds.releaseN', { n: releasable.length })}
          </button>
        )}
        <a className="btn" href={exportUrl('xlsx')}>
          {t('holds.exportXlsx')}
        </a>
        <a className="btn" href={exportUrl('csv')}>
          CSV
        </a>
        <span className="small muted">{t('holds.total', { n: panel.data?.total ?? 0 })}</span>
      </div>
      {result && (result.r.failed.length > 0 || result.r.ok.length > 0) && (
        <div className={`alert ${result.r.failed.length ? 'alert-warn' : 'alert-ok'} roro-bulk-result`} role="status">
          <div>{t(result.kind === 'apply' ? 'holds.appliedN' : 'holds.releasedN', { n: result.r.ok.length })}</div>
          {result.r.failed.length > 0 && (
            <>
              <div>{t('holds.failedN', { n: result.r.failed.length })}</div>
              <ul>
                {result.r.failed.slice(0, 20).map((x) => (
                  <li key={x.vin}>
                    <span className="mono">{x.vin}</span>: {x.message}
                  </li>
                ))}
              </ul>
            </>
          )}
          <button type="button" className="link-btn" onClick={() => setResult(null)}>
            {tAll('common.close')}
          </button>
        </div>
      )}
      {panel.error && <div className="alert alert-error">{tr(panel.error)}</div>}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>
                {canTypes.length > 0 && (
                  <input
                    type="checkbox"
                    aria-label={t('holds.selectAll')}
                    checked={rows.length > 0 && rows.every((r) => sel.some((s) => s.id === r.id))}
                    onChange={(e) => setSel((s) => (e.target.checked ? [...s.filter((x) => !rows.some((r) => r.id === x.id)), ...rows] : s.filter((x) => !rows.some((r) => r.id === x.id))))}
                  />
                )}
              </th>
              <th>VIN</th>
              <th>{t('fields.blBooking')}</th>
              <th>{t('col.vehicle')}</th>
              <th>{t('holds.type')}</th>
              <th>{t('holds.reason')}</th>
              <th>{t('holds.appliedAt')}</th>
              <th>{t('holds.status')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.id} className={h.releasedAt ? 'roro-row--done' : ''}>
                <td>
                  {canTypes.length > 0 && (
                    <input
                      type="checkbox"
                      aria-label={t('holds.selectVin', { vin: h.vin })}
                      checked={sel.some((x) => x.id === h.id)}
                      onChange={(e) => setSel((s) => (e.target.checked ? [...s, h] : s.filter((x) => x.id !== h.id)))}
                    />
                  )}
                </td>
                <td>
                  <button type="button" className="link-btn" onClick={() => setVehicleId(h.vehicleId)}>
                    <Vin vin={h.vin} />
                  </button>
                </td>
                <td className="mono small">{h.bl ?? '—'}</td>
                <td>
                  {[h.make, h.model].filter(Boolean).join(' ')} <StatusBadge status={h.vehicleStatus as RoroStatus} />
                  {h.vessel && <div className="muted small">{h.vessel}</div>}
                </td>
                <td>
                  <HoldTags holds={[h.type]} /> {t(`holdTypes.${h.type}`)}
                </td>
                <td>
                  {h.reason}
                  {h.source === 'system' && <span className="tag">{t('holds.auto')}</span>}
                </td>
                <td>
                  {dt(h.appliedAt)}
                  <div className="muted small">
                    {h.appliedBy ?? t('holds.system')}
                    {!h.releasedAt && ` · ${age(h.appliedAt)}`}
                  </div>
                </td>
                <td>
                  {h.releasedAt ? (
                    <>
                      <span className="badge badge--active">{t('holds.released')}</span>
                      <div className="muted small">
                        {dt(h.releasedAt)} · {h.releasedBy ?? '—'}
                        {h.docNumber ? ` · ${h.docType ?? ''} ${h.docNumber}` : ''}
                        {h.notes ? ` · ${h.notes}` : ''}
                      </div>
                    </>
                  ) : (
                    <span className="badge badge--blocked">{t('holds.active')}</span>
                  )}
                </td>
              </tr>
            ))}
            {panel.data && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('holds.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {pages > 1 && (
          <div className="roro-actions">
            <button type="button" className="btn btn-small" disabled={f.page <= 1} onClick={() => setF((x) => ({ ...x, page: x.page - 1 }))}>
              ‹
            </button>
            <span className="small">{t('yard.page', { page: f.page, pages })}</span>
            <button type="button" className="btn btn-small" disabled={f.page >= pages} onClick={() => setF((x) => ({ ...x, page: x.page + 1 }))}>
              ›
            </button>
          </div>
        )}
      </div>
      {panelOpen === 'apply' && (
        <Drawer title={t('holds.apply')} onClose={() => setPanelOpen(null)} closeLabel={tAll('common.close')}>
          <BulkApply facility={facility} types={canTypes} onDone={(r) => done('apply', r)} />
        </Drawer>
      )}
      {panelOpen === 'release' && (
        <Drawer title={t('holds.releaseN', { n: releasable.length })} onClose={() => setPanelOpen(null)} closeLabel={tAll('common.close')}>
          <BulkRelease facility={facility} holds={releasable} onDone={(r) => done('release', r)} />
        </Drawer>
      )}
      {vehicleId && (
        <VehicleDetail
          id={vehicleId}
          facility={facility}
          canEdit={me.permissions.includes('roro.edit')}
          canHold={canTypes.length > 0}
          permissions={me.permissions}
          onClose={() => setVehicleId(null)}
          onChanged={(msg) => (showToast(msg), void panel.reload())}
          onEdit={() => undefined}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

/** Aplicar: cola VINs, últimos dígitos ou BL/booking; confere a lista; escolhe o tipo e o motivo. */
function BulkApply({ facility, types, onDone }: { facility: RoroFacility; types: VehicleHoldType[]; onDone: (r: HoldBulkResult) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [text, setText] = useState('');
  const [found, setFound] = useState<HoldResolveResult | null>(null);
  const [type, setType] = useState<VehicleHoldType>(types[0]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const check = async () => {
    setBusy(true);
    err.clear();
    try {
      setFound(await apiRequest<HoldResolveResult>(locale, '/roro/holds/resolve', { method: 'POST', body: { facilityId: facility.id, text } }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const go = async () => {
    if (!found) return;
    setBusy(true);
    err.clear();
    try {
      onDone(await apiRequest<HoldBulkResult>(locale, '/roro/holds/bulk-apply', { method: 'POST', body: { facilityId: facility.id, vehicleIds: found.found.map((x) => x.id), holdType: type, reason } }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const already = found?.found.filter((x) => x.holds.includes(type)).length ?? 0;
  return (
    <div className="roro-panel card pad">
      <Field label={t('holds.list')} hint={t('holds.listHint')} wide>
        <textarea className="input mono" rows={6} value={text} onChange={(e) => (setText(e.target.value), setFound(null))} />
      </Field>
      <button type="button" className="btn" disabled={busy || !text.trim()} onClick={() => void check()}>
        {t('holds.check')}
      </button>
      {found && (
        <div className="roro-resolve">
          <p className="small">
            <b>{t('holds.foundN', { n: found.found.length })}</b>
            {found.notFound.length > 0 && <> · {t('holds.notFoundN', { n: found.notFound.length })}: <span className="mono">{found.notFound.join(', ')}</span></>}
          </p>
          <ul className="roro-resolve__list">
            {found.found.slice(0, 50).map((x) => (
              <li key={x.id}>
                <Vin vin={x.vin} /> · {[x.make, x.model].filter(Boolean).join(' ')} {x.bl && <span className="muted small mono">· {x.bl}</span>} <HoldTags holds={x.holds} />
              </li>
            ))}
            {found.found.length > 50 && <li className="muted small">{t('holds.more', { n: found.found.length - 50 })}</li>}
          </ul>
        </div>
      )}
      <div className="form-grid form-grid--flush">
        <Field label={t('holds.type')}>
          <select className="input" value={type} onChange={(e) => setType(e.target.value as VehicleHoldType)}>
            {types.map((h) => (
              <option key={h} value={h}>
                {t(`holdTypes.${h}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('holds.reason')} error={err.fields.reason} wide>
          <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!err.fields.reason} />
        </Field>
      </div>
      {already > 0 && <p className="small muted">{t('holds.alreadyN', { n: already })}</p>}
      {(err.general || err.fields.vehicleIds) && <div className="alert alert-error">{err.fields.vehicleIds ?? err.general}</div>}
      <button type="button" className="btn btn-primary" disabled={busy || !found?.found.length || reason.trim().length < 3} onClick={() => void go()}>
        {t('holds.applyN', { n: found?.found.length ?? 0 })}
      </button>
    </div>
  );
}

function BulkRelease({ facility, holds, onDone }: { facility: RoroFacility; holds: HoldRow[]; onDone: (r: HoldBulkResult) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [docType, setDocType] = useState('');
  const [docNumber, setDocNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const customs = holds.some((h) => h.type === 'customs');
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      onDone(
        await apiRequest<HoldBulkResult>(locale, '/roro/holds/bulk-release', {
          method: 'POST',
          body: { facilityId: facility.id, holdIds: holds.map((h) => h.id), docType: docType || null, docNumber: docNumber || null, notes: notes || null },
        }),
      );
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const byType = VEHICLE_HOLD_TYPES.map((x) => [x, holds.filter((h) => h.type === x).length] as const).filter(([, n]) => n);
  return (
    <div className="roro-panel card pad">
      <p className="small">
        {byType.map(([x, n]) => `${t(`holdTypes.${x}`)}: ${n}`).join(' · ')}
      </p>
      <p className="small muted">{customs ? t('release.customsHint') : t('holds.justifyHint')}</p>
      <div className="form-grid form-grid--flush form-grid--3">
        <Field label={t('release.docType')} error={err.fields.docType}>
          <select className="input" value={docType} onChange={(e) => setDocType(e.target.value)}>
            <option value="">—</option>
            {RELEASE_DOC_TYPES.map((x) => (
              <option key={x} value={x}>
                {x === 'other' ? t('release.other') : x}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('release.docNumber')} error={err.fields.docNumber}>
          <input className="input mono" maxLength={40} value={docNumber} onChange={(e) => setDocNumber(e.target.value)} aria-invalid={!!err.fields.docNumber} />
        </Field>
        <Field label={t('release.notes')} error={err.fields.notes}>
          <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} aria-invalid={!!err.fields.notes} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void go()}>
        {t('holds.releaseConfirm', { n: holds.length })}
      </button>
    </div>
  );
}

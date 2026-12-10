'use client';

import { useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  RORO_FLOWS,
  VEHICLE_HOLD_TYPES,
  holdPermission,
  type ManifestImportResult,
  type RoroFacility,
  type RoroManifest,
  type RoroManifestRow,
  type RoroVehicleRow,
  type ShortShippedRow,
} from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import VehicleDetail from './VehicleDetail';
import { Field, HoldTags, StatusBadge, Vin, useApiErrors } from './ui';

type Opt = { id: string; label: string };
type Options = { visits: Opt[]; owners: Opt[]; lines: Opt[]; ports: Opt[] };

export default function ManifestsScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [status, setStatus] = useState('');
  const list = useLoader<RoroManifestRow[]>(() => apiRequest(locale, `/roro/manifests?facilityId=${facility.id}&status=${status}`), [locale, facility.id, status]);
  const options = useLoader<Options>(() => apiRequest(locale, `/roro/options?facilityId=${facility.id}`), [locale, facility.id]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const can = me.permissions.includes('roro.manifest');
  const dt = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: 'short', timeStyle: 'short' }) : '—');

  if (openId)
    return (
      <>
        <ManifestView id={openId} facility={facility} me={me} onBack={() => (setOpenId(null), void list.reload())} onToast={showToast} />
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
      </>
    );

  return (
    <>
      <div className="ext-filters">
        <select className="input" aria-label={t('f.status')} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t('manifest.allStatuses')}</option>
          <option value="open">{t('manifest.statuses.open')}</option>
          <option value="closed">{t('manifest.statuses.closed')}</option>
        </select>
        <a className="btn" href={`/api/roro/manifests/template.csv`} download>
          {t('manifest.template')}
        </a>
        {can && (
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            {t('manifest.new')}
          </button>
        )}
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('manifest.reference')}</th>
              <th>{t('fields.vessel')}</th>
              <th>{t('fields.flow')}</th>
              <th>{t('fields.line')}</th>
              <th>{t('manifest.expectedAt')}</th>
              <th className="num">{t('manifest.total')}</th>
              <th className="num">{t('manifest.arrived')}</th>
              <th className="num">{t('manifest.advised')}</th>
              <th className="num">{t('manifest.shortShipped')}</th>
              <th>{t('col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.map((m) => (
              <tr key={m.id} className="row-link" onClick={() => setOpenId(m.id)}>
                <td className="mono">
                  <button type="button" className="link-btn" onClick={() => setOpenId(m.id)}>
                    {m.reference}
                  </button>
                </td>
                <td>{m.vessel}</td>
                <td>{t(`flows.${m.direction}`)}</td>
                <td>{m.line ?? '—'}</td>
                <td>{dt(m.expectedAt)}</td>
                <td className="num">{fmt.number(m.total)}</td>
                <td className="num">{fmt.number(m.arrived)}</td>
                <td className="num">{fmt.number(m.advised)}</td>
                <td className="num">{m.shortShipped ? <b className="text-warn">{fmt.number(m.shortShipped)}</b> : 0}</td>
                <td>
                  <span className={`badge ${m.status === 'open' ? 'badge--active' : 'badge--suspended'}`}>{t(`manifest.statuses.${m.status}`)}</span>
                </td>
              </tr>
            ))}
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={10} className="empty">
                  {t('manifest.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {creating && (
        <Drawer title={t('manifest.new')} onClose={() => setCreating(false)} closeLabel={tAll('common.close')}>
          <NewManifest
            facility={facility}
            options={options.data}
            onDone={(m) => {
              setCreating(false);
              showToast(t('manifest.toast.created', { ref: m.reference }));
              setOpenId(m.id);
            }}
            onCancel={() => setCreating(false)}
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

function NewManifest({ facility, options, onDone, onCancel }: { facility: RoroFacility; options: Options | null; onDone: (m: RoroManifest) => void; onCancel: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [f, setF] = useState({ vesselVisitId: '', direction: 'export', lineId: '', consigneeId: '', shipperId: '', freeDays: '', notes: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const save = async () => {
    setBusy(true);
    err.clear();
    try {
      onDone(await apiRequest<RoroManifest>(locale, '/roro/manifests', { method: 'POST', body: { ...f, facilityId: facility.id, freeDays: f.freeDays || null } }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const sel = (k: keyof typeof f, opts: Opt[] | undefined) => (
    <select className="input" value={f[k]} onChange={set(k)} aria-invalid={!!err.fields[k]}>
      <option value="">—</option>
      {opts?.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
  return (
    <div className="roro-form">
      <p className="small muted">{t('manifest.newHint')}</p>
      <div className="form-grid form-grid--flush">
        <Field label={t('fields.vessel')} error={err.fields.vesselVisitId} wide>
          {sel('vesselVisitId', options?.visits)}
        </Field>
        <Field label={t('fields.flow')} error={err.fields.direction}>
          <select className="input" value={f.direction} onChange={set('direction')}>
            {RORO_FLOWS.map((x) => (
              <option key={x} value={x}>
                {t(`flows.${x}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('fields.line')} error={err.fields.lineId} hint={t('manifest.lineHint')}>
          {sel('lineId', options?.lines)}
        </Field>
        <Field label={t('manifest.defaultConsignee')} error={err.fields.consigneeId}>
          {sel('consigneeId', options?.owners)}
        </Field>
        <Field label={t('manifest.defaultShipper')} error={err.fields.shipperId}>
          {sel('shipperId', options?.owners)}
        </Field>
        <Field label={t('fields.freeDays')} error={err.fields.freeDays}>
          <input className="input num" maxLength={3} value={f.freeDays} onChange={set('freeDays')} aria-invalid={!!err.fields.freeDays} />
        </Field>
        <Field label={t('manifest.notes')} wide>
          <input className="input" maxLength={500} value={f.notes} onChange={set('notes')} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !f.vesselVisitId} onClick={() => void save()}>
          {t('manifest.create')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

function ManifestView({ id, facility, me, onBack, onToast }: { id: string; facility: RoroFacility; me: RoroMe; onBack: () => void; onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const m = useLoader<RoroManifest>(() => apiRequest(locale, `/roro/manifests/${id}`), [locale, id]);
  const [page, setPage] = useState(1);
  const vehicles = useLoader<{ rows: RoroVehicleRow[]; total: number }>(
    () => apiRequest(locale, `/roro/vehicles?facilityId=${facility.id}&manifestId=${id}&page=${page}&pageSize=50`),
    [locale, id, page],
  );
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const can = me.permissions.includes('roro.manifest');
  const dt = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const refresh = () => (void m.reload(), void vehicles.reload());
  const x = m.data;

  const close = async () => {
    try {
      const r = await apiRequest<{ shortShipped: number }>(locale, `/roro/manifests/${id}/close`, { method: 'POST' });
      onToast(t('manifest.toast.closed', { n: r.shortShipped }));
      setClosing(false);
      refresh();
    } catch (e) {
      onToast(e instanceof ApiFailure ? e.error.message || tr(e.error.code) : tr('errors.generic'));
    }
  };
  const reopen = async () => {
    await apiRequest(locale, `/roro/manifests/${id}/reopen`, { method: 'POST' });
    onToast(t('manifest.toast.reopened'));
    refresh();
  };

  return (
    <div className="roro-manifest">
      <div className="roro-actions">
        <button type="button" className="btn" onClick={onBack}>
          ‹ {t('manifest.back')}
        </button>
      </div>
      {m.error && <div className="alert alert-error">{tr(m.error)}</div>}
      {x && (
        <>
          <div className="card pad">
            <div className="roro-node">
              <h2 className="mono">{x.reference}</h2>
              <span className={`badge ${x.status === 'open' ? 'badge--active' : 'badge--suspended'}`}>{t(`manifest.statuses.${x.status}`)}</span>
              <span className="muted">
                {x.vessel} · {t(`flows.${x.direction}`)} · {x.line ?? '—'}
              </span>
            </div>
            <dl className="facts roro-manifest__facts">
              <dt>{t('manifest.expectedAt')}</dt>
              <dd>{dt(x.expectedAt)}</dd>
              <dt>{t('fields.freeDays')}</dt>
              <dd>{x.freeDays ?? '—'}</dd>
              <dt>{t('manifest.defaultConsignee')}</dt>
              <dd>{x.consignee?.name ?? '—'}</dd>
              <dt>{t('manifest.defaultShipper')}</dt>
              <dd>{x.shipper?.name ?? '—'}</dd>
              <dt>{t('manifest.createdBy')}</dt>
              <dd>
                {dt(x.createdAt)} · {x.createdBy ?? t('sources.system')}
              </dd>
              {x.closedAt && (
                <>
                  <dt>{t('manifest.closedBy')}</dt>
                  <dd>
                    {dt(x.closedAt)} · {x.closedBy ?? t('sources.system')}
                  </dd>
                </>
              )}
              <dt>{t('fields.make')}</dt>
              <dd>{x.byMake.map((b) => `${b.make} ${b.n}`).join(' · ') || '—'}</dd>
              <dt>POD</dt>
              <dd className="mono">{x.byPod.map((b) => `${b.pod} ${b.n}`).join(' · ') || '—'}</dd>
            </dl>
            <div className="kpis roro-kpis roro-manifest__kpis">
              {(['total', 'arrived', 'advised', 'shortShipped', 'cancelled'] as const).map((k) => (
                <div key={k} className="card kpi">
                  <div className="muted small">{t(`manifest.${k}`)}</div>
                  <div className={`kpi__value${k === 'shortShipped' && x.shortShipped ? ' kpi__value--warn' : ''}`}>{fmt.number(x[k])}</div>
                </div>
              ))}
            </div>
            <div className="roro-actions">
              <a className="btn" href={`/api/roro/manifests/${id}/export.xlsx`} download>
                {t('manifest.excel')}
              </a>
              <a className="btn" href={`/api/roro/manifests/${id}/report.pdf`} target="_blank" rel="noreferrer">
                {t('manifest.report')}
              </a>
              {can && x.status === 'open' && (
                <button type="button" className="btn btn-danger" onClick={() => setClosing(true)}>
                  {t('manifest.close')}
                </button>
              )}
              {can && x.status === 'closed' && (
                <button type="button" className="btn" onClick={() => void reopen()}>
                  {t('manifest.reopen')}
                </button>
              )}
            </div>
            {closing && (
              <div className="card pad roro-panel">
                <p>{t('manifest.closeConfirm', { n: x.advised })}</p>
                <div className="roro-actions">
                  <button type="button" className="btn btn-danger-solid" onClick={() => void close()}>
                    {t('manifest.closeYes')}
                  </button>
                  <button type="button" className="btn" onClick={() => setClosing(false)}>
                    {t('cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
          {can && x.status === 'open' && <ImportCard id={id} onDone={(msg) => (onToast(msg), refresh())} onSimulated={() => void m.reload()} />}
          {x.shortShipped > 0 && <ShortShippedCard id={id} can={can} onDone={(msg) => (onToast(msg), refresh())} />}
          <h3 className="section-title">{t('manifest.vehiclesTitle', { n: vehicles.data?.total ?? 0 })}</h3>
          <div className="card table-wrap">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>VIN</th>
                  <th>{t('col.vehicle')}</th>
                  <th>{t('fields.blBooking')}</th>
                  <th>POD</th>
                  <th>{t('col.position')}</th>
                  <th>{t('col.status')}</th>
                </tr>
              </thead>
              <tbody>
                {vehicles.data?.rows.map((v) => (
                  <tr key={v.id} className="row-link" onClick={() => setVehicleId(v.id)}>
                    <td>
                      <button type="button" className="link-btn" onClick={() => setVehicleId(v.id)}>
                        <Vin vin={v.vin} />
                      </button>
                    </td>
                    <td>{[v.make, v.model].filter(Boolean).join(' ')}</td>
                    <td className="mono">{v.blBooking ?? '—'}</td>
                    <td className="mono">{v.pod ?? '—'}</td>
                    <td className="mono">{v.position ? v.position.split(' › ').pop() : '—'}</td>
                    <td>
                      <StatusBadge status={v.status} /> <HoldTags holds={v.holds} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(vehicles.data?.total ?? 0) > 50 && (
              <div className="pager">
                <span className="muted">{t('manifest.pageOf', { page, pages: Math.ceil((vehicles.data?.total ?? 0) / 50) })}</span>
                <div className="pager__buttons">
                  <button type="button" className="btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                    ‹
                  </button>
                  <button type="button" className="btn" disabled={page * 50 >= (vehicles.data?.total ?? 0)} onClick={() => setPage((p) => p + 1)}>
                    ›
                  </button>
                </div>
              </div>
            )}
          </div>
          <h3 className="section-title">{t('manifest.imports')}</h3>
          <ul className="roro-imports">
            {x.imports.map((i) => (
              <li key={i.id}>
                <span className="mono">{i.fileName}</span> · {dt(i.at)} · {i.by ?? t('sources.system')} ·{' '}
                {i.dryRun ? t('manifest.importDry', { total: i.total, errors: i.errors }) : t('manifest.importDone', { created: i.created, updated: i.updated, errors: i.errors })}
              </li>
            ))}
            {x.imports.length === 0 && <li className="muted">{t('manifest.noImports')}</li>}
          </ul>
        </>
      )}
      {vehicleId && (
        <VehicleDetail
          id={vehicleId}
          facility={facility}
          canEdit={me.permissions.includes('roro.edit')}
          canHold={VEHICLE_HOLD_TYPES.some((h) => me.permissions.includes(holdPermission(h)))}
          permissions={me.permissions}
          onClose={() => setVehicleId(null)}
          onChanged={(msg) => (onToast(msg), refresh())}
          onEdit={() => undefined}
        />
      )}
    </div>
  );
}

function ImportCard({ id, onDone, onSimulated }: { id: string; onDone: (m: string) => void; onSimulated: () => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ManifestImportResult | null>(null);
  const [onlyProblems, setOnlyProblems] = useState(true);
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const send = async (dryRun: boolean, skipErrors = false) => {
    if (!file) return;
    setBusy(true);
    err.clear();
    try {
      const form = new FormData();
      form.append('dryRun', dryRun ? '1' : '0');
      form.append('skipErrors', skipErrors ? '1' : '0');
      form.append('file', file);
      const r = await apiUpload<ManifestImportResult>(locale, `/roro/manifests/${id}/import`, form);
      if (dryRun || !r.applied) (setResult(r), onSimulated());
      else {
        setResult(null);
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
        onDone(t('manifest.toast.imported', { created: r.created, updated: r.updated }));
      }
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const lines = result?.lines.filter((l) => !onlyProblems || l.action === 'error' || l.warnings.length || l.action === 'update') ?? [];
  const ok = result ? result.created + result.updated : 0;
  return (
    <div className="card pad roro-import">
      <h3 className="ext-h3">{t('manifest.importTitle')}</h3>
      <p className="small muted">{t('manifest.importHint')}</p>
      <div className="roro-actions">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt,.xlsx"
          aria-label={t('manifest.file')}
          onChange={(e) => (setFile(e.target.files?.[0] ?? null), setResult(null), err.clear())}
        />
        <button type="button" className="btn btn-primary" disabled={!file || busy} onClick={() => void send(true)}>
          {t('manifest.simulate')}
        </button>
      </div>
      {err.fields.file && <div className="alert alert-error">{err.fields.file}</div>}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      {result && (
        <div className="roro-result">
          <div className="roro-result__summary">
            <span>{t('manifest.layout', { layout: result.layout, format: result.format.toUpperCase(), total: result.total })}</span>
            <span className="badge badge--active">{t('manifest.r.create', { n: result.created })}</span>
            <span className="badge badge--pending">{t('manifest.r.update', { n: result.updated })}</span>
            <span className="badge badge--suspended">{t('manifest.r.unchanged', { n: result.unchanged })}</span>
            <span className={`badge ${result.errors ? 'badge--blocked' : 'badge--suspended'}`}>{t('manifest.r.error', { n: result.errors })}</span>
          </div>
          {result.unknownColumns.length > 0 && <p className="small muted">{t('manifest.unknownColumns', { cols: result.unknownColumns.join(', ') })}</p>}
          {!result.dryRun && !result.applied && <div className="alert alert-warn">{t('manifest.notApplied')}</div>}
          <label className="check">
            <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> {t('manifest.onlyProblems')}
          </label>
          <div className="table-wrap roro-result__table">
            <table className="table table--compact">
              <thead>
                <tr>
                  <th className="num">{t('manifest.line')}</th>
                  <th>VIN</th>
                  <th>{t('manifest.action')}</th>
                  <th>{t('manifest.messages')}</th>
                </tr>
              </thead>
              <tbody>
                {lines.slice(0, 500).map((l) => (
                  <tr key={l.line} className={l.action === 'error' ? 'roro-line--error' : ''}>
                    <td className="num">{l.line}</td>
                    <td className="mono">{l.vin || '—'}</td>
                    <td>{t(`manifest.r.${l.action}Short`)}</td>
                    <td>
                      {l.errors.map((e, i) => (
                        <div key={i} className="text-bad small">
                          <b>{t.has(`manifest.cols.${e.field}`) ? t(`manifest.cols.${e.field}`) : e.field}:</b> {tr(e.code)}
                        </div>
                      ))}
                      {l.warnings.map((e, i) => (
                        <div key={`w${i}`} className="text-warn small">
                          <b>{t.has(`manifest.cols.${e.field}`) ? t(`manifest.cols.${e.field}`) : e.field}:</b> {tr(e.code)}
                        </div>
                      ))}
                      {l.action === 'update' && l.changes?.length ? (
                        <div className="small muted">{t('manifest.changes', { fields: l.changes.map((c) => (t.has(`fields.${c}`) ? t(`fields.${c}`) : c)).join(', ') })}</div>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {lines.length === 0 && (
                  <tr>
                    <td colSpan={4} className="empty">
                      {t('manifest.noProblems')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="roro-actions">
            {result.errors === 0 ? (
              <button type="button" className="btn btn-primary" disabled={busy || ok === 0} onClick={() => void send(false)}>
                {t('manifest.apply', { n: ok })}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={busy || ok === 0} onClick={() => void send(false, true)}>
                {t('manifest.applyValid', { n: ok, errors: result.errors })}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ShortShippedCard({ id, can, onDone }: { id: string; can: boolean; onDone: (m: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const list = useLoader<ShortShippedRow[]>(() => apiRequest(locale, `/roro/manifests/${id}/short-shipped`), [locale, id]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const toggle = (v: string) => setSel((s) => (s.has(v) ? (s.delete(v), new Set(s)) : new Set(s.add(v))));
  const act = async (action: 'late' | 'cancel') => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<{ done: number }>(locale, `/roro/manifests/${id}/short-shipped`, { method: 'POST', body: { vehicleIds: [...sel], action, reason: reason || null } });
      setSel(new Set());
      setReason('');
      void list.reload();
      onDone(t(action === 'late' ? 'manifest.toast.late' : 'manifest.toast.cancelled', { n: r.done }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const all = list.data ?? [];
  return (
    <div className="card pad roro-short">
      <h3 className="ext-h3">{t('manifest.shortTitle', { n: all.length })}</h3>
      <p className="small muted">{t('manifest.shortHint')}</p>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              {can && (
                <th>
                  <input
                    type="checkbox"
                    aria-label={t('manifest.selectAll')}
                    checked={all.length > 0 && sel.size === all.length}
                    onChange={(e) => setSel(e.target.checked ? new Set(all.map((v) => v.id)) : new Set())}
                  />
                </th>
              )}
              <th>VIN</th>
              <th>{t('col.vehicle')}</th>
              <th>{t('fields.blBooking')}</th>
              <th>POD</th>
              <th>{t('manifest.lateReceipt')}</th>
            </tr>
          </thead>
          <tbody>
            {all.map((v) => (
              <tr key={v.id}>
                {can && (
                  <td>
                    <input type="checkbox" aria-label={v.vin} checked={sel.has(v.id)} onChange={() => toggle(v.id)} />
                  </td>
                )}
                <td>
                  <Vin vin={v.vin} />
                </td>
                <td>{[v.make, v.model].filter(Boolean).join(' ')}</td>
                <td className="mono">{v.blBooking ?? '—'}</td>
                <td className="mono">{v.pod ?? '—'}</td>
                <td>{v.lateReceiptAt ? fmt.dateTime(new Date(v.lateReceiptAt), { dateStyle: 'short', timeStyle: 'short' }) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {can && (
        <div className="roro-actions">
          <button type="button" className="btn" disabled={!sel.size || busy} onClick={() => void act('late')}>
            {t('manifest.lateAction', { n: sel.size })}
          </button>
          <input className="input roro-short__reason" maxLength={300} placeholder={t('manifest.cancelReason')} aria-label={t('manifest.cancelReason')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className="btn btn-danger" disabled={!sel.size || reason.trim().length < 3 || busy} onClick={() => void act('cancel')}>
            {t('manifest.cancelAction', { n: sel.size })}
          </button>
        </div>
      )}
      {(err.fields.reason || err.fields.vehicleIds || err.general) && <div className="alert alert-error">{err.fields.reason ?? err.fields.vehicleIds ?? err.general}</div>}
    </div>
  );
}

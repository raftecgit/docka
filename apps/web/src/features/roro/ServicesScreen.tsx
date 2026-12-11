'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import {
  AUTH_CHANNELS,
  BMSB_METHODS,
  DEST_COMPLIANCE,
  EPC_SERVICES,
  SERVICE_KINDS,
  WASH_TYPES,
  type EpcService,
  type HoldResolveResult,
  type RoroFacility,
  type ServiceKind,
  type ServiceKpis,
  type ServiceOrder,
  type ServiceOrderRow,
} from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import { Field, Vin, useApiErrors } from './ui';

export const useDt = () => {
  const fmt = useFormatter();
  return (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
};
/** "faltam 3 d 4 h" / "venceu há 5 h" */
export function useLeft() {
  const t = useTranslations('roro');
  const now = useNow({ updateInterval: 60000 });
  return (x: string | null) => {
    if (!x) return '—';
    const h = Math.round((new Date(x).getTime() - now.getTime()) / 3600000);
    const a = Math.abs(h);
    const txt = a >= 48 ? t('services.days', { d: Math.floor(a / 24), h: a % 24 }) : t('services.hours', { h: a });
    return h >= 0 ? t('services.left', { time: txt }) : t('services.ago', { time: txt });
  };
}

export function StatusPill({ status }: { status: string }) {
  const t = useTranslations('roro');
  return <span className={`badge roro-svc roro-svc--${status}`}>{t(`services.statuses.${status}`)}</span>;
}

/** Ordens de serviço EPC/VPC, lavagem e BMSB: abertas pelo terminal pelo cliente, executadas na sequência. */
export default function ServicesScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const dt = useDt();
  const [toast, showToast] = useToast();
  const [f, setF] = useState({ kind: '', status: 'open', q: '' });
  const [q, setQ] = useState('');
  const qs = new URLSearchParams(Object.entries({ facilityId: facility.id, ...f }).filter(([, v]) => v !== '') as [string, string][]);
  const list = useLoader<ServiceOrderRow[]>(() => apiRequest(locale, `/roro/services?${qs}`), [locale, qs.toString()]);
  const kpis = useLoader<ServiceKpis>(() => apiRequest(locale, `/roro/services/kpis?facilityId=${facility.id}`), [locale, facility.id]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const reload = (msg?: string) => {
    if (msg) showToast(msg);
    void list.reload();
    void kpis.reload();
  };
  const k = kpis.data;
  return (
    <>
      {k && (
        <div className="kpis roro-kpis">
          {(
            [
              ['open', k.open, () => setF((x) => ({ ...x, status: 'open' }))],
              ['awaitingAuth', k.awaitingAuth, () => setF((x) => ({ ...x, status: 'awaiting_auth' }))],
              ['inProgress', k.inProgress, () => setF((x) => ({ ...x, status: 'in_progress' }))],
              ['doneToday', k.doneToday, () => setF((x) => ({ ...x, status: 'done' }))],
              ['bmsbAtRisk', k.bmsbAtRisk, null],
            ] as const
          ).map(([key, n, go]) => (
            <button key={key} type="button" className={`card kpi roro-kpi-btn${key === 'bmsbAtRisk' && n > 0 ? ' roro-kpi--alert' : ''}`} onClick={go ?? undefined} disabled={!go}>
              <div className="muted small">{t(`services.kpi.${key}`)}</div>
              <div className="kpi__value">{fmt.number(n)}</div>
            </button>
          ))}
        </div>
      )}
      <div className="ext-filters">
        <form
          className="inline-field"
          onSubmit={(e) => {
            e.preventDefault();
            setF((x) => ({ ...x, q: q.trim() }));
          }}
        >
          <input className="input mono" placeholder={t('services.search')} aria-label={t('services.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="submit" className="btn">
            {t('find.button')}
          </button>
        </form>
        <div className="roro-chips" role="radiogroup" aria-label={t('services.kind')}>
          {(['', ...SERVICE_KINDS] as const).map((x) => (
            <button key={x || 'all'} type="button" role="radio" aria-checked={f.kind === x} className={`roro-toggle${f.kind === x ? ' roro-toggle--on' : ''}`} onClick={() => setF((y) => ({ ...y, kind: x }))}>
              {x ? t(`services.kinds.${x}`) : t('services.allKinds')}
            </button>
          ))}
        </div>
        <label className="inline-field">
          <span>{t('services.status')}</span>
          <select className="input" value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))}>
            {['open', 'awaiting_auth', 'pending', 'in_progress', 'done', 'closed', 'all'].map((s) => (
              <option key={s} value={s}>
                {t(`services.filter.${s}`)}
              </option>
            ))}
          </select>
        </label>
        {me.permissions.includes('roro.services') && (
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            {t('services.new')}
          </button>
        )}
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>{t('services.number')}</th>
              <th>{t('services.kind')}</th>
              <th>VIN</th>
              <th>{t('services.client')}</th>
              <th>{t('services.progress')}</th>
              <th>{t('services.due')}</th>
              <th>{t('services.status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.map((r) => (
              <tr key={r.id} className="row-link" onClick={() => setOpen(r.id)}>
                <td>
                  <button type="button" className="link-btn mono" onClick={() => setOpen(r.id)}>
                    {r.number}
                  </button>
                </td>
                <td>
                  {t(`services.kinds.${r.kind}`)}
                  {r.washType && <div className="muted small">{t(`services.washTypes.${r.washType}`)}</div>}
                  {r.regulation && <div className="muted small">{t(`services.regulations.${r.regulation}`)}</div>}
                </td>
                <td>
                  <Vin vin={r.vin} />
                  <div className="muted small">{[r.make, r.model, r.pod].filter(Boolean).join(' · ')}</div>
                </td>
                <td>
                  {r.client ?? '—'}
                  {r.clientRef && <div className="muted small mono">{r.clientRef}</div>}
                </td>
                <td>
                  {t('services.stepsOf', { done: r.stepsDone, n: r.stepsTotal })}
                  {r.current && <div className="muted small">{t(`services.steps.${r.current}`)}</div>}
                </td>
                <td className="small">{dt(r.dueAt)}</td>
                <td>
                  <StatusPill status={r.status} />
                </td>
              </tr>
            ))}
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  {t('services.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {adding && (
        <Drawer title={t('services.new')} onClose={() => setAdding(false)} closeLabel={t('cancel')}>
          <NewOrderForm
            facility={facility}
            onDone={(o) => {
              setAdding(false);
              reload(t('services.toast.created', { number: o.number }));
              setOpen(o.id);
            }}
          />
        </Drawer>
      )}
      {open && <ServiceDrawer id={open} onClose={() => setOpen(null)} onChanged={(m) => reload(m)} />}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function NewOrderForm({ facility, vehicle, onDone }: { facility: RoroFacility; vehicle?: { id: string; vin: string }; onDone: (o: ServiceOrder) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const err = useApiErrors();
  const opts = useLoader<{ owners: { id: string; label: string }[] }>(() => apiRequest(locale, `/roro/options?facilityId=${facility.id}`), [locale, facility.id]);
  const [read, setRead] = useState('');
  const [found, setFound] = useState<HoldResolveResult | null>(null);
  const [v, setV] = useState<{ id: string; vin: string } | null>(vehicle ?? null);
  const [kind, setKind] = useState<ServiceKind>('epc');
  const [services, setServices] = useState<EpcService[]>([]);
  const [form, setForm] = useState({ clientCompanyId: '', clientRef: '', dueAt: '', notes: '', washType: 'car_wash', destCompliance: 'compliant', bmsbMethod: '' });
  const [busy, setBusy] = useState(false);
  const find = async () => {
    err.clear();
    try {
      const r = await apiRequest<HoldResolveResult>(locale, '/roro/holds/resolve', { method: 'POST', body: { facilityId: facility.id, text: read } });
      setFound(r);
      if (r.found.length === 1) setV({ id: r.found[0].id, vin: r.found[0].vin });
    } catch (e) {
      err.take(e);
    }
  };
  const save = async () => {
    setBusy(true);
    err.clear();
    try {
      const o = await apiRequest<ServiceOrder>(locale, '/roro/services', {
        method: 'POST',
        body: { facilityId: facility.id, vehicleId: v?.id ?? '', kind, services, ...form, dueAt: form.dueAt ? new Date(form.dueAt).toISOString() : '' },
      });
      onDone(o);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const up = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((x) => ({ ...x, [k]: e.target.value }));
  return (
    <div className="roro-form">
      {!vehicle && (
        <Field label={t('services.vehicle')} error={err.fields.vehicleId} wide>
          <div className="roro-actions">
            <input
              className="input mono"
              placeholder={t('services.vinPlaceholder')}
              aria-label={t('services.vinPlaceholder')}
              value={read}
              onChange={(e) => setRead(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void find())}
            />
            <button type="button" className="btn" onClick={() => void find()} disabled={read.trim().length < 4}>
              {t('find.button')}
            </button>
          </div>
        </Field>
      )}
      {found && !vehicle && (
        <div className="roro-actions">
          {found.found.map((x) => (
            <button key={x.id} type="button" className={`roro-toggle${v?.id === x.id ? ' roro-toggle--on' : ''}`} onClick={() => setV({ id: x.id, vin: x.vin })}>
              <span className="mono">{x.vin}</span> · {[x.make, x.model].filter(Boolean).join(' ')}
            </button>
          ))}
          {found.found.length === 0 && <span className="small muted">{t('services.notFound')}</span>}
        </div>
      )}
      {v && (
        <p className="small">
          {t('services.vehicle')}: <Vin vin={v.vin} />
        </p>
      )}
      <div className="roro-chips" role="radiogroup" aria-label={t('services.kind')}>
        {SERVICE_KINDS.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={kind === x} className={`roro-toggle${kind === x ? ' roro-toggle--on' : ''}`} onClick={() => setKind(x)}>
            {t(`services.kinds.${x}`)}
          </button>
        ))}
      </div>
      {kind === 'epc' && (
        <Field label={t('services.sequence')} error={err.fields.services} wide hint={t('services.sequenceHint')}>
          <div className="roro-seq">
            {EPC_SERVICES.map((s) => {
              const n = services.indexOf(s);
              return (
                <button
                  key={s}
                  type="button"
                  className={`roro-toggle${n >= 0 ? ' roro-toggle--on' : ''}`}
                  aria-pressed={n >= 0}
                  onClick={() => setServices((xs) => (n >= 0 ? xs.filter((x) => x !== s) : [...xs, s]))}
                >
                  {n >= 0 && <b className="roro-seq__n">{n + 1}</b>}
                  {t(`services.steps.${s}`)}
                </button>
              );
            })}
          </div>
        </Field>
      )}
      <div className="form-grid form-grid--flush">
        {kind === 'wash' && (
          <>
            <Field label={t('services.washType')} error={err.fields.washType}>
              <select className="input" value={form.washType} onChange={up('washType')}>
                {WASH_TYPES.map((w) => (
                  <option key={w} value={w}>
                    {t(`services.washTypes.${w}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('services.compliance')} hint={form.destCompliance === 'non_compliant' ? t('services.complianceHint') : undefined}>
              <select className="input" value={form.destCompliance} onChange={up('destCompliance')}>
                {DEST_COMPLIANCE.map((w) => (
                  <option key={w} value={w}>
                    {t(`services.compliances.${w}`)}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {kind === 'bmsb' && (
          <Field label={t('services.method')} hint={t('services.methodHint')}>
            <select className="input" value={form.bmsbMethod} onChange={up('bmsbMethod')}>
              <option value="">{t('services.methodAuto')}</option>
              {BMSB_METHODS.map((w) => (
                <option key={w} value={w}>
                  {t(`services.methods.${w}`)}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={t('services.client')} hint={t('services.clientHint')}>
          <select className="input" value={form.clientCompanyId} onChange={up('clientCompanyId')}>
            <option value="">{t('services.clientAuto')}</option>
            {opts.data?.owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('services.clientRef')}>
          <input className="input mono" maxLength={60} value={form.clientRef} onChange={up('clientRef')} />
        </Field>
        <Field label={t('services.due')} error={err.fields.dueAt}>
          <input className="input" type="datetime-local" value={form.dueAt} onChange={up('dueAt')} />
        </Field>
        <Field label={t('services.notes')} wide>
          <input className="input" maxLength={500} value={form.notes} onChange={up('notes')} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !v} onClick={() => void save()}>
          {t('services.open')}
        </button>
      </div>
    </div>
  );
}
export { NewOrderForm };

/** Detalhe da ordem: etapas na sequência, autorização do cliente, liberação fitossanitária, cancelamento. */
export function ServiceDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (msg: string) => void }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const dt = useDt();
  const left = useLeft();
  const d = useLoader<ServiceOrder>(() => apiRequest(locale, `/roro/services/${id}`), [locale, id]);
  const [o, setO] = useState<ServiceOrder | null>(null);
  const [panel, setPanel] = useState<null | 'auth' | 'cancel' | 'release'>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  useEffect(() => {
    if (d.data) setO(d.data);
  }, [d.data]);
  const act = async (path: string, body: unknown, msg: string) => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<ServiceOrder>(locale, `/roro/services/${id}/${path}`, { method: 'POST', body });
      setO(r);
      setPanel(null);
      setNote('');
      onChanged(msg);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  if (!o)
    return (
      <Drawer title="…" onClose={onClose} closeLabel={tAll('common.close')}>
        {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      </Drawer>
    );
  const cur = o.steps.find((s) => s.status !== 'done');
  return (
    <Drawer
      title={
        <>
          {o.number} · {t(`services.kinds.${o.kind}`)}
        </>
      }
      sub={`${o.vin} · ${[o.make, o.model].filter(Boolean).join(' ')}${o.client ? ` · ${o.client}` : ''}`}
      onClose={onClose}
      closeLabel={tAll('common.close')}
    >
      <div className="roro-svc-detail">
        <div className="roro-insp__status">
          <StatusPill status={o.status} />
          <span className="small muted">
            {[o.clientRef && `${t('services.clientRef')}: ${o.clientRef}`, o.dueAt && `${t('services.due')}: ${dt(o.dueAt)}`, o.position && `${t('fields.position')}: ${o.position.split(' › ').pop()}`, o.pod && `POD ${o.pod}`]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        {o.notes && <p className="small">{o.notes}</p>}
        {o.kind === 'wash' && (
          <div className="card pad roro-panel">
            <div className="small">
              {t(`services.washTypes.${o.washType}`)} · {t(`services.compliances.${o.destCompliance ?? 'unknown'}`)}
            </div>
            {o.authRequestedAt && (
              <div className="small muted">
                {t('services.authAsked', { date: dt(o.authRequestedAt), n: o.notified })}
                {o.authAt && ` · ${t(o.status === 'refused' ? 'services.authRefusedBy' : 'services.authBy', { name: o.authByName ?? '', channel: t(`services.channels.${o.authChannel}`), date: dt(o.authAt) })}`}
              </div>
            )}
          </div>
        )}
        {o.kind === 'bmsb' && (
          <div className={`card pad roro-panel roro-bmsb-box${o.validUntil && new Date(o.validUntil) < new Date() ? ' roro-bmsb-box--bad' : ''}`}>
            <div className="small">
              {t(`services.methods.${o.bmsbMethod}`)} · {t(`services.regulations.${o.regulation}`)}
              {o.vessel && ` · ${o.vessel}${o.etd ? ` · ETD ${dt(o.etd)}` : ''}`}
            </div>
            {o.treatedAt && (
              <div className="small">
                {t('services.treatedAt', { date: dt(o.treatedAt) })} · {t('services.validUntil', { date: dt(o.validUntil) })} <b>({left(o.validUntil)})</b>
              </div>
            )}
            {o.phytoReleasedAt && <div className="small">{t('services.phytoBy', { name: o.phytoReleasedBy ?? '', date: dt(o.phytoReleasedAt), cert: o.certificateNo ?? '' })}</div>}
            {o.status === 'done' && !o.phytoReleasedAt && <div className="small muted">{t('services.awaitingPhyto')}</div>}
            {o.waiverReason && <div className="small">{t('services.waivedBecause', { reason: o.waiverReason })}</div>}
          </div>
        )}
        {o.cancelReason && <div className="alert alert-info">{t('services.cancelledBecause', { reason: o.cancelReason })}</div>}

        {o.steps.length > 0 && (
          <ol className="roro-steps">
            {o.steps.map((s) => (
              <li key={s.id} className={`roro-steps__item roro-steps__item--${s.status}`}>
                <b>
                  {s.seq}. {t(`services.steps.${s.service}`)}
                </b>
                <span className={`badge roro-svc roro-svc--${s.status}`}>{t(`services.stepStatus.${s.status}`)}</span>
                <div className="muted small">
                  {[s.startedAt && t('services.startedAt', { date: dt(s.startedAt), name: s.startedBy ?? '' }), s.finishedAt && t('services.finishedAt', { date: dt(s.finishedAt), name: s.finishedBy ?? '' }), s.notes]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </li>
            ))}
          </ol>
        )}
        {(o.can.start || o.can.finish) && cur && (
          <div className="card pad roro-panel roro-review">
            <div className="small">{t(o.can.start ? 'services.nextStep' : 'services.runningStep', { step: t(`services.steps.${cur.service}`) })}</div>
            <div className="roro-actions">
              <input className="input" maxLength={300} placeholder={t('services.stepNote')} aria-label={t('services.stepNote')} value={note} onChange={(e) => setNote(e.target.value)} />
              {o.can.start && (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act('start', { notes: note || null }, t('services.toast.started', { step: t(`services.steps.${cur.service}`) }))}>
                  {t('services.start')}
                </button>
              )}
              {o.can.finish && (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act('finish', { notes: note || null }, t('services.toast.finished', { step: t(`services.steps.${cur.service}`) }))}>
                  {t('services.finish')}
                </button>
              )}
            </div>
          </div>
        )}
        <div className="roro-actions">
          {o.can.authorize && (
            <button type="button" className="btn btn-primary" onClick={() => setPanel(panel === 'auth' ? null : 'auth')}>
              {t('services.registerAuth')}
            </button>
          )}
          {o.can.release && (
            <button type="button" className="btn btn-primary" onClick={() => setPanel(panel === 'release' ? null : 'release')}>
              {t('services.release')}
            </button>
          )}
          {o.can.cancel && (
            <button type="button" className="btn" onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')}>
              {t('services.cancel')}
            </button>
          )}
        </div>
        {panel === 'auth' && <AuthForm busy={busy} err={err} onSave={(b) => void act('authorize', b, t(b.approved ? 'services.toast.authorized' : 'services.toast.refused'))} />}
        {panel === 'release' && <ReleaseForm busy={busy} err={err} onSave={(b) => void act('release', b, t('services.toast.released'))} />}
        {panel === 'cancel' && (
          <div className="card pad roro-panel">
            <Field label={t('services.cancelReason')} error={err.fields.reason}>
              <input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void act('cancel', { reason: note }, t('services.toast.cancelled'))}>
              {t('services.cancel')}
            </button>
          </div>
        )}
        {err.general && <div className="alert alert-error">{err.general}</div>}
      </div>
    </Drawer>
  );
}

function AuthForm({ busy, err, onSave }: { busy: boolean; err: ReturnType<typeof useApiErrors>; onSave: (b: { approved: boolean; byName: string; channel: string; notes: string | null }) => void }) {
  const t = useTranslations('roro');
  const [f, setF] = useState({ byName: '', channel: 'email', notes: '' });
  const body = (approved: boolean) => ({ approved, byName: f.byName, channel: f.channel, notes: f.notes || null });
  return (
    <div className="card pad roro-panel">
      <div className="form-grid form-grid--flush">
        <Field label={t('services.authName')} error={err.fields.byName}>
          <input className="input" maxLength={80} value={f.byName} onChange={(e) => setF((x) => ({ ...x, byName: e.target.value }))} />
        </Field>
        <Field label={t('services.authChannel')}>
          <select className="input" value={f.channel} onChange={(e) => setF((x) => ({ ...x, channel: e.target.value }))}>
            {AUTH_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {t(`services.channels.${c}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('services.notes')} wide>
          <input className="input" maxLength={300} value={f.notes} onChange={(e) => setF((x) => ({ ...x, notes: e.target.value }))} />
        </Field>
      </div>
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onSave(body(true))}>
          {t('services.authApprove')}
        </button>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={() => onSave(body(false))}>
          {t('services.authRefuse')}
        </button>
      </div>
    </div>
  );
}

function ReleaseForm({ busy, err, onSave }: { busy: boolean; err: ReturnType<typeof useApiErrors>; onSave: (b: { certificateNo: string; notes: string | null }) => void }) {
  const t = useTranslations('roro');
  const [cert, setCert] = useState('');
  const [notes, setNotes] = useState('');
  return (
    <div className="card pad roro-panel">
      <div className="form-grid form-grid--flush">
        <Field label={t('services.certificate')} error={err.fields.certificateNo}>
          <input className="input mono" maxLength={40} value={cert} onChange={(e) => setCert(e.target.value.toUpperCase())} />
        </Field>
        <Field label={t('services.notes')}>
          <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onSave({ certificateNo: cert, notes: notes || null })}>
        {t('services.releaseConfirm')}
      </button>
    </div>
  );
}

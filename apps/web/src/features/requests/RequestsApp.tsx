'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  REQUEST_GROUPS,
  REQUEST_TYPE_CODES,
  requestSpec,
  type RequestStatus,
  type RequestType,
  type ServiceRequest,
} from '@docka/shared';
import { ApiFailure, apiRequest, apiUpload } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer, Field } from '@/features/sav/ui';
import { NewRequest, RequestFields, payloadOf, useShowValue, valuesFrom, type RequestOptions } from './RequestForm';

const STATUS_CLASS: Record<RequestStatus, string> = {
  submitted: 'badge--pending',
  needs_info: 'badge--warn',
  accepted: 'badge--info',
  done: 'badge--active',
  refused: 'badge--suspended',
  cancelled: 'badge--suspended',
};
const FILTERS = ['open', 'submitted', 'needs_info', 'accepted', 'done', 'refused', 'cancelled', 'all'] as const;

export function ReqStatus({ s }: { s: RequestStatus }) {
  const t = useTranslations('requests');
  return <span className={`badge ${STATUS_CLASS[s]}`}>{t(`status.${s}`)}</span>;
}

/** Solicitações: quem pede vê "Minhas solicitações"; a equipe do terminal vê a fila de atendimento. */
export default function RequestsApp({ me, openId }: { me: { permissions: string[]; facilityId: string | null }; openId: string | null }) {
  const staff = me.permissions.includes('requests.handle');
  return staff ? <Queue openId={openId} /> : <Mine facilityId={me.facilityId ?? ''} openId={openId} />;
}

function Table({ rows, onOpen, staff }: { rows: ServiceRequest[] | undefined; onOpen: (r: ServiceRequest) => void; staff?: boolean }) {
  const t = useTranslations('requests');
  const fmt = useFormatter();
  return (
    <div className="card table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{t('ui.number')}</th>
            <th>{t('ui.type')}</th>
            <th>{t('ui.key')}</th>
            {staff && <th>{t('ui.requester')}</th>}
            <th>{t('ui.createdAt')}</th>
            <th>{t('ui.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows?.map((r) => (
            <tr key={r.id} className="ext-row--click" onClick={() => onOpen(r)}>
              <td>
                <b className="mono">{r.number}</b>
              </td>
              <td>{t(`types.${r.type}`)}</td>
              <td className="mono small">{r.key ?? '—'}</td>
              {staff && (
                <td>
                  {r.requester.name}
                  {r.client && <div className="small muted">{t('ui.onBehalf', { name: r.client.name })}</div>}
                </td>
              )}
              <td className="small">{fmt.dateTime(new Date(r.createdAt), { dateStyle: 'short', timeStyle: 'short' })}</td>
              <td>
                <ReqStatus s={r.status} />
                {r.scheduledFor && r.status === 'accepted' && (
                  <div className="small muted">
                    {t('ui.scheduledFor')} {fmt.dateTime(new Date(r.scheduledFor), { dateStyle: 'short', timeStyle: 'short' })}
                  </div>
                )}
              </td>
            </tr>
          ))}
          {rows?.length === 0 && (
            <tr>
              <td colSpan={staff ? 6 : 5} className="empty">
                {t('ui.empty')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function Filters({ status, setStatus, type, setType, q, setQ, counts }: {
  status: string;
  setStatus: (s: (typeof FILTERS)[number]) => void;
  type: string;
  setType: (s: string) => void;
  q: string;
  setQ: (s: string) => void;
  counts?: Record<string, number>;
}) {
  const t = useTranslations('requests');
  return (
    <div className="ext-filters">
      <input className="input ext-filters__q" type="search" placeholder={t('ui.search')} aria-label={t('ui.search')} value={q} onChange={(e) => setQ(e.target.value)} />
      <select className="input" aria-label={t('ui.type')} value={type} onChange={(e) => setType(e.target.value)}>
        <option value="">{t('ui.allTypes')}</option>
        {REQUEST_TYPE_CODES.map((c) => (
          <option key={c} value={c}>
            {t(`types.${c}`)}
            {counts?.[c] ? ` (${counts[c]})` : ''}
          </option>
        ))}
      </select>
      <select className="input" aria-label={t('ui.status')} value={status} onChange={(e) => setStatus(e.target.value as (typeof FILTERS)[number])}>
        {FILTERS.map((s) => (
          <option key={s} value={s}>
            {s === 'open' || s === 'all' ? t(`filter.${s}`) : t(`status.${s}`)}
          </option>
        ))}
      </select>
    </div>
  );
}

function Mine({ facilityId, openId }: { facilityId: string; openId: string | null }) {
  const t = useTranslations('requests');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const [toast, showToast] = useToast();
  const [status, setStatus] = useState<(typeof FILTERS)[number]>('open');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const options = useLoader<RequestOptions>(() => apiRequest(locale, '/requests/options'), [locale]);
  const list = useLoader<{ total: number; items: ServiceRequest[] }>(
    () => apiRequest(locale, `/requests?status=${status}&type=${type}&q=${encodeURIComponent(dq)}`),
    [locale, status, type, dq],
  );
  const [creating, setCreating] = useState<RequestType | null>(null);
  const [open, setOpen] = useState<string | null>(openId);

  return (
    <div className="req-layout">
      <section>
        <h2 className="ext-h3">{t('ui.pickType')}</h2>
        {options.data?.types.length === 0 && <p className="muted">{t('ui.noTypes')}</p>}
        {REQUEST_GROUPS.map((g) => {
          const types = options.data?.types.filter((x) => requestSpec(x)?.group === g) ?? [];
          if (!types.length) return null;
          return (
            <div key={g} className="req-group">
              <h3 className="small muted">{t(`groups.${g}`)}</h3>
              <div className="req-cards">
                {types.map((x) => (
                  <button key={x} type="button" className="req-card" onClick={() => setCreating(x)}>
                    <b>{t(`types.${x}`)}</b>
                    <span className="small muted">{t(`typeHints.${x}`)}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </section>
      <section>
        <h2 className="ext-h3">{t('ui.mine')}</h2>
        <p className="small muted">{t('ui.mineHint')}</p>
        <Filters status={status} setStatus={setStatus} type={type} setType={setType} q={q} setQ={setQ} />
        {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
        <Table rows={list.data?.items} onOpen={(r) => setOpen(r.id)} />
      </section>
      {creating && (
        <Drawer title={t(`types.${creating}`)} sub={t('ui.new')} onClose={() => setCreating(null)} closeLabel={tAll('common.close')}>
          <NewRequest
            type={creating}
            facilityId={facilityId}
            options={options.data ?? null}
            onSaved={(r) => {
              setCreating(null);
              showToast(t('ui.sent', { number: r.number }));
              setOpen(r.id);
              void list.reload();
            }}
          />
        </Drawer>
      )}
      {open && <Detail id={open} options={options.data ?? null} onClose={() => setOpen(null)} onChanged={() => void list.reload()} />}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function Queue({ openId }: { openId: string | null }) {
  const t = useTranslations('requests');
  const tr = useTr();
  const locale = useLocale();
  const [status, setStatus] = useState<(typeof FILTERS)[number]>('open');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const list = useLoader<{ total: number; items: ServiceRequest[]; waiting: Record<string, number> }>(
    () => apiRequest(locale, `/requests/queue/list?status=${status}&type=${type}&q=${encodeURIComponent(dq)}`),
    [locale, status, type, dq],
  );
  const [open, setOpen] = useState<string | null>(openId);
  const waiting = Object.values(list.data?.waiting ?? {}).reduce((a, b) => a + b, 0);
  return (
    <>
      <h2 className="ext-h3">
        {t('ui.queue')} {waiting > 0 && <span className="badge badge--pending">{t('ui.waiting', { n: waiting })}</span>}
      </h2>
      <p className="small muted">{t('ui.queueHint')}</p>
      <Filters status={status} setStatus={setStatus} type={type} setType={setType} q={q} setQ={setQ} counts={list.data?.waiting} />
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <Table rows={list.data?.items} onOpen={(r) => setOpen(r.id)} staff />
      <p className="small muted">{t('ui.integrationNote')}</p>
      {open && <Detail id={open} staff options={null} onClose={() => setOpen(null)} onChanged={() => void list.reload()} />}
    </>
  );
}

/** Detalhe: dados do pedido, termo, anexos, histórico e as ações de cada lado. */
function Detail({ id, staff, options, onClose, onChanged }: { id: string; staff?: boolean; options: RequestOptions | null; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations('requests');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const base = staff ? `/requests/queue/${id}` : `/requests/${id}`;
  const r = useLoader<ServiceRequest>(() => apiRequest(locale, base), [locale, base]);
  const show = useShowValue(options ?? (r.data ? { visits: r.data.vessel ? [{ id: r.data.vessel.id, label: r.data.vessel.label }] : [], lines: [] } : null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, showToast] = useToast();
  const [notes, setNotes] = useState('');
  const [when, setWhen] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [fixing, setFixing] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    setNotes('');
    setFixing(null);
  }, [id]);

  const run = async (fn: () => Promise<ServiceRequest>, msg?: (x: ServiceRequest) => string) => {
    setBusy(true);
    setError(null);
    setFields({});
    try {
      const x = await fn();
      r.setData(x);
      setNotes('');
      setFixing(null);
      if (msg) showToast(msg(x));
      onChanged();
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };
  const x = r.data;
  const spec = x ? requestSpec(x.type) : null;
  const open = x && ['submitted', 'needs_info', 'accepted'].includes(x.status);
  const decide = (action: 'accept' | 'ask_info' | 'refuse' | 'done') =>
    run(
      () => apiRequest(locale, `${base}/decide`, { method: 'POST', body: { action, notes: notes.trim() || null, scheduledFor: when ? new Date(when).toISOString() : null } }),
      (y) => t('ui.decided', { number: y.number, status: t(`status.${y.status}`) }),
    );
  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    const form = new FormData();
    for (const f of Array.from(files).slice(0, 5)) form.append('file', f, f.name);
    void run(() => apiUpload(locale, `${base}/files`, form));
  };

  return (
    <Drawer title={x ? `${x.number} · ${t(`types.${x.type}`)}` : '…'} sub={x ? `${x.requester.name}${x.client ? ` · ${t('ui.onBehalf', { name: x.client.name })}` : ''}` : undefined} onClose={onClose} closeLabel={tAll('common.close')}>
      {r.error && <div className="alert alert-error">{tr(r.error)}</div>}
      {x && spec && (
        <>
          <div className="sav-status-line">
            <ReqStatus s={x.status} />
            {x.scheduledFor && (
              <span className="small">
                {t('ui.scheduledFor')} <b>{fmt.dateTime(new Date(x.scheduledFor), { dateStyle: 'medium', timeStyle: 'short' })}</b>
              </span>
            )}
          </div>
          {x.lastNotes && <div className={`alert ${x.status === 'refused' || x.status === 'needs_info' ? 'alert-error' : 'alert-info'}`}>{x.lastNotes}</div>}
          {error && <div className="alert alert-error">{error}</div>}
          <dl className="facts small">
            <dt>{t('ui.requester')}</dt>
            <dd>
              {x.requester.name} {x.requester.cnpj && <span className="mono">· {x.requester.cnpj}</span>}
              <div className="muted">{[x.requester.user, x.requester.email, x.requester.phone].filter(Boolean).join(' · ')}</div>
            </dd>
            {spec.fields.map((f) => {
              const v = show(f, x.data[f.name]);
              return v ? (
                <div key={f.name} className="facts__row">
                  <dt>{t(`f.${f.name}`)}</dt>
                  <dd className={['container', 'containers', 'doc', 'rows'].includes(f.kind) ? 'mono pre' : undefined}>{v}</dd>
                </div>
              ) : null;
            })}
            {x.notes && (
              <>
                <dt>{t('ui.notes')}</dt>
                <dd>{x.notes}</dd>
              </>
            )}
            {x.termAcceptedAt && (
              <>
                <dt>{t('terms.accept')}</dt>
                <dd>{t('ui.termAccepted', { when: fmt.dateTime(new Date(x.termAcceptedAt), { dateStyle: 'short', timeStyle: 'short' }) })}</dd>
              </>
            )}
          </dl>

          <h3 className="ext-h3">{t('ui.files')}</h3>
          <ul className="req-files">
            {x.files?.map((f) => (
              <li key={f.id}>
                <a href={`/api${base}/files/${f.id}`} target="_blank" rel="noreferrer">
                  {f.fileName}
                </a>{' '}
                <span className="small muted">
                  {Math.ceil(f.sizeBytes / 1024)} KB · {f.byTerminal ? t('ui.terminal') : x.requester.name}
                </span>
              </li>
            ))}
            {!x.files?.length && <li className="muted small">—</li>}
          </ul>
          {open && (
            <label className="btn btn-small req-upload">
              {t('ui.addFiles')}
              <input type="file" multiple hidden accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => upload(e.target.files)} />
            </label>
          )}

          {staff && open && (
            <div className="card pad req-actions">
              <h3 className="ext-h3">{t('ui.decide')}</h3>
              <div className="form-grid">
                {spec.scheduled && x.status !== 'accepted' && (
                  <Field label={`${t('ui.scheduledFor')} *`} error={fields.scheduledFor}>
                    <input className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
                  </Field>
                )}
                <Field label={t('ui.decisionNotes')} error={fields.notes} wide hint={t('ui.decisionHint')}>
                  <textarea className="input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </Field>
              </div>
              <div className="ext-filters__actions">
                {x.status !== 'needs_info' && (
                  <button type="button" className="btn" disabled={busy} onClick={() => void decide('ask_info')}>
                    {t('ui.askInfo')}
                  </button>
                )}
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void decide('refuse')}>
                  {t('ui.refuse')}
                </button>
                {x.status !== 'accepted' && (
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide('accept')}>
                    {t('ui.accept')}
                  </button>
                )}
                {x.status !== 'needs_info' && (
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide('done')}>
                    {t('ui.done')}
                  </button>
                )}
              </div>
            </div>
          )}

          {!staff && open && (
            <div className="card pad req-actions">
              <h3 className="ext-h3">{x.status === 'needs_info' ? t('ui.fixAndResend') : t('ui.reply')}</h3>
              {x.status === 'needs_info' && (
                <>
                  <p className="small muted">{t('ui.fixHint')}</p>
                  {!fixing ? (
                    <button type="button" className="btn btn-small" onClick={() => setFixing(valuesFrom(x.type, x.data))}>
                      {t('ui.fixAndResend')}
                    </button>
                  ) : (
                    <RequestFields type={x.type} values={fixing} setValues={(fn) => setFixing((v) => fn(v ?? {}))} fields={fields} options={options} />
                  )}
                </>
              )}
              <Field label={t('ui.reply')} error={fields.notes} wide hint={t('ui.replyHint')}>
                <textarea className="input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
              <div className="ext-filters__actions">
                {['submitted', 'needs_info'].includes(x.status) && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(t('ui.confirmCancel', { number: x.number }))) void run(() => apiRequest(locale, `${base}/cancel`, { method: 'POST', body: {} }));
                    }}
                  >
                    {t('ui.cancel')}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => apiRequest(locale, `${base}/reply`, { method: 'POST', body: { notes: notes.trim(), data: fixing ? payloadOf(x.type, fixing) : undefined } }),
                      () => t('ui.replied'),
                    )
                  }
                >
                  {fixing ? t('ui.fixAndResend') : t('ui.reply')}
                </button>
              </div>
            </div>
          )}

          <h3 className="ext-h3">{t('ui.history')}</h3>
          <ol className="req-timeline">
            {x.events?.map((e) => (
              <li key={e.id} className={e.byTerminal ? 'req-timeline__terminal' : undefined}>
                <span className="small muted">{fmt.dateTime(new Date(e.at), { dateStyle: 'short', timeStyle: 'short' })}</span>{' '}
                <b>{t(`actions.${e.action}`)}</b>
                <span className="small muted"> · {e.byTerminal ? t('ui.terminal') : e.by ?? x.requester.name}</span>
                {e.notes && <div className="small">{e.notes}</div>}
              </li>
            ))}
          </ol>
        </>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </Drawer>
  );
}

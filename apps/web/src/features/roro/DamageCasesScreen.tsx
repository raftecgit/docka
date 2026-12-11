'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { CASE_STATUSES, type CaseStatus, type DamageCase, type FoundVehicle, type RoroFacility } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import FindVehicle, { FoundCard } from './FindVehicle';
import { useCodes } from './surveyUi';
import { Field, Vin, useApiErrors } from './ui';

const BADGE: Record<CaseStatus, string> = { open: 'badge--pending', in_repair: 'badge--warn', closed: 'badge--suspended' };

/** Casos de avaria: do registro na vistoria ao reparo (peças) e à liberação do veículo. */
export default function DamageCasesScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const canRepair = me.permissions.includes('roro.repair');
  const [status, setStatus] = useState('active');
  const list = useLoader<DamageCase[]>(() => apiRequest(locale, `/roro/damage-cases?facilityId=${facility.id}&status=${status}`), [locale, facility.id, status]);
  const [open, setOpen] = useState<DamageCase | null>(null);
  const [adding, setAdding] = useState(false);
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  return (
    <>
      <div className="ext-filters">
        <div className="roro-chips" role="radiogroup" aria-label={t('cases.status')}>
          {(['active', ...CASE_STATUSES, 'all'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={status === s} className={`roro-toggle${status === s ? ' roro-toggle--on' : ''}`} onClick={() => setStatus(s)}>
              {t(`cases.filters.${s}`)}
            </button>
          ))}
        </div>
        {canRepair && (
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            {t('cases.new')}
          </button>
        )}
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>{t('cases.number')}</th>
              <th>VIN</th>
              <th>{t('col.vehicle')}</th>
              <th>{t('cases.description')}</th>
              <th className="num">{t('survey.damagesCol')}</th>
              <th>{t('cases.openedAt')}</th>
              <th>{t('cases.status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.map((c) => (
              <tr key={c.id} className="row-link" onClick={() => setOpen(c)}>
                <td>
                  <button type="button" className="link-btn mono" onClick={() => setOpen(c)}>
                    {c.number}
                  </button>
                </td>
                <td>
                  <Vin vin={c.vin} />
                </td>
                <td>
                  {[c.make, c.model].filter(Boolean).join(' ')}
                  <div className="muted small mono">{c.position?.split(' › ').pop() ?? ''}</div>
                </td>
                <td>{c.description}</td>
                <td className="num">{c.damages.length}</td>
                <td>{dt(c.openedAt)}</td>
                <td>
                  <span className={`badge ${BADGE[c.status]}`}>{t(`cases.statuses.${c.status}`)}</span>
                  {c.damageHold && <span className="roro-hold roro-hold--damage" title={t('holdTypes.damage')}>{t('holdShort.damage')}</span>}
                </td>
              </tr>
            ))}
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  {t('cases.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {adding && (
        <Drawer title={t('cases.new')} onClose={() => setAdding(false)} closeLabel={tAll('common.close')}>
          <NewCase facility={facility} onDone={(c) => (setAdding(false), showToast(t('toast.caseOpened', { number: c.number })), void list.reload(), setOpen(c))} />
        </Drawer>
      )}
      {open && (
        <CaseDrawer
          c={open}
          canRepair={canRepair}
          canRelease={me.permissions.includes('roro.hold.damage')}
          onClose={() => setOpen(null)}
          onSaved={(c, msg) => (setOpen(c), showToast(msg), void list.reload())}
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

function NewCase({ facility, onDone }: { facility: RoroFacility; onDone: (c: DamageCase) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [v, setV] = useState<FoundVehicle | null>(null);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  if (!v) return <FindVehicle facility={facility} onPick={setV} />;
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      onDone(await apiRequest<DamageCase>(locale, '/roro/damage-cases', { method: 'POST', body: { vehicleId: v.id, description } }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="roro-move">
      <FoundCard v={v} onClear={() => setV(null)} />
      <div className="card pad roro-panel">
        <Field label={t('cases.description')} error={err.fields.description} wide>
          <input className="input" maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <p className="small muted">{t('cases.fromInspectionHint')}</p>
        {err.general && <div className="alert alert-error">{err.general}</div>}
        <button type="button" className="btn btn-primary" disabled={busy || description.trim().length < 3} onClick={() => void go()}>
          {t('cases.open')}
        </button>
      </div>
    </div>
  );
}

function CaseDrawer({ c, canRepair, canRelease, onClose, onSaved }: { c: DamageCase; canRepair: boolean; canRelease: boolean; onClose: () => void; onSaved: (c: DamageCase, m: string) => void }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const codes = useCodes();
  const [repair, setRepair] = useState(c.repair ?? '');
  const [parts, setParts] = useState(c.parts.map((p) => ({ code: p.code ?? '', description: p.description, qty: String(p.qty) })));
  const [release, setRelease] = useState(c.damageHold && canRelease);
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const ro = !canRepair || c.status === 'closed';
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const save = async (status?: CaseStatus) => {
    setBusy(true);
    err.clear();
    try {
      const body: Record<string, unknown> = {
        repair: repair || null,
        parts: parts.filter((p) => p.description.trim()).map((p) => ({ code: p.code || null, description: p.description, qty: p.qty || 1 })),
      };
      if (status) body.status = status;
      if (status === 'closed') body.releaseHold = release;
      const r = await apiRequest<DamageCase>(locale, `/roro/damage-cases/${c.id}`, { method: 'PATCH', body });
      onSaved(r, status ? t('toast.caseStatus', { number: r.number, status: t(`cases.statuses.${status}`) }) : t('toast.caseSaved', { number: r.number }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer title={c.number} sub={`${c.vin} · ${[c.make, c.model].filter(Boolean).join(' ')}`} onClose={onClose} closeLabel={tAll('common.close')}>
      <div className="roro-detail">
        <div className="roro-detail__status">
          <span className={`badge ${BADGE[c.status]}`}>{t(`cases.statuses.${c.status}`)}</span>
          {c.damageHold && <span className="badge badge--blocked">{t('cases.vehicleHeld')}</span>}
          {c.releasedHold && <span className="badge badge--active">{t('cases.holdReleased')}</span>}
        </div>
        <dl className="facts">
          <dt>{t('cases.description')}</dt>
          <dd>{c.description}</dd>
          <dt>{t('cases.openedAt')}</dt>
          <dd>
            {dt(c.openedAt)} · {c.openedBy ?? '—'}
          </dd>
          {c.repairStartedAt && (
            <>
              <dt>{t('cases.repairStartedAt')}</dt>
              <dd>{dt(c.repairStartedAt)}</dd>
            </>
          )}
          {c.closedAt && (
            <>
              <dt>{t('cases.closedAt')}</dt>
              <dd>
                {dt(c.closedAt)} · {c.closedBy ?? '—'}
              </dd>
            </>
          )}
        </dl>
        <section>
          <h3 className="section-title">{t('survey.damagesN', { n: c.damages.length })}</h3>
          <ul className="roro-trouble-list">
            {c.damages.map((d) => (
              <li key={d.id}>
                {codes.label('area', d.areaCode)} · {codes.label('type', d.typeCode)} · {codes.label('severity', d.severityCode)} <span className="muted small">({d.inspection})</span>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3 className="section-title">{t('cases.repair')}</h3>
          <Field label={t('cases.repairText')} error={err.fields.repair} wide>
            <textarea className="input" rows={3} maxLength={1000} disabled={ro} value={repair} onChange={(e) => setRepair(e.target.value)} />
          </Field>
          <h3 className="section-title">{t('cases.parts')}</h3>
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('cases.partCode')}</th>
                <th>{t('cases.partDescription')}</th>
                <th className="num">{t('cases.partQty')}</th>
                {!ro && <th />}
              </tr>
            </thead>
            <tbody>
              {parts.map((p, n) => (
                <tr key={n}>
                  <td>
                    <input className="input mono" maxLength={30} disabled={ro} aria-label={t('cases.partCode')} value={p.code} onChange={(e) => setParts((x) => x.map((y, k) => (k === n ? { ...y, code: e.target.value } : y)))} />
                  </td>
                  <td>
                    <input className="input" maxLength={120} disabled={ro} aria-label={t('cases.partDescription')} value={p.description} onChange={(e) => setParts((x) => x.map((y, k) => (k === n ? { ...y, description: e.target.value } : y)))} />
                  </td>
                  <td className="num">
                    <input className="input num" maxLength={5} disabled={ro} aria-label={t('cases.partQty')} value={p.qty} onChange={(e) => setParts((x) => x.map((y, k) => (k === n ? { ...y, qty: e.target.value.replace(/[^\d,.]/g, '') } : y)))} />
                  </td>
                  {!ro && (
                    <td>
                      <button type="button" className="btn btn-small" onClick={() => setParts((x) => x.filter((_, k) => k !== n))}>
                        {t('remove')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!ro && (
            <button type="button" className="btn btn-small" onClick={() => setParts((x) => [...x, { code: '', description: '', qty: '1' }])}>
              + {t('cases.addPart')}
            </button>
          )}
        </section>
        {(err.general || err.fields.releaseHold || err.fields.status || err.fields.parts) && (
          <div className="alert alert-error" role="alert">
            {err.fields.releaseHold ?? err.fields.status ?? err.fields.parts ?? err.general}
          </div>
        )}
        {!ro && (
          <>
            {c.damageHold && canRelease && (
              <label className="check">
                <input type="checkbox" checked={release} onChange={(e) => setRelease(e.target.checked)} /> {t('cases.releaseOnClose')}
              </label>
            )}
            {c.damageHold && !canRelease && <p className="small muted">{t('cases.noReleasePermission')}</p>}
            <div className="roro-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
                {t('form.save')}
              </button>
              {c.status === 'open' && (
                <button type="button" className="btn" disabled={busy} onClick={() => void save('in_repair')}>
                  {t('cases.startRepair')}
                </button>
              )}
              <button type="button" className="btn btn-primary" disabled={busy || !repair.trim()} onClick={() => void save('closed')}>
                {t('cases.close')}
              </button>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}

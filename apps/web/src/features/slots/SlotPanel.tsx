'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { SlotAppointment, SlotCell } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useTr } from '@/components/registry/hooks';
import { hm } from './ztime';

const TONE: Record<string, string> = {
  requested: 'suspended',
  pending_release: 'pending',
  confirmed: 'active',
  en_route: 'info',
  arrived: 'info',
  in_process: 'info',
  completed: 'suspended',
  cancelled: 'blocked',
  no_show: 'blocked',
  rejected: 'blocked',
};

export default function SlotPanel({
  slotId,
  typeName,
  tz,
  dateLabel,
  canManage,
  onChanged,
  onToast,
}: {
  slotId: string;
  typeName: string;
  tz: string;
  dateLabel: string;
  canManage: boolean;
  onChanged: () => void;
  onToast: (m: string) => void;
}) {
  const t = useTranslations('slots');
  const locale = useLocale();
  const fmt = useFormatter();
  const tr = useTr();
  const [slot, setSlot] = useState<SlotCell | null>(null);
  const [appts, setAppts] = useState<SlotAppointment[] | null>(null);
  const [cap, setCap] = useState(0);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const [s, a] = await Promise.all([
      apiRequest<SlotCell>(locale, `/slots/${slotId}`),
      apiRequest<SlotAppointment[]>(locale, `/slots/${slotId}/appointments`),
    ]);
    setSlot(s);
    setCap(s.capacity);
    setAppts(a);
  };
  useEffect(() => {
    setSlot(null);
    setAppts(null);
    setError(null);
    setReason('');
    load().catch((e) => setError(tr(errorCode(e))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotId]);

  const run = async (work: () => Promise<unknown>, msg?: (r: any) => string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await work();
      await load();
      onChanged();
      if (msg) onToast(msg(r));
    } catch (e) {
      setError(e instanceof ApiFailure && e.error.message ? e.error.message : tr(errorCode(e)));
    } finally {
      setBusy(false);
    }
  };

  if (!slot) {
    return (
      <aside className="card slot-panel" aria-busy="true">
        {error ? <div className="alert alert-error">{error}</div> : <p className="muted pad">…</p>}
      </aside>
    );
  }

  const pct = slot.effectiveCapacity ? Math.round((slot.booked / slot.effectiveCapacity) * 100) : 0;
  const editable = canManage && !slot.past;
  const pending = appts?.filter((a) => ['requested', 'pending_release', 'confirmed', 'en_route'].includes(a.status)).length ?? 0;

  return (
    <aside className="card slot-panel" aria-label={t('panel.title')}>
      <div className="slot-panel__head">
        <div className="muted small">{t('panel.title')}</div>
        <h2>
          {hm(slot.startsAt, tz)}–{hm(slot.endsAt, tz, true)}
        </h2>
        <div className="muted">
          {typeName} · {dateLabel}
        </div>
      </div>

      <div className="slot-stats">
        <div>
          <div className="muted small">{tr('slots.booked')}</div>
          <strong>{slot.booked}</strong>
        </div>
        <div>
          <div className="muted small">{tr('slots.free')}</div>
          <strong>{slot.free}</strong>
        </div>
        <div>
          <div className="muted small">{tr('slots.occupancy')}</div>
          <strong>{slot.isClosed ? '—' : `${pct}%`}</strong>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {slot.past && <div className="note">{t('panel.past')}</div>}
      {slot.status === 'closed' && <div className="note note--bad">{t('panel.closedBy', { reason: slot.closedReason ?? '' })}</div>}
      {slot.closureReason && <div className="note note--bad">{t('panel.closedByConstraint', { reason: slot.closureReason })}</div>}
      {slot.reducedTo !== null && !slot.isClosed && slot.reducedTo < slot.capacity && <div className="note note--warn">{t('panel.reduced', { count: slot.reducedTo })}</div>}

      <section className="slot-panel__section">
        <div className="field">
          <span>{tr('slots.capacity')}</span>
          <div className="stepper-input">
            <button type="button" className="btn" aria-label="−" disabled={!editable || busy || cap <= slot.booked} onClick={() => setCap((c) => Math.max(slot.booked, c - 1))}>
              −
            </button>
            <input
              className="input"
              inputMode="numeric"
              aria-label={tr('slots.capacity')}
              value={cap}
              disabled={!editable}
              onChange={(e) => setCap(Math.max(0, Math.min(999, Number(e.target.value.replace(/\D/g, '')) || 0)))}
            />
            <button type="button" className="btn" aria-label="+" disabled={!editable || busy} onClick={() => setCap((c) => Math.min(999, c + 1))}>
              +
            </button>
            {editable && cap !== slot.capacity && (
              <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => void run(() => apiRequest(locale, `/slots/${slot.id}`, { method: 'PATCH', body: { capacity: cap } }), () => t('panel.capacitySaved'))}>
                {t('panel.saveCapacity')}
              </button>
            )}
          </div>
          <small className="muted">
            {t('panel.priority', { count: slot.priorityReserved })} ·{' '}
            {slot.templateCapacity === null ? t('panel.noTemplate') : t('panel.template', { count: slot.templateCapacity })}
          </small>
        </div>
        {slot.capacityOverride && (
          <div className="note">
            ✎ {t('panel.override')}{' '}
            {editable && (
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(() => apiRequest(locale, `/slots/${slot.id}`, { method: 'PATCH', body: { reset: true } }), () => t('panel.resetDone'))}>
                {t('panel.reset')}
              </button>
            )}
          </div>
        )}
      </section>

      {editable && (
        <section className="slot-panel__section">
          {slot.status === 'closed' ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void run(() => apiRequest(locale, `/slots/${slot.id}/reopen`, { method: 'POST' }), () => t('panel.reopened'))}>
              {tr('slots.reopenSlot')}
            </button>
          ) : (
            <div className="inline-form">
              <input className="input" placeholder={t('panel.closeReason')} aria-label={t('panel.closeReason')} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy || reason.trim().length < 3}
                onClick={() =>
                  void run(async () => {
                    await apiRequest(locale, `/slots/${slot.id}/close`, { method: 'POST', body: { reason } });
                    setReason('');
                  }, () => t('panel.closed', { count: pending }))
                }
              >
                {tr('slots.closeSlot')}
              </button>
            </div>
          )}
          <div className="field">
            <span>{t('panel.notifyMessage')}</span>
            <textarea className="input" rows={2} maxLength={300} placeholder={t('panel.notifyPlaceholder')} value={message} onChange={(e) => setMessage(e.target.value)} />
          </div>
          <button
            type="button"
            className="btn"
            disabled={busy || message.trim().length < 3}
            onClick={() =>
              void run(
                async () => {
                  const r = await apiRequest<{ companies: number; users: number }>(locale, `/slots/${slot.id}/notify`, { method: 'POST', body: { message } });
                  setMessage('');
                  return r;
                },
                (r) => t('panel.notified', r),
              )
            }
          >
            {tr('slots.notifyCarriers')}
          </button>
        </section>
      )}

      <section className="slot-panel__section">
        <h3 className="section-title">
          {t('panel.appointments')} {appts && <span className="count">{appts.length}</span>}
        </h3>
        {appts?.length === 0 && <p className="muted small">{t('panel.noAppointments')}</p>}
        <ul className="appt-list">
          {appts?.map((a) => (
            <li key={a.id} className={['cancelled', 'rejected', 'no_show'].includes(a.status) ? 'appt appt--off' : 'appt'}>
              <div>
                <div className="strong">
                  <span className="mono">{a.reference}</span>
                  {a.plate && <span className="mono"> · {a.plate}</span>}
                  {a.isPriority && <span className="tag tag--prio"> {t('panel.priorityBadge')}</span>}
                </div>
                <div className="muted small">
                  {a.companyName}
                  {a.units && ` · ${a.units}`}
                </div>
                {a.driverName && <div className="muted small">{a.driverName}{a.eta && ` · ${fmt.dateTime(new Date(a.eta), { hour: '2-digit', minute: '2-digit', timeZone: tz })}`}</div>}
              </div>
              <span className={`badge badge--${TONE[a.status]}`}>{t(`apptStatus.${a.status}`)}</span>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}

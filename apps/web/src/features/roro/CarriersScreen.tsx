'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import type { CarrierItem, CarrierVisit, CarrierVisitRow, RoroFacility, TransitPass, VehicleHoldType } from '@docka/shared';
import { apiRequest, apiUpload } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import { SignaturePad } from './surveyUi';
import { Field, HoldTags, StatusBadge, Vin, useApiErrors } from './ui';
import type { RoroStatus } from '@docka/shared';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

/** Mesa da cegonha: as cegonhas do dia (agendamentos do SAV com VINs), conferência por VIN, handover e Transit Pass. */
export default function CarriersScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [date, setDate] = useState(today());
  const list = useLoader<CarrierVisitRow[]>(() => apiRequest(locale, `/roro/carriers?facilityId=${facility.id}&date=${date}`), [locale, facility.id, date]);
  const [open, setOpen] = useState<string | null>(null);
  const hm = (x: string) => fmt.dateTime(new Date(x), { timeStyle: 'short' });
  return (
    <>
      <div className="ext-filters">
        <label className="inline-field">
          <span>{t('carrier.date')}</span>
          <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <span className="small muted">{t('carrier.gateHint')}</span>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>{t('carrier.reference')}</th>
              <th>{t('carrier.operation')}</th>
              <th>{t('carrier.window')}</th>
              <th>{t('carrier.carrier')}</th>
              <th>{t('carrier.driver')}</th>
              <th>{t('carrier.plates')}</th>
              <th>{t('carrier.progress')}</th>
              <th>{t('carrier.status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.map((r) => (
              <tr key={r.id} className="row-link" onClick={() => setOpen(r.id)}>
                <td>
                  <button type="button" className="link-btn mono" onClick={() => setOpen(r.id)}>
                    {r.reference}
                  </button>
                </td>
                <td>
                  <span className={`badge ${r.direction === 'out' ? 'badge--warn' : 'badge--pending'}`}>{t(`carrier.directions.${r.direction}`)}</span>
                </td>
                <td>
                  {hm(r.startsAt)}–{hm(r.endsAt)}
                </td>
                <td>{r.carrier}</td>
                <td>{r.driver ?? '—'}</td>
                <td className="mono">{[r.plate, r.trailerPlate].filter(Boolean).join(' / ') || '—'}</td>
                <td>
                  {t('carrier.checkedOf', { done: r.checked, n: r.vins })}
                  {r.handoverAt && <span className="badge badge--active"> {t('carrier.handoverDone')}</span>}
                </td>
                <td>
                  <span className="small">{t(`carrier.visit.${r.visitStatus ?? 'none'}`)}</span>
                  <div className="muted small">{tAll(`slots.apptStatus.${r.status}`)}</div>
                </td>
              </tr>
            ))}
            {list.data?.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('carrier.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {open && <CarrierDrawer id={open} canGate={me.permissions.includes('roro.gate')} onClose={() => (setOpen(null), void list.reload())} onToast={showToast} />}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function CarrierDrawer({ id, canGate, onClose, onToast }: { id: string; canGate: boolean; onClose: () => void; onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const d = useLoader<CarrierVisit>(() => apiRequest(locale, `/roro/carriers/${id}`), [locale, id]);
  const [v, setV] = useState<CarrierVisit | null>(null);
  const [read, setRead] = useState('');
  const [pass, setPass] = useState(false);
  useEffect(() => {
    if (d.data) setV(d.data);
  }, [d.data]);
  if (!v)
    return (
      <Drawer title="…" onClose={onClose} closeLabel={tAll('common.close')}>
        {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
      </Drawer>
    );
  const q = read.trim().toUpperCase();
  const match = q.length >= 3 ? v.items.filter((i) => i.vin.endsWith(q) || i.vin === q) : [];
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const pending = v.items.filter((i) => i.itemStatus === 'pending').length;
  return (
    <Drawer
      title={
        <>
          {v.reference} · {t(`carrier.directions.${v.direction}`)}
        </>
      }
      sub={`${v.carrier} · ${[v.plate, v.trailerPlate].filter(Boolean).join(' / ')} · ${v.driver ?? ''}`}
      onClose={onClose}
      closeLabel={tAll('common.close')}
    >
      <div className="roro-carrier">
        <div className="roro-insp__status">
          <span className="badge badge--pending">{t(`carrier.visit.${v.visitStatus ?? 'none'}`)}</span>
          <span className="small muted">
            {t('carrier.checkedOf', { done: v.items.length - pending, n: v.items.length })}
            {v.handoverAt ? ` · ${t('carrier.handoverLine', { name: v.handoverSigner ?? '', date: dt(v.handoverAt) })}` : ''}
            {v.keyReceipt ? ` · ${t('carrier.keyReceipt', { number: v.keyReceipt.number })}` : ''}
          </span>
          {v.handoverAt && (
            <a className="btn btn-small" href={`/api/roro/carriers/${v.id}/handover.pdf`} target="_blank" rel="noreferrer">
              {t('carrier.handoverPdf')}
            </a>
          )}
          {v.handoverAt && v.direction === 'out' && (
            <button type="button" className="btn btn-small btn-primary" onClick={() => setPass(true)}>
              {t('carrier.transitPass')}
            </button>
          )}
        </div>
        {v.visitStatus !== 'in_yard' && !v.handoverAt && <div className="alert alert-info">{t('carrier.waitGate')}</div>}
        {v.canCheck && (
          <input
            className="input mono roro-find__input"
            placeholder={t('carrier.readPlaceholder')}
            aria-label={t('carrier.readPlaceholder')}
            value={read}
            onChange={(e) => setRead(e.target.value)}
          />
        )}
        <ul className="roro-carrier__items">
          {(match.length ? match : v.items).map((i) => (
            <CarrierRow key={i.itemId} v={v} i={i} canGate={canGate && v.canCheck} onDone={(r, msg) => (setV(r), setRead(''), onToast(msg))} />
          ))}
        </ul>
        {canGate && v.canHandover && <Handover v={v} onDone={(r) => (setV(r), onToast(t('toast.handoverDone')))} />}
        {canGate && v.canCheck && pending > 0 && <p className="small muted">{t('carrier.handoverAfter', { n: pending })}</p>}
      </div>
      {pass && <TransitPassSheet id={v.id} onClose={() => setPass(false)} />}
    </Drawer>
  );
}

function CarrierRow({ v, i, canGate, onDone }: { v: CarrierVisit; i: CarrierItem; canGate: boolean; onDone: (r: CarrierVisit, msg: string) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [mode, setMode] = useState<null | 'damage' | 'refused'>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async (result: 'ok' | 'damage' | 'refused') => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<CarrierVisit>(locale, `/roro/carriers/${v.id}/items/${i.itemId}/check`, { method: 'POST', body: { result, note: result === 'ok' ? null : note } });
      onDone(r, t(`carrier.toast.${result}`, { vin: i.vin.slice(-6) }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const state = i.itemStatus === 'pending' ? 'pending' : i.itemStatus === 'refused' ? 'refused' : i.gateCheck ?? 'ok';
  return (
    <li className={`card pad roro-carrier__item roro-carrier__item--${state}`}>
      <div className="roro-dmg__head">
        <Vin vin={i.vin} />
        <span>{[i.make, i.model, i.color].filter(Boolean).join(' · ')}</span>
        <StatusBadge status={i.vehicleStatus as RoroStatus} />
        <HoldTags holds={i.holds as VehicleHoldType[]} />
        {i.troubles.map((k) => (
          <span key={k} className="roro-trouble">
            {t(`trouble.kinds.${k}`)}
          </span>
        ))}
        <span className={`badge roro-carrier__state roro-carrier__state--${state}`}>{t(`carrier.results.${state}`)}</span>
      </div>
      <div className="muted small">
        {[i.position && `${t('fields.position')}: ${i.position.split(' › ').pop()}`, i.key && `${t('keys.where')}: ${i.key}`, i.gateNote, i.checkedBy].filter(Boolean).join(' · ')}
      </div>
      {canGate && i.itemStatus === 'pending' && (
        <>
          <div className="roro-actions">
            <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void go('ok')}>
              {v.direction === 'out' ? t('carrier.loadOk') : t('carrier.receiveOk')}
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => setMode(mode === 'damage' ? null : 'damage')}>
              {t('carrier.damage')}
            </button>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => setMode(mode === 'refused' ? null : 'refused')}>
              {t('carrier.refuse')}
            </button>
          </div>
          {mode && (
            <div className="roro-actions">
              <input
                className="input"
                maxLength={300}
                placeholder={t(mode === 'damage' ? 'carrier.damageNote' : 'carrier.refuseNote')}
                aria-label={t(mode === 'damage' ? 'carrier.damageNote' : 'carrier.refuseNote')}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <button type="button" className="btn btn-small btn-primary" disabled={busy || note.trim().length < 3} onClick={() => void go(mode)}>
                {t('carrier.confirm')}
              </button>
            </div>
          )}
          {(err.general || err.fields.note) && <div className="alert alert-error">{err.fields.note ?? err.general}</div>}
        </>
      )}
    </li>
  );
}

function Handover({ v, onDone }: { v: CarrierVisit; onDone: (r: CarrierVisit) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [name, setName] = useState(v.driver ?? '');
  const [doc, setDoc] = useState(v.driverDoc ?? '');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async (b: Blob) => {
    setBusy(true);
    err.clear();
    try {
      const form = new FormData();
      form.append('signerName', name);
      form.append('signerDoc', doc);
      form.append('file', b, 'assinatura.jpg');
      onDone(await apiUpload<CarrierVisit>(locale, `/roro/carriers/${v.id}/handover`, form));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const loaded = v.items.filter((i) => i.itemStatus !== 'refused').length;
  return (
    <div className="card pad roro-panel roro-review">
      <h3 className="ext-h3">{t('carrier.handover')}</h3>
      <p className="small">{t(v.direction === 'out' ? 'carrier.handoverOutText' : 'carrier.handoverInText', { n: loaded })}</p>
      <div className="form-grid form-grid--flush">
        <Field label={t('carrier.signerName')} error={err.fields.signerName}>
          <input className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('carrier.signerDoc')}>
          <input className="input mono" maxLength={30} value={doc} onChange={(e) => setDoc(e.target.value)} />
        </Field>
      </div>
      <SignaturePad label={t('carrier.signature')} busy={busy || name.trim().length < 3} onSave={(b) => void go(b)} />
      {err.general && <div className="alert alert-error">{err.general}</div>}
    </div>
  );
}

/** Transit Pass: 4 por folha A4, cada um com o QR do VIN. Imprime direto do navegador. */
function TransitPassSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const p = useLoader<TransitPass>(() => apiRequest(locale, `/roro/carriers/${id}/transit-pass`), [locale, id]);
  const [qr, setQr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!p.data) return;
    void Promise.all(p.data.vehicles.map(async (v) => [v.vin, await QRCode.toDataURL(v.qr, { margin: 1, width: 220, errorCorrectionLevel: 'M' })] as const)).then((xs) =>
      setQr(Object.fromEntries(xs)),
    );
  }, [p.data]);
  const pages: TransitPass['vehicles'][] = [];
  p.data?.vehicles.forEach((v, n) => (n % 4 === 0 ? pages.push([v]) : pages[pages.length - 1].push(v)));
  return createPortal(
    <div className="tp-overlay" role="dialog" aria-label={t('carrier.transitPass')}>
      <div className="tp-bar">
        <b>{t('carrier.transitPass')}</b>
        <span className="small muted">{t('carrier.transitHint', { n: p.data?.vehicles.length ?? 0 })}</span>
        <button type="button" className="btn btn-primary" disabled={!p.data || Object.keys(qr).length < (p.data?.vehicles.length ?? 0)} onClick={() => window.print()}>
          {t('carrier.print')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
      {p.error && <div className="alert alert-error">{tr(p.error)}</div>}
      <div className="tp-sheet">
        {pages.map((pg, n) => (
          <div key={n} className="tp-page">
            {pg.map((v) => (
              <div key={v.vin} className="tp-card">
                <div className="tp-card__head">
                  <b>TRANSIT PASS</b>
                  <span>{p.data!.facility}</span>
                </div>
                <div className="tp-card__vin mono">{v.vin}</div>
                <div>{[v.make, v.model, v.color].filter(Boolean).join(' · ')}</div>
                <div className="tp-card__body">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {qr[v.vin] && <img src={qr[v.vin]} alt={v.qr} className="tp-card__qr" />}
                  <dl>
                    <dt>{t('carrier.reference')}</dt>
                    <dd className="mono">{p.data!.reference}</dd>
                    <dt>{t('carrier.carrier')}</dt>
                    <dd>{p.data!.carrier}</dd>
                    <dt>{t('carrier.driver')}</dt>
                    <dd>{p.data!.driver ?? '—'}</dd>
                    <dt>{t('carrier.plates')}</dt>
                    <dd className="mono">{p.data!.plate ?? '—'}</dd>
                    <dt>{t('fields.vessel')}</dt>
                    <dd>{v.vessel ?? '—'}</dd>
                    <dt>BL</dt>
                    <dd className="mono">{v.bl ?? '—'}</dd>
                    <dt>{t('carrier.issued')}</dt>
                    <dd>{fmt.dateTime(new Date(p.data!.issuedAt), { dateStyle: 'short', timeStyle: 'short' })}</dd>
                  </dl>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>,
    document.body,
  );
}

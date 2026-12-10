'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { KEY_PARTY_KINDS, type KeyBox, type KeyBoxView, type KeyPartyKind, type KeyReceiptRow, type KeyVehicleRow, type RoroFacility, type VehicleHoldType } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import { Field, HoldTags, UseBar, Vin, useApiErrors } from './ui';

const PLACES = ['', 'box', 'out', 'unknown', 'none'] as const;

/** Claviculários, onde está cada chave, entrega em lote com recibo e devolução. */
export default function KeysScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const canKeys = me.permissions.includes('roro.keys');
  const canYard = me.permissions.includes('roro.yard');
  const boxes = useLoader<KeyBox[]>(() => apiRequest(locale, `/roro/keys/boxes?facilityId=${facility.id}`), [locale, facility.id]);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [place, setPlace] = useState<(typeof PLACES)[number]>('');
  const list = useLoader<KeyVehicleRow[]>(
    () => apiRequest(locale, `/roro/keys/vehicles?facilityId=${facility.id}${query ? `&q=${encodeURIComponent(query)}` : ''}${place ? `&place=${place}` : ''}`),
    [locale, facility.id, query, place],
  );
  const receipts = useLoader<KeyReceiptRow[]>(() => apiRequest(locale, `/roro/keys/receipts?facilityId=${facility.id}`), [locale, facility.id]);
  const [sel, setSel] = useState<KeyVehicleRow[]>([]);
  const [last, setLast] = useState<KeyReceiptRow | null>(null);
  const [panel, setPanel] = useState<null | 'handover' | 'addBox' | { box: string } | { store: KeyVehicleRow } | { missing: KeyVehicleRow }>(null);
  const reload = (msg: string) => (showToast(msg), setPanel(null), setSel([]), void list.reload(), void boxes.reload(), void receipts.reload());
  const rows = list.data ?? [];
  const selectable = (r: KeyVehicleRow) => !r.noKey && !r.holder;
  const dt = (x: string | null) => (x ? fmt.dateTime(new Date(x), { dateStyle: 'short', timeStyle: 'short' }) : '—');

  return (
    <>
      {last && (
        <div className="alert alert-ok roro-receipt-done" role="status">
          {t('keys.receiptReady', { number: last.number, n: last.vehicles, party: last.partyName })}{' '}
          <a className="btn btn-small" href={`/api/roro/keys/receipts/${last.id}/receipt.pdf`} target="_blank" rel="noreferrer">
            {t('keys.receiptPdf')}
          </a>
        </div>
      )}
      <section className="roro-boxes">
        {boxes.data?.map((b) => (
          <button key={b.id} type="button" className={`card pad roro-box${b.active ? '' : ' roro-box--off'}`} onClick={() => setPanel({ box: b.id })}>
            <b className="mono">{b.code}</b>
            <span className="muted small">{b.name}</span>
            <span className="small">{t('keys.boxUse', { used: b.used, slots: b.slots })}</span>
            <UseBar used={b.used} cap={b.slots} label={b.code} />
          </button>
        ))}
        {canYard && (
          <button type="button" className="card pad roro-box roro-box--add" onClick={() => setPanel('addBox')}>
            + {t('keys.addBox')}
          </button>
        )}
        {boxes.data?.length === 0 && !canYard && <div className="card pad empty">{t('keys.noBoxes')}</div>}
      </section>

      <div className="ext-filters">
        <form
          className="inline-field"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(q.trim());
          }}
        >
          <input className="input mono" placeholder={t('keys.search')} aria-label={t('keys.search')} value={q} onChange={(e) => setQ(e.target.value.toUpperCase())} />
          <button type="submit" className="btn">
            {t('find.button')}
          </button>
        </form>
        <label className="inline-field">
          <span>{t('keys.where')}</span>
          <select className="input" value={place} onChange={(e) => setPlace(e.target.value as (typeof PLACES)[number])}>
            {PLACES.map((p) => (
              <option key={p} value={p}>
                {p ? t(`keys.places.${p}`) : t('keys.places.all')}
              </option>
            ))}
          </select>
        </label>
        {canKeys && sel.length > 0 && (
          <button type="button" className="btn btn-primary" onClick={() => setPanel('handover')}>
            {t('keys.handoverN', { n: sel.length })}
          </button>
        )}
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              {canKeys && <th aria-label={t('keys.select')} />}
              <th>VIN</th>
              <th>{t('col.vehicle')}</th>
              <th>{t('fields.position')}</th>
              <th>{t('fields.keyTag')}</th>
              <th className="num">{t('keys.count')}</th>
              <th>{t('keys.where')}</th>
              {canKeys && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {canKeys && (
                  <td>
                    {selectable(r) && (
                      <input
                        type="checkbox"
                        aria-label={t('keys.selectVin', { vin: r.vin })}
                        checked={sel.some((x) => x.id === r.id)}
                        onChange={(e) => setSel((s) => (e.target.checked ? [...s, r] : s.filter((x) => x.id !== r.id)))}
                      />
                    )}
                  </td>
                )}
                <td>
                  <Vin vin={r.vin} /> <HoldTags holds={r.holds as VehicleHoldType[]} />
                </td>
                <td>{[r.make, r.model].filter(Boolean).join(' ')}</td>
                <td className="mono small">{r.position?.split(' › ').pop() ?? '—'}</td>
                <td className="mono">{r.keyTag ?? '—'}</td>
                <td className="num">{r.noKey ? 0 : r.keyCount ?? '—'}</td>
                <td>
                  <KeyPlace r={r} dt={dt} />
                </td>
                {canKeys && (
                  <td className="roro-row-actions">
                    {r.place !== 'none' && (
                      <button type="button" className="btn btn-small" onClick={() => setPanel({ store: r })}>
                        {r.place === 'out' ? t('keys.return') : r.place === 'box' ? t('keys.moveKey') : t('keys.store')}
                      </button>
                    )}
                    {r.place === 'none' && (
                      <button type="button" className="btn btn-small" onClick={() => setPanel({ store: r })}>
                        {t('keys.found')}
                      </button>
                    )}
                    {r.place !== 'none' && (
                      <button type="button" className="btn btn-small" onClick={() => setPanel({ missing: r })}>
                        {t('keys.missing')}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {list.data && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('keys.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h3 className="section-title">{t('keys.receipts')}</h3>
      <div className="card table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>{t('keys.number')}</th>
              <th>{t('keys.at')}</th>
              <th>{t('keys.partyKind')}</th>
              <th>{t('keys.partyName')}</th>
              <th className="num">{t('keys.vehiclesN')}</th>
              <th>{t('keys.issuedBy')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {receipts.data?.map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.number}</td>
                <td>{dt(r.createdAt)}</td>
                <td>{t(`keys.parties.${r.partyKind}`)}</td>
                <td>
                  {r.partyName}
                  {r.plate ? <span className="muted small mono"> · {r.plate}</span> : null}
                </td>
                <td className="num">{r.vehicles}</td>
                <td>{r.createdBy ?? '—'}</td>
                <td>
                  <a className="btn btn-small" href={`/api/roro/keys/receipts/${r.id}/receipt.pdf`} target="_blank" rel="noreferrer">
                    {t('keys.receiptPdf')}
                  </a>
                </td>
              </tr>
            ))}
            {receipts.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  {t('keys.noReceipts')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {panel === 'handover' && (
        <Drawer title={t('keys.handoverN', { n: sel.length })} onClose={() => setPanel(null)} closeLabel={tAll('common.close')}>
          <HandoverForm
            facility={facility}
            vehicles={sel.map((r) => ({ id: r.id, vin: r.vin }))}
            onDone={(r) => (reload(t('toast.keysHanded', { n: r.vehicles, number: r.number })), setLast(r))}
            onCancel={() => setPanel(null)}
          />
        </Drawer>
      )}
      {panel === 'addBox' && (
        <Drawer title={t('keys.addBox')} onClose={() => setPanel(null)} closeLabel={tAll('common.close')}>
          <AddBox facility={facility} onDone={(code) => reload(t('toast.boxAdded', { code }))} />
        </Drawer>
      )}
      {panel && typeof panel === 'object' && 'box' in panel && (
        <BoxDrawer id={panel.box} canYard={canYard} onClose={() => setPanel(null)} onSaved={(msg) => reload(msg)} />
      )}
      {panel && typeof panel === 'object' && 'store' in panel && (
        <Drawer title={<Vin vin={panel.store.vin} />} sub={t('keys.storeTitle')} onClose={() => setPanel(null)} closeLabel={tAll('common.close')}>
          <StoreKeyForm
            facility={facility}
            vehicle={{ id: panel.store.id, keyCount: panel.store.keyCount, keyTag: panel.store.keyTag, holder: panel.store.holder }}
            onDone={(msg) => reload(msg)}
            onCancel={() => setPanel(null)}
          />
        </Drawer>
      )}
      {panel && typeof panel === 'object' && 'missing' in panel && (
        <Drawer title={<Vin vin={panel.missing.vin} />} sub={t('keys.missing')} onClose={() => setPanel(null)} closeLabel={tAll('common.close')}>
          <MissingForm id={panel.missing.id} onDone={(msg) => reload(msg)} onCancel={() => setPanel(null)} />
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

function KeyPlace({ r, dt }: { r: KeyVehicleRow; dt: (x: string | null) => string }) {
  const t = useTranslations('roro');
  if (r.place === 'none') return <span className="badge badge--blocked">{t('keys.places.none')}</span>;
  if (r.place === 'box') return <span className="mono">{`${r.box} · ${r.slot}`}</span>;
  if (r.place === 'out')
    return (
      <span className="roro-keyout">
        {t('keys.withHolder', { holder: r.holder ?? '', kind: r.holderKind ? t(`keys.parties.${r.holderKind}`) : '' })}
        <span className="muted small"> · {dt(r.outAt)}</span>
      </span>
    );
  return <span className="muted">{t('keys.places.unknown')}</span>;
}

/** Guardar ou devolver a chave: claviculário e posição (sem posição, a próxima livre). */
export function StoreKeyForm({
  facility,
  vehicle,
  onDone,
  onCancel,
}: {
  facility: RoroFacility;
  vehicle: { id: string; keyCount: number | null; keyTag: string | null; holder: string | null };
  onDone: (msg: string) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const boxes = useLoader<KeyBox[]>(() => apiRequest(locale, `/roro/keys/boxes?facilityId=${facility.id}`), [locale, facility.id]);
  const [f, setF] = useState({ boxId: '', slot: '', keyCount: vehicle.keyCount ? String(vehicle.keyCount) : '', keyTag: vehicle.keyTag ?? '', fromParty: '' });
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const active = (boxes.data ?? []).filter((b) => b.active);
  const boxId = f.boxId || active[0]?.id || '';
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<{ box: string; slot: number }>(locale, `/roro/vehicles/${vehicle.id}/key/store`, {
        method: 'POST',
        body: { boxId, slot: f.slot || null, keyCount: f.keyCount || null, keyTag: f.keyTag || null, fromParty: f.fromParty || null },
      });
      onDone(t('toast.keyStored', { place: `${r.box} · ${r.slot}` }));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      {vehicle.holder && <p className="small">{t('keys.returnFrom', { holder: vehicle.holder })}</p>}
      <div className="form-grid form-grid--flush">
        <Field label={t('keys.box')} error={err.fields.boxId}>
          <select className="input" value={boxId} onChange={(e) => setF((x) => ({ ...x, boxId: e.target.value }))} aria-invalid={!!err.fields.boxId}>
            {active.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} · {t('keys.boxUse', { used: b.used, slots: b.slots })}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('keys.slot')} error={err.fields.slot} hint={t('keys.slotHint')}>
          <input className="input num" inputMode="numeric" maxLength={4} value={f.slot} onChange={(e) => setF((x) => ({ ...x, slot: e.target.value.replace(/\D/g, '') }))} aria-invalid={!!err.fields.slot} />
        </Field>
        <Field label={t('keys.count')} error={err.fields.keyCount}>
          <input className="input num" inputMode="numeric" maxLength={1} value={f.keyCount} onChange={(e) => setF((x) => ({ ...x, keyCount: e.target.value.replace(/\D/g, '') }))} />
        </Field>
        <Field label={t('fields.keyTag')} error={err.fields.keyTag}>
          <input className="input mono" maxLength={30} value={f.keyTag} onChange={(e) => setF((x) => ({ ...x, keyTag: e.target.value.toUpperCase() }))} />
        </Field>
        {!vehicle.holder && (
          <Field label={t('keys.fromParty')} wide hint={t('keys.fromPartyHint')}>
            <input className="input" maxLength={80} value={f.fromParty} onChange={(e) => setF((x) => ({ ...x, fromParty: e.target.value }))} />
          </Field>
        )}
      </div>
      {(err.fields.slot || err.fields.boxId) && (
        <div className="alert alert-error" role="alert">
          {err.fields.slot ?? err.fields.boxId}
        </div>
      )}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={!boxId || busy} onClick={() => void go()}>
          {vehicle.holder ? t('keys.return') : t('keys.store')}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('cancel')}
          </button>
        )}
      </div>
    </div>
  );
}

/** Entregar chaves (uma ou várias) com recibo para assinatura. */
export function HandoverForm({
  facility,
  vehicles,
  onDone,
  onCancel,
}: {
  facility: RoroFacility;
  vehicles: { id: string; vin: string }[];
  onDone: (r: KeyReceiptRow) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [f, setF] = useState({ partyKind: 'carrier' as KeyPartyKind, partyName: '', partyDoc: '', plate: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      const r = await apiRequest<KeyReceiptRow>(locale, '/roro/keys/handover', {
        method: 'POST',
        body: { facilityId: facility.id, vehicleIds: vehicles.map((v) => v.id), ...f, partyDoc: f.partyDoc || null, plate: f.plate || null, notes: f.notes || null },
      });
      onDone(r);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <p className="small muted">{vehicles.map((v) => v.vin.slice(-6)).join(' · ')}</p>
      <div className="form-grid form-grid--flush">
        <Field label={t('keys.partyKind')} error={err.fields.partyKind}>
          <select className="input" value={f.partyKind} onChange={set('partyKind')}>
            {KEY_PARTY_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`keys.parties.${k}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('keys.partyName')} error={err.fields.partyName}>
          <input className="input" maxLength={80} value={f.partyName} onChange={set('partyName')} aria-invalid={!!err.fields.partyName} />
        </Field>
        <Field label={t('keys.partyDoc')} error={err.fields.partyDoc}>
          <input className="input mono" maxLength={30} value={f.partyDoc} onChange={set('partyDoc')} />
        </Field>
        {f.partyKind === 'carrier' && (
          <Field label={t('keys.plate')} error={err.fields.plate}>
            <input className="input mono" maxLength={10} value={f.plate} onChange={(e) => setF((x) => ({ ...x, plate: e.target.value.toUpperCase() }))} />
          </Field>
        )}
        <Field label={t('keys.notes')} wide>
          <input className="input" maxLength={300} value={f.notes} onChange={set('notes')} />
        </Field>
      </div>
      {f.partyKind === 'carrier' && <p className="small muted">{t('keys.carrierHint')}</p>}
      {err.fields.vehicleIds && (
        <div className="alert alert-error" role="alert">
          {err.fields.vehicleIds}
        </div>
      )}
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy || f.partyName.trim().length < 3} onClick={() => void go()}>
          {t('keys.handoverConfirm')}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('cancel')}
          </button>
        )}
      </div>
    </div>
  );
}

export function MissingForm({ id, onDone, onCancel }: { id: string; onDone: (msg: string) => void; onCancel?: () => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/vehicles/${id}/key/missing`, { method: 'POST', body: { notes: notes || null } });
      onDone(t('toast.keyMissing'));
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card pad roro-panel">
      <p className="small">{t('keys.missingHint')}</p>
      <Field label={t('keys.notes')} wide>
        <input className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void go()}>
          {t('keys.missingConfirm')}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('cancel')}
          </button>
        )}
      </div>
    </div>
  );
}

function AddBox({ facility, onDone }: { facility: RoroFacility; onDone: (code: string) => void }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const [f, setF] = useState({ code: '', name: '', slots: '' });
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const go = async () => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, '/roro/keys/boxes', { method: 'POST', body: { facilityId: facility.id, code: f.code, name: f.name || null, slots: f.slots } });
      onDone(f.code.toUpperCase());
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="roro-form">
      <div className="form-grid form-grid--flush form-grid--3">
        <Field label={t('yard.code')} error={err.fields.code}>
          <input className="input mono" maxLength={20} value={f.code} onChange={(e) => setF((x) => ({ ...x, code: e.target.value.toUpperCase() }))} aria-invalid={!!err.fields.code} />
        </Field>
        <Field label={t('yard.name')} error={err.fields.name}>
          <input className="input" maxLength={80} value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} />
        </Field>
        <Field label={t('keys.slots')} error={err.fields.slots}>
          <input className="input num" inputMode="numeric" maxLength={4} value={f.slots} onChange={(e) => setF((x) => ({ ...x, slots: e.target.value.replace(/\D/g, '') }))} aria-invalid={!!err.fields.slots} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !f.code || !f.slots} onClick={() => void go()}>
          {t('yard.create')}
        </button>
      </div>
    </div>
  );
}

function BoxDrawer({ id, canYard, onClose, onSaved }: { id: string; canYard: boolean; onClose: () => void; onSaved: (m: string) => void }) {
  const t = useTranslations('roro');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const b = useLoader<KeyBoxView>(() => apiRequest(locale, `/roro/keys/boxes/${id}`), [locale, id]);
  const [slots, setSlots] = useState('');
  const [busy, setBusy] = useState(false);
  const err = useApiErrors();
  const save = async (body: Record<string, unknown>, msg: string) => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, `/roro/keys/boxes/${id}`, { method: 'PATCH', body });
      onSaved(msg);
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  const x = b.data;
  return (
    <Drawer title={x?.code ?? '…'} sub={x ? `${x.name ?? ''} · ${t('keys.boxUse', { used: x.used, slots: x.slots })}` : undefined} onClose={onClose} closeLabel={tAll('common.close')}>
      {b.error && <div className="alert alert-error">{tr(b.error)}</div>}
      {x && canYard && (
        <div className="card pad roro-panel">
          <div className="form-grid form-grid--flush form-grid--3">
            <Field label={t('keys.slots')} error={err.fields.slots}>
              <input className="input num" inputMode="numeric" placeholder={String(x.slots)} value={slots} onChange={(e) => setSlots(e.target.value.replace(/\D/g, ''))} aria-invalid={!!err.fields.slots} />
            </Field>
          </div>
          {(err.fields.slots || err.fields.active) && <div className="alert alert-error">{err.fields.slots ?? err.fields.active}</div>}
          {err.general && <div className="alert alert-error">{err.general}</div>}
          <div className="roro-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !slots} onClick={() => void save({ slots }, t('toast.boxSaved', { code: x.code }))}>
              {t('form.save')}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void save({ active: !x.active }, t('toast.boxSaved', { code: x.code }))}>
              {x.active ? t('keys.deactivate') : t('keys.activate')}
            </button>
          </div>
        </div>
      )}
      {x && (
        <div className="roro-hooks" aria-label={x.code}>
          {x.places.map((p) => (
            <div key={p.slot} className={`roro-hook${p.vehicle ? ' roro-hook--used' : ''}`} title={p.vehicle ? `${p.vehicle.vin} · ${[p.vehicle.make, p.vehicle.model].filter(Boolean).join(' ')}` : undefined}>
              <span className="roro-hook__n">{p.slot}</span>
              {p.vehicle && <span className="mono roro-hook__vin">{p.vehicle.vin.slice(-6)}</span>}
            </div>
          ))}
        </div>
      )}
    </Drawer>
  );
}

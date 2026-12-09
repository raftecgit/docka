'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { REGISTRATION_DOC_TYPES, REGISTRATION_KINDS, TRUCK_CONFIGS, type Registration, type RegistrationKind } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer, Field, today } from './ui';

type Options = {
  vehicles: { id: string; plate: string }[];
  trailers: { id: string; plate: string }[];
  drivers: { id: string; name: string; cpf: string | null; cnh_number: string | null; cnh_expires: string | null }[];
};
type DocInfo = { id: string; type: string; number: string; client: string | null; vessel: string | null; cleared: boolean; containers: string[]; lots: { id: string; number: string; description: string | null }[] };
const STATUS_FILTERS = ['open', 'pending', 'released', 'scheduled', 'cancelled', 'all'] as const;

/** Badge da situação do registro, nas cores do escopo (não liberado, liberado, agendado, entre gates). */
export function RegStatus({ status }: { status: string }) {
  const t = useTranslations('sav');
  const cls = status === 'released' ? 'badge--active' : status === 'pending' ? 'badge--pending' : status === 'cancelled' ? 'badge--suspended' : 'badge--info';
  return <span className={`badge ${cls}`}>{t(`regStatus.${status}`)}</span>;
}

/** Siglas da liberação documental com OK/NOK. */
export function FlagChips({ r }: { r: Registration }) {
  const t = useTranslations('sav');
  return (
    <span className="sav-flags">
      {r.requiredFlags.map((f) => (
        <abbr key={f} title={t(`flags.${f}`)} className={`sav-flag sav-flag--${r.flags[f] ?? 'none'}`}>
          {f.toUpperCase()}
        </abbr>
      ))}
      <abbr title={t('flags.ag')} className={`sav-flag sav-flag--${r.appointment ? 'ok' : 'none'}`}>
        AG
      </abbr>
    </span>
  );
}

/**
 * Registro eletrônico (transportadora): documento já cadastrado no terminal, contêineres dele,
 * veículo, motorista, CTRC, NF de transporte e lacres. O terminal confere os documentos e libera;
 * só então a operação do SAV pode ser agendada.
 */
export default function RegistrationsScreen({ facilityId }: { facilityId: string }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [status, setStatus] = useState<(typeof STATUS_FILTERS)[number]>('open');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const list = useLoader<{ total: number; items: Registration[] }>(() => apiRequest(locale, `/sav/registrations?status=${status}&q=${encodeURIComponent(dq)}`), [locale, status, dq]);
  const options = useLoader<Options>(() => apiRequest(locale, '/sav/registration-options'), [locale]);
  const [open, setOpen] = useState<Registration | null>(null);
  const [form, setForm] = useState(false);

  return (
    <>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('reg.search')} aria-label={t('reg.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="type-chips" role="tablist">
          {STATUS_FILTERS.map((s) => (
            <button key={s} type="button" role="tab" aria-selected={status === s} className={status === s ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setStatus(s)}>
              {t(`regFilter.${s}`)}
            </button>
          ))}
        </div>
        <div className="ext-filters__actions">
          <button type="button" className="btn btn-primary" onClick={() => (setOpen(null), setForm(true))}>
            + {t('reg.new')}
          </button>
        </div>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <RegistrationTable rows={list.data?.items} onOpen={(r) => (setForm(false), setOpen(r))} />
      {open && (
        <Drawer title={`${open.number} · ${t(`kinds.${open.kind}`)}`} sub={`${open.document.type} ${open.document.number}`} onClose={() => setOpen(null)} closeLabel={tAll('common.close')}>
          <RegistrationDetail r={open} />
          {(open.status === 'pending' || open.status === 'released') && (
            <div className="ext-filters__actions">
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  if (!window.confirm(t('reg.confirmCancel', { number: open.number }))) return;
                  const r = await apiRequest<Registration>(locale, `/sav/registrations/${open.id}/cancel`, { method: 'POST' });
                  setOpen(r);
                  void list.reload();
                }}
              >
                {t('reg.cancel')}
              </button>
            </div>
          )}
          <p className="small muted">{fmt.dateTime(new Date(open.createdAt), { dateStyle: 'short', timeStyle: 'short' })}</p>
        </Drawer>
      )}
      {form && (
        <RegistrationForm
          facilityId={facilityId}
          options={options.data}
          onClose={() => setForm(false)}
          onSaved={(r) => {
            setForm(false);
            setOpen(r);
            showToast(t('reg.saved', { number: r.number }));
            void list.reload();
          }}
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

export function RegistrationTable({ rows, onOpen, carrierColumn }: { rows: Registration[] | undefined; onOpen: (r: Registration) => void; carrierColumn?: boolean }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  return (
    <div className="card table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{t('reg.number')}</th>
            {carrierColumn && <th>{t('reg.carrier')}</th>}
            <th>{t('reg.document')}</th>
            <th>{t('reg.containers')}</th>
            <th>{t('reg.vehicle')}</th>
            <th>{t('reg.driver')}</th>
            <th>{t('reg.flags')}</th>
            <th>{t('reg.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows?.map((r) => (
            <tr key={r.id} className="ext-row--click" onClick={() => onOpen(r)}>
              <td>
                <b className="mono">{r.number}</b>
                <div className="small muted">{t(`kinds.${r.kind}`)}</div>
              </td>
              {carrierColumn && <td>{r.carrier.name}</td>}
              <td>
                <span className="mono">
                  {r.document.type} {r.document.number}
                </span>
                <div className="small muted">{r.document.client ?? '—'}</div>
              </td>
              <td className="mono small">{r.containers.map((c) => c.number).join(' ') || r.lots.map((l) => l.number).join(' ') || '—'}</td>
              <td className="mono">{r.vehicle?.plate ?? '—'}</td>
              <td>{r.driver?.name ?? '—'}</td>
              <td>
                <FlagChips r={r} />
              </td>
              <td>
                <RegStatus status={r.status} />
                {r.appointment && <div className="small mono">{r.appointment.reference}</div>}
              </td>
            </tr>
          ))}
          {rows?.length === 0 && (
            <tr>
              <td colSpan={8} className="empty">
                {tAll('common.noResults')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function RegistrationDetail({ r }: { r: Registration }) {
  const t = useTranslations('sav');
  const fmt = useFormatter();
  const money = (v: number) => fmt.number(v, { style: 'currency', currency: 'BRL' });
  return (
    <div className="stack">
      <div className="sav-status-line">
        <RegStatus status={r.status} />
        <FlagChips r={r} />
      </div>
      {r.flagNotes && <div className="note small">{r.flagNotes}</div>}
      <dl className="facts small">
        <dt>{t('reg.document')}</dt>
        <dd>
          {r.document.type} {r.document.number} · {r.document.client ?? '—'} {r.document.cleared ? `· ${t('reg.cleared')}` : ''}
        </dd>
        <dt>{t('reg.vehicle')}</dt>
        <dd>
          {r.vehicle?.plate ?? '—'}
          {r.trailer ? ` + ${r.trailer.plate}` : ''} · {t(`truck.${r.truckConfig}`)}
        </dd>
        <dt>{t('reg.driver')}</dt>
        <dd>{r.driver ? `${r.driver.name}${r.driver.cpf ? ` · CPF ${r.driver.cpf}` : ''}` : '—'}</dd>
        <dt>CTRC</dt>
        <dd>{[r.ctrc.number, r.ctrc.series && `${t('reg.series')} ${r.ctrc.series}`, r.ctrc.date && fmt.dateTime(new Date(`${r.ctrc.date}T12:00:00`), { dateStyle: 'short' })].filter(Boolean).join(' · ') || '—'}</dd>
        <dt>{t('reg.transportNf')}</dt>
        <dd>
          {r.transportNf
            ? `${r.transportNf.number}/${r.transportNf.series} · ${fmt.dateTime(new Date(`${r.transportNf.issuedOn}T12:00:00`), { dateStyle: 'short' })} · ${money(r.transportNf.totalValue)}`
            : '—'}
        </dd>
        {r.containers.map((c) => (
          <div key={c.number} className="facts__row">
            <dt>{t('reg.container')}</dt>
            <dd>
              <span className="mono">{c.number}</span> {c.inYard ? '' : `· ${t('reg.notInYard')}`}
              {c.seals.length ? ` · ${t('reg.seals')}: ${c.seals.map((s) => s.code).join(', ')}` : ''}
            </dd>
          </div>
        ))}
        {r.lots.length > 0 && (
          <>
            <dt>{t('reg.lots')}</dt>
            <dd>{r.lots.map((l) => `${l.number}${l.description ? ` (${l.description})` : ''}`).join('; ')}</dd>
          </>
        )}
        {r.appointment && (
          <>
            <dt>{t('reg.appointment')}</dt>
            <dd className="mono">{r.appointment.reference}</dd>
          </>
        )}
        {r.notes && (
          <>
            <dt>{t('reg.notes')}</dt>
            <dd>{r.notes}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

function RegistrationForm({ facilityId, options, onClose, onSaved }: { facilityId: string; options: Options | null | undefined; onClose: () => void; onSaved: (r: Registration) => void }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const [kind, setKind] = useState<RegistrationKind>('import_container');
  const [docType, setDocType] = useState<string>(REGISTRATION_DOC_TYPES.import_container[0]);
  const [docNumber, setDocNumber] = useState('');
  const [doc, setDoc] = useState<DocInfo | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [containers, setContainers] = useState<{ number: string; seals: string }[]>([]);
  const [v, setV] = useState({ vehicleId: '', trailerId: '', truckConfig: 'bug1', driverId: '', ctrcNumber: '', ctrcDate: today(), ctrcSeries: '', ctrcType: '', notes: '' });
  const [nf, setNf] = useState({ number: '', series: '1', issuedOn: today(), cfop: '', ipiValue: '', icmsValue: '', totalValue: '' });
  const [withNf, setWithNf] = useState(true);
  const [express, setExpress] = useState(false);
  const [dta, setDta] = useState({ dtaDate: '', storage: 'yard', rail: false, trading: false, oea: false, currency: 'USD', cifValue: '' });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const containerKind = kind !== 'breakbulk_import';
  const lookup = async () => {
    setDoc(null);
    setDocError(null);
    try {
      const d = await apiRequest<DocInfo>(locale, `/sav/lookup-document?type=${docType}&number=${encodeURIComponent(docNumber.trim().toUpperCase())}`);
      setDoc(d);
      if (containerKind) setContainers(d.containers.slice(0, 1).map((c) => ({ number: c, seals: '' })));
    } catch (e) {
      setDocError(e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    }
  };
  const toggle = (c: string) =>
    setContainers((cur) => (cur.some((x) => x.number === c) ? cur.filter((x) => x.number !== c) : cur.length >= 2 ? cur : [...cur, { number: c, seals: '' }]));

  const save = async () => {
    setBusy(true);
    setFields({});
    setError(null);
    try {
      const r = await apiRequest<Registration>(locale, '/sav/registrations', {
        method: 'POST',
        body: {
          facilityId,
          kind,
          docType,
          docNumber: docNumber.trim().toUpperCase(),
          ...v,
          truckConfig: containers.length === 2 ? 'bug2' : v.truckConfig,
          transportNf: withNf ? nf : null,
          containers: containers.map((c) => ({
            number: c.number,
            seals: c.seals
              .split(/[\s,;]+/)
              .filter(Boolean)
              .map((code) => ({ code })),
          })),
          expressLoading: express,
          extra: kind === 'dta' ? { ...dta, cifValue: dta.cifValue || null, dtaDate: dta.dtaDate || null } : {},
        },
      });
      onSaved(r);
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const setN = (k: keyof typeof nf) => (e: React.ChangeEvent<HTMLInputElement>) => setNf((x) => ({ ...x, [k]: e.target.value }));
  const f = (k: string) => fields[k];

  return (
    <Drawer title={t('reg.new')} sub={t('reg.newHint')} onClose={onClose} closeLabel={tAll('common.close')}>
      {error && <div className="alert alert-error">{error}</div>}
      <h3 className="ext-h3">{t('reg.sectionDoc')}</h3>
      <div className="form-grid">
        <Field label={t('reg.kind')} error={f('kind')}>
          <select
            className="input"
            value={kind}
            onChange={(e) => {
              const k = e.target.value as RegistrationKind;
              setKind(k);
              setDocType(REGISTRATION_DOC_TYPES[k][0]);
              setDoc(null);
              setContainers([]);
            }}
          >
            {REGISTRATION_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`kinds.${k}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('reg.docType')} error={f('docType')}>
          <select className="input" value={docType} onChange={(e) => (setDocType(e.target.value), setDoc(null))}>
            {REGISTRATION_DOC_TYPES[kind].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('reg.docNumber')} error={f('docNumber') ?? docError ?? undefined} hint={t('reg.docHint')}>
          <span className="input-row">
            <input className="input mono" value={docNumber} maxLength={40} onChange={(e) => (setDocNumber(e.target.value), setDoc(null))} onBlur={() => docNumber.trim().length >= 3 && void lookup()} />
            <button type="button" className="btn btn-small" disabled={docNumber.trim().length < 3} onClick={() => void lookup()}>
              {t('reg.find')}
            </button>
          </span>
        </Field>
      </div>
      {doc && (
        <div className="card pad sav-doc">
          <b>
            {doc.type} {doc.number}
          </b>{' '}
          · {doc.client ?? '—'} {doc.vessel ? `· ${doc.vessel}` : ''}
          <span className={doc.cleared ? 'badge badge--active' : 'badge badge--pending'}>{doc.cleared ? t('reg.cleared') : t('reg.notCleared')}</span>
          {containerKind && (
            <div className="sav-doc__ctrs">
              <span className="small muted">{t('reg.pickContainers')}</span>
              {doc.containers.map((c) => (
                <label key={c} className="check small">
                  <input type="checkbox" checked={containers.some((x) => x.number === c)} onChange={() => toggle(c)} /> <span className="mono">{c}</span>
                </label>
              ))}
              {!doc.containers.length && <span className="small muted">{t('reg.noDocContainers')}</span>}
            </div>
          )}
          {!containerKind && <div className="small muted">{doc.lots.length ? doc.lots.map((l) => l.number).join(', ') : t('reg.noDocLots')}</div>}
        </div>
      )}
      {f('containers') && <div className="alert alert-error">{tr(f('containers'))}</div>}
      {containers.map((c, i) => (
        <Field key={c.number} label={`${t('reg.seals')} · ${c.number}`} error={f(`containers.${i}.number`)} hint={t('reg.sealsHint')}>
          <input className="input mono" value={c.seals} onChange={(e) => setContainers((cur) => cur.map((x) => (x.number === c.number ? { ...x, seals: e.target.value } : x)))} />
        </Field>
      ))}

      <h3 className="ext-h3">{t('reg.sectionTruck')}</h3>
      <div className="form-grid">
        <Field label={t('reg.vehicle')} error={f('vehicleId')}>
          <select className="input" value={v.vehicleId} onChange={set('vehicleId')}>
            <option value="">—</option>
            {options?.vehicles.map((x) => (
              <option key={x.id} value={x.id}>
                {x.plate}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('reg.trailer')} error={f('trailerId')}>
          <select className="input" value={v.trailerId} onChange={set('trailerId')}>
            <option value="">—</option>
            {options?.trailers.map((x) => (
              <option key={x.id} value={x.id}>
                {x.plate}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('reg.truckConfig')} error={f('truckConfig')}>
          <select className="input" value={containers.length === 2 ? 'bug2' : v.truckConfig} disabled={containers.length === 2} onChange={set('truckConfig')}>
            {TRUCK_CONFIGS.map((x) => (
              <option key={x} value={x}>
                {t(`truck.${x}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('reg.driver')} error={f('driverId')}>
          <select className="input" value={v.driverId} onChange={set('driverId')}>
            <option value="">—</option>
            {options?.drivers.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {x.cnh_number ? ` · CNH ${x.cnh_number}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('reg.ctrcNumber')} error={f('ctrcNumber')}>
          <input className="input mono" value={v.ctrcNumber} maxLength={20} onChange={set('ctrcNumber')} />
        </Field>
        <Field label={t('reg.ctrcDate')} error={f('ctrcDate')}>
          <input className="input" type="date" value={v.ctrcDate} onChange={set('ctrcDate')} />
        </Field>
        <Field label={t('reg.ctrcSeries')} error={f('ctrcSeries')}>
          <input className="input" value={v.ctrcSeries} maxLength={5} onChange={set('ctrcSeries')} />
        </Field>
        <Field label={t('reg.ctrcType')} error={f('ctrcType')}>
          <input className="input" value={v.ctrcType} maxLength={20} onChange={set('ctrcType')} />
        </Field>
      </div>

      <h3 className="ext-h3">
        <label className="check">
          <input type="checkbox" checked={withNf} onChange={(e) => setWithNf(e.target.checked)} /> {t('reg.transportNf')}
        </label>
      </h3>
      {withNf && (
        <div className="form-grid">
          <Field label={t('nf.number')} error={f('transportNf.number')}>
            <input className="input mono" inputMode="numeric" value={nf.number} onChange={setN('number')} />
          </Field>
          <Field label={t('nf.series')} error={f('transportNf.series')}>
            <input className="input" inputMode="numeric" value={nf.series} onChange={setN('series')} />
          </Field>
          <Field label={t('nf.issuedOn')} error={f('transportNf.issuedOn')}>
            <input className="input" type="date" value={nf.issuedOn} onChange={setN('issuedOn')} />
          </Field>
          <Field label="CFOP" error={f('transportNf.cfop')}>
            <input className="input mono" maxLength={4} value={nf.cfop} onChange={setN('cfop')} />
          </Field>
          <Field label={t('nf.ipi')} error={f('transportNf.ipiValue')}>
            <input className="input" inputMode="decimal" value={nf.ipiValue} onChange={setN('ipiValue')} />
          </Field>
          <Field label={t('nf.icms')} error={f('transportNf.icmsValue')}>
            <input className="input" inputMode="decimal" value={nf.icmsValue} onChange={setN('icmsValue')} />
          </Field>
          <Field label={t('nf.total')} error={f('transportNf.totalValue')}>
            <input className="input" inputMode="decimal" value={nf.totalValue} onChange={setN('totalValue')} />
          </Field>
        </div>
      )}

      {kind === 'dta' && (
        <>
          <h3 className="ext-h3">{t('reg.sectionDta')}</h3>
          <div className="form-grid">
            <Field label={t('reg.dtaDate')}>
              <input className="input" type="date" value={dta.dtaDate} onChange={(e) => setDta((x) => ({ ...x, dtaDate: e.target.value }))} />
            </Field>
            <Field label={t('reg.storage')}>
              <select className="input" value={dta.storage} onChange={(e) => setDta((x) => ({ ...x, storage: e.target.value }))}>
                <option value="yard">{t('reg.storageYard')}</option>
                <option value="warehouse">{t('reg.storageWarehouse')}</option>
              </select>
            </Field>
            <Field label={t('reg.cif')}>
              <span className="input-row">
                <select className="input" value={dta.currency} onChange={(e) => setDta((x) => ({ ...x, currency: e.target.value }))} style={{ maxWidth: 90 }}>
                  <option value="USD">US$</option>
                  <option value="BRL">R$</option>
                </select>
                <input className="input" inputMode="decimal" value={dta.cifValue} onChange={(e) => setDta((x) => ({ ...x, cifValue: e.target.value }))} />
              </span>
            </Field>
            <div className="field field--wide check-grid">
              {(['rail', 'trading', 'oea'] as const).map((k) => (
                <label key={k} className="check small">
                  <input type="checkbox" checked={dta[k]} onChange={(e) => setDta((x) => ({ ...x, [k]: e.target.checked }))} /> {t(`reg.dta.${k}`)}
                </label>
              ))}
            </div>
          </div>
        </>
      )}
      <div className="form-grid">
        {(kind === 'dta' || kind === 'breakbulk_import') && (
          <div className="field field--wide">
            <label className="check">
              <input type="checkbox" checked={express} onChange={(e) => setExpress(e.target.checked)} /> {t('reg.express')}
            </label>
          </div>
        )}
        <Field label={t('reg.notes')} error={f('notes')} wide>
          <textarea className="input" rows={2} maxLength={200} value={v.notes} onChange={set('notes')} />
        </Field>
      </div>
      <p className="small muted">{t('reg.securityNote')}</p>
      <div className="ext-filters__actions">
        <button type="button" className="btn btn-primary" disabled={busy || !doc} onClick={() => void save()}>
          {busy ? tAll('common.loading') : t('reg.save')}
        </button>
      </div>
    </Drawer>
  );
}

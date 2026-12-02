'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import {
  CERT_TYPES,
  DRIVER_DOC_TYPES,
  type DriverDetail,
  type PortalDrivers,
  type PortalGateState,
  type PortalOverview,
  type PortalVehicles,
  type VehicleDetail,
} from '@docka/shared';
import ExpiryBadge from '@/components/registry/ExpiryBadge';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Link } from '@/i18n/navigation';
import { apiRequest, apiUpload } from '@/lib/api';
import { addDays, hm, todayIn } from '../slots/ztime';
import { TZ, errText, useFacilityDay } from '../operations/useFacilityDay';
import { PortalDriverDrawer, PortalVehicleDrawer } from './PortalDrawers';
import PortalUsersCard from './PortalUsers';

const TABS = ['all', 'now', 'next', 'done', 'issues'] as const;
type Tab = (typeof TABS)[number];
const IN_TAB: Record<Tab, PortalGateState[]> = {
  all: ['scheduled', 'pre_gate', 'in_terminal', 'done', 'no_show', 'cancelled', 'rejected'],
  now: ['pre_gate', 'in_terminal'],
  next: ['scheduled'],
  done: ['done'],
  issues: ['no_show', 'cancelled', 'rejected'],
};
const PAGE = 40;

export default function PortalScreen({ defaultFacilityId, canBook, canUsers = false }: { defaultFacilityId: string | null; canBook: boolean; canUsers?: boolean }) {
  const t = useTranslations('portal');
  const tO = useTranslations('operations');
  const tAll = useTranslations();
  const fmt = useFormatter();
  const tr = useTr();
  const [toast, setToast] = useToast();
  const { locale, facilities, facilityId, setFacilityId, date, setDate, board } = useFacilityDay<PortalOverview>(defaultFacilityId, '/portal');
  const d = board.data;
  const tz = d?.timezone ?? TZ;
  const drivers = useLoader<PortalDrivers>(() => apiRequest(locale, '/portal/drivers'), [locale]);
  const vehicles = useLoader<PortalVehicles>(() => apiRequest(locale, '/portal/vehicles'), [locale]);

  const [tab, setTab] = useState<Tab>('all');
  const [shown, setShown] = useState(PAGE);
  const [section, setSection] = useState<'drivers' | 'vehicles'>('drivers');
  const [driverSel, setDriverSel] = useState<string | null>(null);
  const [vehicleSel, setVehicleSel] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'driver' | 'vehicle' | null>(null);
  useEffect(() => setShown(PAGE), [tab, date, facilityId]);

  const appts = d?.appointments ?? [];
  const rows = useMemo(() => appts.filter((a) => IN_TAB[tab].includes(a.state)), [appts, tab]);
  const num = (n: number) => fmt.number(n);
  const k = d?.kpis;
  const att = d?.attention;
  const kpis = k
    ? [
        { key: 'today', value: num(k.today), note: t('kpi.todayNote', { done: k.done }) },
        { key: 'inTerminal', value: num(k.inTerminal), note: t('kpi.inTerminalNote') },
        { key: 'turn', value: k.avgTurnMin === null ? '—' : `${k.avgTurnMin} min`, note: t('kpi.turnNote') },
        { key: 'next7', value: num(k.next7), note: t('kpi.next7Note') },
        { key: 'noShow', value: num(k.noShow30), note: t('kpi.noShowNote'), warn: k.noShow30 > 0 },
        { key: 'pending', value: num(k.pending), note: k.pending ? t('kpi.pendingNote') : t('kpi.pendingNone'), warn: k.pending > 0 },
      ]
    : [];
  const maxDay = Math.max(1, ...(d?.days ?? []).map((x) => x.count));
  const dayLabel = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00`), { weekday: 'short', day: '2-digit', month: '2-digit' });
  const when = (iso: string) => fmt.dateTime(new Date(iso), { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz });

  const driverDetail = useLoader<DriverDetail | null>(() => (driverSel ? apiRequest(locale, `/portal/drivers/${driverSel}`) : Promise.resolve(null)), [locale, driverSel]);
  const vehicleDetail = useLoader<VehicleDetail | null>(() => (vehicleSel ? apiRequest(locale, `/portal/vehicles/${vehicleSel}`) : Promise.resolve(null)), [locale, vehicleSel]);

  const reloadAll = async () => {
    await Promise.all([board.reload(), drivers.reload(), vehicles.reload(), driverDetail.reload(), vehicleDetail.reload()]);
  };

  return (
    <section className="content content--wide ops">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            {d ? `${d.company.name} · ${d.company.legalName}${d.company.cnpj ? ` · CNPJ ${d.company.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')}` : ''}` : t('subtitle')} ·{' '}
            {fmt.dateTime(new Date(`${date}T12:00:00`), { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })}
          </p>
        </div>
        <div className="page-head__actions">
          <label className="inline-field">
            <span>{tAll('catalog.common.facility')}</span>
            <select className="input" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
              {facilities.data?.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <div className="day-nav">
            <button type="button" className="btn btn-small" aria-label={tO('prevDay')} onClick={() => setDate(addDays(date, -1))}>
              ‹
            </button>
            <button type="button" className="btn btn-small" disabled={date === todayIn(tz)} onClick={() => setDate(todayIn(tz))}>
              {tAll('common.today')}
            </button>
            <button type="button" className="btn btn-small" aria-label={tO('nextDay')} onClick={() => setDate(addDays(date, 1))}>
              ›
            </button>
          </div>
          {canBook && (
            <Link className="btn btn-primary" href="/agendamentos">
              {t('book')}
            </Link>
          )}
        </div>
      </div>
      {(facilities.error || board.error) && <div className="alert alert-error">{tr((facilities.error ?? board.error)!)}</div>}
      {d && d.company.status !== 'active' && <div className="alert alert-error">{t('companyStatus', { status: tAll(`companies.status.${d.company.status}` as never) })}</div>}

      {d && (
        <>
          <div className="dash-kpis">
            {kpis.map((x) => (
              <div key={x.key} className="card kpi">
                <div className="muted small">{t(`kpi.${x.key}`)}</div>
                <div className={`kpi__value${x.warn ? ' kpi__value--warn' : ''}`}>{x.value}</div>
                <div className={`small kpi__note${x.warn ? ' kpi__note--warn' : ''}`}>{x.note}</div>
              </div>
            ))}
          </div>

          <div className="pt-top">
            <div className="card dash-card">
              <div className="dash-card__head">
                <div>
                  <strong>{t('notices.title')}</strong>
                  <div className="muted small">{t('notices.hint')}</div>
                </div>
              </div>
              {d.notices.length === 0 ? (
                <p className="muted pad">{t('notices.none')}</p>
              ) : (
                <ul className="pt-notices">
                  {d.notices.map((n) => (
                    <li key={n.id} className={`pt-notice pt-notice--${n.kind}`}>
                      <strong>{t(`notices.kind.${n.kind}`, { value: n.value ?? 0 })}</strong>
                      <span className="small">
                        {when(n.from)} – {hm(n.to, tz)}
                        {n.operation ? ` · ${n.operation}` : ''}
                      </span>
                      {n.reason && <span className="small muted">{n.reason}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card dash-card">
              <div className="dash-card__head">
                <div>
                  <strong>{t('days.title')}</strong>
                  <div className="muted small">{t('days.hint')}</div>
                </div>
              </div>
              <div className="pt-days" role="list">
                {d.days.map((x) => (
                  <div key={x.date} className="pt-day" role="listitem" aria-label={`${dayLabel(x.date)}: ${t('days.count', { count: x.count })}`}>
                    <span className="pt-day__value">{x.count}</span>
                    <span className="pt-day__bar">
                      <i style={{ height: `${Math.round((x.count / maxDay) * 100)}%` }} />
                    </span>
                    <span className="small">{dayLabel(x.date)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="card dash-card">
              <div className="dash-card__head">
                <div>
                  <strong>{t('attention.title')}</strong>
                  <div className="muted small">{t('attention.hint')}</div>
                </div>
              </div>
              <ul className="pt-attn">
                {att &&
                  (
                    [
                      ['driversPending', 'drivers'],
                      ['driversRejected', 'drivers'],
                      ['driversExpiring', 'drivers'],
                      ['vehiclesExpired', 'vehicles'],
                      ['vehiclesExpiring', 'vehicles'],
                    ] as const
                  ).map(([key, sec]) => (
                    <li key={key} className={att[key] ? 'pt-attn--on' : undefined}>
                      <button type="button" className="link-button" onClick={() => setSection(sec)}>
                        {t(`attention.${key}`, { count: att[key] })}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          </div>

          {/* agendamentos do dia */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <strong>{t('appts.title')}</strong>
              <div className="type-chips" role="tablist" aria-label={t('appts.title')}>
                {TABS.map((x) => (
                  <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(x)}>
                    {t(`appts.tabs.${x}`)} <span className="muted">{appts.filter((a) => IN_TAB[x].includes(a.state)).length}</span>
                  </button>
                ))}
              </div>
            </div>
            {rows.length === 0 ? (
              <p className="muted pad">{appts.length ? tAll('common.noResults') : t('appts.empty')}</p>
            ) : (
              <div className="table-wrap">
                <table className="table table--compact">
                  <thead>
                    <tr>
                      <th>{t('appts.window')}</th>
                      <th>{t('appts.reference')}</th>
                      <th>{t('appts.operation')}</th>
                      <th>{t('appts.driver')}</th>
                      <th>{t('appts.units')}</th>
                      <th>{t('appts.gate')}</th>
                      <th>{t('appts.state')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, shown).map((a) => (
                      <tr key={a.id}>
                        <td className="nowrap">
                          {hm(a.startsAt, tz)}–{hm(a.endsAt, tz)}
                        </td>
                        <td>
                          <Link className="mono strong" href={`/agendamentos?date=${date}&id=${a.id}&q=${encodeURIComponent(a.reference)}`}>
                            {a.reference}
                          </Link>
                        </td>
                        <td className="small">{a.operation}</td>
                        <td>
                          {a.driver ?? '—'}
                          <div className="muted small mono">{[a.plate, a.trailerPlate].filter(Boolean).join(' / ') || '—'}</div>
                        </td>
                        <td className="small mono">{a.units ?? '—'}</td>
                        <td className="small nowrap">
                          {a.preGateAt ? `${t('appts.preGate')} ${hm(a.preGateAt, tz)}` : '—'}
                          {a.gateInAt && <div>{t('appts.in', { time: hm(a.gateInAt, tz) })}</div>}
                          {a.gateOutAt && (
                            <div>
                              {t('appts.out', { time: hm(a.gateOutAt, tz) })}
                              {a.turnTimeMin !== null ? ` · ${a.turnTimeMin} min` : ''}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className={`badge badge--pt-${a.state}`}>{t(`state.${a.state}`)}</span>
                          {a.rejectReason && <div className="small warn-text">{a.rejectReason}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length > shown && (
                  <div className="pad">
                    <button type="button" className="btn btn-small" onClick={() => setShown(shown + PAGE)}>
                      {t('appts.more', { count: rows.length - shown })}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* frota e motoristas */}
          <div className="card dash-card">
            <div className="dash-card__head">
              <div className="type-chips" role="tablist" aria-label={t('fleet.title')}>
                {(['drivers', 'vehicles'] as const).map((x) => (
                  <button key={x} type="button" role="tab" aria-selected={section === x} className={section === x ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setSection(x)}>
                    {t(`fleet.${x}`)} <span className="muted">{(x === 'drivers' ? drivers.data?.items.length : vehicles.data?.items.length) ?? 0}</span>
                  </button>
                ))}
              </div>
              <button type="button" className="btn btn-small btn-primary" onClick={() => setDrawer(section === 'drivers' ? 'driver' : 'vehicle')}>
                + {t(section === 'drivers' ? 'drivers.new' : 'vehicles.new')}
              </button>
            </div>
            <div className="intg-split wh-split">
              <div className="table-wrap">
                {section === 'drivers' ? (
                  !drivers.data?.items.length ? (
                    <p className="muted pad">{t('drivers.empty')}</p>
                  ) : (
                    <table className="table table--compact">
                      <thead>
                        <tr>
                          <th>{tAll('drivers.fields.fullName')}</th>
                          <th>{t('drivers.document')}</th>
                          <th>{tAll('drivers.fields.cnhExpiresOn')}</th>
                          <th>{tAll('drivers.fields.identityStatus')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {drivers.data.items.map((x) => (
                          <tr key={x.id} className={x.id === driverSel ? 'is-on' : undefined} tabIndex={0} onClick={() => setDriverSel(x.id)} onKeyDown={(e) => e.key === 'Enter' && setDriverSel(x.id)}>
                            <td className="strong">{x.fullName}</td>
                            <td className="small mono">
                              {x.cpf ? `CPF ${x.cpf.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')}` : `${x.idDocumentType} ${x.idDocumentNumber}`}
                            </td>
                            <td>
                              <ExpiryBadge date={x.cnhExpiresOn} compact />
                              <div className="small muted">{x.cnhCategory ? t('drivers.category', { cat: x.cnhCategory }) : ''}</div>
                            </td>
                            <td>
                              <span className={`badge badge--id-${x.identityStatus}`}>{tAll(`drivers.identity.${x.identityStatus}`)}</span>
                              {x.pendingDocs > 0 && <div className="small muted">{t('drivers.pendingDocs', { count: x.pendingDocs })}</div>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )
                ) : !vehicles.data?.items.length ? (
                  <p className="muted pad">{t('vehicles.empty')}</p>
                ) : (
                  <table className="table table--compact">
                    <thead>
                      <tr>
                        <th>{tAll('vehicles.fields.plate')}</th>
                        <th>{tAll('vehicles.fields.type')}</th>
                        <th>{t('vehicles.nextExpiry')}</th>
                        <th>{tAll('vehicles.fields.status')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vehicles.data.items.map((x) => (
                        <tr key={x.id} className={x.id === vehicleSel ? 'is-on' : undefined} tabIndex={0} onClick={() => setVehicleSel(x.id)} onKeyDown={(e) => e.key === 'Enter' && setVehicleSel(x.id)}>
                          <td className="strong mono">{x.plate}</td>
                          <td className="small">
                            {tAll(`vehicles.types.${x.type}` as never)}
                            <div className="muted">{tAll(`vehicles.kinds.${x.kind}`)}</div>
                          </td>
                          <td>
                            {x.nextExpiry ? (
                              <>
                                <span className="small">{tAll(`vehicles.certTypes.${x.nextExpiry.certType}`)}</span> <ExpiryBadge date={x.nextExpiry.validUntil} compact />
                              </>
                            ) : (
                              <span className="small muted">{t('vehicles.noCerts')}</span>
                            )}
                          </td>
                          <td className="small">{tAll(`vehicles.status.${x.status}` as never)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="intg-detail wh-detail">
                {section === 'drivers' ? (
                  driverDetail.data ? (
                    <DriverPanel d={driverDetail.data} locale={locale} onDone={async (msg) => (setToast(msg), await reloadAll())} onError={(e) => setToast(errText(e, tr))} />
                  ) : (
                    <p className="muted small">{t('drivers.pick')}</p>
                  )
                ) : vehicleDetail.data ? (
                  <VehiclePanel v={vehicleDetail.data} locale={locale} onDone={async (msg) => (setToast(msg), await reloadAll())} onError={(e) => setToast(errText(e, tr))} />
                ) : (
                  <p className="muted small">{t('vehicles.pick')}</p>
                )}
              </div>
            </div>
          </div>
          {canUsers && <PortalUsersCard onToast={setToast} />}
          <p className="small muted">{t('footNote')}</p>
        </>
      )}

      {drawer === 'driver' && (
        <PortalDriverDrawer
          onClose={() => setDrawer(null)}
          onSaved={async (x) => {
            setDrawer(null);
            setToast(x.linked ? t('drivers.linked', { name: x.fullName }) : t('drivers.created', { name: x.fullName }));
            setSection('drivers');
            setDriverSel(x.id);
            await reloadAll();
          }}
        />
      )}
      {drawer === 'vehicle' && (
        <PortalVehicleDrawer
          onClose={() => setDrawer(null)}
          onSaved={async (x) => {
            setDrawer(null);
            setToast(t('vehicles.created', { plate: x.plate }));
            setSection('vehicles');
            setVehicleSel(x.id);
            await reloadAll();
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}

/** Motorista selecionado: dados, documentos enviados e envio de um novo documento. */
function DriverPanel({ d, locale, onDone, onError }: { d: DriverDetail; locale: string; onDone: (msg: string) => Promise<void>; onError: (e: unknown) => void }) {
  const t = useTranslations('portal');
  const tAll = useTranslations();
  const fmt = useFormatter();
  const [docType, setDocType] = useState<string>(d.nationality === 'BR' ? 'cnh' : 'foreign_license');
  const [expiresOn, setExpiresOn] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [key, setKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append('docType', docType);
      if (expiresOn) form.append('expiresOn', expiresOn);
      form.append('file', file);
      await apiUpload(locale, `/portal/drivers/${d.id}/documents`, form);
      setFile(null);
      setExpiresOn('');
      setKey((k) => k + 1);
      await onDone(t('drivers.docSent'));
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };
  const docs = d.documents.filter((x) => x.current);
  return (
    <div className="stack">
      <div className="intg-detail__head">
        <div>
          <div className="small muted">{t('drivers.selected')}</div>
          <div className="strong">{d.fullName}</div>
          <div className="small muted">
            {tAll('drivers.fields.phone')}: {d.phone}
          </div>
        </div>
        <span className={`badge badge--id-${d.identityStatus}`}>{tAll(`drivers.identity.${d.identityStatus}`)}</span>
      </div>
      {d.identityStatus !== 'verified' && <p className="small warn-text">{t(`drivers.review.${d.identityStatus}`)}</p>}
      <dl className="wh-dl">
        <dt>{tAll('drivers.fields.cnhNumber')}</dt>
        <dd className="mono">
          {d.cnhNumber} · {d.cnhCategory ?? '—'}
        </dd>
        <dt>{tAll('drivers.fields.cnhExpiresOn')}</dt>
        <dd>
          <ExpiryBadge date={d.cnhExpiresOn} />
        </dd>
        <dt>{t('drivers.mopp')}</dt>
        <dd>
          <ExpiryBadge date={d.moppExpiresOn} />
        </dd>
      </dl>
      <div>
        <div className="small strong">{t('drivers.docs')}</div>
        {docs.length === 0 ? (
          <p className="small muted">{t('drivers.noDocs')}</p>
        ) : (
          <ul className="pt-docs">
            {docs.map((x) => (
              <li key={x.id}>
                <span>
                  <a href={`/api/portal/drivers/${d.id}/documents/${x.id}/file`} target="_blank" rel="noopener noreferrer">
                    {tAll(`drivers.docTypes.${x.docType}`)}
                  </a>
                  <span className="small muted"> · {fmt.dateTime(new Date(x.createdAt), { dateStyle: 'short' })}</span>
                </span>
                <span className={`badge badge--review-${x.reviewStatus}`}>{t(`drivers.docStatus.${x.reviewStatus}`)}</span>
                {x.reviewStatus === 'rejected' && x.rejectionReason && (
                  <span className="small warn-text">
                    {tAll(`drivers.reasons.${x.rejectionReason}` as never)}
                    {x.rejectionNote ? ` – ${x.rejectionNote}` : ''}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="pt-upload">
        <strong className="small">{t('drivers.sendDoc')}</strong>
        <select className="input input--small" value={docType} aria-label={t('drivers.docType')} onChange={(e) => setDocType(e.target.value)}>
          {DRIVER_DOC_TYPES.map((x) => (
            <option key={x} value={x}>
              {tAll(`drivers.docTypes.${x}`)}
            </option>
          ))}
        </select>
        <input className="input input--small" type="date" value={expiresOn} aria-label={t('drivers.expiresOn')} title={t('drivers.expiresOn')} onChange={(e) => setExpiresOn(e.target.value)} />
        <input key={key} className="input input--small" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" aria-label={t('file')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button type="button" className="btn btn-small btn-primary" disabled={busy || !file} onClick={() => void send()}>
          {t('send')}
        </button>
      </div>
    </div>
  );
}

/** Veículo selecionado: certificados e envio de um novo (CRLV, CIPP…). */
function VehiclePanel({ v, locale, onDone, onError }: { v: VehicleDetail; locale: string; onDone: (msg: string) => Promise<void>; onError: (e: unknown) => void }) {
  const t = useTranslations('portal');
  const tAll = useTranslations();
  const [certType, setCertType] = useState<string>('CRLV');
  const [number, setNumber] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [key, setKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('certType', certType);
      if (number.trim()) form.append('number', number.trim());
      form.append('validUntil', validUntil);
      if (file) form.append('file', file);
      await apiUpload(locale, `/portal/vehicles/${v.id}/certificates`, form);
      setNumber('');
      setValidUntil('');
      setFile(null);
      setKey((k) => k + 1);
      await onDone(t('vehicles.certSent'));
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <div className="intg-detail__head">
        <div>
          <div className="small muted">{tAll(`vehicles.kinds.${v.kind}`)}</div>
          <div className="strong mono">{v.plate}</div>
          <div className="small muted">{tAll(`vehicles.types.${v.type}` as never)}</div>
        </div>
      </div>
      <div>
        <div className="small strong">{t('vehicles.certs')}</div>
        {v.certificates.length === 0 ? (
          <p className="small muted">{t('vehicles.noCerts')}</p>
        ) : (
          <ul className="pt-docs">
            {v.certificates.map((c) => (
              <li key={c.id}>
                <span>
                  {tAll(`vehicles.certTypes.${c.certType}`)}
                  {c.number ? <span className="small muted mono"> · {c.number}</span> : null}
                </span>
                <ExpiryBadge date={c.validUntil} compact />
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="pt-upload">
        <strong className="small">{t('vehicles.sendCert')}</strong>
        <select className="input input--small" value={certType} aria-label={t('vehicles.certType')} onChange={(e) => setCertType(e.target.value)}>
          {CERT_TYPES.map((x) => (
            <option key={x} value={x}>
              {tAll(`vehicles.certTypes.${x}`)}
            </option>
          ))}
        </select>
        <input className="input input--small" value={number} maxLength={40} placeholder={t('vehicles.certNumber')} aria-label={t('vehicles.certNumber')} onChange={(e) => setNumber(e.target.value)} />
        <input className="input input--small" type="date" value={validUntil} aria-label={t('vehicles.validUntil')} title={t('vehicles.validUntil')} onChange={(e) => setValidUntil(e.target.value)} />
        <input key={key} className="input input--small" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" aria-label={t('file')} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button type="button" className="btn btn-small btn-primary" disabled={busy || !validUntil} onClick={() => void send()}>
          {t('send')}
        </button>
      </div>
    </div>
  );
}

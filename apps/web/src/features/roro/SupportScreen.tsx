'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { ASSET_KINDS, COMPETENCES, type Certification, type RoroFacility, type SupportAsset } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer } from '@/features/sav/ui';
import type { RoroMe } from './RoroApp';
import { useDt } from './ServicesScreen';
import { Field, useApiErrors } from './ui';

type Move = 'in' | 'out' | 'checkout' | 'return' | 'maintenance';

/** Apoio: boosters, ferramentas e consumíveis do pátio; habilitações da equipe com validade. */
export default function SupportScreen({ facility, me }: { facility: RoroFacility; me: RoroMe }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const dt = useDt();
  const [toast, showToast] = useToast();
  const assets = useLoader<SupportAsset[]>(() => apiRequest(locale, `/roro/support/assets?facilityId=${facility.id}`), [locale, facility.id]);
  const certs = useLoader<Certification[]>(() => apiRequest(locale, `/roro/support/certifications?facilityId=${facility.id}`), [locale, facility.id]);
  const manage = me.permissions.includes('roro.assets');
  const exec = manage || me.permissions.includes('roro.execute');
  const [panel, setPanel] = useState<null | 'asset' | 'cert' | { move: Move; a: SupportAsset } | { edit: Certification }>(null);
  const done = (msg: string) => {
    setPanel(null);
    showToast(msg);
    void assets.reload();
    void certs.reload();
  };
  const actions = (a: SupportAsset): Move[] =>
    a.kind === 'consumable'
      ? manage
        ? ['in', 'out']
        : []
      : a.status === 'available'
        ? ([exec && 'checkout', manage && 'maintenance'].filter(Boolean) as Move[])
        : a.status === 'in_use'
          ? exec
            ? ['return']
            : []
          : manage
            ? ['return']
            : [];
  return (
    <>
      <section className="roro-support">
        <div className="ext-filters">
          <h2 className="ext-h3">{t('support.assets')}</h2>
          {manage && (
            <button type="button" className="btn btn-primary" onClick={() => setPanel('asset')}>
              {t('support.addAsset')}
            </button>
          )}
        </div>
        {assets.error && <div className="alert alert-error">{tr(assets.error)}</div>}
        <div className="card table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('support.code')}</th>
                <th>{t('support.name')}</th>
                <th>{t('support.kind')}</th>
                <th>{t('support.stock')}</th>
                <th>{t('support.lastMove')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {assets.data?.map((a) => (
                <tr key={a.id} className={a.low || a.status === 'maintenance' ? 'roro-row--warn' : undefined}>
                  <td className="mono">{a.code}</td>
                  <td>{a.name}</td>
                  <td>{t(`support.kinds.${a.kind}`)}</td>
                  <td>
                    {a.kind === 'consumable' ? (
                      <>
                        {fmt.number(a.qty)} {a.unit ?? ''}
                        {a.low && <span className="badge roro-svc roro-svc--refused"> {t('support.low', { min: fmt.number(a.minQty ?? 0) })}</span>}
                      </>
                    ) : (
                      <>
                        <span className={`badge roro-svc roro-svc--${a.status === 'available' ? 'done' : a.status === 'in_use' ? 'in_progress' : 'refused'}`}>{t(`support.statuses.${a.status}`)}</span>
                        {a.holder && <div className="muted small">{t('support.with', { holder: a.holder, date: dt(a.holderAt) })}</div>}
                      </>
                    )}
                  </td>
                  <td className="small muted">
                    {a.moves[0] ? `${t(`support.moves.${a.moves[0].kind}`)}${a.moves[0].qty != null ? ` ${fmt.number(a.moves[0].qty)}` : ''} · ${dt(a.moves[0].at)}${a.moves[0].reason ? ` · ${a.moves[0].reason}` : ''}` : '—'}
                  </td>
                  <td>
                    <div className="roro-actions">
                      {actions(a).map((m) => (
                        <button key={m} type="button" className="btn btn-small" onClick={() => setPanel({ move: m, a })}>
                          {t(`support.actions.${m}`)}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="roro-support">
        <div className="ext-filters">
          <h2 className="ext-h3">{t('support.certifications')}</h2>
          {certs.data && (
            <span className="small muted">
              {t('support.certSummary', { expired: certs.data.filter((c) => c.state === 'expired').length, expiring: certs.data.filter((c) => c.state === 'expiring').length })}
            </span>
          )}
          {manage && (
            <button type="button" className="btn btn-primary" onClick={() => setPanel('cert')}>
              {t('support.addCert')}
            </button>
          )}
        </div>
        <div className="card table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('support.person')}</th>
                <th>{t('support.competence')}</th>
                <th>{t('support.document')}</th>
                <th>{t('support.validUntil')}</th>
                <th>{t('support.certState')}</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {certs.data?.map((c) => (
                <tr key={c.id} className={c.state !== 'valid' ? 'roro-row--warn' : undefined}>
                  <td>
                    {c.personName}
                    {c.personDoc && <div className="muted small">{c.personDoc}</div>}
                  </td>
                  <td>{t(`support.competences.${c.competence}`)}</td>
                  <td className="mono small">{c.documentNo ?? '—'}</td>
                  <td>{fmt.dateTime(new Date(`${c.validUntil}T12:00:00`), { dateStyle: 'short' })}</td>
                  <td>
                    <span className={`badge roro-cert roro-cert--${c.state}`}>{t(`support.certStates.${c.state}`, { days: Math.abs(c.days) })}</span>
                  </td>
                  {manage && (
                    <td>
                      <button type="button" className="btn btn-small" onClick={() => setPanel({ edit: c })}>
                        {t('support.renew')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {panel === 'asset' && (
        <Drawer title={t('support.addAsset')} onClose={() => setPanel(null)} closeLabel={t('cancel')}>
          <AssetForm facilityId={facility.id} onDone={(code) => done(t('support.toast.assetAdded', { code }))} />
        </Drawer>
      )}
      {panel === 'cert' && (
        <Drawer title={t('support.addCert')} onClose={() => setPanel(null)} closeLabel={t('cancel')}>
          <CertForm facilityId={facility.id} onDone={(name) => done(t('support.toast.certSaved', { name }))} />
        </Drawer>
      )}
      {panel && typeof panel === 'object' && 'edit' in panel && (
        <Drawer title={panel.edit.personName} sub={t(`support.competences.${panel.edit.competence}`)} onClose={() => setPanel(null)} closeLabel={t('cancel')}>
          <CertForm facilityId={facility.id} cert={panel.edit} onDone={(name) => done(t('support.toast.certSaved', { name }))} />
        </Drawer>
      )}
      {panel && typeof panel === 'object' && 'move' in panel && (
        <Drawer title={`${panel.a.code} · ${panel.a.name}`} sub={t(`support.actions.${panel.move}`)} onClose={() => setPanel(null)} closeLabel={t('cancel')}>
          <MoveForm a={panel.a} kind={panel.move} onDone={() => done(t(`support.toast.${panel.move}`, { code: panel.a.code }))} />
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

function useSave(path: string, method: 'POST' | 'PATCH' = 'POST') {
  const locale = useLocale();
  const err = useApiErrors();
  const [busy, setBusy] = useState(false);
  const save = async (body: unknown, then: () => void) => {
    setBusy(true);
    err.clear();
    try {
      await apiRequest(locale, path, { method, body });
      then();
    } catch (e) {
      err.take(e);
    } finally {
      setBusy(false);
    }
  };
  return { err, busy, save };
}

function AssetForm({ facilityId, onDone }: { facilityId: string; onDone: (code: string) => void }) {
  const t = useTranslations('roro');
  const { err, busy, save } = useSave('/roro/support/assets');
  const [f, setF] = useState({ kind: 'jump_start', code: '', name: '', unit: '', qty: '', minQty: '', notes: '' });
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const cons = f.kind === 'consumable';
  return (
    <div className="roro-form">
      <div className="form-grid form-grid--flush">
        <Field label={t('support.kind')}>
          <select className="input" value={f.kind} onChange={up('kind')}>
            {ASSET_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`support.kinds.${k}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('support.code')} error={err.fields.code}>
          <input className="input mono" maxLength={20} value={f.code} onChange={(e) => setF((x) => ({ ...x, code: e.target.value.toUpperCase() }))} />
        </Field>
        <Field label={t('support.name')} error={err.fields.name} wide>
          <input className="input" maxLength={80} value={f.name} onChange={up('name')} />
        </Field>
        {cons && (
          <>
            <Field label={t('support.unit')}>
              <input className="input" maxLength={10} value={f.unit} onChange={up('unit')} />
            </Field>
            <Field label={t('support.qty')} error={err.fields.qty}>
              <input className="input" inputMode="decimal" value={f.qty} onChange={up('qty')} />
            </Field>
            <Field label={t('support.minQty')} error={err.fields.minQty}>
              <input className="input" inputMode="decimal" value={f.minQty} onChange={up('minQty')} />
            </Field>
          </>
        )}
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save({ facilityId, ...f, qty: cons ? f.qty || 0 : 1 }, () => onDone(f.code))}>
        {t('support.save')}
      </button>
    </div>
  );
}

function MoveForm({ a, kind, onDone }: { a: SupportAsset; kind: Move; onDone: () => void }) {
  const t = useTranslations('roro');
  const { err, busy, save } = useSave(`/roro/support/assets/${a.id}/moves`);
  const [f, setF] = useState({ qty: '', party: '', reason: '' });
  return (
    <div className="roro-form">
      <div className="form-grid form-grid--flush">
        {(kind === 'in' || kind === 'out') && (
          <Field label={`${t('support.qty')}${a.unit ? ` (${a.unit})` : ''}`} error={err.fields.qty}>
            <input className="input" inputMode="decimal" value={f.qty} onChange={(e) => setF((x) => ({ ...x, qty: e.target.value }))} />
          </Field>
        )}
        {kind === 'checkout' && (
          <Field label={t('support.party')} error={err.fields.party}>
            <input className="input" maxLength={80} value={f.party} onChange={(e) => setF((x) => ({ ...x, party: e.target.value }))} />
          </Field>
        )}
        <Field label={t('support.reason')} wide>
          <input className="input" maxLength={200} value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save({ kind, qty: f.qty || null, party: f.party || null, reason: f.reason || null }, onDone)}>
        {t(`support.actions.${kind}`)}
      </button>
    </div>
  );
}

function CertForm({ facilityId, cert, onDone }: { facilityId: string; cert?: Certification; onDone: (name: string) => void }) {
  const t = useTranslations('roro');
  const { err, busy, save } = useSave(cert ? `/roro/support/certifications/${cert.id}` : '/roro/support/certifications', cert ? 'PATCH' : 'POST');
  const [f, setF] = useState({
    personName: cert?.personName ?? '',
    personDoc: cert?.personDoc ?? '',
    competence: cert?.competence ?? 'ramp_driver',
    documentNo: cert?.documentNo ?? '',
    issuedOn: cert?.issuedOn ?? '',
    validUntil: cert?.validUntil ?? '',
    notes: cert?.notes ?? '',
  });
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <div className="roro-form">
      <div className="form-grid form-grid--flush">
        <Field label={t('support.person')} error={err.fields.personName}>
          <input className="input" maxLength={80} value={f.personName} onChange={up('personName')} />
        </Field>
        <Field label={t('support.personDoc')}>
          <input className="input" maxLength={30} value={f.personDoc} onChange={up('personDoc')} />
        </Field>
        <Field label={t('support.competence')}>
          <select className="input" value={f.competence} onChange={up('competence')}>
            {COMPETENCES.map((c) => (
              <option key={c} value={c}>
                {t(`support.competences.${c}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('support.document')}>
          <input className="input mono" maxLength={40} value={f.documentNo} onChange={up('documentNo')} />
        </Field>
        <Field label={t('support.issuedOn')} error={err.fields.issuedOn}>
          <input className="input" type="date" value={f.issuedOn} onChange={up('issuedOn')} />
        </Field>
        <Field label={t('support.validUntil')} error={err.fields.validUntil}>
          <input className="input" type="date" value={f.validUntil} onChange={up('validUntil')} />
        </Field>
      </div>
      {err.general && <div className="alert alert-error">{err.general}</div>}
      <div className="roro-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save(cert ? f : { facilityId, ...f }, () => onDone(f.personName))}>
          {t('support.save')}
        </button>
        {cert && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void save({ active: false }, () => onDone(f.personName))}>
            {t('support.deactivate')}
          </button>
        )}
      </div>
    </div>
  );
}

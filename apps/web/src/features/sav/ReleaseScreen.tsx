'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { AverbacaoRequest, DocFlag, Registration } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import { AverbacaoTable, AvStatus } from './AverbacoesScreen';
import { RegistrationDetail, RegistrationTable } from './RegistrationsScreen';
import { Drawer, Field } from './ui';

const TABS = ['registrations', 'averbacoes'] as const;
const REG_FILTERS = ['pending', 'open', 'all'] as const;
const AV_FILTERS = ['open', 'all'] as const;

/**
 * Liberação documental (terminal): confere os documentos de cada registro eletrônico (OK/NOK)
 * e decide as averbações pedidas pelos despachantes e transportadoras.
 */
export default function ReleaseScreen() {
  const t = useTranslations('sav');
  const tr = useTr();
  const locale = useLocale();
  const [toast, showToast] = useToast();
  const [tab, setTab] = useState<(typeof TABS)[number]>('registrations');
  const [regStatus, setRegStatus] = useState<(typeof REG_FILTERS)[number]>('pending');
  const [avStatus, setAvStatus] = useState<(typeof AV_FILTERS)[number]>('open');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const regs = useLoader<{ total: number; items: Registration[] }>(
    () => (tab === 'registrations' ? apiRequest(locale, `/sav/release/registrations?status=${regStatus}&q=${encodeURIComponent(dq)}`) : Promise.resolve({ total: 0, items: [] })),
    [locale, tab, regStatus, dq],
  );
  const avs = useLoader<{ total: number; items: AverbacaoRequest[] }>(
    () => (tab === 'averbacoes' ? apiRequest(locale, `/sav/release/averbacoes?status=${avStatus}&q=${encodeURIComponent(dq)}`) : Promise.resolve({ total: 0, items: [] })),
    [locale, tab, avStatus, dq],
  );
  const [reg, setReg] = useState<Registration | null>(null);
  const [av, setAv] = useState<AverbacaoRequest | null>(null);

  return (
    <>
      <div className="type-chips sav-tabs" role="tablist">
        {TABS.map((x) => (
          <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setTab(x)}>
            {t(`rel.tabs.${x}`)}
          </button>
        ))}
      </div>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('rel.search')} aria-label={t('rel.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="type-chips" role="tablist">
          {tab === 'registrations'
            ? REG_FILTERS.map((s) => (
                <button key={s} type="button" role="tab" aria-selected={regStatus === s} className={regStatus === s ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setRegStatus(s)}>
                  {t(`regFilter.${s}`)}
                </button>
              ))
            : AV_FILTERS.map((s) => (
                <button key={s} type="button" role="tab" aria-selected={avStatus === s} className={avStatus === s ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setAvStatus(s)}>
                  {t(`avFilter.${s}`)}
                </button>
              ))}
        </div>
      </div>
      {tab === 'registrations' ? (
        <>
          {regs.error && <div className="alert alert-error">{tr(regs.error)}</div>}
          <RegistrationTable rows={regs.data?.items} onOpen={setReg} carrierColumn />
        </>
      ) : (
        <>
          {avs.error && <div className="alert alert-error">{tr(avs.error)}</div>}
          <AverbacaoTable rows={avs.data?.items} onOpen={setAv} requester />
        </>
      )}
      {reg && (
        <FlagEditor
          r={reg}
          onClose={() => setReg(null)}
          onSaved={(r) => {
            setReg(r);
            showToast(t(r.status === 'released' ? 'rel.released' : 'rel.flagsSaved', { number: r.number }));
            void regs.reload();
          }}
        />
      )}
      {av && (
        <Decide
          a={av}
          onClose={() => setAv(null)}
          onSaved={(a) => {
            setAv(null);
            showToast(t(`rel.decided.${a.status === 'approved' ? 'approved' : a.status === 'denied' ? 'denied' : 'divergent'}`, { number: a.number }));
            void avs.reload();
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

function FlagEditor({ r, onClose, onSaved }: { r: Registration; onClose: () => void; onSaved: (r: Registration) => void }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const locale = useLocale();
  const [flags, setFlags] = useState<Partial<Record<DocFlag, 'ok' | 'nok' | null>>>({ ...r.flags });
  const [notes, setNotes] = useState(r.flagNotes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editable = r.status === 'pending' || r.status === 'released' || r.status === 'scheduled';

  const save = async (all?: 'ok') => {
    setBusy(true);
    setError(null);
    const body = all ? Object.fromEntries(r.requiredFlags.map((f) => [f, 'ok'])) : Object.fromEntries(r.requiredFlags.map((f) => [f, flags[f] ?? null]));
    try {
      const saved = await apiRequest<Registration>(locale, `/sav/release/registrations/${r.id}/flags`, { method: 'POST', body: { flags: body, notes: notes.trim() || null } });
      setFlags({ ...saved.flags });
      onSaved(saved);
    } catch (e) {
      setError(e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer title={`${r.number} · ${r.carrier.name}`} sub={`${t(`kinds.${r.kind}`)} · ${r.document.type} ${r.document.number}`} onClose={onClose} closeLabel={tAll('common.close')}>
      {error && <div className="alert alert-error">{error}</div>}
      {editable && (
        <div className="card pad">
          <h3 className="ext-h3">{t('rel.checkDocs')}</h3>
          <div className="sav-flag-editor">
            {r.requiredFlags.map((f) => (
              <div key={f} className="sav-flag-editor__row">
                <span>
                  <b className="mono">{f.toUpperCase()}</b> <span className="small muted">{t(`flags.${f}`)}</span>
                </span>
                <span className="seg" role="radiogroup" aria-label={t(`flags.${f}`)}>
                  {(['ok', 'nok', null] as const).map((v) => (
                    <button
                      key={String(v)}
                      type="button"
                      role="radio"
                      aria-checked={(flags[f] ?? null) === v}
                      className={`seg__btn${(flags[f] ?? null) === v ? ' seg__btn--on' : ''} sav-flag--${v ?? 'none'}`}
                      onClick={() => setFlags((x) => ({ ...x, [f]: v }))}
                    >
                      {v ? v.toUpperCase() : '—'}
                    </button>
                  ))}
                </span>
              </div>
            ))}
          </div>
          <Field label={t('rel.notes')} wide>
            <textarea className="input" rows={2} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="ext-filters__actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
              {t('rel.saveFlags')}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save('ok')}>
              {t('rel.allOk')}
            </button>
          </div>
        </div>
      )}
      <RegistrationDetail r={r} />
    </Drawer>
  );
}

function Decide({ a, onClose, onSaved }: { a: AverbacaoRequest; onClose: () => void; onSaved: (a: AverbacaoRequest) => void }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const [notes, setNotes] = useState('');
  const [transportReleased, setTransportReleased] = useState(true);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = a.status === 'requested' || a.status === 'divergent';

  const decide = async (decision: 'approved' | 'denied' | 'divergent') => {
    setBusy(true);
    setFields({});
    setError(null);
    try {
      onSaved(await apiRequest<AverbacaoRequest>(locale, `/sav/release/averbacoes/${a.id}/decide`, { method: 'POST', body: { decision, notes: notes.trim() || null, transportReleased } }));
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  const row = (label: string, value: React.ReactNode) =>
    value ? (
      <div>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    ) : null;

  return (
    <Drawer title={`${a.number} · ${t(`avKind.${a.kind}`)}`} sub={a.requester.name} onClose={onClose} closeLabel={tAll('common.close')}>
      <div className="sav-status-line">
        <AvStatus a={a} />
      </div>
      <dl className="facts small">
        {row(t('av.document'), <span className="mono">{`${a.docType} ${a.docNumber}`}</span>)}
        {row(t('av.importer'), `${a.importer.name} · ${a.importer.cnpj}`)}
        {row(t('av.presenceRef'), a.presenceRef)}
        {row(t('av.agentCnpj'), a.agentCnpj)}
        {row(t('av.reference'), a.reference)}
        {row(t('av.clearedOn'), a.clearedOn)}
        {a.kind === 'pci' && row(t('av.mode'), t(a.mode === 'rail' ? 'av.rail' : 'av.road'))}
        {row(t('av.carrierCnpj'), a.carrierCnpj)}
        {row(t('av.ceNumbers'), a.ceNumbers.length ? <span className="mono">{a.ceNumbers.join(' ')}</span> : null)}
        {row(t('av.containers'), a.containers.length ? <span className="mono">{a.containers.join(' ')}</span> : null)}
        {row(t('av.trading'), a.trading ? t('yes') : null)}
        {row(t('av.icmsLinked'), a.icmsLinked ? t('yes') : null)}
        {row(t('av.notes'), a.notes)}
        {row(t('rel.decisionNotes'), a.decisionNotes)}
      </dl>
      {open && (
        <div className="card pad">
          {error && <div className="alert alert-error">{error}</div>}
          <Field label={t('rel.decisionNotes')} wide error={fields.notes} hint={t('rel.notesHint')}>
            <textarea className="input" rows={2} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <label className="check small">
            <input type="checkbox" checked={transportReleased} onChange={(e) => setTransportReleased(e.target.checked)} /> {t('rel.transportReleased')}
          </label>
          <div className="ext-filters__actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void decide('divergent')}>
              {t('rel.divergent')}
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void decide('denied')}>
              {t('rel.deny')}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide('approved')}>
              {t('rel.approve')}
            </button>
          </div>
          {fields.notes && <p className="small field__error">{tr(fields.notes)}</p>}
        </div>
      )}
    </Drawer>
  );
}

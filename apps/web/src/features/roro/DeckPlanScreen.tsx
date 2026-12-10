'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { DeckPlanView, RampVisitRow } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import type { RoroMe } from './RoroApp';
import { Field, useApiErrors } from './ui';

type Lane = { id: string; code: string; hold: string; seq: number; lengthM: number | null; ceuCapacity: number | null; maxWeightT: number | null; noGo: boolean; used: number };
type Deck = { id: string; deckNo: number; name: string | null; heightM: number | null; maxHeightM: number | null; lanes: Lane[] };

/**
 * Plano de convés da escala: decks em abas, porões em colunas, faixas com ocupação.
 * Arraste o veículo conferido para a faixa (ou selecione o veículo e clique na faixa).
 */
export default function DeckPlanScreen({ visit, me, onBack, onToast }: { visit: RampVisitRow; me: RoroMe; onBack: () => void; onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const plan = useLoader<DeckPlanView>(() => apiRequest(locale, `/roro/ramp/visits/${visit.id}/deck-plan`), [locale, visit.id]);
  const [deckNo, setDeckNo] = useState<number | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [facing, setFacing] = useState<'fwd' | 'aft'>('fwd');
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const canStow = me.permissions.includes('roro.tally');
  const sup = me.permissions.includes('roro.ramp.supervise');
  const p = plan.data;
  const deck = p?.decks.find((d) => d.deckNo === deckNo) ?? p?.decks[0];

  const stow = async (vehicleId: string, laneId: string) => {
    setErr(null);
    try {
      await apiRequest(locale, `/roro/ramp/visits/${visit.id}/stow`, { method: 'POST', body: { vehicleId, laneId, facing } });
      setSel(null);
      void plan.reload();
      onToast(t('ramp.toast.stowed'));
    } catch (e) {
      setErr(e instanceof ApiFailure ? (e.error.fields ? Object.values(e.error.fields).map((c) => (c === e.error.code ? e.error.message : tr(c))).join(' ') : e.error.message) : tr('errors.generic'));
    }
  };

  if (editing) return <DeckEditor vesselId={p?.vesselId ?? visit.vesselId} vessel={visit.vessel} onBack={() => (setEditing(false), void plan.reload())} onToast={onToast} />;
  return (
    <div className="roro-deck">
      <div className="roro-actions">
        <button type="button" className="btn" onClick={onBack}>
          ‹ {t('ramp.back')}
        </button>
        <a className="btn" href={`/api/roro/ramp/visits/${visit.id}/stowage.pdf`} target="_blank" rel="noreferrer">
          {t('ramp.stowagePdf')}
        </a>
        <a className="btn" href={`/api/roro/ramp/visits/${visit.id}/stowage.csv`} download>
          {t('ramp.stowageCsv')}
        </a>
        {sup && (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            {t('ramp.editPlan')}
          </button>
        )}
      </div>
      {plan.error && <div className="alert alert-error">{tr(plan.error)}</div>}
      {p && (
        <>
          <div className="roro-node">
            <h2>
              {t('ramp.deckPlan')} · {p.vessel}
            </h2>
            <span className="muted small">
              {t('ramp.totals', { units: p.totals.units, t: fmt.number(p.totals.weightT) })}
              {p.totals.cgHeightM != null ? ` · ${t('ramp.cg')} ${fmt.number(p.totals.cgHeightM)} m` : ''}
            </span>
          </div>
          {p.decks.length === 0 ? (
            <div className="card pad empty">{sup ? t('ramp.noPlanSup') : t('ramp.noPlan')}</div>
          ) : (
            <>
              {canStow && p.unstowed.length > 0 && (
                <div className="card pad roro-unstowed">
                  <h3 className="ext-h3">{t('ramp.unstowedTitle', { n: p.unstowed.length })}</h3>
                  <p className="small muted">{t('ramp.unstowedHint')}</p>
                  <div className="roro-chips">
                    {p.unstowed.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData('text/plain', v.id)}
                        className={`roro-chip${sel === v.id ? ' roro-chip--sel' : ''}`}
                        onClick={() => setSel(sel === v.id ? null : v.id)}
                        aria-pressed={sel === v.id}
                      >
                        <b className="mono">{v.vin.slice(-6)}</b> {v.make ?? ''} {v.pod ? <span className="mono">· {v.pod}</span> : null}
                      </button>
                    ))}
                  </div>
                  <label className="inline-field">
                    <span>{t('ramp.facingLabel')}</span>
                    <select className="input" value={facing} onChange={(e) => setFacing(e.target.value as 'fwd' | 'aft')}>
                      <option value="fwd">{t('ramp.facing.fwd')}</option>
                      <option value="aft">{t('ramp.facing.aft')}</option>
                    </select>
                  </label>
                </div>
              )}
              {err && (
                <div className="alert alert-error" role="alert">
                  {err}
                </div>
              )}
              <div className="tabs roro-deck__tabs" role="tablist">
                {p.decks.map((d) => (
                  <button key={d.id} type="button" role="tab" aria-selected={deck?.id === d.id} className={`tab${deck?.id === d.id ? ' tab--active' : ''}`} onClick={() => setDeckNo(d.deckNo)}>
                    {t('ramp.deck')} {d.deckNo} <span className="small muted">({d.holds.reduce((a, h) => a + h.units, 0)})</span>
                  </button>
                ))}
              </div>
              {deck && (
                <div className="roro-deck__holds">
                  {deck.holds.map((h) => (
                    <div key={h.hold} className="roro-deck__hold">
                      <div className="roro-deck__hold-head">
                        <b>{h.hold}</b>
                        <span className="small muted">{t('ramp.holdSummary', { units: h.units, t: fmt.number(h.weightT), used: fmt.number(h.usedCeu), cap: fmt.number(h.ceuCapacity) })}</span>
                        {h.full && <span className="badge badge--blocked">{t('ramp.holdFull')}</span>}
                      </div>
                      {deck.lanes
                        .filter((l) => l.hold === h.hold)
                        .map((l) => (
                          <div
                            key={l.id}
                            className={`roro-deck__lane${l.noGo ? ' roro-deck__lane--nogo' : ''}${sel && !l.noGo ? ' roro-deck__lane--target' : ''}`}
                            onDragOver={(e) => !l.noGo && canStow && e.preventDefault()}
                            onDrop={(e) => {
                              e.preventDefault();
                              const id = e.dataTransfer.getData('text/plain');
                              if (id && !l.noGo) void stow(id, l.id);
                            }}
                            onClick={() => sel && !l.noGo && void stow(sel, l.id)}
                            role={sel && !l.noGo ? 'button' : undefined}
                            tabIndex={sel && !l.noGo ? 0 : undefined}
                            onKeyDown={(e) => e.key === 'Enter' && sel && !l.noGo && void stow(sel, l.id)}
                            aria-label={t('ramp.laneAria', { code: l.code, n: l.vehicles.length })}
                          >
                            <div className="roro-deck__lane-head">
                              <span className="mono">{l.code}</span>
                              {l.noGo ? (
                                <span className="badge badge--blocked">{t('ramp.noGo')}</span>
                              ) : (
                                <span className="small muted">
                                  {fmt.number(l.usedCeu)}/{l.ceuCapacity ?? '—'} CEU · {fmt.number(l.weightT)} t
                                </span>
                              )}
                            </div>
                            <div className="roro-bar">
                              <div className="roro-bar__fill" style={{ width: `${l.ceuCapacity ? Math.min(100, (l.usedCeu / l.ceuCapacity) * 100) : 0}%` }} />
                            </div>
                            <div className="roro-chips">
                              {l.vehicles.map((v) => (
                                <span key={v.id} className="roro-chip roro-chip--stowed" title={`${v.vin} · ${v.make ?? ''} ${v.model ?? ''}`}>
                                  {v.facing === 'fwd' ? '▲' : '▼'} <span className="mono">{v.vin.slice(-6)}</span> {v.pod ? <span className="mono small">{v.pod}</span> : null}
                                </span>
                              ))}
                            </div>
                          </div>
                        ))}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          {p.textual.length > 0 && (
            <div className="card pad">
              <h3 className="ext-h3">{t('ramp.textual')}</h3>
              <ul className="roro-imports">
                {p.textual.map((v) => (
                  <li key={v.vehicleId}>
                    <span className="mono">{v.vin}</span> · {v.make ?? ''} · {t('ramp.deck')} {v.deck ?? '—'} · {t('ramp.hold')} {v.hold ?? '—'}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Modelo do navio: decks e faixas por porão (vale para todas as escalas do navio). */
function DeckEditor({ vesselId, vessel, onBack, onToast }: { vesselId: string; vessel: string; onBack: () => void; onToast: (m: string) => void }) {
  const t = useTranslations('roro');
  const tr = useTr();
  const locale = useLocale();
  const decks = useLoader<Deck[]>(() => apiRequest(locale, `/roro/vessels/${vesselId}/decks`), [locale, vesselId]);
  const [d, setD] = useState({ deckNo: '', name: '', heightM: '', maxHeightM: '' });
  const [b, setB] = useState({ deckId: '', hold: 'H1', count: '4', lengthM: '60', ceuCapacity: '12', maxWeightT: '' });
  const errD = useApiErrors();
  const errB = useApiErrors();
  const addDeck = async () => {
    errD.clear();
    try {
      await apiRequest(locale, `/roro/vessels/${vesselId}/decks`, { method: 'POST', body: { ...d, heightM: d.heightM || null, maxHeightM: d.maxHeightM || null, name: d.name || null } });
      setD({ deckNo: '', name: '', heightM: '', maxHeightM: '' });
      void decks.reload();
      onToast(t('ramp.toast.saved'));
    } catch (e) {
      errD.take(e);
    }
  };
  const addLanes = async () => {
    errB.clear();
    try {
      await apiRequest(locale, '/roro/vessel-lanes/bulk', { method: 'POST', body: { ...b, lengthM: b.lengthM || null, ceuCapacity: b.ceuCapacity || null, maxWeightT: b.maxWeightT || null } });
      void decks.reload();
      onToast(t('ramp.toast.saved'));
    } catch (e) {
      errB.take(e);
    }
  };
  const toggle = async (l: Lane) => {
    try {
      await apiRequest(locale, `/roro/vessel-lanes/${l.id}`, { method: 'PATCH', body: { noGo: !l.noGo } });
      void decks.reload();
    } catch (e) {
      onToast(e instanceof ApiFailure ? e.error.message : tr('errors.generic'));
    }
  };
  const remove = async (l: Lane) => {
    try {
      await apiRequest(locale, `/roro/vessel-lanes/${l.id}`, { method: 'DELETE' });
      void decks.reload();
    } catch (e) {
      onToast(e instanceof ApiFailure ? e.error.message : tr('errors.generic'));
    }
  };
  return (
    <div className="roro-deck">
      <div className="roro-actions">
        <button type="button" className="btn" onClick={onBack}>
          ‹ {t('ramp.deckPlan')}
        </button>
      </div>
      <h2>
        {t('ramp.editPlan')} · {vessel}
      </h2>
      <p className="muted small">{t('ramp.editPlanHint')}</p>
      <div className="roro-op__grid">
        <div className="card pad">
          <h3 className="ext-h3">{t('ramp.addDeck')}</h3>
          <div className="form-grid form-grid--flush">
            <Field label={t('ramp.deckNo')} error={errD.fields.deckNo}>
              <input className="input num" maxLength={2} value={d.deckNo} onChange={(e) => setD((x) => ({ ...x, deckNo: e.target.value }))} />
            </Field>
            <Field label={t('yard.name')}>
              <input className="input" maxLength={40} value={d.name} onChange={(e) => setD((x) => ({ ...x, name: e.target.value }))} />
            </Field>
            <Field label={t('ramp.heightM')} error={errD.fields.heightM} hint={t('ramp.heightHint')}>
              <input className="input num" value={d.heightM} onChange={(e) => setD((x) => ({ ...x, heightM: e.target.value }))} />
            </Field>
            <Field label={t('ramp.maxHeightM')} error={errD.fields.maxHeightM}>
              <input className="input num" value={d.maxHeightM} onChange={(e) => setD((x) => ({ ...x, maxHeightM: e.target.value }))} />
            </Field>
          </div>
          {errD.general && <div className="alert alert-error">{errD.general}</div>}
          <button type="button" className="btn btn-primary" disabled={!d.deckNo} onClick={() => void addDeck()}>
            {t('ramp.saveDeck')}
          </button>
        </div>
        <div className="card pad">
          <h3 className="ext-h3">{t('ramp.addLanes')}</h3>
          <div className="form-grid form-grid--flush form-grid--3">
            <Field label={t('ramp.deck')} error={errB.fields.deckId}>
              <select className="input" value={b.deckId} onChange={(e) => setB((x) => ({ ...x, deckId: e.target.value }))}>
                <option value="">—</option>
                {decks.data?.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.deckNo}
                    {x.name ? ` · ${x.name}` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('ramp.hold')} error={errB.fields.hold}>
              <input className="input mono" maxLength={6} value={b.hold} onChange={(e) => setB((x) => ({ ...x, hold: e.target.value.toUpperCase() }))} />
            </Field>
            <Field label={t('ramp.laneCount')} error={errB.fields.count}>
              <input className="input num" maxLength={2} value={b.count} onChange={(e) => setB((x) => ({ ...x, count: e.target.value }))} />
            </Field>
            <Field label={t('yard.laneLengthM')} error={errB.fields.lengthM}>
              <input className="input num" value={b.lengthM} onChange={(e) => setB((x) => ({ ...x, lengthM: e.target.value }))} />
            </Field>
            <Field label={t('yard.ceuCapacity')} error={errB.fields.ceuCapacity}>
              <input className="input num" value={b.ceuCapacity} onChange={(e) => setB((x) => ({ ...x, ceuCapacity: e.target.value }))} />
            </Field>
            <Field label={t('ramp.maxWeightT')} error={errB.fields.maxWeightT}>
              <input className="input num" value={b.maxWeightT} onChange={(e) => setB((x) => ({ ...x, maxWeightT: e.target.value }))} />
            </Field>
          </div>
          {errB.general && <div className="alert alert-error">{errB.general}</div>}
          <button type="button" className="btn btn-primary" disabled={!b.deckId} onClick={() => void addLanes()}>
            {t('ramp.createLanes')}
          </button>
        </div>
      </div>
      {decks.data?.map((x) => (
        <div key={x.id} className="card pad roro-deck__edit">
          <h3 className="ext-h3">
            {t('ramp.deck')} {x.deckNo}
            {x.name ? ` · ${x.name}` : ''} <span className="small muted">{x.heightM != null ? `· ${x.heightM} m` : ''}</span>
          </h3>
          <table className="table table--compact">
            <thead>
              <tr>
                <th>{t('ramp.lane')}</th>
                <th>{t('ramp.hold')}</th>
                <th className="num">m</th>
                <th className="num">CEU</th>
                <th className="num">t</th>
                <th>{t('ramp.noGo')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {x.lanes.map((l) => (
                <tr key={l.id}>
                  <td className="mono">{l.code}</td>
                  <td className="mono">{l.hold}</td>
                  <td className="num">{l.lengthM ?? '—'}</td>
                  <td className="num">{l.ceuCapacity ?? '—'}</td>
                  <td className="num">{l.maxWeightT ?? '—'}</td>
                  <td>
                    <label className="check">
                      <input type="checkbox" checked={l.noGo} onChange={() => void toggle(l)} aria-label={t('ramp.noGo')} />
                    </label>
                  </td>
                  <td>
                    {l.used === 0 && (
                      <button type="button" className="btn btn-small" onClick={() => void remove(l)}>
                        {t('remove')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

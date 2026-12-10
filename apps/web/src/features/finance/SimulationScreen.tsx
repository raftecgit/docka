'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { SimulationInput, SimulationResult, StorageTariff } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';
import { Field, today } from '@/features/sav/ui';
import { useMoney } from './DocumentsScreen';

/** 1.234,56 ou 1234.56 → número (vazio = 0). */
const num = (s: string) => {
  const x = s.trim().replace(/\s/g, '');
  if (!x) return 0;
  return Number(x.includes(',') ? x.replace(/\./g, '').replace(',', '.') : x);
};

interface Saved {
  id: string;
  input: SimulationInput;
  result: SimulationResult;
  total: number;
  createdAt: string;
  by?: string | null;
}

/** Cálculo de armazenagem de importação (escopo 5.2.2 item 3), pela tabela do terminal. */
export default function SimulationScreen({ facilityId, staff }: { facilityId: string; staff: boolean }) {
  const t = useTranslations('finance');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const money = useMoney();
  const tariffs = useLoader<StorageTariff[]>(() => apiRequest(locale, `/finance/tariffs?facilityId=${facilityId}`), [locale, facilityId]);
  const history = useLoader<Saved[]>(() => apiRequest(locale, '/finance/simulations'), [locale]);
  const [v, setV] = useState({
    regime: 'import',
    docType: 'DI',
    docNumber: '',
    bl: '',
    vessel: '',
    entryDate: today(),
    exitDate: today(),
    cifUsd: '',
    exchangeRate: '',
    qty20: '0',
    qty40: '1',
    consignee: '',
    broker: '',
  });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Saved | null>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  const lookup = async () => {
    setError(null);
    setInfo(null);
    try {
      const d = await apiRequest<Record<string, unknown>>(locale, `/finance/simulation-lookup?docType=${encodeURIComponent(v.docType)}&docNumber=${encodeURIComponent(v.docNumber.trim())}`);
      setV((x) => ({
        ...x,
        cifUsd: d.cifUsd != null ? String(d.cifUsd) : x.cifUsd,
        bl: (d.bl as string) ?? x.bl,
        vessel: (d.vessel as string) ?? x.vessel,
        consignee: (d.consignee as string) ?? x.consignee,
        broker: (d.broker as string) ?? x.broker,
        entryDate: (d.entryDate as string) ?? x.entryDate,
        qty20: (d.qty20 as number) || (d.qty40 as number) ? String(d.qty20) : x.qty20,
        qty40: (d.qty20 as number) || (d.qty40 as number) ? String(d.qty40) : x.qty40,
      }));
      setInfo(t('sim.found'));
    } catch (e) {
      setError(e instanceof ApiFailure ? e.error.message : tAll('errors.generic'));
    }
  };

  const calc = async () => {
    setBusy(true);
    setFields({});
    setError(null);
    try {
      const r = await apiRequest<Saved>(locale, '/finance/simulations', { method: 'POST', body: { facilityId, ...v, docNumber: v.docNumber || null, cifUsd: num(v.cifUsd), exchangeRate: num(v.exchangeRate) } });
      setRes(r);
      void history.reload();
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  const r = res?.result;
  const noTariff = tariffs.data && !tariffs.data.some((x) => x.regime === v.regime);
  return (
    <div className="fin-sim">
      <section>
        {noTariff && <div className="alert alert-info">{t('sim.noTariff')}</div>}
        {error && <div className="alert alert-error">{error}</div>}
        {info && <div className="alert alert-info">{info}</div>}
        <div className="card pad">
          <h3 className="ext-h3">{t('sim.document')}</h3>
          <div className="form-grid">
            <Field label={t('sim.regime')}>
              <select className="input" value={v.regime} onChange={set('regime')}>
                <option value="import">{t('area.import')}</option>
                <option value="export">{t('area.export')}</option>
              </select>
            </Field>
            <Field label={t('sim.docType')}>
              <select className="input" value={v.docType} onChange={set('docType')}>
                {['DI', 'DTA', 'DTAP', 'DSI', 'PCI', 'PCI-TRA', 'DA', 'DUIMP'].map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </Field>
            <Field label={t('sim.docNumber')} hint={t('sim.lookupHint')} wide>
              <div className="input-row">
                <input className="input mono" value={v.docNumber} onChange={set('docNumber')} maxLength={40} />
                <button type="button" className="btn btn-small" disabled={v.docNumber.trim().length < 3} onClick={() => void lookup()}>
                  {t('sim.lookup')}
                </button>
              </div>
            </Field>
            <Field label={t('sim.bl')}>
              <input className="input mono" value={v.bl} onChange={set('bl')} maxLength={40} />
            </Field>
            <Field label={t('sim.vessel')}>
              <input className="input" value={v.vessel} onChange={set('vessel')} maxLength={80} />
            </Field>
            <Field label={`${t('sim.entryDate')} *`} error={fields.entryDate}>
              <input className="input" type="date" value={v.entryDate} onChange={set('entryDate')} />
            </Field>
            <Field label={`${t('sim.exitDate')} *`} error={fields.exitDate}>
              <input className="input" type="date" value={v.exitDate} onChange={set('exitDate')} />
            </Field>
            <Field label={t('sim.cifUsd')} error={fields.cifUsd}>
              <input className="input" inputMode="decimal" value={v.cifUsd} onChange={set('cifUsd')} />
            </Field>
            <Field label={t('sim.exchangeRate')} error={fields.exchangeRate} hint={t('sim.rateHint')}>
              <input className="input" inputMode="decimal" value={v.exchangeRate} onChange={set('exchangeRate')} placeholder="5,40" />
            </Field>
            <Field label={t('sim.qty20')} error={fields.qty20}>
              <input className="input" inputMode="numeric" value={v.qty20} onChange={set('qty20')} />
            </Field>
            <Field label={t('sim.qty40')} error={fields.qty40}>
              <input className="input" inputMode="numeric" value={v.qty40} onChange={set('qty40')} />
            </Field>
            <Field label={t('sim.consignee')}>
              <input className="input" value={v.consignee} onChange={set('consignee')} maxLength={160} />
            </Field>
            <Field label={t('sim.broker')}>
              <input className="input" value={v.broker} onChange={set('broker')} maxLength={160} />
            </Field>
          </div>
          <div className="ext-filters__actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void calc()}>
              {t('sim.calculate')}
            </button>
          </div>
        </div>
      </section>
      <section>
        {r && (
          <div className="card pad fin-result" aria-live="polite">
            <h3 className="ext-h3">{t('sim.result')}</h3>
            <p className="small muted">
              {t('sim.days', { n: r.days })} · {t('sim.tariff', { name: r.tariff.name, from: fmt.dateTime(new Date(`${r.tariff.validFrom}T12:00:00`), { dateStyle: 'short' }) })}
              {r.cifBrl > 0 && ` · ${t('sim.cifBrl')} ${money(r.cifBrl)}`}
            </p>
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>{t('sim.period')}</th>
                  <th>{t('sim.daysRange')}</th>
                  <th className="num">{t('sim.byCif')}</th>
                  <th className="num">{t('sim.minimum')}</th>
                  <th className="num">{t('sim.charged')}</th>
                </tr>
              </thead>
              <tbody>
                {r.lines.map((l) => (
                  <tr key={l.period}>
                    <td>{t('tariff.periodN', { n: l.period })}</td>
                    <td className="small">
                      {l.fromDay}–{l.toDay}
                    </td>
                    <td className={`num small${l.charged === l.byCif && l.byCif > 0 ? ' fin-win' : ''}`}>
                      {l.percentCif}% · {money(l.byCif)}
                    </td>
                    <td className={`num small${l.charged === l.minimum && l.minimum > l.byCif ? ' fin-win' : ''}`}>{money(l.minimum)}</td>
                    <td className="num">{money(l.charged, r.currency)}</td>
                  </tr>
                ))}
                <tr>
                  <th colSpan={4}>{t('sim.storage')}</th>
                  <th className="num">{money(r.storage, r.currency)}</th>
                </tr>
                {r.extras.map((e) => (
                  <tr key={e.label}>
                    <td colSpan={4} className="small">
                      {e.label} · {e.qty} × {money(e.amount)} {t(e.per === 'container' ? 'sim.perContainer' : 'sim.perDocument')}
                    </td>
                    <td className="num">{money(e.total, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={4}>{t('sim.total')}</th>
                  <th className="num fin-total">{money(r.total, r.currency)}</th>
                </tr>
              </tfoot>
            </table>
            <p className="small muted">{t('sim.disclaimer')}</p>
          </div>
        )}
        <h3 className="ext-h3">{t('sim.history')}</h3>
        {history.error && <div className="alert alert-error">{tr(history.error)}</div>}
        <ul className="fin-history">
          {history.data?.map((h) => (
            <li key={h.id}>
              <button type="button" className="link-btn" onClick={() => setRes(h)}>
                {fmt.dateTime(new Date(h.createdAt), { dateStyle: 'short', timeStyle: 'short' })} · {h.input.docType} {h.input.docNumber ?? ''} · {t('sim.days', { n: h.result.days })}
              </button>{' '}
              <b>{money(h.total, h.result.currency)}</b>
              {staff && h.by && <span className="small muted"> · {h.by}</span>}
            </li>
          ))}
          {history.data?.length === 0 && <li className="muted small">{t('sim.noHistory')}</li>}
        </ul>
      </section>
    </div>
  );
}

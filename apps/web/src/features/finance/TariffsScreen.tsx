'use client';

import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { StorageTariff } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useLoader, useToast, useTr } from '@/components/registry/hooks';
import { Drawer, Field, sub } from '@/features/sav/ui';
import { useMoney } from './DocumentsScreen';

type Period = { days: string; percentCif: string; min20: string; min40: string };
type Extra = { label: string; per: 'container' | 'document'; amount: string };
const num = (s: string) => {
  const x = String(s).trim();
  return x ? Number(x.includes(',') ? x.replace(/\./g, '').replace(',', '.') : x) : 0;
};

/** Tabela de armazenagem do terminal (usada na simulação). Uma tabela ativa por terminal e regime em cada data. */
export default function TariffsScreen({ facilityId }: { facilityId: string }) {
  const t = useTranslations('finance');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const money = useMoney();
  const [toast, showToast] = useToast();
  const list = useLoader<StorageTariff[]>(() => apiRequest(locale, '/finance/admin/tariffs'), [locale]);
  const [edit, setEdit] = useState<StorageTariff | 'new' | null>(null);
  const today = new Date().toISOString().slice(0, 10);
  const inForce = (x: StorageTariff) => x.active && x.validFrom <= today && (!x.validTo || x.validTo >= today);

  return (
    <>
      <div className="ext-filters">
        <div className="ext-filters__actions">
          <button type="button" className="btn btn-primary" onClick={() => setEdit('new')}>
            + {t('tariff.new')}
          </button>
        </div>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="fin-tariffs">
        {list.data?.map((x) => (
          <article key={x.id} className="card pad">
            <header className="fin-tariff__head">
              <div>
                <h3 className="ext-h3">{x.name}</h3>
                <p className="small muted">
                  {x.facility.code} · {t(`area.${x.regime}`)} · {fmt.dateTime(new Date(`${x.validFrom}T12:00:00`), { dateStyle: 'short' })}
                  {x.validTo ? ` – ${fmt.dateTime(new Date(`${x.validTo}T12:00:00`), { dateStyle: 'short' })}` : ''}
                </p>
              </div>
              <span className={`badge ${inForce(x) ? 'badge--active' : 'badge--suspended'}`}>{inForce(x) ? t('tariff.current') : x.active ? t('tariff.active') : t('tariff.inactive')}</span>
            </header>
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>{t('sim.period')}</th>
                  <th className="num">{t('tariff.days')}</th>
                  <th className="num">{t('tariff.percentCif')}</th>
                  <th className="num">{t('tariff.min20')}</th>
                  <th className="num">{t('tariff.min40')}</th>
                </tr>
              </thead>
              <tbody>
                {x.periods.map((p, i) => (
                  <tr key={i}>
                    <td>{t('tariff.periodN', { n: i + 1 })}</td>
                    <td className="num">{p.days}</td>
                    <td className="num">{p.percentCif}%</td>
                    <td className="num">{money(p.min20)}</td>
                    <td className="num">{money(p.min40)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {x.extras.length > 0 && (
              <p className="small">
                {x.extras.map((e) => `${e.label}: ${money(e.amount)} ${t(e.per === 'container' ? 'sim.perContainer' : 'sim.perDocument')}`).join(' · ')}
              </p>
            )}
            {x.notes && <p className="small muted">{x.notes}</p>}
            <button type="button" className="btn btn-small" onClick={() => setEdit(x)}>
              {t('tariff.edit')}
            </button>
          </article>
        ))}
        {list.data?.length === 0 && <p className="muted">{t('tariff.empty')}</p>}
      </div>
      {edit && (
        <TariffForm
          tariff={edit === 'new' ? null : edit}
          facilityId={facilityId}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            showToast(t('tariff.saved'));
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

function TariffForm({ tariff, facilityId, onClose, onSaved }: { tariff: StorageTariff | null; facilityId: string; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations('finance');
  const tr = useTr();
  const tAll = useTranslations();
  const locale = useLocale();
  const [v, setV] = useState({
    name: tariff?.name ?? '',
    regime: tariff?.regime ?? 'import',
    validFrom: tariff?.validFrom ?? new Date().toISOString().slice(0, 10),
    validTo: tariff?.validTo ?? '',
    notes: tariff?.notes ?? '',
    active: tariff?.active ?? true,
  });
  const [periods, setPeriods] = useState<Period[]>(
    tariff?.periods.map((p) => ({ days: String(p.days), percentCif: String(p.percentCif), min20: String(p.min20), min40: String(p.min40) })) ?? [{ days: '7', percentCif: '0', min20: '0', min40: '0' }],
  );
  const [extras, setExtras] = useState<Extra[]>(tariff?.extras.map((e) => ({ label: e.label, per: e.per, amount: String(e.amount) })) ?? []);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setFields({});
    setError(null);
    const body = {
      facilityId: tariff?.facility.id ?? facilityId,
      ...v,
      validTo: v.validTo || null,
      periods: periods.map((p) => ({ days: num(p.days), percentCif: num(p.percentCif), min20: num(p.min20), min40: num(p.min40) })),
      extras: extras.map((e) => ({ label: e.label, per: e.per, amount: num(e.amount) })),
    };
    try {
      await apiRequest(locale, tariff ? `/finance/admin/tariffs/${tariff.id}` : '/finance/admin/tariffs', { method: tariff ? 'PUT' : 'POST', body });
      onSaved();
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };
  const setP = (i: number, k: keyof Period) => (e: React.ChangeEvent<HTMLInputElement>) => setPeriods((x) => x.map((p, j) => (j === i ? { ...p, [k]: e.target.value } : p)));
  const setE = (i: number, k: keyof Extra) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setExtras((x) => x.map((p, j) => (j === i ? { ...p, [k]: e.target.value } : p)));

  return (
    <Drawer title={tariff ? t('tariff.edit') : t('tariff.new')} onClose={onClose} closeLabel={tAll('common.close')}>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-grid">
        <Field label={t('tariff.name')} error={fields.name}>
          <input className="input" value={v.name} maxLength={80} onChange={(e) => setV((x) => ({ ...x, name: e.target.value }))} />
        </Field>
        <Field label={t('tariff.regime')} error={fields.regime}>
          <select className="input" value={v.regime} onChange={(e) => setV((x) => ({ ...x, regime: e.target.value as 'import' | 'export' }))}>
            <option value="import">{t('area.import')}</option>
            <option value="export">{t('area.export')}</option>
          </select>
        </Field>
        <Field label={t('tariff.validFrom')} error={fields.validFrom}>
          <input className="input" type="date" value={v.validFrom} onChange={(e) => setV((x) => ({ ...x, validFrom: e.target.value }))} />
        </Field>
        <Field label={t('tariff.validTo')} error={fields.validTo}>
          <input className="input" type="date" value={v.validTo ?? ''} onChange={(e) => setV((x) => ({ ...x, validTo: e.target.value }))} />
        </Field>
      </div>
      <h3 className="ext-h3">{t('tariff.periods')}</h3>
      {fields.periods && <div className="alert alert-error">{tr(fields.periods)}</div>}
      {periods.map((p, i) => {
        const e = sub(fields, `periods.${i}`);
        return (
          <div key={i} className="req-row">
            <span className="small fin-pn">{t('tariff.periodN', { n: i + 1 })}</span>
            <Field label={t('tariff.days')} error={e.days}>
              <input className="input" inputMode="numeric" value={p.days} onChange={setP(i, 'days')} />
            </Field>
            <Field label={t('tariff.percentCif')} error={e.percentCif}>
              <input className="input" inputMode="decimal" value={p.percentCif} onChange={setP(i, 'percentCif')} />
            </Field>
            <Field label={t('tariff.min20')} error={e.min20}>
              <input className="input" inputMode="decimal" value={p.min20} onChange={setP(i, 'min20')} />
            </Field>
            <Field label={t('tariff.min40')} error={e.min40}>
              <input className="input" inputMode="decimal" value={p.min40} onChange={setP(i, 'min40')} />
            </Field>
            {periods.length > 1 && (
              <button type="button" className="btn btn-small" onClick={() => setPeriods((x) => x.filter((_, j) => j !== i))}>
                {t('tariff.remove')}
              </button>
            )}
          </div>
        );
      })}
      <button type="button" className="btn btn-small" onClick={() => setPeriods((x) => [...x, { ...(x[x.length - 1] ?? { days: '7', percentCif: '0', min20: '0', min40: '0' }) }])}>
        + {t('tariff.addPeriod')}
      </button>
      <h3 className="ext-h3">{t('tariff.extras')}</h3>
      {extras.map((x, i) => {
        const e = sub(fields, `extras.${i}`);
        return (
          <div key={i} className="req-row">
            <Field label={t('tariff.label')} error={e.label}>
              <input className="input" value={x.label} maxLength={80} onChange={setE(i, 'label')} />
            </Field>
            <Field label={t('tariff.per')}>
              <select className="input" value={x.per} onChange={setE(i, 'per')}>
                <option value="container">{t('sim.perContainer')}</option>
                <option value="document">{t('sim.perDocument')}</option>
              </select>
            </Field>
            <Field label={t('tariff.amount')} error={e.amount}>
              <input className="input" inputMode="decimal" value={x.amount} onChange={setE(i, 'amount')} />
            </Field>
            <button type="button" className="btn btn-small" onClick={() => setExtras((y) => y.filter((_, j) => j !== i))}>
              {t('tariff.remove')}
            </button>
          </div>
        );
      })}
      <button type="button" className="btn btn-small" onClick={() => setExtras((x) => [...x, { label: '', per: 'container', amount: '0' }])}>
        + {t('tariff.addExtra')}
      </button>
      <div className="form-grid">
        <Field label={t('tariff.notes')} wide>
          <input className="input" value={v.notes ?? ''} maxLength={500} onChange={(e) => setV((x) => ({ ...x, notes: e.target.value }))} />
        </Field>
      </div>
      <label className="check small">
        <input type="checkbox" checked={v.active} onChange={(e) => setV((x) => ({ ...x, active: e.target.checked }))} /> {t('tariff.active')}
      </label>
      <div className="ext-filters__actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
          {t('tariff.save')}
        </button>
      </div>
    </Drawer>
  );
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { REPORT_KEYS, REPORT_MAX_DAYS, type RefOption, type ReportColumn, type ReportKey, type ReportResult, type ReportValue } from '@docka/shared';
import { useLoader, useTr } from '@/components/registry/hooks';
import { apiRequest } from '@/lib/api';
import { addDays, todayIn } from '../slots/ztime';
import { TZ } from '../operations/useFacilityDay';
import BarChart from './BarChart';

const PRESETS = ['today', 'd7', 'd30', 'month', 'lastMonth', 'custom'] as const;
type Preset = (typeof PRESETS)[number];

function range(p: Preset, today: string): { from: string; to: string } | null {
  const [y, m] = today.split('-').map(Number);
  const first = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  switch (p) {
    case 'today':
      return { from: today, to: today };
    case 'd7':
      return { from: addDays(today, -6), to: today };
    case 'd30':
      return { from: addDays(today, -29), to: today };
    case 'month':
      return { from: first(y, m), to: today };
    case 'lastMonth': {
      const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
      return { from: first(py, pm), to: addDays(first(y, m), -1) };
    }
    default:
      return null;
  }
}

export default function ReportsScreen({ defaultFacilityId }: { defaultFacilityId: string | null }) {
  const t = useTranslations('reports');
  const tAll = useTranslations();
  const fmt = useFormatter();
  const locale = useLocale();
  const tr = useTr();
  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    if (!facilityId && facilities.data?.length) setFacilityId(facilities.data[0].id);
  }, [facilities.data, facilityId]);
  const today = todayIn(TZ);
  const [key, setKey] = useState<ReportKey>('gate');
  const [preset, setPreset] = useState<Preset>('d30');
  const [custom, setCustom] = useState(() => range('d30', today)!);
  const period = preset === 'custom' ? custom : range(preset, today)!;
  const span = (Date.parse(period.to) - Date.parse(period.from)) / 86400000;
  const periodError = span < 0 ? 'reports.errors.order' : span >= REPORT_MAX_DAYS ? 'reports.errors.span' : null;

  const report = useLoader<ReportResult | null>(
    () => (facilityId && !periodError ? apiRequest(locale, `/reports/${key}?facilityId=${facilityId}&from=${period.from}&to=${period.to}`) : Promise.resolve(null)),
    [locale, facilityId, key, period.from, period.to],
  );
  const r = report.data;
  const tz = r?.timezone ?? TZ;

  const has = (k: string) => tAll.has(k as never);
  const colLabel = (c: string) => t(`cols.${c}` as never);
  const codeLabel = (col: string, v: string) => (has(`reports.codes.${col}.${v}`) ? tAll(`reports.codes.${col}.${v}` as never) : v);
  /** Formata para a tela ou para o CSV (sem separador de milhar no CSV, para o Excel ler como número). */
  const show = (c: ReportColumn, v: ReportValue, csv = false): string => {
    if (v === null || v === undefined || v === '') return csv ? '' : '—';
    const n = (x: number, d: number) => fmt.number(x, { maximumFractionDigits: d, minimumFractionDigits: 0, useGrouping: !csv });
    switch (c.type) {
      case 'code':
        return codeLabel(c.key, String(v));
      case 'int':
        return n(Number(v), 0);
      case 'num':
        return n(Number(v), 1);
      case 'pct':
        return csv ? n(Number(v), 1) : `${n(Number(v), 1)}%`;
      case 'min':
        return csv ? n(Number(v), 0) : `${n(Number(v), 0)} min`;
      case 'days':
        return csv ? n(Number(v), 1) : `${n(Number(v), 1)} d`;
      case 'hours':
        return csv ? n(Number(v), 1) : `${n(Number(v), 1)} h`;
      case 'date':
        return fmt.dateTime(new Date(`${v}T12:00:00`), { day: '2-digit', month: '2-digit', year: 'numeric' });
      case 'datetime':
        return fmt.dateTime(new Date(String(v)), { day: '2-digit', month: '2-digit', ...(csv ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', timeZone: tz });
      default:
        return String(v);
    }
  };
  /** Unidade do cabeçalho no CSV, já que o valor vai sem sufixo. */
  const csvHead = (c: ReportColumn) => colLabel(c.key) + (({ pct: ' (%)', min: ' (min)', days: ' (d)', hours: ' (h)' } as Record<string, string>)[c.type] ?? '');

  const exportCsv = () => {
    if (!r) return;
    const esc = (s: string) => (/[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const lines = [r.columns.map((c) => esc(csvHead(c))).join(';')];
    for (const row of r.rows) lines.push(r.columns.map((c) => esc(show(c, row[c.key], true))).join(';'));
    if (r.totals) lines.push(r.columns.map((c, i) => esc(i === 0 ? t('total') : show(c, r.totals![c.key], true))).join(';'));
    const blob = new Blob(['﻿' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `docka-${key}-${r.from}_${r.to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const labelCol = r?.columns.find((c) => c.key === r.label);
  const chartData = useMemo(() => {
    if (!r?.chart || !labelCol || !r.rows.length) return null;
    return {
      labels: r.rows.map((x) => (labelCol.type === 'date' ? fmt.dateTime(new Date(`${x[labelCol.key]}T12:00:00`), { day: '2-digit', month: '2-digit' }) : show(labelCol, x[labelCol.key]))),
      series: r.chart.map((s) => ({ name: colLabel(s), values: r.rows.map((x) => Number(x[s] ?? 0)) })),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r]);
  const facilityName = facilities.data?.find((f) => f.id === facilityId)?.label ?? '';
  const periodText = `${fmt.dateTime(new Date(`${period.from}T12:00:00`), { dateStyle: 'short' })} – ${fmt.dateTime(new Date(`${period.to}T12:00:00`), { dateStyle: 'short' })}`;

  return (
    <section className="content content--wide ops rp">
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">{t('subtitle')}</p>
        </div>
        <div className="page-head__actions rp-noprint">
          <button type="button" className="btn" disabled={!r || !r.rows.length} onClick={exportCsv}>
            {t('export')}
          </button>
          <button type="button" className="btn" disabled={!r} onClick={() => window.print()}>
            {t('print')}
          </button>
        </div>
      </div>

      <div className="type-chips rp-tabs rp-noprint" role="tablist" aria-label={t('title')}>
        {REPORT_KEYS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={key === k} className={key === k ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => setKey(k)}>
            {t(`names.${k}`)}
          </button>
        ))}
      </div>

      <div className="card rp-filters rp-noprint">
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
        <div className="day-picker" role="radiogroup" aria-label={t('period')}>
          {PRESETS.map((p) => (
            <button key={p} type="button" role="radio" aria-checked={preset === p} className={preset === p ? 'day-chip day-chip--on' : 'day-chip'} onClick={() => setPreset(p)}>
              {t(`presets.${p}`)}
            </button>
          ))}
        </div>
        {preset === 'custom' && (
          <span className="rp-dates">
            <label className="inline-field">
              <span>{t('from')}</span>
              <input className="input" type="date" value={custom.from} max={today} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            </label>
            <label className="inline-field">
              <span>{t('to')}</span>
              <input className="input" type="date" value={custom.to} max={today} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
            </label>
          </span>
        )}
      </div>
      {periodError && <div className="alert alert-error">{tr(periodError)}</div>}
      {(facilities.error || report.error) && <div className="alert alert-error">{tr((facilities.error ?? report.error)!)}</div>}

      <div className="rp-printhead">
        <strong>
          Docka · {t(`names.${key}`)}
        </strong>
        <span>
          {facilityName} · {periodText}
        </span>
      </div>

      <div className="card dash-card">
        <div className="dash-card__head">
          <div>
            <strong>{t(`names.${key}`)}</strong>
            <div className="muted small">
              {t(`hints.${key}`)} · {periodText}
            </div>
          </div>
          {report.loading && <span className="muted small">{tAll('common.loading')}</span>}
        </div>
        {r && r.key === key && (
          <>
            {r.summary.length > 0 && (
              <div className="rp-summary">
                {r.summary.map((s) => (
                  <div key={s.key} className="rp-stat">
                    <div className="muted small">{t(`sum.${s.key}` as never)}</div>
                    <div className="rp-stat__value">{s.key === 'peakHour' ? (s.value === null ? '—' : `${String(s.value).padStart(2, '0')}:00`) : show({ key: s.key, type: s.type }, s.value)}</div>
                  </div>
                ))}
              </div>
            )}
            {chartData && <BarChart labels={chartData.labels} series={chartData.series} title={t(`names.${key}`)} />}
            {r.rows.length === 0 ? (
              <p className="muted pad">{t('empty')}</p>
            ) : (
              <div className="table-wrap">
                <table className="table table--compact rp-table">
                  <thead>
                    <tr>
                      {r.columns.map((c) => (
                        <th key={c.key} className={['text', 'code', 'date', 'datetime'].includes(c.type) ? undefined : 'num'}>
                          {colLabel(c.key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {r.rows.map((row, i) => (
                      <tr key={i}>
                        {r.columns.map((c) => (
                          <td key={c.key} className={['text', 'code', 'date', 'datetime'].includes(c.type) ? undefined : 'num'}>
                            {show(c, row[c.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {r.totals && (
                    <tfoot>
                      <tr>
                        {r.columns.map((c, i) => (
                          <td key={c.key} className={i === 0 ? 'strong' : ['text', 'code', 'date', 'datetime'].includes(c.type) ? undefined : 'num strong'}>
                            {i === 0 ? t('total') : r.totals![c.key] === null ? '' : show(c, r.totals![c.key])}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
            <p className="small muted pad">{t(`notes.${key}`)}</p>
          </>
        )}
      </div>
    </section>
  );
}

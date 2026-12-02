import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Relatórios                                                           */
/* ------------------------------------------------------------------ */

export const REPORT_KEYS = ['gate', 'carriers', 'operations', 'hours', 'yard', 'bulk', 'rail'] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];
/** Período máximo de um relatório (dias). */
export const REPORT_MAX_DAYS = 92;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date');
export const reportQuerySchema = z
  .object({ facilityId: z.string().uuid('validation.required'), from: day, to: day })
  .superRefine((q, ctx) => {
    const span = (Date.parse(q.to) - Date.parse(q.from)) / 86400000;
    if (span < 0) ctx.addIssue({ code: 'custom', path: ['to'], message: 'reports.errors.order' });
    else if (span >= REPORT_MAX_DAYS) ctx.addIssue({ code: 'custom', path: ['to'], message: 'reports.errors.span' });
  });
export type ReportQuery = z.infer<typeof reportQuerySchema>;

/** Tipo de cada coluna: decide a formatação na tela e no CSV ('code' é traduzido: reports.codes.<coluna>.<valor>). */
export type ReportColumnType = 'text' | 'code' | 'int' | 'num' | 'pct' | 'min' | 'days' | 'hours' | 'date' | 'datetime';
export type ReportColumn = { key: string; type: ReportColumnType };
export type ReportValue = string | number | null;
export type ReportRow = Record<string, ReportValue>;

export type ReportResult = {
  key: ReportKey;
  facilityId: string;
  timezone: string;
  from: string;
  to: string;
  /** Coluna que identifica a linha (eixo do gráfico). */
  label: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow | null;
  /** Até duas séries do gráfico de barras (mesma unidade). */
  chart: string[] | null;
  /** Números de destaque acima da tabela. */
  summary: { key: string; type: ReportColumnType; value: number | null }[];
};

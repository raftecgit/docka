import { z } from 'zod';
import { isValidCnpj } from './cnpj';
import { isValidCpf } from './br-docs';

/**
 * Financeiro (fase 4). As notas são emitidas pelo sistema de billing; o Docka guarda uma base de
 * consulta (lançamentos + arquivos) e calcula simulações de armazenagem pela tabela do terminal.
 */

export const BILLING_AREAS = ['import', 'export', 'shipping_line', 'other'] as const;
export type BillingArea = (typeof BILLING_AREAS)[number];
export const BILLING_STATUSES = ['pre_invoice', 'issued', 'approved', 'paid', 'cancelled'] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

/** Tipos de documento do "Fatura Fácil" (escopo 5.2.2). */
export const BILLING_FILE_KINDS = [
  'boleto',
  'invoice',
  'nfe_pdf',
  'nfe_pdf_ref',
  'nfe_xml',
  'statement',
  'statement_shipping_line',
  'statement_free_pool',
  'statement_group',
  'statement_overtime',
  'statement_removal',
  'statement_week',
  'statement_transfer',
  'minuta',
  'service_order',
  'cte',
  'rail_authorization',
  'transfer_letter',
  'discharge_complement',
  'chassis_descriptive',
  'chassis_extraordinary',
  'vehicle_terminal_summary',
  'terminal_values',
  'municipal_billing_report',
  'road_transport_report',
  'support_report',
  'documents',
  'extra_documents',
] as const;
export type BillingFileKind = (typeof BILLING_FILE_KINDS)[number];
export const isBillingFileKind = (k: string): k is BillingFileKind => (BILLING_FILE_KINDS as readonly string[]).includes(k);

/** Arquivos que aparecem como link na linha da nota (demonstrativo, NF da prefeitura, boleto). */
export const ROW_LINK_KINDS: BillingFileKind[] = ['statement', 'nfe_pdf', 'boleto'];

const onlyDigits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
export const isCnpjOrCpf = (v: string) => (v.length === 14 ? isValidCnpj(v) : v.length === 11 && isValidCpf(v));

/** Datas do billing: 2026-12-09 ou 09/12/2026. */
export function parseBillingDate(v: unknown): string | null | undefined {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return Number.isNaN(Date.parse(s)) ? undefined : s;
  m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (m) {
    const iso = `${m[3]}-${m[2]}-${m[1]}`;
    return Number.isNaN(Date.parse(iso)) ? undefined : iso;
  }
  return undefined;
}

/** Valores do billing: 1234.56, 1234,56 ou 1.234,56. */
export function parseMoney(v: unknown): number | undefined {
  let s = String(v ?? '').trim().replace(/\s|R\$/g, '');
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? Math.round(n * 100) / 100 : undefined;
}

const AREA_ALIASES: Record<string, BillingArea> = {
  import: 'import', importacao: 'import', importação: 'import', imp: 'import',
  export: 'export', exportacao: 'export', exportação: 'export', exp: 'export',
  shipping_line: 'shipping_line', armador: 'shipping_line',
  other: 'other', outros: 'other', outro: 'other',
};
const STATUS_ALIASES: Record<string, BillingStatus> = {
  pre_invoice: 'pre_invoice', pre_fatura: 'pre_invoice', 'pré-fatura': 'pre_invoice', prefatura: 'pre_invoice',
  issued: 'issued', emitida: 'issued', emitido: 'issued', a_vencer: 'issued',
  approved: 'approved', aprovada: 'approved',
  paid: 'paid', paga: 'paid', pago: 'paid', baixada: 'paid',
  cancelled: 'cancelled', cancelada: 'cancelled',
};

export interface BillingRow {
  externalId: string;
  area: BillingArea;
  status: BillingStatus;
  number: string | null;
  series: string | null;
  nfe: string | null;
  issuedOn: string | null;
  dueOn: string | null;
  paidOn: string | null;
  amount: number;
  currency: string;
  payerCnpj: string;
  payerName: string | null;
  customsDocType: string | null;
  customsDocNumber: string | null;
  bl: string | null;
  booking: string | null;
  vesselName: string | null;
  voyage: string | null;
  draft: string | null;
  serviceOrder: string | null;
  po: string | null;
  service: string | null;
  reference: string | null;
  containers: string[];
  facilityCode: string | null;
}

/** Colunas aceitas na carga do billing (CSV com cabeçalho, separado por ";", ou JSON). */
export const BILLING_COLUMNS = [
  'id_billing', 'area', 'situacao', 'numero_nf', 'serie', 'nfe', 'emissao', 'vencimento', 'pagamento', 'valor', 'moeda',
  'cnpj_sacado', 'nome_sacado', 'tipo_doc', 'numero_doc', 'bl', 'booking', 'navio', 'viagem', 'draft', 'ordem_servico', 'po',
  'servico', 'referencia', 'conteineres', 'terminal',
] as const;

/** Confere uma linha da carga do billing. Devolve a linha limpa ou o primeiro erro (código + coluna). */
export function parseBillingRow(raw: Record<string, unknown>): { row?: BillingRow; error?: { code: string; column: string } } {
  const g = (k: string) => {
    const v = raw[k];
    const s = v === undefined || v === null ? '' : String(v).trim();
    return s ? s.slice(0, 200) : null;
  };
  const externalId = g('id_billing');
  if (!externalId) return { error: { code: 'validation.required', column: 'id_billing' } };
  const area = AREA_ALIASES[(g('area') ?? '').toLowerCase()];
  if (!area) return { error: { code: 'validation.invalid', column: 'area' } };
  let status = STATUS_ALIASES[(g('situacao') ?? 'emitida').toLowerCase()];
  if (!status) return { error: { code: 'validation.invalid', column: 'situacao' } };
  const payerCnpj = onlyDigits(raw.cnpj_sacado);
  if (!isCnpjOrCpf(payerCnpj)) return { error: { code: 'validation.cnpj', column: 'cnpj_sacado' } };
  const dates: Record<string, string | null> = {};
  for (const c of ['emissao', 'vencimento', 'pagamento']) {
    const d = parseBillingDate(raw[c]);
    if (d === undefined) return { error: { code: 'validation.date', column: c } };
    dates[c] = d;
  }
  const amount = parseMoney(raw.valor);
  if (amount === undefined) return { error: { code: 'validation.number', column: 'valor' } };
  const currency = (g('moeda') ?? 'BRL').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { error: { code: 'validation.invalid', column: 'moeda' } };
  if (dates.pagamento && status !== 'cancelled') status = 'paid';
  const containers = (g('conteineres') ?? '')
    .split(/[\s,;|]+/)
    .map((c) => c.toUpperCase())
    .filter((c) => /^[A-Z]{4}\d{7}$/.test(c));
  return {
    row: {
      externalId,
      area,
      status,
      number: g('numero_nf'),
      series: g('serie'),
      nfe: g('nfe'),
      issuedOn: dates.emissao,
      dueOn: dates.vencimento,
      paidOn: dates.pagamento,
      amount,
      currency,
      payerCnpj,
      payerName: g('nome_sacado'),
      customsDocType: g('tipo_doc')?.toUpperCase() ?? null,
      customsDocNumber: g('numero_doc'),
      bl: g('bl'),
      booking: g('booking')?.toUpperCase() ?? null,
      vesselName: g('navio'),
      voyage: g('viagem'),
      draft: g('draft'),
      serviceOrder: g('ordem_servico'),
      po: g('po'),
      service: g('servico'),
      reference: g('referencia'),
      containers: [...new Set(containers)],
      facilityCode: g('terminal'),
    },
  };
}

/** CSV simples com aspas: separador ";" (ou ","), primeira linha com os nomes das colunas. */
/** CSV (vírgula ou ponto e vírgula, aspas) em linhas de células. */
export function csvTable(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  const first = clean.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let cur: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      cur.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      cur.push(field);
      rows.push(cur);
      cur = [];
      field = '';
    } else field += ch;
  }
  if (field || cur.length) {
    cur.push(field);
    rows.push(cur);
  }
  return rows;
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows = csvTable(text);
  const head = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  return rows.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

// ---------------------------------------------------------------------
// Tabela e simulação de armazenagem
// ---------------------------------------------------------------------
export const tariffPeriodSchema = z.object({
  days: z.coerce.number().int('validation.number').min(1, 'validation.number').max(365, 'validation.number'),
  percentCif: z.coerce.number().min(0, 'validation.number').max(100, 'validation.number'),
  min20: z.coerce.number().min(0, 'validation.number').max(1e7, 'validation.number'),
  min40: z.coerce.number().min(0, 'validation.number').max(1e7, 'validation.number'),
});
export const tariffExtraSchema = z.object({
  label: z.string().trim().min(1, 'validation.required').max(80, 'validation.tooLong'),
  per: z.enum(['container', 'document']),
  amount: z.coerce.number().min(0, 'validation.number').max(1e7, 'validation.number'),
});
export const storageTariffSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    regime: z.enum(['import', 'export']),
    name: z.string().trim().min(2, 'validation.required').max(80, 'validation.tooLong'),
    validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'),
    validTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date').optional().nullable().or(z.literal('').transform(() => null)),
    periods: z.array(tariffPeriodSchema).min(1, 'finance.errors.noPeriods').max(12, 'finance.errors.tooManyPeriods'),
    extras: z.array(tariffExtraSchema).max(20).default([]),
    notes: z.string().trim().max(500).optional().nullable(),
    active: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.validTo && v.validTo < v.validFrom) ctx.addIssue({ code: 'custom', path: ['validTo'], message: 'finance.errors.validTo' });
  });
export type StorageTariffInput = z.infer<typeof storageTariffSchema>;

export interface StorageTariff extends Omit<StorageTariffInput, 'facilityId'> {
  id: string;
  facility: { id: string; code: string };
  currency: string;
}

export const simulationSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    regime: z.enum(['import', 'export']).default('import'),
    docType: z.string().trim().max(10).optional().nullable(),
    docNumber: z.string().trim().max(40).optional().nullable(),
    bl: z.string().trim().max(40).optional().nullable(),
    vessel: z.string().trim().max(80).optional().nullable(),
    entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'),
    exitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'),
    cifUsd: z.coerce.number().min(0, 'validation.number').max(1e10, 'validation.number').default(0),
    exchangeRate: z.coerce.number().min(0, 'validation.number').max(1000, 'validation.number').default(0),
    qty20: z.coerce.number().int('validation.number').min(0, 'validation.number').max(500, 'validation.number').default(0),
    qty40: z.coerce.number().int('validation.number').min(0, 'validation.number').max(500, 'validation.number').default(0),
    consignee: z.string().trim().max(160).optional().nullable(),
    broker: z.string().trim().max(160).optional().nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.exitDate < v.entryDate) ctx.addIssue({ code: 'custom', path: ['exitDate'], message: 'finance.errors.exitBeforeEntry' });
    if (v.qty20 + v.qty40 === 0) ctx.addIssue({ code: 'custom', path: ['qty20'], message: 'finance.errors.noContainers' });
    if (v.cifUsd > 0 && !v.exchangeRate) ctx.addIssue({ code: 'custom', path: ['exchangeRate'], message: 'finance.errors.rateRequired' });
  });
export type SimulationInput = z.infer<typeof simulationSchema>;

export interface SimulationLine {
  period: number;
  fromDay: number;
  toDay: number;
  days: number;
  percentCif: number;
  byCif: number;
  minimum: number;
  charged: number;
}
export interface SimulationResult {
  days: number;
  cifBrl: number;
  lines: SimulationLine[];
  extras: { label: string; per: 'container' | 'document'; qty: number; amount: number; total: number }[];
  storage: number;
  total: number;
  currency: string;
  tariff: { id: string | null; name: string; validFrom: string };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Armazenagem por período: em cada período cobra o maior entre o percentual sobre o CIF e o mínimo
 * por contêiner (20'/40'); depois do último período da tabela, ele se repete. Os dias contam a
 * entrada e a saída. Os serviços extras entram uma vez (por contêiner ou por documento).
 */
export function computeStorage(
  tariff: { id: string | null; name: string; validFrom: string; currency: string; periods: { days: number; percentCif: number; min20: number; min40: number }[]; extras: { label: string; per: 'container' | 'document'; amount: number }[] },
  input: Pick<SimulationInput, 'entryDate' | 'exitDate' | 'cifUsd' | 'exchangeRate' | 'qty20' | 'qty40'>,
): SimulationResult {
  const days = Math.round((Date.parse(input.exitDate) - Date.parse(input.entryDate)) / 86400000) + 1;
  const cifBrl = round2(input.cifUsd * input.exchangeRate);
  const lines: SimulationLine[] = [];
  let day = 1;
  let i = 0;
  while (day <= days && lines.length < 400) {
    const p = tariff.periods[Math.min(i, tariff.periods.length - 1)];
    const to = Math.min(days, day + p.days - 1);
    const byCif = round2((cifBrl * p.percentCif) / 100);
    const minimum = round2(p.min20 * input.qty20 + p.min40 * input.qty40);
    lines.push({ period: i + 1, fromDay: day, toDay: to, days: to - day + 1, percentCif: p.percentCif, byCif, minimum, charged: Math.max(byCif, minimum) });
    day = to + 1;
    i++;
  }
  const units = input.qty20 + input.qty40;
  const extras = tariff.extras.map((e) => {
    const qty = e.per === 'container' ? units : 1;
    return { label: e.label, per: e.per, qty, amount: e.amount, total: round2(e.amount * qty) };
  });
  const storage = round2(lines.reduce((s, l) => s + l.charged, 0));
  return {
    days,
    cifBrl,
    lines,
    extras,
    storage,
    total: round2(storage + extras.reduce((s, e) => s + e.total, 0)),
    currency: tariff.currency,
    tariff: { id: tariff.id, name: tariff.name, validFrom: tariff.validFrom },
  };
}

// ---------------------------------------------------------------------
// Consultas
// ---------------------------------------------------------------------
const optText = (max: number) => z.string().trim().max(max).optional().default('');
const optDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date').optional().or(z.literal('').transform(() => undefined));

export const billingQuerySchema = z.object({
  area: z.enum(BILLING_AREAS),
  status: z.enum([...BILLING_STATUSES, 'all', 'open'] as [string, ...string[]]).optional().default('all'),
  docType: optText(10),
  docNumber: optText(40),
  number: optText(20),
  nfe: optText(60),
  vessel: optText(60),
  voyage: optText(20),
  draft: optText(30),
  serviceOrder: optText(30),
  payerCnpj: optText(18),
  payerName: optText(80),
  root: z.enum(['true', 'false']).optional().default('false').transform((v) => v === 'true'),
  from: optDate,
  to: optDate,
  page: z.coerce.number().int().min(1).optional().default(1),
});
export type BillingQuery = z.infer<typeof billingQuerySchema>;

export const billingFilesQuerySchema = z.object({
  kind: z.enum(BILLING_FILE_KINDS).optional().or(z.literal('').transform(() => undefined)),
  issuedFrom: optDate,
  issuedTo: optDate,
  dueFrom: optDate,
  dueTo: optDate,
  unpaid: z.enum(['true', 'false']).optional().default('false').transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).optional().default(1),
});

export const approvalSchema = z
  .object({
    decision: z.enum(['approved', 'contested']),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'contested' && !v.notes) ctx.addIssue({ code: 'custom', path: ['notes'], message: 'finance.errors.reasonRequired' });
  });

export interface BillingFile {
  id: string;
  kind: BillingFileKind;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

export interface BillingDocument {
  id: string;
  externalId: string;
  area: BillingArea;
  status: BillingStatus;
  number: string | null;
  series: string | null;
  nfe: string | null;
  issuedOn: string | null;
  dueOn: string | null;
  paidOn: string | null;
  overdue: boolean;
  amount: number;
  currency: string;
  payer: { cnpj: string; name: string | null };
  customsDoc: { type: string | null; number: string | null };
  bl: string | null;
  booking: string | null;
  vessel: string | null;
  voyage: string | null;
  draft: string | null;
  serviceOrder: string | null;
  po: string | null;
  service: string | null;
  reference: string | null;
  containers: string[];
  approval: { status: 'approved' | 'contested'; notes: string | null; at: string | null } | null;
  files: BillingFile[];
}

export interface BillingPage {
  total: number;
  sum: number;
  items: BillingDocument[];
}

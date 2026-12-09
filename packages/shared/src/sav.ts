/**
 * Fase 2: SAV (o agendamento do Docka) completo.
 *  - as 26 operações do escopo, cada uma com a chave (PK), os passos obrigatórios antes de agendar
 *    e o trânsito no terminal;
 *  - notas fiscais (contêiner de exportação, carga solta de exportação, cabotagem);
 *  - registro eletrônico da transportadora (DI/DA/DSI/DUIMP, cabotagem, DTA, DDC, carga solta);
 *  - liberação documental (OK/NOK por documento) e solicitações de averbação.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------
// As 26 operações
// ---------------------------------------------------------------------
export type SavStep =
  | 'booking_breakbulk' // cadastro de booking de carga solta
  | 'nf_export_breakbulk' // NF de exportação – carga solta
  | 'nf_export_container' // NF de contêiner
  | 'reg_breakbulk_import' // registro eletrônico carga solta importação
  | 'reg_import_container' // registro eletrônico contêiner importação (DI/DA/DSI/DUIMP)
  | 'reg_cabotage' // registro eletrônico contêiner cabotagem
  | 'reg_dta' // registro eletrônico DTA
  | 'reg_ddc' // registro eletrônico DDC
  | 'averbacao_pci'; // solicitação de averbação PCI

/** Chave que identifica a carga no agendamento (o que a transportadora informa). */
export type SavKey = 'container' | 'booking' | 'document' | 'bl' | 'nf' | 'vessel';

export interface SavOperation {
  code: string;
  side: 'delivery' | 'pickup';
  /** Tipo de operação do agendamento (janelas e regras do gate). */
  base: string;
  key: SavKey;
  /** Tipos de documento aceitos como chave, quando a chave é "document". */
  docTypes?: readonly string[];
  steps: readonly SavStep[];
  /** Trânsito no terminal (chaves de texto em sav.route.*). */
  route: readonly string[];
}

const IN_CS_IMP = ['gateIn', 'breakbulkFull', 'warehouseImp', 'stacker', 'truckEmpty', 'gateOut'];
const IN_CTR_IMP = ['gateIn', 'containerFull', 'yardImp', 'rtg', 'truckEmpty', 'gateOut'];
const IN_EMPTY = ['gateIn', 'containerEmpty', 'yardEmpty', 'evs', 'truckEmpty', 'gateOut'];
const OUT_CTR_IMP = ['gateIn', 'truckEmpty', 'yardImp', 'rtg', 'truckFull', 'gateOut'];
const OUT_EMPTY = ['gateIn', 'truckEmpty', 'yardEmpty', 'evs', 'truckFull', 'gateOut'];

export const SAV_OPERATIONS: readonly SavOperation[] = [
  // Entrega no porto
  { code: 'D01', side: 'delivery', base: 'BREAKBULK_IN', key: 'document', docTypes: ['DTA'], steps: ['reg_breakbulk_import'], route: IN_CS_IMP },
  { code: 'D02', side: 'delivery', base: 'BREAKBULK_IN', key: 'booking', steps: ['booking_breakbulk', 'nf_export_breakbulk'], route: ['gateIn', 'breakbulkFull', 'warehouseExp', 'stacker', 'truckEmpty', 'gateOut'] },
  { code: 'D03', side: 'delivery', base: 'IMP_FULL_IN', key: 'document', docTypes: ['DTA'], steps: ['reg_dta'], route: IN_CTR_IMP },
  { code: 'D04', side: 'delivery', base: 'EXP_FULL', key: 'booking', steps: ['nf_export_container'], route: ['gateIn', 'containerFull', 'yardExp', 'rtg', 'truckEmpty', 'gateOutEmpty'] },
  { code: 'D05', side: 'delivery', base: 'EMPTY_RETURN', key: 'document', docTypes: ['MINUTA'], steps: [], route: IN_EMPTY },
  { code: 'D06', side: 'delivery', base: 'EXP_FULL', key: 'booking', steps: ['nf_export_container'], route: ['gateRail', 'containerFull', 'yardExp', 'rtg', 'wagonEmpty'] },
  { code: 'D07', side: 'delivery', base: 'BREAKBULK_IN', key: 'document', docTypes: ['GRVI'], steps: [], route: IN_CS_IMP },
  { code: 'D08', side: 'delivery', base: 'IMP_FULL_IN', key: 'document', docTypes: ['GRCI'], steps: [], route: IN_CTR_IMP },
  { code: 'D09', side: 'delivery', base: 'EMPTY_RETURN', key: 'booking', steps: [], route: ['gateIn', 'containerEmpty', 'warehouse', 'evs', 'truckEmpty', 'gateOut'] },
  { code: 'D10', side: 'delivery', base: 'EMPTY_RETURN', key: 'container', steps: [], route: IN_EMPTY },
  { code: 'D11', side: 'delivery', base: 'EMPTY_RETURN', key: 'booking', steps: [], route: IN_EMPTY },
  { code: 'D12', side: 'delivery', base: 'EMPTY_RETURN', key: 'booking', steps: [], route: IN_EMPTY },
  { code: 'D13', side: 'delivery', base: 'SCAN_WEIGH', key: 'document', docTypes: ['GMCI', 'DT'], steps: [], route: ['gateIn', 'containerFull', 'weighing', 'truckFull', 'gateOut'] },
  // Retirada no porto
  { code: 'P01', side: 'pickup', base: 'BREAKBULK_OUT', key: 'document', docTypes: ['DTA'], steps: ['reg_breakbulk_import'], route: ['gateIn', 'truckEmpty', 'warehouse', 'forklift', 'truckFull', 'gateOut'] },
  { code: 'P02', side: 'pickup', base: 'BREAKBULK_OUT', key: 'document', docTypes: ['DI', 'DUIMP', 'DSI', 'DA'], steps: ['reg_breakbulk_import'], route: ['gateIn', 'truckEmpty', 'warehouse', 'forklift', 'truckFull', 'gateOut'] },
  { code: 'P03', side: 'pickup', base: 'IMP_FULL', key: 'document', docTypes: ['CTAC'], steps: ['reg_cabotage'], route: OUT_CTR_IMP },
  { code: 'P04', side: 'pickup', base: 'IMP_FULL', key: 'document', docTypes: ['DTA'], steps: ['reg_dta'], route: OUT_CTR_IMP },
  { code: 'P05', side: 'pickup', base: 'IMP_FULL', key: 'document', docTypes: ['PCI'], steps: ['averbacao_pci'], route: OUT_CTR_IMP },
  { code: 'P06', side: 'pickup', base: 'IMP_FULL', key: 'document', docTypes: ['DI', 'DUIMP', 'DSI', 'DA'], steps: ['reg_import_container'], route: OUT_CTR_IMP },
  { code: 'P07', side: 'pickup', base: 'IMP_FULL', key: 'document', docTypes: ['DI', 'DUIMP', 'DTA'], steps: ['reg_ddc'], route: OUT_CTR_IMP },
  { code: 'P08', side: 'pickup', base: 'IMP_FULL', key: 'vessel', steps: [], route: OUT_CTR_IMP },
  { code: 'P09', side: 'pickup', base: 'IMP_FULL', key: 'document', docTypes: ['PCI'], steps: [], route: ['gateIn', 'truckEmpty', 'yardExp', 'rtg', 'truckFull', 'gateOut'] },
  { code: 'P10', side: 'pickup', base: 'EMPTY_PICKUP', key: 'booking', steps: [], route: OUT_EMPTY },
  { code: 'P11', side: 'pickup', base: 'EMPTY_RELEASE', key: 'container', steps: [], route: OUT_EMPTY },
  { code: 'P12', side: 'pickup', base: 'EMPTY_RELEASE', key: 'container', steps: [], route: OUT_EMPTY },
  { code: 'P13', side: 'pickup', base: 'EMPTY_RELEASE', key: 'container', steps: [], route: ['gateIn', 'truckEmpty', 'warehouse', 'evs', 'truckFull', 'gateOut'] },
];
export const SAV_CODES = SAV_OPERATIONS.map((o) => o.code) as [string, ...string[]];
export const savOperation = (code: string | null | undefined) => SAV_OPERATIONS.find((o) => o.code === code) ?? null;

// ---------------------------------------------------------------------
// Registro eletrônico
// ---------------------------------------------------------------------
export const REGISTRATION_KINDS = ['import_container', 'cabotage', 'dta', 'ddc', 'breakbulk_import'] as const;
export type RegistrationKind = (typeof REGISTRATION_KINDS)[number];
export const STEP_OF_KIND: Record<RegistrationKind, SavStep> = {
  import_container: 'reg_import_container',
  cabotage: 'reg_cabotage',
  dta: 'reg_dta',
  ddc: 'reg_ddc',
  breakbulk_import: 'reg_breakbulk_import',
};
/** Documento que cada registro usa. */
export const REGISTRATION_DOC_TYPES: Record<RegistrationKind, readonly string[]> = {
  import_container: ['DI', 'DUIMP', 'DSI', 'DA'],
  cabotage: ['CTAC'],
  dta: ['DTA'],
  ddc: ['DI', 'DUIMP', 'DTA'],
  breakbulk_import: ['DI', 'DUIMP', 'DSI', 'DA', 'DTA'],
};

/** Liberação documental: cada sigla é conferida pelo terminal (OK / NOK). AG é o agendamento, calculado. */
export const DOC_FLAGS = ['nf', 'bl', 'ex', 'icms', 'di', 'ad', 'sc', 'cpf', 'val'] as const;
export type DocFlag = (typeof DOC_FLAGS)[number];
export const FLAGS_OF_KIND: Record<RegistrationKind, readonly DocFlag[]> = {
  import_container: ['nf', 'bl', 'ex', 'icms', 'di', 'ad', 'sc', 'cpf', 'val'],
  cabotage: ['nf', 'bl', 'icms', 'cpf', 'val'],
  dta: ['nf', 'bl', 'sc', 'cpf', 'val'],
  ddc: ['nf', 'di', 'sc', 'cpf', 'val'],
  breakbulk_import: ['nf', 'bl', 'icms', 'di', 'cpf', 'val'],
};
export const REGISTRATION_STATUSES = ['pending', 'released', 'scheduled', 'in_gate', 'done', 'cancelled'] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];
export const TRUCK_CONFIGS = ['truck', 'bug1', 'bug2'] as const;

const opt = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date');
const optDate = date.optional().nullable().or(z.literal('').transform(() => null)).transform((v) => v ?? null);
const money = z.preprocess((v) => (v === '' || v === null || v === undefined ? 0 : Number(v)), z.number({ invalid_type_error: 'validation.number' }).min(0, 'validation.range').max(1e10, 'validation.range'));
const container = z.string().trim().toUpperCase().regex(/^[A-Z]{4}\d{7}$/, 'validation.container');
const cfop = z.string().trim().regex(/^[1-7]\d{3}$/, 'sav.errors.cfop').optional().nullable().or(z.literal('').transform(() => null)).transform((v) => v ?? null);

export const transportNfSchema = z.object({
  number: z.coerce.number({ invalid_type_error: 'validation.number' }).int().min(1, 'validation.required').max(999999999, 'validation.range'),
  series: z.coerce.number().int().min(0).max(999).default(1),
  issuedOn: date,
  cfop,
  ipiValue: money,
  icmsValue: money,
  totalValue: money,
});

export const registrationSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  kind: z.enum(REGISTRATION_KINDS),
  docType: z.string().trim().toUpperCase().min(2, 'validation.required').max(10),
  docNumber: z.string().trim().toUpperCase().min(3, 'validation.required').max(40),
  vehicleId: z.string().uuid('validation.required'),
  trailerId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  truckConfig: z.enum(TRUCK_CONFIGS).default('bug1'),
  driverId: z.string().uuid('validation.required'),
  ctrcNumber: opt(20),
  ctrcDate: optDate,
  ctrcSeries: opt(5),
  ctrcType: opt(20),
  transportNf: transportNfSchema.optional().nullable(),
  containers: z
    .array(z.object({ number: container, seals: z.array(z.object({ code: z.string().trim().toUpperCase().min(3).max(30), type: opt(20) })).max(6).default([]) }))
    .max(2, 'sav.errors.twoContainers')
    .default([]),
  lotIds: z.array(z.string().uuid()).max(50).default([]),
  expressLoading: z.boolean().default(false),
  notes: opt(200),
  /** DTA: armazenagem ou pátio, ferrovia, trading, DTA simplificada (OEA), moeda e valor CIF. */
  extra: z
    .object({
      dtaDate: optDate,
      storage: z.enum(['warehouse', 'yard']).optional().nullable(),
      rail: z.boolean().optional(),
      trading: z.boolean().optional(),
      oea: z.boolean().optional(),
      currency: z.enum(['USD', 'BRL']).optional().nullable(),
      cifValue: z.coerce.number().min(0).max(1e11).optional().nullable(),
    })
    .partial()
    .default({}),
});
export type RegistrationInput = z.infer<typeof registrationSchema>;

export interface Registration {
  id: string;
  number: string;
  kind: RegistrationKind;
  status: RegistrationStatus;
  carrier: { id: string; name: string };
  document: { id: string | null; type: string; number: string; client: string | null; cleared: boolean };
  vehicle: { id: string; plate: string } | null;
  trailer: { id: string; plate: string } | null;
  truckConfig: string;
  driver: { id: string; name: string; cpf: string | null } | null;
  ctrc: { number: string | null; date: string | null; series: string | null; type: string | null };
  transportNf: { number: number; series: number; issuedOn: string; cfop: string | null; ipiValue: number; icmsValue: number; totalValue: number } | null;
  containers: { number: string; seals: { code: string; type: string | null }[]; inYard: boolean }[];
  lots: { id: string; number: string; description: string | null }[];
  expressLoading: boolean;
  notes: string | null;
  extra: Record<string, unknown>;
  flags: Partial<Record<DocFlag, 'ok' | 'nok'>>;
  requiredFlags: DocFlag[];
  flagNotes: string | null;
  appointment: { id: string; reference: string; status: string } | null;
  createdAt: string;
  releasedAt: string | null;
}

// ---------------------------------------------------------------------
// Notas fiscais
// ---------------------------------------------------------------------
export const NF_PURPOSES = ['export_container', 'export_breakbulk', 'cabotage'] as const;
export type NfPurpose = (typeof NF_PURPOSES)[number];

/** Dígito verificador da chave de acesso da NF-e (módulo 11, pesos 2 a 9 da direita para a esquerda). */
export function isNfeKey(v: string): boolean {
  const k = v.replace(/\D/g, '');
  if (k.length !== 44) return false;
  let s = 0;
  for (let i = 0; i < 43; i++) s += Number(k[42 - i]) * (2 + (i % 8));
  const r = 11 - (s % 11);
  return (r >= 10 ? 0 : r) === Number(k[43]);
}
/** O que a chave já diz: UF, ano/mês, CNPJ (ou CPF) do emitente, modelo, série e número. */
export function parseNfeKey(v: string): { uf: string; yymm: string; issuerCnpj: string; model: string; series: number; number: number } | null {
  const k = v.replace(/\D/g, '');
  if (!isNfeKey(k)) return null;
  return { uf: k.slice(0, 2), yymm: k.slice(2, 6), issuerCnpj: k.slice(6, 20), model: k.slice(20, 22), series: Number(k.slice(22, 25)), number: Number(k.slice(25, 34)) };
}

export const nfItemSchema = z.object({
  ncm: z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 8, 'validation.ncm'),
  productId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  description: z.string().trim().min(2, 'validation.required').max(200),
  quantity: z.coerce.number({ invalid_type_error: 'validation.number' }).positive('validation.range').max(1e9, 'validation.range'),
  packaging: opt(40),
  marks: opt(60),
  stackable: z.coerce.number().int().min(0).max(20).optional().nullable().or(z.literal('').transform(() => null)),
  fumigationStamp: z.boolean().default(false),
  fragile: z.boolean().default(false),
  grossWeightKg: z.coerce.number().positive('validation.range').max(1e7, 'validation.range').optional().nullable().or(z.literal('').transform(() => null)),
  netWeightKg: z.coerce.number().positive('validation.range').max(1e7, 'validation.range').optional().nullable().or(z.literal('').transform(() => null)),
  lengthM: z.coerce.number().positive().max(99).optional().nullable().or(z.literal('').transform(() => null)),
  widthM: z.coerce.number().positive().max(99).optional().nullable().or(z.literal('').transform(() => null)),
  heightM: z.coerce.number().positive().max(99).optional().nullable().or(z.literal('').transform(() => null)),
});
export const nfSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    purpose: z.enum(NF_PURPOSES),
    accessKey: z
      .string()
      .transform((v) => v.replace(/\D/g, ''))
      .refine((v) => v === '' || isNfeKey(v), 'sav.errors.nfeKey')
      .transform((v) => v || null)
      .optional()
      .nullable(),
    number: z.coerce.number({ invalid_type_error: 'validation.number' }).int().min(1, 'validation.required').max(999999999, 'validation.range'),
    series: z.coerce.number().int().min(0).max(999).default(1),
    issuedOn: date,
    cfop,
    issuerCnpj: z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 11 || v.length === 14, 'validation.cnpj'),
    issuerName: z.string().trim().min(2, 'validation.required').max(160),
    bookingNumber: z.string().trim().toUpperCase().max(30).optional().nullable().transform((v) => v || null),
    containerNumber: container.optional().nullable().or(z.literal('').transform(() => null)),
    ipiValue: money,
    icmsValue: money,
    totalValue: money,
    billingCode: opt(30),
    reference: opt(60),
    simplifiedTransit: z.boolean().default(false),
    reExport: z.boolean().default(false),
    cleared: z.boolean().optional().nullable(),
    /** Ciência do texto de declaração (cabotagem). */
    acknowledged: z.boolean().optional(),
    items: z.array(nfItemSchema).max(200).default([]),
  })
  .superRefine((d, ctx) => {
    if (d.purpose !== 'cabotage' && !d.bookingNumber) ctx.addIssue({ code: 'custom', path: ['bookingNumber'], message: 'validation.required' });
    if (d.purpose === 'export_container' && !d.containerNumber) ctx.addIssue({ code: 'custom', path: ['containerNumber'], message: 'validation.required' });
    if (d.purpose === 'export_breakbulk' && !d.items.length) ctx.addIssue({ code: 'custom', path: ['items'], message: 'sav.errors.noItems' });
    if (d.purpose === 'cabotage' && !d.acknowledged) ctx.addIssue({ code: 'custom', path: ['acknowledged'], message: 'sav.errors.acknowledge' });
    // a chave tem de bater com o número, a série e o emitente digitados
    if (d.accessKey) {
      const k = parseNfeKey(d.accessKey);
      if (k && k.number !== d.number) ctx.addIssue({ code: 'custom', path: ['number'], message: 'sav.errors.keyMismatch' });
      if (k && k.series !== d.series) ctx.addIssue({ code: 'custom', path: ['series'], message: 'sav.errors.keyMismatch' });
      if (k && k.issuerCnpj !== d.issuerCnpj.padStart(14, '0'))
        ctx.addIssue({ code: 'custom', path: ['issuerCnpj'], message: 'sav.errors.keyMismatch' });
    }
  });
export type NfInput = z.infer<typeof nfSchema>;

export interface FiscalInvoice {
  id: string;
  purpose: NfPurpose;
  accessKey: string | null;
  number: number;
  series: number;
  issuedOn: string;
  cfop: string | null;
  issuerCnpj: string;
  issuerName: string;
  bookingNumber: string | null;
  containerNumber: string | null;
  vessel: string | null;
  ipiValue: number;
  icmsValue: number;
  totalValue: number;
  billingCode: string | null;
  reference: string | null;
  simplifiedTransit: boolean;
  reExport: boolean;
  cleared: boolean | null;
  status: 'registered' | 'received' | 'cancelled';
  /** Cor da lista: nota sem item ou sem contêiner, cadastrada, com agendamento de gate. */
  state: 'incomplete' | 'registered' | 'scheduled';
  items: (z.infer<typeof nfItemSchema> & { id: string; line: number; volumeM3: number | null; ncmText: string | null })[];
  createdBy: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------
// Booking de carga solta
// ---------------------------------------------------------------------
export const BOOKING_PURPOSES = ['direct_container', 'via_warehouse', 'break_bulk', 'rail', 'direct_rolltrailer', 'at_exporter'] as const;
export const BOOKING_CATEGORIES = ['normal', 'master', 'child'] as const;
export const breakbulkBookingSchema = z.object({
  vesselVisitId: z.string().uuid('validation.required'),
  shippingLineId: z.string().uuid('validation.required'),
  bookingNumber: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,29}$/, 'bookings.errors.number'),
  purpose: z.enum(BOOKING_PURPOSES),
  category: z.enum(BOOKING_CATEGORIES).default('normal'),
  masterBookingNumber: z.string().trim().toUpperCase().max(30).optional().nullable().transform((v) => v || null),
  reference: opt(60),
  stuffingPlannedAt: z.string().datetime({ offset: true }).optional().nullable().or(z.literal('').transform(() => null)),
  podUnlocode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}[A-Z0-9]{3}$/, 'bookings.errors.pod'),
  fndUnlocode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}[A-Z0-9]{3}$/, 'bookings.errors.pod').optional().nullable().or(z.literal('').transform(() => null)),
  exporterCompanyId: z.string().uuid().optional().nullable().or(z.literal('').transform(() => null)),
  exporterCnpj: opt(14),
  exporterName: opt(160),
  billingCnpj: opt(14),
  billingName: opt(160),
  lines: z
    .array(
      z.object({
        isoType: z.string().trim().toUpperCase().regex(/^[0-9A-Z]{4}$/, 'appointments.errors.isoType'),
        quantity: z.coerce.number().int().min(0, 'validation.range').max(999, 'validation.range'),
        imoClass: opt(5),
        unNumber: z.string().trim().regex(/^\d{4}$/, 'validation.un').optional().nullable().or(z.literal('')).transform((v) => v || null),
      }),
    )
    .min(1, 'bookings.errors.noLines')
    .max(10),
});
export type BreakbulkBookingInput = z.infer<typeof breakbulkBookingSchema>;
export type BreakbulkBookingState = 'incomplete' | 'noNf' | 'nf' | 'ovaEmptyNf' | 'ovaEmptyNoNf' | 'ovaDone' | 'emptyScheduled';
export interface BreakbulkBooking {
  id: string;
  bookingNumber: string;
  purpose: (typeof BOOKING_PURPOSES)[number];
  category: (typeof BOOKING_CATEGORIES)[number];
  masterBookingNumber: string | null;
  reference: string | null;
  vessel: { id: string; label: string; dryCutoffAt: string | null } | null;
  line: { id: string; name: string } | null;
  exporter: { id: string | null; name: string | null; cnpj: string | null };
  billing: { cnpj: string | null; name: string | null };
  podUnlocode: string | null;
  fndUnlocode: string | null;
  stuffingPlannedAt: string | null;
  lines: { isoType: string; quantity: number; imoClass: string | null; unNumber: string | null }[];
  containers: number;
  nfs: number;
  state: BreakbulkBookingState;
  createdAt: string;
}

// ---------------------------------------------------------------------
// Averbação (despachante; PCI também pela transportadora)
// ---------------------------------------------------------------------
export const AVERBACAO_KINDS = ['declaration', 'cabotage', 'pci'] as const;
export type AverbacaoKind = (typeof AVERBACAO_KINDS)[number];
export const AVERBACAO_STATUSES = ['requested', 'divergent', 'approved', 'denied', 'cancelled'] as const;
export type AverbacaoStatus = (typeof AVERBACAO_STATUSES)[number];
export const averbacaoSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    kind: z.enum(AVERBACAO_KINDS),
    presenceRef: opt(40),
    vesselVisitId: z.string().uuid().optional().nullable().or(z.literal('').transform(() => null)),
    importerCnpj: z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 11 || v.length === 14, 'validation.cnpj'),
    importerName: z.string().trim().min(2, 'validation.required').max(160),
    docType: z.string().trim().toUpperCase().min(2).max(10),
    docNumber: z.string().trim().toUpperCase().regex(/^[A-Z0-9./-]{3,40}$/, 'customs.errors.number'),
    trading: z.boolean().default(false),
    agentCnpj: z
      .string()
      .transform((v) => v.replace(/\D/g, ''))
      .refine((v) => v === '' || v.length === 14, 'validation.cnpj')
      .transform((v) => v || null)
      .optional()
      .nullable(),
    reference: opt(60),
    clearedOn: optDate,
    icmsLinked: z.boolean().default(false),
    mode: z.enum(['road', 'rail']).default('road'),
    carrierCnpj: z
      .string()
      .transform((v) => v.replace(/\D/g, ''))
      .refine((v) => v === '' || v.length === 14, 'validation.cnpj')
      .transform((v) => v || null)
      .optional()
      .nullable(),
    /** PCI: os CEs (conhecimentos) que a PCI cobre; cabotagem: os contêineres. */
    ceNumbers: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9./-]{3,40}$/, 'customs.errors.number')).max(50).default([]),
    containers: z.array(container).max(200).default([]),
    notes: opt(300),
  })
  .superRefine((d, ctx) => {
    const ok: Record<AverbacaoKind, string[]> = { declaration: ['DI', 'DA', 'DSI', 'DUIMP'], cabotage: ['CTAC', 'CE'], pci: ['PCI'] };
    if (!ok[d.kind].includes(d.docType)) ctx.addIssue({ code: 'custom', path: ['docType'], message: 'sav.errors.docType' });
    if (d.kind === 'pci' && !d.ceNumbers.length) ctx.addIssue({ code: 'custom', path: ['ceNumbers'], message: 'sav.errors.noCe' });
  });
export type AverbacaoInput = z.infer<typeof averbacaoSchema>;
export interface AverbacaoRequest {
  id: string;
  number: string;
  kind: AverbacaoKind;
  status: AverbacaoStatus;
  requester: { id: string; name: string; type: string };
  presenceRef: string | null;
  vessel: string | null;
  importer: { cnpj: string; name: string };
  docType: string;
  docNumber: string;
  trading: boolean;
  agentCnpj: string | null;
  reference: string | null;
  clearedOn: string | null;
  icmsLinked: boolean;
  mode: 'road' | 'rail';
  carrierCnpj: string | null;
  ceNumbers: string[];
  containers: string[];
  notes: string | null;
  decisionNotes: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  transportReleased: boolean;
  createdAt: string;
}

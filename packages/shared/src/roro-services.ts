import { z } from 'zod';

/**
 * Ro-Ro R7: serviços técnicos EPC / VPC, lavagem (Clean Cargo Policy) e tratamento fitossanitário BMSB.
 * A ordem é aberta pelo terminal em nome do cliente; a equipe executa as etapas na sequência.
 * BMSB: destino Austrália / Nova Zelândia na temporada pede tratamento concluído, liberado e dentro do prazo para embarcar.
 */

export const SERVICE_KINDS = ['epc', 'wash', 'bmsb'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];
/** Serviços de uma ordem EPC / VPC, na ordem em que costumam ser feitos. */
export const EPC_SERVICES = ['preservation', 'customization', 'accessorization', 'homologation', 'fueling', 'tire_change', 'ev_charge'] as const;
export type EpcService = (typeof EPC_SERVICES)[number];
export const SERVICE_STEPS = [...EPC_SERVICES, 'wash', 'bmsb_heat', 'bmsb_fumigation'] as const;
export type ServiceStepCode = (typeof SERVICE_STEPS)[number];
export const SERVICE_STATUSES = ['awaiting_auth', 'pending', 'in_progress', 'done', 'refused', 'cancelled', 'waived'] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];
export const OPEN_SERVICE_STATUSES: readonly ServiceStatus[] = ['awaiting_auth', 'pending', 'in_progress'];
export const WASH_TYPES = ['car_wash', 'high_pressure'] as const;
export type WashType = (typeof WASH_TYPES)[number];
export const DEST_COMPLIANCE = ['compliant', 'non_compliant', 'unknown'] as const;
export type DestCompliance = (typeof DEST_COMPLIANCE)[number];
export const AUTH_CHANNELS = ['email', 'phone', 'portal', 'other'] as const;
export const BMSB_METHODS = ['heat', 'fumigation'] as const;
export type BmsbMethod = (typeof BMSB_METHODS)[number];
export const BMSB_REGULATIONS = ['dawr_au', 'mpi_nz'] as const;
export type BmsbRegulation = (typeof BMSB_REGULATIONS)[number];
export const ASSET_KINDS = ['jump_start', 'tool', 'consumable'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const COMPETENCES = ['ramp_driver', 'yard_driver', 'forklift', 'ev_handling', 'fumigation', 'pdi_surveyor', 'lashing'] as const;
export type Competence = (typeof COMPETENCES)[number];

// ------------------------------------------------------------------ BMSB
/** Configuração do terminal (settings.roro.bmsb); a temporada vira o ano (set → abr). */
export interface BmsbConfig {
  countries: string[];
  seasonStart: string; // MM-DD
  seasonEnd: string; // MM-DD
  /** horas entre o fim do tratamento e o embarque (DAWR: 120 h) */
  windowHours: number;
}
export const DEFAULT_BMSB: BmsbConfig = { countries: ['AU', 'NZ'], seasonStart: '09-01', seasonEnd: '04-30', windowHours: 120 };
export function bmsbConfig(raw: unknown): BmsbConfig {
  const r = (raw ?? {}) as Partial<BmsbConfig>;
  const md = (v: unknown, d: string) => (typeof v === 'string' && /^\d{2}-\d{2}$/.test(v) ? v : d);
  return {
    countries: Array.isArray(r.countries) && r.countries.length ? r.countries.map((c) => String(c).toUpperCase().slice(0, 2)) : DEFAULT_BMSB.countries,
    seasonStart: md(r.seasonStart, DEFAULT_BMSB.seasonStart),
    seasonEnd: md(r.seasonEnd, DEFAULT_BMSB.seasonEnd),
    windowHours: Number.isFinite(Number(r.windowHours)) && Number(r.windowHours) > 0 ? Number(r.windowHours) : DEFAULT_BMSB.windowHours,
  };
}
/** Data dentro da temporada (comparando MM-DD; aceita temporada que vira o ano). */
export function inBmsbSeason(at: Date, cfg: BmsbConfig, timeZone = 'America/Sao_Paulo'): boolean {
  const md = new Intl.DateTimeFormat('en-CA', { timeZone, month: '2-digit', day: '2-digit' }).format(at).replace('/', '-');
  return cfg.seasonStart <= cfg.seasonEnd ? md >= cfg.seasonStart && md <= cfg.seasonEnd : md >= cfg.seasonStart || md <= cfg.seasonEnd;
}
/** Regulamento do destino (pelo país do POD), ou null se o destino não pede BMSB. */
export function bmsbRegulation(pod: string | null | undefined, cfg: BmsbConfig): BmsbRegulation | null {
  const c = pod?.slice(0, 2).toUpperCase();
  if (!c || !cfg.countries.includes(c)) return null;
  return c === 'NZ' ? 'mpi_nz' : 'dawr_au';
}
/** Calor para carros e máquinas menores; fumigação para carga de projeto, MAFI e máquinas grandes. */
export const bmsbMethodFor = (unitType: string | null | undefined): BmsbMethod =>
  ['mafi', 'static', 'high_heavy', 'bus'].includes(unitType ?? '') ? 'fumigation' : 'heat';

/** Situação do BMSB de um veículo, do pior para o melhor. */
export const BMSB_STATES = ['none', 'expired', 'risk', 'open', 'treated', 'valid', 'waived'] as const;
export type BmsbState = (typeof BMSB_STATES)[number];

// ------------------------------------------------------------------ formulários
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .optional()
    .nullable()
    .transform((v) => v || null);
const optUuid = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => v || null);
const optDate = z
  .string()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => v || null)
  .refine((v) => !v || !Number.isNaN(Date.parse(v)), 'validation.date');

export const serviceOrderSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    vehicleId: z.string().uuid('validation.required'),
    kind: z.enum(SERVICE_KINDS, { errorMap: () => ({ message: 'validation.required' }) }),
    clientCompanyId: optUuid,
    clientRef: optText(60),
    dueAt: optDate,
    notes: optText(500),
    services: z.array(z.enum(EPC_SERVICES)).max(EPC_SERVICES.length).default([]),
    washType: z.enum(WASH_TYPES).optional().nullable().or(z.literal('')).transform((v) => v || null),
    destCompliance: z.enum(DEST_COMPLIANCE).optional().nullable().or(z.literal('')).transform((v) => v || null),
    bmsbMethod: z.enum(BMSB_METHODS).optional().nullable().or(z.literal('')).transform((v) => v || null),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'epc' && !v.services.length) ctx.addIssue({ code: 'custom', path: ['services'], message: 'roro.services.errors.noServices' });
    if (v.kind === 'epc' && new Set(v.services).size !== v.services.length) ctx.addIssue({ code: 'custom', path: ['services'], message: 'roro.services.errors.serviceTwice' });
    if (v.kind === 'wash' && !v.washType) ctx.addIssue({ code: 'custom', path: ['washType'], message: 'validation.required' });
  });
export type ServiceOrderInput = z.infer<typeof serviceOrderSchema>;

export const serviceListSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  kind: z.enum(SERVICE_KINDS).optional().or(z.literal('')).transform((v) => v || null),
  status: z.enum(['open', 'closed', 'all', ...SERVICE_STATUSES]).default('open'),
  q: optText(60),
});
export const serviceAuthSchema = z.object({
  approved: z.boolean(),
  byName: z.string().trim().min(3, 'validation.required').max(80, 'validation.tooLong'),
  channel: z.enum(AUTH_CHANNELS, { errorMap: () => ({ message: 'validation.required' }) }),
  notes: optText(300),
});
export const serviceStepSchema = z.object({ notes: optText(300) });
export const serviceCancelSchema = z.object({ reason: z.string().trim().min(3, 'validation.required').max(300, 'validation.tooLong') });
export const phytoReleaseSchema = z.object({
  certificateNo: z.string().trim().toUpperCase().min(3, 'validation.required').max(40, 'validation.tooLong'),
  notes: optText(300),
});
export const bmsbWaiveSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  vehicleId: z.string().uuid('validation.required'),
  reason: z.string().trim().min(5, 'validation.required').max(300, 'validation.tooLong'),
});
export const bmsbBulkSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  vehicleIds: z.array(z.string().uuid()).min(1, 'roro.holds.errors.none').max(200, 'roro.holds.errors.tooMany'),
  dueAt: optDate,
});

const qty = z.coerce.number({ invalid_type_error: 'validation.number' }).min(0, 'validation.number').max(1_000_000, 'validation.number');
export const assetSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  kind: z.enum(ASSET_KINDS, { errorMap: () => ({ message: 'validation.required' }) }),
  code: z.string().trim().toUpperCase().min(2, 'validation.required').max(20, 'validation.tooLong'),
  name: z.string().trim().min(2, 'validation.required').max(80, 'validation.tooLong'),
  unit: optText(10),
  qty: qty.default(1),
  minQty: z.union([qty, z.literal(''), z.null()]).optional().transform((v) => (v === '' || v == null ? null : v)),
  notes: optText(300),
});
export const assetPatchSchema = assetSchema.omit({ facilityId: true, kind: true, qty: true }).partial().extend({
  status: z.enum(['available', 'maintenance']).optional(),
  active: z.boolean().optional(),
});
export const assetMoveSchema = z
  .object({
    kind: z.enum(['in', 'out', 'checkout', 'return', 'maintenance']),
    qty: z.union([qty, z.literal(''), z.null()]).optional().transform((v) => (v === '' || v == null ? null : v)),
    party: optText(80),
    reason: optText(200),
  })
  .superRefine((v, ctx) => {
    if ((v.kind === 'in' || v.kind === 'out') && !v.qty) ctx.addIssue({ code: 'custom', path: ['qty'], message: 'validation.required' });
    if (v.kind === 'checkout' && !v.party) ctx.addIssue({ code: 'custom', path: ['party'], message: 'validation.required' });
  });
export const certificationSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  personName: z.string().trim().min(3, 'validation.required').max(80, 'validation.tooLong'),
  personDoc: optText(30),
  competence: z.enum(COMPETENCES, { errorMap: () => ({ message: 'validation.required' }) }),
  documentNo: optText(40),
  issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date').optional().nullable().or(z.literal('')).transform((v) => v || null),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'),
  notes: optText(300),
});
export const certificationPatchSchema = certificationSchema.omit({ facilityId: true }).partial().extend({ active: z.boolean().optional() });

// ------------------------------------------------------------------ respostas
export interface ServiceStep {
  id: string;
  seq: number;
  service: ServiceStepCode;
  status: 'pending' | 'in_progress' | 'done';
  startedAt: string | null;
  finishedAt: string | null;
  startedBy: string | null;
  finishedBy: string | null;
  notes: string | null;
}
export interface ServiceOrderRow {
  id: string;
  number: string;
  kind: ServiceKind;
  status: ServiceStatus;
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  pod: string | null;
  vessel: string | null;
  etd: string | null;
  position: string | null;
  client: string | null;
  clientRef: string | null;
  dueAt: string | null;
  createdAt: string;
  doneAt: string | null;
  /** etapa atual (a primeira não concluída) e o total */
  current: ServiceStepCode | null;
  stepsDone: number;
  stepsTotal: number;
  washType: WashType | null;
  destCompliance: DestCompliance | null;
  bmsbMethod: BmsbMethod | null;
  regulation: BmsbRegulation | null;
  validUntil: string | null;
  phytoReleasedAt: string | null;
}
export interface ServiceOrder extends ServiceOrderRow {
  clientCompanyId: string | null;
  notes: string | null;
  steps: ServiceStep[];
  requestedBy: string | null;
  authRequestedAt: string | null;
  authByName: string | null;
  authChannel: string | null;
  authAt: string | null;
  authNotes: string | null;
  notified: number;
  treatedAt: string | null;
  certificateNo: string | null;
  phytoReleasedBy: string | null;
  phytoNotes: string | null;
  waiverReason: string | null;
  cancelReason: string | null;
  /** o que quem está vendo pode fazer agora */
  can: { start: boolean; finish: boolean; authorize: boolean; cancel: boolean; release: boolean };
}
export interface ServiceKpis {
  open: number;
  awaitingAuth: number;
  inProgress: number;
  doneToday: number;
  bmsbAtRisk: number;
}
export interface BmsbRow {
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  unitType: string;
  pod: string | null;
  regulation: BmsbRegulation;
  vessel: string | null;
  etd: string | null;
  position: string | null;
  status: string;
  state: BmsbState;
  orderId: string | null;
  orderNumber: string | null;
  orderStatus: ServiceStatus | null;
  method: BmsbMethod | null;
  treatedAt: string | null;
  validUntil: string | null;
  phytoReleasedAt: string | null;
  certificateNo: string | null;
  waiverReason: string | null;
}
export interface BmsbBoard {
  season: boolean;
  config: BmsbConfig;
  rows: BmsbRow[];
}
export interface SupportAsset {
  id: string;
  kind: AssetKind;
  code: string;
  name: string;
  unit: string | null;
  qty: number;
  minQty: number | null;
  low: boolean;
  status: 'available' | 'in_use' | 'maintenance';
  holder: string | null;
  holderAt: string | null;
  notes: string | null;
  active: boolean;
  moves: { kind: string; qty: number | null; party: string | null; reason: string | null; user: string | null; at: string }[];
}
export interface Certification {
  id: string;
  personName: string;
  personDoc: string | null;
  competence: Competence;
  documentNo: string | null;
  issuedOn: string | null;
  validUntil: string;
  /** dias até vencer (negativo: vencida) */
  days: number;
  state: 'valid' | 'expiring' | 'expired';
  notes: string | null;
  active: boolean;
}

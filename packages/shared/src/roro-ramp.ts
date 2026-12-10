import { z } from 'zod';
import type { RoroUnitType, VehicleHoldType } from './roro';

/**
 * Ro-Ro R2: operação de navio pela rampa. Descarga só verifica o manifesto (verify-only);
 * embarque confere e posiciona no plano de convés. Uma leitura conta uma vez (deduplicação no banco).
 */

export const RAMP_OPERATIONS = ['discharge', 'load'] as const;
export type RampOperation = (typeof RAMP_OPERATIONS)[number];
export const RAMP_MODES = ['stern', 'side'] as const;
export const READ_MODES = ['scan', 'tail', 'vin', 'manual'] as const;
export type ReadMode = (typeof READ_MODES)[number];
export const TALLY_EXCEPTIONS = ['wrong_port', 'not_on_manifest', 'extra_unit'] as const;
export type TallyException = (typeof TALLY_EXCEPTIONS)[number];

/** O que o conferente leu → o que procurar: VIN inteiro (achado dentro do texto do QR), cauda ou código alternativo. */
export function parseRead(raw: string): { vin: string | null; tail: string | null; code: string } {
  const code = raw.trim().toUpperCase().replace(/[\s.\-_]/g, '');
  const vin = code.match(/[A-HJ-NPR-Z0-9]{17}/)?.[0] ?? null;
  const tail = !vin && /^[A-HJ-NPR-Z0-9]{3,9}$/.test(code) ? code : null;
  return { vin, tail, code };
}

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .optional()
    .nullable()
    .transform((v) => v || null);
const optNum = (min: number, max: number) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v) => (v === '' || v == null ? null : Number(String(v).replace(',', '.'))))
    .refine((v) => v == null || (Number.isFinite(v) && v >= min && v <= max), 'validation.range');

export const gangSchema = z.object({
  code: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9]{1,3}$/, 'roro.ramp.errors.gangCode')),
  lead: optText(80),
  drivers: z.array(z.string().trim().min(1).max(80)).max(30, 'validation.range').default([]),
});
export const rampOpSchema = z
  .object({
    vesselVisitId: z.string().uuid('validation.required'),
    operation: z.enum(RAMP_OPERATIONS, { errorMap: () => ({ message: 'validation.required' }) }),
    rampMode: z.enum(RAMP_MODES).default('stern'),
    berth: optText(20),
    gangs: z.array(gangSchema).max(8, 'validation.range').default([]),
  })
  .superRefine((v, ctx) => {
    const codes = v.gangs.map((g) => g.code);
    if (new Set(codes).size !== codes.length) ctx.addIssue({ code: 'custom', path: ['gangs'], message: 'roro.ramp.errors.gangDuplicate' });
  });
export const rampOpUpdateSchema = z.object({
  rampMode: z.enum(RAMP_MODES).optional(),
  berth: optText(20),
  gangs: z.array(gangSchema).max(8, 'validation.range').optional(),
});

export const tallySchema = z.object({
  read: z.string().trim().min(3, 'roro.ramp.errors.readShort').max(120, 'validation.tooLong'),
  mode: z.enum(READ_MODES).default('manual'),
  vehicleId: z.string().uuid().optional().nullable(), // escolha entre candidatos quando a cauda bate em mais de um
  gang: optText(3),
  driverName: optText(80),
  damaged: z.boolean().default(false),
  damageNote: optText(200),
  // embarque: já posiciona no convés
  laneId: z.string().uuid().optional().nullable(),
  deck: optText(10),
  hold: optText(10),
  facing: z.enum(['fwd', 'aft']).default('fwd'),
});
export type TallyInput = z.infer<typeof tallySchema>;

export const exceptionReviewSchema = z.object({
  decision: z.enum(['accept', 'reject']),
  notes: optText(300),
  // aceitar uma unidade extra na descarga cria o aviso dela
  unitType: z.enum(['car', 'van', 'truck', 'bus', 'mafi', 'static', 'high_heavy']).optional(),
  make: optText(60),
  model: optText(80),
});

export const stowSchema = z
  .object({
    vehicleId: z.string().uuid('validation.required'),
    laneId: z.string().uuid().optional().nullable(),
    deck: optText(10),
    hold: optText(10),
    facing: z.enum(['fwd', 'aft']).default('fwd'),
  })
  .superRefine((v, ctx) => {
    if (!v.laneId && !v.deck) ctx.addIssue({ code: 'custom', path: ['laneId'], message: 'roro.ramp.errors.stowWhere' });
  });

export const deckSchema = z.object({
  deckNo: z.coerce.number({ invalid_type_error: 'validation.number' }).int('validation.number').min(1, 'validation.range').max(20, 'validation.range'),
  name: optText(40),
  heightM: optNum(0, 60),
  maxHeightM: optNum(1, 8),
});
export const laneBulkSchema = z.object({
  deckId: z.string().uuid('validation.required'),
  hold: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9-]{1,6}$/, 'roro.ramp.errors.hold')),
  count: z.coerce.number().int().min(1, 'validation.range').max(40, 'validation.range'),
  lengthM: optNum(5, 300),
  ceuCapacity: optNum(1, 300),
  maxWeightT: optNum(1, 2000),
});
export const vesselLaneUpdateSchema = z.object({
  lengthM: optNum(5, 300),
  ceuCapacity: optNum(1, 300),
  maxWeightT: optNum(1, 2000),
  noGo: z.boolean().optional(),
});
export const mafiSchema = z.object({
  parentId: z.string().uuid('validation.required'),
  level: z.coerce.number().int().min(1, 'roro.ramp.errors.mafiLevel').max(4, 'roro.ramp.errors.mafiLevel'),
});
export const lashingSchema = z.object({ notes: optText(1000) });

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export interface RampGang {
  code: string;
  lead: string | null;
  drivers: string[];
}
export interface RampOp {
  id: string;
  vesselVisitId: string;
  operation: RampOperation;
  rampMode: 'stern' | 'side';
  berth: string | null;
  gangs: RampGang[];
  status: 'open' | 'closed';
  startedAt: string;
  closedAt: string | null;
}
export interface RampVisitRow {
  id: string;
  vessel: string;
  vesselId: string;
  visitRef: string;
  line: string | null;
  eta: string | null;
  etd: string | null;
  phase: string;
  toDischarge: number;
  toLoad: number;
  discharged: number;
  loaded: number;
  ops: RampOp[];
  hasDeckPlan: boolean;
}
export interface TallyRow {
  id: string;
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  pod: string | null;
  gang: string | null;
  driver: string | null;
  mode: ReadMode;
  at: string;
  user: string | null;
  stowed: string | null;
}
export interface TallyExceptionRow {
  id: string;
  kind: TallyException;
  read: string;
  vehicleId: string | null;
  vin: string | null;
  detail: string | null;
  gang: string | null;
  notes: string | null;
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
  createdBy: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  reviewNotes: string | null;
}
export interface RampBoard {
  op: RampOp;
  vessel: string;
  visitRef: string;
  planned: number;
  done: number;
  remaining: number;
  ratePerHour: number | null;
  lastHour: number;
  damages: number;
  pendingExceptions: number;
  /** R3: ocorrências abertas dos veículos desta operação (não liga, pneu furado…) */
  troubles: { vehicleId: string; vin: string; kind: string; notes: string | null }[];
  byGang: { gang: string; n: number; lastHour: number }[];
  byMake: { make: string; n: number; planned: number }[];
  recent: TallyRow[];
}
/** Painel público: só números agregados (sem VIN, nomes ou avarias). */
export interface RampPublicBoard {
  vessel: string;
  operation: RampOperation;
  planned: number;
  done: number;
  remaining: number;
  ratePerHour: number | null;
  lastHour: number;
  byGang: { gang: string; n: number }[];
  updatedAt: string;
}
export type TallyOutcome = 'ok' | 'duplicate' | 'exception' | 'ambiguous' | 'blocked';
export interface TallyResult {
  outcome: TallyOutcome;
  code: string; // chave da mensagem
  vehicle: { id: string; vin: string; make: string | null; model: string | null; color: string | null; pod: string | null; unitType: RoroUnitType; keyTag: string | null } | null;
  candidates?: { id: string; vin: string; make: string | null; model: string | null; color: string | null }[];
  exception?: { id: string; kind: TallyException };
  holds?: VehicleHoldType[];
  stowed?: string | null;
  /** R3: ocorrências abertas do veículo lido (aviso; não impede a conferência) */
  troubles?: string[];
  done: number;
  remaining: number;
}
export interface DeckLaneView {
  id: string;
  code: string;
  hold: string;
  seq: number;
  lengthM: number | null;
  ceuCapacity: number | null;
  maxWeightT: number | null;
  noGo: boolean;
  usedCeu: number;
  usedM: number;
  weightT: number;
  vehicles: { id: string; vin: string; make: string | null; model: string | null; pod: string | null; facing: 'fwd' | 'aft'; unitType: RoroUnitType }[];
}
export interface DeckView {
  id: string;
  deckNo: number;
  name: string | null;
  heightM: number | null;
  maxHeightM: number | null;
  lanes: DeckLaneView[];
  holds: { hold: string; units: number; weightT: number; usedCeu: number; ceuCapacity: number; full: boolean }[];
}
export interface DeckPlanView {
  visitId: string;
  vesselId: string;
  vessel: string;
  decks: DeckView[];
  textual: { vehicleId: string; vin: string; make: string | null; deck: string | null; hold: string | null; pod: string | null }[];
  unstowed: { id: string; vin: string; make: string | null; model: string | null; pod: string | null; ceu: number; unitType: RoroUnitType; weightT: number | null }[];
  totals: { units: number; weightT: number; cgHeightM: number | null };
}

import { z } from 'zod';
import type { TruckOp } from './operations';

/* ------------------------------------------------------------------ */
/* Granéis sólidos (grãos): tombadores, silos, bicas e tulhas           */
/* ------------------------------------------------------------------ */

export const DRY_TABS = ['all', 'unload', 'load'] as const;

/**
 * Limites de classificação (ilustrativos). Acima do limite há desconto no peso;
 * acima do limite de recusa a carga não é recebida. Cada terminal ajusta ao padrão oficial e ao contrato do cliente.
 */
export const GRAIN_LIMITS = { moisture: 14, impurity: 1, damaged: 8 } as const;
export const GRAIN_REJECT = { moisture: 18, impurity: 3, damaged: 15 } as const;
/** Pontos percentuais de desconto por ponto acima do limite. */
export const GRAIN_DISCOUNT_RATE = { moisture: 1.5, impurity: 1, damaged: 0.5 } as const;

export type GrainDecision = 'accept' | 'accept_with_discount' | 'send_to_dryer' | 'reject';

export function classifyGrain(r: { moisture: number; impurity: number; damaged: number }) {
  const keys = ['moisture', 'impurity', 'damaged'] as const;
  const over = keys.filter((k) => r[k] > GRAIN_LIMITS[k]);
  const reject = keys.some((k) => r[k] > GRAIN_REJECT[k]);
  const discount = Math.round(over.reduce((a, k) => a + (r[k] - GRAIN_LIMITS[k]) * GRAIN_DISCOUNT_RATE[k], 0) * 100) / 100;
  const decision: GrainDecision = reject ? 'reject' : over.length === 0 ? 'accept' : over.includes('moisture') ? 'send_to_dryer' : 'accept_with_discount';
  return { withinSpec: over.length === 0, over, discountPct: reject ? 0 : discount, decision };
}

const plate = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/, 'warehouse.errors.plate'));
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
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
const pct = (max: number) => z.coerce.number({ invalid_type_error: 'validation.number' }).min(0, 'validation.range').max(max, 'validation.range');

export const dryOpInputSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  direction: z.enum(['unload', 'load'], { errorMap: () => ({ message: 'validation.required' }) }),
  scheduledAt: z.string().datetime({ offset: true, message: 'validation.required' }),
  vehiclePlate: plate,
  carrierCompanyId: optUuid,
  ownerCompanyId: optUuid,
  driverName: optText(120),
  productId: z.string().uuid('validation.required'),
  document: optText(120),
  /** Recebimento: líquido da NF-e; expedição: quantidade da ordem (t). */
  plannedT: z.coerce.number({ invalid_type_error: 'validation.number' }).min(1, 'validation.range').max(80, 'validation.range'),
  notes: optText(500),
});
export type DryOpInput = z.infer<typeof dryOpInputSchema>;

/** Chegada: peso na balança de entrada (bruto no recebimento, tara na expedição). */
export const entryWeightSchema = z.object({ weightKg: z.coerce.number({ invalid_type_error: 'validation.number' }).min(3000, 'validation.range').max(80000, 'validation.range') });
export const classifySchema = z.object({ moisture: pct(40), impurity: pct(30), damaged: pct(100) });
export type ClassifyInput = z.infer<typeof classifySchema>;
export const thermometrySchema = z.object({ temperatureC: z.coerce.number({ invalid_type_error: 'validation.number' }).min(-10, 'validation.range').max(80, 'validation.range') });
export const stockCountSchema = z.object({ stockT: z.coerce.number({ invalid_type_error: 'validation.number' }).min(0, 'validation.range').max(200000, 'validation.range') });

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export type GrainSample = {
  moisture: number;
  impurity: number;
  damaged: number;
  withinSpec: boolean;
  discountPct: number;
  decision: GrainDecision;
  at: string;
};

export type DryOp = TruckOp & { sample: GrainSample | null };

export type Silo = {
  id: string;
  code: string;
  kind: 'silo' | 'loadout_bin' | 'gravity_bin';
  productId: string | null;
  product: string | null;
  productCode: string | null;
  capacity: number;
  stock: number;
  pct: number;
  highPct: number;
  temperatureC: number | null;
  maxTempC: number;
  measuredAt: string | null;
  thermoAt: string | null;
  status: string;
  reason: string | null;
  /** Silo de expedição e tulha: silo de armazenagem que os abastece. */
  sourceId: string | null;
  source: string | null;
  state: 'idle' | 'receiving' | 'dispatching' | 'high' | 'hot' | 'empty' | 'maintenance' | 'unmeasured';
};

export type DryPoint = {
  id: string;
  code: string;
  kind: 'dumper' | 'spout' | 'chute';
  /** Tombador: silo de destino; bica/tulha: silo de expedição ou tulha de origem. */
  unitId: string | null;
  unit: string | null;
  productId: string | null;
  product: string | null;
  productCode: string | null;
  status: string;
  reason: string | null;
  rateTph: number | null;
  hopper: string | null;
  hopperT: number | null;
  opId: string | null;
};

export type DryBoard = {
  facilityId: string;
  timezone: string;
  date: string;
  kpis: {
    inTerminal: number;
    triage: number;
    blocked: number;
    receivedT: number;
    dispatchedT: number;
    storedT: number;
    capacityT: number;
    dumpersFree: number;
    dumpersTotal: number;
    dumpersDown: string[];
    alerts: { code: string; kind: 'high' | 'hot'; pct: number; temperatureC: number | null }[];
  };
  points: DryPoint[];
  ops: DryOp[];
  silos: Silo[];
};

export type DryOptions = {
  carriers: { id: string; label: string }[];
  owners: { id: string; label: string }[];
  products: { id: string; code: string; label: string }[];
};

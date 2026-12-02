import { z } from 'zod';
import { isContainerNumber } from './appointments';

/* ------------------------------------------------------------------ */
/* Terminal ferroviário: composições, linhas, vagões e carga            */
/* ------------------------------------------------------------------ */

export const WAGON_STATES = ['empty', 'loading', 'loaded', 'sealed', 'full', 'unloading', 'unloaded', 'damaged'] as const;
export type WagonState = (typeof WAGON_STATES)[number];
export type TrainState = 'planned' | 'arrived' | 'unloading' | 'unloaded' | 'forming' | 'ready' | 'released' | 'departed' | 'cancelled';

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

export const trainInputSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  trainCode: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9-]{2,19}$/, 'rail.errors.trainCode')),
  direction: z.enum(['inbound', 'outbound'], { errorMap: () => ({ message: 'validation.required' }) }),
  scheduledAt: z.string().datetime({ offset: true, message: 'validation.required' }),
  operatorCompanyId: optUuid,
  originStation: optText(120),
  destinationStation: optText(120),
  maxGrossT: z.coerce.number({ invalid_type_error: 'validation.number' }).min(100, 'validation.range').max(20000, 'validation.range').optional().nullable(),
  locomotiveIds: z.array(z.string().uuid()).max(6, 'validation.range').default([]),
  notes: optText(500),
});
export type TrainInput = z.infer<typeof trainInputSchema>;

export const wagonPickSchema = z.object({ wagonId: z.string().uuid('validation.required') });
export const containerPickSchema = z.object({ yardInventoryId: z.string().uuid('validation.required') });
export const planContainerSchema = z.object({
  containerNumber: z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => v.replace(/[\s-]/g, ''))
    .refine(isContainerNumber, 'validation.container'),
});
export const sealSchema = z.object({
  seals: z
    .array(
      z
        .string()
        .trim()
        .toUpperCase()
        .pipe(z.string().regex(/^[A-Z0-9-]{4,20}$/, 'rail.errors.seal')),
    )
    .min(1, 'validation.required')
    .max(6, 'validation.range'),
});

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export type WagonUnit = { loadId: string; container: string; iso: string | null; teu: number; weightT: number };

export type RailWagon = {
  id: string;
  trainWagonId: string | null;
  number: string;
  typeCode: string;
  typeName: string;
  category: 'platform' | 'hopper' | 'tank' | 'boxcar' | 'gondola' | 'car_carrier';
  trackId: string | null;
  track: string | null;
  position: number | null;
  /** Posição na composição. */
  trainPosition: number | null;
  trainId: string | null;
  train: string | null;
  direction: 'inbound' | 'outbound' | null;
  /** Situação na composição; fora de composição: vazio ou avariado. */
  state: WagonState;
  wagonStatus: string;
  tareT: number;
  capacity: number | null;
  uom: string;
  teuCapacity: number | null;
  maxGrossT: number | null;
  cargoT: number;
  /** Granel no vagão (t ou m³), já descontado o que foi descarregado. */
  bulkQty: number;
  product: string | null;
  productCode: string | null;
  teuUsed: number;
  grossT: number;
  units: WagonUnit[];
  seals: string[];
  damage: string | null;
  destination: string | null;
  documents: { type: string; number: string | null; status: string }[];
};

export type RailTrack = {
  id: string;
  code: string;
  name: string;
  purpose: string;
  maxWagons: number | null;
  status: string;
  reason: string | null;
  equipment: string | null;
  equipmentType: string | null;
  /** Silo de expedição (bica) ou tanque (braço de descarga) ligado à linha. */
  unit: string | null;
  unitProduct: string | null;
  wagons: RailWagon[];
};

export type RailTrain = {
  id: string;
  code: string;
  direction: 'inbound' | 'outbound';
  state: TrainState;
  scheduledAt: string;
  arrivedAt: string | null;
  releasedAt: string | null;
  departedAt: string | null;
  origin: string | null;
  destination: string | null;
  operatorId: string | null;
  operator: string | null;
  locomotives: string[];
  maxGrossT: number | null;
  grossT: number;
  wagons: number;
  done: number;
  pending: number;
  damaged: number;
  overweight: number;
  ready: boolean;
  notes: string | null;
  documents: { type: string; number: string | null; status: string }[];
};

export type RailQueueItem = { id: string; container: string; iso: string | null; teu: number; weightT: number; where: string | null };

export type RailBoard = {
  facilityId: string;
  timezone: string;
  date: string;
  kpis: {
    inTerminal: number;
    forming: number;
    unloading: number;
    wagonsInYard: number;
    damaged: number;
    nextDeparture: { code: string; at: string; ready: boolean; pending: number } | null;
    queue: number;
    queueTrain: string | null;
    grainT: number;
    dispatchedT: number;
  };
  trains: RailTrain[];
  tracks: RailTrack[];
  /** Contêineres programados (no pátio, ainda não embarcados) por composição. */
  queue: Record<string, RailQueueItem[]>;
};

export type RailOptions = {
  operators: { id: string; label: string }[];
  locomotives: { id: string; label: string; operatorId: string | null }[];
};

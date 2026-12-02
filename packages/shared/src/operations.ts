import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Pátio de veículos (cegonhas/pranchas) e granéis líquidos (caminhões-tanque) */
/* ------------------------------------------------------------------ */

export const OP_STATUSES = ['scheduled', 'waiting', 'at_bay', 'running', 'weighing', 'done', 'cancelled'] as const;
export type OpStatus = (typeof OP_STATUSES)[number];
/** Situação mostrada: "blocked" é uma operação ainda não iniciada com bloqueio. */
export type OpState = OpStatus | 'blocked';
export const VEHICLE_TABS = ['all', 'waiting', 'running', 'done'] as const;
export const LIQUID_TABS = ['all', 'load', 'unload'] as const;

/** VIN: 17 caracteres, sem I, O e Q. */
export const isVin = (v: string) => /^[A-HJ-NPR-Z0-9]{17}$/.test(v);
const vin = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isVin, 'vehicleYard.errors.vin');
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

const opBase = {
  facilityId: z.string().uuid('validation.required'),
  direction: z.enum(['unload', 'load'], { errorMap: () => ({ message: 'validation.required' }) }),
  scheduledAt: z.string().datetime({ offset: true, message: 'validation.required' }),
  vehiclePlate: plate,
  carrierCompanyId: optUuid,
  driverName: optText(120),
  notes: optText(500),
};

export const vehicleOpInputSchema = z
  .object({
    ...opBase,
    vesselVisitId: optUuid,
    laneUnitId: optUuid,
    /** Descarga (exportação): os chassis que a cegonha traz. */
    vehicles: z
      .array(z.object({ vin, model: optText(80), category: z.enum(['light', 'van', 'truck', 'bus', 'tractor', 'harvester', 'sprayer', 'construction', 'other_heavy']).default('light') }))
      .max(12, 'vehicleYard.errors.tooMany')
      .default([]),
    /** Carga (retirada de importação): chassis que estão no pátio. */
    vehicleIds: z.array(z.string().uuid()).max(12, 'vehicleYard.errors.tooMany').default([]),
  })
  .superRefine((o, ctx) => {
    const n = o.direction === 'unload' ? o.vehicles.length : o.vehicleIds.length;
    if (n === 0) ctx.addIssue({ code: 'custom', path: [o.direction === 'unload' ? 'vehicles' : 'vehicleIds'], message: 'vehicleYard.errors.noVehicles' });
    if (o.direction === 'unload' && !o.laneUnitId) ctx.addIssue({ code: 'custom', path: ['laneUnitId'], message: 'validation.required' });
    const seen = new Set<string>();
    o.vehicles.forEach((v, i) => {
      if (seen.has(v.vin)) ctx.addIssue({ code: 'custom', path: ['vehicles', i, 'vin'], message: 'vehicleYard.errors.vinRepeated' });
      seen.add(v.vin);
    });
  });
export type VehicleOpInput = z.infer<typeof vehicleOpInputSchema>;

export const liquidOpInputSchema = z.object({
  ...opBase,
  trailerPlate: plate,
  productId: z.string().uuid('validation.required'),
  document: optText(120),
  /** Capacidade de cada compartimento em m³ (1 a 9 compartimentos). */
  compartments: z
    .array(z.coerce.number().positive('validation.range').max(60, 'validation.range'))
    .min(1, 'validation.required')
    .max(9, 'validation.range'),
});
export type LiquidOpInput = z.infer<typeof liquidOpInputSchema>;

export const equipmentPickSchema = z.object({ equipmentId: z.string().uuid('validation.required') });
export const qtySchema = z.object({ qty: z.coerce.number({ invalid_type_error: 'validation.number' }).positive('validation.range').max(100000, 'validation.range') });
export const reasonSchema = z.object({ reason: z.string().trim().min(3, 'validation.required').max(300) });
export const damageSchema = z.object({
  damageType: z.string().trim().min(2, 'validation.required').max(60),
  location: optText(60),
  severity: z.enum(['minor', 'major', 'critical']).default('minor'),
  notes: optText(300),
});
export const checklistSchema = z.object({
  ppe: z.boolean(),
  extinguishers: z.boolean(),
  mopp: z.boolean(),
  seals: z.boolean(),
  tareKg: z.coerce.number().min(1000, 'validation.range').max(80000, 'validation.range').optional().nullable(),
});
export type LiquidChecklist = z.infer<typeof checklistSchema>;
export const weighSchema = z.object({ grossKg: z.coerce.number().min(1000, 'validation.range').max(80000, 'validation.range') });
export const gaugeSchema = z.object({
  volumeM3: z.coerce.number().min(0, 'validation.range').max(1000000, 'validation.range'),
  temperatureC: z.coerce.number().min(-20, 'validation.range').max(90, 'validation.range').optional().nullable(),
  density20c: z.coerce.number().min(0.5, 'validation.range').max(1.5, 'validation.range').optional().nullable(),
});
export const equipmentStatusSchema = z.object({ status: z.enum(['available', 'maintenance']), reason: optText(200) });

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export type TruckOp = {
  id: string;
  number: string;
  kind: 'vehicle' | 'liquid' | 'drybulk';
  direction: 'unload' | 'load';
  status: OpStatus;
  state: OpState;
  scheduledAt: string;
  arrivedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  leftAt: string | null;
  plate: string;
  trailerPlate: string | null;
  carrierId: string | null;
  carrier: string | null;
  driver: string | null;
  equipmentId: string | null;
  equipment: string | null;
  bay: string | null;
  plannedQty: number;
  doneQty: number;
  damagedQty: number;
  blocks: { code: string; values?: Record<string, string | number>; text?: string | null }[];
  notes: string | null;
  // veículos
  vessel: string | null;
  vesselVisitId: string | null;
  lane: string | null;
  laneId: string | null;
  // líquidos
  productId: string | null;
  product: string | null;
  productCode: string | null;
  document: string | null;
  compartments: number[];
  checklist: Partial<LiquidChecklist>;
  tareKg: number | null;
  grossKg: number | null;
  // grãos
  ownerId: string | null;
  owner: string | null;
  unitId: string | null;
  unit: string | null;
};

export type VehicleItem = { id: string; seq: number; vehicleId: string; vin: string; model: string | null; status: 'pending' | 'done' | 'damaged' | 'refused'; released: boolean };
export type VehicleOpDetail = TruckOp & { items: VehicleItem[] };

export type Ramp = { id: string; code: string; kind: 'carrier' | 'lowboy'; status: string; reason: string | null; opId: string | null };
export type VehicleLane = { id: string; code: string; capacity: number; count: number; flow: 'export' | 'import' | 'damage' | 'free'; label: string | null };
export type HeavySpot = { id: string; code: string; row: string; limit: string | null; vehicle: null | { id: string; vin: string; model: string | null; category: string; size: string | null; dest: string | null; held: boolean } };

export type VehicleBoard = {
  facilityId: string;
  timezone: string;
  date: string;
  kpis: { inTerminal: number; waiting: number; unloaded: number; loaded: number; laneUsed: number; laneCapacity: number; heavyUsed: number; heavyTotal: number; damages: number };
  ramps: Ramp[];
  ops: TruckOp[];
  lanes: VehicleLane[];
  heavy: { rows: { id: string; spots: HeavySpot[] }[] };
};

export type LaneVehicle = { id: string; vin: string; model: string | null; slot: number; released: boolean; status: string };

export type VehicleOptions = {
  carriers: { id: string; label: string }[];
  vessels: { id: string; label: string }[];
  lanes: { id: string; code: string; label: string | null; free: number }[];
  /** Veículos de importação no pátio (para retirada). */
  importVehicles: { id: string; vin: string; model: string | null; lane: string | null; released: boolean }[];
};

export type VinSearch = { id: string; vin: string; model: string | null; status: string; where: string | null; flow: string; released: boolean; vessel: string | null; op: string | null }[];

export type Bay = {
  id: string;
  name: string;
  skidId: string | null;
  skid: string | null;
  productId: string | null;
  product: string | null;
  productCode: string | null;
  mode: 'load' | 'unload' | 'both' | null;
  tank: string | null;
  status: string;
  reason: string | null;
  opId: string | null;
};

export type Tank = {
  id: string;
  code: string;
  productId: string | null;
  product: string | null;
  productCode: string | null;
  capacity: number;
  volume: number;
  pct: number;
  highPct: number;
  lowPct: number;
  temperatureC: number | null;
  density: number | null;
  measuredAt: string | null;
  status: string;
  state: 'idle' | 'high' | 'low' | 'receiving' | 'dispatching' | 'cleaning' | 'maintenance' | 'unmeasured';
  skids: string[];
};

export type LiquidBoard = {
  facilityId: string;
  timezone: string;
  date: string;
  kpis: { inTerminal: number; waiting: number; blocked: number; loadedM3: number; unloadedM3: number; storedM3: number; capacityM3: number };
  bays: Bay[];
  ops: TruckOp[];
  tanks: Tank[];
};

export type LiquidOptions = {
  carriers: { id: string; label: string }[];
  products: { id: string; code: string; label: string }[];
};

import { z } from 'zod';

/**
 * Ro-Ro / Terminal de Veículos (TEV). A unidade de controle é o veículo, identificado pelo VIN
 * (ISO 3779). Cada veículo tem um registro mestre e um histórico de eventos que só cresce.
 */

/* ------------------------------------------------------------------ */
/* VIN (ISO 3779)                                                       */
/* ------------------------------------------------------------------ */

const VIN_CHARS = /^[A-HJ-NPR-Z0-9]{17}$/;
const TRANSLIT: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

/** Maiúsculas, sem espaços, hífens nem pontos. */
export const normalizeVin = (v: string) => v.toUpperCase().replace(/[\s.\-_]/g, '');

/** 17 caracteres, sem I, O e Q. */
export const isVinFormat = (v: string) => VIN_CHARS.test(v);

/** Dígito verificador (posição 9) calculado: '0'–'9' ou 'X'. */
export function vinCheckDigit(v: string): string | null {
  if (!isVinFormat(v)) return null;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const c = v[i];
    const n = /[0-9]/.test(c) ? Number(c) : TRANSLIT[c];
    sum += n * WEIGHTS[i];
  }
  const r = sum % 11;
  return r === 10 ? 'X' : String(r);
}

export const isVinCheckDigitValid = (v: string) => isVinFormat(v) && vinCheckDigit(v) === v[8];

export type VinProblem = 'format' | 'checkDigit';
/** Problema do VIN, ou null se estiver certo. */
export function vinProblem(raw: string, requireCheckDigit = true): VinProblem | null {
  const v = normalizeVin(raw);
  if (!isVinFormat(v)) return 'format';
  if (requireCheckDigit && !isVinCheckDigitValid(v)) return 'checkDigit';
  return null;
}

/** Identificador provisório de carga sem VIN (máquinas, usados, break-bulk). */
export const TEMP_ID = /^[A-Z0-9][A-Z0-9-]{4,19}$/;

/* ------------------------------------------------------------------ */
/* Tipos de unidade, dimensões e CEU                                    */
/* ------------------------------------------------------------------ */

export const RORO_UNIT_TYPES = ['car', 'van', 'truck', 'bus', 'mafi', 'static', 'high_heavy'] as const;
export type RoroUnitType = (typeof RORO_UNIT_TYPES)[number];

/** Veículo de referência RT43 (Toyota Corona 1966): 4,125 m × 1,55 m. */
export const RT43_AREA_M2 = 4.125 * 1.55;

/** Valores do tipo quando o manifesto não traz as dimensões. */
export const UNIT_DEFAULTS: Record<RoroUnitType, { lengthM: number; ceu: number }> = {
  car: { lengthM: 4.5, ceu: 1.3 },
  van: { lengthM: 5.4, ceu: 1.8 },
  truck: { lengthM: 9, ceu: 4 },
  bus: { lengthM: 13, ceu: 6 },
  mafi: { lengthM: 12.5, ceu: 5 },
  static: { lengthM: 6, ceu: 2.5 },
  high_heavy: { lengthM: 10, ceu: 6 },
};

/** CEU pela área ocupada (comprimento × largura) frente ao RT43; sem dimensões, o padrão do tipo. */
export function computeCeu(unitType: RoroUnitType, lengthM?: number | null, widthM?: number | null): number {
  if (lengthM && widthM && lengthM > 0 && widthM > 0) return Math.max(0.1, Math.round(((lengthM * widthM) / RT43_AREA_M2) * 100) / 100);
  return UNIT_DEFAULTS[unitType].ceu;
}

/** Folga padrão entre para-choques na faixa (m), se o terminal não definir outra. */
export const DEFAULT_BUMPER_GAP_M = 0.5;

export interface LaneUse {
  ceuCapacity: number | null;
  lengthM: number | null;
  usedCeu: number;
  usedM: number;
}
/** O veículo cabe na faixa? Confere CEU e metros lineares (comprimento + folga). */
export function laneFits(lane: LaneUse, vehicle: { ceu: number; lengthM: number }, gapM = DEFAULT_BUMPER_GAP_M): 'ok' | 'ceu' | 'length' {
  if (lane.ceuCapacity != null && lane.usedCeu + vehicle.ceu > lane.ceuCapacity + 1e-9) return 'ceu';
  if (lane.lengthM != null && lane.usedM + vehicle.lengthM + gapM > lane.lengthM + 1e-9) return 'length';
  return 'ok';
}

/* ------------------------------------------------------------------ */
/* Situação, eventos e bloqueios                                        */
/* ------------------------------------------------------------------ */

/** Situações do registro (expected = avisado no manifesto). */
export const RORO_STATUSES = ['expected', 'discharged', 'in_yard', 'held', 'on_carrier', 'loaded_on_vessel', 'delivered', 'cancelled'] as const;
export type RoroStatus = (typeof RORO_STATUSES)[number];
export const RORO_FLOWS = ['import', 'export', 'transshipment'] as const;
export type RoroFlow = (typeof RORO_FLOWS)[number];

export const VEHICLE_EVENT_TYPES = [
  'advised', 'updated', 'cancelled', 'received', 'discharged', 'parked', 'moved', 'inspected', 'held', 'released', 'delivered', 'loaded', 'trouble', 'key',
  'short_shipped', 'late_receipt', 'repair', 'on_carrier', 'service',
] as const;
export type VehicleEventType = (typeof VEHICLE_EVENT_TYPES)[number];

export const VEHICLE_HOLD_TYPES = ['customs', 'damage', 'line', 'payment', 'police'] as const;
export type VehicleHoldType = (typeof VEHICLE_HOLD_TYPES)[number];
/** Permissão exigida para aplicar e liberar cada tipo de bloqueio. */
export const holdPermission = (t: VehicleHoldType) => `roro.hold.${t}`;
export const RELEASE_DOC_TYPES = ['DI', 'DSI', 'DTA', 'DUIMP', 'DUE', 'PCI', 'other'] as const;

/* ------------------------------------------------------------------ */
/* Entradas                                                             */
/* ------------------------------------------------------------------ */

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
const optPort = z
  .string()
  .trim()
  .toUpperCase()
  .optional()
  .nullable()
  .transform((v) => v || null)
  .refine((v) => v == null || /^[A-Z]{2}[A-Z0-9]{3}$/.test(v), 'roro.errors.port');
const optNum = (min: number, max: number) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v) => (v === '' || v == null ? null : Number(String(v).replace(',', '.'))))
    .refine((v) => v == null || (Number.isFinite(v) && v >= min && v <= max), 'validation.range');
const optInt = (min: number, max: number) => optNum(min, max).refine((v) => v == null || Number.isInteger(v), 'validation.number');

export const roroVehicleSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    vin: z.string().trim().min(1, 'validation.required').toUpperCase(),
    tempId: z.boolean().default(false),
    make: optText(60),
    model: optText(80),
    color: optText(40),
    plate: optText(10),
    isUsed: z.boolean().default(false),
    unitType: z.enum(RORO_UNIT_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
    lengthM: optNum(1, 40),
    widthM: optNum(0.5, 8),
    heightM: optNum(0.5, 8),
    weightKg: optInt(100, 400000),
    flow: z.enum(RORO_FLOWS, { errorMap: () => ({ message: 'validation.required' }) }),
    vesselVisitId: optUuid,
    pol: optPort,
    via: optPort,
    pod: optPort,
    blBooking: optText(30).transform((v) => (v ? v.toUpperCase() : v)),
    consigneeId: optUuid,
    shipperId: optUuid,
    lineId: optUuid,
    freeDays: optInt(0, 365),
    keyTag: optText(30),
    keyLocation: optText(60),
    keyCount: optInt(0, 9),
    noKey: z.boolean().default(false),
  })
  // VIN sem espaços nem separadores; o identificador provisório mantém os hífens
  .transform((v) => ({ ...v, vin: v.tempId ? v.vin.replace(/\s/g, '') : normalizeVin(v.vin) }))
  .superRefine((v, ctx) => {
    if (v.tempId) {
      if (!TEMP_ID.test(v.vin)) ctx.addIssue({ code: 'custom', path: ['vin'], message: 'roro.errors.tempId' });
    } else if (!isVinFormat(v.vin)) ctx.addIssue({ code: 'custom', path: ['vin'], message: 'roro.errors.vinFormat' });
    if (v.flow === 'transshipment' && !v.via && !v.pod) ctx.addIssue({ code: 'custom', path: ['pod'], message: 'validation.required' });
    if (v.noKey && v.keyCount) ctx.addIssue({ code: 'custom', path: ['keyCount'], message: 'roro.errors.noKeyCount' });
  });
export type RoroVehicleInput = z.infer<typeof roroVehicleSchema>;
/** Na alteração vão só os campos mudados (a instalação e o VIN não mudam). */
export const roroVehicleUpdateSchema = z.object({
  make: optText(60),
  model: optText(80),
  color: optText(40),
  plate: optText(10),
  isUsed: z.boolean().optional(),
  unitType: z.enum(RORO_UNIT_TYPES).optional(),
  lengthM: optNum(1, 40),
  widthM: optNum(0.5, 8),
  heightM: optNum(0.5, 8),
  weightKg: optInt(100, 400000),
  vesselVisitId: optUuid,
  pol: optPort,
  via: optPort,
  pod: optPort,
  blBooking: optText(30).transform((v) => (v ? v.toUpperCase() : v)),
  consigneeId: optUuid,
  shipperId: optUuid,
  lineId: optUuid,
  freeDays: optInt(0, 365),
  keyTag: optText(30),
  keyLocation: optText(60),
  keyCount: optInt(0, 9),
  noKey: z.boolean().optional(),
});
export type RoroVehicleUpdate = z.infer<typeof roroVehicleUpdateSchema>;
/** Campos que continuam editáveis depois que o veículo chegou (os demais só enquanto avisado). */
export const VEHICLE_FIELDS_AFTER_ARRIVAL = ['plate', 'color', 'keyTag', 'keyLocation', 'keyCount', 'noKey', 'freeDays'] as const;

export const cancelVehicleSchema = z.object({ reason: z.string().trim().min(3, 'validation.required').max(300, 'validation.tooLong') });
/** Movimentação no pátio: posição na faixa, motorista e GPS do celular são opcionais e vão para o histórico. */
export const moveVehicleSchema = z
  .object({
    laneId: z.string().uuid('validation.required'),
    notes: optText(300),
    slot: optInt(1, 999),
    driver: optText(80),
    lat: optNum(-90, 90),
    lng: optNum(-180, 180),
  })
  .superRefine((v, ctx) => {
    if ((v.lat == null) !== (v.lng == null)) ctx.addIssue({ code: 'custom', path: ['lat'], message: 'roro.yard.errors.gps' });
  });
export const holdApplySchema = z.object({
  holdType: z.enum(VEHICLE_HOLD_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
  reason: z.string().trim().min(3, 'validation.required').max(300, 'validation.tooLong'),
});
export const holdReleaseSchema = z
  .object({
    docType: z.enum(RELEASE_DOC_TYPES).optional().nullable().or(z.literal('')).transform((v) => v || null),
    docNumber: optText(40),
    notes: optText(300),
  })
  .superRefine((v, ctx) => {
    if (v.docType && !v.docNumber) ctx.addIssue({ code: 'custom', path: ['docNumber'], message: 'validation.required' });
  });

export const YARD_KINDS = ['park', 'zone', 'block', 'lane'] as const;
export type YardKind = (typeof YARD_KINDS)[number];
export const YARD_UNIT_TYPE: Record<YardKind, string> = { park: 'vehicle_park', zone: 'vehicle_zone', block: 'vehicle_block', lane: 'vehicle_lane' };
/** Quem pode ser pai de cada nível. */
export const YARD_PARENT: Record<YardKind, YardKind | null> = { park: null, zone: 'park', block: 'zone', lane: 'block' };
export const yardUnitSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    kind: z.enum(YARD_KINDS, { errorMap: () => ({ message: 'validation.required' }) }),
    parentId: optUuid,
    code: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, 'roro.errors.code')),
    name: optText(80),
    ceuCapacity: optNum(1, 5000),
    laneLengthM: optNum(5, 2000),
    covered: z.boolean().default(false),
    rowLabel: optText(10),
    colLabel: optText(10),
  })
  .superRefine((v, ctx) => {
    if (v.kind !== 'park' && !v.parentId) ctx.addIssue({ code: 'custom', path: ['parentId'], message: 'validation.required' });
    if (v.kind === 'lane' && v.ceuCapacity == null && v.laneLengthM == null)
      ctx.addIssue({ code: 'custom', path: ['ceuCapacity'], message: 'roro.errors.laneCapacity' });
  });
export const yardUnitUpdateSchema = z.object({
  name: optText(80),
  ceuCapacity: optNum(1, 5000),
  laneLengthM: optNum(5, 2000),
  covered: z.boolean().optional(),
  rowLabel: optText(10),
  colLabel: optText(10),
  status: z.enum(['active', 'blocked', 'maintenance', 'inactive']).optional(),
  statusReason: optText(200),
});

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export interface RoroFacility {
  id: string;
  code: string;
  name: string;
  /** UN/LOCODE do porto do terminal (confere "wrong port" na descarga). */
  port: string | null;
  bumperGapM: number;
  requireCheckDigit: boolean;
  /** R5: importação descarregada sem desembaraço recebe o bloqueio aduaneiro sozinha (settings.roro.autoCustomsHold, padrão ligado). */
  autoCustomsHold: boolean;
}
export interface RoroHold {
  id: string;
  type: VehicleHoldType;
  reason: string;
  appliedAt: string;
  appliedBy: string | null;
  releasedAt: string | null;
  releasedBy: string | null;
  releaseDocType: string | null;
  releaseDocNumber: string | null;
  releaseNotes: string | null;
  canRelease: boolean;
}
export interface RoroEvent {
  id: number;
  type: VehicleEventType;
  occurredAt: string;
  user: string | null;
  source: string;
  unit: string | null;
  fromUnit: string | null;
  data: Record<string, unknown>;
}
export interface RoroVehicleRow {
  id: string;
  vin: string;
  tempId: boolean;
  make: string | null;
  model: string | null;
  color: string | null;
  unitType: RoroUnitType;
  ceu: number;
  flow: RoroFlow;
  status: RoroStatus;
  vessel: string | null;
  pod: string | null;
  blBooking: string | null;
  position: string | null;
  holds: VehicleHoldType[];
  arrivedAt: string | null;
}
export interface RoroVehicle extends RoroVehicleRow {
  facilityId: string;
  wmi: string | null;
  plate: string | null;
  isUsed: boolean;
  lengthM: number | null;
  widthM: number | null;
  heightM: number | null;
  weightKg: number | null;
  vesselVisitId: string | null;
  pol: string | null;
  via: string | null;
  consignee: { id: string; name: string } | null;
  shipper: { id: string; name: string } | null;
  line: { id: string; name: string } | null;
  freeDays: number | null;
  keyTag: string | null;
  keyLocation: string | null;
  keyCount: number | null;
  noKey: boolean;
  laneId: string | null;
  /** R3: posição na faixa, GPS da última alocação, chave e ocorrências. */
  yardSlot: number | null;
  yardGps: { lat: number; lng: number } | null;
  keyBox: { id: string; code: string } | null;
  keySlot: number | null;
  keyHolder: string | null;
  keyHolderKind: string | null;
  keyOutAt: string | null;
  troubles: RoroTrouble[];
  cancelledAt: string | null;
  cancelReason: string | null;
  checkDigitOk: boolean | null;
  holdList: RoroHold[];
  events: RoroEvent[];
}
export interface RoroTrouble {
  id: string;
  kind: 'wont_start' | 'flat_tyre' | 'no_key' | 'damaged' | 'other';
  notes: string | null;
  reportedAt: string;
  reportedBy: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolution: string | null;
}
export interface RoroLane {
  id: string;
  code: string;
  name: string | null;
  path: string;
  rowLabel: string | null;
  colLabel: string | null;
  ceuCapacity: number | null;
  lengthM: number | null;
  usedCeu: number;
  usedM: number;
  vehicles: number;
  covered: boolean;
  status: string;
  pods: string[];
  /** veículos com ocorrência aberta e posições disputadas por dois registros */
  troubles: number;
  duplicates: number;
}
export interface RoroYardNode {
  id: string;
  kind: YardKind;
  code: string;
  name: string | null;
  parentId: string | null;
  covered: boolean;
  status: string;
  ceuCapacity: number | null;
  usedCeu: number;
  vehicles: number;
  children: RoroYardNode[];
  lanes: RoroLane[];
}
export interface RoroSummary {
  byStatus: Partial<Record<RoroStatus, number>>;
  activeHolds: Partial<Record<VehicleHoldType, number>>;
  ceuCapacity: number;
  usedCeu: number;
  arrivedNoPosition: number;
}

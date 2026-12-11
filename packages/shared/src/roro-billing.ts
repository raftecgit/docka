import { z } from 'zod';

/**
 * Ro-Ro R8: rastreamento por VIN e apuração de quantidades (Track & Billing Quantities).
 * O Docka apura e fecha quantidades por lote; tarifa, impostos e a nota ficam no sistema de billing.
 * Vehicle-days: dias corridos contando o dia da chegada e o da saída (ou a data da apuração);
 * o que passa dos free days do veículo é excedente.
 */

export const CHARGE_KINDS = ['handling_discharge', 'handling_load', 'storage', 'service', 'pdi'] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];
export const CLOSURE_STATUSES = ['closed', 'billed', 'cancelled'] as const;
export type ClosureStatus = (typeof CLOSURE_STATUSES)[number];
export const CHARGE_DOCS = ['summary', 'chassis', 'extra'] as const;
export type ChargeDoc = (typeof CHARGE_DOCS)[number];

/** Dias corridos entre duas datas (AAAA-MM-DD), contando as duas. */
export function calendarDays(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return b < a ? 0 : Math.round((b - a) / 86400000) + 1;
}
export function addDays(d: string, n: number): string {
  const x = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) + n * 86400000);
  return x.toISOString().slice(0, 10);
}

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date');
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .optional()
    .nullable()
    .transform((v) => v || null);

export const chargeLotsSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  asOf: isoDay.optional().or(z.literal('')).transform((v) => v || null),
  flow: z.enum(['import', 'export', 'transshipment']).optional().or(z.literal('')).transform((v) => v || null),
  q: optText(60),
});
export const chargeLotSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  asOf: isoDay.optional().or(z.literal('')).transform((v) => v || null),
  key: z.string().min(3, 'validation.required').max(200),
});
export const closureListSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  status: z.enum(['all', ...CLOSURE_STATUSES]).default('all'),
  q: optText(60),
});
export const closureCancelSchema = z.object({ reason: z.string().trim().min(5, 'validation.required').max(300, 'validation.tooLong') });
export const closureBilledSchema = z.object({ billingRef: z.string().trim().min(2, 'validation.required').max(60, 'validation.tooLong') });
export const trackSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  q: z.string().trim().min(3, 'roro.track.errors.short').max(60, 'validation.tooLong'),
});

/** Uma quantidade apurada de um chassi. */
export interface ChargeLine {
  vehicleId: string;
  vin: string;
  kind: ChargeKind;
  code: string | null;
  sourceId: string | null;
  qty: number;
  from: string | null;
  to: string | null;
  /** storage: chegada, saída, dias, free days, já faturado; serviço: nº da ordem, data */
  data: Record<string, unknown>;
}
export interface ChargeTotals {
  units: number;
  handlingDischarge: number;
  handlingLoad: number;
  vehicleDays: number;
  excessDays: number;
  pdi: number;
  services: Record<string, number>;
}
export interface ChargeLot {
  key: string;
  flow: 'import' | 'export' | 'transshipment';
  bl: string | null;
  vesselVisitId: string | null;
  vessel: string | null;
  payerId: string | null;
  payer: string | null;
  payerCnpj: string | null;
  freeDays: number | null;
  /** veículos do lote no terminal ou já saídos; quantos ainda estão no pátio */
  vehicles: number;
  inYard: number;
  pending: ChargeTotals;
  billed: number;
}
export interface ChargeVehicle {
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  status: string;
  arrivedOn: string | null;
  departedOn: string | null;
  freeDays: number;
  days: number;
  excess: number;
  billedExcess: number;
  lines: ChargeLine[];
}
export interface ChargeLotDetail extends ChargeLot {
  asOf: string;
  rows: ChargeVehicle[];
}
export interface ClosureRow {
  id: string;
  number: string;
  flow: ChargeLot['flow'];
  bl: string | null;
  vessel: string | null;
  payer: string | null;
  payerCnpj: string | null;
  asOf: string;
  status: ClosureStatus;
  units: number;
  summary: ChargeTotals;
  billingRef: string | null;
  billedAt: string | null;
  billedVia: 'api' | 'manual' | null;
  fileWrittenAt: string | null;
  createdAt: string;
  createdBy: string | null;
  cancelReason: string | null;
}
export interface ClosureDetail extends ClosureRow {
  facility: string;
  lines: (ChargeLine & { make: string | null; model: string | null })[];
}

export interface TrackRow {
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  flow: string;
  status: string;
  vessel: string | null;
  pol: string | null;
  pod: string | null;
  bl: string | null;
  position: string | null;
  holds: string[];
  inspection: { moment: string; status: string; at: string | null } | null;
  carrier: { reference: string; status: string; at: string | null } | null;
  services: { number: string; kind: string; status: string }[];
  closures: string[];
  arrivedAt: string | null;
  departedAt: string | null;
  lastEvent: { type: string; at: string } | null;
}

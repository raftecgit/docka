import { z } from 'zod';
import type { AppointmentCheck } from './appointments';

/* ------------------------------------------------------------------ */
/* Gate – console do operador                                          */
/* ------------------------------------------------------------------ */

export const DAMAGE_PARTS = ['door', 'roof', 'side', 'floor', 'hole', 'front', 'corner'] as const;
export const COUNTER_TYPES = ['standard', 'customs', 'dangerous_goods'] as const;
export type GateStage = 'in' | 'out';
export type GateVerdict = 'ok' | 'warning' | 'blocked';

const upperOpt = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v ? v.toUpperCase().replace(/\s+/g, '') : null));

export const gateItemInputSchema = z.object({
  itemId: z.string().uuid(),
  containerRead: upperOpt(11),
  sealRead: upperOpt(30),
  damages: z.array(z.enum(DAMAGE_PARTS)).max(DAMAGE_PARTS.length).default([]),
  scaleKg: z.coerce.number().min(0, 'validation.range').max(80000, 'validation.range').optional().nullable().or(z.literal('')).transform((v) => (v === '' || v === undefined ? null : v)),
});
export const gateInputSchema = z.object({
  laneId: z.string().uuid('validation.required'),
  items: z.array(gateItemInputSchema).max(4).default([]),
  /** Liberar com ressalva apesar das checagens em vermelho (só quem tem gate.override). */
  override: z.object({ reason: z.string().trim().min(5, 'gate.errors.overrideReason').max(300) }).optional().nullable(),
});
export type GateInput = z.infer<typeof gateInputSchema>;
export const gateIdentifySchema = z.object({
  facilityId: z.string().uuid(),
  code: z.string().trim().min(3, 'gate.errors.code').max(200),
});
export const gateCounterSchema = z.object({
  laneId: z.string().uuid('validation.required'),
  counterType: z.enum(COUNTER_TYPES),
  reason: z.string().trim().min(3, 'slots.errors.reason').max(300),
});
export const gateRejectSchema = z.object({
  laneId: z.string().uuid('validation.required'),
  reason: z.string().trim().min(3, 'slots.errors.reason').max(300),
});

export type GateLane = {
  id: string;
  code: string;
  name: string;
  direction: GateStage;
  status: string; // available, maintenance, …
  statusReason: string | null;
  statusSince: string | null;
};

export type GateQueueItem = {
  visitId: string;
  appointmentId: string;
  reference: string;
  plate: string | null;
  trailerPlate: string | null;
  operationTypeName: string;
  companyName: string;
  driverName: string | null;
  startsAt: string;
  endsAt: string;
  since: string; // chegada no pré-gate (fila de entrada) ou entrada (fila de saída)
  visitStatus: string;
  method: string | null;
  /** O motorista usa o app (pode ser chamado pelo celular). */
  driverApp: boolean;
  calledAt: string | null;
  flag: 'ok' | 'warn' | 'error';
  flagKey: string; // gate.flags.*
};

export type GateItem = {
  itemId: string;
  itemKind: string;
  containerNumber: string | null;
  isoType: string | null;
  bookingNumber: string | null;
  description: string | null;
  sealExpected: string | null;
  vgmKg: number | null;
  /** O operador confere este item nesta passagem (contêiner chegando ou saindo). */
  read: boolean;
  /** Pede balança × VGM (exportação cheio na entrada). */
  weigh: boolean;
};

export type GateVisit = {
  visitId: string;
  appointmentId: string;
  reference: string;
  visitStatus: string;
  appointmentStatus: string;
  stage: GateStage | null;
  plate: string | null;
  trailerPlate: string | null;
  operationTypeCode: string;
  operationTypeName: string;
  direction: string;
  companyName: string;
  driverName: string | null;
  driverDocument: string | null;
  method: string | null;
  startsAt: string;
  endsAt: string;
  preGateAt: string | null;
  gateInAt: string | null;
  counterType: string | null;
  counterReason: string | null;
  items: GateItem[];
  checks: AppointmentCheck[];
  verdict: GateVerdict;
  destination: string | null;
  canOverride: boolean;
  driverApp: boolean;
  calledAt: string | null;
  calledLane: string | null;
};

export type GateResult = { visit: GateVisit; eirs: string[] };

export type GateEvent = {
  at: string;
  kind: 'in' | 'out' | 'rejected' | 'counter';
  plate: string | null;
  reference: string;
  operationTypeName: string;
  detail: string | null;
  overridden: boolean;
};
export type GateActivity = {
  recent: GateEvent[];
  stats: { in: number; out: number; avgTurnMin: number | null; rejected: number; inYard: number; queue: number };
};

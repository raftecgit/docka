import { z } from 'zod';
import type { AppointmentStatus } from './slots';

/* ------------------------------------------------------------------ */
/* Agendamentos                                                        */
/* ------------------------------------------------------------------ */

export const APPT_TABS = ['all', 'pending', 'confirmed', 'en_route', 'onSite', 'completed', 'no_show', 'cancelled'] as const;
export type ApptTab = (typeof APPT_TABS)[number];
export const APPT_TAB_STATUSES: Record<ApptTab, AppointmentStatus[] | null> = {
  all: null,
  pending: ['requested', 'pending_release'],
  confirmed: ['confirmed'],
  en_route: ['en_route'],
  onSite: ['arrived', 'in_process'],
  completed: ['completed'],
  no_show: ['no_show'],
  cancelled: ['cancelled', 'rejected'],
};
/** Ainda vão acontecer: podem ser remarcados, cancelados, avisados. */
export const UPCOMING_STATUSES: AppointmentStatus[] = ['requested', 'pending_release', 'confirmed', 'en_route'];
/** Ocupam o contêiner (não deixam agendar o mesmo contêiner de novo). */
export const HOLDING_STATUSES: AppointmentStatus[] = ['requested', 'pending_release', 'confirmed', 'en_route', 'arrived', 'in_process'];
export const CUSTOMS_DOC_TYPES = ['DI', 'DUIMP', 'DUE', 'DTA', 'DTC', 'DSI', 'DA', 'PCI', 'CTAC', 'GRCI', 'GRVI', 'MINUTA', 'GMCI', 'DT'] as const;
export const HOLD_TYPES = ['customs', 'shipping_line', 'payment', 'mapa', 'anvisa', 'damage', 'other'] as const;

/** Dígito verificador ISO 6346 (ex.: MSKU7654328). */
export function isContainerNumber(v: string): boolean {
  const s = v.toUpperCase();
  if (!/^[A-Z]{4}\d{7}$/.test(s)) return false;
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const val: Record<string, number> = {};
  let n = 10;
  for (const c of letters) {
    if (n % 11 === 0) n++;
    val[c] = n++;
  }
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (i < 4 ? val[s[i]] : Number(s[i])) * 2 ** i;
  return (sum % 11) % 10 === Number(s[10]);
}

/** Comprimento do contêiner pelo tipo ISO 6346 (1º caractere): 2 → 20', 4 → 40', L/M → 45'. */
export function containerSize(isoType: string | null | undefined): number | null {
  const c = isoType?.trim().toUpperCase()[0];
  if (!c) return null;
  return ({ '1': 10, '2': 20, '3': 30, '4': 40, L: 45, M: 48, N: 49 } as Record<string, number>)[c] ?? null;
}
/** Tipos ISO mais comuns, para a lista do formulário. */
export const COMMON_ISO_TYPES = ['22G1', '22R1', '22U1', '22T1', '22P1', '42G1', '45G1', '45R1', '42U1', 'L5G1'] as const;
/** Uma carreta leva no máximo dois contêineres, e só se os dois forem de 20'. */
export const MAX_TWENTY_PER_TRUCK = 2;

type Need = 'required' | 'optional' | 'none';
export type UnitRule = {
  container: Need;
  booking: Need;
  bl: Need;
  customsDoc: Need;
  description: Need;
  maxItems: number;
  itemKind: 'container' | 'empty_container' | 'cargo_lot' | 'vehicle' | 'liquid_bulk' | 'dry_bulk';
  /** Qual janela do navio vale: exportação (cutoff), retirada de vazio, entrega de importação. */
  vessel: 'export' | 'empty_pickup' | 'import' | null;
};

/** O que cada tipo de operação pede da carga. */
export function unitRule(code: string, cargoKind: string): UnitRule {
  const box = (r: Partial<UnitRule>): UnitRule => ({
    container: 'required', booking: 'none', bl: 'none', customsDoc: 'none', description: 'none', maxItems: 2, itemKind: 'container', vessel: null, ...r,
  });
  switch (code) {
    case 'IMP_FULL':
      return box({ bl: 'optional', customsDoc: 'optional', vessel: 'import' });
    case 'EXP_FULL':
      return box({ booking: 'required', customsDoc: 'optional', vessel: 'export' });
    case 'EMPTY_PICKUP':
      return box({ container: 'optional', booking: 'required', itemKind: 'empty_container', vessel: 'empty_pickup' });
    case 'EMPTY_RETURN':
      return box({ itemKind: 'empty_container' });
  }
  if (cargoKind === 'container') return box({ booking: 'optional', bl: 'optional', customsDoc: 'optional' });
  const kind: UnitRule['itemKind'] =
    cargoKind === 'vehicle' ? 'vehicle' : cargoKind === 'liquid_bulk' ? 'liquid_bulk' : cargoKind === 'dry_bulk' || cargoKind === 'bulk' ? 'dry_bulk' : 'cargo_lot';
  return { container: 'none', booking: 'none', bl: 'optional', customsDoc: 'optional', description: 'required', maxItems: 1, itemKind: kind, vessel: null };
}

const opt = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const upper = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v ? v.toUpperCase().replace(/\s+/g, '') : null));

export const appointmentItemSchema = z.object({
  containerNumber: upper(11).refine((v) => v === null || isContainerNumber(v), 'validation.container'),
  isoType: upper(4).refine((v) => v === null || /^[0-9A-Z]{4}$/.test(v), 'appointments.errors.isoType'),
  bookingNumber: upper(30),
  blNumber: upper(30),
  customsDocType: z.enum(CUSTOMS_DOC_TYPES).optional().nullable().transform((v) => v ?? null),
  customsDocNumber: opt(40),
  isReefer: z.boolean().default(false),
  isDangerous: z.boolean().default(false),
  imoClass: opt(5),
  unNumber: z.string().trim().regex(/^\d{4}$/, 'validation.un').optional().nullable().or(z.literal('')).transform((v) => v || null),
  description: opt(200),
  packages: z.coerce.number().int().min(1, 'validation.range').max(99999, 'validation.range').optional().nullable().or(z.literal('')).transform((v) => (v === '' || v === undefined ? null : v)),
  grossWeightKg: z.coerce.number().min(0, 'validation.range').max(80000, 'validation.range').optional().nullable().or(z.literal('')).transform((v) => (v === '' || v === undefined ? null : v)),
  /** Exportação: lacre do armador e VGM declarado (o gate confere com o lido e com a balança). */
  sealNumber: upper(30),
  vgmKg: z.coerce.number().min(1000, 'validation.range').max(45000, 'validation.range').optional().nullable().or(z.literal('')).transform((v) => (v === '' || v === undefined ? null : v)),
});
export type AppointmentItemInput = z.infer<typeof appointmentItemSchema>;

export const appointmentDraftSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  operationTypeId: z.string().uuid('validation.required'),
  companyId: z.string().uuid('validation.required').optional().nullable(),
  driverId: z.string().uuid('validation.required').optional().nullable(),
  vehicleId: z.string().uuid('validation.required').optional().nullable(),
  trailerId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  slotId: z.string().uuid().optional().nullable(),
  vesselVisitId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  isPriority: z.boolean().default(false),
  /** Operação do SAV (D01–D13 entrega, P01–P13 retirada): pede a chave e os passos anteriores. */
  savOperation: z.string().regex(/^[DP]\d{2}$/).optional().nullable().or(z.literal('')).transform((v) => v || null),
  items: z.array(appointmentItemSchema).min(1, 'appointments.errors.noItems').max(4),
  notes: opt(500),
  /** Ro-Ro (veículos num terminal de veículos): os VINs que a cegonha entrega ou retira. */
  vins: z.array(z.string().trim().max(40)).max(40, 'appointments.errors.tooManyVins').default([]),
});
export type AppointmentDraft = z.infer<typeof appointmentDraftSchema>;
export const appointmentCreateSchema = appointmentDraftSchema.extend({
  companyId: z.string().uuid('validation.required').optional().nullable(),
  driverId: z.string().uuid('validation.required'),
  vehicleId: z.string().uuid('validation.required'),
  slotId: z.string().uuid('appointments.errors.noSlot'),
});
export const rescheduleSchema = z.object({ slotId: z.string().uuid('appointments.errors.noSlot') });
export const cancelAppointmentSchema = z.object({ reason: z.string().trim().min(3, 'slots.errors.reason').max(300) });

/* ------------------------------------------------------------------ */
/* Respostas                                                           */
/* ------------------------------------------------------------------ */

export type CheckLevel = 'ok' | 'info' | 'warn' | 'error';
/** Uma checagem: `key` é a chave do texto em appointments.checks.*, `values` os dados da frase. */
export type AppointmentCheck = { key: string; level: CheckLevel; values?: Record<string, string | number> };

export type BookingInfo = {
  id: string;
  bookingNumber: string;
  lineId: string;
  lineName: string;
  vesselVisitId: string | null;
  visitRef: string | null;
  vesselName: string | null;
  dryCutoffAt: string | null;
  reeferCutoffAt: string | null;
  beginReceiveAt: string | null;
};

export type CheckResult = {
  checks: AppointmentCheck[];
  blocking: boolean;
  status: 'confirmed' | 'pending_release';
  rule: UnitRule;
  booking: BookingInfo | null;
  vesselVisitId: string | null;
  lineId: string | null;
  vesselKind: string | null; // export_dry, export_reefer, export_hazard, empty_pickup, import_delivery
};

export type SlotOption = {
  slotId: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  booked: number;
  free: number;
  reason: string | null; // slot: closed, past, full, priorityOnly, quota
  vesselReason: string | null; // visits.gate.*: beforeBeginReceive, afterCutoff…
};

export type AppointmentListItem = {
  id: string;
  reference: string;
  status: AppointmentStatus;
  slotId: string;
  startsAt: string;
  endsAt: string;
  operationTypeId: string;
  operationTypeCode: string;
  operationTypeName: string;
  companyId: string;
  companyName: string;
  driverName: string | null;
  plate: string | null;
  trailerPlate: string | null;
  units: string | null;
  docs: string | null;
  holds: string[]; // tipos de bloqueio ativos
  isPriority: boolean;
  eta: string | null;
};

export type AppointmentPage = {
  items: AppointmentListItem[];
  total: number;
  counts: Record<ApptTab, number>;
  page: number;
  pageSize: number;
};

export type AppointmentItem = {
  id: string;
  itemKind: string;
  containerNumber: string | null;
  isoType: string | null;
  bookingNumber: string | null;
  blNumber: string | null;
  customsDocType: string | null;
  customsDocNumber: string | null;
  isReefer: boolean;
  isDangerous: boolean;
  imoClass: string | null;
  unNumber: string | null;
  description: string | null;
  packages: number | null;
  grossWeightKg: number | null;
  vesselVisitId: string | null;
  visitRef: string | null;
  sealNumber: string | null;
  vgmKg: number | null;
};

export type AppointmentEvent = {
  id: string;
  event: string; // created, rescheduled, cancelled, qrSent, status
  fromStatus: string | null;
  toStatus: string;
  source: string;
  actorName: string | null;
  details: Record<string, unknown>;
  occurredAt: string;
};

export type AppointmentDetail = AppointmentListItem & {
  facilityId: string;
  driverId: string | null;
  vehicleId: string | null;
  trailerId: string | null;
  driverDocument: string | null;
  driverPhone: string | null;
  items: AppointmentItem[];
  checks: AppointmentCheck[];
  events: AppointmentEvent[];
  qrToken: string | null;
  notes: string | null;
  cancelReason: string | null;
  createdVia: string;
  createdAt: string;
  createdByName: string | null;
  rescheduleCount: number;
  canChange: boolean;
  /** Ro-Ro: os VINs da cegonha, a conferência no gate e o handover. */
  roro: AppointmentRoro | null;
};
export type AppointmentRoroVehicle = {
  id: string;
  vin: string;
  make: string | null;
  model: string | null;
  color: string | null;
  vehicleStatus: string;
  itemStatus: 'pending' | 'done' | 'damaged' | 'refused';
  gateCheck: 'ok' | 'damage' | null;
  gateNote: string | null;
  holds: string[];
};
export type AppointmentRoro = {
  vehicles: AppointmentRoroVehicle[];
  handoverAt: string | null;
  handoverSigner: string | null;
};

export type ResourceOption = { id: string; label: string; status?: string | null; note?: string | null };
export type AppointmentResources = { drivers: ResourceOption[]; vehicles: ResourceOption[]; trailers: ResourceOption[] };

export type AppointmentFormOptions = {
  operationTypes: { id: string; code: string; name: string; cargoKind: string }[];
  carriers: { id: string; label: string }[];
  vessels: { id: string; label: string; phase: string }[];
  /** Preenchido quando o usuário é de uma transportadora (só agenda para ela). */
  ownCompanyId: string | null;
  /** Terminal de veículos: as operações de veículos pedem a lista de VINs (até maxVins por cegonha). */
  roro: { maxVins: number } | null;
};

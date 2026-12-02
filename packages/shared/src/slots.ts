import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Janelas do gate: capacidade por hora e tipo de operação             */
/* ------------------------------------------------------------------ */

export const SLOT_MINUTES = [15, 20, 30, 60, 90, 120, 180, 240] as const;
export const CONSTRAINT_TYPES = ['closure', 'capacity_reduction', 'company_quota'] as const;
export type ConstraintType = (typeof CONSTRAINT_TYPES)[number];
export const APPOINTMENT_STATUSES = [
  'requested', 'pending_release', 'confirmed', 'en_route', 'arrived', 'in_process', 'completed', 'cancelled', 'no_show', 'rejected',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
/** Faixas de ocupação usadas na grade (mesmas cores do protótipo). */
export const OCCUPANCY_BANDS = [60, 85, 100] as const;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date');
const uuid = z.string().uuid('validation.required');
const int = (min: number, max: number) =>
  z.coerce.number({ invalid_type_error: 'validation.number' }).int('validation.number').min(min, 'validation.range').max(max, 'validation.range');

const templateBase = z.object({
  operationTypeId: uuid,
  weekdays: z
    .array(z.number().int().min(0).max(6))
    .min(1, 'slots.errors.weekdays')
    .transform((d) => [...new Set(d)].sort((a, b) => a - b)),
  startTime: z.string().regex(HHMM, 'validation.time'),
  endTime: z.string().regex(HHMM, 'validation.time'),
  slotMinutes: z.coerce.number().refine((n) => (SLOT_MINUTES as readonly number[]).includes(n), 'validation.required'),
  capacity: int(0, 999),
  priorityReserved: int(0, 999).default(0),
  validFrom: day,
  validTo: day.nullable().optional().transform((v) => v || null),
  active: z.boolean().default(true),
  notes: z.string().trim().max(300).nullable().optional().transform((v) => v || null),
});
type TemplateBase = z.infer<typeof templateBase>;
function templateCheck(t: TemplateBase, ctx: z.RefinementCtx) {
  const span = minutes(t.endTime) - minutes(t.startTime);
  if (span <= 0) ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'slots.errors.hours' });
  else if (span % t.slotMinutes !== 0) ctx.addIssue({ code: 'custom', path: ['slotMinutes'], message: 'slots.errors.span' });
  if (t.priorityReserved > t.capacity) ctx.addIssue({ code: 'custom', path: ['priorityReserved'], message: 'slots.errors.priority' });
  if (t.validTo && t.validTo < t.validFrom) ctx.addIssue({ code: 'custom', path: ['validTo'], message: 'slots.errors.validTo' });
}
export const templateInputSchema = templateBase.extend({ facilityId: uuid }).superRefine(templateCheck);
export const templateUpdateSchema = templateBase.superRefine(templateCheck);
export type TemplateInput = z.infer<typeof templateInputSchema>;

export const slotUpdateSchema = z.union([
  z.object({ reset: z.literal(true) }),
  z.object({ capacity: int(0, 999), priorityReserved: int(0, 999).optional() }).superRefine((s, ctx) => {
    if (s.priorityReserved !== undefined && s.priorityReserved > s.capacity)
      ctx.addIssue({ code: 'custom', path: ['priorityReserved'], message: 'slots.errors.priority' });
  }),
]);
export const slotCloseSchema = z.object({ reason: z.string().trim().min(3, 'slots.errors.reason').max(200) });
export const slotNotifySchema = z.object({ message: z.string().trim().min(3, 'slots.errors.message').max(300) });

export const constraintInputSchema = z
  .object({
    facilityId: uuid,
    constraintType: z.enum(CONSTRAINT_TYPES),
    operationTypeId: z.string().uuid().nullable().optional().transform((v) => v || null),
    companyId: z.string().uuid().nullable().optional().transform((v) => v || null),
    startsAt: z.string().datetime({ offset: true, message: 'validation.required' }),
    endsAt: z.string().datetime({ offset: true, message: 'validation.required' }),
    value: int(0, 999).nullable().optional().transform((v) => (v === undefined ? null : v)),
    reason: z.string().trim().min(3, 'slots.errors.reason').max(200),
    notifyAffected: z.boolean().default(false),
  })
  .superRefine((c, ctx) => {
    if (Date.parse(c.endsAt) <= Date.parse(c.startsAt)) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'slots.errors.period' });
    if (c.constraintType !== 'closure' && c.value === null) ctx.addIssue({ code: 'custom', path: ['value'], message: 'validation.required' });
    if (c.constraintType === 'company_quota' && !c.companyId) ctx.addIssue({ code: 'custom', path: ['companyId'], message: 'validation.required' });
  });
export type ConstraintInput = z.infer<typeof constraintInputSchema>;

/* ------------------------------------------------------------------ */
/* Respostas                                                           */
/* ------------------------------------------------------------------ */

export type SlotType = { id: string; code: string; name: string; direction: string; cargoKind: string };

export type SlotCell = {
  id: string;
  operationTypeId: string;
  startsAt: string;
  endsAt: string;
  capacity: number; // capacidade da janela (modelo ou ajuste)
  effectiveCapacity: number; // depois de fechamento e redução
  booked: number;
  free: number;
  priorityReserved: number;
  status: 'open' | 'closed';
  isClosed: boolean;
  closedReason: string | null; // janela fechada à mão
  closureReason: string | null; // fechada por restrição
  reducedTo: number | null;
  capacityOverride: boolean;
  templateCapacity: number | null;
  past: boolean;
};

export type SlotConstraint = {
  id: string;
  constraintType: ConstraintType | 'vessel_cutoff';
  operationTypeId: string | null;
  operationTypeName: string | null;
  companyId: string | null;
  companyName: string | null;
  startsAt: string;
  endsAt: string;
  value: number | null;
  reason: string | null;
  createdByName: string | null;
};

/** Janelas de navio que caem no dia (recebimento de exportação, cutoffs, entrega de importação). */
export type SlotVessel = {
  id: string;
  visitRef: string;
  vesselName: string;
  phase: string;
  isLocked: boolean;
  receivingOpen: boolean;
  beginReceiveAt: string | null;
  dryCutoffAt: string | null;
  reeferCutoffAt: string | null;
  beginDeliveryAt: string | null;
  events: { kind: 'beginReceive' | 'dryCutoff' | 'reeferCutoff' | 'hazardCutoff' | 'emptyPickup' | 'beginDelivery'; at: string }[];
};

export type SlotDay = {
  facilityId: string;
  date: string;
  timezone: string;
  types: SlotType[];
  slots: SlotCell[];
  constraints: SlotConstraint[];
  vessels: SlotVessel[];
  totals: { capacity: number; booked: number; free: number; closed: number; slots: number };
  hasTemplates: boolean;
};

export type SlotAppointment = {
  id: string;
  reference: string;
  status: AppointmentStatus;
  isPriority: boolean;
  companyName: string;
  plate: string | null;
  driverName: string | null;
  units: string | null;
  eta: string | null;
};

export type SlotTemplate = {
  id: string;
  facilityId: string;
  operationTypeId: string;
  operationTypeName: string;
  operationTypeCode: string;
  weekdays: number[];
  startTime: string;
  endTime: string;
  slotMinutes: number;
  capacity: number;
  priorityReserved: number;
  validFrom: string;
  validTo: string | null;
  active: boolean;
  notes: string | null;
};

export type SyncResult = { created: number; updated: number; removed: number };
export type TemplatesResponse = { templates: SlotTemplate[]; sync: SyncResult | null };

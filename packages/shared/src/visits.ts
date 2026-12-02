import { z } from 'zod';

/**
 * Visitas de navios (Vessel Visit, como no Navis N4).
 * Fases na ordem do ciclo de vida. "Cancelada" sai do fluxo a qualquer momento antes da chegada.
 */
export const VISIT_PHASES = ['created', 'inbound', 'arrived', 'working', 'complete', 'departed', 'closed', 'archived', 'canceled'] as const;
export type VisitPhase = (typeof VISIT_PHASES)[number];

/** Próximas fases permitidas a partir de cada fase (o "voltar" corrige um avanço por engano). */
export const PHASE_FLOW: Record<VisitPhase, readonly VisitPhase[]> = {
  created: ['inbound', 'canceled'],
  inbound: ['arrived', 'created', 'canceled'],
  arrived: ['working', 'inbound', 'canceled'],
  working: ['complete', 'arrived'],
  complete: ['departed', 'working'],
  departed: ['closed', 'complete'],
  closed: ['archived', 'departed'],
  archived: [],
  canceled: ['created'],
};
/** Fases em que o gate NÃO recebe exportação (regra do N4). */
export const RECEIVE_BLOCKED_PHASES: readonly VisitPhase[] = ['complete', 'departed', 'closed', 'canceled', 'archived'];

export const VISIT_TABS = ['active', 'atBerth', 'completed', 'closed', 'canceled', 'all'] as const;
export type VisitTab = (typeof VISIT_TABS)[number];
export const TAB_PHASES: Record<VisitTab, readonly VisitPhase[] | null> = {
  active: ['created', 'inbound', 'arrived', 'working'],
  atBerth: ['arrived', 'working'],
  completed: ['complete', 'departed'],
  closed: ['closed', 'archived'],
  canceled: ['canceled'],
  all: null,
};

export const CLASSIFICATIONS = ['deepsea', 'feeder', 'barge'] as const;
export const SIDES = ['port', 'starboard'] as const;
export const GATE_KINDS = ['export_dry', 'export_reefer', 'export_hazard', 'empty_pickup', 'import_delivery'] as const;
export type GateKind = (typeof GATE_KINDS)[number];

/* ------------------------------------------------------------------ */
/* Campos                                                              */
/* ------------------------------------------------------------------ */

/** Datas e horários da visita, agrupados como na tela. */
export const VISIT_TIME_FIELDS = {
  estimated: ['eta', 'etb', 'etd'],
  published: ['publishedEta', 'publishedEtd'],
  actual: ['ata', 'atd'],
  port: ['offPortArrivalAt', 'offPortDepartureAt', 'pilotOnAt', 'pilotOffAt'],
  work: ['startWorkAt', 'endWorkAt', 'dischargeCompleteAt', 'laborOnAt', 'laborOffAt'],
} as const;
export const VISIT_WINDOW_FIELDS = ['beginReceiveAt', 'emptyPickupAt', 'dryCutoffAt', 'reeferCutoffAt', 'hazardCutoffAt', 'vgmCutoffAt', 'docCutoffAt', 'beginDeliveryAt'] as const;
export const LINE_WINDOW_FIELDS = ['beginReceiveAt', 'emptyPickupAt', 'dryCutoffAt', 'reeferCutoffAt', 'hazardCutoffAt'] as const;

const dt = z
  .union([z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'validation.date'), z.literal(''), z.null()])
  .transform((v) => (v ? new Date(v).toISOString() : null))
  .optional();
const day = z
  .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'), z.literal(''), z.null()])
  .transform((v) => (v ? v : null))
  .optional();
const txt = (max: number) =>
  z
    .union([z.string().trim().max(max, 'validation.tooLong'), z.null()])
    .transform((v) => (v ? v : null))
    .optional();
const ref = z
  .union([z.string().uuid(), z.literal(''), z.null()])
  .transform((v) => (v ? v : null))
  .optional();

const timeShape = Object.fromEntries(
  [...Object.values(VISIT_TIME_FIELDS).flat(), ...VISIT_WINDOW_FIELDS].map((f) => [f, dt]),
) as Record<string, typeof dt>;

const visitBase = z.object({
  facilityId: z.string().uuid('validation.required'),
  vesselId: z.string().uuid('validation.required'),
  visitRef: z.string().trim().toUpperCase().min(2, 'validation.required').max(20, 'validation.tooLong').regex(/^[A-Z0-9][A-Z0-9._/-]*$/, 'catalog.codeFormat'),
  classification: z.enum(CLASSIFICATIONS).default('deepsea'),
  shippingLineId: ref,
  serviceId: ref,
  voyageIn: txt(20),
  voyageOut: z.string().trim().toUpperCase().min(1, 'validation.required').max(20, 'validation.tooLong'),
  inCallNumber: txt(20),
  outCallNumber: txt(20),
  nextFacilityId: ref,
  commonCarrier: z.boolean().optional(),
  drayOff: z.boolean().optional(),
  noClientAccess: z.boolean().optional(),
  tosRef: txt(40),
  ...timeShape,
  firstFreeDay: day,
  importManifestNbr: txt(40),
  importManifestDate: day,
  exportManifestNbr: txt(40),
  exportManifestDate: day,
  inCustomsVoyage: txt(30),
  outCustomsVoyage: txt(30),
  inCaptain: txt(80),
  outCaptain: txt(80),
  notes: txt(2000),
});

type Times = Record<string, string | null | undefined>;
/** Ordem dos horários: saída depois da chegada, cutoff depois da abertura do recebimento. */
function orderCheck(data: object, ctx: z.RefinementCtx) {
  const d = data as Times;
  const after = (a: string, b: string) => {
    if (d[a] && d[b] && Date.parse(d[b]!) < Date.parse(d[a]!)) ctx.addIssue({ code: 'custom', path: [b], message: 'visits.errors.order' });
  };
  after('eta', 'etb');
  after('eta', 'etd');
  after('etb', 'etd');
  after('ata', 'atd');
  after('publishedEta', 'publishedEtd');
  after('startWorkAt', 'endWorkAt');
  after('beginReceiveAt', 'dryCutoffAt');
  after('beginReceiveAt', 'reeferCutoffAt');
  after('beginReceiveAt', 'hazardCutoffAt');
}

export const visitInputSchema = visitBase.strict().superRefine(orderCheck);
export const visitUpdateSchema = visitBase.omit({ facilityId: true }).partial().strict().superRefine(orderCheck);
export type VisitInput = z.input<typeof visitInputSchema>;

export const visitPhaseSchema = z.object({ phase: z.enum(VISIT_PHASES) }).strict();
export const visitLockSchema = z
  .object({ locked: z.boolean(), reason: txt(200) })
  .strict()
  .refine((d) => !d.locked || !!d.reason, { path: ['reason'], message: 'validation.required' });

export const visitLineSchema = z
  .object({
    lineCompanyId: z.string().uuid('validation.required'),
    inVoyage: txt(20),
    outVoyage: txt(20),
    ...Object.fromEntries(LINE_WINDOW_FIELDS.map((f) => [f, dt])),
  })
  .strict();
export const visitLinesSchema = z.object({ lines: z.array(visitLineSchema).max(20) }).strict();

export const berthingSchema = z
  .object({
    quayAreaId: z.string().uuid('validation.required'),
    sequence: z.number().int().min(1).max(9),
    sideTo: z.enum(SIDES).default('port'),
    bollardFore: z.number().int().min(0).max(999).nullable().optional(),
    bollardAft: z.number().int().min(0).max(999).nullable().optional(),
    foreOffsetM: z.number().min(-50).max(50).nullable().optional(),
    aftOffsetM: z.number().min(-50).max(50).nullable().optional(),
    berthEta: dt,
    berthEtd: dt,
    berthAta: dt,
    berthAtd: dt,
    berthExitAt: dt,
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.berthEta && d.berthEtd && Date.parse(d.berthEtd) <= Date.parse(d.berthEta)) ctx.addIssue({ code: 'custom', path: ['berthEtd'], message: 'visits.errors.order' });
    if (d.berthAta && d.berthAtd && Date.parse(d.berthAtd) < Date.parse(d.berthAta)) ctx.addIssue({ code: 'custom', path: ['berthAtd'], message: 'visits.errors.order' });
  });
export const berthingsSchema = z
  .object({ berthings: z.array(berthingSchema).max(9) })
  .strict()
  .refine((d) => new Set(d.berthings.map((b) => b.sequence)).size === d.berthings.length, { path: ['berthings'], message: 'visits.errors.sequence' });

/* ------------------------------------------------------------------ */
/* Respostas da API                                                    */
/* ------------------------------------------------------------------ */

export interface VisitListItem {
  id: string;
  visitRef: string;
  facilityId: string;
  facilityCode: string;
  vesselId: string;
  vesselName: string;
  imoNumber: string | null;
  classification: (typeof CLASSIFICATIONS)[number];
  phase: VisitPhase;
  isLocked: boolean;
  shippingLineName: string | null;
  serviceCode: string | null;
  voyageIn: string | null;
  voyageOut: string;
  eta: string | null;
  etb: string | null;
  etd: string | null;
  ata: string | null;
  atd: string | null;
  beginReceiveAt: string | null;
  dryCutoffAt: string | null;
  quay: string | null;
  lineCount: number;
}

export interface VisitLine {
  id: string;
  lineCompanyId: string;
  lineName: string;
  inVoyage: string | null;
  outVoyage: string | null;
  beginReceiveAt: string | null;
  emptyPickupAt: string | null;
  dryCutoffAt: string | null;
  reeferCutoffAt: string | null;
  hazardCutoffAt: string | null;
}

export interface Berthing {
  id: string;
  quayAreaId: string;
  quayCode: string;
  quayName: string;
  sequence: number;
  sideTo: (typeof SIDES)[number];
  bollardFore: number | null;
  bollardAft: number | null;
  foreOffsetM: number | null;
  aftOffsetM: number | null;
  berthEta: string | null;
  berthEtd: string | null;
  berthAta: string | null;
  berthAtd: string | null;
  berthExitAt: string | null;
}

/** Situação do gate agora para um armador da visita (null = liberado; senão o motivo). */
export interface GateStatus {
  lineCompanyId: string | null;
  lineName: string;
  windows: Record<(typeof LINE_WINDOW_FIELDS)[number] | 'beginDeliveryAt', string | null>;
  checks: Record<GateKind, string | null>;
}

/** Outra visita no mesmo cais, no mesmo período e nos mesmos cabeços. */
export interface BerthConflict {
  sequence: number;
  otherVisitId: string;
  otherVisitRef: string;
  otherVesselName: string;
  quayCode: string;
  from: string;
  to: string;
}

export interface VisitDetail extends VisitListItem {
  shippingLineId: string | null;
  serviceId: string | null;
  inCallNumber: string | null;
  outCallNumber: string | null;
  nextFacilityId: string | null;
  lockReason: string | null;
  commonCarrier: boolean;
  drayOff: boolean;
  noClientAccess: boolean;
  tosRef: string | null;
  times: Record<string, string | null>;
  firstFreeDay: string | null;
  docs: Record<string, string | null>;
  notes: string | null;
  phaseChangedAt: string;
  createdAt: string;
  lines: VisitLine[];
  berthings: Berthing[];
  gate: GateStatus[];
  conflicts: BerthConflict[];
  bookingCount: number;
}

export interface VisitPage {
  items: VisitListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<VisitTab, number>;
}

/** Plano de atracação: cais da instalação e atracações no período. */
export interface BerthPlan {
  quays: { id: string; code: string; name: string; lengthM: number | null; bollardFirst: number | null; bollardLast: number | null }[];
  bars: {
    berthingId: string;
    visitId: string;
    visitRef: string;
    vesselName: string;
    phase: VisitPhase;
    quayAreaId: string;
    sequence: number;
    bollardFore: number | null;
    bollardAft: number | null;
    from: string;
    to: string;
    actual: boolean;
    loaM: number | null;
  }[];
}

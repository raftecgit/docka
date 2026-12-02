import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Navios e bookings – recebimento de exportação por navio              */
/* ------------------------------------------------------------------ */

/** Grupos de contêiner usados na matriz, na ordem das colunas. */
export const CONTAINER_GROUPS = ['20DC', '40DC', '40HC', '45HC', '20RF', '40RF', '20OT', '40OT', '20TK', 'FR', 'OTHER'] as const;
export type ContainerGroup = (typeof CONTAINER_GROUPS)[number];

/** Tipo ISO 6346 → grupo comercial (22G1 → 20DC, 45G1 → 40HC, 45R1 → 40RF, L5G1 → 45HC…). */
export function containerGroup(iso: string | null | undefined): ContainerGroup {
  const s = (iso ?? '').toUpperCase();
  if (s.length < 3) return 'OTHER';
  const size = s[0] === '2' ? 20 : s[0] === '4' ? 40 : s[0] === 'L' || s[0] === 'M' ? 45 : 0;
  const type = s[2];
  if (!size) return 'OTHER';
  if (type === 'R') return size === 20 ? '20RF' : '40RF';
  if (type === 'U') return size === 20 ? '20OT' : '40OT';
  if (type === 'T') return size === 20 ? '20TK' : 'OTHER';
  if (type === 'P') return 'FR';
  if (type === 'G' || type === 'V' || type === 'B') {
    if (size === 20) return '20DC';
    if (size === 45) return '45HC';
    return s[1] === '5' ? '40HC' : '40DC';
  }
  return 'OTHER';
}
/** TEU: 20' = 1, 40'/45' = 2. */
export const teuOf = (iso: string | null | undefined) => ((iso ?? '').toUpperCase().startsWith('2') ? 1 : 2);

export const BOOKING_STATUSES = ['active', 'cancelled', 'closed'] as const;

const upper = (min: number, max: number, re: RegExp, msg: string) =>
  z.string().trim().toUpperCase().min(1, 'validation.required').min(min, msg).max(max, msg).regex(re, msg);

export const bookingLineSchema = z.object({
  podUnlocode: upper(5, 5, /^[A-Z]{2}[A-Z0-9]{3}$/, 'bookings.errors.pod'),
  isoType: upper(4, 4, /^[0-9A-Z]{4}$/, 'appointments.errors.isoType'),
  quantity: z.coerce.number({ invalid_type_error: 'validation.number' }).int('validation.number').min(1, 'validation.range').max(999, 'validation.range'),
  isDangerous: z.boolean().default(false),
  imoClass: z.string().trim().max(5).optional().nullable().transform((v) => v || null),
  commodity: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
});
export const bookingInputSchema = z.object({
  vesselVisitId: z.string().uuid('validation.required'),
  shippingLineId: z.string().uuid('validation.required'),
  bookingNumber: upper(3, 30, /^[A-Z0-9][A-Z0-9-]*$/, 'bookings.errors.number'),
  shipperCompanyId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
  shipperName: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
  overrideCutoff: z.boolean().default(false),
  lines: z.array(bookingLineSchema).min(1, 'bookings.errors.noLines').max(20),
});
export type BookingInput = z.infer<typeof bookingInputSchema>;
export const bookingStatusSchema = z.object({ status: z.enum(BOOKING_STATUSES) });

/* ------------------------------------------------------------------ */
/* Respostas                                                           */
/* ------------------------------------------------------------------ */

export type ExportVesselCard = {
  visitId: string;
  visitRef: string;
  vesselName: string;
  voyage: string | null;
  lineName: string | null;
  phase: string;
  eta: string | null;
  beginReceiveAt: string | null;
  dryCutoffAt: string | null;
  timezone: string;
  /** Agora: ainda não abriu, aberto, encerrado. */
  receiving: 'notOpen' | 'open' | 'closed';
  booked: number;
  received: number;
};

export type ExportBookingLine = {
  id: string;
  podUnlocode: string | null;
  isoType: string | null;
  group: ContainerGroup;
  quantity: number;
  isReefer: boolean;
  isDangerous: boolean;
  imoClass: string | null;
  commodity: string | null;
};

export type ExportBooking = {
  id: string;
  bookingNumber: string;
  vesselVisitId: string | null;
  lineId: string;
  lineName: string;
  shipperCompanyId: string | null;
  shipperName: string | null;
  status: 'active' | 'cancelled' | 'closed';
  source: 'edi' | 'api' | 'manual';
  overrideCutoff: boolean;
  pods: string[];
  lines: ExportBookingLine[];
  booked: number;
  received: number;
  missing: number;
  over: number;
  scheduled: number;
  /** completo, parcial, sem entrada, excedente, cancelado, encerrado */
  state: 'complete' | 'partial' | 'none' | 'over' | 'cancelled' | 'closed';
  lastEdiAt: string | null;
  updatedAt: string;
};

export type ExportPortRow = {
  pod: string;
  cells: Partial<Record<ContainerGroup, { booked: number; received: number }>>;
  booked: number;
  received: number;
  missing: number;
  scheduled: number;
};

export type ExportEdi = { at: string; action: string; bookingNumber: string | null; summary: string | null; result: string };

export type ExportVesselDetail = ExportVesselCard & {
  serviceCode: string | null;
  quay: string | null;
  etb: string | null;
  vgmCutoffAt: string | null;
  docCutoffAt: string | null;
  kpis: {
    booked: number; bookedTeu: number; bookings: number;
    received: number; receivedTeu: number;
    missing: number; missingTeu: number;
    scheduled: number; unscheduled: number; over: number;
  };
  groups: ContainerGroup[];
  ports: ExportPortRow[];
  bookings: ExportBooking[];
  edi: ExportEdi[];
  /** Armadores da escala (dono da visita + VSA), para o formulário de booking. */
  lines: { id: string; label: string }[];
  /** Portos (UN/LOCODE) com nome por idioma. */
  portNames: { code: string; names: Record<string, string> }[];
};

export type BookingContainer = { container: string; isoType: string | null; status: 'received' | 'scheduled'; at: string | null; reference: string; appointmentStatus: string };
export type BookingDetail = ExportBooking & { visitRef: string | null; vesselName: string | null; containers: BookingContainer[] };

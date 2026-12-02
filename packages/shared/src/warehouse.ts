import { z } from 'zod';
import { isContainerNumber } from './appointments';

/* ------------------------------------------------------------------ */
/* Armazém – carga solta e CFS                                          */
/* ------------------------------------------------------------------ */

/** receive = o cliente entrega carga (caminhão → armazém); deliver = retirada (armazém → caminhão). */
export const WH_JOB_TYPES = ['receive', 'deliver', 'stuff', 'unstuff'] as const;
export type WhJobType = (typeof WH_JOB_TYPES)[number];
export const WH_TABS = ['all', 'scheduled', 'running', 'done'] as const;
export type WhTab = (typeof WH_TABS)[number];
export const WH_UOMS = ['vol', 'pallet', 'kg', 't', 'un'] as const;
export const LOT_DOC_TYPES = ['DI', 'DUIMP', 'DUE', 'DTA', 'DTC', 'NF', 'none'] as const;
/** Ova e desova usam doca de contêiner; entrega e retirada, doca de caminhão. */
export const usesContainer = (t: WhJobType) => t === 'stuff' || t === 'unstuff';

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

export const whJobInputSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    jobType: z.enum(WH_JOB_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
    /** ISO com fuso (a tela manda no fuso do terminal). */
    scheduledAt: z.string().datetime({ offset: true, message: 'validation.required' }),
    clientCompanyId: optUuid,
    /** Entrega/desova: lote novo. Retirada/ova: lote guardado. */
    lotId: optUuid,
    lot: z
      .object({
        description: z.string().trim().min(2, 'validation.required').max(200),
        packaging: optText(40),
        customsDocType: z.enum(LOT_DOC_TYPES).default('none'),
        customsDocNumber: optText(40),
        grossWeightKg: z.coerce.number().min(0, 'validation.range').max(100000000, 'validation.range').optional().nullable(),
        isDangerous: z.boolean().default(false),
        imoClass: optText(5),
        needsCold: z.boolean().default(false),
      })
      .optional()
      .nullable(),
    qty: z.coerce.number({ invalid_type_error: 'validation.number' }).positive('validation.range').max(10000000, 'validation.range'),
    uom: z.enum(WH_UOMS).default('vol'),
    /** Ova/desova: contêiner que está no pátio do armazém. */
    yardInventoryId: optUuid,
    vehiclePlate: plate.optional().nullable().or(z.literal('').transform(() => null)),
    appointmentId: optUuid,
    /** Posição de destino (entrega/desova) ou origem (retirada/ova) no armazém. */
    targetUnitId: optUuid,
    team: optText(120),
    notes: optText(500),
  })
  .superRefine((j, ctx) => {
    const add = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: path.split('.'), message });
    const newLot = j.jobType === 'receive' || j.jobType === 'unstuff';
    if (newLot && !j.lot) add('lot.description', 'validation.required');
    if (!newLot && !j.lotId) add('lotId', 'validation.required');
    if (usesContainer(j.jobType) && !j.yardInventoryId) add('yardInventoryId', 'validation.required');
    if (newLot && !j.targetUnitId) add('targetUnitId', 'validation.required');
    if (newLot && !j.clientCompanyId) add('clientCompanyId', 'validation.required');
    if (j.lot?.isDangerous && !j.lot.imoClass) add('lot.imoClass', 'validation.required');
  });
export type WhJobInput = z.infer<typeof whJobInputSchema>;

export const whDockSchema = z.object({ dockId: optUuid });
export const whProgressSchema = z.object({ qty: z.coerce.number({ invalid_type_error: 'validation.number' }).positive('validation.range').max(10000000, 'validation.range') });
export const whReasonSchema = z.object({ reason: z.string().trim().min(3, 'validation.required').max(300) });
export const whDockStatusSchema = z.object({ status: z.enum(['available', 'maintenance']), reason: optText(200) });

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export type WhJobState = 'scheduled' | 'running' | 'done' | 'blocked' | 'cancelled';
export type WhBlock = { kind: 'manual' | 'hold' | 'lot'; code: string | null; text: string | null };

export type WhJob = {
  id: string;
  number: string;
  jobType: WhJobType;
  scheduledAt: string;
  status: 'scheduled' | 'assigned' | 'in_progress' | 'done' | 'cancelled' | 'blocked';
  state: WhJobState;
  clientId: string | null;
  client: string | null;
  lotId: string | null;
  lotNumber: string | null;
  cargo: string | null;
  packaging: string | null;
  doc: string | null;
  isDangerous: boolean;
  needsCold: boolean;
  container: string | null;
  containerIso: string | null;
  yardSlot: string | null;
  vehiclePlate: string | null;
  appointmentRef: string | null;
  /** Onde está o caminhão do agendamento (a caminho, no pré-gate, no terminal, saiu). */
  truckStatus: 'expected' | 'pre_gate' | 'in_yard' | 'completed' | null;
  dockId: string | null;
  dock: string | null;
  area: string | null;
  areaId: string | null;
  team: string | null;
  qtyPlanned: number;
  qtyDone: number;
  uom: string;
  blocks: WhBlock[];
  notes: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type WhDock = {
  id: string;
  code: string;
  short: string;
  name: string;
  kind: 'truck' | 'container';
  status: string;
  statusReason: string | null;
  runningJobId: string | null;
  reservedJobId: string | null;
};

export type WhYardSlot = {
  unitId: string;
  code: string;
  pos: string;
  containerId: string | null;
  container: string | null;
  iso: string | null;
  state: 'free' | 'wait' | 'atDock' | 'customs' | 'empty' | 'emptyDone' | 'stuffed' | 'other';
  jobId: string | null;
  jobNumber: string | null;
};

export type WhBoard = {
  facilityId: string;
  timezone: string;
  date: string;
  warehouse: string | null;
  kpis: {
    jobs: number;
    done: number;
    running: number;
    runningDocks: number;
    waitingDock: number;
    blocked: number;
    locationsUsed: number;
    locationsTotal: number;
    yardUsed: number;
    yardTotal: number;
  };
  docks: WhDock[];
  jobs: WhJob[];
  yard: { area: string | null; rows: { id: string; slots: WhYardSlot[] }[] };
};

export type WhOptions = {
  clients: { id: string; label: string }[];
  locations: { id: string; code: string; area: string | null }[];
  lots: { id: string; number: string; label: string; onHand: number; clientId: string | null; unitId: string | null }[];
  containers: { id: string; container: string; iso: string | null; slot: string | null; status: string }[];
  appointments: { id: string; reference: string; plate: string | null; startsAt: string; operation: string }[];
};

export const isWhContainer = isContainerNumber;

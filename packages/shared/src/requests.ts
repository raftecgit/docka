import { z } from 'zod';
import { isValidCnpj } from './cnpj';
import { isValidCpf } from './br-docs';
import type { CompanyType } from './companies';

/**
 * Solicitações ao terminal (fase 3): um motor só para ~13 pedidos do escopo.
 * Cada tipo diz quem pode pedir, quais campos tem (o formulário da tela e a validação da API
 * saem daqui), se há termo de ciência, se pede anexo e se o terminal marca data ao aceitar.
 * O terminal atende na fila: aceita (com data, quando houver), pede correção, recusa ou conclui.
 */

export type FieldKind =
  | 'text'
  | 'textarea'
  | 'doc' // CNPJ ou CPF
  | 'container'
  | 'containers' // lista de contêineres (um por linha / separados por espaço)
  | 'date'
  | 'datetime'
  | 'select'
  | 'flag'
  | 'number'
  | 'vessel' // escala (navio/viagem) do terminal
  | 'line' // armador
  | 'unlocode'
  | 'rows'; // linhas com subcampos (ex.: contêiner + booking antigo)

export interface FieldSpec {
  name: string;
  kind: FieldKind;
  /** Obrigatório quando aparece. */
  required?: boolean;
  options?: readonly string[];
  max?: number;
  /** Só aparece (e só é conferido) quando outro campo tem um destes valores. */
  showIf?: { field: string; in: readonly string[] };
  /** Subcampos de "rows". */
  of?: readonly FieldSpec[];
  wide?: boolean;
}

export const REQUEST_GROUPS = ['import', 'export', 'documents'] as const;
export type RequestGroup = (typeof REQUEST_GROUPS)[number];

export interface RequestTypeSpec {
  group: RequestGroup;
  who: readonly CompanyType[];
  fields: readonly FieldSpec[];
  /** Chave do texto do termo de ciência (requests.terms.<term>); sem termo, não pede ciência. */
  term?: string;
  /** Anexos: opcional, obrigatório, ou obrigatório só quando um campo tem certo valor. */
  files?: 'optional' | 'required' | { field: string; in: readonly string[] };
  /** O terminal informa data e hora ao aceitar (posicionamento, desova, recebimento antecipado). */
  scheduled?: boolean;
  /** Campos que identificam o pedido na lista, na ordem de preferência. */
  keyFields: readonly string[];
}

const OWNER_BROKER: readonly CompanyType[] = ['cargo_owner', 'customs_broker'];
const POSITIONING_REASONS = [
  'agriculture',
  'drf_check',
  'army',
  'photo',
  'fumigation',
  'inmetro',
  'health_ministry',
  'reweigh',
  'rfb_special',
  'insurer',
  'seal_check',
] as const;

export const REQUEST_TYPES = {
  positioning: {
    group: 'import',
    who: OWNER_BROKER,
    scheduled: true,
    keyFields: ['container', 'bl', 'ce', 'docNumber'],
    fields: [
      { name: 'direction', kind: 'select', required: true, options: ['import', 'export'] },
      { name: 'by', kind: 'select', required: true, options: ['document', 'bl', 'ce', 'container'] },
      { name: 'docType', kind: 'select', required: true, options: ['DI', 'DA', 'DSI', 'DTA', 'PCI', 'DUE'], showIf: { field: 'by', in: ['document'] } },
      { name: 'docNumber', kind: 'text', required: true, max: 40, showIf: { field: 'by', in: ['document'] } },
      { name: 'bl', kind: 'text', required: true, max: 40, showIf: { field: 'by', in: ['bl'] } },
      { name: 'ce', kind: 'text', required: true, max: 40, showIf: { field: 'by', in: ['ce'] } },
      { name: 'container', kind: 'container', required: true, showIf: { field: 'by', in: ['container'] } },
      { name: 'vesselVisitId', kind: 'vessel' },
      { name: 'responsibleDoc', kind: 'doc', required: true },
      { name: 'reason', kind: 'select', required: true, options: POSITIONING_REASONS },
      { name: 'liOrSample', kind: 'select', options: ['li', 'sample'] },
    ],
  },
  unstuffing_warehouse: {
    group: 'import',
    who: OWNER_BROKER,
    term: 'unstuffing',
    scheduled: true,
    keyFields: ['container', 'bl', 'ce'],
    fields: [
      { name: 'by', kind: 'select', required: true, options: ['ce', 'container', 'bl'] },
      { name: 'ce', kind: 'text', required: true, max: 40, showIf: { field: 'by', in: ['ce'] } },
      { name: 'container', kind: 'container', required: true, showIf: { field: 'by', in: ['container'] } },
      { name: 'bl', kind: 'text', required: true, max: 40, showIf: { field: 'by', in: ['bl'] } },
      { name: 'unstuffType', kind: 'select', required: true, options: ['total', 'partial'] },
      { name: 'entryDate', kind: 'date', required: true },
      { name: 'crossDocking', kind: 'flag' },
    ],
  },
  unstuffing_ddc: {
    group: 'import',
    who: OWNER_BROKER,
    term: 'ddc',
    scheduled: true,
    keyFields: ['containers'],
    fields: [{ name: 'containers', kind: 'containers', required: true, wide: true }],
  },
  redestination: {
    group: 'import',
    who: OWNER_BROKER,
    files: { field: 'mode', in: ['upload'] },
    keyFields: ['ceMaster', 'storageFacility'],
    fields: [
      { name: 'mode', kind: 'select', required: true, options: ['upload', 'form'] },
      { name: 'berth', kind: 'text', required: true, max: 60 },
      { name: 'captureReason', kind: 'select', required: true, options: ['import', 'paraguay', 'dta_yard'] },
      { name: 'storageFacility', kind: 'text', required: true, max: 80 },
      { name: 'containerQty', kind: 'number', required: true, max: 999 },
      { name: 'fromUnstuffing', kind: 'flag' },
      { name: 'ceMaster', kind: 'text', required: true, max: 40, showIf: { field: 'mode', in: ['form'] } },
      { name: 'masterDoc', kind: 'doc', required: true, showIf: { field: 'mode', in: ['form'] } },
      { name: 'importerName', kind: 'text', required: true, max: 160, showIf: { field: 'mode', in: ['form'] } },
      { name: 'regime', kind: 'select', required: true, options: ['FCL', 'LCL'], showIf: { field: 'mode', in: ['form'] } },
      { name: 'overWater', kind: 'flag', showIf: { field: 'mode', in: ['form'] } },
      { name: 'oogExcess', kind: 'flag', showIf: { field: 'mode', in: ['form'] } },
      { name: 'dangerous', kind: 'flag', showIf: { field: 'mode', in: ['form'] } },
      { name: 'reefer', kind: 'flag', showIf: { field: 'mode', in: ['form'] } },
      { name: 'dta', kind: 'flag', showIf: { field: 'mode', in: ['form'] } },
    ],
  },
  early_receipt: {
    group: 'export',
    who: ['cargo_owner', 'customs_broker', 'trucking'],
    term: 'early',
    scheduled: true,
    keyFields: ['container', 'booking'],
    fields: [
      { name: 'booking', kind: 'text', required: true, max: 30 },
      { name: 'isoCode', kind: 'text', required: true, max: 4 },
      { name: 'container', kind: 'container', required: true },
      { name: 'vesselVisitId', kind: 'vessel', required: true },
      { name: 'intendedAt', kind: 'datetime', required: true },
    ],
  },
  export_transfer: {
    group: 'export',
    who: OWNER_BROKER,
    keyFields: ['booking'],
    fields: [
      { name: 'transferType', kind: 'select', required: true, options: ['ship_to_ship', 'tbn_to_ship', 'port_to_port'] },
      { name: 'booking', kind: 'text', required: true, max: 30 },
      { name: 'vesselVisitId', kind: 'vessel' },
      { name: 'lineId', kind: 'line' },
      { name: 'pod', kind: 'unlocode' },
      { name: 'fnd', kind: 'unlocode' },
      { name: 'billingDoc', kind: 'doc', required: true },
      { name: 'billingName', kind: 'text', required: true, max: 160 },
      { name: 'billingCity', kind: 'text', max: 80 },
      { name: 'billingAddress', kind: 'text', max: 160 },
      {
        name: 'units',
        kind: 'rows',
        required: true,
        wide: true,
        of: [
          { name: 'container', kind: 'container', required: true },
          { name: 'oldBooking', kind: 'text', required: true, max: 30 },
        ],
      },
    ],
  },
  billing_change: {
    group: 'export',
    who: OWNER_BROKER,
    keyFields: ['dueNumber'],
    fields: [
      { name: 'dueNumber', kind: 'text', required: true, max: 40 },
      { name: 'quantity', kind: 'number', max: 9999 },
      { name: 'vesselVisitId', kind: 'vessel' },
      { name: 'currentDoc', kind: 'doc', required: true },
      { name: 'currentName', kind: 'text', required: true, max: 160 },
      { name: 'newDoc', kind: 'doc', required: true },
      { name: 'newName', kind: 'text', required: true, max: 160 },
      { name: 'billingReference', kind: 'text', max: 60 },
    ],
  },
  export_withdrawal: {
    group: 'export',
    who: ['cargo_owner', 'customs_broker', 'shipping_line'],
    keyFields: ['dossier'],
    fields: [
      { name: 'modal', kind: 'select', required: true, options: ['road', 'rail'] },
      { name: 'dossier', kind: 'text', required: true, max: 40 },
      { name: 'carrierDoc', kind: 'doc' },
      { name: 'carrierName', kind: 'text', max: 160 },
      { name: 'billingDoc', kind: 'doc', required: true },
      { name: 'billingName', kind: 'text', required: true, max: 160 },
      { name: 'containers', kind: 'containers', wide: true },
    ],
  },
  vgm_certificate: {
    group: 'export',
    who: OWNER_BROKER,
    term: 'vgm',
    keyFields: ['exporterName', 'exporterDoc'],
    fields: [
      { name: 'vgmKind', kind: 'select', required: true, options: ['regular', 'spot'] },
      { name: 'exporterDoc', kind: 'doc', required: true },
      { name: 'exporterName', kind: 'text', required: true, max: 160 },
      { name: 'cnpjRoot', kind: 'flag' },
      { name: 'startDate', kind: 'date', required: true },
      { name: 'dateBasis', kind: 'select', required: true, options: ['entry', 'berthing'] },
      { name: 'containers', kind: 'containers', wide: true, showIf: { field: 'vgmKind', in: ['spot'] } },
    ],
  },
  mapa_protocol: {
    group: 'documents',
    who: OWNER_BROKER,
    keyFields: ['ceNumber'],
    fields: [
      { name: 'ceNumber', kind: 'text', required: true, max: 40 },
      { name: 'ceKind', kind: 'select', required: true, options: ['house', 'master'] },
      { name: 'containers', kind: 'containers', wide: true },
    ],
  },
  nvocc_upload: {
    group: 'documents',
    who: OWNER_BROKER,
    files: 'required',
    keyFields: ['ceNumber', 'blNumber'],
    fields: [
      { name: 'ceNumber', kind: 'text', required: true, max: 40 },
      { name: 'blNumber', kind: 'text', required: true, max: 40 },
      { name: 'vesselVisitId', kind: 'vessel' },
      { name: 'finalImporter', kind: 'text', required: true, max: 160 },
      { name: 'breakbulk', kind: 'flag' },
      { name: 'containerCargo', kind: 'flag' },
      { name: 'das', kind: 'flag' },
      { name: 'contactName', kind: 'text', max: 120 },
      { name: 'contactEmail', kind: 'text', max: 160 },
      { name: 'contactPhone', kind: 'text', max: 30 },
    ],
  },
  transshipment_preaverbacao: {
    group: 'documents',
    who: ['shipping_line'],
    keyFields: ['declarationNumber'],
    fields: [
      { name: 'declarationType', kind: 'select', required: true, options: ['DDE', 'DSE'] },
      { name: 'declarationNumber', kind: 'text', required: true, max: 40 },
      { name: 'declarationDate', kind: 'date', required: true },
      { name: 'exporterDoc', kind: 'doc', required: true },
      { name: 'exporterName', kind: 'text', required: true, max: 160 },
      {
        name: 'units',
        kind: 'rows',
        required: true,
        wide: true,
        of: [
          { name: 'container', kind: 'container', required: true },
          { name: 'sealVerified', kind: 'text', max: 30 },
          { name: 'sealSif', kind: 'text', max: 30 },
        ],
      },
    ],
  },
  // fase 5
  roll_over: {
    group: 'export',
    who: ['shipping_line'],
    keyFields: ['booking', 'containers'],
    fields: [
      { name: 'rollMode', kind: 'select', required: true, options: ['between_vessels', 'transshipment', 'port_change'] },
      { name: 'booking', kind: 'text', required: true, max: 30 },
      { name: 'fromVesselId', kind: 'vessel', required: true },
      { name: 'toVesselId', kind: 'vessel', required: true, showIf: { field: 'rollMode', in: ['between_vessels', 'transshipment'] } },
      { name: 'pod', kind: 'unlocode', required: true, showIf: { field: 'rollMode', in: ['port_change'] } },
      { name: 'fnd', kind: 'unlocode', showIf: { field: 'rollMode', in: ['port_change'] } },
      { name: 'containers', kind: 'containers', required: true, wide: true },
    ],
  },
  complementary_inspection: {
    group: 'import',
    who: ['bonded_terminal'],
    scheduled: true,
    keyFields: ['dt', 'gmci'],
    fields: [
      { name: 'dt', kind: 'text', required: true, max: 40 },
      { name: 'gmci', kind: 'text', max: 40 },
      { name: 'carrierDoc', kind: 'doc', required: true },
      { name: 'carrierName', kind: 'text', max: 160 },
      { name: 'containers', kind: 'containers', wide: true },
    ],
  },
  scanner_framing: {
    group: 'documents',
    who: ['bonded_terminal'],
    keyFields: ['framingAction'],
    fields: [
      { name: 'framingAction', kind: 'select', required: true, options: ['activate', 'deactivate'] },
      { name: 'startDate', kind: 'date', required: true },
    ],
  },
} as const satisfies Record<string, RequestTypeSpec>;

export type RequestType = keyof typeof REQUEST_TYPES;
export const REQUEST_TYPE_CODES = Object.keys(REQUEST_TYPES) as RequestType[];
export const requestSpec = (t: string): RequestTypeSpec | null => (REQUEST_TYPES as Record<string, RequestTypeSpec>)[t] ?? null;
export const requestTypesFor = (companyType: string | null): RequestType[] =>
  REQUEST_TYPE_CODES.filter((t) => (REQUEST_TYPES[t].who as readonly string[]).includes(companyType ?? ''));

export const REQUEST_STATUSES = ['submitted', 'needs_info', 'accepted', 'done', 'refused', 'cancelled'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export const OPEN_REQUEST_STATUSES: RequestStatus[] = ['submitted', 'needs_info', 'accepted'];

export const fieldVisible = (f: FieldSpec, data: Record<string, unknown>) => !f.showIf || f.showIf.in.includes(String(data[f.showIf.field] ?? ''));

export function filesRequired(spec: RequestTypeSpec, data: Record<string, unknown>): boolean {
  if (!spec.files || spec.files === 'optional') return false;
  if (spec.files === 'required') return true;
  return spec.files.in.includes(String(data[spec.files.field] ?? ''));
}

const CONTAINER_FORMAT = /^[A-Z]{4}\d{7}$/;
export const splitContainers = (v: unknown): string[] =>
  (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[\s,;]+/))
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);

/**
 * Confere os campos de um tipo. Devolve os dados limpos (só os campos que aparecem, em formato
 * canônico) e os erros por campo, com o caminho "data.<campo>" (ou "data.units.0.container").
 */
export function checkRequestData(type: string, raw: unknown): { data: Record<string, unknown>; fields: Record<string, string> } {
  const spec = requestSpec(type);
  const fields: Record<string, string> = {};
  const data: Record<string, unknown> = {};
  if (!spec) return { data, fields: { type: 'validation.invalid' } };
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

  const one = (f: FieldSpec, v: unknown, path: string): unknown => {
    const empty = v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
    if (f.kind === 'flag') return v === true || v === 'true';
    if (empty) {
      if (f.required) fields[path] = 'validation.required';
      return f.kind === 'containers' || f.kind === 'rows' ? [] : null;
    }
    const s = typeof v === 'string' ? v.trim() : String(v);
    switch (f.kind) {
      case 'text':
      case 'textarea': {
        const max = f.max ?? (f.kind === 'textarea' ? 1000 : 120);
        if (s.length > max) fields[path] = 'validation.tooLong';
        return s;
      }
      case 'doc': {
        const d = s.replace(/\D/g, '');
        if (!(d.length === 14 ? isValidCnpj(d) : d.length === 11 && isValidCpf(d))) fields[path] = 'validation.cnpj';
        return d;
      }
      case 'container': {
        const c = s.toUpperCase().replace(/[\s-]/g, '');
        if (!CONTAINER_FORMAT.test(c)) fields[path] = 'validation.container';
        return c;
      }
      case 'containers': {
        const list = [...new Set(splitContainers(v))];
        if (list.length > 50) fields[path] = 'requests.errors.tooMany';
        else {
          const bad = list.findIndex((c) => !CONTAINER_FORMAT.test(c));
          if (bad >= 0) fields[path] = 'validation.container';
        }
        return list;
      }
      case 'date':
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) fields[path] = 'validation.date';
        return s;
      case 'datetime': {
        const t = Date.parse(s);
        if (Number.isNaN(t)) fields[path] = 'validation.date';
        return Number.isNaN(t) ? s : new Date(t).toISOString();
      }
      case 'select':
        if (!f.options?.includes(s)) fields[path] = 'validation.invalid';
        return s;
      case 'number': {
        const n = Number(s.replace(',', '.'));
        if (!Number.isInteger(n) || n < 0 || n > (f.max ?? 1e9)) fields[path] = 'validation.number';
        return n;
      }
      case 'vessel':
      case 'line':
        if (!/^[0-9a-f-]{36}$/i.test(s)) fields[path] = 'validation.invalid';
        return s.toLowerCase();
      case 'unlocode': {
        const u = s.toUpperCase();
        if (!/^[A-Z]{2}[A-Z0-9]{3}$/.test(u)) fields[path] = 'requests.errors.unlocode';
        return u;
      }
      case 'rows': {
        if (!Array.isArray(v)) {
          fields[path] = 'validation.invalid';
          return [];
        }
        if (v.length > 50) fields[path] = 'requests.errors.tooMany';
        return v.slice(0, 50).map((row, i) => {
          const r = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
          const out: Record<string, unknown> = {};
          for (const sf of f.of ?? []) out[sf.name] = one(sf, r[sf.name], `${path}.${i}.${sf.name}`);
          return out;
        });
      }
    }
  };

  for (const f of spec.fields) {
    if (!fieldVisible(f, input)) continue;
    data[f.name] = one(f, input[f.name], `data.${f.name}`);
  }
  return { data, fields };
}

/** Contêineres citados no pedido (para busca e para a fila do terminal). */
export function requestContainers(type: string, data: Record<string, unknown>): string[] {
  const spec = requestSpec(type);
  const out = new Set<string>();
  for (const f of spec?.fields ?? []) {
    const v = data[f.name];
    if (f.kind === 'container' && typeof v === 'string' && v) out.add(v);
    if (f.kind === 'containers' && Array.isArray(v)) v.forEach((c) => out.add(String(c)));
    if (f.kind === 'rows' && Array.isArray(v))
      for (const row of v as Record<string, unknown>[]) for (const sf of f.of ?? []) if (sf.kind === 'container' && row[sf.name]) out.add(String(row[sf.name]));
  }
  return [...out];
}

/** O que identifica o pedido na lista (ex.: o contêiner, o CE, o dossiê). */
export function requestKey(type: string, data: Record<string, unknown>): string | null {
  const spec = requestSpec(type);
  for (const k of spec?.keyFields ?? []) {
    const v = data[k];
    if (Array.isArray(v) && v.length) return v.length > 1 ? `${v[0]} +${v.length - 1}` : String(v[0]);
    if (typeof v === 'string' && v) return v;
  }
  return null;
}

export const requestCreateSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  type: z.enum(REQUEST_TYPE_CODES as [RequestType, ...RequestType[]], { message: 'validation.invalid' }),
  /** Despachante pedindo por um cliente que o autorizou. */
  clientCompanyId: z.string().uuid().optional().nullable(),
  termAccepted: z.boolean().optional().default(false),
  notes: z.string().trim().max(1000).optional().nullable(),
  data: z.record(z.unknown()).default({}),
});

export const REQUEST_ACTIONS = ['accept', 'ask_info', 'refuse', 'done'] as const;
export type RequestAction = (typeof REQUEST_ACTIONS)[number];
export const requestDecisionSchema = z
  .object({
    action: z.enum(REQUEST_ACTIONS),
    notes: z.string().trim().max(1000).optional().nullable(),
    scheduledFor: z.string().datetime({ offset: true, message: 'validation.date' }).optional().nullable(),
  })
  .superRefine((v, ctx) => {
    if ((v.action === 'ask_info' || v.action === 'refuse') && !v.notes) ctx.addIssue({ code: 'custom', path: ['notes'], message: 'requests.errors.reasonRequired' });
  });

/** Resposta do solicitante: comentário e, quando o terminal pediu correção, os dados corrigidos. */
export const requestReplySchema = z.object({
  notes: z.string().trim().min(1, 'validation.required').max(1000),
  data: z.record(z.unknown()).optional(),
});

export interface RequestEvent {
  id: string;
  action: string;
  status: RequestStatus | null;
  notes: string | null;
  by: string | null;
  byTerminal: boolean;
  at: string;
}

export interface RequestFile {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  byTerminal: boolean;
}

export interface ServiceRequest {
  id: string;
  number: string;
  type: RequestType;
  status: RequestStatus;
  key: string | null;
  containers: string[];
  data: Record<string, unknown>;
  notes: string | null;
  facility: { id: string; code: string };
  requester: { id: string; name: string; cnpj: string | null; user: string | null; email: string | null; phone: string | null };
  client: { id: string; name: string } | null;
  vessel: { id: string; label: string } | null;
  termAcceptedAt: string | null;
  scheduledFor: string | null;
  lastNotes: string | null;
  createdAt: string;
  updatedAt: string;
  events?: RequestEvent[];
  files?: RequestFile[];
}

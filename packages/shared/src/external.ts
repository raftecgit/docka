import { z } from 'zod';
import { isValidCpf } from './br-docs';
import { isValidCnpj } from './cnpj';

/**
 * Portal externo (fase 0 e 1): importador/exportador, despachante, armador, operador logístico,
 * TRA e Receita Federal. Cada perfil vê um conjunto de consultas e só os dados que lhe cabem.
 */

/** De que lado a pessoa olha os dados. "all": Receita Federal e equipe do terminal. */
export const EXTERNAL_PROFILES = ['cargo_owner', 'customs_broker', 'shipping_line', 'freight_forwarder', 'logistics_operator', 'bonded_terminal', 'authority', 'staff'] as const;
export type ExternalProfile = (typeof EXTERNAL_PROFILES)[number];

export const CUSTOMS_DOCUMENT_TYPES = ['BL', 'HBL', 'CE', 'DI', 'DUIMP', 'DSI', 'DA', 'DTA', 'PCI', 'DUE', 'CTAC'] as const;
export type CustomsDocType = (typeof CUSTOMS_DOCUMENT_TYPES)[number];
export const CUSTOMS_DIRECTIONS = ['import', 'export', 'transit', 'cabotage'] as const;
export const CUSTOMS_CHANNELS = ['green', 'yellow', 'red', 'grey'] as const;
/** Etapas confirmadas pelo terminal, na ordem em que costumam acontecer. */
export const CUSTOMS_MILESTONES = ['presence', 'registered', 'averbacao', 'cleared', 'delivered'] as const;
export type CustomsMilestone = (typeof CUSTOMS_MILESTONES)[number];
export const LINK_KINDS = ['customs_broker', 'empty_carrier', 'tra_carrier'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const HANDLING_REGIMES = ['HH', 'HP', 'PP', 'PH'] as const;

/** Consultas da fase 1. "profiles": quem vê a tela (staff = equipe do terminal). */
export const EXTERNAL_SCREENS = [
  { key: 'deadline', slug: 'deadline-navios', group: 'vessels', profiles: ['cargo_owner', 'customs_broker', 'shipping_line', 'freight_forwarder', 'logistics_operator', 'bonded_terminal', 'authority', 'staff'] },
  { key: 'support', slug: 'portos-e-tras', group: 'vessels', profiles: ['cargo_owner', 'customs_broker', 'shipping_line', 'freight_forwarder', 'logistics_operator', 'bonded_terminal', 'staff'] },
  { key: 'stock', slug: 'estoque', group: 'cargo', profiles: ['cargo_owner', 'customs_broker', 'shipping_line', 'authority', 'staff'] },
  { key: 'tracking', slug: 'container-tracking', group: 'cargo', profiles: ['cargo_owner', 'customs_broker', 'authority', 'staff'] },
  { key: 'cargo', slug: 'monitoramento-de-carga', group: 'cargo', profiles: ['cargo_owner', 'customs_broker', 'authority', 'staff'] },
  { key: 'brokerStock', slug: 'estoque-despachante', group: 'cargo', profiles: ['customs_broker', 'staff'] },
  { key: 'trucks', slug: 'monitoramento-de-carreta', group: 'trucks', profiles: ['cargo_owner', 'customs_broker', 'shipping_line', 'authority', 'staff'] },
  { key: 'appointments', slug: 'agendamentos', group: 'trucks', profiles: ['authority', 'staff'] },
  { key: 'discharge', slug: 'relatorio-de-descarga', group: 'reports', profiles: ['cargo_owner', 'customs_broker', 'shipping_line', 'authority', 'staff'] },
  { key: 'containers', slug: 'relatorio-de-conteiner', group: 'reports', profiles: ['cargo_owner', 'customs_broker', 'authority', 'staff'] },
  { key: 'performance', slug: 'painel-de-performance', group: 'reports', profiles: ['cargo_owner', 'staff'] },
  { key: 'occupancy', slug: 'ocupacao-do-terminal', group: 'reports', profiles: ['authority', 'staff'] },
  { key: 'links', slug: 'vinculos', group: 'company', profiles: ['cargo_owner', 'customs_broker', 'shipping_line', 'bonded_terminal', 'staff'] },
  // fase 5 — armador
  { key: 'vessels', slug: 'navios-e-recebimento', group: 'vessels', profiles: ['shipping_line', 'logistics_operator', 'staff'] },
  { key: 'joints', slug: 'viagens-joint', group: 'vessels', profiles: ['shipping_line'] },
  { key: 'awaitingTransfer', slug: 'aguardando-transferencia', group: 'cargo', profiles: ['shipping_line', 'staff'] },
  { key: 'freightHolds', slug: 'desbloqueio-de-frete', group: 'cargo', profiles: ['shipping_line'] },
  { key: 'loadDischarge', slug: 'embarque-e-descarga', group: 'reports', profiles: ['shipping_line', 'staff'] },
  { key: 'damages', slug: 'relatorio-de-avarias', group: 'reports', profiles: ['shipping_line', 'staff'] },
  { key: 'vesselPerformance', slug: 'performance-de-navios', group: 'reports', profiles: ['shipping_line', 'staff'] },
  { key: 'bookingEdi', slug: 'bookings-processados', group: 'reports', profiles: ['shipping_line', 'staff'] },
  { key: 'emptyReleases', slug: 'liberacoes-de-vazios', group: 'trucks', profiles: ['shipping_line', 'staff'] },
  // fase 5 — operador logístico
  { key: 'railVoyages', slug: 'viagens-ferroviarias', group: 'rail', profiles: ['logistics_operator'] },
  { key: 'railBooking', slug: 'agendamento-ferroviario', group: 'rail', profiles: ['logistics_operator'] },
  { key: 'railPlanning', slug: 'planejamento-ferroviario', group: 'rail', profiles: ['logistics_operator', 'staff'] },
  { key: 'emptiesForExport', slug: 'vazios-exportacao', group: 'cargo', profiles: ['logistics_operator', 'staff'] },
  // fase 5 — TRA
  { key: 'traCe', slug: 'ce-mercante-tra', group: 'cargo', profiles: ['bonded_terminal', 'staff'] },
  { key: 'inspectors', slug: 'conferentes', group: 'company', profiles: ['bonded_terminal', 'staff'] },
] as const;
export const EXTERNAL_GROUPS = ['vessels', 'cargo', 'trucks', 'rail', 'reports', 'company'] as const;
export type ExternalScreenKey = (typeof EXTERNAL_SCREENS)[number]['key'];

export interface ExternalMe {
  profile: ExternalProfile;
  /** Quem a pessoa representa (vazio para a equipe do terminal). */
  company: { id: string; name: string; cnpj: string | null; type: string } | null;
  /** Clientes que autorizaram este despachante (vínculo ativo hoje). */
  clients: { id: string; name: string; cnpj: string | null }[];
  screens: ExternalScreenKey[];
  canLinks: boolean;
  /** Cadastros que a pessoa pode fazer no portal (line.ops, rail.portal, tra.inspectors). */
  ops: string[];
}

// ---------------------------------------------------------------------
// Motor de consultas: colunas e filtros descritos uma vez; a API monta o SQL, a tela desenha.
// ---------------------------------------------------------------------
export type QueryColumnType = 'text' | 'mono' | 'date' | 'datetime' | 'int' | 'decimal' | 'minutes' | 'days' | 'enum' | 'bool';
export interface QueryColumn {
  key: string;
  type: QueryColumnType;
  /** Mostrada sem a pessoa escolher. */
  show?: boolean;
  /** Prefixo da chave de texto dos valores ("enum"). */
  enumKey?: string;
  /** Pode ordenar por ela. */
  sort?: boolean;
}
export type QueryFilterType = 'text' | 'date' | 'enum' | 'client' | 'vesselVisit';
export interface QueryFilter {
  key: string;
  type: QueryFilterType;
  options?: readonly string[];
  enumKey?: string;
  default?: string;
  /** Escala: opcional ("todas") em vez de exigir uma. */
  optional?: boolean;
}
export interface QueryDef {
  key: string;
  /** Abas (ex.: importação / exportação): valor do filtro "tab". */
  tabs?: readonly string[];
  filters: readonly QueryFilter[];
  columns: readonly QueryColumn[];
  sort: string;
}

const PERIOD: QueryFilter[] = [
  { key: 'from', type: 'date' },
  { key: 'to', type: 'date' },
];

export const QUERY_DEFS: Record<string, QueryDef> = {
  deadline: {
    key: 'deadline',
    filters: [{ key: 'q', type: 'text' }, { key: 'phase', type: 'enum', options: ['upcoming', 'berthed', 'departed'], enumKey: 'external.phase', default: 'upcoming' }],
    columns: [
      { key: 'vessel', type: 'text', show: true, sort: true },
      { key: 'voyage', type: 'mono', show: true },
      { key: 'line', type: 'text', show: true },
      { key: 'berth', type: 'text', show: true },
      { key: 'eta', type: 'datetime', show: true, sort: true },
      { key: 'etb', type: 'datetime', show: true, sort: true },
      { key: 'etd', type: 'datetime', show: true },
      { key: 'beginReceive', type: 'datetime', show: true },
      { key: 'dryCutoff', type: 'datetime', show: true, sort: true },
      { key: 'reeferCutoff', type: 'datetime' },
      { key: 'vgmCutoff', type: 'datetime' },
      { key: 'docCutoff', type: 'datetime' },
      { key: 'hazardCutoff', type: 'datetime' },
      { key: 'status', type: 'enum', enumKey: 'external.vesselStatus', show: true },
    ],
    sort: 'eta',
  },
  stock: {
    key: 'stock',
    tabs: ['import', 'export'],
    filters: [{ key: 'q', type: 'text' }, { key: 'client', type: 'client' }, { key: 'state', type: 'enum', options: ['full', 'empty', 'all'], enumKey: 'external.fullness', default: 'all' }],
    columns: [
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'isoType', type: 'mono', show: true },
      { key: 'size', type: 'text', show: true },
      { key: 'full', type: 'bool', show: true },
      { key: 'client', type: 'text', show: true },
      { key: 'clientCnpj', type: 'mono' },
      { key: 'bl', type: 'mono', show: true },
      { key: 'booking', type: 'mono', show: true },
      { key: 'document', type: 'mono' },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono', show: true },
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
      { key: 'regime', type: 'mono', show: true },
      { key: 'dwellDays', type: 'days', show: true, sort: true },
      { key: 'position', type: 'mono' },
      { key: 'grossKg', type: 'decimal' },
      { key: 'seal', type: 'mono' },
      { key: 'hold', type: 'bool', show: true },
      { key: 'line', type: 'text' },
    ],
    sort: '-arrivedAt',
  },
  tracking: {
    key: 'tracking',
    filters: [{ key: 'q', type: 'text' }, { key: 'client', type: 'client' }, { key: 'where', type: 'enum', options: ['inside', 'delivered', 'all'], enumKey: 'external.where', default: 'inside' }, ...PERIOD],
    columns: [
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono', show: true },
      { key: 'client', type: 'text', show: true },
      { key: 'bl', type: 'mono' },
      { key: 'document', type: 'mono', show: true },
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
      { key: 'presenceAt', type: 'datetime', show: true },
      { key: 'presenceRef', type: 'mono' },
      { key: 'registeredAt', type: 'datetime', show: true },
      { key: 'averbacaoAt', type: 'datetime', show: true },
      { key: 'clearedAt', type: 'datetime', show: true },
      { key: 'channel', type: 'enum', enumKey: 'external.channel', show: true },
      { key: 'appointment', type: 'datetime', show: true },
      { key: 'departedAt', type: 'datetime', show: true, sort: true },
      { key: 'weightDiff', type: 'bool' },
    ],
    sort: '-arrivedAt',
  },
  cargo: {
    key: 'cargo',
    filters: [{ key: 'q', type: 'text' }, { key: 'client', type: 'client' }, { key: 'regime', type: 'enum', options: ['FCL', 'LCL', 'all'], enumKey: 'external.regime', default: 'all' }, ...PERIOD],
    columns: [
      { key: 'client', type: 'text', show: true, sort: true },
      { key: 'clientCnpj', type: 'mono' },
      { key: 'facility', type: 'text' },
      { key: 'docType', type: 'mono', show: true },
      { key: 'document', type: 'mono', show: true, sort: true },
      { key: 'master', type: 'mono' },
      { key: 'house', type: 'mono' },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono' },
      { key: 'berthedAt', type: 'datetime' },
      { key: 'regime', type: 'mono', show: true },
      { key: 'units', type: 'int', show: true },
      { key: 'containers', type: 'mono' },
      { key: 'broker', type: 'text', show: true },
      { key: 'presenceAt', type: 'datetime', show: true },
      { key: 'registeredAt', type: 'datetime', show: true },
      { key: 'averbacaoAt', type: 'datetime' },
      { key: 'clearedAt', type: 'datetime', show: true },
      { key: 'channel', type: 'enum', enumKey: 'external.channel', show: true },
      { key: 'deliveredAt', type: 'datetime' },
      { key: 'cifUsd', type: 'decimal' },
      { key: 'packages', type: 'int' },
      { key: 'weightKg', type: 'decimal' },
      { key: 'goods', type: 'text' },
      { key: 'hold', type: 'bool', show: true },
      { key: 'createdAt', type: 'datetime', sort: true },
    ],
    sort: '-createdAt',
  },
  brokerStock: {
    key: 'brokerStock',
    filters: [{ key: 'q', type: 'text' }, { key: 'client', type: 'client' }, { key: 'state', type: 'enum', options: ['inside', 'all'], enumKey: 'external.where', default: 'inside' }, ...PERIOD],
    columns: [
      { key: 'client', type: 'text', show: true, sort: true },
      { key: 'kind', type: 'enum', enumKey: 'external.unitKind', show: true },
      { key: 'unit', type: 'mono', show: true },
      { key: 'size', type: 'text' },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono' },
      { key: 'master', type: 'mono' },
      { key: 'house', type: 'mono' },
      { key: 'document', type: 'mono', show: true },
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
      { key: 'goods', type: 'text', show: true },
      { key: 'packaging', type: 'text' },
      { key: 'packages', type: 'int', show: true },
      { key: 'weightKg', type: 'decimal', show: true },
      { key: 'imo', type: 'mono' },
      { key: 'departedAt', type: 'datetime' },
      { key: 'dwellDays', type: 'days', show: true, sort: true },
    ],
    sort: '-arrivedAt',
  },
  trucks: {
    key: 'trucks',
    filters: [
      { key: 'q', type: 'text' },
      { key: 'direction', type: 'enum', options: ['import', 'export', 'all'], enumKey: 'external.direction', default: 'all' },
      { key: 'where', type: 'enum', options: ['inside', 'left', 'all'], enumKey: 'external.truckWhere', default: 'all' },
      ...PERIOD,
    ],
    columns: [
      { key: 'plate', type: 'mono', show: true, sort: true },
      { key: 'trailer', type: 'mono' },
      { key: 'driver', type: 'text', show: true },
      { key: 'cnh', type: 'mono' },
      { key: 'carrier', type: 'text', show: true },
      { key: 'reference', type: 'mono', show: true },
      { key: 'container', type: 'mono', show: true },
      { key: 'blBooking', type: 'mono', show: true },
      { key: 'operation', type: 'text', show: true },
      { key: 'preGateAt', type: 'datetime', show: true, sort: true },
      { key: 'gateInAt', type: 'datetime', show: true, sort: true },
      { key: 'betweenGates', type: 'minutes', show: true },
      { key: 'gateOutAt', type: 'datetime', show: true },
      { key: 'stayMin', type: 'minutes', show: true, sort: true },
    ],
    sort: '-gateInAt',
  },
  appointments: {
    key: 'appointments',
    filters: [{ key: 'q', type: 'text' }, { key: 'status', type: 'enum', options: ['open', 'done', 'all'], enumKey: 'external.apptStatus', default: 'all' }, ...PERIOD],
    columns: [
      { key: 'reference', type: 'mono', show: true, sort: true },
      { key: 'slot', type: 'datetime', show: true, sort: true },
      { key: 'status', type: 'enum', enumKey: 'status.appointment', show: true },
      { key: 'carrier', type: 'text', show: true },
      { key: 'plate', type: 'mono', show: true },
      { key: 'driver', type: 'text', show: true },
      { key: 'operation', type: 'text', show: true },
      { key: 'container', type: 'mono', show: true },
      { key: 'document', type: 'mono', show: true },
      { key: 'gateInAt', type: 'datetime', show: true },
      { key: 'gateOutAt', type: 'datetime', show: true },
    ],
    sort: '-slot',
  },
  discharge: {
    key: 'discharge',
    filters: [{ key: 'visit', type: 'vesselVisit' }, { key: 'q', type: 'text' }],
    columns: [
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'size', type: 'text', show: true },
      { key: 'full', type: 'bool', show: true },
      { key: 'bl', type: 'mono', show: true },
      { key: 'presenceRef', type: 'mono', show: true },
      { key: 'client', type: 'text', show: true },
      { key: 'regime', type: 'mono', show: true },
      { key: 'seal', type: 'mono', show: true },
      { key: 'grossKg', type: 'decimal', show: true },
      { key: 'damage', type: 'text', show: true },
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
    ],
    sort: 'container',
  },
  containers: {
    key: 'containers',
    tabs: ['import', 'export'],
    filters: [{ key: 'q', type: 'text' }, { key: 'client', type: 'client' }, ...PERIOD],
    columns: [
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'isoType', type: 'mono', show: true },
      { key: 'size', type: 'text' },
      { key: 'vessel', type: 'text', show: true },
      { key: 'bl', type: 'mono', show: true },
      { key: 'booking', type: 'mono', show: true },
      { key: 'broker', type: 'text', show: true },
      { key: 'presenceRef', type: 'mono', show: true },
      { key: 'seal', type: 'mono', show: true },
      { key: 'sealRead', type: 'mono', show: true },
      { key: 'grossKg', type: 'decimal', show: true },
      { key: 'departedAt', type: 'datetime' },
    ],
    sort: '-arrivedAt',
  },
};

export interface QueryResult {
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ContainerTrack {
  container: string;
  isoType: string | null;
  full: boolean;
  client: string | null;
  vessel: string | null;
  steps: { key: string; at: string | null; detail?: string | null }[];
  documents: { id: string; type: string; number: string; channel: string | null }[];
}

export interface PerformanceKpis {
  from: string;
  to: string;
  gateIn: number;
  presence: number;
  roadOut: number;
  avgDwellDays: number | null;
  avgTurnMin: number | null;
  byDay: { day: string; gateIn: number; out: number }[];
}

export interface OccupancyArea {
  id: string;
  code: string;
  name: string;
  kind: string;
  capacity: number;
  used: number;
  uom: string;
}

export interface CompanyLink {
  id: string;
  kind: LinkKind;
  grantor: { id: string; name: string; cnpj: string | null };
  grantee: { id: string; name: string; cnpj: string | null };
  validFrom: string;
  validUntil: string | null;
  notes: string | null;
  active: boolean;
  revokedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface CustomsDocument {
  id: string;
  docType: CustomsDocType;
  number: string;
  direction: (typeof CUSTOMS_DIRECTIONS)[number];
  parent: { id: string; docType: string; number: string } | null;
  consignee: { id: string | null; name: string | null; cnpj: string | null };
  broker: { id: string; name: string } | null;
  shippingLine: { id: string; name: string } | null;
  bondedTerminal: { id: string; name: string } | null;
  vesselVisit: { id: string; label: string } | null;
  regime: 'FCL' | 'LCL' | null;
  channel: (typeof CUSTOMS_CHANNELS)[number] | null;
  cifValueUsd: string | null;
  presenceRef: string | null;
  issuedAt: string | null;
  milestones: Record<CustomsMilestone, string | null>;
  cancelledAt: string | null;
  notes: string | null;
  containers: string[];
  lots: { id: string; number: string }[];
  events: { event: string; at: string; notes: string | null; user: string | null }[];
  createdAt: string;
}


// ---------------------------------------------------------------------
// Fase 5: consultas do armador, do operador logístico e do TRA
// ---------------------------------------------------------------------
const FULLNESS: QueryFilter = { key: 'state', type: 'enum', options: ['full', 'empty', 'all'], enumKey: 'external.fullness', default: 'all' };
Object.assign(QUERY_DEFS, {
  vessels: {
    key: 'vessels',
    filters: [{ key: 'q', type: 'text' }, { key: 'phase', type: 'enum', options: ['upcoming', 'berthed', 'departed'], enumKey: 'external.phase', default: 'upcoming' }],
    columns: [
      { key: 'visitRef', type: 'mono', show: true },
      { key: 'vessel', type: 'text', show: true, sort: true },
      { key: 'voyage', type: 'mono', show: true },
      { key: 'line', type: 'text', show: true },
      { key: 'joint', type: 'text', show: true },
      { key: 'eta', type: 'datetime', show: true, sort: true },
      { key: 'ata', type: 'datetime', show: true },
      { key: 'etb', type: 'datetime', show: true, sort: true },
      { key: 'workStart', type: 'datetime', show: true },
      { key: 'etd', type: 'datetime', show: true },
      { key: 'atd', type: 'datetime', show: true },
      { key: 'planLoad', type: 'int', show: true },
      { key: 'planDischarge', type: 'int', show: true },
      { key: 'berth', type: 'text', show: true },
      { key: 'service', type: 'mono' },
      { key: 'situation', type: 'enum', enumKey: 'external.vesselSituation', show: true },
    ],
    sort: 'eta',
  },
  awaitingTransfer: {
    key: 'awaitingTransfer',
    filters: [{ key: 'q', type: 'text' }],
    columns: [
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'booking', type: 'mono', show: true },
      { key: 'line', type: 'text', show: true },
      { key: 'exporter', type: 'text', show: true },
      { key: 'pod', type: 'mono', show: true },
      { key: 'fnd', type: 'mono', show: true },
      { key: 'isoType', type: 'mono', show: true },
      { key: 'grossKg', type: 'decimal', show: true },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono' },
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
      { key: 'regime', type: 'mono' },
      { key: 'dwellDays', type: 'days', show: true, sort: true },
    ],
    sort: '-dwellDays',
  },
  loadDischarge: {
    key: 'loadDischarge',
    tabs: ['discharge', 'load'],
    filters: [{ key: 'visit', type: 'vesselVisit' }, FULLNESS, { key: 'q', type: 'text' }],
    columns: [
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'isoType', type: 'mono', show: true },
      { key: 'full', type: 'bool', show: true },
      { key: 'grossKg', type: 'decimal', show: true },
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
      { key: 'departedAt', type: 'datetime', show: true, sort: true },
      { key: 'carrier', type: 'text', show: true },
      { key: 'driver', type: 'text', show: true },
      { key: 'plates', type: 'mono', show: true },
      { key: 'line', type: 'text' },
    ],
    sort: 'container',
  },
  damages: {
    key: 'damages',
    filters: [{ key: 'visit', type: 'vesselVisit', optional: true }, FULLNESS, { key: 'modal', type: 'enum', options: ['road', 'rail', 'all'], enumKey: 'external.modal', default: 'all' }, { key: 'q', type: 'text' }, ...PERIOD],
    columns: [
      { key: 'reportedAt', type: 'datetime', show: true, sort: true },
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'modal', type: 'enum', enumKey: 'external.modal', show: true },
      { key: 'full', type: 'bool', show: true },
      { key: 'damageType', type: 'text', show: true },
      { key: 'location', type: 'text', show: true },
      { key: 'severity', type: 'text', show: true },
      { key: 'notes', type: 'text', show: true },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono' },
    ],
    sort: '-reportedAt',
  },
  vesselPerformance: {
    key: 'vesselPerformance',
    tabs: ['operating', 'operated'],
    filters: [{ key: 'q', type: 'text' }, ...PERIOD],
    columns: [
      { key: 'vessel', type: 'text', show: true, sort: true },
      { key: 'voyage', type: 'mono', show: true },
      { key: 'line', type: 'text', show: true },
      { key: 'berth', type: 'text', show: true },
      { key: 'workStart', type: 'datetime', show: true, sort: true },
      { key: 'workEnd', type: 'datetime', show: true },
      { key: 'hours', type: 'decimal', show: true },
      { key: 'moves', type: 'int', show: true, sort: true },
      { key: 'mph', type: 'decimal', show: true, sort: true },
    ],
    sort: '-workStart',
  },
  bookingEdi: {
    key: 'bookingEdi',
    filters: [{ key: 'q', type: 'text' }, { key: 'result', type: 'enum', options: ['error', 'ok', 'all'], enumKey: 'external.ediResult', default: 'all' }, ...PERIOD],
    columns: [
      { key: 'receivedAt', type: 'datetime', show: true, sort: true },
      { key: 'booking', type: 'mono', show: true, sort: true },
      { key: 'action', type: 'enum', enumKey: 'external.ediAction', show: true },
      { key: 'result', type: 'enum', enumKey: 'external.ediResult', show: true },
      { key: 'summary', type: 'text', show: true },
      { key: 'file', type: 'mono' },
    ],
    sort: '-receivedAt',
  },
  emptyReleases: {
    key: 'emptyReleases',
    tabs: ['import', 'export'],
    filters: [{ key: 'q', type: 'text' }, ...PERIOD],
    columns: [
      { key: 'startsAt', type: 'datetime', show: true, sort: true },
      { key: 'reference', type: 'mono', show: true },
      { key: 'operation', type: 'text', show: true },
      { key: 'container', type: 'mono', show: true },
      { key: 'booking', type: 'mono', show: true },
      { key: 'carrier', type: 'text', show: true },
      { key: 'plate', type: 'mono', show: true },
      { key: 'status', type: 'enum', enumKey: 'appointments.status', show: true },
    ],
    sort: '-startsAt',
  },
  railPlanning: {
    key: 'railPlanning',
    tabs: ['discharge', 'load'],
    filters: [{ key: 'q', type: 'text' }, ...PERIOD],
    columns: [
      { key: 'train', type: 'mono', show: true, sort: true },
      { key: 'scheduledAt', type: 'datetime', show: true, sort: true },
      { key: 'document', type: 'mono', show: true },
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'isoType', type: 'mono', show: true },
      { key: 'grossKg', type: 'decimal', show: true },
      { key: 'full', type: 'bool', show: true },
      { key: 'wagon', type: 'mono', show: true },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono' },
      { key: 'line', type: 'text' },
      { key: 'client', type: 'text', show: true },
      { key: 'billing', type: 'mono' },
      { key: 'serviceOrder', type: 'mono' },
      { key: 'seal', type: 'mono' },
      { key: 'railStatus', type: 'enum', enumKey: 'external.railStatus', show: true },
    ],
    sort: '-scheduledAt',
  },
  emptiesForExport: {
    key: 'emptiesForExport',
    filters: [{ key: 'q', type: 'text' }],
    columns: [
      { key: 'booking', type: 'mono', show: true, sort: true },
      { key: 'bookingType', type: 'mono', show: true },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono', show: true },
      { key: 'pod', type: 'mono', show: true },
      { key: 'fnd', type: 'mono', show: true },
      { key: 'lineCnpj', type: 'mono' },
      { key: 'line', type: 'text', show: true },
      { key: 'container', type: 'mono', show: true, sort: true },
      { key: 'isoType', type: 'mono', show: true },
      { key: 'arrivedAt', type: 'datetime', show: true, sort: true },
    ],
    sort: 'booking',
  },
  traCe: {
    key: 'traCe',
    filters: [{ key: 'visit', type: 'vesselVisit', optional: true }, { key: 'q', type: 'text' }],
    columns: [
      { key: 'docType', type: 'mono', show: true },
      { key: 'number', type: 'mono', show: true, sort: true },
      { key: 'ce', type: 'mono', show: true },
      { key: 'vessel', type: 'text', show: true },
      { key: 'voyage', type: 'mono', show: true },
      { key: 'client', type: 'text', show: true },
      { key: 'containers', type: 'mono', show: true },
      { key: 'presenceAt', type: 'datetime', show: true },
      { key: 'registeredAt', type: 'datetime', show: true, sort: true },
      { key: 'clearedAt', type: 'datetime', show: true },
      { key: 'deliveredAt', type: 'datetime' },
    ],
    sort: '-registeredAt',
  },
} satisfies Record<string, QueryDef>);

// ---------------------------------------------------------------------
// Fase 5: cadastros do armador, do operador logístico e do TRA
// ---------------------------------------------------------------------

const CONTAINER = /^[A-Z]{4}\d{7}$/;
const upper = (s: unknown) => (typeof s === 'string' ? s.trim().toUpperCase() : s);

export const jointSchema = z.object({
  vesselVisitId: z.string().uuid('validation.required'),
  jointVoyage: z.string().trim().regex(/^[A-Za-z0-9./-]{1,20}$/, 'validation.invalid'),
});

export const freightReleaseSchema = z.object({ notes: z.string().trim().max(300).optional().nullable() });

export const RAIL_OPERATIONS = ['load', 'discharge'] as const;
export const railVoyageSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  railCarrierId: z.string().uuid('validation.required'),
  operation: z.enum(RAIL_OPERATIONS),
  voyage: z.preprocess(upper, z.string().regex(/^[A-Z0-9./-]{2,20}$/, 'validation.invalid')),
  scheduledAt: z.string().datetime({ offset: true, message: 'validation.date' }),
  plannedFull: z.coerce.number().int('validation.number').min(0, 'validation.number').max(500, 'validation.number'),
  plannedEmpty: z.coerce.number().int('validation.number').min(0, 'validation.number').max(500, 'validation.number'),
  plannedWagons: z.coerce.number().int('validation.number').min(0, 'validation.number').max(200, 'validation.number').optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
}).superRefine((v, ctx) => {
  if (v.plannedFull + v.plannedEmpty === 0) ctx.addIssue({ code: 'custom', path: ['plannedFull'], message: 'partners.errors.noUnits' });
});

export const railBookingSchema = z.object({
  trainId: z.string().uuid('validation.required'),
  units: z
    .array(
      z.object({
        container: z.preprocess(upper, z.string().regex(CONTAINER, 'validation.container')),
        booking: z.preprocess(upper, z.string().max(30).optional().nullable()),
        isoType: z.preprocess(upper, z.string().regex(/^[0-9A-Z]{4}$/, 'validation.invalid').optional().nullable().or(z.literal('').transform(() => null))),
        tareKg: z.coerce.number().int('validation.number').min(1000, 'validation.number').max(10000, 'validation.number').optional().nullable(),
        full: z.boolean().default(true),
        wagon: z.string().trim().regex(/^[A-Za-z0-9 -]{1,20}$/, 'validation.invalid').optional().nullable().or(z.literal('').transform(() => null)),
        serviceOrder: z.string().trim().max(30).optional().nullable(),
        billingCnpj: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\D/g, '') || null : v), z.string().nullable().optional())
          .refine((v) => !v || (v.length === 14 ? isValidCnpj(v) : v.length === 11 && isValidCpf(v)), 'validation.cnpj'),
        notes: z.string().trim().max(200).optional().nullable(),
      }),
    )
    .min(1, 'partners.errors.noUnits')
    .max(100, 'partners.errors.tooMany'),
});

export const inspectorSchema = z
  .object({
    cpf: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\D/g, '') : v), z.string().refine(isValidCpf, 'validation.cpf')),
    name: z.string().trim().min(3, 'validation.required').max(120, 'validation.tooLong'),
    rf: z.string().trim().max(30).optional().nullable(),
    idIssuer: z.string().trim().max(30).optional().nullable(),
    idIssuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date').optional().nullable().or(z.literal('').transform(() => null)),
    validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'),
  })
  .superRefine((v, ctx) => {
    if (v.idIssuedOn && v.idIssuedOn > v.validUntil) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'partners.errors.validBeforeIssued' });
  });

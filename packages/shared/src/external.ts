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
] as const;
export type ExternalScreenKey = (typeof EXTERNAL_SCREENS)[number]['key'];

export interface ExternalMe {
  profile: ExternalProfile;
  /** Quem a pessoa representa (vazio para a equipe do terminal). */
  company: { id: string; name: string; cnpj: string | null; type: string } | null;
  /** Clientes que autorizaram este despachante (vínculo ativo hoje). */
  clients: { id: string; name: string; cnpj: string | null }[];
  screens: ExternalScreenKey[];
  canLinks: boolean;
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

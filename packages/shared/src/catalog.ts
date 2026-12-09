/**
 * Cadastros genéricos ("catálogo").
 * Cada cadastro é descrito uma vez aqui; a API monta validação e SQL a partir disto e a tela monta
 * lista, filtros, formulário e histórico. Textos: catalog.<cadastro>.* e enums.<lista>.<valor> nos catálogos de idioma.
 */

export type FieldType =
  | 'text' // texto curto
  | 'code' // código curto em maiúsculas (letras, números, - _ .)
  | 'textarea'
  | 'int'
  | 'decimal'
  | 'bool'
  | 'date'
  | 'datetime'
  | 'enum'
  | 'multi' // vários valores de uma lista (text[] no banco)
  | 'ref' // referência a outro cadastro (lista de opções)
  | 'country' // ISO 3166 de 2 letras
  | 'url';

/** Cadastros que podem ser escolhidos num campo de referência. */
/** Anuências (órgãos que precisam liberar a mercadoria). */
export const PRODUCT_LICENSES = ['mapa', 'anvisa', 'exercito', 'ibama', 'inmetro', 'cnen', 'policia_federal', 'ancine'] as const;

export type RefKind = 'facilities' | 'facility_areas' | 'companies' | 'products' | 'wagon_types' | 'drivers' | 'vehicles' | 'storage_units' | 'vessels' | 'shipping_services' | 'quays' | 'operation_types';

export interface FieldDef {
  name: string;
  /** Coluna no banco (padrão: nome em snake_case). */
  column?: string;
  /** Guardado dentro de uma coluna jsonb: column = coluna, jsonKey = chave. */
  jsonKey?: string;
  type: FieldType;
  required?: boolean;
  /** Tamanho máximo (texto) ou valor máximo (número). */
  max?: number;
  min?: number;
  /** Casas decimais aceitas (decimal). */
  scale?: number;
  /** Valores permitidos (enum). Textos em enums.<enumKey>.<valor>. */
  options?: readonly string[];
  enumKey?: string;
  ref?: RefKind;
  /** Opções da referência filtradas por outro campo (ex.: área da instalação escolhida). */
  refFilter?: { field: string; param: string };
  /** Filtro fixo das opções (ex.: só transportadoras). */
  refQuery?: Record<string, string>;
  /** Validação extra conhecida pela API e pela tela. */
  check?: 'imo' | 'ncm' | 'un' | 'cidr';
  default?: string | number | boolean | null;
  /** Mostra o campo só quando outro campo tem um valor. */
  showIf?: { field: string; in: readonly string[] };
  /** Não pode mudar depois de criado. */
  immutable?: boolean;
  /** Mostrar na lista. */
  list?: boolean;
  /** Ocupar a linha inteira no formulário. */
  wide?: boolean;
  /** Campo só da tela (não existe no banco), ex.: tipo de alvo do bloqueio. */
  virtual?: boolean;
  /** Texto de ajuda: catalog.<cadastro>.hints.<campo>. */
  hint?: boolean;
}

export interface CatalogDef {
  key: string;
  table: string;
  /** Rota da tela: /cadastros/<slug>. */
  slug: string;
  group: CatalogGroup;
  /** Catálogo do sistema (sem cliente): só consulta. */
  global?: boolean;
  viewPermission: string;
  managePermission: string | null;
  fields: FieldDef[];
  /** Campo exibido como título do registro (e na busca). */
  titleField: string;
  /** Campo secundário no título (ex.: código). */
  badgeField?: string;
  /** Campos pesquisados pela busca. */
  search: string[];
  /** Abas da lista por valor de um campo enum ou por filtros nomeados. */
  tabs?: { field: string } | { named: readonly string[] };
  /** Filtro de instalação na lista (para cadastros por instalação). */
  facilityFilter?: boolean;
  /** Ordem da lista (colunas SQL). */
  order: string;
  /** Exatamente um destes campos deve ser preenchido (ex.: motorista OU veículo OU empresa). */
  oneOf?: { selector: string; fields: Record<string, string> };
  /** Coluna de versão: soma 1 quando algum destes campos muda. */
  version?: { column: string; on: string[] };
  /** Grava quem criou. */
  createdBy?: string;
  /** Permite excluir (só registros sem uso; a API confere). */
  deletable?: boolean;
}

export type CatalogGroup = 'partners' | 'operation' | 'cargo' | 'rail' | 'rules';

const STATUS_AREA = ['available', 'in_use', 'maintenance', 'blocked', 'inactive'] as const;
const CARGO_KINDS = ['container', 'breakbulk', 'general_cargo', 'bulk', 'vehicle', 'liquid_bulk', 'dry_bulk'] as const;

export const AREA_TYPES = [
  'gate_in', 'gate_out', 'pre_gate', 'scale', 'parking', 'staging', 'customs_inspection', 'dock', 'warehouse', 'cold_room',
  'yard_block', 'imo_area', 'ramp', 'vehicle_yard', 'heavy_yard', 'loading_bay', 'tank_farm', 'dumper_station', 'silo_farm',
  'loadout_station', 'rail_yard', 'rail_track', 'rail_workshop', 'quay',
] as const;
export const UNIT_TYPES = [
  'yard_slot', 'warehouse_location', 'cold_room_location', 'vehicle_lane', 'vehicle_slot', 'heavy_spot', 'tank', 'silo', 'hopper', 'loadout_bin', 'gravity_bin',
] as const;
export const EQUIPMENT_TYPES = [
  'weighbridge', 'forklift', 'reach_stacker', 'dock_leveler', 'conveyor', 'truck_dumper', 'telescopic_spout', 'gravity_chute',
  'meter_skid', 'loading_arm', 'vehicle_ramp', 'lowboy_ramp', 'rail_scale', 'rail_loading_spout', 'rail_unloading_pit', 'rail_unloading_arm', 'shunting_unit',
] as const;
export const CURRENCIES = ['BRL', 'USD', 'EUR', 'ARS', 'UYU', 'PYG', 'CLP'] as const;

const managed = (manage = 'registry.manage') => ({ viewPermission: 'registry.view', managePermission: manage });

export const CATALOGS = {
  /* ---------------- Operação ---------------- */
  operationTypes: {
    key: 'operationTypes', table: 'operation_types', slug: 'tipos-operacao', group: 'operation', ...managed('facilities.manage'),
    titleField: 'name', badgeField: 'code', search: ['code', 'name'], order: 'code', tabs: { field: 'cargoKind' },
    fields: [
      { name: 'code', type: 'code', required: true, max: 20, list: true, immutable: true, hint: true },
      { name: 'name', type: 'text', required: true, max: 80, list: true },
      { name: 'direction', type: 'enum', required: true, options: ['in', 'out', 'in_out'], enumKey: 'direction', list: true, hint: true },
      { name: 'cargoKind', type: 'enum', required: true, options: CARGO_KINDS, enumKey: 'cargoKind', list: true },
      { name: 'requiresRelease', type: 'bool', default: true, list: true, hint: true },
      { name: 'avgServiceMin', type: 'int', min: 1, max: 1440, list: true, hint: true },
    ],
  },
  areas: {
    key: 'areas', table: 'facility_areas', slug: 'areas', group: 'operation', ...managed('facilities.manage'),
    titleField: 'name', badgeField: 'code', search: ['code', 'name'], order: 'code', tabs: { field: 'status' }, facilityFilter: true,
    fields: [
      { name: 'facilityId', type: 'ref', ref: 'facilities', required: true, list: true, immutable: true },
      { name: 'code', type: 'code', required: true, max: 20, list: true, hint: true },
      { name: 'name', type: 'text', required: true, max: 80, list: true },
      { name: 'areaType', type: 'enum', required: true, options: AREA_TYPES, enumKey: 'areaType', list: true },
      { name: 'lanes', type: 'int', min: 1, max: 99, showIf: { field: 'areaType', in: ['gate_in', 'gate_out', 'pre_gate', 'scale', 'dock', 'ramp', 'loading_bay'] }, hint: true },
      { name: 'lengthM', type: 'decimal', min: 20, max: 5000, scale: 1, showIf: { field: 'areaType', in: ['quay'] }, hint: true },
      { name: 'bollardFirst', type: 'int', min: 0, max: 999, showIf: { field: 'areaType', in: ['quay'] } },
      { name: 'bollardLast', type: 'int', min: 0, max: 999, showIf: { field: 'areaType', in: ['quay'] } },
      { name: 'status', type: 'enum', required: true, options: STATUS_AREA, enumKey: 'areaStatus', default: 'available', list: true },
      { name: 'statusReason', type: 'text', max: 200, showIf: { field: 'status', in: ['maintenance', 'blocked', 'inactive'] }, wide: true },
    ],
  },
  storageUnits: {
    key: 'storageUnits', table: 'storage_units', slug: 'posicoes', group: 'operation', ...managed('facilities.manage'),
    titleField: 'code', search: ['code'], order: 'code', tabs: { field: 'status' }, facilityFilter: true,
    fields: [
      { name: 'facilityId', type: 'ref', ref: 'facilities', required: true, list: true, immutable: true },
      { name: 'areaId', type: 'ref', ref: 'facility_areas', refFilter: { field: 'facilityId', param: 'facilityId' }, list: true },
      { name: 'code', type: 'code', required: true, max: 30, list: true },
      { name: 'unitType', type: 'enum', required: true, options: UNIT_TYPES, enumKey: 'unitType', list: true },
      { name: 'capacity', type: 'decimal', min: 0, scale: 3, list: true },
      { name: 'uom', type: 'enum', options: ['t', 'm3', 'un', 'teu', 'm2', 'pallet'], enumKey: 'uom' },
      { name: 'productId', type: 'ref', ref: 'products', showIf: { field: 'unitType', in: ['tank', 'silo', 'hopper', 'loadout_bin', 'gravity_bin'] }, hint: true },
      { name: 'maxLengthM', type: 'decimal', min: 0, scale: 2, showIf: { field: 'unitType', in: ['vehicle_lane', 'vehicle_slot', 'heavy_spot'] } },
      { name: 'maxWeightT', type: 'decimal', min: 0, scale: 3, showIf: { field: 'unitType', in: ['vehicle_slot', 'heavy_spot', 'yard_slot', 'warehouse_location'] } },
      { name: 'highLevelPct', type: 'decimal', min: 0, max: 100, scale: 1, showIf: { field: 'unitType', in: ['tank', 'silo', 'hopper', 'loadout_bin', 'gravity_bin'] }, hint: true },
      { name: 'lowLevelPct', type: 'decimal', min: 0, max: 100, scale: 1, showIf: { field: 'unitType', in: ['tank', 'silo', 'hopper', 'loadout_bin', 'gravity_bin'] } },
      { name: 'status', type: 'enum', required: true, options: ['active', 'maintenance', 'cleaning', 'blocked', 'inactive'], enumKey: 'unitStatus', default: 'active', list: true },
      { name: 'statusReason', type: 'text', max: 200, showIf: { field: 'status', in: ['maintenance', 'cleaning', 'blocked', 'inactive'] }, wide: true },
    ],
  },
  equipment: {
    key: 'equipment', table: 'equipment', slug: 'equipamentos', group: 'operation', ...managed('facilities.manage'),
    titleField: 'code', search: ['code', 'tosRef'], order: 'code', tabs: { field: 'status' }, facilityFilter: true,
    fields: [
      { name: 'facilityId', type: 'ref', ref: 'facilities', required: true, list: true, immutable: true },
      { name: 'areaId', type: 'ref', ref: 'facility_areas', refFilter: { field: 'facilityId', param: 'facilityId' }, list: true },
      { name: 'code', type: 'code', required: true, max: 30, list: true },
      { name: 'equipmentType', type: 'enum', required: true, options: EQUIPMENT_TYPES, enumKey: 'equipmentType', list: true },
      { name: 'mode', type: 'enum', options: ['load', 'unload', 'both'], enumKey: 'equipmentMode' },
      { name: 'productId', type: 'ref', ref: 'products', hint: true },
      { name: 'nominalRate', type: 'decimal', min: 0, scale: 2 },
      { name: 'rateUom', type: 'enum', options: ['t/h', 'm3/h', 'un/h', 'moves/h'], enumKey: 'rateUom' },
      { name: 'tosRef', type: 'text', max: 40, hint: true },
      { name: 'status', type: 'enum', required: true, options: ['available', 'in_use', 'maintenance', 'blocked'], enumKey: 'equipmentStatus', default: 'available', list: true },
      { name: 'statusReason', type: 'text', max: 200, showIf: { field: 'status', in: ['maintenance', 'blocked'] }, wide: true },
    ],
  },

  /* ---------------- Parceiros ---------------- */
  blocklist: {
    key: 'blocklist', table: 'blocklist_entries', slug: 'bloqueios', group: 'partners', ...managed(),
    titleField: 'reason', search: ['reason'], order: 'starts_at DESC', tabs: { named: ['current', 'scheduled', 'ended', 'all'] }, createdBy: 'created_by',
    oneOf: { selector: 'targetType', fields: { driver: 'driverId', vehicle: 'vehicleId', company: 'companyId' } },
    fields: [
      { name: 'targetType', type: 'enum', virtual: true, required: true, options: ['driver', 'vehicle', 'company'], enumKey: 'blockTarget', default: 'driver', immutable: true },
      { name: 'driverId', type: 'ref', ref: 'drivers', showIf: { field: 'targetType', in: ['driver'] }, list: true, immutable: true, wide: true },
      { name: 'vehicleId', type: 'ref', ref: 'vehicles', showIf: { field: 'targetType', in: ['vehicle'] }, list: true, immutable: true, wide: true },
      { name: 'companyId', type: 'ref', ref: 'companies', showIf: { field: 'targetType', in: ['company'] }, list: true, immutable: true, wide: true },
      { name: 'facilityId', type: 'ref', ref: 'facilities', list: true, hint: true },
      { name: 'reason', type: 'textarea', required: true, max: 500, list: true, wide: true },
      { name: 'startsAt', type: 'datetime', required: true, list: true },
      { name: 'endsAt', type: 'datetime', list: true, hint: true },
    ],
  },

  /* ---------------- Cargas e navios ---------------- */
  vessels: {
    key: 'vessels', table: 'vessels', slug: 'navios', group: 'cargo', ...managed(),
    titleField: 'name', badgeField: 'imoNumber', search: ['name', 'imoNumber'], order: 'name', tabs: { field: 'vesselType' },
    fields: [
      { name: 'name', type: 'text', required: true, max: 80, list: true },
      { name: 'imoNumber', type: 'text', max: 7, check: 'imo', list: true, hint: true },
      { name: 'vesselType', type: 'enum', options: ['container', 'roro', 'pctc', 'bulk', 'tanker', 'general', 'multipurpose'], enumKey: 'vesselType', list: true },
      { name: 'flag', type: 'country', list: true },
      { name: 'loaM', type: 'decimal', min: 10, max: 500, scale: 1, list: true },
    ],
  },
  products: {
    // Mercadorias: o que passa pelo terminal, cada uma com o NCM da tabela oficial
    key: 'products', table: 'products', slug: 'produtos', group: 'cargo', ...managed(),
    titleField: 'name', badgeField: 'code', search: ['code', 'name', 'ncm', 'description'], order: 'code', tabs: { field: 'cargoKind' },
    fields: [
      { name: 'code', type: 'code', required: true, max: 20, list: true, immutable: true },
      { name: 'name', type: 'text', required: true, max: 120, list: true },
      { name: 'ncm', type: 'text', max: 10, check: 'ncm', list: true, hint: true, wide: true },
      { name: 'cargoKind', type: 'enum', required: true, options: ['liquid_bulk', 'dry_bulk', 'breakbulk', 'vehicle', 'general_cargo'], enumKey: 'cargoKind', list: true },
      { name: 'defaultUom', type: 'enum', required: true, options: ['t', 'kg', 'm3', 'l', 'un', 'vol'], enumKey: 'uom', list: true },
      { name: 'description', type: 'textarea', max: 1000, hint: true },
      { name: 'ownerCompanyId', type: 'ref', ref: 'companies', refQuery: { type: 'cargo_owner' }, hint: true },
      { name: 'density20c', column: 'density_20c', type: 'decimal', min: 0.3, max: 3, scale: 4, showIf: { field: 'cargoKind', in: ['liquid_bulk'] }, hint: true },
      { name: 'unNumber', type: 'text', max: 4, check: 'un', hint: true },
      { name: 'hazardClass', type: 'text', max: 10, hint: true },
      { name: 'needsCold', type: 'bool', default: false },
      { name: 'tempMin', type: 'decimal', min: -60, max: 40, scale: 1, showIf: { field: 'needsCold', in: ['true'] } },
      { name: 'tempMax', type: 'decimal', min: -60, max: 40, scale: 1, showIf: { field: 'needsCold', in: ['true'] } },
      { name: 'licenses', type: 'multi', options: PRODUCT_LICENSES, enumKey: 'license', wide: true, hint: true },
      { name: 'active', type: 'bool', default: true, list: true },
    ],
  },
  qualitySpecs: {
    key: 'qualitySpecs', table: 'quality_specs', slug: 'especificacoes', group: 'cargo', ...managed(),
    titleField: 'parameter', search: ['parameter'], order: 'valid_from DESC',
    fields: [
      { name: 'productId', type: 'ref', ref: 'products', required: true, list: true },
      { name: 'companyId', type: 'ref', ref: 'companies', list: true, hint: true },
      { name: 'parameter', type: 'enum', required: true, options: ['moisture', 'impurity', 'damaged', 'broken', 'foreign_matter', 'protein', 'oil', 'temperature', 'density', 'other'], enumKey: 'qualityParam', list: true },
      { name: 'maxValue', type: 'decimal', required: true, min: 0, scale: 3, list: true, hint: true },
      { name: 'validFrom', type: 'date', required: true, list: true },
      { name: 'validTo', type: 'date', list: true },
    ],
  },
  services: {
    key: 'services', table: 'shipping_services', slug: 'servicos', group: 'cargo', ...managed('vessels.manage'),
    titleField: 'name', badgeField: 'code', search: ['code', 'name', 'rotation'], order: 'code',
    fields: [
      { name: 'code', type: 'code', required: true, max: 12, list: true, immutable: true, hint: true },
      { name: 'name', type: 'text', required: true, max: 80, list: true },
      { name: 'operatorCompanyId', type: 'ref', ref: 'companies', refQuery: { type: 'shipping_line' }, list: true },
      { name: 'rotation', type: 'text', max: 300, list: true, wide: true, hint: true },
      { name: 'active', type: 'bool', default: true, list: true },
    ],
  },
  ports: {
    key: 'ports', table: 'ports', slug: 'portos', group: 'cargo', global: true, viewPermission: 'registry.view', managePermission: null,
    titleField: 'name', badgeField: 'unlocode', search: ['unlocode', 'name', 'countryCode'], order: 'country_code, name',
    fields: [
      { name: 'unlocode', type: 'code', list: true },
      { name: 'name', type: 'text', list: true },
      { name: 'countryCode', type: 'country', list: true },
    ],
  },
  containerTypes: {
    key: 'containerTypes', table: 'iso_container_types', slug: 'tipos-conteiner', group: 'cargo', global: true, viewPermission: 'registry.view', managePermission: null,
    titleField: 'description', badgeField: 'code', search: ['code', 'description'], order: 'length_ft, code',
    fields: [
      { name: 'code', type: 'code', list: true },
      { name: 'description', type: 'text', list: true },
      { name: 'lengthFt', type: 'int', list: true },
      { name: 'teu', type: 'decimal', list: true },
      { name: 'isReefer', type: 'bool', list: true },
      { name: 'isTank', type: 'bool', list: true },
      { name: 'isOpen', type: 'bool', list: true },
    ],
  },

  /* ---------------- Ferrovia ---------------- */
  wagonTypes: {
    key: 'wagonTypes', table: 'wagon_types', slug: 'tipos-vagao', group: 'rail', ...managed(),
    titleField: 'name', badgeField: 'code', search: ['code', 'name'], order: 'code', tabs: { field: 'category' },
    fields: [
      { name: 'code', type: 'code', required: true, max: 10, list: true, immutable: true, hint: true },
      { name: 'name', type: 'text', required: true, max: 80, list: true },
      { name: 'category', type: 'enum', required: true, options: ['platform', 'hopper', 'tank', 'boxcar', 'gondola', 'car_carrier'], enumKey: 'wagonCategory', list: true },
      { name: 'defaultTareT', type: 'decimal', min: 5, max: 60, scale: 2, list: true },
      { name: 'capacity', type: 'decimal', min: 0, scale: 2, list: true },
      { name: 'uom', type: 'enum', required: true, options: ['t', 'm3', 'teu', 'un'], enumKey: 'uom', default: 't', list: true },
      { name: 'teuCapacity', type: 'int', min: 1, max: 4, showIf: { field: 'category', in: ['platform'] } },
      { name: 'maxGrossT', type: 'decimal', min: 10, max: 200, scale: 2 },
      { name: 'lengthM', type: 'decimal', min: 5, max: 40, scale: 2 },
    ],
  },
  wagons: {
    key: 'wagons', table: 'wagons', slug: 'vagoes', group: 'rail', ...managed(),
    titleField: 'number', search: ['number'], order: 'number', tabs: { field: 'status' },
    fields: [
      { name: 'number', type: 'code', required: true, max: 20, list: true, hint: true },
      { name: 'wagonTypeId', type: 'ref', ref: 'wagon_types', required: true, list: true },
      { name: 'ownerCompanyId', type: 'ref', ref: 'companies', refQuery: { type: 'rail_operator' }, list: true },
      { name: 'tareT', type: 'decimal', required: true, min: 5, max: 60, scale: 3, list: true },
      { name: 'capacity', type: 'decimal', min: 0, scale: 2 },
      { name: 'maxGrossT', type: 'decimal', min: 10, max: 200, scale: 2 },
      { name: 'dedicatedProductId', type: 'ref', ref: 'products', hint: true },
      { name: 'lastInspectionOn', type: 'date' },
      { name: 'nextMaintenanceOn', type: 'date', list: true },
      { name: 'status', type: 'enum', required: true, options: ['available', 'in_train', 'maintenance', 'damaged', 'retired'], enumKey: 'wagonStatus', default: 'available', list: true },
    ],
  },
  locomotives: {
    key: 'locomotives', table: 'locomotives', slug: 'locomotivas', group: 'rail', ...managed(),
    titleField: 'number', search: ['number', 'model'], order: 'number', tabs: { field: 'status' },
    fields: [
      { name: 'number', type: 'code', required: true, max: 20, list: true },
      { name: 'operatorCompanyId', type: 'ref', ref: 'companies', refQuery: { type: 'rail_operator' }, list: true },
      { name: 'model', type: 'text', max: 40, list: true },
      { name: 'powerHp', type: 'int', min: 100, max: 10000, list: true },
      { name: 'status', type: 'enum', required: true, options: ['active', 'maintenance', 'retired'], enumKey: 'locoStatus', default: 'active', list: true },
    ],
  },
  railTracks: {
    key: 'railTracks', table: 'rail_tracks', slug: 'linhas', group: 'rail', ...managed('facilities.manage'),
    titleField: 'name', badgeField: 'code', search: ['code', 'name'], order: 'code', tabs: { field: 'status' }, facilityFilter: true,
    fields: [
      { name: 'facilityId', type: 'ref', ref: 'facilities', required: true, list: true, immutable: true },
      { name: 'areaId', type: 'ref', ref: 'facility_areas', refFilter: { field: 'facilityId', param: 'facilityId' } },
      { name: 'code', type: 'code', required: true, max: 20, list: true },
      { name: 'name', type: 'text', required: true, max: 80, list: true },
      { name: 'purpose', type: 'enum', required: true, options: ['reception', 'departure', 'container_loading', 'dry_bulk_loading', 'dry_bulk_unloading', 'liquid_loading', 'liquid_unloading', 'vehicle_loading', 'general_cargo', 'parking', 'workshop'], enumKey: 'trackPurpose', list: true },
      { name: 'usableLengthM', type: 'decimal', min: 10, max: 5000, scale: 1, list: true },
      { name: 'maxWagons', type: 'int', min: 1, max: 200, list: true },
      { name: 'gauge', type: 'enum', options: ['metric', 'broad', 'mixed'], enumKey: 'gauge' },
      { name: 'status', type: 'enum', required: true, options: ['active', 'blocked', 'maintenance'], enumKey: 'trackStatus', default: 'active', list: true },
      { name: 'statusReason', type: 'text', max: 200, showIf: { field: 'status', in: ['blocked', 'maintenance'] }, wide: true },
    ],
  },

  /* ---------------- Regras ---------------- */
  requirements: {
    key: 'requirements', table: 'compliance_requirements', slug: 'requisitos', group: 'rules', ...managed(),
    titleField: 'title', search: ['title'], order: 'active DESC, title', tabs: { field: 'reqType' },
    version: { column: 'version', on: ['title', 'text', 'url'] },
    fields: [
      { name: 'reqType', type: 'enum', required: true, options: ['terms', 'safety_quiz', 'video', 'document'], enumKey: 'reqType', list: true, immutable: true },
      { name: 'title', type: 'text', required: true, max: 120, list: true, wide: true },
      { name: 'facilityId', type: 'ref', ref: 'facilities', list: true, hint: true },
      { name: 'text', column: 'content', jsonKey: 'text', type: 'textarea', max: 20000, wide: true, showIf: { field: 'reqType', in: ['terms', 'document', 'safety_quiz'] }, hint: true },
      { name: 'url', column: 'content', jsonKey: 'url', type: 'url', max: 500, wide: true, showIf: { field: 'reqType', in: ['video', 'document'] } },
      { name: 'validityDays', type: 'int', min: 1, max: 3650, list: true, hint: true },
      { name: 'passScore', type: 'int', min: 1, max: 100, showIf: { field: 'reqType', in: ['safety_quiz'] }, hint: true },
      { name: 'version', type: 'int', list: true, immutable: true, hint: true },
      { name: 'active', type: 'bool', default: true, list: true },
    ],
  },
  tariffs: {
    key: 'tariffs', table: 'tariffs', slug: 'tarifas', group: 'rules', ...managed(),
    titleField: 'chargeType', search: [], order: 'charge_type, valid_from DESC', tabs: { field: 'chargeType' },
    fields: [
      { name: 'chargeType', type: 'enum', required: true, options: ['booking_fee', 'no_show', 'late_arrival', 'priority', 'storage_extension'], enumKey: 'chargeType', list: true },
      { name: 'facilityId', type: 'ref', ref: 'facilities', list: true, hint: true },
      { name: 'amount', type: 'decimal', required: true, min: 0, max: 1000000, scale: 2, list: true },
      { name: 'currency', type: 'enum', required: true, options: CURRENCIES, enumKey: 'currency', default: 'BRL', list: true },
      { name: 'validFrom', type: 'date', required: true, list: true },
      { name: 'validTo', type: 'date', list: true },
    ],
  },
} satisfies Record<string, CatalogDef>;

export type CatalogKey = keyof typeof CATALOGS;
export const CATALOG_KEYS = Object.keys(CATALOGS) as CatalogKey[];
export const catalogBySlug = (slug: string): CatalogDef | undefined =>
  (Object.values(CATALOGS) as CatalogDef[]).find((c) => c.slug === slug);

/** camelCase → snake_case (nome da coluna padrão). */
export const toColumn = (name: string) => name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
export const columnOf = (f: FieldDef) => f.column ?? toColumn(f.name);

/** Validações extras (mesma regra na API e na tela). */
export function checkValue(check: FieldDef['check'], v: string): boolean {
  switch (check) {
    case 'imo': {
      if (!/^\d{7}$/.test(v)) return false;
      const d = v.split('').map(Number);
      const sum = d.slice(0, 6).reduce((s, x, i) => s + x * (7 - i), 0);
      return sum % 10 === d[6];
    }
    case 'ncm':
      // aceita com ou sem pontos (0901.11.10); fora os pontos, só 8 dígitos
      return /^[\d.\s]+$/.test(v) && v.replace(/\D/g, '').length === 8;
    case 'un':
      return /^\d{4}$/.test(v);
    case 'cidr':
      return /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(v);
    default:
      return true;
  }
}

/** Um registro de cadastro na API: valores por nome de campo + rótulos das referências. */
export interface CatalogRecord {
  id: string;
  values: Record<string, unknown>;
  /** Rótulo legível de cada referência (ex.: facilityId → "STS01 · Terminal…"). */
  labels: Record<string, string | null>;
  createdAt?: string | null;
}

export interface CatalogPage {
  items: CatalogRecord[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
}

export interface RefOption {
  id: string;
  label: string;
}

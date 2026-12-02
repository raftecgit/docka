import { z } from 'zod';

/**
 * Desenho do armazém: o prédio, os elementos (prateleiras, áreas de chão, docas, zonas…) e os fluxos.
 * Medidas em metros. x/y = canto superior esquerdo do retângulo já girado; rot em graus (0, 90, 180, 270).
 * Os códigos dos endereços são gerados no banco (layout_positions); aqui só o necessário para desenhar.
 */

/** Medidas padrão de porta-paletes (palete PBR 1,0 × 1,2 m). */
export const RACK = {
  /** largura do módulo por posição de palete + montante */
  bayPerPallet: 1.3,
  bayExtra: 0.1,
  /** profundidade de um lado e espaço entre lados (costas com costas) */
  depth: 1.1,
  flue: 0.1,
  levelHeight: 1.7,
  topExtra: 0.3,
} as const;

export const LAYOUT_LIMITS = { elements: 600, flows: 40, positions: 20_000 } as const;

export const FLOOR_PURPOSES = ['storage', 'receiving', 'shipping', 'quarantine', 'returns', 'picking', 'staging'] as const;
export const ZONE_KINDS = ['aisle', 'office', 'charging', 'other'] as const;
export const FLOW_KINDS = ['receiving', 'putaway', 'replenishment', 'picking', 'shipping', 'returns'] as const;
export const DOCK_DIRECTIONS = ['in', 'out', 'both'] as const;
export type FloorPurpose = (typeof FLOOR_PURPOSES)[number];
export type ZoneKind = (typeof ZONE_KINDS)[number];
export type FlowKind = (typeof FLOW_KINDS)[number];
export type DockDirection = (typeof DOCK_DIRECTIONS)[number];

const coord = z.number().min(-5).max(1005);
const size = z.number().min(0.3).max(1000);
const rot = z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]);
const base = {
  id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  x: coord,
  y: coord,
  rot,
  label: z.string().trim().max(60).optional(),
};
const codeRe = /^[A-Z0-9][A-Z0-9-]{0,15}$/;

export const rackSchema = z.object({
  ...base,
  type: z.literal('rack'),
  street: z.number().int().min(1).max(99),
  modules: z.number().int().min(1).max(80),
  levels: z.number().int().min(1).max(12),
  perLevel: z.number().int().min(1).max(4),
  sides: z.union([z.literal(1), z.literal(2)]),
});
export const floorSchema = z.object({
  ...base,
  type: z.literal('floor'),
  w: size,
  h: size,
  prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,11}$/, 'layout.errors.prefix'),
  lanes: z.number().int().min(1).max(60),
  capacity: z.number().int().min(1).max(999),
  stack: z.number().int().min(1).max(6),
  purpose: z.enum(FLOOR_PURPOSES),
});
export const dockSchema = z.object({
  ...base,
  type: z.literal('dock'),
  code: z.string().trim().toUpperCase().regex(codeRe, 'layout.errors.dockCode'),
  short: z.string().trim().max(8).optional(),
  direction: z.enum(DOCK_DIRECTIONS),
  dockKind: z.enum(['truck', 'container']),
});
export const zoneSchema = z.object({ ...base, type: z.literal('zone'), w: size, h: size, kind: z.enum(ZONE_KINDS) });
export const columnSchema = z.object({ ...base, type: z.literal('column') });
export const safetySchema = z.object({ ...base, type: z.literal('safety'), w: size, h: size });

export const layoutElementSchema = z.discriminatedUnion('type', [rackSchema, floorSchema, dockSchema, zoneSchema, columnSchema, safetySchema]);
export type LayoutElement = z.infer<typeof layoutElementSchema>;
export type RackElement = z.infer<typeof rackSchema>;
export type FloorElement = z.infer<typeof floorSchema>;
export type DockElement = z.infer<typeof dockSchema>;
export type ZoneElement = z.infer<typeof zoneSchema>;
export type LayoutElementType = LayoutElement['type'];

export const layoutFlowSchema = z.object({
  id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  kind: z.enum(FLOW_KINDS),
  points: z.array(z.tuple([coord, coord])).min(2).max(60),
});
export type LayoutFlow = z.infer<typeof layoutFlowSchema>;

export const layoutSaveSchema = z
  .object({
    version: z.number().int().min(0),
    width: z.number().min(5).max(1000),
    depth: z.number().min(5).max(1000),
    height: z.number().min(3).max(60),
    elements: z.array(layoutElementSchema).max(LAYOUT_LIMITS.elements),
    flows: z.array(layoutFlowSchema).max(LAYOUT_LIMITS.flows),
  })
  .strict();
export type LayoutSave = z.infer<typeof layoutSaveSchema>;

export interface LayoutArea {
  id: string;
  code: string;
  name: string;
  facilityId: string;
  hasLayout: boolean;
}

export interface WarehouseLayout {
  id: string | null;
  area: LayoutArea;
  width: number;
  depth: number;
  height: number;
  elements: LayoutElement[];
  flows: LayoutFlow[];
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
  /** Docas que já existem na instalação (para ligar ao desenho). */
  docks: { code: string; name: string; kind: string | null; direction: string | null }[];
  canEdit: boolean;
}

export interface LayoutSaved {
  layout: WarehouseLayout;
  created: number;
  linked: number;
  removed: number;
  docks: number;
}

export interface OccupiedLot {
  lotNumber: string;
  description: string;
  client: string | null;
  packages: number;
  pallets: number;
  dangerous: boolean;
  held: boolean;
  /** Paletes estimados (lote sem posições detalhadas). */
  estimated: boolean;
}

export interface OccupiedPosition {
  code: string;
  element: string;
  module: number | null;
  side: 'A' | 'B' | null;
  level: number | null;
  pos: number | null;
  lane: number | null;
  capacity: number;
  pallets: number;
  lots: OccupiedLot[];
}

export interface LayoutOccupancy {
  positions: OccupiedPosition[];
  totals: { positions: number; occupied: number; pallets: number; capacity: number; lotsOutside: number };
  byElement: { element: string; total: number; used: number }[];
}

/* ---------------- geometria (2D e 3D usam a mesma) ---------------- */

export const bayWidth = (perLevel: number) => perLevel * RACK.bayPerPallet + RACK.bayExtra;
export const rackDepth = (sides: 1 | 2) => (sides === 2 ? RACK.depth * 2 + RACK.flue : RACK.depth);
export const rackHeight = (levels: number) => levels * RACK.levelHeight + RACK.topExtra;
export const DOCK_SIZE = { w: 3.6, d: 0.8 } as const;
export const COLUMN_SIZE = 0.6;

/** Comprimento (ao longo do eixo principal) e profundidade antes de girar. */
export function baseSize(e: LayoutElement): { len: number; dep: number } {
  switch (e.type) {
    case 'rack':
      return { len: e.modules * bayWidth(e.perLevel), dep: rackDepth(e.sides) };
    case 'dock':
      return { len: DOCK_SIZE.w, dep: DOCK_SIZE.d };
    case 'column':
      return { len: COLUMN_SIZE, dep: COLUMN_SIZE };
    default:
      return { len: e.w, dep: e.h };
  }
}

/** Retângulo ocupado no desenho (já girado). */
export function footprint(e: LayoutElement): { x: number; y: number; w: number; h: number } {
  const { len, dep } = baseSize(e);
  const turned = e.rot === 90 || e.rot === 270;
  return { x: e.x, y: e.y, w: turned ? dep : len, h: turned ? len : dep };
}

/** Quantas posições (endereços × capacidade) o elemento cria. */
export function positionsOf(e: LayoutElement): number {
  if (e.type === 'rack') return e.modules * e.levels * e.perLevel * e.sides;
  if (e.type === 'floor') return e.lanes * e.capacity;
  return 0;
}

/** Endereços que o elemento cria (o mesmo formato do banco), para mostrar a faixa no painel. */
export function addressRange(e: LayoutElement): { first: string; last: string; count: number } | null {
  const p2 = (n: number) => String(n).padStart(2, '0');
  if (e.type === 'rack') {
    const side = e.sides === 2 ? ['A', 'B'] : [''];
    return {
      first: `R${p2(e.street)}-01${side[0]}-1-1`,
      last: `R${p2(e.street)}-${p2(e.modules)}${side[side.length - 1]}-${e.levels}-${e.perLevel}`,
      count: e.modules * e.levels * e.perLevel * e.sides,
    };
  }
  if (e.type === 'floor') return { first: `${e.prefix}01`, last: `${e.prefix}${p2(e.lanes)}`, count: e.lanes };
  return null;
}

/** Comprimento de um fluxo em metros. */
export const flowLength = (f: LayoutFlow) =>
  f.points.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - f.points[i][0], p[1] - f.points[i][1]), 0);

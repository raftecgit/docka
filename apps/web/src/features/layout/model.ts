import {
  RACK,
  baseSize,
  bayWidth,
  footprint,
  type FloorPurpose,
  type FlowKind,
  type LayoutElement,
  type LayoutElementType,
  type LayoutFlow,
  type ZoneKind,
} from '@docka/shared';

/** O documento que a tela edita (o que vai para o banco ao salvar). */
export interface LayoutDoc {
  width: number;
  depth: number;
  height: number;
  elements: LayoutElement[];
  flows: LayoutFlow[];
}

export const SNAP = 0.5;
export const snap = (v: number, step = SNAP) => Math.round(v / step) * step;
export const uid = (p: string) => `${p}${Math.random().toString(36).slice(2, 8)}`;

/** Cores por finalidade (no 2D com transparência, no 3D no piso). */
export const FLOOR_COLOR: Record<FloorPurpose, string> = {
  storage: '#9aa5b1',
  receiving: '#4caf72',
  shipping: '#e08a3c',
  quarantine: '#c9a227',
  returns: '#8f6fd1',
  picking: '#3aa6a0',
  staging: '#6c8fb3',
};
export const ZONE_COLOR: Record<ZoneKind, string> = { aisle: '#c4cad1', office: '#d8dde3', charging: '#d9c7a3', other: '#cfd5dc' };
export const FLOW_COLOR: Record<FlowKind, string> = {
  receiving: '#2e9e5b',
  putaway: '#1f6fd0',
  replenishment: '#0f8a8a',
  picking: '#16a3b8',
  shipping: '#e0662a',
  returns: '#7c4dcc',
};
export const RACK_COLOR = '#2f7fd8';
export const BEAM_COLOR = '#e8792b';
export const DOCK_COLOR = '#2b3440';

/**
 * Ponto local do elemento (u = ao longo do comprimento, v = na profundidade) → ponto na planta.
 * O giro é no sentido horário e o retângulo girado fica com o canto superior esquerdo em (x, y).
 */
export function toPlan(e: LayoutElement, u: number, v: number): [number, number] {
  const { len, dep } = baseSize(e);
  switch (e.rot) {
    case 90:
      return [e.x + dep - v, e.y + u];
    case 180:
      return [e.x + len - u, e.y + dep - v];
    case 270:
      return [e.x + v, e.y + len - u];
    default:
      return [e.x + u, e.y + v];
  }
}

/** Centro (u, v) de uma posição de palete na prateleira. */
export function rackSlot(e: Extract<LayoutElement, { type: 'rack' }>, module: number, pos: number, side: 'A' | 'B' | null) {
  const bay = bayWidth(e.perLevel);
  const u = (module - 1) * bay + RACK.bayExtra / 2 + (pos - 0.5) * RACK.bayPerPallet;
  const v = side === 'B' ? RACK.depth + RACK.flue + RACK.depth / 2 : RACK.depth / 2;
  return { u, v };
}

/** Elemento novo, colocado no ponto indicado (centro da tela). */
export function newElement(type: LayoutElementType, at: [number, number], doc: LayoutDoc, extra: Partial<LayoutElement> = {}): LayoutElement {
  const e = makeElement(type, at, doc, extra);
  // prefixo e código de doca nunca repetem: REC- vira REC2-, DOCA-03 vira DOCA-04…
  if (e.type === 'floor') {
    const used = new Set(doc.elements.filter((x) => x.type === 'floor').map((x) => (x as { prefix: string }).prefix));
    const base = e.prefix.replace(/-$/, '');
    for (let i = 2; used.has(e.prefix); i++) e.prefix = `${base}${i}-`;
  }
  if (e.type === 'dock') {
    const used = new Set(doc.elements.filter((x) => x.type === 'dock').map((x) => (x as { code: string }).code));
    for (let i = 1; used.has(e.code); i++) e.code = `DOCA-${String(i).padStart(2, '0')}`;
  }
  return placeFree(e, doc);
}

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Procura, a partir do ponto pedido, o lugar livre mais próximo dentro do prédio (passo de 1 m). */
export function placeFree(e: LayoutElement, doc: LayoutDoc): LayoutElement {
  const f = footprint(e);
  const others = doc.elements.filter((o) => o.type !== 'zone' || o.kind !== 'other').map((o) => ({ ...footprint(o), x: o.x, y: o.y }));
  // porta-paletes precisa de corredor para a empilhadeira em volta; o resto, só não encostar
  const m = e.type === 'rack' ? 1.5 : 0.5;
  const fits = (x: number, y: number) =>
    x >= 0 && y >= 0 && x + f.w <= doc.width && y + f.h <= doc.depth && !others.some((o) => overlaps({ x, y, w: f.w, h: f.h }, { x: o.x - m, y: o.y - m, w: o.w + 2 * m, h: o.h + 2 * m }));
  const cx = Math.min(Math.max(0, e.x), Math.max(0, doc.width - f.w));
  const cy = Math.min(Math.max(0, e.y), Math.max(0, doc.depth - f.h));
  const maxR = Math.ceil(Math.max(doc.width, doc.depth));
  for (let r = 0; r <= maxR; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (const dy of r === 0 ? [0] : Math.abs(dx) === r ? Array.from({ length: 2 * r + 1 }, (_, i) => i - r) : [-r, r]) {
        const x = snap(cx + dx);
        const y = snap(cy + dy);
        if (fits(x, y)) return { ...e, x, y } as LayoutElement;
      }
    }
  }
  return { ...e, x: snap(cx), y: snap(cy) } as LayoutElement;
}

function makeElement(type: LayoutElementType, at: [number, number], doc: LayoutDoc, extra: Partial<LayoutElement> = {}): LayoutElement {
  const x = snap(at[0]);
  const y = snap(at[1]);
  const nextStreet = Math.max(0, ...doc.elements.filter((e) => e.type === 'rack').map((e) => (e as { street: number }).street)) + 1;
  const floors = doc.elements.filter((e) => e.type === 'floor').length + 1;
  const docks = doc.elements.filter((e) => e.type === 'dock').length + 1;
  switch (type) {
    case 'rack':
      return { id: uid('r'), type, x, y, rot: 0, street: nextStreet, modules: 8, levels: 5, perLevel: 2, sides: 2, ...extra } as LayoutElement;
    case 'floor':
      return {
        id: uid('f'),
        type,
        x,
        y,
        rot: 0,
        w: 10,
        h: 8,
        prefix: `AREA${String(floors).padStart(2, '0')}-`,
        lanes: 4,
        capacity: 10,
        stack: 2,
        purpose: 'storage',
        ...extra,
      } as LayoutElement;
    case 'dock':
      return {
        id: uid('d'),
        type,
        x,
        y,
        rot: 90,
        code: `DOCA-${String(docks).padStart(2, '0')}`,
        short: `D${docks}`,
        direction: 'in',
        dockKind: 'truck',
        label: `Doca ${docks}`,
        ...extra,
      } as LayoutElement;
    case 'zone':
      return { id: uid('z'), type, x, y, rot: 0, w: 8, h: 6, kind: 'other', ...extra } as LayoutElement;
    case 'column':
      return { id: uid('c'), type, x, y, rot: 0, ...extra } as LayoutElement;
    case 'safety':
      return { id: uid('s'), type, x, y, rot: 0, w: 4, h: 1.5, ...extra } as LayoutElement;
  }
}

/** Cópia ao lado (sem repetir rua, prefixo nem código de doca). */
export function duplicate(e: LayoutElement, doc: LayoutDoc): LayoutElement {
  const f = footprint(e);
  const copy = { ...e, id: uid(e.id.slice(0, 1)), x: snap(e.x), y: snap(e.y + f.h + 1) } as LayoutElement;
  if (copy.type === 'rack') copy.street = Math.max(...doc.elements.filter((x) => x.type === 'rack').map((x) => (x as { street: number }).street)) + 1;
  if (copy.type === 'floor') {
    let n = 2;
    while (doc.elements.some((x) => x.type === 'floor' && x.prefix === `${(e as { prefix: string }).prefix.replace(/-$/, '')}${n}-`)) n++;
    copy.prefix = `${(e as { prefix: string }).prefix.replace(/-$/, '')}${n}-`;
  }
  if (copy.type === 'dock') {
    let n = doc.elements.filter((x) => x.type === 'dock').length + 1;
    while (doc.elements.some((x) => x.type === 'dock' && x.code === `DOCA-${String(n).padStart(2, '0')}`)) n++;
    copy.code = `DOCA-${String(n).padStart(2, '0')}`;
    copy.short = `D${n}`;
    copy.label = `Doca ${n}`;
  }
  return copy;
}

/** Nome curto que aparece no desenho. */
export function shortLabel(e: LayoutElement): string {
  switch (e.type) {
    case 'rack':
      return `R${String(e.street).padStart(2, '0')}`;
    case 'dock':
      return e.short || e.code;
    default:
      return e.label ?? '';
  }
}

export const isResizable = (e: LayoutElement) => e.type === 'floor' || e.type === 'zone' || e.type === 'safety' || e.type === 'rack';

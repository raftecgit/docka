'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  DOCK_DIRECTIONS,
  FLOOR_PURPOSES,
  FLOW_KINDS,
  ZONE_KINDS,
  addressRange,
  baseSize,
  bayWidth,
  flowLength,
  footprint,
  positionsOf,
  type FlowKind,
  type LayoutElement,
  type LayoutElementType,
  type LayoutFlow,
} from '@docka/shared';
import {
  BEAM_COLOR,
  DOCK_COLOR,
  FLOOR_COLOR,
  FLOW_COLOR,
  RACK_COLOR,
  ZONE_COLOR,
  duplicate,
  isResizable,
  newElement,
  shortLabel,
  snap,
  toPlan,
  uid,
  type LayoutDoc,
} from './model';

type Drag =
  | { kind: 'move'; start: [number, number]; orig: Map<string, [number, number]> }
  | { kind: 'resize'; id: string; handle: string; orig: { x: number; y: number; w: number; h: number } }
  | { kind: 'pan'; start: [number, number]; ox: number; oy: number }
  | { kind: 'point'; flow: string; index: number };

interface View {
  s: number;
  ox: number;
  oy: number;
}

/** Itens da biblioteca: tipo do elemento e os valores iniciais. */
const LIBRARY: { group: string; items: { key: string; type: LayoutElementType; extra?: Record<string, unknown> }[] }[] = [
  {
    group: 'structures',
    items: [
      { key: 'rack', type: 'rack' },
      { key: 'block', type: 'floor', extra: { purpose: 'storage', label: 'Blocado', stack: 3, capacity: 24, lanes: 6 } },
    ],
  },
  {
    group: 'docks',
    items: [
      { key: 'dockIn', type: 'dock', extra: { direction: 'in' } },
      { key: 'dockOut', type: 'dock', extra: { direction: 'out' } },
      { key: 'aisle', type: 'zone', extra: { kind: 'aisle', w: 3.5, h: 20, label: 'Corredor' } },
      { key: 'safety', type: 'safety', extra: { label: 'Faixa de segurança' } },
      { key: 'column', type: 'column' },
    ],
  },
  {
    group: 'zones',
    items: [
      { key: 'receiving', type: 'floor', extra: { purpose: 'receiving', label: 'Recebimento', prefix: 'REC-', stack: 1 } },
      { key: 'shipping', type: 'floor', extra: { purpose: 'shipping', label: 'Expedição', prefix: 'EXP-', stack: 1 } },
      { key: 'picking', type: 'floor', extra: { purpose: 'picking', label: 'Picking', prefix: 'PCK-', stack: 1 } },
      { key: 'quarantine', type: 'floor', extra: { purpose: 'quarantine', label: 'Quarentena', prefix: 'QUA-', lanes: 2 } },
      { key: 'returns', type: 'floor', extra: { purpose: 'returns', label: 'Devolução', prefix: 'DEV-', lanes: 2 } },
      { key: 'office', type: 'zone', extra: { kind: 'office', label: 'Administrativo' } },
      { key: 'charging', type: 'zone', extra: { kind: 'charging', label: 'Recarga' } },
    ],
  },
];

/** Ponto de partida para um item novo: centralizado no ponto pedido. */
const makeProbe = (type: LayoutElementType, c: [number, number], doc: LayoutDoc, extra?: Record<string, unknown>): [number, number] => {
  const f = footprint(newElement(type, [0, 0], { ...doc, elements: [] }, extra as Partial<LayoutElement>));
  return [c[0] - f.w / 2, c[1] - f.h / 2];
};

/** Número com uma casa decimal no formato do idioma (12,5 / 12.5). */
const dec = (n: number, locale: string) => n.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export default function Editor2D({
  doc,
  readOnly,
  selected,
  onSelect,
  onChange,
  onView3D,
  docks,
}: {
  doc: LayoutDoc;
  readOnly: boolean;
  selected: string[];
  onSelect: (ids: string[]) => void;
  /** commit = guardar no histórico (desfazer); false durante o arraste. */
  onChange: (doc: LayoutDoc, commit: boolean) => void;
  onView3D: (id: string) => void;
  docks: { code: string; name: string }[];
}) {
  const t = useTranslations('layout');
  const locale = useLocale();
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ s: 10, ox: 20, oy: 20 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [drawing, setDrawing] = useState<{ kind: FlowKind; points: [number, number][] } | null>(null);
  const [cursor, setCursor] = useState<[number, number] | null>(null);
  const [hiddenFlows, setHiddenFlows] = useState<Set<FlowKind>>(new Set());
  const dragDoc = useRef<LayoutDoc | null>(null);

  const byId = useMemo(() => new Map(doc.elements.map((e) => [e.id, e])), [doc.elements]);
  const sel = selected.length === 1 ? byId.get(selected[0]) ?? null : null;
  const selFlow = selected.length === 1 && selected[0].startsWith('flow:') ? doc.flows.find((f) => `flow:${f.id}` === selected[0]) ?? null : null;

  /* ---------------- vista: enquadrar, zoom, coordenadas ---------------- */

  const fit = useCallback(() => {
    const r = boxRef.current?.getBoundingClientRect();
    if (!r) return;
    // deixa espaço embaixo para a barra de dicas (as docas da parede de baixo ficam visíveis)
    const s = Math.min((r.width - 40) / doc.width, (r.height - 84) / doc.depth);
    setView({ s, ox: (r.width - doc.width * s) / 2, oy: (r.height - 44 - doc.depth * s) / 2 });
  }, [doc.width, doc.depth]);
  useEffect(() => {
    fit();
    const ro = new ResizeObserver(() => fit());
    if (boxRef.current) ro.observe(boxRef.current);
    return () => ro.disconnect();
    // enquadra ao abrir e quando o tamanho do prédio muda
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.width, doc.depth]);

  const toM = useCallback(
    (ev: { clientX: number; clientY: number }): [number, number] => {
      const r = svgRef.current!.getBoundingClientRect();
      return [(ev.clientX - r.left - view.ox) / view.s, (ev.clientY - r.top - view.oy) / view.s];
    },
    [view],
  );

  const onWheel = (ev: React.WheelEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    const px = ev.clientX - r.left;
    const py = ev.clientY - r.top;
    const k = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
    setView((v) => {
      const s = Math.min(120, Math.max(1.5, v.s * k));
      return { s, ox: px - ((px - v.ox) / v.s) * s, oy: py - ((py - v.oy) / v.s) * s };
    });
  };

  /* ---------------- editar ---------------- */

  const update = useCallback(
    (id: string, patch: Partial<LayoutElement>, commit = true) => {
      onChange({ ...doc, elements: doc.elements.map((e) => (e.id === id ? ({ ...e, ...patch } as LayoutElement) : e)) }, commit);
    },
    [doc, onChange],
  );

  const center = (): [number, number] => {
    const r = boxRef.current!.getBoundingClientRect();
    return [(r.width / 2 - view.ox) / view.s, (r.height / 2 - view.oy) / view.s];
  };

  const add = (type: LayoutElementType, extra?: Record<string, unknown>) => {
    const c = center();
    const probe = makeProbe(type, c, doc, extra);
    let e = newElement(type, probe, doc, extra as Partial<LayoutElement>);
    if (type === 'dock' && e.type === 'dock') {
      // doca nasce encostada na parede mais próxima
      const left = e.x;
      const right = doc.width - (e.x + footprint(e).w);
      const top = e.y;
      const bottom = doc.depth - (e.y + footprint(e).h);
      const m = Math.min(left, right, top, bottom);
      if (m === top || m === bottom) e = { ...e, rot: 0 };
      const ff = footprint(e);
      e = { ...e, x: m === left ? 0 : m === right ? doc.width - ff.w : e.x, y: m === top ? 0 : m === bottom ? doc.depth - ff.h : e.y };
    }
    onChange({ ...doc, elements: [...doc.elements, e] }, true);
    onSelect([e.id]);
  };

  const remove = useCallback(() => {
    if (!selected.length) return;
    const ids = new Set(selected);
    onChange(
      { ...doc, elements: doc.elements.filter((e) => !ids.has(e.id)), flows: doc.flows.filter((f) => !ids.has(`flow:${f.id}`)) },
      true,
    );
    onSelect([]);
  }, [doc, selected, onChange, onSelect]);

  const dup = useCallback(() => {
    const copies: LayoutElement[] = [];
    let d = doc;
    for (const id of selected) {
      const e = byId.get(id);
      if (!e) continue;
      const c = duplicate(e, d);
      copies.push(c);
      d = { ...d, elements: [...d.elements, c] };
    }
    if (!copies.length) return;
    onChange(d, true);
    onSelect(copies.map((c) => c.id));
  }, [doc, selected, byId, onChange, onSelect]);

  const rotate = useCallback(() => {
    if (!sel) return;
    const f = footprint(sel);
    const cx = f.x + f.w / 2;
    const cy = f.y + f.h / 2;
    const r = (((sel.rot + 90) % 360) as 0 | 90 | 180 | 270);
    const nf = footprint({ ...sel, rot: r } as LayoutElement);
    update(sel.id, { rot: r, x: snap(cx - nf.w / 2), y: snap(cy - nf.h / 2) } as Partial<LayoutElement>);
  }, [sel, update]);

  const nudge = useCallback(
    (dx: number, dy: number) => {
      const ids = new Set(selected);
      onChange({ ...doc, elements: doc.elements.map((e) => (ids.has(e.id) ? ({ ...e, x: e.x + dx, y: e.y + dy } as LayoutElement) : e)) }, true);
    },
    [doc, selected, onChange],
  );

  const finishFlow = useCallback(() => {
    if (!drawing) return;
    if (drawing.points.length >= 2) {
      const f: LayoutFlow = { id: uid('fl'), kind: drawing.kind, points: drawing.points };
      onChange({ ...doc, flows: [...doc.flows, f] }, true);
      onSelect([`flow:${f.id}`]);
    }
    setDrawing(null);
  }, [drawing, doc, onChange, onSelect]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (ev.key === 'Escape') {
        setDrawing(null);
        onSelect([]);
      }
      if (readOnly) return;
      if (drawing && ev.key === 'Enter') finishFlow();
      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault();
        remove();
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'd') {
        ev.preventDefault();
        dup();
      }
      if (ev.key.toLowerCase() === 'r' && !ev.ctrlKey && !ev.metaKey) rotate();
      const step = ev.shiftKey ? 2 : 0.5;
      if (selected.length && !selected[0].startsWith('flow:')) {
        if (ev.key === 'ArrowLeft') nudge(-step, 0);
        if (ev.key === 'ArrowRight') nudge(step, 0);
        if (ev.key === 'ArrowUp') nudge(0, -step);
        if (ev.key === 'ArrowDown') nudge(0, step);
        if (ev.key.startsWith('Arrow')) ev.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [readOnly, drawing, finishFlow, remove, dup, rotate, nudge, selected, onSelect]);

  /* ---------------- ponteiro ---------------- */

  const onPointerDown = (ev: React.PointerEvent) => {
    const target = ev.target as SVGElement;
    const m = toM(ev);
    if (drawing) {
      setDrawing({ ...drawing, points: [...drawing.points, [snap(m[0]), snap(m[1])]] });
      return;
    }
    const handle = target.dataset.handle;
    const pt = target.dataset.pt;
    const flowId = target.dataset.flow;
    const id = target.closest('[data-id]')?.getAttribute('data-id');
    if (!readOnly && handle && sel) {
      setDrag({ kind: 'resize', id: sel.id, handle, orig: footprint(sel) });
    } else if (!readOnly && pt !== undefined && flowId) {
      setDrag({ kind: 'point', flow: flowId, index: Number(pt) });
    } else if (flowId) {
      onSelect([`flow:${flowId}`]);
    } else if (id) {
      let next = selected;
      if (ev.shiftKey) next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected.filter((x) => !x.startsWith('flow:')), id];
      else if (!selected.includes(id)) next = [id];
      onSelect(next);
      if (!readOnly && !ev.shiftKey) {
        const orig = new Map<string, [number, number]>();
        for (const x of next) {
          const e = byId.get(x);
          if (e) orig.set(x, [e.x, e.y]);
        }
        setDrag({ kind: 'move', start: m, orig });
      }
    } else {
      if (!ev.shiftKey) onSelect([]);
      setDrag({ kind: 'pan', start: [ev.clientX, ev.clientY], ox: view.ox, oy: view.oy });
    }
    (ev.currentTarget as Element).setPointerCapture?.(ev.pointerId);
  };

  const onPointerMove = (ev: React.PointerEvent) => {
    const m = toM(ev);
    setCursor(m);
    if (!drag) return;
    if (drag.kind === 'pan') {
      setView((v) => ({ ...v, ox: drag.ox + ev.clientX - drag.start[0], oy: drag.oy + ev.clientY - drag.start[1] }));
      return;
    }
    let next: LayoutDoc = doc;
    if (drag.kind === 'move') {
      const dx = snap(m[0] - drag.start[0]);
      const dy = snap(m[1] - drag.start[1]);
      next = {
        ...doc,
        elements: doc.elements.map((e) => {
          const o = drag.orig.get(e.id);
          return o ? ({ ...e, x: o[0] + dx, y: o[1] + dy } as LayoutElement) : e;
        }),
      };
    } else if (drag.kind === 'resize') {
      const e = byId.get(drag.id)!;
      const o = drag.orig;
      let { x, y, w, h } = o;
      const mx = snap(m[0]);
      const my = snap(m[1]);
      if (drag.handle.includes('e')) w = Math.max(0.5, mx - o.x);
      if (drag.handle.includes('s')) h = Math.max(0.5, my - o.y);
      if (drag.handle.includes('w')) {
        w = Math.max(0.5, o.x + o.w - mx);
        x = o.x + o.w - w;
      }
      if (drag.handle.includes('n')) {
        h = Math.max(0.5, o.y + o.h - my);
        y = o.y + o.h - h;
      }
      const turned = e.rot === 90 || e.rot === 270;
      let patch: Partial<LayoutElement>;
      if (e.type === 'rack') {
        // prateleira: o comprimento define os módulos
        const len = turned ? h : w;
        const modules = Math.max(1, Math.min(80, Math.round(len / bayWidth(e.perLevel))));
        patch = { modules, x: drag.handle.includes('w') && !turned ? o.x + o.w - modules * bayWidth(e.perLevel) : x, y: drag.handle.includes('n') && turned ? o.y + o.h - modules * bayWidth(e.perLevel) : y } as Partial<LayoutElement>;
      } else patch = { x, y, w: turned ? h : w, h: turned ? w : h } as Partial<LayoutElement>;
      next = { ...doc, elements: doc.elements.map((x2) => (x2.id === e.id ? ({ ...x2, ...patch } as LayoutElement) : x2)) };
    } else if (drag.kind === 'point') {
      next = {
        ...doc,
        flows: doc.flows.map((f) =>
          f.id === drag.flow ? { ...f, points: f.points.map((p, i) => (i === drag.index ? ([snap(m[0]), snap(m[1])] as [number, number]) : p)) } : f,
        ),
      };
    }
    dragDoc.current = next;
    onChange(next, false);
  };

  const onPointerUp = () => {
    if (drag && drag.kind !== 'pan' && dragDoc.current) onChange(dragDoc.current, true);
    dragDoc.current = null;
    setDrag(null);
  };

  /* ---------------- desenho ---------------- */

  const px = 1 / view.s; // 1 pixel em metros
  const fs = Math.max(0.55, 11 * px); // texto legível em qualquer zoom
  const drawEl = (e: LayoutElement) => {
    const f = footprint(e);
    const isSel = selected.includes(e.id);
    const common = { 'data-id': e.id, className: `ly-el${isSel ? ' ly-el--on' : ''}` } as Record<string, string>;
    if (e.type === 'rack') {
      const { len, dep } = baseSize(e);
      const bay = bayWidth(e.perLevel);
      const lines: React.ReactNode[] = [];
      for (let k = 1; k < e.modules; k++) {
        const a = toPlan(e, k * bay, 0);
        const b = toPlan(e, k * bay, dep);
        lines.push(<line key={k} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#ffffff" strokeOpacity={0.55} strokeWidth={px} />);
      }
      if (e.sides === 2) {
        const a = toPlan(e, 0, dep / 2);
        const b = toPlan(e, len, dep / 2);
        lines.push(<line key="mid" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#ffffff" strokeWidth={1.5 * px} />);
      }
      return (
        <g key={e.id} {...common}>
          <rect x={f.x} y={f.y} width={f.w} height={f.h} fill={RACK_COLOR} stroke="#1b5ea8" strokeWidth={px} />
          {lines}
          <Badge x={f.x + f.w / 2} y={f.y + f.h / 2} text={shortLabel(e)} fs={fs} />
        </g>
      );
    }
    if (e.type === 'floor') {
      const { len, dep } = baseSize(e);
      const lanes: React.ReactNode[] = [];
      for (let k = 1; k < e.lanes; k++) {
        const a = toPlan(e, (k * len) / e.lanes, 0);
        const b = toPlan(e, (k * len) / e.lanes, dep);
        lanes.push(<line key={k} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={FLOOR_COLOR[e.purpose]} strokeOpacity={0.6} strokeWidth={px} strokeDasharray={`${4 * px} ${3 * px}`} />);
      }
      return (
        <g key={e.id} {...common}>
          <rect x={f.x} y={f.y} width={f.w} height={f.h} fill={FLOOR_COLOR[e.purpose]} fillOpacity={e.purpose === 'storage' ? 0.35 : 0.22} stroke={FLOOR_COLOR[e.purpose]} strokeWidth={1.5 * px} strokeDasharray={`${6 * px} ${4 * px}`} />
          {e.purpose === 'storage' && <rect x={f.x} y={f.y} width={f.w} height={f.h} fill="url(#ly-hatch)" />}
          {lanes}
          <text x={f.x + f.w / 2} y={f.y + f.h / 2} fontSize={fs} textAnchor="middle" dominantBaseline="middle" className="ly-txt">
            {e.label || e.prefix}
          </text>
          <text x={f.x + f.w / 2} y={f.y + f.h / 2 + fs * 1.3} fontSize={fs * 0.8} textAnchor="middle" dominantBaseline="middle" className="ly-txt ly-txt--sub">
            {e.prefix}01…{String(e.lanes).padStart(2, '0')}
          </text>
        </g>
      );
    }
    if (e.type === 'dock') {
      const dir = e.direction === 'in' ? t('dir.inShort') : e.direction === 'out' ? t('dir.outShort') : t('dir.bothShort');
      return (
        <g key={e.id} {...common}>
          <rect x={f.x} y={f.y} width={f.w} height={f.h} fill={DOCK_COLOR} />
          <rect x={f.x} y={f.y} width={f.w} height={f.h} fill="none" stroke={e.direction === 'out' ? FLOW_COLOR.shipping : e.direction === 'in' ? FLOW_COLOR.receiving : '#9aa5b1'} strokeWidth={2.5 * px} />
          <text x={f.x + f.w / 2} y={f.y + f.h / 2} fontSize={fs * 0.85} textAnchor="middle" dominantBaseline="middle" fill="#fff" fontWeight={700}>
            {shortLabel(e)}
          </text>
          <text
            x={f.x + f.w / 2 + (f.w < f.h ? f.w / 2 + fs * 0.9 : 0)}
            y={f.y + f.h / 2 + (f.w < f.h ? 0 : f.y < doc.depth / 2 ? f.h / 2 + fs * 0.9 : -f.h / 2 - fs * 0.9)}
            fontSize={fs * 0.75}
            textAnchor={f.w < f.h ? 'start' : 'middle'}
            dominantBaseline="middle"
            className="ly-txt ly-txt--sub"
          >
            {dir}
          </text>
        </g>
      );
    }
    if (e.type === 'zone') {
      return (
        <g key={e.id} {...common}>
          <rect x={f.x} y={f.y} width={f.w} height={f.h} fill={ZONE_COLOR[e.kind]} fillOpacity={0.7} stroke="#8a949e" strokeWidth={px} strokeDasharray={e.kind === 'aisle' ? undefined : `${5 * px} ${3 * px}`} />
          <text
            x={f.x + f.w / 2}
            y={f.y + f.h / 2}
            fontSize={fs}
            textAnchor="middle"
            dominantBaseline="middle"
            className="ly-txt"
            transform={f.h > f.w * 2 ? `rotate(-90 ${f.x + f.w / 2} ${f.y + f.h / 2})` : undefined}
          >
            {e.label}
          </text>
        </g>
      );
    }
    if (e.type === 'safety') {
      return (
        <g key={e.id} {...common}>
          <rect x={f.x} y={f.y} width={f.w} height={f.h} fill="url(#ly-safety)" stroke="#d64545" strokeWidth={px} />
        </g>
      );
    }
    return (
      <g key={e.id} {...common}>
        <rect x={f.x} y={f.y} width={f.w} height={f.h} fill="#3b4652" />
      </g>
    );
  };

  const handles = sel && !readOnly && isResizable(sel) && (() => {
    const f = footprint(sel);
    const r = 5 * px;
    const turned = sel.rot === 90 || sel.rot === 270;
    const hs: [string, number, number][] =
      sel.type === 'rack'
        ? turned
          ? [['n', f.x + f.w / 2, f.y], ['s', f.x + f.w / 2, f.y + f.h]]
          : [['w', f.x, f.y + f.h / 2], ['e', f.x + f.w, f.y + f.h / 2]]
        : [['nw', f.x, f.y], ['ne', f.x + f.w, f.y], ['sw', f.x, f.y + f.h], ['se', f.x + f.w, f.y + f.h]];
    return hs.map(([h, x, y]) => (
      <rect key={h} data-handle={h} className={`ly-handle ly-handle--${h}`} x={x - r} y={y - r} width={2 * r} height={2 * r} rx={r * 0.3} />
    ));
  })();

  const flowEls = doc.flows
    .filter((f) => !hiddenFlows.has(f.kind))
    .map((f) => {
      const isSel = selected.includes(`flow:${f.id}`);
      const pts = f.points.map((p) => p.join(',')).join(' ');
      // etiqueta da distância no meio do maior trecho
      let best = 0;
      let mid: [number, number] = f.points[0];
      f.points.slice(1).forEach((p, i) => {
        const q = f.points[i];
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d > best) {
          best = d;
          mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        }
      });
      const c = FLOW_COLOR[f.kind];
      return (
        <g key={f.id} className="ly-flow">
          <polyline points={pts} fill="none" stroke="transparent" strokeWidth={10 * px} data-flow={f.id} />
          <polyline points={pts} fill="none" stroke={c} strokeWidth={(isSel ? 3.5 : 2.5) * px} markerEnd={`url(#ly-arrow-${f.kind})`} pointerEvents="none" />
          <circle cx={f.points[0][0]} cy={f.points[0][1]} r={3.5 * px} fill="#fff" stroke={c} strokeWidth={1.5 * px} pointerEvents="none" />
          <g transform={`translate(${mid[0]} ${mid[1]})`} pointerEvents="none">
            <rect x={-fs * 1.6} y={-fs * 0.7} width={fs * 3.2} height={fs * 1.4} rx={fs * 0.7} fill={c} />
            <text fontSize={fs * 0.8} textAnchor="middle" dominantBaseline="central" fill="#fff" fontWeight={700}>
              {Math.round(flowLength(f))} m
            </text>
          </g>
          {isSel &&
            !readOnly &&
            f.points.map((p, i) => <circle key={i} data-flow={f.id} data-pt={i} className="ly-pt" cx={p[0]} cy={p[1]} r={5 * px} stroke={c} strokeWidth={1.5 * px} />)}
        </g>
      );
    });

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of doc.elements) {
      const k = e.type === 'dock' ? `dock_${e.direction}` : e.type === 'floor' ? `floor_${e.purpose}` : e.type === 'zone' ? `zone_${e.kind}` : e.type;
      c[k] = (c[k] ?? 0) + 1;
    }
    return c;
  }, [doc.elements]);
  const totalPositions = doc.elements.reduce((s, e) => s + positionsOf(e), 0);
  const totalAddresses = doc.elements.reduce((s, e) => s + (addressRange(e)?.count ?? 0), 0);

  return (
    <div className="ly-editor">
      {/* biblioteca e resumo */}
      <aside className="ly-side">
        {!readOnly && (
          <section>
            <h3>{t('library.title')}</h3>
            {LIBRARY.map((g) => (
              <div key={g.group} className="ly-lib">
                <div className="ly-lib__group">{t(`library.${g.group}`)}</div>
                <div className="ly-lib__items">
                  {g.items.map((it) => (
                    <button key={it.key} type="button" className="ly-chip" onClick={() => add(it.type, it.extra)}>
                      <i className={`ly-dot ly-dot--${it.key}`} aria-hidden />
                      {t(`library.items.${it.key}`)}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <p className="muted small">{t('library.hint')}</p>
          </section>
        )}
        <section>
          <h3>{t('summary.title')}</h3>
          <ul className="ly-counts">
            {Object.entries(counts)
              .sort()
              .map(([k, n]) => (
                <li key={k}>
                  <span>{t(`counts.${k}` as never)}</span>
                  <b>{n}</b>
                </li>
              ))}
            <li className="ly-counts__total">
              <span>{t('summary.addresses')}</span>
              <b>{totalAddresses.toLocaleString(locale)}</b>
            </li>
            <li className="ly-counts__total">
              <span>{t('summary.pallets')}</span>
              <b>{totalPositions.toLocaleString(locale)}</b>
            </li>
          </ul>
        </section>
        <section>
          <h3>{t('flows.title')}</h3>
          <ul className="ly-flows">
            {FLOW_KINDS.map((k) => {
              const fl = doc.flows.filter((f) => f.kind === k);
              const total = fl.reduce((s, f) => s + flowLength(f), 0);
              return (
                <li key={k}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!hiddenFlows.has(k)}
                      onChange={() => setHiddenFlows((h) => (h.has(k) ? new Set([...h].filter((x) => x !== k)) : new Set([...h, k])))}
                    />
                    <i className="ly-swatch" style={{ background: FLOW_COLOR[k] }} aria-hidden />
                    {t(`flows.kinds.${k}`)}
                  </label>
                  <span className="muted small">{fl.length ? `${Math.round(total)} m` : '—'}</span>
                  {!readOnly && (
                    <button type="button" className="ly-mini" title={t('flows.draw')} onClick={() => setDrawing({ kind: k, points: [] })}>
                      +
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="muted small">{t('flows.hint')}</p>
        </section>
      </aside>

      {/* planta */}
      <div className={`ly-canvas${drawing ? ' ly-canvas--draw' : ''}${drag?.kind === 'pan' ? ' ly-canvas--pan' : ''}`} ref={boxRef}>
        <svg
          ref={svgRef}
          role="application"
          aria-label={t('canvas')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => setCursor(null)}
          onDoubleClick={() => drawing && finishFlow()}
          onWheel={onWheel}
        >
          <defs>
            <pattern id="ly-grid" width={1} height={1} patternUnits="userSpaceOnUse">
              <path d="M 1 0 L 0 0 0 1" fill="none" stroke="#e3e7ec" strokeWidth={px} />
            </pattern>
            <pattern id="ly-grid5" width={5} height={5} patternUnits="userSpaceOnUse">
              <path d="M 5 0 L 0 0 0 5" fill="none" stroke="#cdd4dc" strokeWidth={px} />
            </pattern>
            <pattern id="ly-hatch" width={1} height={1} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1={0} y1={0} x2={0} y2={1} stroke="#6b7682" strokeWidth={0.08} strokeOpacity={0.5} />
            </pattern>
            <pattern id="ly-safety" width={0.8} height={0.8} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width={0.8} height={0.8} fill="#fff" />
              <rect width={0.4} height={0.8} fill="#e05252" />
            </pattern>
            {FLOW_KINDS.map((k) => (
              <marker key={k} id={`ly-arrow-${k}`} viewBox="0 0 10 10" refX={7} refY={5} markerWidth={5} markerHeight={5} orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill={FLOW_COLOR[k]} />
              </marker>
            ))}
          </defs>
          <g transform={`translate(${view.ox} ${view.oy}) scale(${view.s})`}>
            <rect x={0} y={0} width={doc.width} height={doc.depth} fill="#fbfcfd" />
            {view.s > 6 && <rect x={0} y={0} width={doc.width} height={doc.depth} fill="url(#ly-grid)" />}
            <rect x={0} y={0} width={doc.width} height={doc.depth} fill="url(#ly-grid5)" />
            <rect x={0} y={0} width={doc.width} height={doc.depth} fill="none" stroke="#3b4652" strokeWidth={3 * px} />
            {/* zonas e áreas de chão por baixo; prateleiras, docas e colunas por cima */}
            {doc.elements.filter((e) => e.type === 'zone' || e.type === 'floor' || e.type === 'safety').map(drawEl)}
            {doc.elements.filter((e) => e.type === 'rack' || e.type === 'dock' || e.type === 'column').map(drawEl)}
            {flowEls}
            {selected.map((id) => {
              const e = byId.get(id);
              if (!e) return null;
              const f = footprint(e);
              return <rect key={`s-${id}`} x={f.x - 2 * px} y={f.y - 2 * px} width={f.w + 4 * px} height={f.h + 4 * px} className="ly-selbox" strokeWidth={2 * px} strokeDasharray={`${5 * px} ${3 * px}`} />;
            })}
            {handles}
            {drawing && drawing.points.length > 0 && (
              <polyline
                points={[...drawing.points, ...(cursor ? [[snap(cursor[0]), snap(cursor[1])]] : [])].map((p) => p.join(',')).join(' ')}
                fill="none"
                stroke={FLOW_COLOR[drawing.kind]}
                strokeWidth={2.5 * px}
                strokeDasharray={`${6 * px} ${4 * px}`}
                pointerEvents="none"
              />
            )}
          </g>
        </svg>
        <div className="ly-canvas__bar">
          {drawing ? (
            <span className="ly-drawing">
              {t('flows.drawing', { kind: t(`flows.kinds.${drawing.kind}`) })}
              <button type="button" className="btn btn-small" onClick={finishFlow} disabled={drawing.points.length < 2}>
                {t('flows.finish')}
              </button>
              <button type="button" className="btn btn-small btn-ghost" onClick={() => setDrawing(null)}>
                ✕
              </button>
            </span>
          ) : (
            <span className="muted small">{readOnly ? t('readOnly') : t('canvasHint')}</span>
          )}
          <span className="ly-canvas__pos muted small">{cursor ? `${dec(cursor[0], locale)} × ${dec(cursor[1], locale)} m` : ''}</span>
          <button type="button" className="btn btn-small" onClick={fit}>
            ⤢ {t('fit')}
          </button>
        </div>
      </div>

      {/* propriedades */}
      <aside className="ly-props">
        {sel ? (
          <Props el={sel} readOnly={readOnly} docks={docks} update={update} onRotate={rotate} onDup={dup} onRemove={remove} onView3D={() => onView3D(sel.id)} />
        ) : selFlow ? (
          <section>
            <h3>{t(`flows.kinds.${selFlow.kind}`)}</h3>
            <dl className="facts">
              <dt>{t('flows.length')}</dt>
              <dd>{dec(flowLength(selFlow), locale)} m</dd>
              <dt>{t('flows.points')}</dt>
              <dd>{selFlow.points.length}</dd>
            </dl>
            {!readOnly && (
              <>
                <label className="field">
                  <span>{t('flows.kind')}</span>
                  <select
                    className="input"
                    value={selFlow.kind}
                    onChange={(ev) => onChange({ ...doc, flows: doc.flows.map((f) => (f.id === selFlow.id ? { ...f, kind: ev.target.value as FlowKind } : f)) }, true)}
                  >
                    {FLOW_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {t(`flows.kinds.${k}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="muted small">{t('flows.editHint')}</p>
                <button type="button" className="btn btn-small" onClick={remove}>
                  🗑 {t('actions.delete')}
                </button>
              </>
            )}
          </section>
        ) : selected.length > 1 ? (
          <section>
            <h3>{t('multi', { n: selected.length })}</h3>
            {!readOnly && (
              <div className="ly-actions">
                <button type="button" className="btn btn-small" onClick={dup}>
                  ⧉ {t('actions.duplicate')}
                </button>
                <button type="button" className="btn btn-small" onClick={remove}>
                  🗑 {t('actions.delete')}
                </button>
              </div>
            )}
            <p className="muted small">{t('moveHint')}</p>
          </section>
        ) : (
          <section>
            <h3>{t('building.title')}</h3>
            <div className="ly-grid2">
              <Num label={t('building.width')} value={doc.width} min={5} max={1000} step={0.5} disabled={readOnly} onChange={(v) => onChange({ ...doc, width: v }, true)} />
              <Num label={t('building.depth')} value={doc.depth} min={5} max={1000} step={0.5} disabled={readOnly} onChange={(v) => onChange({ ...doc, depth: v }, true)} />
              <Num label={t('building.height')} value={doc.height} min={3} max={60} step={0.5} disabled={readOnly} onChange={(v) => onChange({ ...doc, height: v }, true)} />
              <div className="field">
                <span>{t('building.area')}</span>
                <b>{Math.round(doc.width * doc.depth).toLocaleString(locale)} m²</b>
              </div>
            </div>
            <p className="muted small">{t('building.hint')}</p>
          </section>
        )}
      </aside>
    </div>
  );
}

function Badge({ x, y, text, fs }: { x: number; y: number; text: string; fs: number }) {
  const w = fs * (text.length * 0.62 + 0.9);
  return (
    <g transform={`translate(${x} ${y})`} pointerEvents="none">
      <rect x={-w / 2} y={-fs * 0.7} width={w} height={fs * 1.4} rx={fs * 0.25} fill="#123b6d" />
      <text fontSize={fs * 0.85} textAnchor="middle" dominantBaseline="central" fill="#fff" fontWeight={700} fontFamily="ui-monospace, Menlo, monospace">
        {text}
      </text>
    </g>
  );
}

function Num({
  label,
  value,
  min,
  max,
  step = 1,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const [txt, setTxt] = useState(String(value));
  useEffect(() => setTxt(String(value)), [value]);
  const commit = () => {
    const v = Number(txt.replace(',', '.'));
    if (Number.isFinite(v)) {
      const c = Math.min(max, Math.max(min, step >= 1 ? Math.round(v) : Math.round(v / step) * step));
      if (c !== value) onChange(c);
      setTxt(String(c));
    } else setTxt(String(value));
  };
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className="input"
        inputMode="decimal"
        value={txt}
        disabled={disabled}
        onChange={(e) => setTxt(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </label>
  );
}

function Props({
  el,
  readOnly,
  docks,
  update,
  onRotate,
  onDup,
  onRemove,
  onView3D,
}: {
  el: LayoutElement;
  readOnly: boolean;
  docks: { code: string; name: string }[];
  update: (id: string, patch: Partial<LayoutElement>) => void;
  onRotate: () => void;
  onDup: () => void;
  onRemove: () => void;
  onView3D: () => void;
}) {
  const t = useTranslations('layout');
  const locale = useLocale();
  const set = (patch: Record<string, unknown>) => update(el.id, patch as Partial<LayoutElement>);
  const range = addressRange(el);
  const f = footprint(el);
  const title =
    el.type === 'floor' ? t(`purposes.${el.purpose}`) : el.type === 'zone' ? t(`zoneKinds.${el.kind}`) : el.type === 'dock' ? t(`dir.${el.direction}`) : t(`types.${el.type}`);
  return (
    <section>
      <div className="ly-props__head">
        <span className="ly-props__type">{title}</span>
        <h3>{el.type === 'rack' ? t('rack.title', { n: String(el.street).padStart(2, '0') }) : el.type === 'dock' ? el.code : el.label || title}</h3>
      </div>
      <fieldset className="ly-grid2" disabled={readOnly}>
        {el.type === 'rack' && (
          <>
            <Num label={t('rack.street')} value={el.street} min={1} max={99} onChange={(v) => set({ street: v })} />
            <Num label={t('rack.modules')} value={el.modules} min={1} max={80} onChange={(v) => set({ modules: v })} />
            <Num label={t('rack.levels')} value={el.levels} min={1} max={12} onChange={(v) => set({ levels: v })} />
            <Num label={t('rack.perLevel')} value={el.perLevel} min={1} max={4} onChange={(v) => set({ perLevel: v })} />
            <label className="field ly-span2">
              <span>{t('rack.sides')}</span>
              <select className="input" value={el.sides} onChange={(ev) => set({ sides: Number(ev.target.value) })}>
                <option value={1}>{t('rack.single')}</option>
                <option value={2}>{t('rack.double')}</option>
              </select>
            </label>
          </>
        )}
        {el.type === 'floor' && (
          <>
            <label className="field ly-span2">
              <span>{t('floor.label')}</span>
              <input className="input" value={el.label ?? ''} maxLength={60} onChange={(ev) => set({ label: ev.target.value })} />
            </label>
            <label className="field">
              <span>{t('floor.purpose')}</span>
              <select className="input" value={el.purpose} onChange={(ev) => set({ purpose: ev.target.value })}>
                {FLOOR_PURPOSES.map((p) => (
                  <option key={p} value={p}>
                    {t(`purposes.${p}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('floor.prefix')}</span>
              <input
                className="input"
                value={el.prefix}
                maxLength={12}
                onChange={(ev) => set({ prefix: ev.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'A-' })}
              />
            </label>
            <Num label={t('floor.lanes')} value={el.lanes} min={1} max={60} onChange={(v) => set({ lanes: v })} />
            <Num label={t('floor.capacity')} value={el.capacity} min={1} max={999} onChange={(v) => set({ capacity: v })} />
            <Num label={t('floor.stack')} value={el.stack} min={1} max={6} onChange={(v) => set({ stack: v })} />
          </>
        )}
        {el.type === 'dock' && (
          <>
            <label className="field ly-span2">
              <span>{t('dock.code')}</span>
              <input className="input" list="ly-docks" value={el.code} maxLength={16} onChange={(ev) => set({ code: ev.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '') })} />
              <datalist id="ly-docks">
                {docks.map((d) => (
                  <option key={d.code} value={d.code}>
                    {d.name}
                  </option>
                ))}
              </datalist>
              <small className="muted">{t('dock.codeHint')}</small>
            </label>
            <label className="field ly-span2">
              <span>{t('dock.label')}</span>
              <input className="input" value={el.label ?? ''} maxLength={60} onChange={(ev) => set({ label: ev.target.value })} />
            </label>
            <label className="field">
              <span>{t('dock.direction')}</span>
              <select className="input" value={el.direction} onChange={(ev) => set({ direction: ev.target.value })}>
                {DOCK_DIRECTIONS.map((d) => (
                  <option key={d} value={d}>
                    {t(`dir.${d}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('dock.kind')}</span>
              <select className="input" value={el.dockKind} onChange={(ev) => set({ dockKind: ev.target.value })}>
                <option value="truck">{t('dock.truck')}</option>
                <option value="container">{t('dock.container')}</option>
              </select>
            </label>
            <label className="field">
              <span>{t('dock.short')}</span>
              <input className="input" value={el.short ?? ''} maxLength={8} onChange={(ev) => set({ short: ev.target.value })} />
            </label>
          </>
        )}
        {(el.type === 'zone' || el.type === 'safety') && (
          <label className="field ly-span2">
            <span>{t('floor.label')}</span>
            <input className="input" value={el.label ?? ''} maxLength={60} onChange={(ev) => set({ label: ev.target.value })} />
          </label>
        )}
        {el.type === 'zone' && (
          <label className="field ly-span2">
            <span>{t('zone.kind')}</span>
            <select className="input" value={el.kind} onChange={(ev) => set({ kind: ev.target.value })}>
              {ZONE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`zoneKinds.${k}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        {(el.type === 'floor' || el.type === 'zone' || el.type === 'safety') && (
          <>
            <Num label={t('size.length')} value={el.w} min={0.5} max={1000} step={0.5} onChange={(v) => set({ w: v })} />
            <Num label={t('size.depth')} value={el.h} min={0.5} max={1000} step={0.5} onChange={(v) => set({ h: v })} />
          </>
        )}
        <Num label="X (m)" value={el.x} min={-1} max={1000} step={0.5} onChange={(v) => set({ x: v })} />
        <Num label="Y (m)" value={el.y} min={-1} max={1000} step={0.5} onChange={(v) => set({ y: v })} />
      </fieldset>
      <dl className="facts ly-facts">
        <dt>{t('size.footprint')}</dt>
        <dd>
          {dec(f.w, locale)} × {dec(f.h, locale)} m
        </dd>
        <dt>{t('size.rotation')}</dt>
        <dd>{el.rot}°</dd>
        {range && (
          <>
            <dt>{t('addresses')}</dt>
            <dd>
              <span className="mono">{range.first}</span> … <span className="mono">{range.last}</span>
              <div className="muted small">{t('addressCount', { n: range.count, pallets: positionsOf(el) })}</div>
            </dd>
          </>
        )}
      </dl>
      {!readOnly && (
        <div className="ly-actions">
          <button type="button" className="btn btn-small" onClick={onRotate}>
            ⟳ {t('actions.rotate')}
          </button>
          <button type="button" className="btn btn-small" onClick={onDup}>
            ⧉ {t('actions.duplicate')}
          </button>
          <button type="button" className="btn btn-small" onClick={onRemove}>
            🗑 {t('actions.delete')}
          </button>
        </div>
      )}
      <p className="muted small">{readOnly ? '' : t('moveHint')}</p>
      <button type="button" className="btn btn-primary btn-block" onClick={onView3D}>
        {t('actions.view3d')}
      </button>
    </section>
  );
}

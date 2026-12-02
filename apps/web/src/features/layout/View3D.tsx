'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  RACK,
  baseSize,
  bayWidth,
  flowLength,
  footprint,
  rackHeight,
  type LayoutElement,
  type LayoutOccupancy,
  type OccupiedPosition,
} from '@docka/shared';
import { BEAM_COLOR, DOCK_COLOR, FLOOR_COLOR, FLOW_COLOR, RACK_COLOR, ZONE_COLOR, rackSlot, toPlan, type LayoutDoc } from './model';

export type ColorMode = 'real' | 'client' | 'status';

/** Paleta categórica (mesma ordem sempre: a cor acompanha o cliente, não a posição na lista). */
const CLIENT_COLORS = ['#257de0', '#f47230', '#2e9e5b', '#8f6fd1', '#d6a40b', '#0f8a8a', '#d64585', '#6b7a8f', '#9c6b3f', '#3fa7d6'];
const BOX_TONES = ['#c98c4b', '#d39a58', '#bf8040', '#d8a466', '#c48a50'];

interface Picked {
  pos: OccupiedPosition;
  x: number;
  y: number;
}

/** Rótulo sempre de frente para a câmera (sprite com texto desenhado num canvas). */
function label(text: string, sub: string | null, opts: { bg?: string; fg?: string; scale?: number } = {}): THREE.Sprite {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const f1 = 44;
  const f2 = 28;
  ctx.font = `700 ${f1}px system-ui, sans-serif`;
  const w1 = ctx.measureText(text).width;
  ctx.font = `600 ${f2}px system-ui, sans-serif`;
  const w2 = sub ? ctx.measureText(sub).width : 0;
  c.width = Math.ceil(Math.max(w1, w2) + 36);
  c.height = sub ? 104 : 66;
  ctx.fillStyle = opts.bg ?? '#123b6d';
  ctx.beginPath();
  ctx.roundRect(2, 2, c.width - 4, c.height - 4, 10);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.85)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = opts.fg ?? '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${f1}px system-ui, sans-serif`;
  ctx.fillText(text, c.width / 2, sub ? 38 : c.height / 2 + 2);
  if (sub) {
    ctx.font = `600 ${f2}px system-ui, sans-serif`;
    ctx.globalAlpha = 0.85;
    ctx.fillText(sub, c.width / 2, 78);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  const k = (opts.scale ?? 1) * 0.022;
  sp.scale.set(c.width * k, c.height * k, 1);
  sp.renderOrder = 10;
  return sp;
}

export default function View3D({
  doc,
  occupancy,
  focusId,
  colorMode,
  showFlows,
  topView,
}: {
  doc: LayoutDoc;
  occupancy: LayoutOccupancy | null;
  focusId: string | null;
  colorMode: ColorMode;
  showFlows: boolean;
  topView: number;
}) {
  const t = useTranslations('layout');
  const box = useRef<HTMLDivElement>(null);
  const three = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    world: THREE.Group;
    pallets: { mesh: THREE.InstancedMesh; positions: OccupiedPosition[] } | null;
    frame: number;
  } | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [glError, setGlError] = useState(false);

  const clients = useMemo(() => {
    const names = new Set<string>();
    for (const p of occupancy?.positions ?? []) for (const l of p.lots) if (l.client) names.add(l.client);
    return [...names].sort();
  }, [occupancy]);

  /* ---------------- cena (uma vez) ---------------- */
  useEffect(() => {
    const el = box.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setGlError(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#eef1f5');
    const camera = new THREE.PerspectiveCamera(42, el.clientWidth / el.clientHeight, 0.5, 2000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.05;
    scene.add(new THREE.HemisphereLight('#ffffff', '#9aa3ad', 1.6));
    const sun = new THREE.DirectionalLight('#ffffff', 1.4);
    sun.position.set(-60, 120, 80);
    scene.add(sun);
    const world = new THREE.Group();
    scene.add(world);
    const state: NonNullable<typeof three.current> = { renderer, scene, camera, controls, world, pallets: null, frame: 0 };
    three.current = state;
    const loop = () => {
      state.frame = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();
    const ro = new ResizeObserver(() => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
      camera.updateProjectionMatrix();
    });
    ro.observe(el);
    // clique num palete: mostra o endereço e os lotes
    const ray = new THREE.Raycaster();
    let down: [number, number] | null = null;
    const onDown = (ev: PointerEvent) => (down = [ev.clientX, ev.clientY]);
    const onUp = (ev: PointerEvent) => {
      if (!down || Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) > 5) return;
      const r = renderer.domElement.getBoundingClientRect();
      const p = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(p, camera);
      const pal = state.pallets;
      if (!pal) return setPicked(null);
      const hit = ray.intersectObject(pal.mesh)[0];
      if (hit && hit.instanceId !== undefined) {
        const pos = (pal.mesh.userData.owner as number[])[hit.instanceId];
        setPicked({ pos: pal.positions[pos], x: ev.clientX - r.left, y: ev.clientY - r.top });
      } else setPicked(null);
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);
    return () => {
      cancelAnimationFrame(state.frame);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => {
          (x as THREE.SpriteMaterial).map?.dispose();
          x.dispose();
        });
      });
      renderer.dispose();
      el.removeChild(renderer.domElement);
      three.current = null;
    };
  }, []);

  /* ---------------- conteúdo (desenho + cargas) ---------------- */
  useEffect(() => {
    const s = three.current;
    if (!s) return;
    const { world } = s;
    // limpa a montagem anterior
    world.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => {
        (x as THREE.SpriteMaterial).map?.dispose();
        x.dispose();
      });
    });
    world.clear();
    s.pallets = null;
    setPicked(null);

    const W = doc.width;
    const D = doc.depth;
    // planta (x, y) em metros → cena (x, z), com o prédio centrado na origem
    const P = (x: number, y: number, h = 0) => new THREE.Vector3(x - W / 2, h, y - D / 2);

    // piso, borda e paredes baixas
    const floor = new THREE.Mesh(new THREE.BoxGeometry(W, 0.2, D), new THREE.MeshLambertMaterial({ color: '#d5dae0' }));
    floor.position.set(0, -0.1, 0);
    world.add(floor);
    const grid = new THREE.GridHelper(Math.max(W, D), Math.round(Math.max(W, D) / 5), '#c3c9d1', '#c3c9d1');
    grid.position.y = 0.01;
    (grid.material as THREE.Material).opacity = 0.45;
    (grid.material as THREE.Material).transparent = true;
    world.add(grid);
    const wallMat = new THREE.MeshLambertMaterial({ color: '#b9c0c8', transparent: true, opacity: 0.55 });
    const wallH = Math.min(3, doc.height);
    for (const [w, d, x, z] of [
      [W + 0.4, 0.3, 0, -D / 2 - 0.15],
      [W + 0.4, 0.3, 0, D / 2 + 0.15],
      [0.3, D, -W / 2 - 0.15, 0],
      [0.3, D, W / 2 + 0.15, 0],
    ] as const) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), wallMat);
      m.position.set(x, wallH / 2, z);
      world.add(m);
    }

    const flat = (e: LayoutElement, color: string, opacity: number, y = 0.02) => {
      const f = footprint(e);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(f.w, f.h), new THREE.MeshLambertMaterial({ color, transparent: true, opacity, depthWrite: false }));
      m.rotation.x = -Math.PI / 2;
      m.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, y));
      world.add(m);
      return f;
    };

    // estrutura das prateleiras: montantes e longarinas em instâncias
    const racks = doc.elements.filter((e): e is Extract<LayoutElement, { type: 'rack' }> => e.type === 'rack');
    const postGeo = new THREE.BoxGeometry(0.09, 1, 0.09);
    const beamGeo = new THREE.BoxGeometry(1, 0.1, 0.06);
    let posts = 0;
    let beams = 0;
    for (const r of racks) {
      posts += (r.modules + 1) * 2 * r.sides;
      beams += r.modules * r.levels * 2 * r.sides;
    }
    const postMesh = new THREE.InstancedMesh(postGeo, new THREE.MeshLambertMaterial({ color: RACK_COLOR }), Math.max(1, posts));
    const beamMesh = new THREE.InstancedMesh(beamGeo, new THREE.MeshLambertMaterial({ color: BEAM_COLOR }), Math.max(1, beams));
    const mtx = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    let pi = 0;
    let bi = 0;
    const yAxis = new THREE.Vector3(0, 1, 0);
    for (const r of racks) {
      const bay = bayWidth(r.perLevel);
      const h = rackHeight(r.levels);
      const turned = r.rot === 90 || r.rot === 270;
      q.setFromAxisAngle(yAxis, turned ? Math.PI / 2 : 0);
      for (let side = 0; side < r.sides; side++) {
        const v0 = side * (RACK.depth + RACK.flue);
        for (let k = 0; k <= r.modules; k++) {
          for (const v of [v0 + 0.05, v0 + RACK.depth - 0.05]) {
            const [x, y] = toPlan(r, k * bay, v);
            mtx.compose(P(x, y, h / 2), new THREE.Quaternion(), sc.set(1, h, 1));
            postMesh.setMatrixAt(pi++, mtx);
          }
        }
        for (let k = 0; k < r.modules; k++) {
          for (let l = 0; l < r.levels; l++) {
            for (const v of [v0 + 0.05, v0 + RACK.depth - 0.05]) {
              const [x, y] = toPlan(r, k * bay + bay / 2, v);
              mtx.compose(P(x, y, l * RACK.levelHeight + 0.12), q, sc.set(bay, 1, 1));
              beamMesh.setMatrixAt(bi++, mtx);
            }
          }
        }
      }
      // rótulo da rua
      const f = footprint(r);
      const sp = label(`RUA ${String(r.street).padStart(2, '0')}`, `01–${String(r.modules).padStart(2, '0')} · ${r.levels} ${t('3d.levelsShort')}`);
      sp.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, h + 1.6));
      world.add(sp);
    }
    postMesh.count = pi;
    beamMesh.count = bi;
    world.add(postMesh, beamMesh);

    // áreas de chão, zonas, faixas, colunas e docas
    for (const e of doc.elements) {
      if (e.type === 'floor') {
        const f = flat(e, FLOOR_COLOR[e.purpose], e.purpose === 'storage' ? 0.35 : 0.45);
        const sp = label(e.label || e.prefix, `${e.prefix}01…${String(e.lanes).padStart(2, '0')}`, { bg: 'rgba(255,255,255,.92)', fg: '#1d2733', scale: 0.8 });
        sp.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, e.purpose === 'storage' ? e.stack * 1.3 + 1.2 : 1.2));
        world.add(sp);
      } else if (e.type === 'zone') {
        const f = flat(e, ZONE_COLOR[e.kind], e.kind === 'aisle' ? 0.5 : 0.8);
        if (e.kind === 'office' || e.kind === 'charging') {
          const m = new THREE.Mesh(new THREE.BoxGeometry(f.w, 2.6, f.h), new THREE.MeshLambertMaterial({ color: e.kind === 'office' ? '#e4e8ec' : '#e8dcc4', transparent: true, opacity: 0.85 }));
          m.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, 1.3));
          world.add(m);
        }
        if (e.label) {
          const sp = label(e.label, null, { bg: 'rgba(255,255,255,.9)', fg: '#1d2733', scale: 0.7 });
          sp.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, e.kind === 'office' || e.kind === 'charging' ? 3.4 : 0.9));
          world.add(sp);
        }
      } else if (e.type === 'safety') {
        flat(e, '#e05252', 0.7, 0.03);
      } else if (e.type === 'column') {
        const f = footprint(e);
        const m = new THREE.Mesh(new THREE.BoxGeometry(f.w, doc.height, f.h), new THREE.MeshLambertMaterial({ color: '#4a5563' }));
        m.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, doc.height / 2));
        world.add(m);
      } else if (e.type === 'dock') {
        const f = footprint(e);
        const door = new THREE.Mesh(new THREE.BoxGeometry(f.w, 3.4, f.h), new THREE.MeshLambertMaterial({ color: DOCK_COLOR }));
        door.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, 1.7));
        world.add(door);
        const c = e.direction === 'out' ? FLOW_COLOR.shipping : e.direction === 'in' ? FLOW_COLOR.receiving : '#9aa5b1';
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(f.w + 0.05, 0.25, f.h + 0.05), new THREE.MeshLambertMaterial({ color: c }));
        stripe.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, 3.5));
        world.add(stripe);
        const sp = label(e.label || e.code, t(`dir.${e.direction}`), { bg: '#2b3440', scale: 0.7 });
        sp.position.copy(P(f.x + f.w / 2, f.y + f.h / 2, 4.6));
        world.add(sp);
      }
    }

    // fluxos: faixa no piso com seta no fim
    if (showFlows) {
      for (const fl of doc.flows) {
        const c = new THREE.Color(FLOW_COLOR[fl.kind]);
        const mat = new THREE.MeshLambertMaterial({ color: c, transparent: true, opacity: 0.9 });
        fl.points.slice(1).forEach((p, i) => {
          const a = fl.points[i];
          const len = Math.hypot(p[0] - a[0], p[1] - a[1]);
          if (len < 0.01) return;
          const seg = new THREE.Mesh(new THREE.BoxGeometry(len, 0.04, 0.45), mat);
          seg.position.copy(P((a[0] + p[0]) / 2, (a[1] + p[1]) / 2, 0.05));
          seg.rotation.y = -Math.atan2(p[1] - a[1], p[0] - a[0]);
          world.add(seg);
        });
        const n = fl.points.length;
        const [a, b] = [fl.points[n - 2], fl.points[n - 1]];
        // ponta da seta: triângulo deitado no piso, apontando no sentido do último trecho
        const tri = new THREE.Shape();
        tri.moveTo(0.9, 0);
        tri.lineTo(-0.6, 0.75);
        tri.lineTo(-0.6, -0.75);
        tri.closePath();
        const triGeo = new THREE.ShapeGeometry(tri);
        triGeo.rotateX(-Math.PI / 2);
        const head = new THREE.Mesh(triGeo, new THREE.MeshLambertMaterial({ color: c, side: THREE.DoubleSide }));
        head.position.copy(P(b[0], b[1], 0.08));
        head.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]);
        world.add(head);
        const mid = fl.points[Math.floor((n - 1) / 2)];
        const sp = label(t(`flows.kinds.${fl.kind}`), `${Math.round(flowLength(fl))} m`, { bg: FLOW_COLOR[fl.kind], scale: 0.6 });
        sp.position.copy(P(mid[0], mid[1], 1.2));
        world.add(sp);
      }
    }

    // cargas reais: um palete (base de madeira + volume) por palete ocupado
    const positions = occupancy?.positions ?? [];
    const byId = new Map(doc.elements.map((e) => [e.id, e]));
    type Slot = { at: THREE.Vector3; owner: number; color: THREE.Color; h: number };
    const slots: Slot[] = [];
    const clientIdx = new Map(clients.map((c, i) => [c, i]));
    positions.forEach((p, idx) => {
      const e = byId.get(p.element);
      if (!e) return;
      const lot = p.lots[0];
      const color = new THREE.Color(
        colorMode === 'client'
          ? lot.client
            ? CLIENT_COLORS[(clientIdx.get(lot.client) ?? 0) % CLIENT_COLORS.length]
            : '#9aa5b1'
          : colorMode === 'status'
            ? lot.dangerous
              ? '#d64545'
              : lot.held
                ? '#e0a100'
                : '#2e9e5b'
            : BOX_TONES[(p.code.charCodeAt(p.code.length - 1) + idx) % BOX_TONES.length],
      );
      if (e.type === 'rack' && p.module && p.level && p.pos) {
        const { u, v } = rackSlot(e, p.module, p.pos, p.side);
        const [x, y] = toPlan(e, u, v);
        slots.push({ at: P(x, y, (p.level - 1) * RACK.levelHeight + 0.2), owner: idx, color, h: 1.15 });
      } else if (e.type === 'floor' && p.lane) {
        // área de chão: paletes em fileiras dentro da faixa, empilhados até o limite
        const { len, dep } = baseSize(e);
        const laneW = len / e.lanes;
        const cols = Math.max(1, Math.floor(laneW / 1.3));
        const rows = Math.max(1, Math.floor(dep / 1.3));
        const perLayer = cols * rows;
        for (let k = 0; k < p.pallets; k++) {
          const layer = Math.floor(k / perLayer);
          if (layer >= e.stack) break;
          const cell = k % perLayer;
          const cu = (p.lane - 1) * laneW + (laneW - cols * 1.3) / 2 + ((cell % cols) + 0.5) * 1.3;
          const cv = (dep - rows * 1.3) / 2 + (Math.floor(cell / cols) + 0.5) * 1.3;
          const [x, y] = toPlan(e, cu, cv);
          slots.push({ at: P(x, y, layer * 1.3 + 0.02), owner: idx, color, h: 1.15 });
        }
      }
    });
    if (slots.length) {
      const boxGeo = new THREE.BoxGeometry(1.0, 1, 1.05);
      boxGeo.translate(0, 0.5, 0);
      const baseGeo = new THREE.BoxGeometry(1.05, 0.14, 1.15);
      baseGeo.translate(0, 0.07, 0);
      const boxes = new THREE.InstancedMesh(boxGeo, new THREE.MeshLambertMaterial({ color: '#ffffff' }), slots.length);
      const bases = new THREE.InstancedMesh(baseGeo, new THREE.MeshLambertMaterial({ color: '#8d6a43' }), slots.length);
      const owner: number[] = [];
      slots.forEach((sl, i) => {
        mtx.compose(sl.at.clone().setY(sl.at.y + 0.14), new THREE.Quaternion(), sc.set(1, sl.h - 0.14, 1));
        boxes.setMatrixAt(i, mtx);
        boxes.setColorAt(i, sl.color);
        mtx.compose(sl.at, new THREE.Quaternion(), sc.set(1, 1, 1));
        bases.setMatrixAt(i, mtx);
        owner.push(sl.owner);
      });
      boxes.userData.owner = owner;
      world.add(boxes, bases);
      s.pallets = { mesh: boxes, positions };
    }
  }, [doc, occupancy, colorMode, showFlows, clients, t]);

  /* ---------------- câmera: visão geral, topo ou um elemento ---------------- */
  useEffect(() => {
    const s = three.current;
    if (!s) return;
    const W = doc.width;
    const D = doc.depth;
    const e = focusId ? doc.elements.find((x) => x.id === focusId) : null;
    if (e) {
      const f = footprint(e);
      const c = new THREE.Vector3(f.x + f.w / 2 - W / 2, 2, f.y + f.h / 2 - D / 2);
      const r = Math.max(f.w, f.h, 8);
      s.controls.target.copy(c);
      s.camera.position.set(c.x - r * 0.7, r * 0.9 + 6, c.z + r * 1.1);
    } else if (topView % 2 === 1) {
      s.controls.target.set(0, 0, 0);
      s.camera.position.set(0, Math.max(W, D) * 1.15, 0.01);
    } else {
      s.controls.target.set(0, 0, 0);
      s.camera.position.set(-W * 0.55, Math.max(W, D) * 0.62, D * 0.95);
    }
    s.camera.updateProjectionMatrix();
  }, [focusId, topView, doc.width, doc.depth, doc.elements]);

  return (
    <div className="ly-3d" ref={box}>
      {glError && <div className="alert alert-error ly-3d__err">{t('3d.noWebgl')}</div>}
      {picked && (
        <div className="ly-pick" style={{ left: Math.min(picked.x + 12, (box.current?.clientWidth ?? 600) - 300), top: Math.max(8, picked.y - 20) }} role="dialog">
          <div className="ly-pick__head">
            <span className="mono strong">{picked.pos.code}</span>
            <button type="button" className="btn btn-ghost btn-small" aria-label={t('close')} onClick={() => setPicked(null)}>
              ✕
            </button>
          </div>
          <div className="muted small">{t('3d.pallets', { n: picked.pos.pallets, cap: picked.pos.capacity })}</div>
          <ul>
            {picked.pos.lots.map((l) => (
              <li key={l.lotNumber}>
                <div className="strong">
                  {l.lotNumber}
                  {l.dangerous && <span className="badge badge--blocked"> {t('3d.dangerous')}</span>}
                  {l.held && <span className="badge badge--pending"> {t('3d.held')}</span>}
                </div>
                <div>{l.description}</div>
                <div className="muted small">
                  {l.client ?? '—'} · {t('3d.lotLine', { packages: l.packages, pallets: l.pallets })}
                  {l.estimated && ` · ${t('3d.estimated')}`}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {colorMode === 'client' && clients.length > 0 && (
        <div className="ly-legend">
          {clients.slice(0, 10).map((c, i) => (
            <span key={c}>
              <i style={{ background: CLIENT_COLORS[i % CLIENT_COLORS.length] }} aria-hidden />
              {c}
            </span>
          ))}
          {clients.length > 10 && <span className="muted">+{clients.length - 10}</span>}
        </div>
      )}
      {colorMode === 'status' && (
        <div className="ly-legend">
          <span>
            <i style={{ background: '#2e9e5b' }} aria-hidden />
            {t('3d.statusOk')}
          </span>
          <span>
            <i style={{ background: '#e0a100' }} aria-hidden />
            {t('3d.held')}
          </span>
          <span>
            <i style={{ background: '#d64545' }} aria-hidden />
            {t('3d.dangerous')}
          </span>
        </div>
      )}
    </div>
  );
}

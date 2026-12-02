import { Body, Controller, Get, HttpStatus, Put, Query } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  LAYOUT_LIMITS,
  layoutSaveSchema,
  positionsOf,
  type LayoutArea,
  type LayoutElement,
  type LayoutOccupancy,
  type LayoutSaved,
  type OccupiedPosition,
  type WarehouseLayout,
} from '@docka/shared';
import { Ctx, CurrentSession } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';

const areaQuery = z.object({ areaId: z.string().uuid('errors.notFound') });
const facilityQuery = z.object({ facilityId: z.string().uuid('errors.notFound') });
const notFound = () => new AppError('layout.errors.areaNotFound', HttpStatus.NOT_FOUND);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** Ver o desenho e o 3D: quem opera o armazém ou quem desenha. Desenhar: warehouse.layout. */
function canView(s: Session) {
  if (!s.permissions.includes('warehouse.operate') && !s.permissions.includes('warehouse.layout')) {
    throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  }
}

/** Erros da função layout_sync (códigos DK00x) → mensagem para a tela, com os endereços envolvidos. */
function syncError(e: unknown): never {
  const pg = e as { code?: string; message?: string };
  const map: Record<string, string> = {
    DK001: 'layout.errors.occupiedRemoved',
    DK002: 'layout.errors.duplicateAddress',
    DK003: 'layout.errors.codeTaken',
    DK004: 'layout.errors.dockCodeTaken',
  };
  if (pg.code && map[pg.code]) throw new AppError(map[pg.code], HttpStatus.CONFLICT, undefined, { codes: pg.message ?? '' });
  throw e;
}

/**
 * Desenho do armazém (2D) e ocupação real para o 3D.
 * O desenho é a estrutura: salvar cria/ajusta endereços (posições de prateleira e áreas de chão) e docas.
 */
@Controller('warehouse/layout')
export class LayoutController {
  constructor(private readonly tdb: TenantDb) {}

  /** Armazéns da instalação que podem ser desenhados. */
  @Get('areas')
  areas(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown): Promise<LayoutArea[]> {
    canView(s);
    const { facilityId } = parse(facilityQuery, q);
    return this.tdb.run(ctx, async (db) => {
      const r = await db.query(
        `SELECT fa.id, fa.code, fa.name, fa.facility_id, (wl.id IS NOT NULL) AS has_layout
           FROM facility_areas fa LEFT JOIN warehouse_layouts wl ON wl.area_id = fa.id
          WHERE fa.facility_id = $1 AND fa.area_type IN ('warehouse', 'cold_room') AND fa.active
          ORDER BY (wl.id IS NULL), fa.code`,
        [facilityId],
      );
      return r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, facilityId: x.facility_id, hasLayout: x.has_layout }));
    });
  }

  @Get()
  get(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown): Promise<WarehouseLayout> {
    canView(s);
    const { areaId } = parse(areaQuery, q);
    return this.tdb.run(ctx, (db) => this.load(db, areaId, s));
  }

  /** Salva e aplica o desenho (endereços e docas). Versão diferente da carregada = alguém salvou antes. */
  @Put()
  async save(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown, @Body() body: unknown): Promise<LayoutSaved> {
    if (!s.permissions.includes('warehouse.layout')) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    const { areaId } = parse(areaQuery, q);
    const x = parse(layoutSaveSchema, body);
    this.check(x.elements, x.width, x.depth);
    return this.tdb.run(ctx, async (db) => {
      const area = await this.area(db, areaId);
      const cur = await db.query(`SELECT id, version FROM warehouse_layouts WHERE area_id = $1 FOR UPDATE`, [areaId]);
      const curVersion = cur.rows[0]?.version ?? 0;
      if (curVersion !== x.version) throw new AppError('layout.errors.stale', HttpStatus.CONFLICT);
      let id: string;
      if (cur.rows[0]) {
        id = cur.rows[0].id;
        await db.query(
          `UPDATE warehouse_layouts SET width_m = $2, depth_m = $3, height_m = $4, elements = $5, flows = $6, version = version + 1, updated_by = $7
            WHERE id = $1`,
          [id, x.width, x.depth, x.height, JSON.stringify(x.elements), JSON.stringify(x.flows), ctx.userId],
        );
      } else {
        const r = await db.query(
          `INSERT INTO warehouse_layouts (tenant_id, facility_id, area_id, width_m, depth_m, height_m, elements, flows, updated_by)
           VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [area.facility_id, areaId, x.width, x.depth, x.height, JSON.stringify(x.elements), JSON.stringify(x.flows), ctx.userId],
        );
        id = r.rows[0].id;
      }
      await db.query('SAVEPOINT sync');
      let sync;
      try {
        sync = (await db.query(`SELECT * FROM layout_sync($1)`, [id])).rows[0];
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT sync');
        syncError(e);
      }
      return { layout: await this.load(db, areaId, s), created: sync.created, linked: sync.linked, removed: sync.removed, docks: sync.docks };
    });
  }

  /** Cargas reais nas posições do desenho (lotes do inventário do armazém). */
  @Get('occupancy')
  occupancy(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown): Promise<LayoutOccupancy> {
    canView(s);
    const { areaId } = parse(areaQuery, q);
    return this.tdb.run(ctx, async (db) => {
      const area = await this.area(db, areaId);
      const l = (await db.query(`SELECT id FROM warehouse_layouts WHERE area_id = $1`, [areaId])).rows[0];
      if (!l) return { positions: [], totals: { positions: 0, occupied: 0, pallets: 0, capacity: 0, lotsOutside: 0 }, byElement: [] };
      // lote com posições detalhadas: paletes de cada posição; sem detalhe: estimado pelo volume ou pelos volumes
      const r = await db.query(
        `WITH units AS (
           SELECT su.id, su.code, su.capacity, su.attrs FROM storage_units su
            WHERE su.facility_id = $1 AND su.attrs->>'layout' = $2 AND su.status <> 'inactive'),
         placed AS (
           SELECT lp.storage_unit_id AS unit_id, l.id AS lot_id, lp.pallets, COALESCE(lp.packages, l.packages_on_hand) AS packages, false AS estimated
             FROM cargo_lot_positions lp JOIN cargo_lots l ON l.id = lp.lot_id AND l.packages_on_hand > 0
            WHERE lp.storage_unit_id IN (SELECT id FROM units)
           UNION ALL
           SELECT l.storage_unit_id, l.id,
                  LEAST(u.capacity, GREATEST(1, CASE WHEN l.volume_m3 > 0 THEN ceil(l.volume_m3 / 1.5) ELSE ceil(l.packages_on_hand / 50.0) END))::int,
                  l.packages_on_hand, true
             FROM cargo_lots l JOIN units u ON u.id = l.storage_unit_id
            WHERE l.packages_on_hand > 0 AND NOT EXISTS (SELECT 1 FROM cargo_lot_positions lp WHERE lp.lot_id = l.id))
         SELECT u.code, u.capacity, u.attrs, p.pallets, p.packages, p.estimated,
                l.lot_number, l.description, l.is_dangerous, l.status, COALESCE(c.trade_name, c.legal_name) AS client
           FROM placed p JOIN units u ON u.id = p.unit_id JOIN cargo_lots l ON l.id = p.lot_id
           LEFT JOIN companies c ON c.id = l.client_company_id
          ORDER BY u.code, l.lot_number`,
        [area.facility_id, l.id],
      );
      const byCode = new Map<string, OccupiedPosition>();
      for (const x of r.rows) {
        let p = byCode.get(x.code);
        if (!p) {
          const a = x.attrs;
          p = {
            code: x.code,
            element: a.element,
            module: a.module ?? null,
            side: a.side ?? null,
            level: a.level ?? null,
            pos: a.pos ?? null,
            lane: a.lane ?? null,
            capacity: Number(x.capacity),
            pallets: 0,
            lots: [],
          };
          byCode.set(x.code, p);
        }
        p.pallets = Math.min(p.capacity, p.pallets + x.pallets);
        p.lots.push({
          lotNumber: x.lot_number,
          description: x.description,
          client: x.client,
          packages: Number(x.packages),
          pallets: x.pallets,
          dangerous: x.is_dangerous,
          held: x.status === 'held',
          estimated: x.estimated,
        });
      }
      const [tot, outside] = await Promise.all([
        db.query(
          `SELECT su.attrs->>'element' AS element, count(*)::int AS addresses, sum(su.capacity)::int AS capacity
             FROM storage_units su WHERE su.facility_id = $1 AND su.attrs->>'layout' = $2 AND su.status <> 'inactive' GROUP BY 1`,
          [area.facility_id, l.id],
        ),
        db.query(
          `SELECT count(*)::int AS n FROM cargo_lots cl JOIN storage_units su ON su.id = cl.storage_unit_id
            WHERE su.area_id = $1 AND cl.packages_on_hand > 0 AND (su.attrs->>'layout') IS DISTINCT FROM $2`,
          [areaId, l.id],
        ),
      ]);
      const positions = [...byCode.values()];
      const usedBy = new Map<string, number>();
      for (const p of positions) usedBy.set(p.element, (usedBy.get(p.element) ?? 0) + p.pallets);
      const capacity = tot.rows.reduce((sum, x) => sum + x.capacity, 0);
      return {
        positions,
        totals: {
          positions: tot.rows.reduce((sum, x) => sum + x.addresses, 0),
          occupied: positions.length,
          pallets: positions.reduce((sum, p) => sum + p.pallets, 0),
          capacity,
          lotsOutside: outside.rows[0].n,
        },
        byElement: tot.rows.map((x) => ({ element: x.element, total: x.capacity, used: usedBy.get(x.element) ?? 0 })),
      };
    });
  }

  /* ------------------------------------------------------------------ */

  private async area(db: PoolClient, areaId: string) {
    const r = await db.query(
      `SELECT id, code, name, facility_id, attrs FROM facility_areas WHERE id = $1 AND area_type IN ('warehouse', 'cold_room')`,
      [areaId],
    );
    if (!r.rows[0]) throw notFound();
    return r.rows[0];
  }

  private async load(db: PoolClient, areaId: string, s: Session): Promise<WarehouseLayout> {
    const a = await this.area(db, areaId);
    const [l, docks] = await Promise.all([
      db.query(
        `SELECT wl.*, u.name AS updated_by_name FROM warehouse_layouts wl LEFT JOIN users u ON u.id = wl.updated_by WHERE wl.area_id = $1`,
        [areaId],
      ),
      db.query(
        `SELECT code, name, attrs->>'kind' AS kind, attrs->>'direction' AS direction FROM facility_areas
          WHERE facility_id = $1 AND area_type = 'dock' AND active ORDER BY code`,
        [a.facility_id],
      ),
    ]);
    const x = l.rows[0];
    // sem desenho ainda: prédio quadrado com a área cadastrada (ou 60 × 40 m)
    const m2 = Number(a.attrs?.area_m2) || 0;
    const side = m2 ? Math.round(Math.sqrt(m2 * 1.5)) : 60;
    return {
      id: x?.id ?? null,
      area: { id: a.id, code: a.code, name: a.name, facilityId: a.facility_id, hasLayout: !!x },
      width: x ? Number(x.width_m) : side,
      depth: x ? Number(x.depth_m) : m2 ? Math.round(m2 / side) : 40,
      height: x ? Number(x.height_m) : 12,
      elements: x?.elements ?? [],
      flows: x?.flows ?? [],
      version: x?.version ?? 0,
      updatedAt: iso(x?.updated_at),
      updatedBy: x?.updated_by_name ?? null,
      docks: docks.rows.map((d) => ({ code: d.code, name: d.name, kind: d.kind, direction: d.direction })),
      canEdit: s.permissions.includes('warehouse.layout'),
    };
  }

  /** Regras que o formato não garante: ids e ruas únicos, total de posições e tudo dentro do prédio. */
  private check(elements: LayoutElement[], width: number, depth: number) {
    const fields: Record<string, string> = {};
    const ids = new Set<string>();
    const streets = new Set<number>();
    const prefixes = new Set<string>();
    let total = 0;
    elements.forEach((e, i) => {
      if (ids.has(e.id)) fields[`elements.${i}.id`] = 'layout.errors.duplicateId';
      ids.add(e.id);
      if (e.type === 'rack') {
        if (streets.has(e.street)) fields[`elements.${i}.street`] = 'layout.errors.duplicateStreet';
        streets.add(e.street);
      }
      if (e.type === 'floor') {
        if (prefixes.has(e.prefix)) fields[`elements.${i}.prefix`] = 'layout.errors.duplicatePrefix';
        prefixes.add(e.prefix);
      }
      total += positionsOf(e);
      if (e.x < -1 || e.y < -1 || e.x > width + 1 || e.y > depth + 1) fields[`elements.${i}.x`] = 'layout.errors.outside';
    });
    if (total > LAYOUT_LIMITS.positions) fields.elements = 'layout.errors.tooMany';
    if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);
  }
}

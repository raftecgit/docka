import { Body, Controller, Get, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CATALOGS, type CatalogDef, type CatalogPage, type CatalogRecord, type HistoryEntry, type RefKind, type RefOption } from '@docka/shared';
import { Ctx, CurrentSession } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { buildSchema, CatalogEngine, refOptions } from './catalog.engine';

const listQuery = z.object({
  q: z.string().trim().max(100).optional().default(''),
  tab: z.string().max(40).optional(),
  facilityId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(30),
});
const optionsQuery = z.object({
  q: z.string().trim().max(60).optional(),
  facilityId: z.string().uuid().optional(),
  type: z.string().max(30).optional(),
  ids: z.string().max(2000).optional(),
});
const REF_KINDS: readonly RefKind[] = ['facilities', 'facility_areas', 'companies', 'products', 'wagon_types', 'drivers', 'vehicles', 'storage_units', 'vessels', 'shipping_services', 'quays', 'operation_types'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * API única dos cadastros descritos em @docka/shared (catalog.ts):
 *   GET /catalog/:key · GET /catalog/:key/:id · POST · PATCH · GET /:id/history
 *   GET /catalog-options/:ref (opções das listas suspensas)
 * A permissão vem da descrição de cada cadastro.
 */
@Controller()
export class CatalogController {
  constructor(private readonly tdb: TenantDb) {}

  @Get('catalog/:key')
  list(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('key') key: string, @Query() query: unknown): Promise<CatalogPage> {
    const def = this.def(key, s, 'view');
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const r = await new CatalogEngine(db, def).list({ ...q, tab: q.tab ?? null, facilityId: q.facilityId ?? null });
      return { ...r, page: q.page, pageSize: q.pageSize };
    });
  }

  @Get('catalog/:key/:id')
  get(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('key') key: string, @Param('id') id: string): Promise<CatalogRecord> {
    const def = this.def(key, s, 'view');
    this.checkId(def, id);
    return this.tdb.run(ctx, async (db) => this.found(await new CatalogEngine(db, def).find(id)));
  }

  @Post('catalog/:key')
  create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('key') key: string, @Body() body: unknown): Promise<CatalogRecord> {
    const def = this.def(key, s, 'manage');
    const input = parse(buildSchema(def, false), body);
    return this.tdb.run(ctx, async (db) => {
      const engine = new CatalogEngine(db, def);
      const id = await engine.create(input, ctx.userId);
      return this.found(await engine.find(id));
    });
  }

  @Patch('catalog/:key/:id')
  update(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('key') key: string, @Param('id') id: string, @Body() body: unknown): Promise<CatalogRecord> {
    const def = this.def(key, s, 'manage');
    this.checkId(def, id);
    const input = parse(buildSchema(def, true), body);
    return this.tdb.run(ctx, async (db) => {
      const engine = new CatalogEngine(db, def);
      await engine.update(id, input);
      return this.found(await engine.find(id));
    });
  }

  @Get('catalog/:key/:id/history')
  history(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('key') key: string, @Param('id') id: string): Promise<HistoryEntry[]> {
    const def = this.def(key, s, 'view');
    this.checkId(def, id);
    if (def.global) return Promise.resolve([]);
    return this.tdb.run(ctx, async (db) => {
      const engine = new CatalogEngine(db, def);
      this.found(await engine.find(id));
      return engine.history(id);
    });
  }

  @Get('catalog-options/:ref')
  options(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('ref') ref: string, @Query() query: unknown): Promise<RefOption[]> {
    if (!['registry.view', 'vessels.view', 'slots.view', 'appointments.view', 'integrations.view', 'bookings.view'].some((p) => s.permissions.includes(p))) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    if (!REF_KINDS.includes(ref as RefKind)) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    const q = parse(optionsQuery, query);
    const ids = q.ids?.split(',').filter((x) => UUID.test(x)) ?? [];
    return this.tdb.run(ctx, (db) => refOptions(db, ref as RefKind, { ...q, ids }));
  }

  /* ------------------------------------------------------------------ */

  private def(key: string, s: Session, need: 'view' | 'manage'): CatalogDef {
    const def = (CATALOGS as Record<string, CatalogDef>)[key];
    if (!def) throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    const perm = need === 'view' ? def.viewPermission : def.managePermission;
    if (!perm || !s.permissions.includes(perm)) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    return def;
  }

  private checkId(def: CatalogDef, id: string) {
    if (!def.global && !UUID.test(id)) throw new AppError('catalog.notFound', HttpStatus.NOT_FOUND);
  }

  private found(r: CatalogRecord | null): CatalogRecord {
    if (!r) throw new AppError('catalog.notFound', HttpStatus.NOT_FOUND);
    return r;
  }
}

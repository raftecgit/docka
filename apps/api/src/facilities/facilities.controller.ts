import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { facilityInputSchema, facilityUpdateSchema, type Facility, type HistoryEntry } from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { auditHistory, setClause } from '../common/audit-history';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';

const COLUMNS: Record<string, string> = {
  code: 'code',
  name: 'name',
  facilityType: 'facility_type',
  customsCode: 'customs_code',
  address: 'address',
  timezone: 'timezone',
  active: 'active',
};
const notFound = () => new AppError('facilities.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });

/** Instalações do cliente (terminais, armazéns, pátios). Perfis de usuário podem valer para uma instalação só. */
@Controller('facilities')
export class FacilitiesController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('registry.view')
  @Get()
  list(@Ctx() ctx: RequestContext): Promise<Facility[]> {
    return this.tdb.run(ctx, (db) => this.all(db));
  }

  @RequirePermission('facilities.manage')
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<Facility> {
    const input = parse(facilityInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const cols = ['tenant_id'];
      const ph = [`NULLIF(current_setting('app.tenant_id', true), '')::uuid`];
      const vals: unknown[] = [];
      for (const [k, v] of Object.entries(input)) {
        if (!COLUMNS[k] || v === undefined) continue;
        vals.push(v);
        cols.push(COLUMNS[k]);
        ph.push(`$${vals.length}`);
      }
      const r = await db.query(`INSERT INTO facilities (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, vals);
      const id = r.rows[0].id;
      // numeração de documentos (agendamentos, EIR, tickets…) da nova instalação
      await db.query(`SELECT seed_facility_sequences(NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1)`, [id]);
      return this.one(db, id);
    });
  }

  @RequirePermission('facilities.manage')
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<Facility> {
    const input = parse(facilityUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      await this.one(db, id);
      const { sql, vals } = setClause(input, COLUMNS, 1);
      if (sql) await db.query(`UPDATE facilities SET ${sql} WHERE id = $1`, [id, ...vals]);
      return this.one(db, id);
    });
  }

  @RequirePermission('registry.view')
  @Get(':id/history')
  history(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<HistoryEntry[]> {
    return this.tdb.run(ctx, async (db) => {
      await this.one(db, id);
      return auditHistory(db, id, [{ table: 'facilities', entity: 'facility', match: 'a.entity_id = $1' }],
        Object.fromEntries(Object.entries(COLUMNS).map(([c, s]) => [s, c])));
    });
  }

  private async all(db: PoolClient, id?: string): Promise<Facility[]> {
    const r = await db.query(
      `SELECT f.*, (SELECT count(DISTINCT ur.user_id) FROM user_roles ur WHERE ur.facility_id = f.id)::int AS user_count
         FROM facilities f WHERE ($1::uuid IS NULL OR f.id = $1) ORDER BY f.active DESC, f.code`,
      [id ?? null],
    );
    return r.rows.map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      facilityType: f.facility_type,
      customsCode: f.customs_code,
      address: f.address,
      timezone: f.timezone,
      active: f.active,
      userCount: f.user_count,
      createdAt: new Date(f.created_at).toISOString(),
    }));
  }

  private async one(db: PoolClient, id: string): Promise<Facility> {
    const [f] = await this.all(db, id);
    if (!f) throw notFound();
    return f;
  }
}

import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { DASH_PERIODS, type DashboardData } from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { DashboardRepository } from './dashboard.repository';

const query = z.object({ facilityId: z.string().uuid(), period: z.enum(DASH_PERIODS).optional().default('today') });

/** Painel da operação do terminal. */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('dashboard.view')
  @Get()
  get(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<DashboardData> {
    const { facilityId, period } = parse(query, q);
    return this.tdb.run(ctx, (db) => new DashboardRepository(db).load(facilityId, period));
  }
}

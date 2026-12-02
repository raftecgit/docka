import { Controller, Get, HttpStatus, Param, Query } from '@nestjs/common';
import { REPORT_KEYS, reportQuerySchema, type ReportKey, type ReportResult } from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { ReportsRepository } from './reports.repository';

/** Relatórios de leitura por instalação e período (até 92 dias). */
@Controller('reports')
export class ReportsController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('reports.view')
  @Get(':key')
  report(@Ctx() ctx: RequestContext, @Param('key') key: string, @Query() q: unknown): Promise<ReportResult> {
    if (!(REPORT_KEYS as readonly string[]).includes(key)) throw new AppError('reports.errors.notFound', HttpStatus.NOT_FOUND);
    const x = parse(reportQuerySchema, q);
    return this.tdb.run(ctx, (db) => new ReportsRepository(db).run(key as ReportKey, x.facilityId, x.from, x.to));
  }
}

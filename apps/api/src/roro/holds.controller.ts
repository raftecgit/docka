import { Body, Controller, Get, HttpStatus, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { holdBulkApplySchema, holdBulkReleaseSchema, holdListSchema, holdPermission, holdResolveSchema, type HoldRow } from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { writeXlsx } from '../common/xlsx';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { HoldsRepository } from './holds.repository';

/** Ro-Ro R5: painel de bloqueios por VIN, aplicar e liberar em lote, exportar. */
@Controller('roro/holds')
export class HoldsController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: HoldsRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new HoldsRepository(db, s?.permissions ?? [])));
  }
  /** Mensagem de um item que falhou, no idioma de quem pediu. */
  private msg(ctx: RequestContext) {
    return (e: unknown) => {
      const a = e as AppError;
      const field = a.code === 'errors.validation' && a.fields ? Object.values(a.fields)[0] : null;
      return this.i18n.t(ctx.locale, field ?? a.code, a.values);
    };
  }

  @RequirePermission('roro.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(holdListSchema, q);
    return this.run(ctx, s, (r) => r.list(x));
  }

  @RequirePermission('roro.view')
  @Post('resolve')
  resolve(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(holdResolveSchema, body);
    return this.run(ctx, s, (r) => r.resolve(x.facilityId, x.text));
  }

  @RequirePermission('roro.view')
  @Post('bulk-apply')
  apply(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(holdBulkApplySchema, body);
    if (!s.permissions.includes(holdPermission(x.holdType))) throw new AppError('roro.errors.holdForbidden', HttpStatus.FORBIDDEN);
    return this.run(ctx, s, (r) => r.bulkApply(x.facilityId, x.vehicleIds, x.holdType, x.reason, this.msg(ctx)));
  }

  @RequirePermission('roro.view')
  @Post('bulk-release')
  release(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(holdBulkReleaseSchema, body);
    if (!s.permissions.some((p) => p.startsWith('roro.hold.'))) throw new AppError('roro.errors.holdForbidden', HttpStatus.FORBIDDEN);
    return this.run(ctx, s, (r) => r.bulkRelease(x.facilityId, x.holdIds, x.docType, x.docNumber, x.notes, this.msg(ctx)));
  }

  @RequirePermission('roro.view')
  @Get('export')
  async export(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const { page: _p, ...x } = parse(holdListSchema, q);
    void _p;
    const t = (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
    const when = (d: string | null) => (d ? new Intl.DateTimeFormat(ctx.locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(d)) : '');
    const rows = await this.run(ctx, s, (r) => r.exportRows(x));
    const head = [
      'VIN', t('roro.fields.blBooking'), t('roro.fields.make'), t('roro.fields.model'), t('roro.fields.flow'), t('roro.fields.vessel'), t('roro.holds.type'),
      t('roro.holds.status'), t('roro.holds.reason'), t('roro.holds.appliedAt'), t('roro.holds.appliedBy'), t('roro.holds.releasedAt'), t('roro.holds.releasedBy'),
      t('roro.holds.docType'), t('roro.holds.docNumber'), t('roro.holds.notes'),
    ];
    const body = rows.map((h: HoldRow) => [
      h.vin, h.bl, h.make, h.model, t(`roro.flows.${h.flow}`), h.vessel, t(`roro.holdTypes.${h.type}`), t(h.releasedAt ? 'roro.holds.released' : 'roro.holds.active'),
      h.reason, when(h.appliedAt), h.appliedBy, when(h.releasedAt), h.releasedBy, h.docType, h.docNumber, h.notes,
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    if (q.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="bloqueios-${stamp}.csv"`);
      const cell = (c: unknown) => {
        const v = c == null ? '' : String(c);
        return /[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
      };
      return new StreamableFile(Buffer.from('\ufeff' + [head, ...body].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n', 'utf8'));
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="bloqueios-${stamp}.xlsx"`);
    return new StreamableFile(writeXlsx([{ name: t('roro.holds.sheet'), rows: [head, ...body], widths: [20, 16, 14, 18, 12, 24, 14, 10, 34, 16, 20, 16, 20, 9, 18, 30] }]));
  }
}

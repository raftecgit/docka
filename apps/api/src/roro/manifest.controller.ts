import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import { MANIFEST_TEMPLATE_HEADER, manifestInputSchema, shortShippedSchema } from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { PdfReport } from '../common/pdf';
import type { UploadedFile as Upload } from '../common/storage';
import { writeXlsx } from '../common/xlsx';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { ManifestRepository, manifestNotFound } from './manifest.repository';

const mid = new ParseUUIDPipe({ exceptionFactory: manifestNotFound });
const listQuery = z.object({
  facilityId: z.string().uuid('roro.errors.notRoroFacility'),
  status: z.enum(['open', 'closed']).optional().or(z.literal('').transform(() => undefined)),
  visitId: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
});
const flag = (v: unknown) => v === true || v === 'true' || v === '1';
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');

/** Motor de manifestos Ro-Ro: cadastro, importação com simulação, fechamento e relatórios. */
@Controller('roro/manifests')
export class ManifestController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: ManifestRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new ManifestRepository(db, s?.permissions ?? [])));
  }

  @RequirePermission('roro.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(listQuery, q);
    return this.run(ctx, s, (r) => r.list(x.facilityId, x.status, x.visitId));
  }

  /** Modelo do arquivo (layout A, ponto e vírgula, UTF-8 com BOM) com duas linhas de exemplo. */
  @RequirePermission('roro.view')
  @Get('template.csv')
  template(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="modelo-manifesto-roro.csv"');
    const ex = [
      ['9BWAB45U1SP300101', 'N', '', 'Polo Track 1.0', 'Branco', '', 'N', 'CARRO', '4,07', '1,75', '1,50', '1120', 'BRSSZ', '', 'BEZEE', 'BK123-1', '', '62.001.110/0001-25', '7', 'EXP-A1-01', 'KT-0001', '1234567'],
      ['MAQ-2026-0100', 'S', 'Agrícola', 'Trator 7200', 'Verde', '', 'N', 'HIGH & HEAVY', '5,80', '2,60', '3,10', '9800', 'BRSSZ', '', 'DEBRV', 'BK123-2', '', '62.001.110/0001-25', '7', 'EXP-B1-02', '', ''],
    ];
    return '﻿' + [MANIFEST_TEMPLATE_HEADER, ...ex].map((r) => r.join(';')).join('\r\n') + '\r\n';
  }

  @RequirePermission('roro.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string) {
    return this.run(ctx, s, (r) => r.get(id));
  }

  @RequirePermission('roro.manifest')
  @Post()
  create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const i = parse(manifestInputSchema, body);
    return this.run(ctx, s, async (r) => r.get(await r.create(i)));
  }

  /** Simula (dryRun=1) ou importa o arquivo. Com erros, só importa as linhas boas se skipErrors=1. */
  @RequirePermission('roro.manifest')
  @Post(':id/import')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4 } }))
  import(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string, @UploadedFile() file: Upload | undefined, @Body() body: Record<string, unknown>) {
    if (!file?.buffer?.length) throw new AppError('files.required', HttpStatus.BAD_REQUEST, { file: 'files.required' });
    return this.run(ctx, s, (r) => r.import(id, file.originalname, file.buffer, flag(body?.dryRun), flag(body?.skipErrors)));
  }

  @RequirePermission('roro.manifest')
  @Post(':id/close')
  close(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string) {
    return this.run(ctx, s, async (r) => ({ shortShipped: await r.close(id), manifest: await r.get(id) }));
  }

  @RequirePermission('roro.manifest')
  @Post(':id/reopen')
  reopen(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string) {
    return this.run(ctx, s, async (r) => (await r.reopen(id), r.get(id)));
  }

  @RequirePermission('roro.view')
  @Get(':id/short-shipped')
  short(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string) {
    return this.run(ctx, s, (r) => r.shortShipped(id));
  }

  /** Short-shipped: aceitar recebimento tardio ou cancelar em lote. */
  @RequirePermission('roro.manifest')
  @Post(':id/short-shipped')
  resolve(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string, @Body() body: unknown) {
    const x = parse(shortShippedSchema, body);
    return this.run(ctx, s, async (r) => ({ done: await r.resolveShort(id, x.vehicleIds, x.action, x.reason ?? null) }));
  }

  // ---------------------------------------------------------------- planilha e relatório de viagem
  @RequirePermission('roro.view')
  @Get(':id/export.xlsx')
  async excel(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string, @Res({ passthrough: true }) res: Response) {
    const t = (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
    const { m, rows } = await this.run(ctx, s, async (r) => ({ m: await r.get(id), rows: await r.vehicles(id) }));
    const head = [
      'VIN', t('roro.fields.make'), t('roro.fields.model'), t('roro.fields.color'), t('roro.fields.plate'), t('roro.fields.unitType'), t('roro.fields.isUsed'),
      t('roro.fields.lengthM'), t('roro.fields.widthM'), t('roro.fields.heightM'), t('roro.fields.weightKg'), 'CEU', 'POL', 'VIA', 'POD', t('roro.fields.blBooking'),
      t('roro.fields.consignee'), 'CNPJ', t('roro.fields.shipper'), 'CNPJ', t('roro.fields.freeDays'), t('roro.manifest.plannedLane'), t('roro.fields.keyTag'),
      t('roro.col.status'), t('roro.col.position'), t('roro.detail.holds'),
    ];
    const body = rows.map((v) => [
      v.vin, v.brand, v.model, v.color, v.plate, t(`roro.unitTypes.${v.unit_type}`), v.is_used ? t('roro.fields.used') : t('roro.manifest.newUnit'),
      num(v.length_m), num(v.width_m), num(v.height_m), v.weight_t == null ? null : Math.round(Number(v.weight_t) * 1000), num(v.ceu),
      v.pol_unlocode, v.via_unlocode, v.pod_unlocode, v.bl_booking, v.consignee, v.consignee_cnpj, v.shipper, v.shipper_cnpj, v.free_days,
      v.planned_lane, v.key_tag, statusText(v, t), v.lane, (v.holds as string[]).map((h) => t(`roro.holdTypes.${h}`)).join(', '),
    ]);
    const summary = [
      [t('roro.manifest.reference'), m.reference],
      [t('roro.fields.vessel'), m.vessel],
      [t('roro.fields.flow'), t(`roro.flows.${m.direction}`)],
      [t('roro.fields.line'), m.line ?? ''],
      [t('roro.col.status'), t(`roro.manifest.statuses.${m.status}`)],
      [t('roro.manifest.total'), m.total],
      [t('roro.manifest.arrived'), m.arrived],
      [t('roro.manifest.advised'), m.advised],
      [t('roro.manifest.shortShipped'), m.shortShipped],
      [t('roro.manifest.cancelled'), m.cancelled],
    ];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName(`manifesto-${m.reference}.xlsx`)}"`);
    return new StreamableFile(
      writeXlsx([
        { name: t('roro.manifest.sheetVehicles'), rows: [head, ...body], widths: [20, 14, 20, 14, 10, 14, 8, 8, 8, 8, 9, 7, 7, 7, 7, 16, 26, 18, 26, 18, 8, 12, 12, 16, 12, 18] },
        { name: t('roro.manifest.sheetSummary'), rows: [[t('roro.manifest.item'), t('roro.manifest.value')], ...summary], widths: [28, 40] },
      ]),
    );
  }

  @RequirePermission('roro.view')
  @Get(':id/report.pdf')
  async report(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', mid) id: string, @Res({ passthrough: true }) res: Response) {
    const t = (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
    const { m, rows } = await this.run(ctx, s, async (r) => ({ m: await r.get(id), rows: await r.vehicles(id) }));
    const when = (d: unknown) => (d ? new Intl.DateTimeFormat(ctx.locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(d as string)) : '—');
    const n = (x: number) => new Intl.NumberFormat(ctx.locale).format(x);
    const pdf = new PdfReport(`Docka · ${t('roro.manifest.reportTitle')} · ${m.reference}`, `${t('roro.manifest.generatedAt')} ${when(new Date().toISOString())}`, (p, tot) =>
      t('roro.manifest.page', { p, total: tot }),
    );
    pdf.title(`${t('roro.manifest.reportTitle')} — ${m.vessel}`);
    pdf.facts([
      [t('roro.manifest.reference'), m.reference],
      [t('roro.fields.flow'), t(`roro.flows.${m.direction}`)],
      [t('roro.fields.line'), m.line ?? '—'],
      [t('roro.col.status'), `${t(`roro.manifest.statuses.${m.status}`)}${m.closedAt ? ` · ${when(m.closedAt)}` : ''}`],
      [t('roro.manifest.expectedAt'), when(m.expectedAt)],
      [t('roro.fields.freeDays'), m.freeDays == null ? '—' : String(m.freeDays)],
    ]);
    pdf.heading(t('roro.manifest.totals'));
    pdf.facts([
      [t('roro.manifest.total'), n(m.total)],
      [t('roro.manifest.arrived'), n(m.arrived)],
      [t('roro.manifest.advised'), n(m.advised)],
      [t('roro.manifest.shortShipped'), n(m.shortShipped)],
      [t('roro.manifest.cancelled'), n(m.cancelled)],
      ['CEU', n(Math.round(rows.filter((v) => v.status !== 'cancelled').reduce((a, v) => a + Number(v.ceu ?? 0), 0) * 10) / 10)],
    ]);
    pdf.heading(t('roro.manifest.byMakePod'));
    const pods = m.byPod.map((p) => `${p.pod} ${p.n}`).join(' · ');
    pdf.line(`${t('roro.fields.make')}: ${m.byMake.map((x) => `${x.make} ${x.n}`).join(' · ') || '—'}`);
    pdf.line(`POD: ${pods || '—'}`);
    const short = rows.filter((v) => v.status === 'expected' && v.short_shipped_at);
    if (short.length) {
      pdf.heading(t('roro.manifest.shortShippedList', { n: short.length }));
      pdf.table(
        [
          { title: 'VIN', width: 0.25 },
          { title: t('roro.col.vehicle'), width: 0.3 },
          { title: t('roro.fields.blBooking'), width: 0.2 },
          { title: 'POD', width: 0.1 },
          { title: t('roro.manifest.lateReceipt'), width: 0.15 },
        ],
        short.map((v) => [v.vin, [v.brand, v.model].filter(Boolean).join(' '), v.bl_booking ?? '', v.pod_unlocode ?? '', v.late_receipt_at ? when(v.late_receipt_at) : '—']),
      );
    }
    // ocorrências operacionais (R3): separadas das exceções de identidade do manifesto
    const troubles = await this.tdb.run(ctx, async (db) =>
      (
        await db.query(
          `SELECT v.vin, v.brand, v.model, t.kind, t.notes, t.reported_at, t.resolved_at, t.resolution FROM vehicle_troubles t JOIN cargo_vehicles v ON v.id = t.vehicle_id
            WHERE v.manifest_id = $1 ORDER BY t.resolved_at IS NULL DESC, t.reported_at`,
          [id],
        )
      ).rows,
    );
    if (troubles.length) {
      pdf.heading(t('roro.trouble.reportHeading', { n: troubles.length }));
      pdf.table(
        [
          { title: 'VIN', width: 0.22 },
          { title: t('roro.col.vehicle'), width: 0.2 },
          { title: t('roro.trouble.kind'), width: 0.15 },
          { title: t('roro.trouble.notes'), width: 0.2 },
          { title: t('roro.trouble.reportedAt'), width: 0.11 },
          { title: t('roro.trouble.resolvedAt'), width: 0.12 },
        ],
        troubles.map((x) => [x.vin, [x.brand, x.model].filter(Boolean).join(' '), t(`roro.trouble.kinds.${x.kind}`), x.resolution ? `${x.notes ?? ''} → ${x.resolution}` : x.notes ?? '', when(x.reported_at), x.resolved_at ? when(x.resolved_at) : t('roro.trouble.open')]),
      );
    }
    pdf.heading(t('roro.manifest.vehiclesList', { n: rows.length }));
    pdf.table(
      [
        { title: 'VIN', width: 0.2 },
        { title: t('roro.col.vehicle'), width: 0.22 },
        { title: t('roro.fields.blBooking'), width: 0.14 },
        { title: 'POD', width: 0.08 },
        { title: 'CEU', width: 0.06, align: 'right' },
        { title: t('roro.col.status'), width: 0.14 },
        { title: t('roro.col.position'), width: 0.1 },
        { title: t('roro.detail.holds'), width: 0.06 },
      ],
      rows.map((v) => [
        v.vin, [v.brand, v.model].filter(Boolean).join(' '), v.bl_booking ?? '', v.pod_unlocode ?? '', v.ceu == null ? '' : n(Number(v.ceu)), statusText(v, t), v.lane ?? '',
        (v.holds as string[]).map((h) => t(`roro.holdShort.${h}`)).join(' '),
      ]),
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName(`relatorio-viagem-${m.reference}.pdf`)}"`);
    return new StreamableFile(pdf.toBuffer());
  }
}

const num = (v: unknown) => (v == null ? null : Number(v));
function statusText(v: { status: string; short_shipped_at: unknown }, t: (k: string) => string) {
  return v.status === 'expected' && v.short_shipped_at ? t('roro.manifest.shortShipped') : t(`roro.status.${v.status}`);
}

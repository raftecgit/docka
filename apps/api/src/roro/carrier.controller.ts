import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import { UPLOAD_MAX_BYTES, carrierCheckSchema, carrierListSchema } from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { PdfReport } from '../common/pdf';
import { FileStorage, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { CarrierRepository, carrierNotFound } from './carrier.repository';

const aid = new ParseUUIDPipe({ exceptionFactory: carrierNotFound });
const handoverSchema = z.object({
  signerName: z.string().trim().min(3, 'validation.required').max(80, 'validation.tooLong'),
  signerDoc: z.string().trim().max(30, 'validation.tooLong').optional().nullable().transform((v) => v || null),
});
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');

/** Ro-Ro R6: mesa da cegonha (conferência por VIN, handover assinado, PDF e Transit Pass). */
@Controller('roro/carriers')
export class CarrierController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
    private readonly storage: FileStorage,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: CarrierRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new CarrierRepository(db, s?.permissions ?? [])));
  }

  @RequirePermission('roro.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(carrierListSchema, q);
    return this.run(ctx, s, (r) => r.list(x.facilityId, x.date));
  }

  @RequirePermission('roro.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', aid) id: string) {
    return this.run(ctx, s, (r) => r.get(id));
  }

  @RequirePermission('roro.gate')
  @Post(':id/items/:itemId/check')
  check(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', aid) id: string, @Param('itemId', aid) itemId: string, @Body() body: unknown) {
    const c = parse(carrierCheckSchema, body);
    return this.run(ctx, s, async (r) => (await r.check(id, itemId, c.result, c.note), r.get(id)));
  }

  @RequirePermission('roro.gate')
  @Post(':id/handover')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 4 } }))
  async handover(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', aid) id: string, @Body() body: unknown, @UploadedFile() file: Upload | undefined) {
    const h = parse(handoverSchema, body);
    const stored = await this.storage.save(ctx.tenantId, 'roro-handover', file);
    if (!stored.contentType.startsWith('image/')) throw new AppError('roro.survey.errors.imageOnly', HttpStatus.BAD_REQUEST, { file: 'roro.survey.errors.imageOnly' });
    return this.run(ctx, s, async (r) => (await r.handover(id, h.signerName, h.signerDoc, stored.key), r.get(id)));
  }

  @RequirePermission('roro.view')
  @Get(':id/transit-pass')
  transitPass(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', aid) id: string) {
    return this.run(ctx, s, (r) => r.transitPass(id));
  }

  /** Relatório de handover: partes, cada VIN com a conferência do gate, chaves e a assinatura do motorista. */
  @RequirePermission('roro.view')
  @Get(':id/handover.pdf')
  async pdf(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', aid) id: string, @Res({ passthrough: true }) res: Response) {
    const t = (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
    const when = (d: string | null) => (d ? new Intl.DateTimeFormat(ctx.locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(d)) : '—');
    const { v, raw, sig } = await this.run(ctx, s, async (r) => ({ v: await r.get(id), raw: await r.raw(id), sig: await r.signatureKey(id) }));
    const pdf = new PdfReport(`Docka · ${t('roro.carrier.handoverTitle')} ${v.reference}`, `${t('roro.manifest.generatedAt')} ${when(new Date().toISOString())}`, (p, total) =>
      t('roro.manifest.page', { p, total }),
    );
    pdf.title(`${t('roro.carrier.handoverTitle')} ${v.reference}`);
    pdf.facts([
      [t('roro.facility'), `${raw.facility_code} · ${raw.facility_name}`],
      [t('roro.carrier.operation'), t(`roro.carrier.directions.${v.direction}`)],
      [t('roro.carrier.window'), `${when(v.startsAt)} – ${when(v.endsAt).split(' ').pop()}`],
      [t('roro.carrier.carrier'), `${v.carrier}${v.carrierDoc ? ` · CNPJ ${v.carrierDoc}` : ''}`],
      [t('roro.carrier.driver'), `${v.driver ?? '—'}${v.driverDoc ? ` · ${v.driverDoc}` : ''}`],
      [t('roro.carrier.plates'), [v.plate, v.trailerPlate].filter(Boolean).join(' / ') || '—'],
      [t('roro.carrier.handoverAt'), when(v.handoverAt)],
      [t('roro.keys.receiptTitle'), v.keyReceipt?.number ?? '—'],
    ]);
    pdf.table(
      [
        { title: 'VIN', width: 0.25 },
        { title: t('roro.col.vehicle'), width: 0.25 },
        { title: t('roro.carrier.result'), width: 0.14 },
        { title: t('roro.carrier.note'), width: 0.22 },
        { title: t('roro.carrier.key'), width: 0.14 },
      ],
      v.items.map((i) => [
        i.vin,
        [i.make, i.model, i.color].filter(Boolean).join(' '),
        t(`roro.carrier.results.${i.itemStatus === 'refused' ? 'refused' : i.gateCheck ?? 'pending'}`),
        i.gateNote ?? '',
        i.key ?? '',
      ]),
    );
    pdf.line(t('roro.carrier.handoverText', { n: v.items.filter((i) => i.itemStatus !== 'refused').length }), 9);
    let buf: Buffer | null = null;
    if (sig) {
      try {
        buf = await this.storage.readRaw(ctx.tenantId, sig);
      } catch {
        buf = null;
      }
    }
    if (!buf || !pdf.images([{ buf, caption: `${t('roro.carrier.driver')}: ${v.handoverSigner ?? ''}${v.handoverDoc ? ` (${v.handoverDoc})` : ''}` }], 60)) pdf.line(t('roro.survey.noSignature'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName(`handover-${v.reference}.pdf`)}"`);
    return new StreamableFile(pdf.toBuffer());
  }
}

import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  KEY_PARTY_KINDS,
  findVehicleSchema,
  keyBoxSchema,
  keyBoxUpdateSchema,
  keyHandoverSchema,
  keyMissingSchema,
  keyStoreSchema,
  troubleListSchema,
  troubleResolveSchema,
  troubleSchema,
  yardSearchSchema,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { PdfReport } from '../common/pdf';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { YardRepository } from './yard.repository';

const anyId = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });
const facilityQuery = z.object({ facilityId: z.string().uuid('roro.errors.notRoroFacility') });
const keyQuery = facilityQuery.extend({
  q: z.string().trim().max(40).optional().transform((v) => v || null),
  place: z.enum(['box', 'out', 'none', 'unknown']).optional().or(z.literal('')).transform((v) => v || null),
});
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');

/** Ro-Ro R3: busca e situação do pátio, custódia das chaves e ocorrências. */
@Controller('roro')
export class YardController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: YardRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new YardRepository(db, s?.permissions ?? [])));
  }

  // ---------------------------------------------------------------- pátio
  @RequirePermission('roro.view')
  @Get('yard/search')
  search(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(yardSearchSchema, q);
    return this.run(ctx, s, (r) => r.search(x));
  }

  @RequirePermission('roro.view')
  @Get('find')
  find(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(findVehicleSchema, q);
    return this.run(ctx, s, (r) => r.find(x.facilityId, x.read));
  }

  // ---------------------------------------------------------------- chaves
  @RequirePermission('roro.view')
  @Get('keys/boxes')
  boxes(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.boxes(facilityId));
  }
  @RequirePermission('roro.yard')
  @Post('keys/boxes')
  addBox(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const b = parse(keyBoxSchema, body);
    return this.run(ctx, s, async (r) => r.box(await r.addBox(b)));
  }
  @RequirePermission('roro.yard')
  @Patch('keys/boxes/:id')
  updateBox(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const sent = new Set(Object.keys((body ?? {}) as object));
    const u = Object.fromEntries(Object.entries(parse(keyBoxUpdateSchema, body)).filter(([k]) => sent.has(k)));
    return this.run(ctx, s, async (r) => (await r.updateBox(id, u), r.box(id)));
  }
  @RequirePermission('roro.view')
  @Get('keys/boxes/:id')
  box(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string) {
    return this.run(ctx, s, (r) => r.box(id));
  }
  @RequirePermission('roro.view')
  @Get('keys/vehicles')
  keyVehicles(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(keyQuery, q);
    return this.run(ctx, s, (r) => r.keyVehicles(x.facilityId, x.q, x.place));
  }
  @RequirePermission('roro.keys')
  @Post('vehicles/:id/key/store')
  store(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const k = parse(keyStoreSchema, body);
    return this.run(ctx, s, async (r) => ({ ...(await r.store(id, { boxId: k.boxId, slot: k.slot, keyCount: k.keyCount, keyTag: k.keyTag, fromParty: k.fromParty })) }));
  }
  @RequirePermission('roro.keys')
  @Post('vehicles/:id/key/missing')
  missing(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const { notes } = parse(keyMissingSchema, body);
    return this.run(ctx, s, async (r) => (await r.missing(id, notes), { ok: true }));
  }
  @RequirePermission('roro.keys')
  @Post('keys/handover')
  handover(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const h = parse(keyHandoverSchema, body);
    return this.run(ctx, s, async (r) => {
      const id = await r.handover(h);
      return (await r.receipts(h.facilityId)).find((x) => x.id === id);
    });
  }
  @RequirePermission('roro.view')
  @Get('keys/receipts')
  receipts(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.receipts(facilityId));
  }

  /** Recibo de entrega de chaves (uma linha por veículo, com espaço para as assinaturas). */
  @RequirePermission('roro.view')
  @Get('keys/receipts/:id/receipt.pdf')
  async receiptPdf(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Res({ passthrough: true }) res: Response) {
    const t = (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
    const when = (d: unknown) => new Intl.DateTimeFormat(ctx.locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(d as string));
    const { r, items } = await this.run(ctx, s, (x) => x.receipt(id));
    const pdf = new PdfReport(`Docka · ${t('roro.keys.receiptTitle')} ${r.number}`, `${t('roro.manifest.generatedAt')} ${when(new Date().toISOString())}`, (p, total) =>
      t('roro.manifest.page', { p, total }),
    );
    pdf.title(`${t('roro.keys.receiptTitle')} ${r.number}`);
    pdf.facts([
      [t('roro.facility'), `${r.facility_code} · ${r.facility_name}`],
      [t('roro.keys.at'), when(r.created_at)],
      [t('roro.keys.partyKind'), KEY_PARTY_KINDS.includes(r.party_kind) ? t(`roro.keys.parties.${r.party_kind}`) : r.party_kind],
      [t('roro.keys.partyName'), r.party_name],
      [t('roro.keys.partyDoc'), r.party_doc ?? '—'],
      [t('roro.keys.plate'), r.plate ?? '—'],
      [t('roro.keys.vehiclesN'), String(items.length)],
      [t('roro.keys.keysTotal'), String(items.reduce((a: number, i: any) => a + Number(i.key_count ?? 0), 0))],
    ]);
    if (r.notes) pdf.line(r.notes);
    pdf.table(
      [
        { title: 'VIN', width: 0.27 },
        { title: t('roro.col.vehicle'), width: 0.3 },
        { title: t('roro.fields.keyTag'), width: 0.15 },
        { title: t('roro.keys.count'), width: 0.1, align: 'right' },
        { title: t('roro.keys.from'), width: 0.18 },
      ],
      items.map((i: any) => [i.vin, [i.brand, i.model, i.color].filter(Boolean).join(' '), i.key_tag ?? '', String(i.key_count ?? ''), i.from_place ?? '']),
    );
    pdf.space(30);
    pdf.line(`${t('roro.ramp.deliveredBy')}: ______________________________     ${t('roro.ramp.receivedBy')}: ______________________________`);
    pdf.line(`${t('roro.keys.issuedBy')}: ${r.created_name ?? '—'}`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName(`recibo-chaves-${r.number}.pdf`)}"`);
    return new StreamableFile(pdf.toBuffer());
  }

  // ---------------------------------------------------------------- ocorrências
  @RequirePermission('roro.view')
  @Get('troubles')
  troubles(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(troubleListSchema, q);
    return this.run(ctx, s, (r) => r.troubles(x));
  }
  @RequirePermission('roro.edit')
  @Post('vehicles/:id/troubles')
  addTrouble(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown, @Query('source') source?: string) {
    const x = parse(troubleSchema, body);
    return this.run(ctx, s, async (r) => (await r.addTrouble(id, x.kind, x.notes, source === 'mobile' ? 'mobile' : 'web'), r.roro.vehicle(id)));
  }
  @RequirePermission('roro.edit')
  @Post('troubles/:id/resolve')
  resolve(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const { resolution } = parse(troubleResolveSchema, body);
    return this.run(ctx, s, async (r) => r.roro.vehicle(await r.resolveTrouble(id, resolution)));
  }
}

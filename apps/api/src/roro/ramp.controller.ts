import { Body, Controller, Delete, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import {
  UPLOAD_MAX_BYTES,
  deckSchema,
  exceptionReviewSchema,
  laneBulkSchema,
  lashingSchema,
  mafiSchema,
  rampOpSchema,
  rampOpUpdateSchema,
  stowSchema,
  tallySchema,
  vesselLaneUpdateSchema,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { PdfReport } from '../common/pdf';
import { FileStorage, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { sendFileHeaders } from '../drivers/drivers.controller';
import { RampRepository, opNotFound, visitNotFound } from './ramp.repository';

const oid = new ParseUUIDPipe({ exceptionFactory: opNotFound });
const vid = new ParseUUIDPipe({ exceptionFactory: visitNotFound });
const anyId = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });
const facilityQuery = z.object({ facilityId: z.string().uuid('roro.errors.notRoroFacility') });
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');

/** Ro-Ro R2: operação de rampa (descarga verify-only e embarque), exceções, plano de convés e MAFI. */
@Controller('roro')
export class RampController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
    private readonly storage: FileStorage,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: RampRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new RampRepository(db, s?.permissions ?? [])));
  }

  @RequirePermission('roro.view')
  @Get('ramp/visits')
  visits(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const { facilityId } = parse(facilityQuery, q);
    return this.run(ctx, s, (r) => r.visits(facilityId));
  }

  @RequirePermission('roro.ramp.supervise')
  @Post('ramp/ops')
  open(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const i = parse(rampOpSchema, body);
    return this.run(ctx, s, async (r) => r.op(await r.openOp(i)));
  }

  @RequirePermission('roro.ramp.supervise')
  @Patch('ramp/ops/:id')
  update(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string, @Body() body: unknown) {
    const sent = new Set(Object.keys((body ?? {}) as object));
    const u = Object.fromEntries(Object.entries(parse(rampOpUpdateSchema, body)).filter(([k]) => sent.has(k)));
    return this.run(ctx, s, async (r) => (await r.updateOp(id, u), r.op(id)));
  }

  @RequirePermission('roro.ramp.supervise')
  @Post('ramp/ops/:id/close')
  close(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string) {
    return this.run(ctx, s, async (r) => (await r.closeOp(id), r.op(id)));
  }

  @RequirePermission('roro.view')
  @Get('ramp/ops/:id/board')
  board(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string) {
    return this.run(ctx, s, (r) => r.board(id));
  }

  /** Painel agregado do turno (para a TV do escritório ou do costado): sem VIN, nomes nem avarias. */
  @RequirePermission('roro.view')
  @Get('ramp/ops/:id/public')
  publicBoard(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string) {
    return this.run(ctx, s, (r) => r.publicBoard(id));
  }

  @RequirePermission('roro.view')
  @Get('ramp/ops/:id/tallies')
  tallies(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string) {
    return this.run(ctx, s, (r) => r.tallies(id));
  }

  @RequirePermission('roro.tally')
  @Post('ramp/ops/:id/tally')
  tally(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string, @Body() body: unknown) {
    const i = parse(tallySchema, body);
    return this.run(ctx, s, (r) => r.tally(id, i));
  }

  @RequirePermission('roro.view')
  @Get('ramp/ops/:id/exceptions')
  exceptions(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string) {
    return this.run(ctx, s, (r) => r.exceptions(id));
  }

  @RequirePermission('roro.ramp.supervise')
  @Post('ramp/exceptions/:id/review')
  review(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const d = parse(exceptionReviewSchema, body);
    return this.run(ctx, s, async (r) => r.exceptions(await r.review(id, d)));
  }

  // ---------------------------------------------------------------- plano de convés
  @RequirePermission('roro.view')
  @Get('ramp/visits/:id/deck-plan')
  deckPlan(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string) {
    return this.run(ctx, s, (r) => r.deckPlan(id));
  }

  @RequirePermission('roro.tally')
  @Post('ramp/visits/:id/stow')
  stow(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string, @Body() body: unknown) {
    const x = parse(stowSchema, body);
    return this.run(ctx, s, async (r) => (await r.stow(id, { vehicleId: x.vehicleId, laneId: x.laneId ?? null, deck: x.deck, hold: x.hold, facing: x.facing }), r.deckPlan(id)));
  }

  @RequirePermission('roro.view')
  @Get('vessels/:id/decks')
  decks(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string) {
    return this.run(ctx, s, (r) => r.vesselDecks(id));
  }
  @RequirePermission('roro.ramp.supervise')
  @Post('vessels/:id/decks')
  addDeck(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const d = parse(deckSchema, body);
    return this.run(ctx, s, async (r) => (await r.addDeck(id, d), r.vesselDecks(id)));
  }
  @RequirePermission('roro.ramp.supervise')
  @Delete('vessel-decks/:id')
  deleteDeck(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string) {
    return this.run(ctx, s, async (r) => (await r.deleteDeck(id), { ok: true }));
  }
  @RequirePermission('roro.ramp.supervise')
  @Post('vessel-lanes/bulk')
  addLanes(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const b = parse(laneBulkSchema, body);
    return this.run(ctx, s, async (r) => (await r.addLanes(b), { ok: true }));
  }
  @RequirePermission('roro.ramp.supervise')
  @Patch('vessel-lanes/:id')
  updateLane(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const sent = new Set(Object.keys((body ?? {}) as object));
    const u = Object.fromEntries(Object.entries(parse(vesselLaneUpdateSchema, body)).filter(([k]) => sent.has(k)));
    return this.run(ctx, s, async (r) => (await r.updateLane(id, u), { ok: true }));
  }
  @RequirePermission('roro.ramp.supervise')
  @Delete('vessel-lanes/:id')
  deleteLane(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string) {
    return this.run(ctx, s, async (r) => (await r.deleteLane(id), { ok: true }));
  }

  // ---------------------------------------------------------------- MAFI e peação
  @RequirePermission('roro.view')
  @Get('vehicles/:id/mafi')
  mafi(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string) {
    return this.run(ctx, s, (r) => r.mafi(id));
  }
  @RequirePermission('roro.tally')
  @Post('vehicles/:id/mafi')
  stack(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const m = parse(mafiSchema, body);
    return this.run(ctx, s, async (r) => (await r.stack(id, m.parentId, m.level), r.mafi(id)));
  }
  @RequirePermission('roro.tally')
  @Delete('vehicles/:id/mafi')
  unstack(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string) {
    return this.run(ctx, s, async (r) => (await r.unstack(id), r.mafi(id)));
  }
  @RequirePermission('roro.tally')
  @Post('vehicles/:id/lashing')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 2 } }))
  async lashing(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @UploadedFile() file: Upload | undefined, @Body() body: unknown) {
    const { notes } = parse(lashingSchema, body);
    const stored = file?.buffer?.length ? await this.storage.save(ctx.tenantId, 'roro-lashing', file) : null;
    return this.run(ctx, s, async (r) => (await r.lashing(id, notes, stored ? { key: stored.key, name: stored.fileName } : null), r.mafi(id)));
  }
  @RequirePermission('roro.view')
  @Get('vehicles/:id/lashing-file')
  async lashingFile(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.run(ctx, s, (r) => r.lashingFile(id));
    sendFileHeaders(res, f.key.endsWith('.pdf') ? 'application/pdf' : `image/${f.key.split('.').pop() === 'jpg' ? 'jpeg' : f.key.split('.').pop()}`, f.name);
    return new StreamableFile(this.storage.open(ctx.tenantId, f.key));
  }

  // ---------------------------------------------------------------- documentos
  /** Plano de estiva (para o navio e para o porto de descarga). */
  @RequirePermission('roro.view')
  @Get('ramp/visits/:id/stowage.pdf')
  async stowagePdf(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string, @Res({ passthrough: true }) res: Response) {
    const t = this.t(ctx);
    const p = await this.run(ctx, s, (r) => r.deckPlan(id));
    const n = (x: number) => new Intl.NumberFormat(ctx.locale).format(x);
    const pdf = this.pdf(ctx, `${t('roro.ramp.stowagePlan')} · ${p.vessel}`);
    pdf.title(`${t('roro.ramp.stowagePlan')} — ${p.vessel}`);
    pdf.facts([
      [t('roro.ramp.units'), n(p.totals.units)],
      [t('roro.ramp.weightT'), n(p.totals.weightT)],
      [t('roro.ramp.cg'), p.totals.cgHeightM == null ? '—' : `${n(p.totals.cgHeightM)} m`],
      [t('roro.ramp.unstowed'), n(p.unstowed.length)],
    ]);
    for (const d of p.decks) {
      const vs = d.lanes.flatMap((l) => l.vehicles.map((v) => [l.hold, l.code, v.vin, [v.make, v.model].filter(Boolean).join(' '), v.pod ?? '', v.facing === 'fwd' ? t('roro.ramp.facing.fwd') : t('roro.ramp.facing.aft')]));
      if (!vs.length) continue;
      pdf.heading(`${t('roro.ramp.deck')} ${d.deckNo}${d.name ? ` · ${d.name}` : ''} — ${d.holds.map((h) => `${h.hold}: ${h.units} / ${n(h.weightT)} t${h.full ? ` (${t('roro.ramp.holdFull')})` : ''}`).join(' · ')}`);
      pdf.table(
        [
          { title: t('roro.ramp.hold'), width: 0.08 },
          { title: t('roro.ramp.lane'), width: 0.12 },
          { title: 'VIN', width: 0.24 },
          { title: t('roro.col.vehicle'), width: 0.32 },
          { title: 'POD', width: 0.1 },
          { title: t('roro.ramp.facingLabel'), width: 0.14 },
        ],
        vs,
      );
    }
    if (p.textual.length) {
      pdf.heading(t('roro.ramp.textual'));
      pdf.table(
        [
          { title: 'VIN', width: 0.3 },
          { title: t('roro.col.vehicle'), width: 0.3 },
          { title: t('roro.ramp.deck'), width: 0.15 },
          { title: t('roro.ramp.hold'), width: 0.15 },
          { title: 'POD', width: 0.1 },
        ],
        p.textual.map((v) => [v.vin, v.make ?? '', v.deck ?? '', v.hold ?? '', v.pod ?? '']),
      );
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName(`plano-de-estiva-${p.vessel}.pdf`)}"`);
    return new StreamableFile(pdf.toBuffer());
  }

  /** Plano de estiva em CSV, para enviar ao porto de descarga antes da atracação. */
  @RequirePermission('roro.view')
  @Get('ramp/visits/:id/stowage.csv')
  async stowageCsv(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', vid) id: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.run(ctx, s, (r) => r.deckPlan(id));
    const rows = [['VIN', 'POD', 'DECK', 'HOLD', 'LANE', 'FACING', 'MAKE', 'MODEL']];
    for (const d of p.decks) for (const l of d.lanes) for (const v of l.vehicles) rows.push([v.vin, v.pod ?? '', String(d.deckNo), l.hold, l.code, v.facing.toUpperCase(), v.make ?? '', v.model ?? '']);
    for (const v of p.textual) rows.push([v.vin, v.pod ?? '', v.deck ?? '', v.hold ?? '', '', '', v.make ?? '', '']);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName(`estiva-${p.vessel}.csv`)}"`);
    return '﻿' + rows.map((r) => r.map((c) => (/[;"\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(';')).join('\r\n') + '\r\n';
  }

  /** Recibo de chaves da descarga: quem entregou (navio) e quem recebeu (terminal). */
  @RequirePermission('roro.view')
  @Get('ramp/ops/:id/key-receipt.pdf')
  async keyReceipt(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string, @Res({ passthrough: true }) res: Response) {
    const t = this.t(ctx);
    const { b, rows } = await this.run(ctx, s, async (r) => ({ b: await r.board(id), rows: await r.tallies(id) }));
    const keys = await this.tdb.run(ctx, async (db) =>
      new Map((await db.query(`SELECT id, key_tag, key_count, no_key FROM cargo_vehicles WHERE id = ANY ($1)`, [rows.map((x) => x.vehicleId)])).rows.map((k) => [k.id, k])),
    );
    const when = this.when(ctx);
    const pdf = this.pdf(ctx, `${t('roro.ramp.keyReceipt')} · ${b.vessel}`);
    pdf.title(`${t('roro.ramp.keyReceipt')} — ${b.vessel}`);
    pdf.facts([
      [t('roro.ramp.operation'), t(`roro.ramp.ops.${b.op.operation}`)],
      [t('roro.ramp.vehicles'), String(rows.length)],
      [t('roro.ramp.started'), when(b.op.startedAt)],
      [t('roro.ramp.keysTotal'), String(rows.reduce((a, r) => a + Number(keys.get(r.vehicleId)?.key_count ?? 0), 0))],
    ]);
    pdf.table(
      [
        { title: 'VIN', width: 0.25 },
        { title: t('roro.col.vehicle'), width: 0.25 },
        { title: t('roro.fields.keyTag'), width: 0.15 },
        { title: t('roro.ramp.keys'), width: 0.1, align: 'right' },
        { title: t('roro.ramp.gang'), width: 0.08 },
        { title: t('roro.ramp.at'), width: 0.17 },
      ],
      rows
        .slice()
        .reverse()
        .map((r) => {
          const k = keys.get(r.vehicleId);
          return [r.vin, [r.make, r.model].filter(Boolean).join(' '), k?.no_key ? t('roro.fields.noKey') : k?.key_tag ?? '', k?.no_key ? '0' : String(k?.key_count ?? ''), r.gang ?? '', when(r.at)];
        }),
    );
    pdf.space(30);
    pdf.line(`${t('roro.ramp.deliveredBy')}: ______________________________     ${t('roro.ramp.receivedBy')}: ______________________________`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName(`recibo-de-chaves-${b.visitRef}.pdf`)}"`);
    return new StreamableFile(pdf.toBuffer());
  }

  /** Relatório da operação (descarga ou embarque): totais, gangues, marcas, exceções e unidades. */
  @RequirePermission('roro.view')
  @Get('ramp/ops/:id/report.pdf')
  async report(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', oid) id: string, @Res({ passthrough: true }) res: Response) {
    const t = this.t(ctx);
    const { b, rows, ex } = await this.run(ctx, s, async (r) => ({ b: await r.board(id), rows: await r.tallies(id), ex: await r.exceptions(id) }));
    const when = this.when(ctx);
    const n = (x: number | null) => (x == null ? '—' : new Intl.NumberFormat(ctx.locale).format(x));
    const pdf = this.pdf(ctx, `${t('roro.ramp.opReport')} · ${b.vessel}`);
    pdf.title(`${t(`roro.ramp.ops.${b.op.operation}`)} — ${b.vessel}`);
    pdf.facts([
      [t('roro.ramp.rampMode'), t(`roro.ramp.modes.${b.op.rampMode}`)],
      [t('roro.ramp.berth'), b.op.berth ?? '—'],
      [t('roro.ramp.started'), when(b.op.startedAt)],
      [t('roro.ramp.closed'), b.op.closedAt ? when(b.op.closedAt) : '—'],
      [t('roro.ramp.planned'), n(b.planned)],
      [t('roro.ramp.done'), n(b.done)],
      [t('roro.ramp.remaining'), n(b.remaining)],
      [t('roro.ramp.rate'), n(b.ratePerHour)],
      [t('roro.ramp.damages'), n(b.damages)],
      [t('roro.ramp.exceptions'), n(ex.length)],
    ]);
    pdf.heading(t('roro.ramp.byGang'));
    pdf.line(b.byGang.map((g) => `${g.gang}: ${g.n}`).join(' · ') || '—');
    pdf.heading(t('roro.ramp.byMake'));
    pdf.line(b.byMake.map((m) => `${m.make}: ${m.n}/${m.planned}`).join(' · ') || '—');
    if (ex.length) {
      pdf.heading(t('roro.ramp.exceptions'));
      pdf.table(
        [
          { title: t('roro.ramp.exceptionKind'), width: 0.2 },
          { title: t('roro.ramp.read'), width: 0.25 },
          { title: t('roro.ramp.detail'), width: 0.25 },
          { title: t('roro.col.status'), width: 0.15 },
          { title: t('roro.ramp.at'), width: 0.15 },
        ],
        ex.map((e) => [t(`roro.ramp.kinds.${e.kind}`), e.vin ?? e.read, e.detail ?? e.notes ?? '', t(`roro.ramp.exStatus.${e.status}`), when(e.createdAt)]),
      );
    }
    pdf.heading(t('roro.ramp.vehicles'));
    pdf.table(
      [
        { title: 'VIN', width: 0.23 },
        { title: t('roro.col.vehicle'), width: 0.25 },
        { title: 'POD', width: 0.1 },
        { title: t('roro.ramp.gang'), width: 0.08 },
        { title: t('roro.ramp.driver'), width: 0.17 },
        { title: t('roro.ramp.at'), width: 0.17 },
      ],
      rows
        .slice()
        .reverse()
        .map((r) => [r.vin, [r.make, r.model].filter(Boolean).join(' '), r.pod ?? '', r.gang ?? '', r.driver ?? '', when(r.at)]),
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName(`operacao-${b.op.operation}-${b.visitRef}.pdf`)}"`);
    return new StreamableFile(pdf.toBuffer());
  }

  private t(ctx: RequestContext) {
    return (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
  }
  private when(ctx: RequestContext) {
    return (d: string | null) => (d ? new Intl.DateTimeFormat(ctx.locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(d)) : '—');
  }
  private pdf(ctx: RequestContext, header: string) {
    const t = this.t(ctx);
    return new PdfReport(`Docka · ${header}`, `${t('roro.manifest.generatedAt')} ${this.when(ctx)(new Date().toISOString())}`, (p, total) => t('roro.manifest.page', { p, total }));
  }
}

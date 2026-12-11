import { Body, Controller, Delete, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import {
  UPLOAD_MAX_BYTES,
  answersSchema,
  caseListSchema,
  caseSchema,
  caseUpdateSchema,
  damageCodeSchema,
  inspectionDamageSchema,
  inspectionListSchema,
  inspectionReviewSchema,
  inspectionStartSchema,
  labelOf,
  submitSchema,
  templateSchema,
  visibleItems,
  type Answer,
  type DamageCode,
  type TemplateItem,
} from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { PdfReport } from '../common/pdf';
import { FileStorage, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { sendFileHeaders } from '../drivers/drivers.controller';
import { SurveyRepository, caseNotFound, inspectionNotFound } from './survey.repository';

const iid = new ParseUUIDPipe({ exceptionFactory: inspectionNotFound });
const cid = new ParseUUIDPipe({ exceptionFactory: caseNotFound });
const anyId = new ParseUUIDPipe({ exceptionFactory: () => new AppError('errors.notFound', HttpStatus.NOT_FOUND) });
const kpiQuery = z.object({
  facilityId: z.string().uuid('roro.errors.notRoroFacility'),
  visitId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
  make: z.string().trim().max(60).optional().transform((v) => v || null),
});
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');
const upload = FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 2 } });

/** Ro-Ro R4: vistoria de avarias / PDI, modelos, códigos AIAG/ECG, laudo em PDF e casos de avaria. */
@Controller('roro')
export class SurveyController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
    private readonly storage: FileStorage,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: SurveyRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new SurveyRepository(db, s?.permissions ?? [], s?.userId ?? null)));
  }
  private async image(ctx: RequestContext, folder: string, file: Upload | undefined) {
    const stored = await this.storage.save(ctx.tenantId, folder, file);
    if (!stored.contentType.startsWith('image/')) throw new AppError('roro.survey.errors.imageOnly', HttpStatus.BAD_REQUEST, { file: 'roro.survey.errors.imageOnly' });
    return stored;
  }

  // ---------------------------------------------------------------- códigos e modelos
  @RequirePermission('roro.view')
  @Get('survey/codes')
  codes(@Ctx() ctx: RequestContext, @CurrentSession() s: Session) {
    return this.run(ctx, s, (r) => r.codes());
  }
  @RequirePermission('roro.review')
  @Post('survey/codes')
  saveCode(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const c = parse(damageCodeSchema, body);
    return this.run(ctx, s, async (r) => (await r.saveCode(c), r.codes()));
  }
  @RequirePermission('roro.view')
  @Get('survey/templates')
  templates(@Ctx() ctx: RequestContext, @CurrentSession() s: Session) {
    return this.run(ctx, s, (r) => r.templates());
  }
  @RequirePermission('roro.review')
  @Post('survey/templates')
  addTemplate(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const t = parse(templateSchema, body);
    return this.run(ctx, s, async (r) => {
      const id = await r.saveTemplate(null, t as never);
      return (await r.templates()).find((x) => x.id === id);
    });
  }
  @RequirePermission('roro.review')
  @Put('survey/templates/:id')
  saveTemplate(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Body() body: unknown) {
    const t = parse(templateSchema, body);
    return this.run(ctx, s, async (r) => (await r.saveTemplate(id, t as never), (await r.templates()).find((x) => x.id === id)));
  }

  // ---------------------------------------------------------------- vistorias
  @RequirePermission('roro.view')
  @Get('inspections')
  list(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(inspectionListSchema, q);
    return this.run(ctx, s, (r) => r.list(x));
  }
  @RequirePermission('roro.view')
  @Get('inspections/kpis')
  kpis(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(kpiQuery, q);
    return this.run(ctx, s, (r) => r.kpis(x.facilityId, x.visitId, x.make));
  }
  @RequirePermission('roro.view')
  @Get('inspections/:id')
  get(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string) {
    return this.run(ctx, s, (r) => r.get(id));
  }
  @RequirePermission('roro.inspect')
  @Post('inspections')
  start(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(inspectionStartSchema, body);
    return this.run(ctx, s, async (r) => r.get(await r.start(x)));
  }
  @RequirePermission('roro.inspect')
  @Put('inspections/:id/answers')
  answers(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string, @Body() body: unknown) {
    const { answers } = parse(answersSchema, body);
    return this.run(ctx, s, async (r) => (await r.saveAnswers(id, answers as Record<string, Answer>), r.get(id)));
  }
  @RequirePermission('roro.inspect')
  @Post('inspections/:id/damages')
  addDamage(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string, @Body() body: unknown) {
    const d = parse(inspectionDamageSchema, body);
    return this.run(ctx, s, async (r) => (await r.addDamage(id, d), r.get(id)));
  }
  @RequirePermission('roro.inspect')
  @Delete('inspection-damages/:id')
  deleteDamage(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string) {
    return this.run(ctx, s, async (r) => r.get(await r.deleteDamage(id)));
  }
  @RequirePermission('roro.inspect')
  @Post('inspection-damages/:id/photos')
  @UseInterceptors(upload)
  async addPhoto(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @UploadedFile() file: Upload | undefined) {
    const f = await this.image(ctx, 'roro-damage', file);
    return this.run(ctx, s, async (r) => r.get(await r.addPhoto(id, { key: f.key, name: f.fileName })));
  }
  @RequirePermission('roro.inspect')
  @Delete('inspection-damages/:id/photos')
  removePhoto(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', anyId) id: string, @Query('key') key: string) {
    return this.run(ctx, s, async (r) => r.get(await r.removePhoto(id, String(key ?? ''))));
  }
  @RequirePermission('roro.inspect')
  @Post('inspections/:id/signature/:who')
  @UseInterceptors(upload)
  async sign(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string, @Param('who') who: string, @UploadedFile() file: Upload | undefined) {
    if (who !== 'inspector' && who !== 'driver') throw new AppError('errors.notFound', HttpStatus.NOT_FOUND);
    const f = await this.image(ctx, 'roro-signatures', file);
    return this.run(ctx, s, async (r) => (await r.sign(id, who, f.key), r.get(id)));
  }
  @RequirePermission('roro.inspect')
  @Post('inspections/:id/submit')
  submit(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string, @Body() body: unknown) {
    const x = parse(submitSchema, body);
    return this.run(ctx, s, async (r) => (await r.submit(id, x), r.get(id)));
  }
  @RequirePermission('roro.review')
  @Post('inspections/:id/review')
  review(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string, @Body() body: unknown) {
    const x = parse(inspectionReviewSchema, body);
    return this.run(ctx, s, async (r) => (await r.review(id, x), r.get(id)));
  }
  @RequirePermission('roro.view')
  @Get('inspections/:id/file')
  async file(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string, @Query('key') key: string, @Res({ passthrough: true }) res: Response) {
    const k = await this.run(ctx, s, (r) => r.fileKey(id, String(key ?? '')));
    const ext = k.split('.').pop();
    sendFileHeaders(res, ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg', k.split('/').pop()!);
    return new StreamableFile(this.storage.open(ctx.tenantId, k));
  }

  /** Laudo de vistoria em PDF: contexto, checklist, avarias com fotos e assinaturas. */
  @RequirePermission('roro.view')
  @Get('inspections/:id/report.pdf')
  async report(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', iid) id: string, @Res({ passthrough: true }) res: Response) {
    const t = (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
    const when = (d: string | null) => (d ? new Intl.DateTimeFormat(ctx.locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(d)) : '—');
    const { x, codes, signs } = await this.run(ctx, s, async (r) => ({ x: await r.get(id), codes: await r.codes(), signs: await r.signKeys(id) }));
    const code = (kind: string, c: string) => {
      const f = codes.find((y: DamageCode) => y.kind === kind && y.code === c);
      return f ? `${c} ${f.label[ctx.locale] ?? f.label['pt-BR'] ?? ''}` : c;
    };
    const read = async (key: string | null) => {
      if (!key) return null;
      try {
        return await this.storage.readRaw(ctx.tenantId, key);
      } catch {
        return null;
      }
    };
    const answer = (i: TemplateItem, v: Answer | undefined) => {
      if (v === undefined || v === null || v === '') return '—';
      if (i.type === 'okdamage') return t(`roro.survey.okdamage.${v === 'damage' ? 'damage' : 'ok'}`);
      if (i.type === 'yesno') return t(v ? 'roro.survey.yes' : 'roro.survey.no');
      if (i.type === 'choice') return labelOf(i.options?.find((o) => o.value === v)?.label, ctx.locale) || String(v);
      return `${v}${i.unit ? ` ${i.unit}` : ''}`;
    };
    const pdf = new PdfReport(`Docka · ${t('roro.survey.reportTitle')} ${x.number}`, `${t('roro.manifest.generatedAt')} ${when(new Date().toISOString())}`, (p, total) =>
      t('roro.manifest.page', { p, total }),
    );
    pdf.title(`${t('roro.survey.reportTitle')} ${x.number}`);
    pdf.facts([
      ['VIN', x.vin],
      [t('roro.col.vehicle'), [x.make, x.model].filter(Boolean).join(' ') || '—'],
      [t('roro.survey.moment'), t(`roro.survey.moments.${x.moment}`)],
      [t('roro.survey.template'), x.templateName],
      [t('roro.fields.vessel'), x.vessel ?? '—'],
      [t('roro.survey.status'), t(`roro.survey.statuses.${x.status}`)],
      [t('roro.survey.inspector'), x.inspector ?? '—'],
      [t('roro.survey.startedAt'), when(x.startedAt)],
      [t('roro.survey.submittedAt'), when(x.submittedAt)],
      [t('roro.survey.reviewedBy'), x.reviewedBy ? `${x.reviewedBy} · ${when(x.reviewedAt)}` : '—'],
    ]);
    pdf.heading(t('roro.survey.checklist'));
    pdf.table(
      [
        { title: t('roro.survey.item'), width: 0.6 },
        { title: t('roro.survey.answer'), width: 0.4 },
      ],
      visibleItems(x.items, x.answers).map((i) => [labelOf(i.label, ctx.locale), answer(i, x.answers[i.key])]),
    );
    pdf.heading(t('roro.survey.damagesN', { n: x.damageList.length }));
    if (!x.damageList.length) pdf.line(t('roro.survey.noDamages'));
    let skipped = 0;
    for (const [n, d] of x.damageList.entries()) {
      pdf.line(
        `${n + 1}. ${code('area', d.areaCode)} · ${code('type', d.typeCode)} · ${code('severity', d.severityCode)}${d.sizeCm ? ` · ${d.sizeCm} cm` : ''}${d.notes ? ` — ${d.notes}` : ''}${d.caseNumber ? ` (${d.caseNumber})` : ''}`,
        9.5,
        true,
      );
      const photos = (await Promise.all(d.photos.map((p) => read(p.key)))).filter((b): b is Buffer => !!b);
      const placed = photos.length ? pdf.images(photos.map((b, k) => ({ buf: b, caption: `${n + 1}.${k + 1}` })), 100) : 0;
      skipped += photos.length - placed;
    }
    if (skipped) pdf.line(t('roro.survey.photosSkipped', { n: skipped }), 8);
    pdf.heading(t('roro.survey.signatures'));
    const sigs: { buf: Buffer; caption: string }[] = [];
    const si = await read(signs.inspector_sign_key);
    const sd = await read(signs.driver_sign_key);
    if (si) sigs.push({ buf: si, caption: `${t('roro.survey.inspector')}: ${x.inspector ?? ''}` });
    if (sd) sigs.push({ buf: sd, caption: `${t('roro.survey.driver')}: ${x.driverName ?? ''}${x.driverDoc ? ` (${x.driverDoc})` : ''}` });
    if (!sigs.length || !pdf.images(sigs, 60)) pdf.line(t('roro.survey.noSignature'));
    if (x.holdApplied) pdf.line(t('roro.survey.holdApplied'), 9, true);
    if (x.reviewNotes) pdf.line(`${t('roro.survey.reviewNotes')}: ${x.reviewNotes}`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName(`laudo-${x.number}-${x.vin}.pdf`)}"`);
    return new StreamableFile(pdf.toBuffer());
  }

  // ---------------------------------------------------------------- casos de avaria
  @RequirePermission('roro.view')
  @Get('damage-cases')
  cases(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(caseListSchema, q);
    return this.run(ctx, s, (r) => r.cases(x));
  }
  @RequirePermission('roro.view')
  @Get('damage-cases/:id')
  getCase(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', cid) id: string) {
    return this.run(ctx, s, (r) => r.getCase(id));
  }
  @RequirePermission('roro.repair')
  @Post('damage-cases')
  openCase(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(caseSchema, body);
    return this.run(ctx, s, async (r) => r.getCase(await r.openCase(x)));
  }
  @RequirePermission('roro.repair')
  @Patch('damage-cases/:id')
  updateCase(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', cid) id: string, @Body() body: unknown) {
    const sent = new Set(Object.keys((body ?? {}) as object));
    const u = Object.fromEntries(Object.entries(parse(caseUpdateSchema, body)).filter(([k]) => sent.has(k)));
    return this.run(ctx, s, async (r) => (await r.updateCase(id, u), r.getCase(id)));
  }
}

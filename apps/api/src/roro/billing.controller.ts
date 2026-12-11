import { Body, Controller, Get, Headers, HttpStatus, Logger, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  CHARGE_DOCS,
  chargeLotSchema,
  chargeLotsSchema,
  closureBilledSchema,
  closureCancelSchema,
  closureListSchema,
  trackSchema,
  type ChargeDoc,
  type ClosureDetail,
} from '@docka/shared';
import { Ctx, CurrentSession, Public, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { I18nService } from '../common/i18n.service';
import { PdfReport } from '../common/pdf';
import { writeXlsx, type Cell } from '../common/xlsx';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { EdiExchange } from '../integrations/exchange';
import { BillingRepository, closureNotFound } from './billing.repository';

const cid = new ParseUUIDPipe({ exceptionFactory: closureNotFound });
const docQuery = z.object({ type: z.enum(CHARGE_DOCS), format: z.enum(['pdf', 'xlsx']).default('pdf') });
const DOC_KEYS: Record<ChargeDoc, string> = { summary: 'roro.billing.docs.summary', chassis: 'roro.billing.docs.chassis', extra: 'roro.billing.docs.extra' };

/** Linhas dos documentos do Fatura Fácil (mesmos nomes da TABELA TIPO DOC EMITIDOS), em PDF ou planilha. */
export function chargeDoc(c: ClosureDetail, type: ChargeDoc, t: (k: string, v?: Record<string, unknown>) => string, locale: string) {
  const d = (s: string | null) => (s ? s.split('-').reverse().join('/') : '—');
  const n = (x: number) => new Intl.NumberFormat(locale).format(x);
  const item = (kind: string, code: string | null) => (kind === 'service' ? t(`roro.services.steps.${code}`) : t(`roro.billing.kinds.${kind}`));
  if (type === 'summary') {
    const s = c.summary;
    const rows: Cell[][] = [
      [t('roro.billing.kinds.handling_discharge'), s.handlingDischarge, t('roro.billing.units.unit')],
      [t('roro.billing.kinds.handling_load'), s.handlingLoad, t('roro.billing.units.unit')],
      [t('roro.billing.vehicleDays'), s.vehicleDays, t('roro.billing.units.day')],
      [t('roro.billing.kinds.storage'), s.excessDays, t('roro.billing.units.day')],
      [t('roro.billing.kinds.pdi'), s.pdi, t('roro.billing.units.unit')],
      ...Object.entries(s.services).map(([k, q]) => [t(`roro.services.steps.${k}`), q, t('roro.billing.units.unit')] as Cell[]),
    ].filter((r) => Number(r[1]) > 0 || r[0] === t('roro.billing.kinds.storage'));
    return { head: [t('roro.billing.item'), t('roro.billing.qty'), t('roro.billing.unit')], widths: [0.6, 0.2, 0.2], xw: [44, 12, 12], rows, pdfRows: rows.map((r) => [String(r[0]), n(Number(r[1])), String(r[2])]) };
  }
  const byVin = new Map<string, ClosureDetail['lines']>();
  for (const l of c.lines) byVin.set(l.vin, [...(byVin.get(l.vin) ?? []), l]);
  if (type === 'chassis') {
    const rows: Cell[][] = [...byVin.entries()].map(([vin, ls]) => {
      const st = ls.find((l) => l.kind === 'storage');
      const data = (st?.data ?? {}) as Record<string, unknown>;
      return [
        vin,
        [ls[0].make, ls[0].model].filter(Boolean).join(' '),
        ls.some((l) => l.kind === 'handling_discharge') ? 1 : 0,
        ls.some((l) => l.kind === 'handling_load') ? 1 : 0,
        d((data.arrived as string) ?? null),
        d((data.departed as string) ?? null),
        (data.days as number) ?? '',
        (data.freeDays as number) ?? '',
        st?.qty ?? 0,
        st ? `${d(st.from)} – ${d(st.to)}` : '',
      ];
    });
    const head = [
      'VIN', t('roro.col.vehicle'), t('roro.billing.short.discharge'), t('roro.billing.short.load'), t('roro.billing.arrived'), t('roro.billing.departed'),
      t('roro.billing.days'), t('roro.billing.freeDays'), t('roro.billing.excess'), t('roro.billing.period'),
    ];
    return {
      head,
      widths: [0.17, 0.15, 0.06, 0.06, 0.1, 0.1, 0.07, 0.07, 0.08, 0.14],
      xw: [20, 22, 9, 9, 12, 12, 8, 9, 10, 24],
      rows,
      pdfRows: rows.map((r) => r.map((x) => (x == null ? '' : String(x)))),
    };
  }
  const rows: Cell[][] = c.lines
    .filter((l) => l.kind === 'service' || l.kind === 'pdi' || l.kind === 'storage')
    .map((l) => [
      l.vin,
      item(l.kind, l.code),
      l.qty,
      l.from === l.to ? d(l.from) : `${d(l.from)} – ${d(l.to)}`,
      String((l.data as Record<string, unknown>).order ?? (l.data as Record<string, unknown>).inspection ?? ''),
    ]);
  return {
    head: ['VIN', t('roro.billing.item'), t('roro.billing.qty'), t('roro.billing.period'), t('roro.billing.reference')],
    widths: [0.24, 0.32, 0.1, 0.2, 0.14],
    xw: [20, 34, 8, 24, 16],
    rows,
    pdfRows: rows.map((r) => r.map((x) => (x == null ? '' : String(x)))),
  };
}

/** JSON entregue ao billing (pasta e API): só quantidades. */
export function closurePayload(c: ClosureDetail) {
  return {
    id: c.id,
    number: c.number,
    facility: c.facility,
    flow: c.flow,
    blBooking: c.bl,
    vessel: c.vessel,
    payer: { name: c.payer, cnpj: c.payerCnpj },
    asOf: c.asOf,
    status: c.status,
    closedAt: c.createdAt,
    billingRef: c.billingRef,
    totals: c.summary,
    items: c.lines.map((l) => ({ vin: l.vin, kind: l.kind, code: l.code, qty: l.qty, from: l.from, to: l.to, ...l.data })),
  };
}

/** Ro-Ro R8: apuração de quantidades por lote, fechamentos e Track VIN. */
@Controller('roro/billing')
export class BillingController {
  private readonly log = new Logger('RoroBilling');
  private readonly exchange = new EdiExchange();
  constructor(
    private readonly tdb: TenantDb,
    private readonly i18n: I18nService,
  ) {}
  private run<T>(ctx: RequestContext, s: Session | undefined, work: (r: BillingRepository) => Promise<T>) {
    return this.tdb.run(ctx, (db) => work(new BillingRepository(db, s?.permissions ?? [])));
  }

  @RequirePermission('roro.view')
  @Get('track')
  track(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(trackSchema, q);
    return this.run(ctx, s, (r) => r.track(x.facilityId, x.q));
  }

  @RequirePermission('roro.billing')
  @Get('lots')
  lots(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(chargeLotsSchema, q);
    return this.run(ctx, s, (r) => r.lots(x));
  }

  @RequirePermission('roro.billing')
  @Get('lot')
  lot(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(chargeLotSchema, q);
    return this.run(ctx, s, (r) => r.lot(x.facilityId, x.key, x.asOf));
  }

  /** Fecha o lote e deixa o arquivo na pasta de saída do billing (<EDI_DIR>/<cliente>/billing/saida). */
  @RequirePermission('roro.billing')
  @Post('closures')
  async close(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown) {
    const x = parse(chargeLotSchema, body);
    const c = await this.run(ctx, s, async (r) => r.closure(await r.close(x.facilityId, x.key, x.asOf)));
    try {
      const dir = join(this.exchange.tenantDir(ctx.tenantId), 'billing', 'saida');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${c.number}.json`), JSON.stringify(closurePayload(c), null, 2));
      await this.run(ctx, s, (r) => r.fileWritten(c.id));
      c.fileWrittenAt = new Date().toISOString();
    } catch (e) {
      this.log.warn(`arquivo do fechamento ${c.number} não foi gravado: ${(e as Error).message}`);
    }
    return c;
  }

  @RequirePermission('roro.billing')
  @Get('closures')
  closures(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Query() q: unknown) {
    const x = parse(closureListSchema, q);
    return this.run(ctx, s, (r) => r.closures(x));
  }

  @RequirePermission('roro.billing')
  @Get('closures/:id')
  closure(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', cid) id: string) {
    return this.run(ctx, s, (r) => r.closure(id));
  }

  @RequirePermission('roro.billing')
  @Post('closures/:id/cancel')
  cancel(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', cid) id: string, @Body() body: unknown) {
    const x = parse(closureCancelSchema, body);
    return this.run(ctx, s, async (r) => (await r.cancel(id, x.reason), r.closure(id)));
  }

  @RequirePermission('roro.billing')
  @Post('closures/:id/billed')
  billed(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', cid) id: string, @Body() body: unknown) {
    const x = parse(closureBilledSchema, body);
    return this.run(ctx, s, async (r) => (await r.markBilled(id, x.billingRef, 'manual'), r.closure(id)));
  }

  /** RESUMO TERMINAL DE VEÍCULOS, DESCRITIVO CHASSIS e DESCRITIVO CHASSIS EXTRAORDINÁRIO, em PDF ou planilha. */
  @RequirePermission('roro.billing')
  @Get('closures/:id/doc')
  async doc(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', cid) id: string, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const { type, format } = parse(docQuery, q);
    const t = (k: string, v?: Record<string, unknown>) => this.i18n.t(ctx.locale, k, v);
    const c = await this.run(ctx, s, (r) => r.closure(id));
    const doc = chargeDoc(c, type, t, ctx.locale);
    const title = t(DOC_KEYS[type]);
    const file = `${title.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-')}-${c.number}`;
    const facts: [string, string][] = [
      [t('roro.billing.closure'), `${c.number}${c.billingRef ? ` · ${c.billingRef}` : ''}`],
      [t('roro.services.status'), t(`roro.billing.statuses.${c.status}`)],
      [t('roro.facility'), c.facility],
      [t('roro.fields.flow'), t(`roro.flows.${c.flow}`)],
      [t('roro.fields.blBooking'), c.bl ?? '—'],
      [t('roro.fields.vessel'), c.vessel ?? '—'],
      [t('roro.billing.payer'), `${c.payer ?? '—'}${c.payerCnpj ? ` · ${c.payerCnpj}` : ''}`],
      [t('roro.billing.asOf'), c.asOf.split('-').reverse().join('/')],
      [t('roro.billing.unitsLabel'), String(c.units)],
    ];
    if (format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${file}.xlsx"`);
      return new StreamableFile(writeXlsx([{ name: title.slice(0, 31), rows: [[title], ...facts, [], doc.head, ...doc.rows], widths: doc.xw }]));
    }
    const when = new Intl.DateTimeFormat(ctx.locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date());
    const pdf = new PdfReport(`Docka · ${title} ${c.number}`, `${t('roro.manifest.generatedAt')} ${when}`, (p, total) => t('roro.manifest.page', { p, total }));
    pdf.title(title);
    pdf.facts(facts);
    pdf.table(
      doc.head.map((h, i) => ({ title: String(h), width: doc.widths[i], align: type === 'summary' && i === 1 ? ('right' as const) : undefined })),
      doc.pdfRows,
      type === 'summary' ? 9 : 7.5,
    );
    pdf.line(t('roro.billing.docNote'), 8);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${file}.pdf"`);
    return new StreamableFile(pdf.toBuffer());
  }
}

/**
 * API para o sistema de billing: lê os fechamentos e confirma o lançamento.
 * Autenticação por chave (Authorization: Bearer …) criada no servidor com deploy/token-billing.mjs.
 */
@Controller('billing-api/roro')
export class BillingApiController {
  constructor(private readonly tdb: TenantDb) {}

  private async auth(header: string | undefined, ctx: RequestContext): Promise<RequestContext> {
    const token = header?.match(/^Bearer\s+(\S{20,200})$/i)?.[1];
    if (!token) throw new AppError('errors.invalidToken', HttpStatus.UNAUTHORIZED);
    const hash = createHash('sha256').update(token).digest('hex');
    const k = await this.tdb.run({ ...ctx, tenantId: '' }, async (db) => (await db.query(`SELECT * FROM integration_token_resolve($1)`, [hash])).rows[0]);
    if (!k || !k.scopes.includes('roro.billing')) throw new AppError('errors.invalidToken', HttpStatus.UNAUTHORIZED);
    return { ...ctx, tenantId: k.tenant_id, userId: null };
  }

  @Public()
  @Get('closures')
  async list(@Ctx() ctx: RequestContext, @Headers('authorization') h: string | undefined, @Query() q: Record<string, string>) {
    const c = await this.auth(h, ctx);
    const x = parse(
      z.object({ status: z.enum(['closed', 'billed', 'cancelled', 'all']).default('closed'), since: z.string().datetime({ offset: true }).optional() }),
      q,
    );
    return this.tdb.run(c, async (db) => {
      const r = new BillingRepository(db, []);
      const rows = await r.closures({ facilityId: null, status: x.status, q: null, since: x.since ?? null, limit: 500 });
      return Promise.all(rows.reverse().map(async (row) => closurePayload(await r.closure(row.id))));
    });
  }

  @Public()
  @Get('closures/:id')
  async one(@Ctx() ctx: RequestContext, @Headers('authorization') h: string | undefined, @Param('id', cid) id: string) {
    const c = await this.auth(h, ctx);
    return this.tdb.run(c, async (db) => closurePayload(await new BillingRepository(db, []).closure(id)));
  }

  /** Confirma que o fechamento foi lançado no billing (com o número de lá). Repetir a mesma confirmação não muda nada. */
  @Public()
  @Post('closures/:id/ack')
  async ack(@Ctx() ctx: RequestContext, @Headers('authorization') h: string | undefined, @Param('id', cid) id: string, @Body() body: unknown) {
    const c = await this.auth(h, ctx);
    const x = parse(closureBilledSchema, body);
    return this.tdb.run(c, async (db) => {
      const r = new BillingRepository(db, []);
      await r.markBilled(id, x.billingRef, 'api');
      return closurePayload(await r.closure(id));
    });
  }
}

import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import {
  EDI_FILE_TABS,
  MESSAGE_TABS,
  codecoSchema,
  connectorInputSchema,
  mappingInputSchema,
  messageActionSchema,
  pollSchema,
  type CodecoResult,
  type ConnectorCard,
  type EdiFileDetail,
  type EdiFilePage,
  type IntegrationMessageDetail,
  type IntegrationMessagePage,
  type IntegrationOverview,
  type PollResult,
  type TestResult,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import type { UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { sendFileHeaders } from '../drivers/drivers.controller';
import { parseInterchange } from './edifact';
import { fileNotFound } from './edi-engine';
import { connectorNotFound, messageNotFound } from './integrations.repository';
import { IntegrationsService } from './integrations.service';

const EDI_MAX_BYTES = 5 * 1024 * 1024;
const overviewQuery = z.object({ facilityId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null) });
const filesQuery = z.object({
  tab: z.enum(EDI_FILE_TABS).optional().default('all'),
  q: z.string().trim().max(60).optional().default(''),
  connectorId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
});
const messagesQuery = z.object({
  tab: z.enum(MESSAGE_TABS).optional().default('all'),
  system: z.string().trim().max(20).optional().or(z.literal('')).transform((v) => v || null),
});
const uploadMeta = z.object({ partnerId: z.string().uuid('validation.required') });
const connectorId = new ParseUUIDPipe({ exceptionFactory: () => connectorNotFound() });
const fileId = new ParseUUIDPipe({ exceptionFactory: () => fileNotFound() });
const msgId = new ParseUUIDPipe({ exceptionFactory: () => messageNotFound() });

/**
 * Integrações e EDI: conectores, arquivos EDI dos armadores (COPARN → bookings; CODECO e APERAK de volta),
 * mensagens com TOS/WMS/GOS e filas do broker.
 */
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly svc: IntegrationsService,
  ) {}

  @RequirePermission('integrations.view')
  @Get()
  overview(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<IntegrationOverview> {
    const { facilityId } = parse(overviewQuery, q);
    return this.tdb.run(ctx, (db) => this.svc.repo(db, ctx).overview(facilityId, this.svc.pollSeconds));
  }

  /* ---------------- conectores ---------------- */

  @RequirePermission('integrations.manage')
  @Post('connectors')
  createConnector(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<ConnectorCard> {
    const c = parse(connectorInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = this.svc.repo(db, ctx);
      return repo.connector(await repo.saveConnector(null, c));
    });
  }

  @RequirePermission('integrations.manage')
  @Patch('connectors/:id')
  updateConnector(@Ctx() ctx: RequestContext, @Param('id', connectorId) id: string, @Body() body: unknown): Promise<ConnectorCard> {
    const c = parse(connectorInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = this.svc.repo(db, ctx);
      await repo.saveConnector(id, c);
      return repo.connector(id);
    });
  }

  @RequirePermission('integrations.manage')
  @Post('connectors/:id/pause')
  pause(@Ctx() ctx: RequestContext, @Param('id', connectorId) id: string): Promise<ConnectorCard> {
    return this.tdb.run(ctx, async (db) => {
      const repo = this.svc.repo(db, ctx);
      await repo.setPaused(id, true);
      return repo.connector(id);
    });
  }

  @RequirePermission('integrations.manage')
  @Post('connectors/:id/resume')
  resume(@Ctx() ctx: RequestContext, @Param('id', connectorId) id: string): Promise<ConnectorCard> {
    return this.tdb.run(ctx, async (db) => {
      const repo = this.svc.repo(db, ctx);
      await repo.setPaused(id, false);
      return repo.connector(id);
    });
  }

  @RequirePermission('integrations.manage')
  @Post('connectors/:id/test')
  test(@Ctx() ctx: RequestContext, @Param('id', connectorId) id: string): Promise<TestResult> {
    return this.svc.test(ctx, id);
  }

  @RequirePermission('integrations.manage')
  @Post('poll')
  poll(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<PollResult> {
    const { connectorId: id } = parse(pollSchema, body ?? {});
    return this.svc.poll(ctx, id, true);
  }

  @RequirePermission('integrations.manage')
  @Post('codeco')
  codeco(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CodecoResult> {
    const { connectorId: id } = parse(codecoSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const partner = (await db.query(`SELECT id FROM edi_partners WHERE connector_id = $1 AND active`, [id])).rows[0];
      if (!partner) throw connectorNotFound();
      return this.svc.engine(db, ctx).codeco(partner.id);
    });
  }

  /* ---------------- arquivos EDI ---------------- */

  @RequirePermission('integrations.view')
  @Get('edi-files')
  files(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<EdiFilePage> {
    const x = parse(filesQuery, q);
    return this.tdb.run(ctx, (db) => this.svc.repo(db, ctx).files(x.tab, x.q, x.connectorId));
  }

  @RequirePermission('integrations.view')
  @Get('edi-files/:id')
  file(@Ctx() ctx: RequestContext, @Param('id', fileId) id: string): Promise<EdiFileDetail> {
    return this.tdb.run(ctx, async (db) => {
      let lines: string[] = [];
      try {
        const { buffer } = await this.svc.engine(db, ctx).raw(id);
        lines = parseInterchange(buffer.toString('latin1')).segments.map((s) => s.raw);
        if (!lines.length) lines = buffer.toString('latin1').split(/\r?\n/);
      } catch (e) {
        if ((e as AppError).code !== 'files.notFound' && (e as AppError).code !== 'integrations.errors.fileNotFound') throw e;
      }
      return this.svc.repo(db, ctx).file(id, lines.slice(0, 5000));
    });
  }

  @RequirePermission('integrations.view')
  @Get('edi-files/:id/raw')
  async raw(@Ctx() ctx: RequestContext, @Param('id', fileId) id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const f = await this.tdb.run(ctx, (db) => this.svc.engine(db, ctx).raw(id));
    sendFileHeaders(res, 'text/plain; charset=iso-8859-1', f.name);
    res.setHeader('Content-Disposition', `attachment; filename="${f.name.replace(/[^\x20-\x7e]/g, '_')}"`);
    return new StreamableFile(f.buffer);
  }

  /** Envio manual de um arquivo do parceiro (quando ele manda por e-mail, por exemplo). */
  @RequirePermission('integrations.manage')
  @Post('edi-files')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: EDI_MAX_BYTES, files: 1, fields: 3 } }))
  upload(@Ctx() ctx: RequestContext, @UploadedFile() file: Upload | undefined, @Body() body: unknown): Promise<{ fileId: string; duplicate: boolean }> {
    const { partnerId } = parse(uploadMeta, body);
    if (!file?.buffer?.length) throw new AppError('files.required', HttpStatus.BAD_REQUEST, { file: 'files.required' });
    if (!/^(UNA|UNB)/.test(file.buffer.subarray(0, 64).toString('latin1').replace(/^[﻿\s]+/, ''))) {
      throw new AppError('integrations.errors.notEdifact', HttpStatus.UNSUPPORTED_MEDIA_TYPE, { file: 'integrations.errors.notEdifact' });
    }
    return this.tdb.run(ctx, (db) => this.svc.engine(db, ctx).ingest(partnerId, file.originalname, file.buffer, null));
  }

  @RequirePermission('integrations.manage')
  @Post('edi-files/:id/reprocess')
  reprocess(@Ctx() ctx: RequestContext, @Param('id', fileId) id: string): Promise<{ fileId: string }> {
    return this.tdb.run(ctx, async (db) => {
      await this.svc.engine(db, ctx).process(id, 'manual_reprocess');
      return { fileId: id };
    });
  }

  @RequirePermission('integrations.manage')
  @Post('edi-files/:id/aperak')
  aperak(@Ctx() ctx: RequestContext, @Param('id', fileId) id: string): Promise<{ fileId: string }> {
    return this.tdb.run(ctx, async (db) => ({ fileId: await this.svc.engine(db, ctx).aperak(id) }));
  }

  /** De-para (porto, tipo ISO) a partir de um erro; reprocessa o arquivo em seguida. */
  @RequirePermission('integrations.manage')
  @Post('edi-mappings')
  mapping(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<{ fileId: string }> {
    const m = parse(mappingInputSchema, body);
    return this.tdb.run(ctx, async (db) => ({ fileId: await this.svc.engine(db, ctx).addMapping(m.errorId, m.internalValue) }));
  }

  /* ---------------- mensagens ---------------- */

  @RequirePermission('integrations.view')
  @Get('messages')
  messages(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<IntegrationMessagePage> {
    const x = parse(messagesQuery, q);
    return this.tdb.run(ctx, (db) => this.svc.repo(db, ctx).messages(x.tab, x.system));
  }

  @RequirePermission('integrations.view')
  @Get('messages/:id')
  message(@Ctx() ctx: RequestContext, @Param('id', msgId) id: string): Promise<IntegrationMessageDetail> {
    return this.tdb.run(ctx, (db) => this.svc.repo(db, ctx).message(id));
  }

  @RequirePermission('integrations.manage')
  @Post('messages/:id/retry')
  retry(@Ctx() ctx: RequestContext, @Param('id', msgId) id: string, @Body() body: unknown): Promise<IntegrationMessageDetail> {
    const { note } = parse(messageActionSchema, body ?? {});
    return this.tdb.run(ctx, async (db) => {
      const repo = this.svc.repo(db, ctx);
      await repo.messageAction(id, 'retry', note ?? null);
      return repo.message(id);
    });
  }

  @RequirePermission('integrations.manage')
  @Post('messages/:id/discard')
  discard(@Ctx() ctx: RequestContext, @Param('id', msgId) id: string, @Body() body: unknown): Promise<IntegrationMessageDetail> {
    const { note } = parse(messageActionSchema, body ?? {});
    return this.tdb.run(ctx, async (db) => {
      const repo = this.svc.repo(db, ctx);
      await repo.messageAction(id, 'discard', note ?? null);
      return repo.message(id);
    });
  }
}

import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { FILE_PROTOCOLS, HTTP_PROTOCOLS, type PollResult, type TestResult } from '@docka/shared';
import { FileStorage } from '../common/storage';
import { I18nService } from '../common/i18n.service';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { EdiEngine } from './edi-engine';
import { EdiExchange } from './exchange';
import { IntegrationsRepository } from './integrations.repository';

/**
 * Leitura das pastas de entrada (agora ou de tempos em tempos), CODECO automático e teste de conexão.
 * Uma leitura por vez neste processo; e cada arquivo é "pego" (renomeado) antes de ler, então duas
 * instâncias da API também não processam o mesmo arquivo.
 */
@Injectable()
export class IntegrationsService implements OnModuleInit, OnModuleDestroy {
  readonly exchange = new EdiExchange();
  /** Segundos entre leituras automáticas (EDI_POLL_SECONDS; 0 desliga). */
  readonly pollSeconds = Math.max(0, Number(process.env.EDI_POLL_SECONDS ?? 60) || 0);
  private timer: NodeJS.Timeout | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private readonly log = new Logger('EDI');

  constructor(
    private readonly tdb: TenantDb,
    readonly storage: FileStorage,
    readonly i18n: I18nService,
  ) {}

  engine(db: Parameters<Parameters<TenantDb['run']>[1]>[0], ctx: RequestContext) {
    return new EdiEngine(db, ctx.tenantId, ctx.userId, this.storage, this.exchange, this.i18n);
  }
  repo(db: Parameters<Parameters<TenantDb['run']>[1]>[0], ctx: RequestContext) {
    return new IntegrationsRepository(db, ctx.tenantId, this.exchange);
  }

  /** Executa em fila (uma leitura de cada vez). */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.lock.then(work, work);
    this.lock = next.catch(() => undefined);
    return next;
  }

  onModuleInit() {
    if (!this.pollSeconds) return;
    this.timer = setInterval(() => void this.tick(), this.pollSeconds * 1000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    try {
      const tenants = await this.tdb.run({ tenantId: '00000000-0000-0000-0000-000000000000', userId: null, clientIp: null, locale: 'pt-BR' }, async (db) =>
        (await db.query<{ tenant_id: string }>(`SELECT tenant_id FROM edi_poll_targets()`)).rows.map((r) => r.tenant_id),
      );
      for (const tenantId of tenants) {
        const r = await this.poll({ tenantId, userId: null, clientIp: null, locale: 'pt-BR' }, undefined, false);
        if (r.processed || r.errors.length) this.log.log(`cliente ${tenantId}: ${r.processed} arquivo(s) lido(s), ${r.errors.length} erro(s)`);
      }
    } catch (e) {
      this.log.warn(`leitura automática falhou: ${(e as Error).message}`);
    }
  }

  /**
   * Lê as pastas de entrada dos parceiros (todos ou de um conector). Na leitura automática também gera o
   * CODECO das passagens de gate novas, para os parceiros que recebem CODECO e têm pasta de saída.
   */
  poll(ctx: RequestContext, connectorId: string | undefined, manual: boolean): Promise<PollResult> {
    return this.serial(async () => {
      const partners = await this.tdb.run(ctx, (db) => this.repo(db, ctx).pollPartners(connectorId));
      const res: PollResult = { connectors: new Set(partners.map((p) => p.connector_id)).size, found: 0, processed: 0, duplicates: 0, errors: [] };
      for (const p of partners) {
        const t0 = Date.now();
        let found = 0;
        let fresh = 0;
        let error: string | null = null;
        if (p.inbound_path) {
          let names: string[] = [];
          try {
            names = await this.exchange.waiting(ctx.tenantId, p.inbound_path);
          } catch (e) {
            error = (e as Error).message;
          }
          found = names.length;
          for (const name of names) {
            const got = await this.exchange.claim(ctx.tenantId, p.inbound_path, name);
            if (!got) continue;
            try {
              const r = await this.tdb.run(ctx, (db) => this.engine(db, ctx).ingest(p.id, name, got.buffer, p.inbound_path));
              await this.exchange.settle(ctx.tenantId, p.inbound_path, got.path, name, r.duplicate ? 'duplicados' : 'processados');
              if (r.duplicate) res.duplicates++;
              else {
                res.processed++;
                fresh++;
              }
            } catch (e) {
              await this.exchange.settle(ctx.tenantId, p.inbound_path, got.path, name, 'erros').catch(() => undefined);
              res.errors.push(`${name}: ${(e as Error).message}`);
              error = (e as Error).message;
            }
          }
        }
        res.found += found;
        if (!manual && p.send_codeco && p.outbound_path) {
          try {
            await this.tdb.run(ctx, (db) => this.engine(db, ctx).codeco(p.id));
          } catch (e) {
            res.errors.push(`CODECO: ${(e as Error).message}`);
          }
        }
        // registra a varredura (só quando houve algo ou foi pedida, para não encher a tabela a cada minuto)
        if (manual || found || error) {
          await this.tdb.run(ctx, (db) => this.repo(db, ctx).logPoll(p.connector_id, manual, Date.now() - t0, found, fresh, error)).catch(() => undefined);
        }
      }
      return res;
    });
  }

  /** Teste de conexão: pasta (EDI por arquivo) ou chamada HTTP; os demais protocolos não têm teste daqui. */
  async test(ctx: RequestContext, id: string): Promise<TestResult> {
    const c = await this.tdb.run(ctx, (db) => this.repo(db, ctx).connector(id));
    let out: TestResult;
    if (FILE_PROTOCOLS.includes(c.protocol) && c.edi) {
      const t0 = Date.now();
      const parts = [
        c.edi.inboundPath ? await this.exchange.check(ctx.tenantId, c.edi.inboundPath, false) : null,
        c.edi.outboundPath ? await this.exchange.check(ctx.tenantId, c.edi.outboundPath, true) : null,
      ].filter(Boolean) as Awaited<ReturnType<EdiExchange['check']>>[];
      const bad = parts.find((x) => !x.ok);
      out = !parts.length
        ? { ok: false, latencyMs: null, detail: 'integrations.test.noFolders' }
        : bad
          ? { ok: false, latencyMs: Date.now() - t0, detail: bad.code, values: { path: bad.path } }
          : { ok: true, latencyMs: Date.now() - t0, detail: 'integrations.test.folderOk', values: { waiting: parts[0].waiting ?? 0 } };
    } else if (HTTP_PROTOCOLS.includes(c.protocol) && c.baseUrl) {
      const t0 = Date.now();
      try {
        const r = await fetch(c.baseUrl, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(5000) });
        const ms = Date.now() - t0;
        out = r.status < 500 ? { ok: true, latencyMs: ms, detail: 'integrations.test.http', values: { status: r.status, ms } } : { ok: false, latencyMs: ms, detail: 'integrations.test.httpStatus', values: { status: r.status } };
      } catch (e) {
        const err = e as Error & { cause?: { code?: string } };
        out = { ok: false, latencyMs: Date.now() - t0, detail: 'integrations.test.httpError', values: { error: err.cause?.code ?? err.name ?? 'erro' } };
      }
    } else {
      out = { ok: false, latencyMs: null, detail: 'integrations.test.notSupported', values: { protocol: c.protocol } };
    }
    const supported = out.detail !== 'integrations.test.notSupported' && out.detail !== 'integrations.test.noFolders';
    await this.tdb.run(ctx, (db) => this.repo(db, ctx).recordTest(id, supported ? out.ok : null, out.latencyMs, `${out.detail} ${JSON.stringify(out.values ?? {})}`));
    return out;
  }
}

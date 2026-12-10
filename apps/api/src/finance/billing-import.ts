import { HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { UPLOAD_MAX_BYTES, isBillingFileKind, parseBillingRow, parseCsv, type BillingRow } from '@docka/shared';
import { AppError } from '../common/errors';
import { FileStorage } from '../common/storage';
import { TenantDb } from '../db/tenant-db.service';
import { EdiExchange } from '../integrations/exchange';

export interface ImportError {
  line: number;
  column?: string;
  code: string;
  ref?: string;
}
export interface ImportSummary {
  id: string;
  source: 'upload' | 'folder';
  createdAt: string;
  by: string | null;
  fileName: string;
  rowsTotal: number;
  rowsOk: number;
  filesOk: number;
  errors: ImportError[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tipo real pelos primeiros bytes: PDF e imagens vão pelo armazenamento normal; XML e planilhas, como arquivo bruto. */
function rawType(buf: Buffer): { ext: string; type: string } | null {
  const head = buf.subarray(0, 8);
  if (head.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004') return { ext: 'xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  if (head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return { ext: 'xls', type: 'application/vnd.ms-excel' };
  const txt = buf.subarray(0, 200).toString('utf8').replace(/^﻿/, '').trimStart();
  if (txt.startsWith('<?xml') || /^<[A-Za-z]/.test(txt)) return { ext: 'xml', type: 'application/xml' };
  return null;
}

/**
 * Carga do sistema de billing na base de consulta.
 *  - Notas: CSV (";" com cabeçalho) ou JSON (lista de objetos) com as colunas de BILLING_COLUMNS;
 *    a chave é id_billing: a mesma nota chegando de novo é atualizada (situação, pagamento…).
 *  - Arquivos: <id_billing>__<tipo>.<pdf|xml|xlsx|xls|png|jpg>, ex.: 2026-000123__boleto.pdf.
 * Chega pela tela (Financeiro › Base financeira) ou pela pasta <EDI_DIR>/<cliente>/billing/entrada,
 * lida a cada EDI_POLL_SECONDS; os arquivos lidos vão para entrada/processados.
 */
@Injectable()
export class BillingImporter implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Billing');
  private readonly exchange = new EdiExchange();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  readonly pollSeconds = Math.max(0, Number(process.env.EDI_POLL_SECONDS ?? 60) || 0);

  constructor(
    private readonly tdb: TenantDb,
    private readonly storage: FileStorage,
  ) {}

  onModuleInit() {
    if (!this.pollSeconds) return;
    this.timer = setInterval(() => void this.pollAll(), this.pollSeconds * 1000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  folder(tenantId: string) {
    return join(this.exchange.tenantDir(tenantId), 'billing', 'entrada');
  }

  /** Lê a pasta de todos os clientes (ou de um). Notas primeiro, depois os arquivos. */
  async pollAll(only?: string): Promise<ImportSummary[]> {
    if (this.running) return [];
    this.running = true;
    const out: ImportSummary[] = [];
    try {
      const tenants = only ? [only] : existsSync(this.exchange.root) ? (await readdir(this.exchange.root)).filter((d) => UUID.test(d)) : [];
      for (const tenantId of tenants) {
        const dir = this.folder(tenantId);
        if (!existsSync(dir)) continue;
        const names = (await readdir(dir)).filter((n) => !n.startsWith('.') && !n.endsWith('.part'));
        const files: string[] = [];
        for (const n of names) if ((await stat(join(dir, n))).isFile()) files.push(n);
        const data = files.filter((n) => /\.(csv|json)$/i.test(n)).sort();
        const attachments = files.filter((n) => !/\.(csv|json)$/i.test(n)).sort();
        if (!data.length && !attachments.length) continue;
        const ctx = { tenantId, userId: null, clientIp: null, locale: 'pt-BR' };
        for (const n of data) {
          const s = await this.tdb.run(ctx, (db) => this.importData(db, tenantId, n, readFile(join(dir, n)), 'folder', null));
          out.push(s);
          await this.archive(dir, n);
        }
        if (attachments.length) {
          const s = await this.tdb.run(ctx, async (db) => {
            const imp = await this.newImport(db, 'folder', `${attachments.length} arquivo(s)`, null);
            const errors: ImportError[] = [];
            let ok = 0;
            for (const [i, n] of attachments.entries()) {
              const m = /^(.+?)__([a-z_]+)\.[a-z0-9]{2,5}$/i.exec(n);
              if (!m || !isBillingFileKind(m[2].toLowerCase())) {
                errors.push({ line: i + 1, code: 'finance.errors.fileName', ref: n });
                continue;
              }
              const doc = await db.query(`SELECT id FROM billing_documents WHERE external_id = $1`, [m[1]]);
              if (!doc.rowCount) {
                errors.push({ line: i + 1, code: 'finance.errors.unknownDocument', ref: n });
                continue;
              }
              try {
                await this.attach(db, tenantId, doc.rows[0].id, m[2].toLowerCase(), n, await readFile(join(dir, n)), imp);
                ok++;
              } catch (e) {
                errors.push({ line: i + 1, code: e instanceof AppError ? e.code : 'errors.generic', ref: n });
              }
            }
            await db.query(`UPDATE billing_imports SET rows_total = $2, files_ok = $3, errors = $4 WHERE id = $1`, [imp, attachments.length, ok, JSON.stringify(errors)]);
            return { id: imp, source: 'folder' as const, createdAt: new Date().toISOString(), by: null, fileName: `${attachments.length} arquivo(s)`, rowsTotal: attachments.length, rowsOk: 0, filesOk: ok, errors };
          });
          out.push(s);
          for (const n of attachments) await this.archive(dir, n);
        }
      }
    } catch (e) {
      this.log.warn(`leitura da pasta do billing falhou: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
    return out;
  }

  private async archive(dir: string, name: string) {
    const done = join(dir, 'processados');
    await mkdir(done, { recursive: true });
    await rename(join(dir, name), join(done, `${new Date().toISOString().replace(/[:.]/g, '-')}_${name}`));
  }

  private async newImport(db: PoolClient, source: 'upload' | 'folder', fileName: string, userId: string | null): Promise<string> {
    return (
      await db.query(
        `INSERT INTO billing_imports (tenant_id, source, file_name, created_by) VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3) RETURNING id`,
        [source, fileName.slice(0, 200), userId],
      )
    ).rows[0].id;
  }

  /** CSV ou JSON com as notas. */
  async importData(db: PoolClient, tenantId: string, fileName: string, content: Promise<Buffer> | Buffer, source: 'upload' | 'folder', userId: string | null): Promise<ImportSummary> {
    const buf = await content;
    const text = buf.toString('utf8');
    let raws: Record<string, unknown>[];
    const errors: ImportError[] = [];
    if (/\.json$/i.test(fileName) || /^\s*[[{]/.test(text)) {
      try {
        const j = JSON.parse(text);
        raws = Array.isArray(j) ? j : Array.isArray(j?.notas) ? j.notas : [];
      } catch {
        raws = [];
        errors.push({ line: 0, code: 'finance.errors.badFile' });
      }
    } else raws = parseCsv(text);
    if (!raws.length && !errors.length) errors.push({ line: 0, code: 'finance.errors.emptyFile' });
    if (raws.length > 20000) throw new AppError('finance.errors.tooManyRows', HttpStatus.PAYLOAD_TOO_LARGE);

    const imp = await this.newImport(db, source, fileName, userId);
    const facilities = new Map((await db.query(`SELECT id, code FROM facilities`)).rows.map((f) => [String(f.code).toUpperCase(), f.id as string]));
    let ok = 0;
    for (const [i, raw] of raws.entries()) {
      const line = i + 2; // CSV: a linha 1 é o cabeçalho
      const { row, error } = parseBillingRow(Object.fromEntries(Object.entries(raw ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v])));
      if (!row) {
        errors.push({ line, ...error!, ref: String((raw as Record<string, unknown>)?.id_billing ?? '') });
        continue;
      }
      if (row.facilityCode && !facilities.has(row.facilityCode.toUpperCase())) {
        errors.push({ line, column: 'terminal', code: 'catalog.invalidRef', ref: row.externalId });
        continue;
      }
      await this.upsert(db, row, row.facilityCode ? facilities.get(row.facilityCode.toUpperCase())! : null, imp);
      ok++;
    }
    await db.query(`UPDATE billing_imports SET rows_total = $2, rows_ok = $3, errors = $4 WHERE id = $1`, [imp, raws.length, ok, JSON.stringify(errors.slice(0, 500))]);
    if (ok) this.log.log(`cliente ${tenantId}: ${ok} nota(s) do billing em ${fileName}`);
    const by = userId ? ((await db.query(`SELECT name FROM users WHERE id = $1`, [userId])).rows[0]?.name ?? null) : null;
    return { id: imp, source, createdAt: new Date().toISOString(), by, fileName, rowsTotal: raws.length, rowsOk: ok, filesOk: 0, errors: errors.slice(0, 500) };
  }

  private async upsert(db: PoolClient, r: BillingRow, facilityId: string | null, importId: string) {
    await db.query(
      `INSERT INTO billing_documents (tenant_id, facility_id, external_id, area, status, number, series, nfe, issued_on, due_on, paid_on, amount, currency,
                                      payer_cnpj, payer_name, payer_company_id, customs_doc_type, customs_doc_number, bl, booking, vessel_name, voyage,
                                      draft, service_order, po, service, reference, container_numbers, import_id)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               (SELECT id FROM companies WHERE cnpj = $13 ORDER BY created_at LIMIT 1), $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
       ON CONFLICT (tenant_id, external_id) DO UPDATE SET
         facility_id = EXCLUDED.facility_id, area = EXCLUDED.area, status = EXCLUDED.status, number = EXCLUDED.number, series = EXCLUDED.series,
         nfe = EXCLUDED.nfe, issued_on = EXCLUDED.issued_on, due_on = EXCLUDED.due_on, paid_on = EXCLUDED.paid_on, amount = EXCLUDED.amount,
         currency = EXCLUDED.currency, payer_cnpj = EXCLUDED.payer_cnpj, payer_name = EXCLUDED.payer_name, payer_company_id = EXCLUDED.payer_company_id,
         customs_doc_type = EXCLUDED.customs_doc_type, customs_doc_number = EXCLUDED.customs_doc_number, bl = EXCLUDED.bl, booking = EXCLUDED.booking,
         vessel_name = EXCLUDED.vessel_name, voyage = EXCLUDED.voyage, draft = EXCLUDED.draft, service_order = EXCLUDED.service_order, po = EXCLUDED.po,
         service = EXCLUDED.service, reference = EXCLUDED.reference, container_numbers = EXCLUDED.container_numbers, import_id = EXCLUDED.import_id`,
      [
        facilityId, r.externalId, r.area, r.status, r.number, r.series, r.nfe, r.issuedOn, r.dueOn, r.paidOn, r.amount, r.currency, r.payerCnpj, r.payerName,
        r.customsDocType, r.customsDocNumber, r.bl, r.booking, r.vesselName, r.voyage, r.draft, r.serviceOrder, r.po, r.service, r.reference, r.containers, importId,
      ],
    );
  }

  /** Guarda um arquivo do lançamento (PDF, imagem, XML ou planilha). O mesmo conteúdo do mesmo tipo não duplica. */
  async attach(db: PoolClient, tenantId: string, documentId: string, kind: string, name: string, buf: Buffer, importId: string | null): Promise<void> {
    if (!buf.length) throw new AppError('files.required', HttpStatus.BAD_REQUEST, { file: 'files.required' });
    if (buf.length > UPLOAD_MAX_BYTES) throw new AppError('files.tooLarge', HttpStatus.PAYLOAD_TOO_LARGE, { file: 'files.tooLarge' });
    const raw = rawType(buf);
    let stored: { key: string; contentType: string; sizeBytes: number; sha256: string; fileName: string };
    if (raw) {
      const s = await this.storage.saveRaw(tenantId, `billing/${documentId}`, raw.ext, buf);
      stored = { ...s, contentType: raw.type, fileName: name.replace(/[\r\n"\\/]/g, '_').slice(0, 200) };
    } else {
      stored = await this.storage.save(tenantId, `billing/${documentId}`, { originalname: name, mimetype: '', size: buf.length, buffer: buf });
    }
    await db.query(
      `INSERT INTO billing_files (tenant_id, document_id, kind, file_key, file_name, content_type, size_bytes, sha256, import_id)
       VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (document_id, kind, sha256) DO NOTHING`,
      [documentId, kind, stored.key, stored.fileName, stored.contentType, stored.sizeBytes, stored.sha256, importId],
    );
  }
}

import { Controller, Get, HttpStatus, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { NCM_FULL_TABLE_MIN, type NcmCode, type NcmDetail, type NcmImportInfo, type NcmStatus } from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { FOLD, foldJs } from '../common/audit-history';
import type { UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';
import { NcmFileError, parentOf, parseNcmFile } from './ncm.parser';

/** O arquivo JSON completo do Classif tem alguns MB; 40 MB dá folga. */
const NCM_MAX_BYTES = 40 * 1024 * 1024;

const listQuery = z.object({
  q: z.string().trim().max(100).optional().default(''),
  parent: z.string().regex(/^\d{2,7}$/).optional(),
  leaves: z.enum(['1', '0']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(40),
});

const COLS = `n.code, n.level, n.description, n.full_text, n.start_date::text AS start_date, n.end_date::text AS end_date, n.legal_act,
  (n.end_date IS NOT NULL AND n.end_date < current_date) AS expired`;

const toCode = (r: Record<string, any>): NcmCode => ({
  code: r.code,
  level: Number(r.level),
  description: r.description,
  fullText: r.full_text,
  startDate: r.start_date ?? null,
  endDate: r.end_date ?? null,
  legalAct: r.legal_act,
  expired: Boolean(r.expired),
  ...(r.children !== undefined ? { children: Number(r.children) } : {}),
});

/**
 * Tabela NCM oficial (Classif/Siscomex), usada no cadastro de mercadorias.
 *   GET  /ncm/status        quantos códigos, última importação e mercadorias com NCM inválido
 *   GET  /ncm?q=            busca por código (com ou sem pontos) ou por palavras
 *   GET  /ncm?parent=0901   navegar pelos níveis (sem parent: capítulos)
 *   GET  /ncm/:code         um código com o caminho e os níveis de baixo
 *   POST /ncm/import        importa o arquivo JSON do Classif (ou CSV); permissão ncm.import
 */
@Controller('ncm')
export class NcmController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('registry.view')
  @Get('status')
  status(@Ctx() ctx: RequestContext, @CurrentSession() s: Session): Promise<NcmStatus> {
    return this.tdb.run(ctx, async (db) => {
      const c = await db.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE level = 8)::int AS leaves,
                count(*) FILTER (WHERE end_date IS NOT NULL AND end_date < current_date)::int AS expired FROM ncm_codes`,
      );
      const last = await db.query(
        `SELECT i.*, u.name AS user_name FROM ncm_imports i LEFT JOIN users u ON u.id = i.user_id ORDER BY i.imported_at DESC LIMIT 1`,
      );
      const loaded = c.rows[0].leaves > 0;
      // mercadorias deste cliente com NCM que não está na tabela ou deixou de valer
      const issues = loaded
        ? await db.query(
            `SELECT p.id, p.code, p.name, p.ncm,
                    CASE WHEN n.code IS NULL THEN 'unknown' ELSE 'expired' END AS problem
               FROM products p LEFT JOIN ncm_codes n ON n.code = p.ncm AND n.level = 8
              WHERE p.ncm IS NOT NULL AND p.active
                AND (n.code IS NULL OR (n.end_date IS NOT NULL AND n.end_date < current_date))
              ORDER BY p.code LIMIT 200`,
          )
        : { rows: [] };
      return {
        ...c.rows[0],
        last: last.rows[0] ? this.importInfo(last.rows[0]) : null,
        canImport: s.permissions.includes('ncm.import'),
        issues: issues.rows,
      };
    });
  }

  @RequirePermission('registry.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<NcmCode[]> {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const params: unknown[] = [];
      const conds: string[] = [];
      const digits = q.q.replace(/[.\s]/g, '');
      if (q.q && /^\d+$/.test(digits)) {
        params.push(`${digits}%`);
        conds.push(`n.code LIKE $${params.length}`);
      } else if (q.q) {
        // todas as palavras, em qualquer ordem, sem acento
        for (const w of foldJs(q.q).split(/\s+/).filter((x) => x.length > 1).slice(0, 6)) {
          params.push(`%${w}%`);
          conds.push(`n.search LIKE $${params.length}`);
        }
      } else if (q.parent) {
        params.push(q.parent);
        conds.push(`n.parent = $${params.length}`);
      } else conds.push('n.level = 2');
      if (q.leaves === '1') conds.push('n.level = 8');
      params.push(q.limit);
      const r = await db.query(
        `SELECT ${COLS}, (SELECT count(*) FROM ncm_codes c WHERE c.parent = n.code) AS children
           FROM ncm_codes n WHERE ${conds.length ? conds.join(' AND ') : 'true'}
          ORDER BY (n.end_date IS NOT NULL AND n.end_date < current_date), n.code LIMIT $${params.length}`,
        params,
      );
      return r.rows.map(toCode);
    });
  }

  @RequirePermission('registry.view')
  @Get(':code')
  detail(@Ctx() ctx: RequestContext, @Param('code') raw: string): Promise<NcmDetail> {
    const code = raw.replace(/\D/g, '');
    if (code.length < 2 || code.length > 8) throw new AppError('ncm.errors.notFound', HttpStatus.NOT_FOUND);
    return this.tdb.run(ctx, async (db) => {
      const r = await db.query(`SELECT ${COLS} FROM ncm_codes n WHERE n.code = $1`, [code]);
      if (!r.rowCount) throw new AppError('ncm.errors.notFound', HttpStatus.NOT_FOUND);
      const path = await db.query(
        `WITH RECURSIVE up AS (
           SELECT code, parent, description, level FROM ncm_codes WHERE code = $1
           UNION ALL SELECT n.code, n.parent, n.description, n.level FROM ncm_codes n JOIN up ON n.code = up.parent)
         SELECT code, description FROM up ORDER BY level`,
        [code],
      );
      const items = await db.query(
        `SELECT ${COLS}, (SELECT count(*) FROM ncm_codes c WHERE c.parent = n.code) AS children FROM ncm_codes n WHERE n.parent = $1 ORDER BY n.code`,
        [code],
      );
      const products = await db.query(`SELECT count(*)::int AS n FROM products WHERE ncm LIKE $1`, [`${code}%`]);
      return { ...toCode(r.rows[0]), path: path.rows, children: items.rowCount ?? 0, items: items.rows.map(toCode), products: products.rows[0].n };
    });
  }

  @RequirePermission('ncm.import')
  @Post('import')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: NCM_MAX_BYTES, files: 1, fields: 2 } }))
  import(@Ctx() ctx: RequestContext, @UploadedFile() file: Upload | undefined): Promise<NcmImportInfo> {
    if (!file?.buffer?.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { file: 'validation.required' });
    let parsed;
    try {
      parsed = parseNcmFile(file.buffer, file.originalname ?? '');
    } catch (e) {
      if (e instanceof NcmFileError) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { file: e.message });
      throw e;
    }
    const leaves = parsed.rows.filter((r) => r.code.length === 8).length;
    const fullTable = leaves >= NCM_FULL_TABLE_MIN;

    return this.tdb.run(ctx, async (db) => {
      // uma importação por vez (a tabela é a mesma para todos os clientes)
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('ncm_import'))`);

      // textos atuais + os do arquivo: para achar o nível de cima e montar o caminho completo
      const text = new Map<string, string>();
      if (!fullTable) for (const r of (await db.query(`SELECT code, description FROM ncm_codes`)).rows) text.set(r.code, r.description);
      for (const r of parsed.rows) text.set(r.code, r.description);
      const parentCache = new Map<string, string | null>();
      const parent = (c: string) => {
        if (!parentCache.has(c)) parentCache.set(c, parentOf(c, (p) => text.has(p)));
        return parentCache.get(c)!;
      };
      const fullText = (c: string) => {
        const parts: string[] = [];
        for (let x: string | null = c; x; x = parent(x)) parts.unshift(text.get(x)!);
        return parts.join(' › ');
      };

      const rows = parsed.rows.map((r) => ({ ...r, parent: parent(r.code), full: fullText(r.code) }));
      const col = <K extends keyof (typeof rows)[number]>(k: K) => rows.map((r) => r[k]);
      const up = await db.query(
        `WITH src AS (
           SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::date[], $6::date[], $7::text[])
             AS s(code, parent, description, full_text, start_date, end_date, legal_act)),
         ups AS (
           INSERT INTO ncm_codes AS n (code, level, parent, description, full_text, search, start_date, end_date, legal_act, source)
           SELECT code, length(code), parent, description, full_text, ${FOLD('full_text')} || ' ' || code, start_date, end_date, legal_act, $8
             FROM src
           ON CONFLICT (code) DO UPDATE SET
             parent = EXCLUDED.parent, description = EXCLUDED.description, full_text = EXCLUDED.full_text, search = EXCLUDED.search,
             start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date, legal_act = COALESCE(EXCLUDED.legal_act, n.legal_act),
             source = EXCLUDED.source, updated_at = now()
           WHERE (n.parent, n.description, n.full_text, n.start_date, n.end_date) IS DISTINCT FROM
                 (EXCLUDED.parent, EXCLUDED.description, EXCLUDED.full_text, EXCLUDED.start_date, EXCLUDED.end_date)
           RETURNING (xmax = 0) AS inserted)
         SELECT count(*) FILTER (WHERE inserted)::int AS added, count(*) FILTER (WHERE NOT inserted)::int AS changed FROM ups`,
        [col('code'), col('parent'), col('description'), col('full'), col('startDate'), col('endDate'), col('legalAct'), parsed.format === 'json' ? 'classif' : 'csv'],
      );
      // tabela completa: o que não veio deixou de valer (continua guardado, as mercadorias antigas apontam para ele)
      let expired = 0;
      if (fullTable) {
        const ex = await db.query(
          `UPDATE ncm_codes SET end_date = current_date - 1, updated_at = now()
            WHERE (end_date IS NULL OR end_date >= current_date) AND NOT (code = ANY($1::text[]))`,
          [col('code')],
        );
        expired = ex.rowCount ?? 0;
      }
      const ins = await db.query(
        `INSERT INTO ncm_imports (tenant_id, user_id, file_name, table_date, legal_act, total, added, changed, expired, full_table)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *, (SELECT name FROM users WHERE id = $1) AS user_name`,
        [ctx.userId, (file.originalname ?? '').slice(0, 200), parsed.tableDate, parsed.legalAct, rows.length, up.rows[0].added, up.rows[0].changed, expired, fullTable],
      );
      return this.importInfo(ins.rows[0]);
    });
  }

  private importInfo(r: Record<string, any>): NcmImportInfo {
    return {
      importedAt: new Date(r.imported_at).toISOString(),
      userName: r.user_name ?? null,
      fileName: r.file_name,
      tableDate: r.table_date,
      legalAct: r.legal_act,
      total: r.total,
      added: r.added,
      changed: r.changed,
      expired: r.expired,
      fullTable: r.full_table,
    };
  }
}

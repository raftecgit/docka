/**
 * Leitura do arquivo da tabela NCM.
 *  - JSON do Classif (Siscomex): { Data_Ultima_Atualizacao_NCM, Ato, Nomenclaturas: [{ Codigo, Descricao,
 *    Data_Inicio, Data_Fim, Tipo_Ato_Ini, Numero_Ato_Ini, Ano_Ato_Ini }] }. Nomes de campo sem diferença
 *    de maiúsculas, e também aceita uma lista solta.
 *  - CSV (; ou ,) com colunas de código e descrição (e, se tiver, datas de início e fim).
 * Códigos vêm com pontos ("0101.21.00"); guardamos só os dígitos.
 */

export interface NcmRow {
  code: string;
  description: string;
  startDate: string | null;
  endDate: string | null;
  legalAct: string | null;
}

export interface NcmFile {
  rows: NcmRow[];
  tableDate: string | null;
  legalAct: string | null;
  format: 'json' | 'csv';
}

export class NcmFileError extends Error {}

const norm = (k: string) => k.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

/** Valor de um campo, procurando por vários nomes possíveis. */
function pick(o: Record<string, unknown>, ...names: string[]): string | null {
  const wanted = names.map(norm);
  for (const [k, v] of Object.entries(o)) if (wanted.includes(norm(k)) && v !== null && v !== undefined && String(v).trim() !== '') return String(v).trim();
  return null;
}

/** "01/04/2022" ou "2022-04-01" → "2022-04-01"; "31/12/9999" (sem fim) → null. */
export function parseDate(v: string | null): string | null {
  if (!v) return null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(v);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  const [y, m, d] = br ? [br[3], br[2], br[1]] : iso ? [iso[1], iso[2], iso[3]] : [];
  if (!y || Number(y) >= 9000) return null;
  const s = `${y}-${m}-${d}`;
  return Number.isNaN(Date.parse(s)) ? null : s;
}

/** "-- Reprodutores de <i>raça</i> pura" → "Reprodutores de raça pura". */
export function cleanText(v: string): string {
  return v
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/^[\s\-–—]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toRow(code: string | null, description: string | null, start: string | null, end: string | null, act: string | null): NcmRow | null {
  const digits = String(code ?? '').replace(/\D/g, '');
  const text = cleanText(description ?? '');
  if (digits.length < 2 || digits.length > 8 || !text) return null;
  return { code: digits, description: text.slice(0, 2000), startDate: parseDate(start), endDate: parseDate(end), legalAct: act ? act.slice(0, 200) : null };
}

function fromJson(text: string): NcmFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new NcmFileError('ncm.errors.badJson');
  }
  const obj = (Array.isArray(data) ? {} : data) as Record<string, unknown>;
  const list = Array.isArray(data) ? data : (Object.entries(obj).find(([k, v]) => Array.isArray(v) && norm(k).startsWith('nomenclatura'))?.[1] ?? Object.values(obj).find((v) => Array.isArray(v)));
  if (!Array.isArray(list)) throw new NcmFileError('ncm.errors.noRows');
  const rows: NcmRow[] = [];
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const tipo = pick(o, 'Tipo_Ato_Ini', 'Tipo_Ato');
    const num = pick(o, 'Numero_Ato_Ini', 'Numero_Ato');
    const ano = pick(o, 'Ano_Ato_Ini', 'Ano_Ato');
    const act = tipo || num ? [tipo, num && ano ? `${num}/${ano}` : num].filter(Boolean).join(' ') : pick(o, 'Ato', 'Ato_Legal');
    const r = toRow(pick(o, 'Codigo', 'Code', 'NCM', 'Codigo_NCM'), pick(o, 'Descricao', 'Description', 'Descrição'), pick(o, 'Data_Inicio', 'Inicio', 'Start'), pick(o, 'Data_Fim', 'Fim', 'End'), act);
    if (r) rows.push(r);
  }
  return { rows, tableDate: pick(obj, 'Data_Ultima_Atualizacao_NCM', 'Data_Atualizacao', 'Data'), legalAct: pick(obj, 'Ato'), format: 'json' };
}

/** Linhas de CSV com aspas ("a;b";c). */
function csvLines(text: string, sep: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    out.push(row);
  }
  return out.filter((r) => r.some((c) => c.trim()));
}

function fromCsv(text: string): NcmFile {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const lines = csvLines(text, sep);
  if (lines.length < 2) throw new NcmFileError('ncm.errors.noRows');
  const head = lines[0].map(norm);
  const col = (...names: string[]) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
  const ci = col('codigo', 'code', 'ncm');
  const di = col('descricao', 'description');
  if (ci < 0 || di < 0) throw new NcmFileError('ncm.errors.csvColumns');
  const si = col('datainicio', 'inicio');
  const ei = col('datafim', 'fim');
  const ai = col('ato');
  const rows: NcmRow[] = [];
  for (const l of lines.slice(1)) {
    const r = toRow(l[ci], l[di], si >= 0 ? l[si] : null, ei >= 0 ? l[ei] : null, ai >= 0 ? l[ai]?.trim() || null : null);
    if (r) rows.push(r);
  }
  return { rows, tableDate: null, legalAct: null, format: 'csv' };
}

export function parseNcmFile(buffer: Buffer, fileName: string): NcmFile {
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  const trimmed = text.trimStart();
  const isJson = /\.json$/i.test(fileName) || trimmed.startsWith('{') || trimmed.startsWith('[');
  if (/\.(xlsx|xls|pdf)$/i.test(fileName)) throw new NcmFileError('ncm.errors.format');
  const file = isJson ? fromJson(text) : fromCsv(text);
  // o mesmo código duas vezes: fica o último
  const byCode = new Map(file.rows.map((r) => [r.code, r]));
  file.rows = [...byCode.values()];
  if (!file.rows.some((r) => r.code.length === 8)) throw new NcmFileError('ncm.errors.noRows');
  return file;
}

/** Nível de cima: o maior prefixo (7, 6, 5, 4 ou 2 dígitos) que existe. */
export function parentOf(code: string, exists: (c: string) => boolean): string | null {
  for (const n of [7, 6, 5, 4, 2]) {
    if (n >= code.length) continue;
    const p = code.slice(0, n);
    if (exists(p)) return p;
  }
  return null;
}

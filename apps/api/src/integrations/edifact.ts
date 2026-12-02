/**
 * EDIFACT (UN/ECE) – leitura e escrita dos arquivos trocados com os armadores.
 *
 * Leitura: separa o intercâmbio (UNB…UNZ) em segmentos e mensagens (UNH…UNT), respeitando o UNA
 * (separadores) e o caractere de liberação (?). Cada segmento guarda o número da "linha" (posição do
 * segmento no arquivo, a partir de 1), que é o que a tela mostra e o que os erros apontam.
 *
 * COPARN (SMDG): ordem de liberação/booking de contêiner. Lemos BGM (número e função), RFF+BN (booking),
 * TDT (viagem, armador, IMO e nome do navio), NAD+CZ (exportador), LOC+11 (porto de descarga) e, por grupo
 * EQD, o tipo ISO, a quantidade (EQN), carga perigosa (DGS) e a mercadoria (FTX+AAA).
 *
 * Escrita: CODECO (passagens no gate) e APERAK (aviso de erro ao parceiro).
 */

export type Seg = { tag: string; els: string[][]; line: number; raw: string };
export type EdiMessage = { ref: string; type: string; version: string; start: number; end: number; segs: Seg[] };
export type EdiProblem = { code: string; line: number | null; values?: Record<string, string>; segment?: string | null };
export type Interchange = {
  sender: string | null;
  receiver: string | null;
  controlRef: string | null;
  preparedAt: string | null;
  segments: Seg[];
  messages: EdiMessage[];
  /** Erro que impede ler o arquivo inteiro (envelope). */
  fatal: EdiProblem | null;
  /** Avisos do envelope (contagem do UNZ, referência diferente…). */
  warnings: EdiProblem[];
};

type Seps = { comp: string; el: string; rel: string; term: string };
const DEFAULT: Seps = { comp: ':', el: '+', rel: '?', term: "'" };

/** Quebra em segmentos respeitando a liberação; devolve o texto de cada um sem o terminador. */
function splitSegments(text: string, s: Seps): { raw: string; terminated: boolean }[] {
  const out: { raw: string; terminated: boolean }[] = [];
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === s.rel && i + 1 < text.length) {
      cur += ch + text[i + 1];
      i++;
      continue;
    }
    if (ch === s.term) {
      out.push({ raw: cur.replace(/^[\r\n\t ]+/, ''), terminated: true });
      cur = '';
      continue;
    }
    cur += ch;
  }
  const rest = cur.replace(/^[\r\n\t ]+|[\r\n\t ]+$/g, '');
  if (rest) out.push({ raw: rest, terminated: false });
  return out;
}

function splitOn(text: string, sep: string, rel: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === rel && i + 1 < text.length) {
      cur += text[i + 1];
      i++;
      continue;
    }
    if (ch === sep) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/** Divide elementos sem liberar o separador de componente (a liberação é aplicada só no fim). */
function splitElements(raw: string, s: Seps): string[][] {
  const els: string[] = [];
  let cur = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === s.rel && i + 1 < raw.length) {
      cur += ch + raw[i + 1];
      i++;
      continue;
    }
    if (ch === s.el) {
      els.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  els.push(cur);
  return els.slice(1).map((e) => splitOn(e, s.comp, s.rel));
}

export const el = (seg: Seg | undefined, i: number, c = 0): string => (seg?.els[i]?.[c] ?? '').trim();

/** Lê um intercâmbio EDIFACT. Nunca lança: problemas voltam em `fatal` e `warnings`. */
export function parseInterchange(input: string): Interchange {
  let text = input.replace(/^﻿/, '');
  let s = DEFAULT;
  const res: Interchange = { sender: null, receiver: null, controlRef: null, preparedAt: null, segments: [], messages: [], fatal: null, warnings: [] };
  const lead = text.replace(/^[\r\n\t ]+/, '');
  if (lead.startsWith('UNA')) {
    const a = lead.slice(3, 9);
    if (a.length === 6) s = { comp: a[0], el: a[1], rel: a[3], term: a[5] };
    text = lead.slice(9);
  }
  const parts = splitSegments(text, s);
  parts.forEach((p, i) => {
    const tag = p.raw.slice(0, 3).toUpperCase();
    res.segments.push({ tag, els: splitElements(p.raw, s), line: i + 1, raw: p.raw + (p.terminated ? s.term : '') });
  });
  if (!res.segments.length) {
    res.fatal = { code: 'edi.errors.empty', line: null };
    return res;
  }
  // segmento sem terminador: o texto seguinte "gruda" (aparece com quebra de linha no meio) ou sobra no fim
  for (const [i, p] of parts.entries()) {
    const glued = /[\r\n]\s*[A-Z]{3}[+:]/.test(p.raw);
    if (glued || !p.terminated) {
      res.fatal = { code: 'edi.errors.unterminated', line: i + 1, segment: p.raw.split(/[\r\n]/)[0], values: { term: s.term } };
      return res;
    }
    if (!/^[A-Z]{3}$/.test(res.segments[i].tag)) {
      res.fatal = { code: 'edi.errors.badSegment', line: i + 1, segment: p.raw.slice(0, 40) };
      return res;
    }
  }
  const unb = res.segments[0];
  if (unb.tag !== 'UNB') {
    res.fatal = { code: 'edi.errors.noUnb', line: unb.line, segment: unb.raw };
    return res;
  }
  res.sender = el(unb, 1) || null;
  res.receiver = el(unb, 2) || null;
  res.preparedAt = el(unb, 3, 0) ? `${el(unb, 3, 0)}:${el(unb, 3, 1)}` : null;
  res.controlRef = el(unb, 4) || null;
  if (!res.sender || !res.receiver || !res.controlRef) {
    res.fatal = { code: 'edi.errors.badUnb', line: unb.line, segment: unb.raw };
    return res;
  }

  let open: EdiMessage | null = null;
  for (const seg of res.segments.slice(1)) {
    if (seg.tag === 'UNH') {
      if (open) res.warnings.push({ code: 'edi.errors.noUnt', line: seg.line, values: { ref: open.ref } });
      open = { ref: el(seg, 0), type: el(seg, 1, 0).toUpperCase(), version: [el(seg, 1, 1), el(seg, 1, 2), el(seg, 1, 4)].filter(Boolean).join(':'), start: seg.line, end: seg.line, segs: [seg] };
      continue;
    }
    if (seg.tag === 'UNZ') {
      if (open) {
        res.warnings.push({ code: 'edi.errors.noUnt', line: seg.line, values: { ref: open.ref } });
        res.messages.push(open);
        open = null;
      }
      const n = Number(el(seg, 0));
      if (Number.isFinite(n) && n !== res.messages.length) res.warnings.push({ code: 'edi.errors.unzCount', line: seg.line, values: { declared: String(n), found: String(res.messages.length) } });
      if (el(seg, 1) && el(seg, 1) !== res.controlRef) res.warnings.push({ code: 'edi.errors.unzRef', line: seg.line, values: { ref: el(seg, 1) } });
      continue;
    }
    if (!open) continue;
    open.segs.push(seg);
    open.end = seg.line;
    if (seg.tag === 'UNT') {
      const n = Number(el(seg, 0));
      if (Number.isFinite(n) && n !== open.segs.length) res.warnings.push({ code: 'edi.errors.untCount', line: seg.line, values: { ref: open.ref, declared: String(n), found: String(open.segs.length) } });
      res.messages.push(open);
      open = null;
    }
  }
  if (open) res.messages.push(open);
  if (!res.segments.some((x) => x.tag === 'UNZ')) res.warnings.push({ code: 'edi.errors.noUnz', line: res.segments.length });
  return res;
}

/* ------------------------------------------------------------------ */
/* COPARN                                                               */
/* ------------------------------------------------------------------ */

export type CoparnLine = { iso: string; isoLine: number; qty: number; pod: string | null; podLine: number | null; dangerous: boolean; imoClass: string | null; commodity: string | null };
export type Coparn = {
  bookingNumber: string | null;
  bookingLine: number | null;
  /** create (9 – original), update (4/5 – alteração/substituição), cancel (1) */
  action: 'create' | 'update' | 'cancel';
  functionCode: string;
  voyage: string | null;
  imo: string | null;
  vesselName: string | null;
  carrier: string | null;
  tdtLine: number | null;
  shipperName: string | null;
  lines: CoparnLine[];
};

export function readCoparn(m: EdiMessage): Coparn {
  const bgm = m.segs.find((x) => x.tag === 'BGM');
  const rffBn = m.segs.find((x) => x.tag === 'RFF' && el(x, 0, 0) === 'BN');
  const tdt = m.segs.find((x) => x.tag === 'TDT');
  const fn = el(bgm, 2) || '9';
  const out: Coparn = {
    bookingNumber: (el(rffBn, 0, 1) || el(bgm, 1) || '').toUpperCase() || null,
    bookingLine: rffBn?.line ?? bgm?.line ?? null,
    action: fn === '1' ? 'cancel' : fn === '4' || fn === '5' ? 'update' : 'create',
    functionCode: fn,
    voyage: el(tdt, 1) || null,
    // TDT+20+viagem+1++ARMADOR:172:20+++IMO:146::NOME
    carrier: el(tdt, 4, 0) || null,
    imo: (el(tdt, 7, 0) || '').replace(/\D/g, '') || null,
    vesselName: el(tdt, 7, 3) || null,
    tdtLine: tdt?.line ?? null,
    shipperName: null,
    lines: [],
  };
  const nadCz = m.segs.find((x) => x.tag === 'NAD' && el(x, 0) === 'CZ');
  if (nadCz) out.shipperName = [el(nadCz, 3, 0), el(nadCz, 3, 1)].filter(Boolean).join(' ') || el(nadCz, 1, 0) || null;

  let msgPod: { code: string; line: number } | null = null;
  let cur: CoparnLine | null = null;
  for (const seg of m.segs) {
    if (seg.tag === 'EQD') {
      cur = { iso: el(seg, 2, 0).toUpperCase(), isoLine: seg.line, qty: 1, pod: null, podLine: null, dangerous: false, imoClass: null, commodity: null };
      out.lines.push(cur);
      continue;
    }
    if (seg.tag === 'LOC' && el(seg, 0) === '11') {
      const code = el(seg, 1, 0).toUpperCase();
      if (cur) {
        cur.pod = code;
        cur.podLine = seg.line;
      } else msgPod = { code, line: seg.line };
      continue;
    }
    if (!cur) continue;
    if (seg.tag === 'EQN') cur.qty = Number(el(seg, 0, 0)) || 0;
    if (seg.tag === 'DGS') {
      cur.dangerous = true;
      cur.imoClass = el(seg, 1, 0) || null;
    }
    if (seg.tag === 'FTX' && el(seg, 0) === 'AAA') cur.commodity = seg.els[3]?.filter(Boolean).join(' ').trim() || null;
  }
  for (const l of out.lines) {
    if (!l.pod && msgPod) {
      l.pod = msgPod.code;
      l.podLine = msgPod.line;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Escrita                                                              */
/* ------------------------------------------------------------------ */

/** Escapa os caracteres especiais (? ' + :) com o caractere de liberação. */
export const esc = (v: string | number | null | undefined) => String(v ?? '').replace(/([?'+:])/g, '?$1');
const ymd = (d: Date, tz: string) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { yymmdd: `${p.year.slice(2)}${p.month}${p.day}`, hhmm: `${p.hour}${p.minute}`, full: `${p.year}${p.month}${p.day}${p.hour}${p.minute}` };
};

/** Monta o intercâmbio: UNB, as mensagens (já com UNH…UNT) e o UNZ. Um segmento por linha. */
export function interchange(sender: string, receiver: string, ref: string, at: Date, tz: string, messages: string[][]): string {
  const t = ymd(at, tz);
  const segs = [`UNB+UNOA:2+${esc(sender)}+${esc(receiver)}+${t.yymmdd}:${t.hhmm}+${esc(ref)}`];
  for (const m of messages) segs.push(...m);
  segs.push(`UNZ+${messages.length}+${esc(ref)}`);
  return segs.map((x) => `${x}'`).join('\n') + '\n';
}

export type CodecoItem = {
  stage: 'gate_in' | 'gate_out';
  container: string;
  iso: string | null;
  full: boolean;
  export: boolean;
  booking: string | null;
  seal: string | null;
  vgmKg: number | null;
  at: Date;
  eir: string | null;
  voyage: string | null;
  imo: string | null;
  vesselName: string | null;
  plate: string | null;
};

/** Uma mensagem CODECO por passagem (BGM 34 = entrada, 36 = saída). */
export function codecoMessage(n: number, x: CodecoItem, carrier: string, locode: string | null, terminal: string, tz: string): string[] {
  const s: string[] = [];
  s.push(`UNH+${n}+CODECO:D:95B:UN:ITG14`);
  s.push(`BGM+${x.stage === 'gate_in' ? '34' : '36'}+${esc(x.eir ?? `${x.stage === 'gate_in' ? 'GI' : 'GO'}${x.container}`)}+9`);
  if (x.voyage || x.imo) s.push(`TDT+20+${esc(x.voyage)}+1++${esc(carrier)}:172:20+++${esc(x.imo)}:146::${esc(x.vesselName)}`);
  s.push(`NAD+CF+${esc(carrier)}:160:20`);
  s.push(`EQD+CN+${esc(x.container)}:6346:5+${esc(x.iso)}:6346:5++${x.export ? 2 : 3}+${x.full ? 5 : 4}`);
  if (x.booking) s.push(`RFF+BN:${esc(x.booking)}`);
  s.push(`DTM+7:${ymd(x.at, tz).full}:203`);
  s.push(`LOC+165+${locode ? `${esc(locode)}:139:6` : ''}+${esc(terminal)}:TER:ZZZ`);
  if (x.vgmKg) s.push(`MEA+AAE+VGM+KGM:${Math.round(x.vgmKg)}`);
  if (x.seal) s.push(`SEL+${esc(x.seal)}+CA`);
  if (x.plate) s.push(`TDT+1++3+31+++++${esc(x.plate)}:146`);
  s.push(`UNT+${s.length + 1}+${n}`);
  return s;
}

/** APERAK: uma mensagem por mensagem recusada do arquivo original. */
export function aperakMessage(n: number, origRef: string, origFile: string, businessKey: string | null, errors: { code: string; text: string }[]): string[] {
  const s: string[] = [];
  s.push(`UNH+${n}+APERAK:D:96A:UN`);
  s.push(`BGM+305+${esc(businessKey ?? origRef)}+9`);
  s.push(`RFF+ACW:${esc(origRef)}`);
  s.push(`RFF+ZZZ:${esc(origFile.slice(0, 35))}`);
  for (const e of errors) {
    s.push(`ERC+${esc(e.code.slice(0, 17))}`);
    s.push(`FTX+AAO+++${esc(e.text.slice(0, 70))}`);
  }
  s.push(`UNT+${s.length + 1}+${n}`);
  return s;
}

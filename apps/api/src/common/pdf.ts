/**
 * Relatórios em PDF sem biblioteca externa: páginas A4, Helvetica (WinAnsi), títulos, linhas de texto,
 * tabelas com cabeçalho repetido em cada página e numeração "página x de y".
 * Suficiente para relatórios operacionais (relatório de viagem, listas); não faz layout livre.
 */

const W = 595.28;
const H = 841.89;
const M = 40;
/** Larguras médias da Helvetica (1/1000 do tamanho) para cortar texto que não cabe. */
const AVG = 0.52;
const AVG_BOLD = 0.56;

const latin1 = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/›/g, '>')
    .replace(/→/g, '->')
    .replace(/·/g, '·')
    .replace(/[^\x20-\xff]/g, '?');
const esc = (s: string) => latin1(s).replace(/[\\()]/g, (m) => `\\${m}`);

export interface PdfColumn {
  title: string;
  width: number; // fração da largura útil
  align?: 'left' | 'right';
}

/** Dimensões e componentes de um JPEG (para embutir com DCTDecode, sem decodificar). */
export function jpegInfo(buf: Buffer): { w: number; h: number; comps: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7), comps: buf[i + 9] };
    }
    i += 2 + len;
  }
  return null;
}

export class PdfReport {
  private pages: string[][] = [];
  private imgs: { name: string; buf: Buffer; w: number; h: number; comps: number }[] = [];
  private pageImgs: Set<string>[] = [];
  private y = 0;
  private cur: string[] = [];

  constructor(
    private readonly header: string,
    private readonly footerLeft: string,
    private readonly pageLabel: (n: number, total: number) => string,
  ) {
    this.newPage();
  }

  private newPage() {
    this.cur = [];
    this.pages.push(this.cur);
    this.pageImgs.push(new Set());
    this.y = H - M;
    this.text(this.header, M, this.y, 8, false, '0.4 0.45 0.5');
    this.y -= 18;
  }
  private ensure(h: number) {
    if (this.y - h < M + 20) this.newPage();
  }
  private text(s: string, x: number, y: number, size: number, bold = false, rgb = '0.1 0.15 0.2') {
    this.cur.push(`BT ${rgb} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${esc(s)}) Tj ET`);
  }
  private fit(s: string, width: number, size: number, bold = false) {
    const max = Math.floor(width / (size * (bold ? AVG_BOLD : AVG)));
    return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;
  }
  private textWidth(s: string, size: number, bold = false) {
    return s.length * size * (bold ? AVG_BOLD : AVG);
  }

  title(s: string, size = 16) {
    this.ensure(size + 10);
    this.text(s, M, this.y - size, size, true);
    this.y -= size + 10;
    return this;
  }
  heading(s: string) {
    this.ensure(30);
    this.y -= 6;
    this.text(s, M, this.y - 11, 11, true);
    this.y -= 16;
    this.cur.push(`0.85 0.88 0.92 RG 0.6 w ${M} ${this.y.toFixed(2)} m ${W - M} ${this.y.toFixed(2)} l S`);
    this.y -= 6;
    return this;
  }
  line(s: string, size = 9.5, bold = false) {
    this.ensure(size + 4);
    this.text(this.fit(s, W - 2 * M, size, bold), M, this.y - size, size, bold);
    this.y -= size + 4;
    return this;
  }
  /** Pares rótulo: valor em duas colunas. */
  facts(pairs: [string, string][]) {
    const colW = (W - 2 * M) / 2;
    for (let i = 0; i < pairs.length; i += 2) {
      this.ensure(14);
      pairs.slice(i, i + 2).forEach(([k, v], j) => {
        const x = M + j * colW;
        this.text(`${k}:`, x, this.y - 9.5, 9.5, true);
        const kw = this.textWidth(`${k}: `, 9.5, true);
        this.text(this.fit(v, colW - kw - 8, 9.5), x + kw, this.y - 9.5, 9.5);
      });
      this.y -= 14;
    }
    return this;
  }
  table(cols: PdfColumn[], rows: string[][], size = 8) {
    const width = W - 2 * M;
    const xs: number[] = [];
    cols.reduce((x, c) => (xs.push(x), x + c.width * width), M);
    const rowH = size + 5;
    const head = () => {
      this.ensure(rowH * 2);
      this.cur.push(`0.93 0.95 0.97 rg ${M} ${(this.y - rowH).toFixed(2)} ${width} ${rowH} re f`);
      cols.forEach((c, i) => this.cell(c.title, xs[i], c.width * width, c.align, size, true));
      this.y -= rowH;
    };
    head();
    for (const r of rows) {
      if (this.y - rowH < M + 20) {
        this.newPage();
        head();
      }
      cols.forEach((c, i) => this.cell(r[i] ?? '', xs[i], c.width * width, c.align, size));
      this.cur.push(`0.9 0.92 0.94 RG 0.3 w ${M} ${(this.y - rowH).toFixed(2)} m ${W - M} ${(this.y - rowH).toFixed(2)} l S`);
      this.y -= rowH;
    }
    this.y -= 6;
    return this;
  }
  private cell(s: string, x: number, w: number, align: 'left' | 'right' | undefined, size: number, bold = false) {
    const t = this.fit(s, w - 6, size, bold);
    const tx = align === 'right' ? x + w - 3 - this.textWidth(t, size, bold) : x + 3;
    this.text(t, tx, this.y - size - 1.5, size, bold);
  }
  /**
   * Fotos/assinaturas JPEG em linha, todas com a mesma altura, quebrando a linha quando não cabem.
   * Imagens que não são JPEG são ignoradas (a legenda indica). Retorna quantas entraram.
   */
  images(list: { buf: Buffer; caption?: string }[], height = 110) {
    const gap = 8;
    let x = M;
    let placed = 0;
    const capH = list.some((l) => l.caption) ? 11 : 0;
    this.ensure(height + capH + 4);
    for (const it of list) {
      const info = jpegInfo(it.buf);
      if (!info || !info.w || !info.h) continue;
      let w = (info.w / info.h) * height;
      let h = height;
      if (w > W - 2 * M) {
        w = W - 2 * M;
        h = (info.h / info.w) * w;
      }
      if (x + w > W - M && x > M) {
        x = M;
        this.y -= height + capH + gap;
        this.ensure(height + capH + 4);
      }
      const name = `Im${this.imgs.length + 1}`;
      this.imgs.push({ name, buf: it.buf, ...info });
      this.pageImgs[this.pageImgs.length - 1].add(name);
      this.cur.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(this.y - h).toFixed(2)} cm /${name} Do Q`);
      this.cur.push(`0.8 0.83 0.86 RG 0.5 w ${x.toFixed(2)} ${(this.y - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
      if (it.caption) this.text(this.fit(it.caption, w, 7.5), x, this.y - h - 9, 7.5, false, '0.35 0.4 0.45');
      x += w + gap;
      placed++;
    }
    if (placed) this.y -= height + capH + gap;
    return placed;
  }

  space(h = 8) {
    this.y -= h;
    return this;
  }

  toBuffer(): Buffer {
    const total = this.pages.length;
    const objs: string[] = [];
    const add = (o: string) => (objs.push(o), objs.length);
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add(''); // páginas: preenchido depois
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const imgObj = new Map<string, number>();
    for (const im of this.imgs) {
      const cs = im.comps === 1 ? '/DeviceGray' : im.comps === 4 ? '/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]' : '/DeviceRGB';
      imgObj.set(
        im.name,
        add(
          `<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.buf.length} >>\nstream\n${im.buf.toString('latin1')}\nendstream`,
        ),
      );
    }
    const kids: number[] = [];
    this.pages.forEach((ops, i) => {
      const foot = [
        `BT 0.4 0.45 0.5 rg /F1 7.5 Tf ${M} 24 Td (${esc(this.footerLeft)}) Tj ET`,
        `BT 0.4 0.45 0.5 rg /F1 7.5 Tf ${(W - M - this.textWidth(this.pageLabel(i + 1, total), 7.5)).toFixed(2)} 24 Td (${esc(this.pageLabel(i + 1, total))}) Tj ET`,
      ];
      const stream = [...ops, ...foot].join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${this.pageImgs[i].size ? ` /XObject << ${[...this.pageImgs[i]].map((n) => `/${n} ${imgObj.get(n)} 0 R`).join(' ')} >>` : ''} >> /Contents ${content} 0 R >>`));
    });
    objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objs.forEach((o, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

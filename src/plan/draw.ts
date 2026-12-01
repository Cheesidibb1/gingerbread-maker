import type { Vec2 } from '../model/polygon';

/**
 * A tiny vector drawing model for printable pages. Units are millimeters,
 * origin top-left, y pointing down (like SVG). Rendered to SVG for the
 * screen and to PDF for printing at exact size.
 */
export interface PathShape {
  kind: 'path';
  rings: Vec2[][];
  closed: boolean;
  stroke?: string;
  fill?: string;
  /** Line width, mm. */
  width?: number;
  /** Dash pattern, mm. */
  dash?: number[];
}

export interface TextShape {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  /** Font size, mm (cap-to-descender height ≈ size). */
  size: number;
  anchor?: 'start' | 'middle' | 'end';
  bold?: boolean;
  color?: string;
  /** Rotation in degrees, clockwise on the page. */
  angle?: number;
}

export interface ClipShape {
  kind: 'clip';
  x: number;
  y: number;
  w: number;
  h: number;
  shapes: Shape[];
}

export type Shape = PathShape | TextShape | ClipShape;

export interface Page {
  /** mm */
  width: number;
  height: number;
  shapes: Shape[];
}

export const PAPER: Record<'a4' | 'letter', { width: number; height: number; label: string }> = {
  a4: { width: 210, height: 297, label: 'A4' },
  letter: { width: 215.9, height: 279.4, label: 'US Letter' },
};

// ---------- transforms ----------

/** Move shapes by (dx, dy). */
export function translate(shapes: Shape[], dx: number, dy: number): Shape[] {
  return shapes.map((s) => {
    if (s.kind === 'path') return { ...s, rings: s.rings.map((r) => r.map(([x, y]) => [x + dx, y + dy] as Vec2)) };
    if (s.kind === 'text') return { ...s, x: s.x + dx, y: s.y + dy };
    return { ...s, x: s.x + dx, y: s.y + dy, shapes: translate(s.shapes, dx, dy) };
  });
}

// ---------- text metrics (Helvetica, per 1000 units of font size) ----------

const HELVETICA: number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // space … /
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 0 … ?
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // @ … O
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // P … _
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // ` … o
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, // p … ~
];

/** Approximate rendered width of a string, mm. */
export function textWidth(text: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c <= 126 ? HELVETICA[c - 32] : 556;
  }
  return (w / 1000) * size * (bold ? 1.07 : 1);
}

// ---------- SVG ----------

const escXml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

function shapesToSvg(shapes: Shape[], ids: { n: number }): string {
  return shapes.map((s) => {
    if (s.kind === 'path') {
      const d = s.rings.filter((r) => r.length >= 2)
        .map((r) => r.map(([x, y], i) => `${i ? 'L' : 'M'}${n2(x)} ${n2(y)}`).join('') + (s.closed ? 'Z' : ''))
        .join('');
      const attrs = [
        `d="${d}"`,
        `fill="${s.fill ?? 'none'}"`,
        s.fill ? 'fill-rule="evenodd"' : '',
        s.stroke ? `stroke="${s.stroke}" stroke-width="${n2(s.width ?? 0.3)}" stroke-linejoin="round" stroke-linecap="round"` : '',
        s.dash ? `stroke-dasharray="${s.dash.map(n2).join(' ')}"` : '',
      ].filter(Boolean).join(' ');
      return `<path ${attrs}/>`;
    }
    if (s.kind === 'text') {
      const anchor = s.anchor ?? 'start';
      const rot = s.angle ? ` transform="rotate(${n2(s.angle)} ${n2(s.x)} ${n2(s.y)})"` : '';
      return `<text x="${n2(s.x)}" y="${n2(s.y)}" font-size="${n2(s.size)}" text-anchor="${anchor}"${s.bold ? ' font-weight="bold"' : ''} fill="${s.color ?? '#000'}"${rot}>${escXml(s.text)}</text>`;
    }
    const id = `c${ids.n++}`;
    return `<clipPath id="${id}"><rect x="${n2(s.x)}" y="${n2(s.y)}" width="${n2(s.w)}" height="${n2(s.h)}"/></clipPath><g clip-path="url(#${id})">${shapesToSvg(s.shapes, ids)}</g>`;
  }).join('');
}

/** A standalone SVG document at real size (mm). */
export function pageToSvg(page: Page): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${n2(page.width)}mm" height="${n2(page.height)}mm" viewBox="0 0 ${n2(page.width)} ${n2(page.height)}" font-family="Helvetica, Arial, sans-serif">
<rect width="100%" height="100%" fill="#fff"/>
${shapesToSvg(page.shapes, { n: 0 })}
</svg>`;
}

// ---------- PDF ----------

const PT = 72 / 25.4;

/** Map text to the PDF WinAnsi encoding (one byte per character). */
function winAnsi(s: string): string {
  const special: Record<string, number> = {
    '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  };
  const replace: Record<string, string> = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '→': '->', '←': '<-', '↑': '^', '≈': '~', '−': '-' };
  let out = '';
  for (const ch of s) {
    if (replace[ch]) { out += replace[ch]; continue; }
    const c = ch.codePointAt(0)!;
    if (special[ch] !== undefined) out += String.fromCharCode(special[ch]);
    else if (c < 256) out += ch;
    else out += '?';
  }
  return out;
}

const pdfString = (s: string) => `(${winAnsi(s).replace(/[\\()]/g, (c) => `\\${c}`)})`;

function rgb(hex: string): string {
  const v = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => (c / 255).toFixed(3)).join(' ');
}

function contentStream(shapes: Shape[], H: number): string {
  const X = (x: number) => (x * PT).toFixed(2);
  const Y = (y: number) => ((H - y) * PT).toFixed(2);
  const out: string[] = [];
  for (const s of shapes) {
    if (s.kind === 'path') {
      const rings = s.rings.filter((r) => r.length >= 2);
      if (!rings.length || (!s.stroke && !s.fill)) continue;
      out.push('q');
      if (s.stroke) out.push(`${rgb(s.stroke)} RG`, `${((s.width ?? 0.3) * PT).toFixed(2)} w`, '1 j 1 J');
      if (s.fill) out.push(`${rgb(s.fill)} rg`);
      if (s.dash) out.push(`[${s.dash.map((d) => (d * PT).toFixed(2)).join(' ')}] 0 d`);
      for (const r of rings) {
        out.push(r.map(([x, y], i) => `${X(x)} ${Y(y)} ${i ? 'l' : 'm'}`).join(' '));
        if (s.closed) out.push('h');
      }
      out.push(s.fill && s.stroke ? 'B*' : s.fill ? 'f*' : 'S', 'Q');
    } else if (s.kind === 'text') {
      const size = s.size * PT;
      const w = textWidth(winAnsi(s.text), s.size, s.bold);
      const shift = s.anchor === 'middle' ? -w / 2 : s.anchor === 'end' ? -w : 0;
      const a = (-(s.angle ?? 0) * Math.PI) / 180;
      const c = Math.cos(a), sn = Math.sin(a);
      // Start point after shifting along the (rotated) baseline.
      const x0 = s.x + shift * Math.cos((s.angle ?? 0) * Math.PI / 180);
      const y0 = s.y + shift * Math.sin((s.angle ?? 0) * Math.PI / 180);
      out.push(
        'BT',
        `${rgb(s.color ?? '#000000')} rg`,
        `/${s.bold ? 'F2' : 'F1'} ${size.toFixed(2)} Tf`,
        `${c.toFixed(4)} ${sn.toFixed(4)} ${(-sn).toFixed(4)} ${c.toFixed(4)} ${X(x0)} ${Y(y0)} Tm`,
        `${pdfString(s.text)} Tj`,
        'ET',
      );
    } else {
      out.push('q', `${X(s.x)} ${Y(s.y + s.h)} ${(s.w * PT).toFixed(2)} ${(s.h * PT).toFixed(2)} re W n`);
      out.push(contentStream(s.shapes, H));
      out.push('Q');
    }
  }
  return out.join('\n');
}

/** A multi-page PDF (vector, Helvetica), sized so it prints 1:1 at 100%. */
export function pagesToPdf(pages: Page[], title = 'Gingerbread templates'): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add(''); // filled below
  const pagesObj = add('');
  const font1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const font2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const info = add(`<< /Title ${pdfString(title)} /Producer (Gingerbread Maker) >>`);
  const kids: number[] = [];
  for (const p of pages) {
    const stream = contentStream(p.shapes, p.height);
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${(p.width * PT).toFixed(2)} ${(p.height * PT).toFixed(2)}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R /ViewerPreferences << /PrintScaling /None >> >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}

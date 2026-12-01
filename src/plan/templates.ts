import { groupLabel, type Analysis, type Piece } from '../analysis/pieces';
import { centroid, pointInPolygon, type Vec2 } from '../model/polygon';
import { formatLen, type LenUnit } from '../model/scale';
import { PAPER, textWidth, translate, type Page, type Shape } from './draw';
import { packShelves, type Placement } from './layout';
import type { Plan } from './assembly';

export interface TemplateOptions {
  unit: LenUnit;
  paper: keyof typeof PAPER;
  title: string;
}

/** A drawing of one template (or form pattern), local mm coordinates, y down. */
interface Item {
  key: string;
  label: string;
  w: number;
  h: number;
  shapes: Shape[];
}

const INK = '#000000';
const GREY = '#8a8a8a';
const LIGHT = '#c8c8c8';
const M = 3; // margin inside an item, mm
const LABEL_H = 16;

// ---------- pieces ----------

/** One representative per shape group, in template-letter order. */
export function templateGroups(a: Analysis, plan: Plan): { letter: string; pieces: Piece[]; indices: number[] }[] {
  const out = new Map<number, { letter: string; pieces: Piece[]; indices: number[] }>();
  for (const i of plan.order) {
    const p = a.pieces[i];
    const letter = plan.letters.get(p.shapeGroup)!;
    const g = out.get(p.shapeGroup) ?? { letter, pieces: [], indices: [] };
    g.pieces.push(p);
    g.indices.push(i);
    out.set(p.shapeGroup, g);
  }
  return [...out.values()];
}

type Xf = (p: Vec2) => Vec2;

/** cm, y-up → mm, y-down, optionally turned a quarter turn. Returns the mapping and size. */
function frame(rings: Vec2[][], rotated: boolean): { f: Xf; w: number; h: number } {
  const rot: Xf = rotated ? ([x, y]) => [-y, x] : (p) => p;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rings) for (const p of r) {
    const [x, y] = rot(p);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  return {
    f: (p) => {
      const [x, y] = rot(p);
      return [(x - minX) * 10, (maxY - y) * 10];
    },
    w: (maxX - minX) * 10,
    h: (maxY - minY) * 10,
  };
}

function edgeLabels(ring: Vec2[], unit: LenUnit): Shape[] {
  if (ring.length > 16) return [];
  const out: Shape[] = [];
  const size = 2.6;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    if (L < 14) return;
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let n: Vec2 = [dy / L, -dx / L];
    if (pointInPolygon([mid[0] + n[0] * 0.8, mid[1] + n[1] * 0.8], ring)) n = [-n[0], -n[1]];
    let ang = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (ang > 90) ang -= 180;
    if (ang <= -90) ang += 180;
    const r = (ang * Math.PI) / 180;
    const up: Vec2 = [Math.sin(r), -Math.cos(r)];
    const off = n[0] * up[0] + n[1] * up[1] > 0 ? 1.3 : 1.3 + size * 0.75;
    out.push({
      kind: 'text', text: formatLen(L / 10, unit), size, anchor: 'middle', color: '#444444', angle: ang,
      x: mid[0] + n[0] * off, y: mid[1] + n[1] * off,
    });
  });
  return out;
}

function arrow(x: number, y: number, dir: Vec2, len: number, label: string): Shape[] {
  const [ux, uy] = dir;
  const tip: Vec2 = [x + ux * len / 2, y + uy * len / 2];
  const tail: Vec2 = [x - ux * len / 2, y - uy * len / 2];
  const px = -uy, py = ux;
  const head = 2;
  return [
    { kind: 'path', closed: false, stroke: GREY, width: 0.35, rings: [[tail, tip], [[tip[0] - ux * head + px * head * 0.6, tip[1] - uy * head + py * head * 0.6], tip, [tip[0] - ux * head - px * head * 0.6, tip[1] - uy * head - py * head * 0.6]]] },
    { kind: 'text', text: label, size: 2.4, anchor: 'middle', color: GREY, x: tail[0] - ux * 2.5, y: tail[1] - uy * 2.5 + 1 },
  ];
}

function formLine(p: Piece, unit: LenUnit, rotated: boolean, formLabel?: string): string {
  if (p.role === 'base') return 'Base: bake flat.';
  if (!p.formed || !p.form) return 'Bake flat. Outside face up.';
  const d = formatLen(2 * p.form.radiusCm, unit);
  if (p.form.kind === 'bowl') return `Bake over a ${d} bowl (outside), point toward the top.`;
  if (p.form.kind === 'cone') return `Bake over the card cone${formLabel ? ` (form ${formLabel})` : ''}, wide end at the bottom.`;
  const wrapsSideways = (p.role === 'wall') !== rotated;
  return `Bake over ${cylinderFormName(2 * p.form.radiusCm)} (${d}); it curves ${wrapsSideways ? 'left-right' : 'top-bottom'} on this page.`;
}

function pieceItem(g: { letter: string; pieces: Piece[] }, unit: LenUnit, rotated: boolean, formLabel?: string): Item {
  const p = g.pieces[0];
  const cutRings = [p.cut.outer, ...p.cut.holes].filter((r) => r.length >= 3);
  const faceRings = [p.outer, ...p.holes].filter((r) => r.length >= 3);
  const { f, w: ow, h: oh } = frame([...cutRings, ...faceRings], rotated);
  const name = groupLabel(g.pieces);
  const line1 = `${g.letter}  ${name}`;
  const dims = `${formatLen(p.cut.widthCm, unit)} x ${formatLen(p.cut.heightCm, unit)}`;
  const line2 = `Cut ${g.pieces.length}${p.formed ? ' (curved)' : ''} · ${dims}`;
  const line3 = formLine(p, unit, rotated, formLabel);
  const labelW = Math.max(textWidth(line1, 4.2, true), textWidth(line2, 3), textWidth(line3, 2.7));
  const up: Vec2 = rotated ? [-1, 0] : [0, -1];

  // Big pieces carry their label inside the outline; small ones get it underneath.
  const local = (r: Vec2[]) => r.map((pt) => f(pt));
  const probe = local(cutRings[0] ?? []);
  let spot: Vec2 | undefined;
  if (probe.length >= 3 && ow > labelW + 10 && oh > 34) {
    let c = centroid(probe);
    if (!pointInPolygon(c, probe)) c = [ow / 2, oh / 2];
    const hw = labelW / 2 + 2;
    const box: Vec2[] = [[c[0] - hw, c[1] - 14], [c[0] + hw, c[1] - 14], [c[0] + hw, c[1] + 10], [c[0] - hw, c[1] + 10], c];
    const holes = cutRings.slice(1).map(local);
    if (box.every((q) => pointInPolygon(q, probe) && !holes.some((hRing) => pointInPolygon(q, hRing)))) spot = c;
  }
  const w = spot ? ow + 2 * M : Math.max(ow + 2 * M, labelW + 2 * M);
  const h = spot ? oh + 2 * M : oh + 2 * M + LABEL_H;
  const ox = (w - ow) / 2, oy = M;
  const map = (r: Vec2[]) => r.map((pt) => { const [x, y] = f(pt); return [x + ox, y + oy] as Vec2; });
  const cut = cutRings.map(map);
  const face = faceRings.map(map);
  const shapes: Shape[] = [];
  const trimmed = Math.abs(p.cut.areaCm2 - p.areaCm2) > 0.01 * p.areaCm2 || p.cut.outer.length !== p.outer.length;
  if (trimmed) shapes.push({ kind: 'path', closed: true, rings: face, stroke: LIGHT, width: 0.25, dash: [1.5, 1.2] });
  shapes.push({ kind: 'path', closed: true, rings: cut, stroke: INK, width: 0.4 });
  shapes.push(...edgeLabels(cut[0] ?? [], unit));
  if (spot) {
    const cx = spot[0] + ox, cy = spot[1] + oy;
    shapes.push({ kind: 'text', text: line1, size: 4.2, bold: true, anchor: 'middle', x: cx, y: cy });
    shapes.push({ kind: 'text', text: line2, size: 3, anchor: 'middle', x: cx, y: cy + 4.6 });
    shapes.push({ kind: 'text', text: line3, size: 2.7, anchor: 'middle', color: '#444444', x: cx, y: cy + 8.6 });
    if (p.role !== 'base') shapes.push(...arrow(cx, cy - 9, up, 7, ''), { kind: 'text', text: 'TOP', size: 2.4, color: GREY, x: rotated ? cx + 6 : cx + 3, y: cy - 8 });
  } else {
    const ly = oy + oh + M + 4.2;
    shapes.push({ kind: 'text', text: line1, size: 4.2, bold: true, x: M, y: ly });
    shapes.push({ kind: 'text', text: line2, size: 3, x: M, y: ly + 4.6 });
    shapes.push({ kind: 'text', text: line3, size: 2.7, color: '#444444', x: M, y: ly + 8.6 });
    if (p.role !== 'base') shapes.push(...arrow(w - M - 3, ly - 1, up, 6, ''));
  }
  return { key: `piece-${g.letter}`, label: g.letter, w, h, shapes };
}

// ---------- baking forms for curved pieces ----------

const circlePts = (cx: number, cy: number, r: number, a0 = 0, a1 = Math.PI * 2, n = 96): Vec2[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Vec2;
  });

function textBlock(lines: string[], x: number, y: number): Shape[] {
  return lines.map((t, i) => ({ kind: 'text', text: t, size: i ? 2.8 : 4, bold: i === 0, color: i ? '#444444' : INK, x, y: y + i * 4.4 } as Shape));
}

function finishItem(key: string, label: string, body: Shape[], bw: number, bh: number, lines: string[]): Item {
  const labelW = Math.max(...lines.map((l, i) => textWidth(l, i ? 2.8 : 4, i === 0)));
  const w = Math.max(bw + 2 * M, labelW + 2 * M);
  const h = bh + 2 * M + 4.4 * lines.length + 3;
  const dx = (w - bw) / 2;
  return { key, label, w, h, shapes: [...translate(body, dx, M), ...textBlock(lines, M, bh + 2 * M + 3)] };
}

/** Card cone (rolled from a printed sector) to bake cone roofs over. */
function coneForm(p: Piece, letter: string, unit: LenUnit): Item {
  const f = p.form!;
  const r2 = f.radius2Cm ?? f.radiusCm;
  const r1 = f.radiusCm;
  // Extend the cone to its tip so the form is easy to roll.
  const half = Math.atan2(Math.max(1e-3, r2 - r1), Math.max(1e-3, f.lengthCm));
  const S = (r2 / Math.sin(half)) * 10; // slant length to the tip, mm
  const theta = 2 * Math.PI * Math.sin(half);
  const tab = 12;
  const a0 = -Math.PI / 2 - theta / 2, a1 = -Math.PI / 2 + theta / 2;
  const cx = S, cy = S;
  const arc = circlePts(cx, cy, S, a0, a1, 72);
  const sector: Vec2[] = [[cx, cy], ...arc];
  // Glue tab along the second straight edge.
  const e: Vec2 = [Math.cos(a1), Math.sin(a1)];
  const nrm: Vec2 = [-e[1], e[0]];
  const tabPoly: Vec2[] = [[cx, cy], [cx + e[0] * S, cy + e[1] * S], [cx + e[0] * S * 0.95 + nrm[0] * tab, cy + e[1] * S * 0.95 + nrm[1] * tab], [cx + e[0] * S * 0.1 + nrm[0] * tab * 0.6, cy + e[1] * S * 0.1 + nrm[1] * tab * 0.6]];
  const all = [...sector, ...tabPoly];
  const minX = Math.min(...all.map((q) => q[0])), minY = Math.min(...all.map((q) => q[1]));
  const maxX = Math.max(...all.map((q) => q[0])), maxY = Math.max(...all.map((q) => q[1]));
  const body = translate([
    { kind: 'path', closed: true, rings: [tabPoly], stroke: GREY, width: 0.3, dash: [2, 1.5] },
    { kind: 'path', closed: true, rings: [sector], stroke: INK, width: 0.4 },
  ], -minX, -minY);
  return finishItem(`form-${letter}`, `Form ${letter}`, body, maxX - minX, maxY - minY, [
    `Form ${letter}: card cone for the cone roof`,
    `Print on card, cut out, roll into a cone and glue the dashed tab underneath.`,
    `Wide end ${formatLen(2 * r2, unit)} across. Cover with foil, grease, then drape the dough over it.`,
  ]);
}

/** Size check for the can, jar, rolling pin or cake tin that curved walls are baked over. */
function cylinderForm(p: Piece, letter: string, unit: LenUnit): Item[] {
  const f = p.form!;
  const R = f.radiusCm * 10;
  const dCm = 2 * f.radiusCm;
  const d = formatLen(dCm, unit);
  let body: Shape[];
  let bw: number, bh: number;
  if (R <= 75) {
    body = [
      { kind: 'path', closed: true, rings: [circlePts(R, R, R)], stroke: INK, width: 0.4 },
      { kind: 'path', closed: false, rings: [[[R - 4, R], [R + 4, R]], [[R, R - 4], [R, R + 4]]], stroke: GREY, width: 0.25 },
    ];
    bw = bh = 2 * R;
  } else {
    // Big radius: a quarter-circle gauge to hold against the tin.
    body = [{ kind: 'path', closed: true, rings: [[[0, R], ...circlePts(0, R, R, -Math.PI / 2, 0, 48), [0, R]]], stroke: INK, width: 0.4 }];
    bw = bh = R;
  }
  const items = [finishItem(`form-${letter}`, `Form ${letter}`, body, bw, bh, [
    `Form ${letter}: ${cylinderFormName(dCm)}, ${d} across`,
    R <= 75 ? 'Stand it on this circle: it should just cover it.' : 'Hold the curve against it: it should follow it closely.',
    'Wrap it in foil and grease it, then lay the dough over the outside.',
  ])];
  if (dCm < 3 || dCm > 32) {
    // Nothing in the kitchen is this size: roll a tube from card.
    const W = 2 * Math.PI * R + 15;
    const H = Math.max(20, f.lengthCm * 10 + 10);
    items.push(finishItem(`tube-${letter}`, `Tube ${letter}`, [
      { kind: 'path', closed: true, rings: [[[0, 0], [W, 0], [W, H], [0, H]]], stroke: INK, width: 0.4 },
      { kind: 'path', closed: false, rings: [[[W - 15, 0], [W - 15, H]]], stroke: GREY, width: 0.3, dash: [2, 1.5] },
    ], W, H, [
      `Form ${letter}: card tube ${d} across`,
      'If you have nothing this size: print on card, roll it up and glue the strip past the dashed line.',
      'Cover with foil before baking.',
    ]));
  }
  return items;
}

/** What to look for in the kitchen for a cylinder form of this diameter (cm). */
export function cylinderFormName(dCm: number): string {
  if (dCm < 3) return 'a wooden dowel or thin rolling pin';
  if (dCm <= 7) return 'a rolling pin or small can';
  if (dCm <= 12) return 'a can or jar';
  if (dCm <= 32) return 'a round cake tin or pot, on its side';
  return 'a large tube';
}

/** A quarter-circle gauge to check the bowl that dome sections are baked over. */
function bowlForm(p: Piece, letter: string, unit: LenUnit): Item {
  const R = p.form!.radiusCm * 10;
  const pie: Vec2[] = [[0, R], ...circlePts(0, R, R, -Math.PI / 2, 0, 48), [0, R]];
  return finishItem(`form-${letter}`, `Form ${letter}`, [
    { kind: 'path', closed: true, rings: [pie], stroke: INK, width: 0.4 },
  ], R, R, [
    `Form ${letter}: bowl ${formatLen(2 * p.form!.radiusCm, unit)} across`,
    'Cut out and hold the curved edge against the outside of your bowl: it should follow it closely.',
    'An oven-safe glass or metal bowl, or a ball of crumpled foil, works well.',
  ]);
}

/** Form patterns, one per curved surface. Returns items and a map piece group -> form label. */
function formItems(groups: ReturnType<typeof templateGroups>, unit: LenUnit): { items: Item[]; labels: Map<string, string> } {
  const items: Item[] = [];
  const labels = new Map<string, string>();
  const seen = new Set<string>();
  for (const g of groups) {
    const p = g.pieces[0];
    if (!p.formed || !p.form || !p.curveKey || seen.has(p.curveKey)) continue;
    seen.add(p.curveKey);
    const label = `${g.letter}`;
    labels.set(p.curveKey, label);
    if (p.form.kind === 'cone') items.push(coneForm(p, label, unit));
    else if (p.form.kind === 'cylinder') items.push(...cylinderForm(p, label, unit));
    else items.push(bowlForm(p, label, unit));
  }
  return { items, labels };
}

// ---------- pages ----------

const MARGIN = 8;
const HEADER = 15;
const FOOTER = 8;
const OVERLAP = 12;

function header(page: Page, title: string, sub: string, unit: LenUnit): Shape[] {
  const x0 = MARGIN, y0 = MARGIN;
  const barLen = unit === 'in' ? 50.8 : 50;
  const bx = page.width - MARGIN - barLen;
  const ticks: Vec2[][] = [];
  const step = unit === 'in' ? 12.7 : 10;
  for (let x = 0; x <= barLen + 1e-6; x += step) ticks.push([[bx + x, y0 + 7], [bx + x, y0 + 10]]);
  return [
    { kind: 'text', text: title, size: 4.2, bold: true, x: x0, y: y0 + 3.5 },
    { kind: 'text', text: sub, size: 2.6, color: '#444444', x: x0, y: y0 + 9 },
    { kind: 'path', closed: false, rings: [[[bx, y0 + 10], [bx + barLen, y0 + 10]], ...ticks], stroke: INK, width: 0.3 },
    { kind: 'text', text: unit === 'in' ? 'This bar = 2 in' : 'This bar = 5 cm', size: 2.6, anchor: 'end', x: page.width - MARGIN, y: y0 + 5 },
    { kind: 'path', closed: false, rings: [[[x0, y0 + 12], [page.width - MARGIN, y0 + 12]]], stroke: LIGHT, width: 0.2 },
  ];
}

function footer(page: Page, n: number, total: number): Shape[] {
  const y = page.height - MARGIN + 2;
  return [
    { kind: 'text', text: 'Solid line: cut here · Dashed: finished face before the thickness adjustment · TOP: points up on the house', size: 2.4, color: GREY, x: MARGIN, y },
    { kind: 'text', text: `Page ${n} of ${total}`, size: 2.6, anchor: 'end', x: page.width - MARGIN, y },
  ];
}

export interface TemplateSet {
  pages: Page[];
  /** All templates once, at 1:1, on one large sheet (for cutting machines and big printers). */
  sheet: Page;
  tiledPieces: string[];
}

export function buildTemplates(a: Analysis, plan: Plan, opts: TemplateOptions): TemplateSet {
  const paper = PAPER[opts.paper];
  const cw = paper.width - 2 * MARGIN;
  const ch = paper.height - 2 * MARGIN - HEADER - FOOTER;
  const groups = templateGroups(a, plan);
  const forms = formItems(groups, opts.unit);

  const fits = (it: Item) => it.w <= cw && it.h <= ch;
  const normal: Item[] = [];
  const oversize: Item[] = [];
  const consider = (make: (rot: boolean) => Item) => {
    const a0 = make(false);
    if (fits(a0)) return normal.push(a0);
    const a1 = make(true);
    if (fits(a1)) return normal.push(a1);
    const tiles = (it: Item) => Math.ceil((it.w - OVERLAP) / (cw - OVERLAP)) * Math.ceil((it.h - OVERLAP) / (ch - OVERLAP));
    oversize.push(tiles(a1) < tiles(a0) ? a1 : a0);
  };
  for (const g of groups) consider((rot) => pieceItem(g, opts.unit, rot, g.pieces[0].curveKey ? forms.labels.get(g.pieces[0].curveKey) : undefined));
  for (const it of forms.items) {
    if (fits(it)) normal.push(it);
    else oversize.push(it);
  }

  // Pack the ones that fit onto pages.
  const packed = packShelves(normal.map((it, id) => ({ id, w: it.w, h: it.h, canRotate: false })), cw, ch, 4);
  const pageShapes: { shapes: Shape[]; sub: string }[] = [];
  for (let b = 0; b < packed.bins; b++) pageShapes.push({ shapes: [], sub: 'Print at 100% ("Actual size"), not "Fit to page". Check the bar on the right with a ruler.' });
  for (const pl of packed.placed) {
    const it = normal[pl.id];
    pageShapes[pl.bin].shapes.push(...translate(it.shapes, MARGIN + pl.x, MARGIN + HEADER + pl.y));
  }

  // Big pieces are split over several pages that overlap by a strip.
  const tiledPieces: string[] = [];
  for (const it of oversize) {
    tiledPieces.push(it.label);
    const nx = Math.max(1, Math.ceil((it.w - OVERLAP) / (cw - OVERLAP)));
    const ny = Math.max(1, Math.ceil((it.h - OVERLAP) / (ch - OVERLAP)));
    let k = 0;
    for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
      k++;
      const ox = ix * (cw - OVERLAP), oy = iy * (ch - OVERLAP);
      const x0 = MARGIN, y0 = MARGIN + HEADER;
      const shapes: Shape[] = [];
      if (ix < nx - 1) shapes.push({ kind: 'path', closed: true, fill: '#ececec', rings: [[[x0 + cw - OVERLAP, y0], [x0 + cw, y0], [x0 + cw, y0 + ch], [x0 + cw - OVERLAP, y0 + ch]]] });
      if (iy < ny - 1) shapes.push({ kind: 'path', closed: true, fill: '#ececec', rings: [[[x0, y0 + ch - OVERLAP], [x0 + cw, y0 + ch - OVERLAP], [x0 + cw, y0 + ch], [x0, y0 + ch]]] });
      if (ix > 0) shapes.push({ kind: 'path', closed: false, stroke: GREY, width: 0.25, dash: [3, 2], rings: [[[x0 + OVERLAP, y0], [x0 + OVERLAP, y0 + ch]]] });
      if (iy > 0) shapes.push({ kind: 'path', closed: false, stroke: GREY, width: 0.25, dash: [3, 2], rings: [[[x0, y0 + OVERLAP], [x0 + cw, y0 + OVERLAP]]] });
      shapes.push({ kind: 'clip', x: x0, y: y0, w: cw, h: ch, shapes: translate(it.shapes, x0 - ox, y0 - oy) });
      shapes.push({ kind: 'text', text: `${it.label} · part ${k} of ${nx * ny} (row ${iy + 1}, column ${ix + 1})`, size: 3.2, bold: true, anchor: 'end', color: GREY, x: x0 + cw - 2, y: y0 + ch - 2 });
      pageShapes.push({
        shapes,
        sub: `Big template: tape the ${nx * ny} parts together, grey strip under the next part's dashed line.`,
      });
    }
  }

  const total = pageShapes.length;
  const pages: Page[] = pageShapes.map((ps, i) => {
    const page: Page = { width: paper.width, height: paper.height, shapes: [] };
    page.shapes = [...header(page, `${opts.title} — gingerbread templates`, ps.sub, opts.unit), ...ps.shapes, ...footer(page, i + 1, total)];
    return page;
  });

  // One big 1:1 sheet with everything.
  const all = [...normal, ...oversize];
  const widest = Math.max(0, ...all.map((it) => it.w));
  const sheetW = Math.max(500, widest + 2 * MARGIN);
  const sp = packShelves(all.map((it, id) => ({ id, w: it.w, h: it.h, canRotate: false })), sheetW - 2 * MARGIN, 1e7, 5);
  const sheetShapes: Shape[] = [];
  for (const pl of sp.placed) sheetShapes.push(...translate(all[pl.id].shapes, MARGIN + pl.x, MARGIN + HEADER + pl.y));
  const sheet: Page = { width: sheetW, height: (sp.usedHeight[0] ?? 0) + 2 * MARGIN + HEADER, shapes: [] };
  sheet.shapes = [...header(sheet, `${opts.title} — gingerbread templates (1:1)`, 'Actual size. Every template once; cut the quantity shown.', opts.unit), ...sheetShapes];
  return { pages, sheet, tiledPieces };
}

// ---------- baking sheet plan ----------

export interface SheetLayout {
  sheets: { pieces: { index: number; placement: Placement }[] }[];
  /** Pieces too large for the baking sheet. */
  tooBig: number[];
}

/** Arrange every piece to bake on baking sheets (1.5 cm apart, 1 cm from the edge). */
export function bakingSheets(a: Analysis, plan: Plan, sheet: { widthCm: number; heightCm: number }): SheetLayout {
  const items = plan.order.map((i) => ({ id: i, w: a.pieces[i].cut.widthCm, h: a.pieces[i].cut.heightCm, canRotate: true }));
  const res = packShelves(items, sheet.widthCm - 2, sheet.heightCm - 2, 1.5);
  const sheets: SheetLayout['sheets'] = Array.from({ length: res.bins }, () => ({ pieces: [] }));
  for (const pl of res.placed) sheets[pl.bin].pieces.push({ index: pl.id, placement: pl });
  return { sheets, tooBig: res.oversize };
}

/** Small SVG of one baking sheet with its pieces, for the instructions. */
export function sheetSvg(a: Analysis, plan: Plan, sheet: { widthCm: number; heightCm: number }, s: SheetLayout['sheets'][number], px = 260): string {
  const k = px / sheet.widthCm;
  const H = sheet.heightCm * k;
  const parts = s.pieces.map(({ index, placement: pl }) => {
    const p = a.pieces[index];
    const c = p.cut;
    const tf = (q: Vec2): Vec2 => {
      const x = q[0] - c.minX, y = q[1] - c.minY;
      // Rotated pieces are turned a quarter turn: (x, y) -> (h - y, x).
      const [rx, ry] = pl.rotated ? [c.heightCm - y, x] : [x, y];
      return [(1 + pl.x + rx) * k, H - (1 + pl.y + ry) * k];
    };
    const d = [c.outer, ...c.holes].filter((r) => r.length >= 3)
      .map((r) => r.map(tf).map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('') + 'Z').join('');
    const cx = (1 + pl.x + pl.w / 2) * k, cy = H - (1 + pl.y + pl.h / 2) * k;
    const fs = Math.max(8, Math.min(14, Math.min(pl.w, pl.h) * k * 0.4));
    return `<path d="${d}" fill="#e3b27c" fill-rule="evenodd" stroke="#7a4a22" stroke-width="1"/><text x="${cx.toFixed(1)}" y="${(cy + fs * 0.35).toFixed(1)}" font-size="${fs.toFixed(0)}" text-anchor="middle" font-weight="700" fill="#3b2a1c">${plan.labels[index]}</text>`;
  });
  return `<svg class="sheet-svg" viewBox="0 0 ${px} ${H.toFixed(1)}" width="${px}" height="${H.toFixed(0)}" role="img" aria-label="Baking sheet layout"><rect x="0.5" y="0.5" width="${px - 1}" height="${(H - 1).toFixed(1)}" rx="6" fill="#f3efe9" stroke="#b9aa98"/>${parts.join('')}</svg>`;
}

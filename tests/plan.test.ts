import { describe, expect, it } from 'vitest';
import { analyzeModel, groupLabel, type AnalysisOptions } from '../src/analysis/pieces';
import { detailParams } from '../src/analysis/detail';
import { offsetEdges } from '../src/analysis/joints';
import { buildBuildingPositions } from '../src/model/buildingGeometry';
import { signedArea, type Vec2 } from '../src/model/polygon';
import type { BuildingSpec, RoofShape } from '../src/model/types';
import { assemblyOrder, buildPlan, letterFor } from '../src/plan/assembly';
import { estimate, fraction } from '../src/plan/estimate';
import { packShelves } from '../src/plan/layout';
import { pagesToPdf, pageToSvg, type Shape } from '../src/plan/draw';
import { bakingSheets, buildTemplates } from '../src/plan/templates';
import { instructionsHtml } from '../src/ui/instructions';

function spec(outer: Vec2[], shape: RoofShape, eave: number, roof: number): BuildingSpec {
  return {
    id: 't', outer, holes: [], minHeight: 0, eaveHeight: eave, roofHeight: roof, roofShape: shape,
    roofOrientation: 'along', guessed: { height: false, roofShape: false, roofHeight: false },
  };
}
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const circle = (r: number, n: number): Vec2[] =>
  Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as Vec2);
const opts = (over: Partial<AnalysisOptions> = {}): AnalysisOptions => ({
  detail: detailParams(3), cmPerM: 2.5, curveMode: 'formed', thicknessCm: 0.6, sheet: { widthCm: 40, heightCm: 30 }, ...over,
});
const T = 0.6;

describe('thickness compensation', () => {
  const a = analyzeModel(buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2)), opts());
  const by = (role: string) => a.pieces.filter((p) => p.role === role);
  const pitch = Math.atan2(2, 3);

  it('keeps the base full size: walls stand on it', () => {
    const base = by('base')[0];
    expect(base.cut.widthCm).toBeCloseTo(25, 2);
    expect(base.cut.heightCm).toBeCloseTo(15, 2);
  });

  it('tucks the gable walls between the long walls', () => {
    const long = by('wall').filter((w) => w.outer.length === 4);
    const gable = by('wall').filter((w) => w.outer.length === 5);
    for (const w of long) expect(w.cut.widthCm).toBeCloseTo(25, 2);
    for (const w of gable) expect(w.cut.widthCm).toBeCloseTo(15 - 2 * T, 2);
  });

  it('lowers the walls by the base below and the roof above', () => {
    const long = by('wall').find((w) => w.outer.length === 4)!;
    // Under the roof the wall stops where the roof's inner face is.
    expect(long.cut.heightCm).toBeCloseTo(7.5 - T - T / Math.cos(pitch), 2);
  });

  it('cuts both roof panels back a little at the ridge so they stay identical', () => {
    const roofs = by('roof');
    expect(roofs).toHaveLength(2);
    expect(roofs[0].quantity).toBe(2);
    const slope = Math.hypot(3, 2) * 2.5;
    expect(roofs[0].cut.heightCm).toBeCloseTo(slope - T * Math.tan(pitch), 2);
    expect(a.joints.find((j) => a.pieces[j.a].role === 'roof' && a.pieces[j.b].role === 'roof')?.kind).toBe('mitre');
  });

  it('goes round a square house in a pinwheel so all walls stay identical', () => {
    const sq = analyzeModel(buildBuildingPositions(spec(rect(6, 6), 'flat', 3, 0)), opts());
    const walls = sq.pieces.filter((p) => p.role === 'wall');
    expect(walls.every((w) => w.quantity === 4)).toBe(true);
    for (const w of walls) expect(w.cut.widthCm).toBeCloseTo(15 - T, 2);
  });

  it('extends a wall across an inside corner instead of shortening it', () => {
    const L = analyzeModel(buildBuildingPositions(spec([[0, 0], [8, 0], [8, 4], [4, 4], [4, 8], [0, 8]], 'flat', 3, 0)), opts());
    const inside = L.joints.filter((j) => !j.convex);
    expect(inside).toHaveLength(1);
    const w = L.pieces[inside[0].winner!];
    // 4 m wall: one end tucks behind its outer neighbor (−t), the other reaches across the inside corner (+t).
    expect(w.cut.widthCm).toBeCloseTo(10, 2);
    const loser = L.pieces[inside[0].a === inside[0].winner ? inside[0].b : inside[0].a];
    expect(loser.cut.widthCm).toBeLessThanOrEqual(10 + 1e-6);
  });

  it('leaves smooth seams (curved panels, dome gores) alone', () => {
    const d = analyzeModel(buildBuildingPositions(spec(circle(3, 24), 'dome', 4, 3), { curveSegments: 12 }), opts());
    const gores = d.pieces.filter((p) => p.surface === 'dome');
    for (const g of gores) expect(Math.abs(g.cut.areaCm2 - Math.abs(signedArea(g.outer)))).toBeLessThan(1e-6);
    expect(d.joints.filter((j) => d.pieces[j.a].surface === 'dome' && d.pieces[j.b].surface === 'dome').every((j) => j.kind === 'seam')).toBe(true);
  });

  it('never trims between panels of the same curved wall, even a coarse one', () => {
    const t = analyzeModel(buildBuildingPositions(spec(circle(3, 12), 'flat', 6, 0)), opts());
    const panels = t.pieces.filter((p) => p.formed);
    expect(panels.length).toBeGreaterThanOrEqual(2);
    for (const p of panels) expect(p.cut.widthCm).toBeCloseTo(p.widthCm, 6);
  });

  it('can be switched off', () => {
    const off = analyzeModel(buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2)), opts({ compensate: false }));
    for (const p of off.pieces) expect(p.cut.areaCm2).toBeCloseTo(Math.abs(signedArea(p.outer)), 6);
  });

  it('offsets polygon edges by individual amounts', () => {
    const sq: Vec2[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const r = offsetEdges(sq, [1, 0, 2, 0]);
    expect(Math.abs(signedArea(r))).toBeCloseTo(10 * 7, 6);
    const grown = offsetEdges(sq, [-1, -1, -1, -1]);
    expect(Math.abs(signedArea(grown))).toBeCloseTo(144, 6);
  });
});

describe('assembly plan', () => {
  it('builds base, then walls, then roof, then decorations', () => {
    const house = buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2));
    const chimney = buildBuildingPositions(spec([[2, 1], [2.3, 1], [2.3, 1.3], [2, 1.3]], 'flat', 6, 0));
    const a = analyzeModel([...house, ...chimney], opts());
    const plan = buildPlan(a);
    const roles = plan.order.map((i) => a.pieces[i].role);
    expect(roles[0]).toBe('base');
    expect(roles.lastIndexOf('wall')).toBeLessThan(roles.indexOf('roof'));
    expect(new Set(plan.order).size).toBe(plan.order.length);
    expect(plan.order.length).toBe(a.pieces.filter((p) => p.role !== 'decoration').length);
    // A drying pause before the roof, decorating last.
    const kinds = plan.steps.map((s) => s.kind);
    expect(kinds).toContain('wait');
    expect(kinds[kinds.length - 1]).toBe('decorate');
    expect(plan.steps[plan.steps.length - 1].text.join(' ')).toMatch(/icing or use candy/);
    // Every baked piece is added exactly once.
    const added = plan.steps.flatMap((s) => s.add).filter((i) => a.pieces[i].role !== 'decoration');
    expect(added.sort((x, y) => x - y)).toEqual([...plan.order].sort((x, y) => x - y));
  });

  it('walks round the walls from one neighbor to the next', () => {
    const a = analyzeModel(buildBuildingPositions(spec(rect(10, 6), 'flat', 3, 0)), opts());
    const order = assemblyOrder(a);
    const walls = order.filter((i) => a.pieces[i].role === 'wall');
    const touches = (x: number, y: number) => a.joints.some((j) => (j.a === x && j.b === y) || (j.a === y && j.b === x));
    for (let k = 1; k < walls.length; k++) expect(touches(walls[k - 1], walls[k])).toBe(true);
  });

  it('labels pieces by template letter and copy number', () => {
    const a = analyzeModel(buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2)), opts());
    const plan = buildPlan(a);
    expect(plan.labels[plan.order[0]]).toBe('A');
    const roofLabels = plan.order.filter((i) => a.pieces[i].role === 'roof').map((i) => plan.labels[i]);
    expect(roofLabels[0]).toMatch(/^[A-Z]1$/);
    expect(roofLabels[1]).toMatch(/^[A-Z]2$/);
    expect(letterFor(0)).toBe('A');
    expect(letterFor(25)).toBe('Z');
    expect(letterFor(26)).toBe('AA');
  });

  it('names groups of identical pieces', () => {
    const a = analyzeModel(buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2)), opts());
    const names = new Set(a.pieces.map((p) => groupLabel(a.pieces.filter((q) => q.shapeGroup === p.shapeGroup))));
    expect(names).toContain('Roof, north & south slopes');
    expect(names).toContain('East & west walls');
  });

  it('puts upper floors after the roof they stand on', () => {
    const lower = spec(rect(10, 10), 'flat', 3, 0);
    const upper: BuildingSpec = { ...spec([[3, 3], [7, 3], [7, 7], [3, 7]], 'flat', 6, 0), id: 'u', minHeight: 3 };
    const a = analyzeModel([...buildBuildingPositions(lower), ...buildBuildingPositions(upper)], opts({ cmPerM: 2 }));
    const order = assemblyOrder(a);
    const lowerRoof = order.findIndex((i) => a.pieces[i].role === 'roof' && a.pieces[i].yRange[0] < 3.1);
    const upperWall = order.findIndex((i) => a.pieces[i].role === 'wall' && a.pieces[i].yRange[0] > 2.9);
    expect(lowerRoof).toBeGreaterThanOrEqual(0);
    expect(upperWall).toBeGreaterThan(lowerRoof);
  });
});

describe('estimates', () => {
  it('scales dough with area and thickness', () => {
    const pos = buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2));
    const thin = estimate(analyzeModel(pos, opts({ thicknessCm: 0.4 })));
    const thick = estimate(analyzeModel(pos, opts({ thicknessCm: 0.8 })));
    expect(thick.doughGrams).toBeGreaterThan(thin.doughGrams * 1.7);
    expect(thin.doughBatches).toBeGreaterThanOrEqual(0.5);
    expect(thin.seamCm).toBeGreaterThan(100);
    expect(thin.icingBatches).toBeGreaterThanOrEqual(0.5);
    expect(thick.bakeMinutes[0]).toBeGreaterThan(thin.bakeMinutes[0]);
    expect(thin.dough.find((d) => d.name.includes('flour'))).toBeDefined();
  });

  it('formats kitchen fractions', () => {
    expect(fraction(1.5)).toBe('1½');
    expect(fraction(0.25)).toBe('¼');
    expect(fraction(2)).toBe('2');
  });
});

describe('layout and templates', () => {
  it('packs without overlaps and inside the bin', () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ id: i, w: 10 + (i * 7) % 40, h: 5 + (i * 11) % 30, canRotate: true }));
    const r = packShelves(items, 100, 80, 2);
    expect(r.oversize).toHaveLength(0);
    expect(r.placed).toHaveLength(30);
    for (const p of r.placed) {
      expect(p.x + p.w).toBeLessThanOrEqual(100 + 1e-9);
      expect(p.y + p.h).toBeLessThanOrEqual(80 + 1e-9);
    }
    for (const p of r.placed) for (const q of r.placed) {
      if (p === q || p.bin !== q.bin) continue;
      const overlap = p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
      expect(overlap).toBe(false);
    }
  });

  const a = analyzeModel(buildBuildingPositions(spec(circle(3, 32), 'cone', 6, 5)), opts());
  const plan = buildPlan(a);

  it('makes a template per shape plus a cone form pattern', () => {
    const t = buildTemplates(a, plan, { unit: 'cm', paper: 'a4', title: 'Tower' });
    expect(t.pages.length).toBeGreaterThan(0);
    const texts = t.pages.flatMap((p) => collectText(p.shapes));
    for (const letter of plan.letters.values()) expect(texts.some((s) => s.startsWith(`${letter}  `))).toBe(true);
    expect(texts.some((s) => s.includes('card cone'))).toBe(true);
    // Everything sits on the paper.
    for (const p of t.pages) for (const s of p.shapes) if (s.kind === 'path') for (const r of s.rings) for (const [x, y] of r) {
      expect(x).toBeGreaterThanOrEqual(-1e-6);
      expect(x).toBeLessThanOrEqual(p.width + 1e-6);
      expect(y).toBeLessThanOrEqual(p.height + 1e-6);
    }
  });

  it('splits pieces bigger than the paper over several overlapping pages', () => {
    const big = analyzeModel(buildBuildingPositions(spec(rect(10, 6), 'flat', 3, 0)), opts({ cmPerM: 4, sheet: { widthCm: 60, heightCm: 50 } }));
    const t = buildTemplates(big, buildPlan(big), { unit: 'cm', paper: 'letter', title: 'Big' });
    expect(t.tiledPieces.length).toBeGreaterThan(0);
    const texts = t.pages.flatMap((p) => collectText(p.shapes));
    expect(texts.some((s) => /part 1 of \d/.test(s))).toBe(true);
  });

  it('writes a valid PDF and SVG', () => {
    const t = buildTemplates(a, plan, { unit: 'in', paper: 'letter', title: 'Tower – “test”' });
    const pdf = pagesToPdf(t.pages);
    const text = Array.from(pdf, (b) => String.fromCharCode(b)).join('');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    const start = Number(text.match(/startxref\n(\d+)/)![1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    // Each xref entry points at the start of its object.
    const entries = [...text.slice(start).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
    entries.forEach((off, i) => expect(text.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    expect(text).toContain(`/Count ${t.pages.length}`);
    // Letter paper in points.
    expect(text).toContain('/MediaBox [0 0 612.00 792.00]');
    const svg = pageToSvg(t.sheet);
    expect(svg).toContain('<svg');
    expect(svg).toMatch(/width="\d+(\.\d+)?mm"/);
  });

  it('lays pieces out on baking sheets', () => {
    const s = bakingSheets(a, plan, { widthCm: 40, heightCm: 30 });
    const placed = s.sheets.flatMap((x) => x.pieces.map((p) => p.index));
    expect(placed.length + s.tooBig.length).toBe(plan.order.length);
  });

  it('renders the instructions document', () => {
    const html = instructionsHtml({
      title: 'Tower', analysis: a, plan, estimate: estimate(a), sheets: bakingSheets(a, plan, { widthCm: 40, heightCm: 30 }),
      sheetSize: { widthCm: 40, heightCm: 30 }, unit: 'cm', size: { width: 15, depth: 15, height: 27.5 }, ratio: '1:40',
      templatePages: 3, paperLabel: 'A4',
    });
    expect(html).toContain('Shopping list');
    expect(html).toContain('card cone');
    expect((html.match(/class="doc-step"/g) ?? []).length).toBe(plan.steps.length);
  });
});

function collectText(shapes: Shape[]): string[] {
  return shapes.flatMap((s) => (s.kind === 'text' ? [s.text] : s.kind === 'clip' ? collectText(s.shapes) : []));
}

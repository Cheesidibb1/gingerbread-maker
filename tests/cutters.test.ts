import { describe, expect, it } from 'vitest';
import { analyzeModel } from '../src/analysis/pieces';
import { detailParams } from '../src/analysis/detail';
import { buildBuildingPositions } from '../src/model/buildingGeometry';
import { signedArea, type Vec2 } from '../src/model/polygon';
import type { BuildingSpec } from '../src/model/types';
import { buildPlan } from '../src/plan/assembly';
import { offsetRing, selfIntersects } from '../src/cutters/offset';
import {
  buildCutter, defaultHeightMm, openingCutterSpecs, pieceCutterSpecs, type CutterOptions, type CutterSpec,
} from '../src/cutters/cutter';
import { crc32, stlBinary, zipFiles } from '../src/cutters/files';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const opts = (over: Partial<CutterOptions> = {}): CutterOptions => ({
  wallMm: 1.2, heightMm: 15, handle: 'rim', bed: { widthMm: 220, depthMm: 220 }, ...over,
});
const spec = (outer: Vec2[], holes: Vec2[][] = []): CutterSpec => ({
  key: 't', label: 'A', name: 'Test', kind: 'piece', quantity: 1, outer, holes,
});

/** Every edge used exactly twice, in opposite directions, per closed shell (overlapping shells allowed). */
function openEdges(t: Float32Array): number {
  const key = (i: number) => `${t[i].toFixed(4)},${t[i + 1].toFixed(4)},${t[i + 2].toFixed(4)}`;
  const count = new Map<string, number>();
  for (let i = 0; i < t.length; i += 9) {
    const v = [key(i), key(i + 3), key(i + 6)];
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3];
      count.set(`${a}|${b}`, (count.get(`${a}|${b}`) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const [e, n] of count) {
    const [a, b] = e.split('|');
    if ((count.get(`${b}|${a}`) ?? 0) !== n) open++;
  }
  return open;
}

describe('offsetRing', () => {
  it('grows a square by d on every side, with rounded corners', () => {
    const out = offsetRing(rect(10, 10), 1);
    const xs = out.map((p) => p[0]), ys = out.map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(-1, 6);
    expect(Math.max(...ys)).toBeCloseTo(11, 6);
    // Area of a rounded square: 100 + 4·10·1 + π·1² (polygonal arc slightly less).
    expect(signedArea(out)).toBeGreaterThan(140 + Math.PI * 0.95);
    expect(signedArea(out)).toBeLessThanOrEqual(140 + Math.PI + 1e-9);
  });

  it('shrinks a square inward with sharp (mitred) corners', () => {
    const out = offsetRing(rect(10, 10), -1);
    expect(out).toHaveLength(4);
    expect(signedArea(out)).toBeCloseTo(64, 6);
  });

  it('keeps the winding of a clockwise ring', () => {
    const cw = rect(10, 10).reverse();
    expect(signedArea(offsetRing(cw, 1))).toBeLessThan(0);
  });

  it('drops edges the offset swallows and vanishes when shrunk too far', () => {
    // A 10x10 square with a 0.5 wide bump on top; shrinking by 1 swallows the bump.
    const bump: Vec2[] = [[0, 0], [10, 0], [10, 10], [5.25, 10], [5.25, 10.5], [4.75, 10.5], [4.75, 10], [0, 10]];
    const out = offsetRing(bump, -1);
    expect(Math.max(...out.map((p) => p[1]))).toBeCloseTo(9, 6);
    expect(signedArea(out)).toBeCloseTo(64, 6);
    expect(selfIntersects(out)).toBe(false);
    expect(offsetRing(rect(4, 4), -2.5)).toEqual([]);
  });

  it('closes up a slot narrower than the offset', () => {
    const slot: Vec2[] = [[0, 0], [10, 0], [10, 10], [5.25, 10], [5.25, 8], [4.75, 8], [4.75, 10], [0, 10]];
    const out = offsetRing(slot, 1);
    expect(selfIntersects(out)).toBe(false);
    // Along the top only the middle of the closed gap remains, on the straight edge at y = 11.
    const top = out.filter((p) => p[0] > 0.5 && p[0] < 9.5 && p[1] > 0);
    expect(top).toHaveLength(1);
    expect(top[0][0]).toBeCloseTo(5, 6);
    expect(top[0][1]).toBeCloseTo(11, 6);
    // A wider slot stays open, with mitred inside corners.
    const wide = offsetRing(slot, 0.2);
    expect(selfIntersects(wide)).toBe(false);
    expect(wide.some((p) => Math.abs(p[0] - 5.05) < 1e-6 && Math.abs(p[1] - 8.2) < 1e-6)).toBe(true);
  });

  it('detects a ring that crosses itself', () => {
    expect(selfIntersects([[0, 0], [2, 2], [2, 0], [0, 2]])).toBe(true);
    expect(selfIntersects(rect(2, 2))).toBe(false);
  });
});

describe('buildCutter', () => {
  it('makes a closed blade with a rim, of the expected volume', () => {
    const c = buildCutter(spec(rect(5, 3)), opts());
    expect(openEdges(c.triangles)).toBe(0);
    const E = 50 * 30;
    const B = signedArea(offsetRing(rect(50, 30), 1.2));
    const R = signedArea(offsetRing(rect(50, 30), 1.2 + 4));
    expect(c.volumeMm3).toBeCloseTo((B - E) * (15 - 2) + (R - E) * 2, 1);
    expect(c.sizeMm[0]).toBeCloseTo(50 + 2 * 5.2, 6);
    expect(c.sizeMm[1]).toBeCloseTo(30 + 2 * 5.2, 6);
    expect(c.sizeMm[2]).toBe(15);
    expect(c.fitsBed).toBe(true);
    expect(c.bars).toBe(0);
  });

  it('keeps the inside of the blade exactly on the cut line', () => {
    const c = buildCutter(spec(rect(5, 3)), opts({ handle: 'none' }));
    // Highest triangles are the blade tip: an annulus between the cut line and the blade's outside.
    const xs: number[] = [];
    for (let i = 0; i < c.triangles.length; i += 3) if (c.triangles[i + 2] === 15) xs.push(Math.abs(c.triangles[i]));
    expect(Math.min(...xs)).toBeGreaterThan(24.99);
    expect(Math.max(...xs)).toBeCloseTo(26.2, 4);
    expect(c.volumeMm3).toBeCloseTo((signedArea(offsetRing(rect(50, 30), 1.2)) - 1500) * 15, 1);
  });

  it('turns a long cutter to fit the bed, or flags it', () => {
    const long = buildCutter(spec(rect(25, 2.5)), opts({ bed: { widthMm: 220, depthMm: 220 } }));
    expect(long.fitsBed).toBe(true); // fits diagonally
    expect(long.rotationDeg % 90).not.toBe(0);
    expect(long.sizeMm[0]).toBeLessThanOrEqual(220);
    expect(long.sizeMm[1]).toBeLessThanOrEqual(220);
    const huge = buildCutter(spec(rect(40, 30)), opts());
    expect(huge.fitsBed).toBe(false);
    expect(huge.warnings.join(' ')).toMatch(/Too big/);
  });

  it('adds handle bars across big cutters', () => {
    const c = buildCutter(spec(rect(16, 8)), opts({ handle: 'bars' }));
    expect(c.bars).toBe(2);
    expect(openEdges(c.triangles)).toBe(0);
    expect(buildCutter(spec(rect(3, 3)), opts({ handle: 'bars' })).bars).toBe(0);
  });

  it('gives openings their own blade and ties it on with a bar', () => {
    const c = buildCutter(spec(rect(10, 8), [[[3, 3], [3, 5], [5, 5], [5, 3]]]), opts({ handle: 'rim' }));
    expect(c.bars).toBe(1);
    expect(openEdges(c.triangles)).toBe(0);
    expect(c.warnings).toEqual([]);
    const tiny = buildCutter(spec(rect(10, 8), [[[3, 3], [3, 3.2], [3.2, 3.2], [3.2, 3]]]), opts());
    expect(tiny.warnings.join(' ')).toMatch(/too small/);
  });

  it('mirrors the shape for printing upside down', () => {
    // An L: the notch is top-right as seen from above while cutting.
    const L: Vec2[] = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]];
    const c = buildCutter(spec(L), opts({ handle: 'none' }));
    // Printed upside down, the notch must be bottom-right (y flipped).
    let hasTopRight = false;
    for (let i = 0; i < c.triangles.length; i += 3) {
      const x = c.triangles[i], y = c.triangles[i + 1];
      if (x > 20 && y > 20) hasTopRight = true;
    }
    expect(hasTopRight).toBe(true); // the long arm of the L goes up after mirroring
    expect(openEdges(c.triangles)).toBe(0);
  });

  it('bridges the rim over a narrow gap between two arms', () => {
    // A U shape with a 6 mm gap: the blades stay apart, the rim closes over the gap.
    const U: Vec2[] = [[0, 0], [5, 0], [5, 4], [2.8, 4], [2.8, 1], [2.2, 1], [2.2, 4], [0, 4]];
    const c = buildCutter(spec(U), opts());
    expect(c.warnings).toEqual([]);
    expect(openEdges(c.triangles)).toBe(0);
    const E = Math.abs(signedArea(U.map(([x, y]) => [x * 10, y * 10] as Vec2)));
    const B = signedArea(offsetRing(U.map(([x, y]) => [x * 10, y * 10] as Vec2), 1.2));
    const R = signedArea(offsetRing(U.map(([x, y]) => [x * 10, y * 10] as Vec2), 5.2));
    expect(c.volumeMm3).toBeCloseTo((B - E) * 13 + (R - E) * 2, 0);
  });
});

describe('cutters from a house', () => {
  const house: BuildingSpec = {
    id: 't', outer: rect(8, 6), holes: [], minHeight: 0, eaveHeight: 3, roofHeight: 2, roofShape: 'gabled',
    roofOrientation: 'along', guessed: { height: false, roofShape: false, roofHeight: false },
  };
  const a = analyzeModel(buildBuildingPositions(house), {
    detail: detailParams(3), cmPerM: 2, curveMode: 'formed', thicknessCm: 0.6, sheet: { widthCm: 40, heightCm: 30 },
  });
  const plan = buildPlan(a);

  it('makes one cutter per template, with the quantity to cut', () => {
    const specs = pieceCutterSpecs(a, plan);
    expect(specs.map((s) => s.label)).toEqual([...plan.letters.values()]);
    expect(specs.reduce((n, s) => n + s.quantity, 0)).toBe(plan.order.length);
    for (const s of specs) {
      const c = buildCutter(s, opts({ heightMm: defaultHeightMm(0.6) }));
      expect(openEdges(c.triangles)).toBe(0);
      expect(c.volumeMm3).toBeGreaterThan(0);
    }
  });

  it('scales window and door cutters with the house, never below a printable size', () => {
    const at2 = openingCutterSpecs(2);
    const door = at2.find((s) => s.name === 'Door')!;
    const xs = door.outer.map((p) => p[0]), ys = door.outer.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(4.2, 6);
    const tiny = openingCutterSpecs(0.5);
    expect(tiny.every((s) => s.enlarged)).toBe(true);
    for (const s of at2) expect(openEdges(buildCutter(s, opts()).triangles)).toBe(0);
  });

  it('makes watertight cutters for every template of many house shapes', () => {
    const L: Vec2[] = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 9], [0, 9]];
    const circle = (r: number, n: number): Vec2[] =>
      Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as Vec2);
    const courtyard: BuildingSpec = { ...house, outer: rect(12, 12), holes: [[[4, 4], [4, 8], [8, 8], [8, 4]]], roofShape: 'flat', roofHeight: 0 };
    const cases: BuildingSpec[] = [
      { ...house, outer: L, roofShape: 'hipped' },
      { ...house, outer: L, roofShape: 'gabled' },
      { ...house, outer: rect(6, 6), roofShape: 'pyramidal' },
      { ...house, outer: rect(8, 5), roofShape: 'skillion', roofDirection: 180 },
      { ...house, outer: circle(3, 24), roofShape: 'cone', roofHeight: 4 },
      { ...house, outer: circle(3, 24), roofShape: 'dome', roofHeight: 3 },
      { ...house, outer: rect(8, 5), roofShape: 'round' },
      courtyard,
    ];
    for (const b of cases) {
      for (const curveMode of ['formed', 'faceted'] as const) {
        const an = analyzeModel(buildBuildingPositions(b), {
          detail: detailParams(3), cmPerM: 2.5, curveMode, thicknessCm: 0.6, sheet: { widthCm: 40, heightCm: 30 },
        });
        const pl = buildPlan(an);
        for (const s of pieceCutterSpecs(an, pl)) {
          for (const handle of ['rim', 'bars', 'none'] as const) {
            const c = buildCutter(s, opts({ handle }));
            const where = `${b.roofShape}/${curveMode}/${s.label} ${s.name}/${handle}`;
            expect(openEdges(c.triangles), where).toBe(0);
            expect(c.volumeMm3, where).toBeGreaterThan(0);
            expect(c.warnings.filter((x) => !/Too big/.test(x)), where).toEqual([]);
          }
        }
      }
    }
  });

  it('picks a cutter height from the dough thickness', () => {
    expect(defaultHeightMm(0.6)).toBe(14);
    expect(defaultHeightMm(0.2)).toBe(12);
  });
});

describe('files', () => {
  it('writes a binary STL', () => {
    const c = buildCutter(spec(rect(3, 3)), opts());
    const bytes = stlBinary(c.triangles);
    const n = c.triangles.length / 9;
    expect(bytes.length).toBe(84 + 50 * n);
    expect(new DataView(bytes.buffer).getUint32(80, true)).toBe(n);
  });

  it('writes a readable stored ZIP', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const z = zipFiles([{ name: 'a.txt', data: 'hello' }, { name: 'b.bin', data: new Uint8Array([1, 2, 3]) }]);
    const dv = new DataView(z.buffer);
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    const end = z.length - 22;
    expect(dv.getUint32(end, true)).toBe(0x06054b50);
    expect(dv.getUint16(end + 10, true)).toBe(2);
    const cd = dv.getUint32(end + 16, true);
    expect(dv.getUint32(cd, true)).toBe(0x02014b50);
    expect(new TextDecoder().decode(z.slice(30 + 5, 30 + 10))).toBe('hello');
  });
});

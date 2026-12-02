import { describe, expect, it } from 'vitest';
import { buildBuildingPositions } from '../src/model/buildingGeometry';
import { clipHalfPlane, minAreaRect, signedArea, type Vec2 } from '../src/model/polygon';
import type { BuildingSpec, RoofShape } from '../src/model/types';

function spec(outer: Vec2[], shape: RoofShape, eave: number, roof: number, extra: Partial<BuildingSpec> = {}): BuildingSpec {
  return {
    id: 't', outer, holes: [], minHeight: 0, eaveHeight: eave, roofHeight: roof, roofShape: shape,
    roofOrientation: 'along', guessed: { height: false, roofShape: false, roofHeight: false }, ...extra,
  };
}

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

/** Signed volume via the divergence theorem (positive for outward-facing closed meshes). */
function volume(pos: number[]): number {
  let v = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = pos.slice(i, i + 9);
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
}

/** Every directed edge must be matched by its reverse exactly once (closed, consistently wound). */
function isWatertight(pos: number[]): boolean {
  const key = (i: number) => `${pos[i].toFixed(4)},${pos[i + 1].toFixed(4)},${pos[i + 2].toFixed(4)}`;
  const edges = new Map<string, number>();
  for (let t = 0; t < pos.length; t += 9) {
    const v = [key(t), key(t + 3), key(t + 6)];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue; // degenerate sliver
    for (let k = 0; k < 3; k++) {
      const e = `${v[k]}|${v[(k + 1) % 3]}`;
      edges.set(e, (edges.get(e) ?? 0) + 1);
    }
  }
  for (const [e, n] of edges) {
    const [a, b] = e.split('|');
    if (edges.get(`${b}|${a}`) !== n) return false;
  }
  return true;
}

const maxY = (pos: number[]) => Math.max(...pos.filter((_, i) => i % 3 === 1));

describe('building geometry', () => {
  it('builds a flat box with the right volume', () => {
    const p = buildBuildingPositions(spec(rect(10, 6), 'flat', 4, 0));
    expect(volume(p)).toBeCloseTo(240, 6);
    expect(isWatertight(p)).toBe(true);
  });

  it('builds a gabled roof: prism volume and ridge height', () => {
    const p = buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2));
    expect(volume(p)).toBeCloseTo(10 * 6 * 3 + (10 * 6 * 2) / 2, 5);
    expect(maxY(p)).toBeCloseTo(5, 6);
    expect(isWatertight(p)).toBe(true);
  });

  it('turns the ridge with roof:orientation=across', () => {
    const along = buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2));
    const across = buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2, { roofOrientation: 'across' }));
    // Same roof rise over a wider span is the same volume, but ridge points differ.
    expect(volume(across)).toBeCloseTo(volume(along), 5);
    const ridgeXs = (pos: number[]) => new Set(pos.flatMap((_, i) => (i % 3 === 1 && Math.abs(pos[i] - 5) < 1e-6 ? [pos[i - 1].toFixed(3)] : [])));
    expect([...ridgeXs(along)].sort()).toEqual(['0.000', '10.000']);
    expect([...ridgeXs(across)]).toEqual(['5.000']);
  });

  it('builds a hipped roof with the textbook volume', () => {
    const L = 10, W = 6, H = 2;
    const p = buildBuildingPositions(spec(rect(L, W), 'hipped', 3, H));
    expect(volume(p)).toBeCloseTo(L * W * 3 + (W * H * (3 * L - W)) / 6, 4);
    expect(isWatertight(p)).toBe(true);
  });

  it('builds a pyramidal roof', () => {
    const p = buildBuildingPositions(spec(rect(8, 6), 'pyramidal', 3, 3));
    expect(volume(p)).toBeCloseTo(8 * 6 * 3 + (8 * 6 * 3) / 3, 4);
    expect(isWatertight(p)).toBe(true);
  });

  it('builds a skillion roof facing the requested direction', () => {
    const p = buildBuildingPositions(spec(rect(10, 6), 'skillion', 3, 2, { roofDirection: 180 }));
    expect(volume(p)).toBeCloseTo(10 * 6 * 3 + (10 * 6 * 2) / 2, 5);
    // Facing south (downhill toward -north) → high edge on the north side (three z = -6).
    let highZ = 0;
    for (let i = 1; i < p.length; i += 3) if (Math.abs(p[i] - 5) < 1e-6) highZ = p[i + 1];
    expect(highZ).toBeCloseTo(-6, 6);
    expect(isWatertight(p)).toBe(true);
  });

  it('handles an L-shaped footprint with a gabled roof', () => {
    const L: Vec2[] = [[0, 0], [12, 0], [12, 5], [5, 5], [5, 10], [0, 10]];
    const p = buildBuildingPositions(spec(L, 'gabled', 3, 2.5));
    expect(volume(p)).toBeGreaterThan(signedArea(L) * 3);
    expect(maxY(p)).toBeLessThanOrEqual(5.5 + 1e-6);
    expect(isWatertight(p)).toBe(true);
  });

  it('keeps courtyards (holes) as walls on flat roofs', () => {
    const p = buildBuildingPositions({
      ...spec(rect(20, 20), 'gabled', 6, 3),
      holes: [[[5, 5], [5, 15], [15, 15], [15, 5]]],
    });
    expect(volume(p)).toBeCloseTo((400 - 100) * 6, 4);
    expect(isWatertight(p)).toBe(true);
  });

  it('accepts clockwise input', () => {
    const p = buildBuildingPositions(spec(rect(4, 4).reverse(), 'flat', 2, 0));
    expect(volume(p)).toBeCloseTo(32, 6);
  });
});

describe('polygon helpers', () => {
  it('finds the oriented bounding box of a rotated rectangle', () => {
    const a = Math.PI / 6;
    const rot = ([x, y]: Vec2): Vec2 => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    const r = minAreaRect(rect(10, 4).map(rot));
    expect(r.halfLength).toBeCloseTo(5, 6);
    expect(r.halfWidth).toBeCloseTo(2, 6);
    expect(Math.abs(r.u[0] * Math.cos(a) + r.u[1] * Math.sin(a))).toBeCloseTo(1, 6);
  });

  it('clips against a half-plane', () => {
    const c = clipHalfPlane(rect(4, 4), { a: 1, b: 0, c: -1 }); // keep x <= 1
    expect(signedArea(c)).toBeCloseTo(4, 6);
  });
});

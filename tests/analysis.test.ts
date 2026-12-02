import { describe, expect, it } from 'vitest';
import { analyzeModel, type AnalysisOptions } from '../src/analysis/pieces';
import { detailParams } from '../src/analysis/detail';
import { buildMesh, symEigen3 } from '../src/analysis/mesh';
import { clusterSimplify, simplifyRing } from '../src/analysis/simplify';
import { unfoldTriangles } from '../src/analysis/unfold';
import { buildBuildingPositions } from '../src/model/buildingGeometry';
import { signedArea, type Vec2 } from '../src/model/polygon';
import type { BuildingSpec, RoofShape } from '../src/model/types';
import * as THREE from 'three';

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
  detail: detailParams(3),
  cmPerM: 2.5,
  curveMode: 'formed',
  thicknessCm: 0.6,
  sheet: { widthCm: 40, heightCm: 30 },
  ...over,
});

describe('analyzeModel: classic gabled house', () => {
  const pos = buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2));
  const a = analyzeModel(pos, opts());
  const by = (role: string) => a.pieces.filter((p) => p.role === role);

  it('finds base, four walls and two roof panels', () => {
    expect(by('base')).toHaveLength(1);
    expect(by('wall')).toHaveLength(4);
    expect(by('roof')).toHaveLength(2);
    expect(a.curved).toHaveLength(0);
  });

  it('measures pieces in cm of gingerbread', () => {
    const roof = by('roof')[0];
    expect(Math.max(roof.widthCm, roof.heightCm)).toBeCloseTo(25, 1);
    expect(Math.min(roof.widthCm, roof.heightCm)).toBeCloseTo(Math.hypot(3, 2) * 2.5, 1);
    expect(roof.pitchDeg).toBeCloseTo((Math.atan2(2, 3) * 180) / Math.PI, 0);
    const gable = by('wall').find((w) => w.outer.length === 5)!;
    expect(gable.widthCm).toBeCloseTo(15, 1);
    expect(gable.heightCm).toBeCloseTo(12.5, 1);
    expect(signedArea(gable.outer)).toBeCloseTo((6 * 3 + 6) * 6.25, 0);
  });

  it('stands walls upright with the gable point at the top', () => {
    const gable = by('wall').find((w) => w.outer.length === 5)!;
    const top = gable.outer.reduce((m, p) => (p[1] > m[1] ? p : m));
    expect(top[0]).toBeCloseTo(gable.widthCm / 2, 1);
  });

  it('groups identical pieces', () => {
    expect(by('roof').every((p) => p.quantity === 2)).toBe(true);
    expect(by('wall').every((p) => p.quantity === 2)).toBe(true);
    expect(a.summary.uniqueShapes).toBe(4);
  });

  it('names walls by compass direction', () => {
    const names = by('wall').map((p) => p.name).sort();
    expect(names).toEqual(['East wall', 'North wall', 'South wall', 'West wall']);
  });
});

describe('analyzeModel: curved parts', () => {
  it('turns a round tower wall into curved panels baked over a form', () => {
    const pos = buildBuildingPositions(spec(circle(3, 32), 'flat', 6, 0));
    const a = analyzeModel(pos, opts());
    expect(a.curved).toHaveLength(1);
    expect(a.curved[0].kind).toBe('cylinder');
    const walls = a.pieces.filter((p) => p.role === 'wall');
    expect(walls.length).toBe(2); // full ring → two half shells
    expect(walls[0].formed).toBe(true);
    expect(walls[0].form?.kind).toBe('cylinder');
    expect(walls[0].form!.surfaceRadiusCm).toBeCloseTo(3 * 2.5, 0);
    expect(walls[0].form!.radiusCm).toBeCloseTo(3 * 2.5 - 0.6, 0); // form = surface minus dough
    const total = walls.reduce((s, w) => s + w.widthCm, 0);
    const perimeter = 32 * 2 * 3 * Math.sin(Math.PI / 32) * 2.5;
    expect(total).toBeCloseTo(perimeter, 0);
    expect(walls[0].heightCm).toBeCloseTo(15, 1);
  });

  it('can split the same wall into flat facets instead', () => {
    const pos = buildBuildingPositions(spec(circle(3, 16), 'flat', 6, 0));
    const a = analyzeModel(pos, opts({ curveMode: 'faceted' }));
    expect(a.pieces.filter((p) => p.role === 'wall')).toHaveLength(16);
    expect(a.pieces.every((p) => !p.formed)).toBe(true);
  });

  it('respects a per-surface override', () => {
    const pos = buildBuildingPositions(spec(circle(3, 16), 'flat', 6, 0));
    const first = analyzeModel(pos, opts());
    const key = first.curved[0].key;
    const second = analyzeModel(pos, opts({ curveOverrides: new Map([[key, 'faceted']]) }));
    expect(second.pieces.filter((p) => p.role === 'wall')).toHaveLength(16);
  });

  it('makes dome gores baked over a bowl', () => {
    const pos = buildBuildingPositions(spec(circle(3, 24), 'dome', 4, 3), { curveSegments: 12 });
    const a = analyzeModel(pos, opts());
    const dome = a.curved.find((c) => c.kind === 'dome');
    expect(dome).toBeDefined();
    const gores = a.pieces.filter((p) => p.surface === 'dome');
    expect(gores.length).toBeGreaterThanOrEqual(4);
    expect(gores[0].form?.kind).toBe('bowl');
    expect(gores[0].form!.surfaceRadiusCm).toBeCloseTo(3 * 2.5, 0);
    expect(gores[0].form!.radiusCm).toBeCloseTo(3 * 2.5 - 0.6, 0);
    // The drum below stays a separate cylinder.
    expect(a.curved.some((c) => c.kind === 'cylinder')).toBe(true);
  });

  it('cuts gores and wall panels along facet lines so they are identical', () => {
    const pos = buildBuildingPositions(spec(circle(3, 48), 'dome', 4, 3), { curveSegments: 12 });
    const a = analyzeModel(pos, opts());
    const gores = a.pieces.filter((p) => p.surface === 'dome');
    expect(48 % gores.length).toBe(0);
    expect(gores.every((g) => g.quantity === gores.length)).toBe(true);
    // Gores flatten to a clean leaf: about the same area, a single pointed top, no slits.
    for (const g of gores) {
      const flat = Math.abs(signedArea(g.outer));
      expect(Math.abs(flat - g.areaCm2) / g.areaCm2).toBeLessThan(0.05);
      expect(g.holes).toHaveLength(0);
      const top = Math.max(...g.outer.map((p) => p[1]));
      expect(g.outer.filter((p) => p[1] > top - 1e-6)).toHaveLength(1);
    }
    const walls = a.pieces.filter((p) => p.surface === 'cylinder');
    expect(walls.every((w) => w.quantity === walls.length)).toBe(true);
    // An unrolled straight wall is a plain rectangle.
    for (const w of walls) {
      expect(w.outer).toHaveLength(4);
      expect(Math.abs(signedArea(w.outer))).toBeCloseTo(w.widthCm * w.heightCm, 1);
    }
  });

  it('recognizes a barrel roof as a horizontal cylinder', () => {
    const pos = buildBuildingPositions(spec(rect(12, 6), 'round', 3, 2.5), { curveSegments: 12 });
    const a = analyzeModel(pos, opts());
    expect(a.curved.map((c) => c.label)).toContain('Barrel roof');
    const roof = a.pieces.filter((p) => p.role === 'roof');
    expect(roof.length).toBe(1);
    expect(roof[0].form?.kind).toBe('cylinder');
  });

  it('flags tiny pieces as icing decorations', () => {
    const house = buildBuildingPositions(spec(rect(10, 6), 'gabled', 3, 2));
    const chimney = buildBuildingPositions({ ...spec([[2, 1], [2.3, 1], [2.3, 1.3], [2, 1.3]], 'flat', 6, 0) });
    const a = analyzeModel([...house, ...chimney], opts());
    expect(a.pieces.some((p) => p.role === 'decoration')).toBe(true);
  });

  it('warns when a piece is bigger than the baking sheet', () => {
    const pos = buildBuildingPositions(spec(rect(10, 6), 'flat', 3, 0));
    const a = analyzeModel(pos, opts({ cmPerM: 6 }));
    expect(a.pieces.some((p) => p.warnings.some((w) => w.includes('baking sheet')))).toBe(true);
  });
});

describe('unfolding', () => {
  it('unrolls a cone exactly (area preserved)', () => {
    const pos = buildBuildingPositions(spec(circle(2, 20), 'cone', 3, 4));
    const m = buildMesh(pos);
    const coneTris: number[] = [];
    for (let t = 0; t < m.triCount; t++) if (m.normals[t * 3 + 1] > 0.1) coneTris.push(t);
    const u = unfoldTriangles(m, coneTris);
    const area3d = coneTris.reduce((s, t) => s + m.areas[t], 0);
    expect(Math.abs(signedArea(u.outer)) - u.holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0)).toBeCloseTo(area3d, 4);
    expect(u.distortion).toBeLessThan(1e-6);
  });
});

describe('simplification', () => {
  it('simplifies a dense circle to fewer points', () => {
    const r = simplifyRing(circle(5, 64), 0.3);
    expect(r.length).toBeLessThanOrEqual(16);
    expect(r.length).toBeGreaterThanOrEqual(6);
  });

  it('clusters vertices of a mesh', () => {
    const pos = buildBuildingPositions(spec(circle(3, 64), 'flat', 3, 0));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const s = clusterSimplify(g, 1);
    expect(s.attributes.position.count).toBeLessThan(g.attributes.position.count / 2);
  });

  it('eigen-decomposes symmetric matrices', () => {
    const { values, vectors } = symEigen3([[2, 0, 0], [0, 1, 0], [0, 0, 3]]);
    expect(values).toEqual([1, 2, 3]);
    expect(Math.abs(vectors[0][1])).toBeCloseTo(1);
  });
});

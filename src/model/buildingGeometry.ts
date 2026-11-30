import * as THREE from 'three';
import { clipHalfPlane, dedupe, minAreaRect, signedArea, withWinding, type Vec2 } from './polygon';
import type { BuildingSpec } from './types';

/** Roof height above the eaves as a plane: h(x, y) = a*x + b*y + c. */
export interface RoofPlane { a: number; b: number; c: number }

const DEG = Math.PI / 180;
export const DEFAULT_PITCH_DEG = 35;

/** Sensible roof rise for a shape when the data doesn't say. */
export function defaultRoofHeight(outer: Vec2[], shape: BuildingSpec['roofShape'], orientation: 'along' | 'across' = 'along'): number {
  if (shape === 'flat') return 0;
  const r = minAreaRect(outer);
  const halfAcross = orientation === 'along' ? r.halfWidth : r.halfLength;
  if (shape === 'skillion') return 2 * r.halfWidth * Math.tan(15 * DEG);
  if (shape === 'pyramidal') return Math.min(r.halfWidth, r.halfLength) * Math.tan(DEFAULT_PITCH_DEG * DEG);
  return halfAcross * Math.tan(DEFAULT_PITCH_DEG * DEG);
}

/**
 * Describe the roof as the lower envelope (min) of a few planes. This handles
 * flat, skillion, gabled, hipped and pyramidal roofs on any footprint.
 */
export function roofPlanes(spec: BuildingSpec): RoofPlane[] {
  const H = spec.roofHeight;
  if (spec.roofShape === 'flat' || H <= 0) return [{ a: 0, b: 0, c: 0 }];
  const r = minAreaRect(spec.outer);
  let u = r.u;
  let v = r.v;
  let halfAlong = r.halfLength;
  let halfAcross = r.halfWidth;
  if (spec.roofOrientation === 'across') {
    u = r.v;
    v = [-r.u[0], -r.u[1]];
    [halfAlong, halfAcross] = [halfAcross, halfAlong];
  }
  const cu = u[0] * r.center[0] + u[1] * r.center[1];
  const cv = v[0] * r.center[0] + v[1] * r.center[1];
  // h = ks * s + kt * t + k0 where s, t are coordinates along u, v from center.
  const plane = (ks: number, kt: number, k0: number): RoofPlane => ({
    a: ks * u[0] + kt * v[0],
    b: ks * u[1] + kt * v[1],
    c: k0 - ks * cu - kt * cv,
  });
  if (halfAcross < 1e-6) return [{ a: 0, b: 0, c: 0 }];

  switch (spec.roofShape) {
    case 'skillion': {
      // Slope downhill toward roofDirection (compass deg, 0 = north), else across the short side.
      let d: Vec2 = v;
      if (spec.roofDirection !== undefined) {
        d = [Math.sin(spec.roofDirection * DEG), Math.cos(spec.roofDirection * DEG)];
      }
      let lo = Infinity, hi = -Infinity;
      for (const p of spec.outer) {
        const s = p[0] * d[0] + p[1] * d[1];
        lo = Math.min(lo, s); hi = Math.max(hi, s);
      }
      const k = H / Math.max(hi - lo, 1e-6);
      return [{ a: -k * d[0], b: -k * d[1], c: k * hi }];
    }
    case 'gabled':
      return [plane(0, -H / halfAcross, H), plane(0, H / halfAcross, H)];
    case 'hipped': {
      const k = H / halfAcross;
      return [
        plane(0, -k, H),
        plane(0, k, H),
        plane(-k, 0, k * halfAlong),
        plane(k, 0, k * halfAlong),
      ];
    }
    case 'pyramidal':
      return [
        plane(0, -H / halfAcross, H),
        plane(0, H / halfAcross, H),
        plane(-H / halfAlong, 0, H),
        plane(H / halfAlong, 0, H),
      ];
    default:
      return [{ a: 0, b: 0, c: 0 }];
  }
}

const evalPlane = (pl: RoofPlane, p: Vec2) => pl.a * p[0] + pl.b * p[1] + pl.c;
export const roofHeightAt = (planes: RoofPlane[], p: Vec2) =>
  Math.max(0, Math.min(...planes.map((pl) => evalPlane(pl, p))));

/** Split a ring edge wherever the active roof plane changes. */
function subdivideRing(ring: Vec2[], planes: RoofPlane[]): Vec2[] {
  if (planes.length < 2) return ring;
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % ring.length];
    out.push(p0);
    const ts: number[] = [];
    for (let a = 0; a < planes.length; a++) {
      for (let b = a + 1; b < planes.length; b++) {
        const g0 = evalPlane(planes[a], p0) - evalPlane(planes[b], p0);
        const g1 = evalPlane(planes[a], p1) - evalPlane(planes[b], p1);
        if (!((g0 < 0 && g1 > 0) || (g0 > 0 && g1 < 0))) continue;
        const t = g0 / (g0 - g1);
        const p: Vec2 = [p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])];
        // Only a real crease if these two planes are the lowest there.
        const v = evalPlane(planes[a], p);
        if (planes.every((pl) => evalPlane(pl, p) >= v - 1e-9)) ts.push(t);
      }
    }
    ts.sort((x, y) => x - y);
    for (const t of ts) {
      if (t > 1e-6 && t < 1 - 1e-6) out.push([p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])]);
    }
  }
  return dedupe(out);
}

/** Collects triangles in a Z-up frame and converts to three.js Y-up on output. */
class TriangleSink {
  readonly positions: number[] = [];
  /** x=east, y=north, z=up  →  three.js (x, up, -north). Proper rotation, keeps winding. */
  tri(a: [number, number, number], b: [number, number, number], c: [number, number, number]) {
    for (const p of [a, b, c]) this.positions.push(p[0], p[2], -p[1]);
  }
}

function triangulate(contour: Vec2[], holes: Vec2[][] = []): [Vec2, Vec2, Vec2][] {
  const toV = (r: Vec2[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
  const c = toV(contour);
  const h = holes.map(toV);
  const faces = THREE.ShapeUtils.triangulateShape(c, h);
  const all = contour.concat(...holes);
  return faces.map(([i, j, k]) => {
    const tri: [Vec2, Vec2, Vec2] = [all[i], all[j], all[k]];
    return signedArea(tri) < 0 ? [tri[0], tri[2], tri[1]] : tri;
  });
}

/** Build a closed, flat-shaded mesh for one building volume (three.js Y-up, meters). */
export function buildBuildingPositions(spec: BuildingSpec): number[] {
  const sink = new TriangleSink();
  let outer = withWinding(dedupe(spec.outer), true);
  if (outer.length < 3) return [];
  // Roof planes with courtyards are hard to clip correctly; fall back to flat roofs there.
  const effective: BuildingSpec = spec.holes.length && spec.roofShape !== 'flat'
    ? { ...spec, roofShape: 'flat', roofHeight: 0 }
    : spec;
  const planes = roofPlanes({ ...effective, outer });
  const holes = effective.holes.map((h) => withWinding(dedupe(h), false)).filter((h) => h.length >= 3);
  const base = spec.minHeight;
  const eave = Math.max(spec.eaveHeight, base + 0.01);
  const top = (p: Vec2) => eave + roofHeightAt(planes, p);

  // Split edges where the roof creases so walls, floor and roof share vertices.
  outer = subdivideRing(outer, planes);
  const subHoles = holes.map((h) => subdivideRing(h, planes));

  // Walls (outer CCW and holes CW both give outward normals with this winding).
  for (const r of [outer, ...subHoles]) {
    for (let i = 0; i < r.length; i++) {
      const p0 = r[i];
      const p1 = r[(i + 1) % r.length];
      const t0 = top(p0);
      const t1 = top(p1);
      sink.tri([p0[0], p0[1], base], [p1[0], p1[1], base], [p1[0], p1[1], t1]);
      sink.tri([p0[0], p0[1], base], [p1[0], p1[1], t1], [p0[0], p0[1], t0]);
    }
  }

  // Floor (facing down).
  for (const [a, b, c] of triangulate(outer, subHoles)) {
    sink.tri([a[0], a[1], base], [c[0], c[1], base], [b[0], b[1], base]);
  }

  // Roof: one region per plane where that plane is the lowest.
  if (planes.length === 1) {
    for (const [a, b, c] of triangulate(outer, subHoles)) {
      sink.tri([a[0], a[1], top(a)], [b[0], b[1], top(b)], [c[0], c[1], top(c)]);
    }
  } else {
    for (let i = 0; i < planes.length; i++) {
      let region = outer;
      for (let j = 0; j < planes.length && region.length >= 3; j++) {
        if (i === j) continue;
        region = clipHalfPlane(region, {
          a: planes[i].a - planes[j].a,
          b: planes[i].b - planes[j].b,
          c: planes[i].c - planes[j].c,
        });
      }
      if (region.length < 3 || Math.abs(signedArea(region)) < 1e-8) continue;
      const pl = planes[i];
      const h = (p: Vec2) => eave + Math.max(0, evalPlane(pl, p));
      for (const [a, b, c] of triangulate(withWinding(region, true))) {
        sink.tri([a[0], a[1], h(a)], [b[0], b[1], h(b)], [c[0], c[1], h(c)]);
      }
    }
  }
  return sink.positions;
}

export function buildBuildingsGeometry(specs: BuildingSpec[]): THREE.BufferGeometry {
  const all: number[] = [];
  for (const s of specs) {
    const pos = buildBuildingPositions(s);
    for (let i = 0; i < pos.length; i++) all.push(pos[i]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(all, 3));
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

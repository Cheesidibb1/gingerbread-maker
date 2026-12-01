import * as THREE from 'three';
import { centroid, clipHalfPlane, dedupe, minAreaRect, signedArea, withWinding, type Vec2 } from './polygon';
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
  if (shape === 'round') return halfAcross * 0.6; // shallow barrel vault
  if (shape === 'dome') return Math.min(r.halfWidth, r.halfLength); // hemisphere
  if (shape === 'cone') return Math.min(r.halfWidth, r.halfLength) * 1.6; // spire-like
  return halfAcross * Math.tan(DEFAULT_PITCH_DEG * DEG);
}

/** Options that control how finely curves are tessellated. */
export interface BuildOptions {
  /** Facets across a barrel roof; a dome gets a third as many bands. */
  curveSegments: number;
}
export const DEFAULT_BUILD_OPTIONS: BuildOptions = { curveSegments: 12 };

/**
 * Describe the roof as the lower envelope (min) of a few planes. This handles
 * flat, skillion, gabled, hipped and pyramidal roofs on any footprint, and
 * barrel ("round") roofs: a concave curve is the min of its chord lines.
 */
export function roofPlanes(spec: BuildingSpec, curveSegments = DEFAULT_BUILD_OPTIONS.curveSegments): RoofPlane[] {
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
    case 'round': {
      // Elliptical barrel vault across the short side, approximated by n chords.
      const n = Math.max(2, Math.round(curveSegments));
      const hAt = (t: number) => H * Math.sqrt(Math.max(0, 1 - (t / halfAcross) ** 2));
      const planes: RoofPlane[] = [];
      for (let k = 0; k < n; k++) {
        // Equal angles around the arc give equal-width facets.
        const t0 = -halfAcross * Math.cos((Math.PI * k) / n);
        const t1 = -halfAcross * Math.cos((Math.PI * (k + 1)) / n);
        const m = (hAt(t1) - hAt(t0)) / (t1 - t0);
        planes.push(plane(0, m, hAt(t0) - m * t0));
      }
      return planes;
    }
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
export function buildBuildingPositions(spec: BuildingSpec, opts: BuildOptions = DEFAULT_BUILD_OPTIONS): number[] {
  const sink = new TriangleSink();
  let outer = withWinding(dedupe(spec.outer), true);
  if (outer.length < 3) return [];
  // Roof planes with courtyards are hard to clip correctly; fall back to flat roofs there.
  let effective: BuildingSpec = spec.holes.length && spec.roofShape !== 'flat'
    ? { ...spec, roofShape: 'flat', roofHeight: 0 }
    : spec;
  // Domes and cones are lathed toward the centroid, which needs a star-shaped footprint.
  const apex = centroid(outer);
  let useLathe = (effective.roofShape === 'dome' || effective.roofShape === 'cone') && effective.roofHeight > 0;
  if (useLathe && !isStarShaped(outer, apex)) {
    effective = { ...effective, roofShape: 'pyramidal' };
    useLathe = false;
  }
  const planes = useLathe ? [{ a: 0, b: 0, c: 0 }] : roofPlanes({ ...effective, outer }, opts.curveSegments);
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

  // Roof: lathed dome/cone, or one region per plane where that plane is the lowest.
  if (useLathe) {
    latheRoof(sink, outer, apex, eave, effective.roofHeight, effective.roofShape === 'dome', opts.curveSegments);
  } else if (planes.length === 1) {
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

/** True if every edge of the CCW ring sees `c` strictly on its inner side. */
export function isStarShaped(ring: Vec2[], c: Vec2): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 1e-9) return false;
  }
  return true;
}

/**
 * Dome (quarter-ellipse profile) or cone over a footprint: each ring is the
 * footprint scaled toward the apex point and raised.
 */
function latheRoof(sink: TriangleSink, ring: Vec2[], c: Vec2, eave: number, H: number, dome: boolean, segments: number) {
  const bands = dome ? Math.max(2, Math.round(segments / 3)) : 1;
  const at = (k: number): [number, number] => {
    if (!dome) return [1 - k / bands, (H * k) / bands];
    const phi = ((Math.PI / 2) * k) / bands;
    return [Math.cos(phi), H * Math.sin(phi)];
  };
  const pt = (p: Vec2, rho: number, h: number): [number, number, number] =>
    [c[0] + (p[0] - c[0]) * rho, c[1] + (p[1] - c[1]) * rho, eave + h];
  for (let k = 0; k < bands; k++) {
    const [r0, h0] = at(k);
    const [r1, h1] = at(k + 1);
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      if (k === bands - 1) {
        sink.tri(pt(p, r0, h0), pt(q, r0, h0), [c[0], c[1], eave + H]);
      } else {
        sink.tri(pt(p, r0, h0), pt(q, r0, h0), pt(q, r1, h1));
        sink.tri(pt(p, r0, h0), pt(q, r1, h1), pt(p, r1, h1));
      }
    }
  }
}

export function buildBuildingsGeometry(specs: BuildingSpec[], opts: BuildOptions = DEFAULT_BUILD_OPTIONS): THREE.BufferGeometry {
  const all: number[] = [];
  for (const s of specs) {
    const pos = buildBuildingPositions(s, opts);
    for (let i = 0; i < pos.length; i++) all.push(pos[i]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(all, 3));
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

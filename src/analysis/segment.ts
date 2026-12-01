import { cross, dot, len, norm, sub, symEigen3, triCentroid, triNormal, triVerts, vert, type Mesh, type V3 } from './mesh';

/** A set of connected, (nearly) coplanar triangles. */
export interface Region {
  id: number;
  tris: number[];
  normal: V3;
  area: number;
  centroid: V3;
}

export type SurfaceKind = 'flat' | 'cylinder' | 'cone' | 'dome';

/** A smooth surface made of several regions (a curved part), or a single flat region. */
export interface Surface {
  kind: SurfaceKind;
  regions: Region[];
  tris: number[];
  area: number;
  normal: V3;
  centroid: V3;
  /** Curved surfaces: axis of the cylinder/cone, or the dome's main direction. */
  axis?: V3;
  /** A point on the axis. */
  center?: V3;
  /** Typical radius (m): cylinder radius, cone min/max, dome sphere radius. */
  radius?: number;
  radius2?: number;
}

/**
 * Grow planar regions: a triangle joins a region if its normal is within
 * `angleDeg` of the region's normal and its corners are within `distTol` of the
 * region's plane. Seeds are taken largest-first so big faces stay whole.
 */
export function planarRegions(m: Mesh, angleDeg: number, distTol: number): { regions: Region[]; regionOf: Int32Array } {
  const regionOf = new Int32Array(m.triCount).fill(-1);
  const cosTol = Math.cos((angleDeg * Math.PI) / 180);
  const order = Array.from({ length: m.triCount }, (_, i) => i).sort((a, b) => m.areas[b] - m.areas[a]);
  const regions: Region[] = [];
  for (const seed of order) {
    if (regionOf[seed] >= 0) continue;
    const id = regions.length;
    const nSum: V3 = [0, 0, 0];
    const cSum: V3 = [0, 0, 0];
    let area = 0;
    const tris: number[] = [];
    const addTri = (t: number) => {
      regionOf[t] = id;
      tris.push(t);
      const a = m.areas[t];
      const n = triNormal(m, t);
      const c = triCentroid(m, t);
      for (let k = 0; k < 3; k++) { nSum[k] += n[k] * a; cSum[k] += c[k] * a; }
      area += a;
    };
    addTri(seed);
    const queue = [seed];
    while (queue.length) {
      const t = queue.shift()!;
      for (let k = 0; k < 3; k++) {
        const u = m.adj[t * 3 + k];
        if (u < 0 || regionOf[u] >= 0) continue;
        const rn = norm(nSum);
        if (dot(triNormal(m, u), rn) < cosTol) continue;
        const rc: V3 = [cSum[0] / area, cSum[1] / area, cSum[2] / area];
        const d0 = dot(rn, rc);
        if (triVerts(m, u).some((vi) => Math.abs(dot(rn, vert(m, vi)) - d0) > distTol)) continue;
        addTri(u);
        queue.push(u);
      }
    }
    regions.push({ id, tris, normal: norm(nSum), area, centroid: [cSum[0] / area, cSum[1] / area, cSum[2] / area] });
  }
  return { regions, regionOf };
}

const angleBetween = (a: V3, b: V3) => (Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * 180) / Math.PI;

export interface CurveOptions {
  /** Neighboring regions bending less than this (deg) belong to one smooth surface. */
  smoothAngleDeg: number;
  /** A curved surface needs at least this many facets. */
  minRegions: number;
}

export const DEFAULT_CURVE_OPTIONS: CurveOptions = { smoothAngleDeg: 35, minRegions: 5 };
/** |normal.y| below this counts as a vertical (wall) face. */
const VERTICAL = 0.08;

/**
 * Group regions into smooth surfaces and classify them. Sharp creases (wall
 * corners, ridges) separate surfaces; chains of small bends make a curve.
 */
export function findSurfaces(m: Mesh, regions: Region[], regionOf: Int32Array, opts = DEFAULT_CURVE_OPTIONS): Surface[] {
  const parent = regions.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let t = 0; t < m.triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const u = m.adj[t * 3 + k];
      if (u < 0) continue;
      const ra = regionOf[t];
      const rb = regionOf[u];
      if (ra === rb) continue;
      const na = regions[ra].normal;
      const nb = regions[rb].normal;
      // Walls and roofs are separate pieces even where they meet smoothly
      // (a dome on a round tower), so never join vertical and sloped faces.
      if ((Math.abs(na[1]) < VERTICAL) !== (Math.abs(nb[1]) < VERTICAL)) continue;
      if (angleBetween(na, nb) < opts.smoothAngleDeg) parent[find(ra)] = find(rb);
    }
  }
  const groups = new Map<number, Region[]>();
  for (const r of regions) {
    const g = find(r.id);
    const list = groups.get(g);
    if (list) list.push(r);
    else groups.set(g, [r]);
  }

  const surfaces: Surface[] = [];
  for (const members of groups.values()) {
    const area = members.reduce((s, r) => s + r.area, 0);
    const largest = Math.max(...members.map((r) => r.area));
    const curved = members.length >= opts.minRegions && largest < area * 0.5;
    if (!curved) {
      for (const r of members) surfaces.push(flatSurface(r));
      continue;
    }
    surfaces.push(classifyCurved(m, members, area));
  }
  return surfaces;
}

export function flatSurface(r: Region): Surface {
  return { kind: 'flat', regions: [r], tris: r.tris, area: r.area, normal: r.normal, centroid: r.centroid };
}

/** Decide whether a smooth group is a cylinder, cone or doubly-curved dome. */
function classifyCurved(m: Mesh, members: Region[], area: number): Surface {
  const tris = members.flatMap((r) => r.tris);
  const nMean: V3 = [0, 0, 0];
  const cMean: V3 = [0, 0, 0];
  for (const t of tris) {
    const a = m.areas[t];
    const n = triNormal(m, t);
    const c = triCentroid(m, t);
    for (let k = 0; k < 3; k++) { nMean[k] += (n[k] * a) / area; cMean[k] += (c[k] * a) / area; }
  }
  // Covariance of the normals. Normals of a cylinder or cone all lie on one
  // circle, so the covariance is flat along the axis.
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const t of tris) {
    const w = m.areas[t] / area;
    const d = sub(triNormal(m, t), nMean);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += w * d[i] * d[j];
  }
  const { values, vectors } = symEigen3(C);
  const spread = values[1] + values[2];
  const single = spread > 0 && values[0] / spread < 0.03;
  const base = { regions: members, tris, area, normal: norm(nMean), centroid: cMean };
  if (single) {
    let axis = vectors[0];
    if (axis[1] < -1e-6 || (Math.abs(axis[1]) < 1e-6 && axis[0] + axis[2] < 0)) axis = [-axis[0], -axis[1], -axis[2]];
    const along = dot(nMean, axis);
    const kind: SurfaceKind = Math.abs(along) < 0.08 ? 'cylinder' : 'cone';
    const { center, rMin, rMax } = fitAxisCircle(m, tris, axis, cMean);
    return { ...base, kind, axis, center, radius: kind === 'cylinder' ? (rMin + rMax) / 2 : rMin, radius2: kind === 'cone' ? rMax : undefined };
  }
  const axis = norm(nMean);
  const sphere = fitSphereRadius(m, tris, cMean, axis);
  return { ...base, kind: 'dome', axis, center: sphere.center, radius: sphere.radius };
}

/** Basis (e1, e2) perpendicular to an axis. */
export function perpBasis(axis: V3): [V3, V3] {
  const ref: V3 = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = norm(cross(axis, ref));
  const e2 = cross(axis, e1);
  return [e1, e2];
}

/** Least-squares circle (Kåsa) of the surface's vertices projected along the axis. */
function fitAxisCircle(m: Mesh, tris: number[], axis: V3, fallback: V3) {
  const [e1, e2] = perpBasis(axis);
  const ids = new Set<number>();
  for (const t of tris) for (const v of triVerts(m, t)) ids.add(v);
  const pts = [...ids].map((i) => { const p = vert(m, i); return [dot(p, e1), dot(p, e2), dot(p, axis)]; });
  // Solve [x y 1][D E F]^T = -(x²+y²)
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (const [x, y] of pts) {
    const row = [x, y, 1];
    const rhs = -(x * x + y * y);
    for (let i = 0; i < 3; i++) { b[i] += row[i] * rhs; for (let j = 0; j < 3; j++) A[i][j] += row[i] * row[j]; }
  }
  const sol = solve3(A, b);
  let cx: number, cy: number;
  if (sol) { cx = -sol[0] / 2; cy = -sol[1] / 2; } else { cx = dot(fallback, e1); cy = dot(fallback, e2); }
  let rMin = Infinity, rMax = 0;
  for (const [x, y] of pts) {
    const r = Math.hypot(x - cx, y - cy);
    rMin = Math.min(rMin, r); rMax = Math.max(rMax, r);
  }
  const h = dot(fallback, axis);
  const center: V3 = [e1[0] * cx + e2[0] * cy + axis[0] * h, e1[1] * cx + e2[1] * cy + axis[1] * h, e1[2] * cx + e2[2] * cy + axis[2] * h];
  return { center, rMin: rMin === Infinity ? 0 : rMin, rMax };
}

/** Sphere radius from normals: center ≈ point minimizing distance to the normal lines. */
function fitSphereRadius(m: Mesh, tris: number[], fallback: V3, axis: V3) {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (const t of tris) {
    const n = triNormal(m, t);
    const c = triCentroid(m, t);
    const w = m.areas[t];
    // (I - n nᵀ) x = (I - n nᵀ) c
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const P = (i === j ? 1 : 0) - n[i] * n[j];
        A[i][j] += w * P;
        b[i] += w * P * c[j];
      }
    }
  }
  const sol = solve3(A, b);
  const center: V3 = sol ? [sol[0], sol[1], sol[2]] : sub(fallback, axis);
  let r = 0;
  let wsum = 0;
  for (const t of tris) { r += len(sub(triCentroid(m, t), center)) * m.areas[t]; wsum += m.areas[t]; }
  return { center, radius: wsum ? r / wsum : 0 };
}

function solve3(A: number[][], b: number[]): number[] | undefined {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return undefined;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}

interface FacetUnit { tris: number[]; c: V3 }

/**
 * Exact facets of a surface: triangles joined with neighbors in the very same
 * plane (the two halves of a quad). Splits follow these so cuts run along
 * the model's own edges.
 */
function facetUnits(m: Mesh, s: Surface): FacetUnit[] {
  const inSet = new Set(s.tris);
  const parent = new Map<number, number>(s.tris.map((t) => [t, t]));
  const find = (t: number): number => {
    let r = t;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(t, r);
    return r;
  };
  const cosTight = Math.cos((0.5 * Math.PI) / 180);
  for (const t of s.tris) {
    for (let k = 0; k < 3; k++) {
      const u = m.adj[t * 3 + k];
      if (u < 0 || !inSet.has(u)) continue;
      if (dot(triNormal(m, t), triNormal(m, u)) > cosTight) parent.set(find(t), find(u));
    }
  }
  const groups = new Map<number, number[]>();
  for (const t of s.tris) {
    const r = find(t);
    const g = groups.get(r);
    if (g) g.push(t);
    else groups.set(r, [t]);
  }
  const ax = s.axis!;
  return [...groups.values()].flatMap((tris) => {
    const c: V3 = [0, 0, 0];
    let A = 0;
    for (const t of tris) {
      const a = m.areas[t];
      const tc = triCentroid(m, t);
      for (let k = 0; k < 3; k++) c[k] += tc[k] * a;
      A += a;
    }
    const cen: V3 = [c[0] / A, c[1] / A, c[2] / A];
    // A facet centered on the axis (e.g. a flat cap) is split into its triangles.
    const d = sub(cen, s.center!);
    const h = dot(d, ax);
    const off = len(sub(d, [ax[0] * h, ax[1] * h, ax[2] * h]));
    return off < 1e-6 ? tris.map((t) => ({ tris: [t], c: triCentroid(m, t) })) : [{ tris, c: cen }];
  });
}

const azimuthOf = (s: Surface, p: V3) => {
  const [e1, e2] = perpBasis(s.axis!);
  const d = sub(p, s.center!);
  return Math.atan2(dot(d, e2), dot(d, e1));
};

/** Number of distinct facet columns around the axis (e.g. 48 for a 48-sided dome). */
export function azimuthColumns(m: Mesh, s: Surface): number {
  if (!s.axis || !s.center) return 0;
  return new Set(facetUnits(m, s).map((u) => Math.round(azimuthOf(s, u.c) * 360))).size;
}

/**
 * Pick a panel count near `target` that divides `columns` evenly, so all
 * panels have the same shape (one cutter, baked N times).
 */
export function evenParts(target: number, columns: number, min = 1): number {
  const t = Math.max(min, Math.round(target));
  if (columns < t || columns > 720) return t;
  for (let d = 0; d <= t; d++) {
    for (const c of [t + d, t - d]) if (c >= min && c <= columns && columns % c === 0) return c;
  }
  return t;
}

/**
 * Split a curved surface into `parts` wedges by angle around its axis
 * (dome gores, or a long tower wall cut into panels that fit the oven).
 * Whole facets are assigned so panel edges follow the facet lines.
 */
export function splitByAzimuth(m: Mesh, s: Surface, parts: number): number[][] {
  if (parts <= 1 || !s.axis || !s.center) return [s.tris];
  const units = facetUnits(m, s);
  const ang = units.map((u) => azimuthOf(s, u.c));
  // Rotate so the largest empty angular gap sits at the cut (handles partial arcs).
  const sorted = ang.map((a, i) => [a, i] as const).sort((x, y) => x[0] - y[0]);
  let gapAt = 0;
  let gap = sorted[0][0] + 2 * Math.PI - sorted[sorted.length - 1][0];
  for (let i = 1; i < sorted.length; i++) {
    const g = sorted[i][0] - sorted[i - 1][0];
    if (g > gap) { gap = g; gapAt = i; }
  }
  const start = sorted[gapAt][0];
  const rel = ang.map((a) => { let r = a - start; while (r < -1e-9) r += 2 * Math.PI; return r; });
  // Facet columns are evenly spaced: the arc covers (columns × step).
  const maxRel = Math.max(...rel);
  const cols = new Set(rel.map((r) => Math.round(r * 360))).size;
  const step = cols > 1 ? maxRel / (cols - 1) : 2 * Math.PI;
  const span = Math.min(2 * Math.PI, maxRel + step);
  const out: number[][] = Array.from({ length: parts }, () => []);
  units.forEach((u, i) => out[Math.min(parts - 1, Math.floor((rel[i] / span) * parts + 1e-6))].push(...u.tris));
  return out.filter((p) => p.length);
}

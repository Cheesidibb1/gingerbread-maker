import * as THREE from 'three';
import { distToSegment, minAreaRect, signedArea, type Vec2 } from '../model/polygon';
import type { BuildingSpec } from '../model/types';

/** Douglas–Peucker on an open polyline. */
function dpOpen(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length <= 2) return pts.slice();
  let maxD = -1;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSegment(pts[i], pts[0], pts[pts.length - 1]);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= tol) return [pts[0], pts[pts.length - 1]];
  const left = dpOpen(pts.slice(0, idx + 1), tol);
  const right = dpOpen(pts.slice(idx), tol);
  return left.slice(0, -1).concat(right);
}

/**
 * Simplify a closed ring, keeping at least 3 points and roughly its area.
 * Splits the ring at its two most distant points so the result is stable.
 */
export function simplifyRing(ring: Vec2[], tol: number): Vec2[] {
  if (ring.length <= 3 || tol <= 0) return ring.slice();
  let a = 0;
  let b = 0;
  let best = -1;
  for (let i = 0; i < ring.length; i++) {
    const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
    if (d > best) { best = d; a = i; }
  }
  best = -1;
  for (let i = 0; i < ring.length; i++) {
    const d = Math.hypot(ring[i][0] - ring[a][0], ring[i][1] - ring[a][1]);
    if (d > best) { best = d; b = i; }
  }
  const [i0, i1] = a < b ? [a, b] : [b, a];
  const first = ring.slice(i0, i1 + 1);
  const second = ring.slice(i1).concat(ring.slice(0, i0 + 1));
  const out = dpOpen(first, tol).slice(0, -1).concat(dpOpen(second, tol).slice(0, -1));
  if (out.length < 3 || Math.abs(signedArea(out)) < Math.abs(signedArea(ring)) * 0.5) return ring.slice();
  return out;
}

/**
 * Simplify building volumes for a detail level: smooth footprints and drop
 * parts (chimneys, dormers) too small to make from dough.
 */
export function simplifySpecs(specs: BuildingSpec[], tolM: number): BuildingSpec[] {
  if (!(tolM > 0)) return specs;
  const out: BuildingSpec[] = [];
  for (const s of specs) {
    const r = minAreaRect(s.outer);
    const isOnly = specs.length === 1;
    if (!isOnly && 2 * r.halfWidth < tolM * 1.5) continue; // too thin to bake
    out.push({
      ...s,
      outer: simplifyRing(s.outer, tolM),
      holes: s.holes
        .filter((h) => 2 * minAreaRect(h).halfWidth >= tolM * 2)
        .map((h) => simplifyRing(h, tolM)),
    });
  }
  return out.length ? out : specs;
}

/**
 * Vertex-clustering simplification for imported meshes: vertices in the same
 * grid cell are merged to their average; collapsed triangles are dropped.
 * Fast and robust on messy scans / CAD exports.
 */
export function clusterSimplify(g: THREE.BufferGeometry, cell: number): THREE.BufferGeometry {
  const pos = g.attributes.position.array as ArrayLike<number>;
  const triCount = Math.floor(pos.length / 9);
  if (!(cell > 0) || triCount === 0) return g;
  const keyOf = (x: number, y: number, z: number) =>
    `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const ids = new Map<string, number>();
  const sums: number[] = [];
  const vid = new Int32Array(triCount * 3);
  for (let v = 0; v < triCount * 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const k = keyOf(x, y, z);
    let id = ids.get(k);
    if (id === undefined) {
      id = ids.size;
      ids.set(k, id);
      sums.push(0, 0, 0, 0);
    }
    sums[id * 4] += x; sums[id * 4 + 1] += y; sums[id * 4 + 2] += z; sums[id * 4 + 3]++;
    vid[v] = id;
  }
  const out: number[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < triCount; t++) {
    const a = vid[t * 3], b = vid[t * 3 + 1], c = vid[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    const key = [a, b, c].sort((m, n) => m - n).join(',');
    if (seen.has(key)) continue; // duplicate face after collapsing
    seen.add(key);
    for (const id of [a, b, c]) {
      const n = sums[id * 4 + 3];
      out.push(sums[id * 4] / n, sums[id * 4 + 1] / n, sums[id * 4 + 2] / n);
    }
  }
  const res = new THREE.BufferGeometry();
  res.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  res.computeVertexNormals();
  res.computeBoundingBox();
  return res;
}

import { minAreaRect, signedArea, withWinding, type Vec2 } from '../model/polygon';
import { simplifyRing } from '../analysis/simplify';
import { dot, len, sub, triNormal, triVerts, vert, type Mesh, type V3 } from './mesh';

export interface Unfolded {
  /** Outer boundary, counter-clockwise, in meters. Seen from outside the model. */
  outer: Vec2[];
  /** Cut-outs (windows, courtyards), clockwise. */
  holes: Vec2[][];
  /** Largest relative stretch needed to flatten (0 for flat and developable pieces). */
  distortion: number;
  /** Per input triangle, its 2D corners (6 numbers), after orientation. */
  tri2d: Map<number, number[]>;
}

/**
 * Flatten a connected set of triangles by laying them out one by one across
 * shared edges (breadth-first). Every triangle keeps its exact shape, so flat
 * pieces and developable curves (cylinders, cones) unroll exactly; doubly
 * curved pieces (dome gores) come out slightly stretched where they rejoin.
 *
 * Orientation: walls stand upright (world up = +y), roof panels point
 * up-slope along +y, horizontal pieces are laid along their long side.
 */
export function unfoldTriangles(m: Mesh, tris: number[]): Unfolded {
  const inSet = new Set(tris);
  const placed = new Map<number, Vec2[]>();
  if (!tris.length) return { outer: [], holes: [], distortion: 0, tri2d: new Map() };

  // Seed: the triangle nearest the piece's center keeps distortion symmetric.
  const cen: V3 = [0, 0, 0];
  let A = 0;
  for (const t of tris) {
    const a = m.areas[t];
    A += a;
    for (let k = 0; k < 3; k++) cen[k] += m.centroids[t * 3 + k] * a;
  }
  for (let k = 0; k < 3; k++) cen[k] /= A;
  let seed = tris[0];
  let bestD = Infinity;
  for (const t of tris) {
    const d = Math.hypot(m.centroids[t * 3] - cen[0], m.centroids[t * 3 + 1] - cen[1], m.centroids[t * 3 + 2] - cen[2]);
    if (d < bestD) { bestD = d; seed = t; }
  }

  // Each connected component is unfolded separately and laid side by side.
  let offsetX = 0;
  const pending = new Set(tris);
  const components: number[][] = [];
  const queueFrom = (start: number) => {
    const comp: number[] = [];
    const [a, b, c] = triVerts(m, start);
    const pa = vert(m, a), pb = vert(m, b), pc = vert(m, c);
    const lab = len(sub(pb, pa));
    const p2 = placeThird([0, 0], [lab, 0], len(sub(pc, pa)), len(sub(pc, pb)));
    placed.set(start, [[0, 0], [lab, 0], p2]);
    pending.delete(start);
    const queue = [start];
    while (queue.length) {
      const t = queue.shift()!;
      comp.push(t);
      const tv = triVerts(m, t);
      const tp = placed.get(t)!;
      for (let k = 0; k < 3; k++) {
        const u = m.adj[t * 3 + k];
        if (u < 0 || !inSet.has(u) || placed.has(u)) continue;
        // Shared edge tv[k] -> tv[k+1]; in u it runs the other way.
        const va = tv[k], vb = tv[(k + 1) % 3];
        const A2 = tp[k], B2 = tp[(k + 1) % 3];
        const uv = triVerts(m, u);
        const ia = uv.indexOf(va), ib = uv.indexOf(vb);
        const ic = 3 - ia - ib;
        const pc3 = vert(m, uv[ic]);
        // In u the order is (vb, va, vc) counter-clockwise, so vc is left of vb->va.
        const C2 = placeThird(B2, A2, len(sub(pc3, vert(m, vb))), len(sub(pc3, vert(m, va))));
        const arr: Vec2[] = [[0, 0], [0, 0], [0, 0]];
        arr[ia] = A2; arr[ib] = B2; arr[ic] = C2;
        placed.set(u, arr);
        pending.delete(u);
        queue.push(u);
      }
    }
    return comp;
  };
  components.push(queueFrom(seed));
  while (pending.size) components.push(queueFrom(pending.values().next().value!));

  // Orient: map world-up (projected on the seed triangle) to +y.
  const rot = orientation(m, seed, placed.get(seed)!);
  const transform = (p: Vec2): Vec2 => [rot.c * p[0] - rot.s * p[1], rot.s * p[0] + rot.c * p[1]];
  for (const comp of components) {
    let minX = Infinity, maxX = -Infinity;
    for (const t of comp) {
      const pts = placed.get(t)!.map(transform);
      placed.set(t, pts);
      for (const p of pts) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); }
    }
    if (comp !== components[0]) {
      const dx = offsetX - minX;
      for (const t of comp) placed.set(t, placed.get(t)!.map(([x, y]) => [x + dx, y] as Vec2));
      maxX += dx;
    }
    offsetX = maxX + 0.05 * Math.max(1e-6, maxX - minX);
  }

  return outlineFromPlaced(m, tris, placed);
}

/**
 * Flatten a dome gore with the classic globe-gore projection: height along
 * the sphere's meridian becomes y, and the arc around the axis becomes x.
 * Gives a clean pointed-leaf outline with no slits; the stretch is measured.
 */
export function unfoldGore(m: Mesh, tris: number[], center: V3, axis: V3, radius: number): Unfolded {
  const ref: V3 = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = normalize(crossV(axis, ref));
  const e2 = crossV(axis, e1);
  const polar = (v: V3) => {
    const d = sub(v, center);
    const h = dot(d, axis);
    const rx = dot(d, e1), ry = dot(d, e2);
    return { h, rho: Math.hypot(rx, ry), theta: Math.atan2(ry, rx) };
  };
  // Middle azimuth of the gore (circular mean).
  let sx = 0, sy = 0;
  for (const t of tris) {
    const c: V3 = [m.centroids[t * 3], m.centroids[t * 3 + 1], m.centroids[t * 3 + 2]];
    const p = polar(c);
    sx += Math.cos(p.theta) * m.areas[t];
    sy += Math.sin(p.theta) * m.areas[t];
  }
  const mid = Math.atan2(sy, sx);
  const R = radius > 0 ? radius : 1;
  const map = new Map<number, Vec2>();
  const at = (vi: number): Vec2 => {
    let p = map.get(vi);
    if (!p) {
      const q = polar(vert(m, vi));
      let dt = q.theta - mid;
      while (dt > Math.PI) dt -= 2 * Math.PI;
      while (dt < -Math.PI) dt += 2 * Math.PI;
      p = [q.rho * dt, R * Math.atan2(q.h, q.rho)];
      map.set(vi, p);
    }
    return p;
  };
  const placed = new Map<number, Vec2[]>();
  let signed = 0;
  for (const t of tris) {
    const pts = triVerts(m, t).map(at);
    placed.set(t, pts);
    signed += (pts[1][0] - pts[0][0]) * (pts[2][1] - pts[0][1]) - (pts[2][0] - pts[0][0]) * (pts[1][1] - pts[0][1]);
  }
  // Keep "seen from outside" orientation (counter-clockwise triangles).
  if (signed < 0) for (const [t, pts] of placed) placed.set(t, pts.map(([x, y]) => [-x, y] as Vec2));
  let distortion = 0;
  for (const t of tris) {
    const tv = triVerts(m, t);
    const p = placed.get(t)!;
    for (let k = 0; k < 3; k++) {
      const l3 = len(sub(vert(m, tv[(k + 1) % 3]), vert(m, tv[k])));
      const l2 = Math.hypot(p[(k + 1) % 3][0] - p[k][0], p[(k + 1) % 3][1] - p[k][1]);
      if (l3 > 1e-9) distortion = Math.max(distortion, Math.abs(l2 - l3) / l3);
    }
  }
  const out = outlineFromPlaced(m, tris, placed);
  return { ...out, distortion };
}

const crossV = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: V3): V3 => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

/** Point C such that |AC| = ra, |BC| = rb and A, B, C turn counter-clockwise. */
function placeThird(A: Vec2, B: Vec2, ra: number, rb: number): Vec2 {
  const dx = B[0] - A[0];
  const dy = B[1] - A[1];
  const d = Math.hypot(dx, dy) || 1e-12;
  const a = (ra * ra - rb * rb + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, ra * ra - a * a));
  const ux = dx / d, uy = dy / d;
  return [A[0] + a * ux - h * uy, A[1] + a * uy + h * ux];
}

/** Rotation that turns the projected world-up into +y (or long side into +x). */
function orientation(m: Mesh, seed: number, p2: Vec2[]): { c: number; s: number; } {
  const [a, b, c] = triVerts(m, seed);
  const P0 = vert(m, a), e1 = sub(vert(m, b), P0), e2 = sub(vert(m, c), P0);
  const n = triNormal(m, seed);
  const up: V3 = [0, 1, 0];
  const w = sub(up, [n[0] * n[1], n[1] * n[1], n[2] * n[1]]);
  if (len(w) < 0.15) return { c: 1, s: 0 }; // horizontal piece: handled by caller
  const g11 = dot(e1, e1), g12 = dot(e1, e2), g22 = dot(e2, e2);
  const r1 = dot(w, e1), r2 = dot(w, e2);
  const det = g11 * g22 - g12 * g12;
  const al = (r1 * g22 - r2 * g12) / det;
  const be = (r2 * g11 - r1 * g12) / det;
  const E1: Vec2 = [p2[1][0] - p2[0][0], p2[1][1] - p2[0][1]];
  const E2: Vec2 = [p2[2][0] - p2[0][0], p2[2][1] - p2[0][1]];
  const vx = al * E1[0] + be * E2[0];
  const vy = al * E1[1] + be * E2[1];
  // Rotate (vx, vy) onto (0, 1).
  const ang = Math.PI / 2 - Math.atan2(vy, vx);
  return { c: Math.cos(ang), s: Math.sin(ang) };
}

/** Merge coincident 2D corners and trace the boundary loops. */
function outlineFromPlaced(m: Mesh, tris: number[], placed: Map<number, Vec2[]>): Unfolded {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pts of placed.values()) for (const [x, y] of pts) {
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const diag = Math.hypot(maxX - minX, maxY - minY) || 1;
  const tol = diag * 0.03;

  // For each 3D vertex, cluster its 2D placements (seams stay apart, tiny drift merges).
  const clusters = new Map<number, { p: Vec2; n: number; id: number }[]>();
  let nextId = 0;
  let distortion = 0;
  const pts2: Vec2[] = [];
  const idOf = (v: number, p: Vec2) => {
    const list = clusters.get(v) ?? [];
    clusters.set(v, list);
    for (const c of list) {
      const d = Math.hypot(c.p[0] - p[0], c.p[1] - p[1]);
      if (d <= tol) {
        distortion = Math.max(distortion, d / diag);
        return c.id;
      }
    }
    const c = { p, n: 1, id: nextId++ };
    pts2[c.id] = p;
    list.push(c);
    return c.id;
  };
  const triIds = new Map<number, number[]>();
  for (const t of tris) {
    const tv = triVerts(m, t);
    triIds.set(t, tv.map((v, k) => idOf(v, placed.get(t)![k])));
  }

  const directed = new Map<string, [number, number]>();
  for (const ids of triIds.values()) {
    for (let k = 0; k < 3; k++) {
      const a = ids[k], b = ids[(k + 1) % 3];
      if (a === b) continue;
      const rev = `${b},${a}`;
      if (directed.has(rev)) directed.delete(rev);
      else directed.set(`${a},${b}`, [a, b]);
    }
  }
  const next = new Map<number, number[]>();
  for (const [a, b] of directed.values()) {
    const l = next.get(a);
    if (l) l.push(b);
    else next.set(a, [b]);
  }
  const loops: Vec2[][] = [];
  const used = new Set<string>();
  for (const [a0, b0] of directed.values()) {
    if (used.has(`${a0},${b0}`)) continue;
    const loop: Vec2[] = [];
    let a = a0, b = b0;
    for (let guard = 0; guard < 100000; guard++) {
      used.add(`${a},${b}`);
      loop.push(pts2[a]);
      if (b === a0) break;
      const cands = (next.get(b) ?? []).filter((c) => !used.has(`${b},${c}`));
      if (!cands.length) break;
      a = b;
      b = cands[0];
    }
    if (loop.length >= 3) loops.push(loop);
  }
  loops.sort((x, y) => Math.abs(signedArea(y)) - Math.abs(signedArea(x)));
  const clean = (r: Vec2[]) => simplifyRing(r, diag * 1e-4);
  const outer = loops.length ? withWinding(clean(loops[0]), true) : [];
  const holes = loops.slice(1).filter((l) => signedArea(l) < 0).map((l) => withWinding(clean(l), false));

  const tri2d = new Map<number, number[]>();
  for (const [t, p] of placed) tri2d.set(t, p.flat());
  return { outer, holes, distortion, tri2d };
}

/** Rotate a horizontal piece so its long side runs along +x. */
export function alignLongSide(u: Unfolded): Unfolded {
  if (u.outer.length < 3) return u;
  const r = minAreaRect(u.outer);
  const ang = -Math.atan2(r.u[1], r.u[0]);
  const c = Math.cos(ang), s = Math.sin(ang);
  const f = (p: Vec2): Vec2 => [c * p[0] - s * p[1], s * p[0] + c * p[1]];
  const tri2d = new Map<number, number[]>();
  for (const [t, v] of u.tri2d) {
    const out: number[] = [];
    for (let i = 0; i < v.length; i += 2) out.push(...f([v[i], v[i + 1]]));
    tri2d.set(t, out);
  }
  return { ...u, outer: u.outer.map(f), holes: u.holes.map((h) => h.map(f)), tri2d };
}

/** Mirror left-right (to show a bottom piece as seen from above). */
export function mirrorX(u: Unfolded): Unfolded {
  const f = (p: Vec2): Vec2 => [-p[0], p[1]];
  const tri2d = new Map<number, number[]>();
  for (const [t, v] of u.tri2d) tri2d.set(t, v.map((x, i) => (i % 2 === 0 ? -x : x)));
  return {
    ...u,
    outer: withWinding(u.outer.map(f), true),
    holes: u.holes.map((h) => withWinding(h.map(f), false)),
    tri2d,
  };
}

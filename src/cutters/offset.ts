import { signedArea, type Vec2 } from '../model/polygon';

const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];

/** Drop repeated points and points on a straight line between their neighbors. */
export function cleanRing(ring: Vec2[], eps = 1e-7): Vec2[] {
  const r = ring.slice();
  let changed = true;
  while (changed && r.length >= 3) {
    changed = false;
    for (let i = 0; i < r.length && r.length >= 3; i++) {
      const a = r[(i + r.length - 1) % r.length], b = r[i], c = r[(i + 1) % r.length];
      const ab: Vec2 = [b[0] - a[0], b[1] - a[1]];
      const bc: Vec2 = [c[0] - b[0], c[1] - b[1]];
      const lab = Math.hypot(...ab), lbc = Math.hypot(...bc);
      if (lab < eps || (lbc >= eps && Math.abs(cross(ab, bc)) <= eps * lab * lbc * 10 && dot(ab, bc) > 0)) {
        r.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return r;
}

/**
 * A ring whose points carry a position along a base outline: vertex k of
 * the base sits at k + 0.25, and its offset corner spans k … k + 0.5.
 * Rings offset from the same base can be stitched together by this value.
 */
export interface TracedRing {
  /** Counter-clockwise. */
  pts: Vec2[];
  /** Ascending, in [0, n). */
  at: number[];
  /** Number of vertices of the base outline. */
  n: number;
}

/** The base outline itself as a traced ring (must be counter-clockwise and clean). */
export function traceBase(ring: Vec2[]): TracedRing {
  return { pts: ring, at: ring.map((_, k) => k + 0.25), n: ring.length };
}

interface Line { p: Vec2; e: Vec2; n: Vec2; v0: Vec2 }

/**
 * Offset a clean counter-clockwise outline by `d` (positive: outward,
 * negative: inward). Outside corners are rounded (the offset of a sharp
 * point is an arc), inside corners are mitred, and short edges that the
 * offset swallows are dropped. Returns undefined if the outline vanishes.
 */
export function offsetTraced(r: Vec2[], d: number, arcStepDeg = 22.5): TracedRing | undefined {
  const N = r.length;
  if (N < 3) return undefined;
  if (Math.abs(d) < 1e-12) return traceBase(r);
  const lines: Line[] = r.map((a, i) => {
    const b = r[(i + 1) % N];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-12;
    const e: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    const n: Vec2 = [e[1], -e[0]]; // right of the edge = outside for a ccw ring
    return { p: [a[0] + d * n[0], a[1] + d * n[1]], e, n, v0: a };
  });

  const meet = (A: Line, B: Line, endOfA: Vec2): Vec2 => {
    const c = cross(A.e, B.e);
    if (Math.abs(c) < 1e-9) {
      // Lines in line (whatever was between them got swallowed): meet in the middle of the gap.
      const mid: Vec2 = [(endOfA[0] + B.v0[0]) / 2, (endOfA[1] + B.v0[1]) / 2];
      const t = dot([mid[0] - A.p[0], mid[1] - A.p[1]], A.e);
      return [A.p[0] + A.e[0] * t, A.p[1] + A.e[1] * t];
    }
    const t = cross([B.p[0] - A.p[0], B.p[1] - A.p[1]], B.e) / c;
    return [A.p[0] + A.e[0] * t, A.p[1] + A.e[1] * t];
  };

  // Corner between consecutive active lines i -> j: where edge i ends and edge j starts.
  const corner = (i: number, j: number): { end: Vec2; start: Vec2; arc: boolean } => {
    const A = lines[i], B = lines[j];
    const outer = cross(A.e, B.e) * d > 1e-12;
    if (outer && j === (i + 1) % N) {
      const v = B.v0;
      return { end: [v[0] + d * A.n[0], v[1] + d * A.n[1]], start: [v[0] + d * B.n[0], v[1] + d * B.n[1]], arc: true };
    }
    const m = meet(A, B, r[(i + 1) % N]);
    return { end: m, start: m, arc: false };
  };

  let active = lines.map((_, i) => i);
  for (let guard = 0; guard < 2 * N && active.length >= 3; guard++) {
    const k = active.length;
    // Two edges that face each other with everything between them swallowed
    // (a bump narrower than the offset): drop both.
    const facing = active.findIndex((i, q) => {
      const j = active[(q + 1) % k];
      return j !== (i + 1) % N && dot(lines[i].e, lines[j].e) < -0.999;
    });
    if (facing >= 0) {
      const drop = new Set([facing, (facing + 1) % k]);
      active = active.filter((_, q) => !drop.has(q));
      continue;
    }
    const cs = active.map((idx, q) => corner(idx, active[(q + 1) % k]));
    let worst = -1, worstLen = -1e-9;
    for (let q = 0; q < k; q++) {
      const s = cs[(q + k - 1) % k].start, e = cs[q].end;
      const along = dot([e[0] - s[0], e[1] - s[1]], lines[active[q]].e);
      if (along < worstLen) { worstLen = along; worst = q; }
    }
    if (worst < 0) break;
    active = active.filter((_, q) => q !== worst);
  }
  if (active.length < 3) return undefined;

  const pts: Vec2[] = [];
  const at: number[] = [];
  const k = active.length;
  for (let q = 0; q < k; q++) {
    const i = active[q], j = active[(q + 1) % k];
    const c = corner(i, j);
    if (!c.arc) { pts.push(c.end); at.push(j + 0.25); continue; }
    const A = lines[i], B = lines[j];
    const turn = Math.atan2(cross(A.e, B.e), dot(A.e, B.e));
    const steps = Math.max(1, Math.ceil(Math.abs(turn) / (arcStepDeg * Math.PI / 180)));
    const v = B.v0;
    for (let s = 0; s <= steps; s++) {
      const t = (turn * s) / steps;
      const ct = Math.cos(t), st = Math.sin(t);
      const n: Vec2 = [A.n[0] * ct - A.n[1] * st, A.n[0] * st + A.n[1] * ct];
      pts.push([v[0] + d * n[0], v[1] + d * n[1]]);
      at.push(j + (0.5 * s) / steps);
    }
  }
  // Start at the lowest position so `at` ascends.
  const first = at.indexOf(Math.min(...at));
  const rot = <T>(xs: T[]) => [...xs.slice(first), ...xs.slice(0, first)];
  const out: TracedRing = { pts: rot(pts), at: rot(at), n: N };
  // Drop repeated points.
  for (let q = out.pts.length - 1; q > 0; q--) {
    const a = out.pts[q], b = out.pts[q - 1];
    if (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9) { out.pts.splice(q, 1); out.at.splice(q, 1); }
  }
  if (out.pts.length < 3) return undefined;
  // An inward offset that turned inside out has vanished.
  const a2 = signedArea(out.pts);
  if (a2 <= 0 || (d < 0 && a2 >= Math.abs(signedArea(r)))) return undefined;
  return out;
}

/**
 * Offset any closed outline by `d` (positive: outward), keeping its winding.
 * Returns [] if the outline vanishes.
 */
export function offsetRing(ring: Vec2[], d: number, arcStepDeg = 22.5): Vec2[] {
  const ccw = signedArea(ring) > 0;
  const r = cleanRing(ccw ? ring : ring.slice().reverse());
  const t = offsetTraced(r, d, arcStepDeg);
  if (!t) return [];
  return ccw ? t.pts : t.pts.slice().reverse();
}

/** Does a closed ring cross itself? (Edges that only share a corner don't count.) */
export function selfIntersects(r: Vec2[]): boolean {
  const n = r.length;
  const orient = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  // Bounding boxes of the edges, to skip most pairs quickly.
  const box = r.map((a, i) => {
    const b = r[(i + 1) % n];
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  });
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n], bi = box[i];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const bj = box[j];
      if (bj[0] > bi[2] || bj[2] < bi[0] || bj[1] > bi[3] || bj[3] < bi[1]) continue;
      const c = r[j], d = r[(j + 1) % n];
      const d1 = orient(a, b, c), d2 = orient(a, b, d), d3 = orient(c, d, a), d4 = orient(c, d, b);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    }
  }
  return false;
}

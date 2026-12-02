import { distToSegment, signedArea, type Vec2 } from '../model/polygon';
import { dot, len, sub, triNormal, triVerts, vert, type Mesh } from './mesh';
import { cutShape, type Piece, type PieceRole } from './pieces';

/**
 * How two pieces meet:
 * - `covers`: one piece runs the full length and the other tucks behind it
 *   (a butt joint). The tucked piece is shortened by the dough thickness.
 * - `mitre`: both edges are cut back a little and the small V gap on the
 *   outside is filled with icing (used where pieces meet at a shallow angle).
 * - `seam`: the surfaces continue smoothly (e.g. two halves of a round wall);
 *   the edges just butt together with icing, nothing is adjusted.
 */
export type JointKind = 'covers' | 'mitre' | 'seam';

export interface Joint {
  /** Piece indices. */
  a: number;
  b: number;
  kind: JointKind;
  /** For `covers`: the piece that keeps its full size. */
  winner?: number;
  /** Total length of the shared edge, cm. */
  lengthCm: number;
  /** Bend between the two outside faces (0 = they continue flat). */
  angleDeg: number;
  /** Outside corner (true) or inside corner like the inner corner of an L-shaped house. */
  convex: boolean;
}

interface EdgeSide { tri: number; i0: number; i1: number }
interface SharedEdge { len: number; phi: number; convex: boolean; side: [EdgeSide, EdgeSide] }

const PRIORITY: Record<PieceRole, number> = { base: 3, roof: 2, wall: 1, underside: 1, decoration: 0 };
const DEG = 180 / Math.PI;

/**
 * Find every pair of pieces that share an edge, decide how they join, and
 * compute each piece's cut outline so that the slabs of dough fit together
 * while the outside faces still match the model.
 */
export function computeJoints(m: Mesh, pieces: Piece[], thicknessCm: number, compensate: boolean): Joint[] {
  const pieceOf = new Int32Array(m.triCount).fill(-1);
  pieces.forEach((p, i) => { for (const t of p.tris) pieceOf[t] = i; });
  const f = pieces.length ? cmPerMeterOf(m, pieces[0]) : 1;

  // Collect shared edges per pair of pieces.
  const pairs = new Map<string, { a: number; b: number; edges: SharedEdge[] }>();
  for (let t = 0; t < m.triCount; t++) {
    const P = pieceOf[t];
    if (P < 0) continue;
    const tv = triVerts(m, t);
    for (let k = 0; k < 3; k++) {
      const u = m.adj[t * 3 + k];
      if (u < 0) continue;
      const Q = pieceOf[u];
      if (Q < 0 || Q === P || Q < P) continue; // visit each pair once, from the lower index
      const va = tv[k], vb = tv[(k + 1) % 3];
      const uv = triVerts(m, u);
      const ia = uv.indexOf(va), ib = uv.indexOf(vb);
      if (ia < 0 || ib < 0) continue;
      const nT = triNormal(m, t), nU = triNormal(m, u);
      const phi = Math.acos(Math.max(-1, Math.min(1, dot(nT, nU))));
      const third = vert(m, uv[3 - ia - ib]);
      const side = dot(nT, sub(third, vert(m, va)));
      const l = len(sub(vert(m, vb), vert(m, va))) * f;
      const key = `${P},${Q}`;
      let pair = pairs.get(key);
      if (!pair) pairs.set(key, (pair = { a: P, b: Q, edges: [] }));
      pair.edges.push({ len: l, phi, convex: side <= 1e-9, side: [{ tri: t, i0: k, i1: (k + 1) % 3 }, { tri: u, i0: ia, i1: ib }] });
    }
  }

  // Per piece: 2D edge segments with the amount to cut back (+) or extend (−).
  const segs: { a: Vec2; b: Vec2; d: number }[][] = pieces.map(() => []);
  const joints: Joint[] = [];
  const t = thicknessCm;

  for (const { a, b, edges } of pairs.values()) {
    const A = pieces[a], B = pieces[b];
    if (A.role === 'decoration' || B.role === 'decoration') continue;
    const L = edges.reduce((s, e) => s + e.len, 0);
    if (L <= 1e-9) continue;
    const phi = edges.reduce((s, e) => s + e.phi * e.len, 0) / L;
    const convexLen = edges.reduce((s, e) => s + (e.convex ? e.len : 0), 0);
    const convex = convexLen >= L / 2;
    const phiDeg = phi * DEG;
    const joint: Joint = { a, b, kind: 'seam', lengthCm: L, angleDeg: phiDeg, convex };
    joints.push(joint);
    const sameCurve = A.formed && B.formed && !!A.curveKey && A.curveKey === B.curveKey;
    // Smooth continuation (or two panels of one curved surface): just glue edge to edge.
    if (sameCurve || phiDeg < 20 || (!convex && phiDeg < 45)) continue;

    const samePriority = PRIORITY[A.role] === PRIORITY[B.role];
    const sameGroup = A.shapeGroup === B.shapeGroup;
    if (convex && samePriority && (phiDeg < 60 || (sameGroup && phiDeg < 80))) {
      joint.kind = 'mitre';
      const d = t * Math.tan(phi / 2);
      for (const e of edges) {
        segs[a].push({ ...seg2d(A, e.side[0]), d });
        segs[b].push({ ...seg2d(B, e.side[1]), d });
      }
      continue;
    }

    joint.kind = 'covers';
    const winner = pickWinner(A, B, a, b, edges);
    joint.winner = winner;
    const amount = t / Math.max(Math.sin(phi), 0.5);
    for (const e of edges) {
      if (convex) {
        // The other piece tucks behind the winner: shorten it.
        const loserSide = winner === a ? 1 : 0;
        const loser = winner === a ? B : A;
        segs[winner === a ? b : a].push({ ...seg2d(loser, e.side[loserSide]), d: amount });
      } else {
        // Inside corner: the winner reaches across the gap behind the other piece.
        const winSide = winner === a ? 0 : 1;
        segs[winner].push({ ...seg2d(pieces[winner], e.side[winSide]), d: -amount });
      }
    }
  }

  pieces.forEach((p, i) => {
    if (!compensate || !segs[i].length || p.role === 'decoration' || p.cut.outer.length < 3) return;
    const d = edgeAmounts(p.outer, segs[i]);
    if (d.every((x) => x === 0)) return;
    const outer = offsetEdges(p.outer, d);
    const before = Math.abs(signedArea(p.outer));
    const after = signedArea(outer);
    if (!(after > before * 0.25)) {
      p.warnings.push('Too small to adjust for the dough thickness: trim to fit while assembling.');
      return;
    }
    p.cut = cutShape(outer, p.holes);
  });
  return joints;
}

/** Recover the scale (cm per meter) from a piece's 3D and flat areas. */
function cmPerMeterOf(m: Mesh, p: Piece): number {
  let a3 = 0;
  for (const t of p.tris) a3 += m.areas[t];
  return a3 > 0 ? Math.sqrt(p.areaCm2 / a3) : 1;
}

function seg2d(p: Piece, s: EdgeSide): { a: Vec2; b: Vec2 } {
  const c = p.tri2d.get(s.tri);
  if (!c) return { a: [0, 0], b: [0, 0] };
  return { a: [c[s.i0 * 2], c[s.i0 * 2 + 1]], b: [c[s.i1 * 2], c[s.i1 * 2 + 1]] };
}

/**
 * Which piece keeps its full size at a corner:
 * the base under everything, then the roof over the walls; between two walls,
 * identical pieces go round in a pinwheel (each covers its right-hand
 * neighbor, so they stay identical), otherwise the bigger piece wins.
 */
function pickWinner(A: Piece, B: Piece, a: number, b: number, edges: SharedEdge[]): number {
  const pa = PRIORITY[A.role], pb = PRIORITY[B.role];
  if (pa !== pb) return pa > pb ? a : b;
  if (A.shapeGroup === B.shapeGroup) {
    const sa = sideOf(A, edges.map((e) => seg2d(A, e.side[0])));
    const sb = sideOf(B, edges.map((e) => seg2d(B, e.side[1])));
    if (sa === 'right' && sb === 'left') return a;
    if (sa === 'left' && sb === 'right') return b;
    return a;
  }
  if (Math.abs(A.areaCm2 - B.areaCm2) > 0.02 * Math.max(A.areaCm2, B.areaCm2)) return A.areaCm2 > B.areaCm2 ? a : b;
  return a;
}

/** Whether a set of edge segments forms the left or right side of a piece (seen from outside). */
function sideOf(p: Piece, segs: { a: Vec2; b: Vec2 }[]): 'left' | 'right' | undefined {
  let dx = 0, dy = 0, mx = 0, L = 0;
  for (const s of segs) {
    const l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    dx += Math.abs(s.b[0] - s.a[0]);
    dy += Math.abs(s.b[1] - s.a[1]);
    mx += ((s.a[0] + s.b[0]) / 2) * l;
    L += l;
  }
  if (L <= 0 || dy < dx) return undefined;
  const x = mx / L;
  if (x > p.widthCm * 0.6) return 'right';
  if (x < p.widthCm * 0.4) return 'left';
  return undefined;
}

/** Length-weighted adjustment for each outline edge, from the 3D edges that lie on it. */
export function edgeAmounts(ring: Vec2[], segs: { a: Vec2; b: Vec2; d: number }[]): number[] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const tol = Math.max(0.02, Math.hypot(maxX - minX, maxY - minY) * 0.004);
  const sumD = new Float64Array(ring.length);
  const sumL = new Float64Array(ring.length);
  for (const s of segs) {
    const l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    if (l < 1e-9) continue;
    let best = -1, bestErr = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const err = Math.max(distToSegment(s.a, p, q), distToSegment(s.b, p, q));
      if (err < bestErr) { bestErr = err; best = i; }
    }
    if (best >= 0 && bestErr <= tol) {
      sumD[best] += s.d * l;
      sumL[best] += l;
    }
  }
  return Array.from(sumD, (d, i) => (sumL[i] > 0 ? d / sumL[i] : 0));
}

/**
 * Move each edge of a counter-clockwise outline inward by its own distance
 * (negative = outward) and rebuild the corners where neighboring edges meet.
 */
export function offsetEdges(ring: Vec2[], d: number[]): Vec2[] {
  const n = ring.length;
  const lines = ring.map((p, i) => {
    const q = ring[(i + 1) % n];
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1e-12;
    const ux = (q[0] - p[0]) / L, uy = (q[1] - p[1]) / L;
    return { px: p[0] - uy * d[i], py: p[1] + ux * d[i], ux, uy };
  });
  const out: Vec2[] = [];
  const maxD = Math.max(1e-6, ...d.map(Math.abs));
  for (let i = 0; i < n; i++) {
    const j = (i - 1 + n) % n;
    const A = lines[j], B = lines[i];
    const cr = A.ux * B.uy - A.uy * B.ux;
    const pa: Vec2 = [ring[i][0] - A.uy * d[j], ring[i][1] + A.ux * d[j]];
    const pb: Vec2 = [ring[i][0] - B.uy * d[i], ring[i][1] + B.ux * d[i]];
    if (Math.abs(cr) > 1e-3) {
      const s = ((B.px - A.px) * B.uy - (B.py - A.py) * B.ux) / cr;
      const x: Vec2 = [A.px + A.ux * s, A.py + A.uy * s];
      if (Math.hypot(x[0] - ring[i][0], x[1] - ring[i][1]) < maxD * 6) {
        out.push(x);
        continue;
      }
    }
    out.push(pa);
    if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) > 1e-6) out.push(pb);
  }
  return out.filter((p, i) => {
    const q = out[(i + 1) % out.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6;
  });
}

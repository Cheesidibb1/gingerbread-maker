/** 2D polygon helpers. Coordinates are meters in a local east (x) / north (y) frame. */
export type Vec2 = [number, number];

export function signedArea(poly: Vec2[]): number {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % n];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** Returns a copy wound counter-clockwise (ccw=true) or clockwise. */
export function withWinding(poly: Vec2[], ccw: boolean): Vec2[] {
  const isCcw = signedArea(poly) > 0;
  return isCcw === ccw ? poly.slice() : poly.slice().reverse();
}

export function centroid(poly: Vec2[]): Vec2 {
  const a = signedArea(poly);
  if (Math.abs(a) < 1e-12) {
    const s = poly.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1]] as Vec2, [0, 0] as Vec2);
    return [s[0] / poly.length, s[1] / poly.length];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % n];
    const f = x0 * y1 - x1 * y0;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Shortest distance from a point to the polygon boundary (0 if inside). */
export function distanceToPolygon(p: Vec2, poly: Vec2[]): number {
  if (pointInPolygon(p, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    best = Math.min(best, distToSegment(p, poly[i], poly[(i + 1) % poly.length]));
  }
  return best;
}

export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Andrew's monotone chain; returns CCW hull. */
export function convexHull(points: Vec2[]): Vec2[] {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

export interface OrientedRect {
  center: Vec2;
  /** Unit vector along the long side. */
  u: Vec2;
  /** Unit vector along the short side (u rotated +90°). */
  v: Vec2;
  halfLength: number;
  halfWidth: number;
}

/** Minimum-area bounding rectangle (rotating edges of the convex hull). */
export function minAreaRect(poly: Vec2[]): OrientedRect {
  const hull = convexHull(poly);
  let best: OrientedRect | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const su = p[0] * ux + p[1] * uy;
      const sv = -p[0] * uy + p[1] * ux;
      minU = Math.min(minU, su); maxU = Math.max(maxU, su);
      minV = Math.min(minV, sv); maxV = Math.max(maxV, sv);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      const center: Vec2 = [cu * ux - cv * uy, cu * uy + cv * ux];
      let u: Vec2 = [ux, uy];
      let hl = (maxU - minU) / 2;
      let hw = (maxV - minV) / 2;
      if (hw > hl) {
        u = [-uy, ux];
        [hl, hw] = [hw, hl];
      }
      best = { center, u, v: [-u[1], u[0]], halfLength: hl, halfWidth: hw };
    }
  }
  if (!best) {
    const c = centroid(poly);
    return { center: c, u: [1, 0], v: [0, 1], halfLength: 0, halfWidth: 0 };
  }
  return best;
}

/** Half-plane a*x + b*y + c <= 0. */
export interface HalfPlane { a: number; b: number; c: number }

/** Sutherland–Hodgman clip of a polygon against one half-plane. */
export function clipHalfPlane(poly: Vec2[], hp: HalfPlane, eps = 1e-9): Vec2[] {
  const out: Vec2[] = [];
  const val = (p: Vec2) => hp.a * p[0] + hp.b * p[1] + hp.c;
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const nxt = poly[(i + 1) % poly.length];
    const vc = val(cur);
    const vn = val(nxt);
    const inC = vc <= eps;
    const inN = vn <= eps;
    if (inC) out.push(cur);
    if (inC !== inN) {
      const t = vc / (vc - vn);
      out.push([cur[0] + t * (nxt[0] - cur[0]), cur[1] + t * (nxt[1] - cur[1])]);
    }
  }
  return dedupe(out);
}

/** Remove consecutive near-duplicate points (and closing duplicate). */
export function dedupe(poly: Vec2[], eps = 1e-6): Vec2[] {
  const out: Vec2[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > eps || Math.abs(last[1] - p[1]) > eps) out.push(p);
  }
  while (out.length > 1) {
    const f = out[0];
    const l = out[out.length - 1];
    if (Math.abs(f[0] - l[0]) <= eps && Math.abs(f[1] - l[1]) <= eps) out.pop();
    else break;
  }
  return out;
}

export function bounds(polys: Vec2[][]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of polys) for (const [x, y] of poly) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

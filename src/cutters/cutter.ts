import { groupLabel, type Analysis } from '../analysis/pieces';
import { centroid, minAreaRect, signedArea, type Vec2 } from '../model/polygon';
import type { Plan } from '../plan/assembly';
import { templateGroups } from '../plan/templates';
import { cleanRing, offsetTraced, selfIntersects, traceBase, type TracedRing } from './offset';
import { ccw, meshVolume, Solid } from './solid';

/**
 * - `rim`: a flat rim round the top (printed on the bed) to press on.
 * - `bars`: the rim plus handle bars across the top, for big cutters.
 * - `none`: just the blade.
 * Cutters with openings (windows, courtyards) always get bars: they hold the
 * inner blades in place.
 */
export type HandleStyle = 'rim' | 'bars' | 'none';

export interface CutterOptions {
  /** Blade thickness, mm. */
  wallMm: number;
  /** Total height, mm (blade tip to rim). */
  heightMm: number;
  handle: HandleStyle;
  /** Printer build plate, mm. */
  bed: { widthMm: number; depthMm: number };
  /** How far the rim sticks out past the blade, mm. */
  rimWidthMm?: number;
  /** Rim (and handle bar) thickness, mm. */
  rimHeightMm?: number;
  /** Width of handle bars, mm. */
  barWidthMm?: number;
}

export interface CutterSpec {
  key: string;
  /** Template letter (A, B…) or an opening label (W1, D1…). */
  label: string;
  name: string;
  kind: 'piece' | 'opening';
  /** Pieces to cut with it (0: as many as you like). */
  quantity: number;
  /** The dough piece's outline, cm, as seen from above while cutting (outside face up). */
  outer: Vec2[];
  holes: Vec2[][];
  formed?: boolean;
  /** Set when an opening had to be enlarged to stay printable. */
  enlarged?: boolean;
}

export interface Cutter {
  spec: CutterSpec;
  /** Triangles, mm, as printed: Z up, rim on the bed, blade pointing up. */
  triangles: Float32Array;
  /** Footprint on the bed and height, mm. */
  sizeMm: [number, number, number];
  /** Turn applied to fit the bed, degrees. */
  rotationDeg: number;
  fitsBed: boolean;
  bars: number;
  volumeMm3: number;
  warnings: string[];
}

export const RIM_WIDTH = 4;
export const RIM_HEIGHT = 2;
export const BAR_WIDTH = 5;
/** Cutters shorter than this (mm) get no handle bars. */
export const MIN_BAR_SPAN = 60;
/** PLA, g/cm³. */
export const PLA_DENSITY = 1.24;

/** A sensible cutter height for the dough thickness: deep enough to cut cleanly, not so deep it's hard to push out. */
export function defaultHeightMm(doughCm: number): number {
  return Math.round(Math.min(30, Math.max(12, doughCm * 10 + 8)));
}

/** One cutter per template shape (icing details are skipped). */
export function pieceCutterSpecs(a: Analysis, plan: Plan): CutterSpec[] {
  return templateGroups(a, plan).map((g) => {
    const p = g.pieces[0];
    return {
      key: `piece-${g.letter}`,
      label: g.letter,
      name: groupLabel(g.pieces),
      kind: 'piece' as const,
      quantity: g.pieces.length,
      outer: p.cut.outer,
      holes: p.cut.holes.filter((h) => h.length >= 3),
      formed: p.formed,
    };
  });
}

const rectRing = (w: number, h: number): Vec2[] => [[0, 0], [w, 0], [w, h], [0, h]];
const arcRing = (cx: number, cy: number, r: number, a0: number, a1: number, n: number): Vec2[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = a0 + ((a1 - a0) * i) / n;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t)] as Vec2;
  });

/** Smallest opening worth printing a cutter for, cm. */
export const MIN_OPENING_CM = 1;

/**
 * Cutters for window and door openings, from typical real sizes (meters)
 * scaled like the house.
 */
export function openingCutterSpecs(cmPerM: number): CutterSpec[] {
  const defs: { label: string; name: string; w: number; h: number; ring: (w: number, h: number) => Vec2[] }[] = [
    { label: 'W1', name: 'Window', w: 1.0, h: 1.25, ring: rectRing },
    { label: 'W2', name: 'Arched window', w: 1.0, h: 1.5, ring: (w, h) => [[0, 0], [w, 0], ...arcRing(w / 2, h - w / 2, w / 2, 0, Math.PI, 16).slice(1, -1), [0, h - w / 2]] },
    { label: 'W3', name: 'Round window', w: 0.8, h: 0.8, ring: (w) => arcRing(w / 2, w / 2, w / 2, 0, 2 * Math.PI, 32).slice(0, -1) },
    { label: 'D1', name: 'Door', w: 1.0, h: 2.1, ring: rectRing },
  ];
  return defs.map((d) => {
    let k = cmPerM;
    const enlarged = Math.min(d.w, d.h) * k < MIN_OPENING_CM;
    if (enlarged) k = MIN_OPENING_CM / Math.min(d.w, d.h);
    return {
      key: `opening-${d.label}`,
      label: d.label,
      name: d.name,
      kind: 'opening' as const,
      quantity: 0,
      outer: d.ring(d.w * k, d.h * k),
      holes: [],
      enlarged,
    };
  });
}

const rotate = (r: Vec2[], ang: number): Vec2[] => {
  const c = Math.cos(ang), s = Math.sin(ang);
  return r.map(([x, y]) => [x * c - y * s, x * s + y * c] as Vec2);
};

function bbox(pts: Vec2[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** A turn (radians) that fits the outline on the bed, preferring square-on placements. */
function fitOnBed(pts: Vec2[], W: number, D: number): { angle: number; fits: boolean } {
  const r = minAreaRect(pts);
  const along = Math.atan2(r.u[1], r.u[0]);
  // Long side of the cutter along the long side of the bed.
  const mar = W >= D ? -along : Math.PI / 2 - along;
  const cands = [0, Math.PI / 2, mar, mar + Math.PI / 2];
  for (let deg = 0; deg < 180; deg += 2) cands.push((deg * Math.PI) / 180);
  for (const a of cands) {
    const b = bbox(rotate(pts, a));
    if (b.w <= W + 1e-6 && b.h <= D + 1e-6) return { angle: a, fits: true };
  }
  return { angle: mar, fits: false };
}

/** Where a line (point c, direction v) crosses a ring, as sorted parameters. */
function crossings(ring: Vec2[], c: Vec2, v: Vec2): number[] {
  const ts: number[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const den = v[0] * ey - v[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const wx = a[0] - c[0], wy = a[1] - c[1];
    const t = (wx * ey - wy * ex) / den;
    const s = (wx * v[1] - wy * v[0]) / den;
    if (s >= 0 && s < 1) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  return ts.filter((t, i) => i === 0 || t - ts[i - 1] > 1e-6);
}

/** Spans of the line c + t·v that lie inside the ring. */
function insideSpans(ring: Vec2[], c: Vec2, v: Vec2): [number, number][] {
  const ts = crossings(ring, c, v);
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < ts.length; i += 2) spans.push([ts[i], ts[i + 1]]);
  return spans;
}

function barPoly(c: Vec2, v: Vec2, t0: number, t1: number, width: number): Vec2[] {
  const n: Vec2 = [-v[1], v[0]];
  const h = width / 2;
  const p0: Vec2 = [c[0] + v[0] * t0, c[1] + v[1] * t0];
  const p1: Vec2 = [c[0] + v[0] * t1, c[1] + v[1] * t1];
  return [
    [p0[0] - n[0] * h, p0[1] - n[1] * h],
    [p1[0] - n[0] * h, p1[1] - n[1] * h],
    [p1[0] + n[0] * h, p1[1] + n[1] * h],
    [p0[0] + n[0] * h, p0[1] + n[1] * h],
  ];
}

/**
 * Build a printable cookie cutter for one outline. The blade's inside face is
 * exactly the cut line, so the dough comes out the size of the template; the
 * blade, rim and bars all sit on the waste side. The cutter is printed rim-down
 * and mirrored, so it cuts the right way round once flipped over.
 */
export function buildCutter(spec: CutterSpec, opts: CutterOptions): Cutter {
  const w = Math.max(0.4, opts.wallMm);
  const H = Math.max(3, opts.heightMm);
  const rimW = opts.handle === 'none' ? 0 : Math.max(0, opts.rimWidthMm ?? RIM_WIDTH);
  const F = Math.min(H - 1, Math.max(0.6, opts.rimHeightMm ?? RIM_HEIGHT));
  const barW = Math.max(w + 1, opts.barWidthMm ?? BAR_WIDTH);
  const warnings: string[] = [];

  // cm -> mm, mirrored for printing upside down.
  const mm = (r: Vec2[]) => cleanRing(ccw(r.map(([x, y]) => [x * 10, -y * 10] as Vec2)));
  const base = mm(spec.outer);
  const blade = offsetTraced(base, w);
  if (!blade || base.length < 3) throw new Error(`Cutter ${spec.label}: outline has no area`);
  if (selfIntersects(blade.pts)) warnings.push('The outline has a very narrow gap: check the cutter in your slicer.');
  // Narrow gaps between parts of the outline: make the rim narrower there, or leave it off.
  let rim: TracedRing | undefined;
  for (const k of rimW > 0 ? [1, 0.5, 0.25] : []) {
    const t = offsetTraced(base, w + rimW * k);
    if (t && !selfIntersects(t.pts)) { rim = t; break; }
  }
  if (rimW > 0 && !rim) warnings.push('No rim: parts of the outline are too close together.');
  const edge = traceBase(base);

  // Fit the bed (with the outermost ring), then center on the origin.
  const outermost = (rim ?? blade).pts;
  const fit = fitOnBed(outermost, opts.bed.widthMm, opts.bed.depthMm);
  const bb = bbox(rotate(outermost, fit.angle));
  const cx = (bb.minX + bb.maxX) / 2, cy = (bb.minY + bb.maxY) / 2;
  const place = (r: Vec2[]) => rotate(r, fit.angle).map(([x, y]) => [x - cx, y - cy] as Vec2);
  const placeT = (t: TracedRing): TracedRing => ({ ...t, pts: place(t.pts) });

  const solid = new Solid();
  // Outside blade: the solid lies outside the cut line.
  steppedRing(solid, placeT(edge), placeT(blade), rim && placeT(rim), H, F, false);

  // Openings inside the piece get their own blade, on the inside of the hole.
  const kept: Vec2[][] = [];
  for (const hole of spec.holes) {
    const h = mm(hole);
    const hb = h.length >= 3 ? offsetTraced(h, -w) : undefined;
    if (!hb || Math.abs(signedArea(hb.pts)) < 4) {
      warnings.push('An opening is too small for a blade: cut it with a knife.');
      continue;
    }
    const hr = rimW > 0 ? offsetTraced(h, -(w + Math.min(rimW, 2))) : undefined;
    const hrOk = !!hr && Math.abs(signedArea(hr.pts)) > 4;
    steppedRing(solid, placeT(traceBase(h)), placeT(hb), hrOk ? placeT(hr!) : undefined, H, F, true);
    kept.push(place(h));
  }
  const edgePts = place(base);

  // Handle bars across the top (on the bed): they also hold inner blades.
  let bars = 0;
  const r = minAreaRect(edgePts);
  const v = r.v; // across the short side
  const centers: Vec2[] = [];
  // Small cutters don't need a handle: a bar would only get in the way of pushing the dough out.
  if (opts.handle === 'bars' && 2 * r.halfLength >= MIN_BAR_SPAN) {
    const n = Math.max(1, Math.round((2 * r.halfLength) / 70));
    const step = (2 * r.halfLength) / n;
    for (let i = 0; i < n; i++) {
      const o = -r.halfLength + step * (i + 0.5);
      centers.push([r.center[0] + r.u[0] * o, r.center[1] + r.u[1] * o]);
    }
  }
  const barSpans: { c: Vec2; t0: number; t1: number }[] = [];
  const addBar = (c: Vec2, onlyAround?: Vec2) => {
    for (const [t0, t1] of insideSpans(edgePts, c, v)) {
      if (onlyAround) {
        const t = (onlyAround[0] - c[0]) * v[0] + (onlyAround[1] - c[1]) * v[1];
        if (t < t0 || t > t1) continue;
      }
      if (t1 - t0 < 1e-3) continue;
      barSpans.push({ c, t0, t1 });
    }
  };
  centers.forEach((c) => addBar(c));
  for (const h of kept) {
    // A bar holds the inner blade if its center line runs across the opening.
    const crossed = barSpans.some(({ c, t0, t1 }) => crossings(h, c, v).some((t) => t >= t0 && t <= t1));
    if (!crossed) {
      const hc = centroid(h);
      addBar(hc, hc);
    }
  }
  for (const { c, t0, t1 } of barSpans) {
    // Run a little into the blade at both ends so they fuse.
    solid.prism(barPoly(c, v, t0 - w * 0.8, t1 + w * 0.8, barW), 0, F);
    bars++;
  }

  const ob = bbox(place(outermost));
  if (!fit.fits) warnings.push(`Too big for a ${opts.bed.widthMm} × ${opts.bed.depthMm} mm print bed: use the paper template, or a bigger printer.`);
  if (w < 0.8) warnings.push('Very thin blade: it may break. 1–1.6 mm is typical.');
  if (spec.enlarged) warnings.push('Enlarged to the smallest practical cutter size.');
  const tri = solid.toArray();
  return {
    spec,
    triangles: tri,
    sizeMm: [ob.w, ob.h, H],
    rotationDeg: (fit.angle * 180) / Math.PI,
    fitsBed: fit.fits,
    bars,
    volumeMm3: meshVolume(tri),
    warnings,
  };
}

/**
 * Blade (edge → blade ring, full height) with an optional rim (edge → rim
 * ring, at the bottom). All rings are counter-clockwise; `edgeIsOuter` says
 * whether the cut line is the outside of this solid (an opening) or the inside.
 */
function steppedRing(s: Solid, edge: TracedRing, blade: TracedRing, rim: TracedRing | undefined, H: number, F: number, edgeIsOuter: boolean) {
  // Walls run with the solid on their left: outer boundaries ccw, inner ones cw.
  const side = (r: TracedRing, outer: boolean) => (outer ? r.pts : r.pts.slice().reverse());
  s.wall(side(edge, edgeIsOuter), 0, H);
  if (!rim) {
    s.wall(side(blade, !edgeIsOuter), 0, H);
    s.stitch(edge, blade, 0, false);
    s.stitch(edge, blade, H, true);
    return;
  }
  s.wall(side(rim, !edgeIsOuter), 0, F);
  s.wall(side(blade, !edgeIsOuter), F, H);
  s.stitch(edge, rim, 0, false);
  s.stitch(blade, rim, F, true);
  s.stitch(edge, blade, H, true);
}

/** Grams of PLA for a cutter (or several). */
export const filamentGrams = (volumeMm3: number) => (volumeMm3 / 1000) * PLA_DENSITY;

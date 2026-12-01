import { minAreaRect, signedArea, type Vec2 } from '../model/polygon';
import { formatLen, type LenUnit } from '../model/scale';
import type { DetailParams } from './detail';
import { gbMmToRealM } from './detail';
import { buildMesh, dot, len, norm, sub, type Mesh, type V3 } from './mesh';
import { azimuthColumns, evenParts, findSurfaces, flatSurface, planarRegions, splitByAzimuth, type Surface, type SurfaceKind } from './segment';
import { alignLongSide, mirrorX, unfoldGore, unfoldTriangles } from './unfold';
import { computeJoints, type Joint } from './joints';

export type CurveMode = 'formed' | 'faceted';
export type PieceRole = 'base' | 'wall' | 'roof' | 'underside' | 'decoration';

export interface FormInfo {
  kind: 'cylinder' | 'cone' | 'bowl';
  /** Radius of the form, cm of gingerbread (cone: small end). */
  radiusCm: number;
  /** Cone: large end radius. */
  radius2Cm?: number;
  /** Length of the curved part along the form's axis, cm. */
  lengthCm: number;
  /** Radius of the curved surface itself (outside of the gingerbread), cm. */
  surfaceRadiusCm: number;
  /** Plain-language baking tip. */
  note: string;
}

export interface Piece {
  id: string;
  name: string;
  role: PieceRole;
  surface: SurfaceKind;
  /** True when baked over a curved form instead of flat. */
  formed: boolean;
  /** Key of the curved surface this came from (for per-surface overrides). */
  curveKey?: string;
  /** Triangle indices into the analysis mesh. */
  tris: number[];
  /** Outline in cm of gingerbread, as seen from outside. */
  outer: Vec2[];
  holes: Vec2[][];
  widthCm: number;
  heightCm: number;
  areaCm2: number;
  normal: V3;
  centroid: V3;
  pitchDeg?: number;
  form?: FormInfo;
  distortion: number;
  warnings: string[];
  /** Pieces with the same shape share a group; `quantity` is the group size. */
  shapeGroup: number;
  quantity: number;
  /** Per triangle, its 2D corners in cm (same frame as `outer`). */
  tri2d: Map<number, number[]>;
  /**
   * The outline to actually cut, after adjusting for the dough thickness at
   * each joint (same frame as `outer`; equal to it when there's nothing to adjust).
   */
  cut: CutShape;
  /** Lowest and highest point of the piece, meters (Y-up). */
  yRange: [number, number];
}

export interface CutShape {
  outer: Vec2[];
  holes: Vec2[][];
  areaCm2: number;
  minX: number;
  minY: number;
  widthCm: number;
  heightCm: number;
}

export interface CurvedSurfaceInfo {
  key: string;
  kind: SurfaceKind;
  mode: CurveMode;
  label: string;
}

export interface AnalysisOptions {
  detail: DetailParams;
  cmPerM: number;
  curveMode: CurveMode;
  /** Per curved surface overrides (by curveKey). */
  curveOverrides?: Map<string, CurveMode>;
  thicknessCm: number;
  sheet: { widthCm: number; heightCm: number };
  /** Shorten / extend edges so pieces of this thickness fit together (default true). */
  compensate?: boolean;
}

export interface Analysis {
  mesh: Mesh;
  pieces: Piece[];
  /** Where pieces meet, and which one overlaps the other. */
  joints: Joint[];
  curved: CurvedSurfaceInfo[];
  cmPerM: number;
  thicknessCm: number;
  summary: {
    bakeCount: number;
    uniqueShapes: number;
    formedCount: number;
    decorationCount: number;
    doughAreaCm2: number;
    sheetsEstimate: number;
    difficulty: 'Easy' | 'Moderate' | 'Challenging';
  };
}

const DEG = 180 / Math.PI;

/**
 * Analyze a model (meters, Y-up) and work out the gingerbread pieces that
 * rebuild it: flat panels, curved panels baked over a form, and tiny bits
 * better made with icing or candy.
 */
export function analyzeModel(positions: ArrayLike<number>, opts: AnalysisOptions): Analysis {
  const f = opts.cmPerM;
  const minFeatureM = gbMmToRealM(opts.detail.minFeatureMm, f);
  const mesh = buildMesh(positions, Math.max(1e-6, minFeatureM * 0.02));
  const { regions, regionOf } = planarRegions(mesh, opts.detail.planarAngleDeg, Math.max(1e-5, minFeatureM * 0.25));
  const surfaces = findSurfaces(mesh, regions, regionOf);

  let minY = Infinity;
  for (let i = 1; i < mesh.verts.length; i += 3) minY = Math.min(minY, mesh.verts[i]);

  const pieces: Piece[] = [];
  const curved: CurvedSurfaceInfo[] = [];
  const sheetLong = Math.max(opts.sheet.widthCm, opts.sheet.heightCm) - 2;

  for (const s of surfaces) {
    if (s.kind === 'flat') {
      pieces.push(makePiece(mesh, s, s.tris, false, opts, minY));
      continue;
    }
    const key = `curve:${s.centroid.map((v) => Math.round(v * 20)).join(',')}`;
    const mode = opts.curveOverrides?.get(key) ?? opts.curveMode;
    curved.push({ key, kind: s.kind, mode, label: curveLabel(s) });
    if (mode === 'faceted') {
      s.regions.forEach((r) => {
        const p = makePiece(mesh, flatSurface(r), r.tris, false, opts, minY);
        p.curveKey = key;
        pieces.push(p);
      });
      continue;
    }
    // Formed: domes become gores; long curves are cut into panels that fit the oven.
    let parts = 1;
    if (s.kind === 'dome') {
      parts = evenParts(opts.detail.curveSegments * 0.6, azimuthColumns(mesh, s), 4);
    } else {
      const whole = unfoldTriangles(mesh, s.tris);
      const r = whole.outer.length >= 3 ? minAreaRect(whole.outer) : undefined;
      const longM = r ? 2 * r.halfLength : 0;
      const longCm = longM * f;
      // A full ring (e.g. a round tower) is easier to bake as two half-shells.
      const ring = s.kind === 'cone' ? 0 : 2 * Math.PI * (s.radius ?? 0);
      const closed = ring > 0 && Math.abs(longM - ring) < ring * 0.1;
      const needed = Math.max(closed ? 2 : 1, Math.ceil(longCm / (sheetLong * 0.9)));
      // Round up to a count that splits the facets evenly (identical panels).
      const cols = azimuthColumns(mesh, s);
      parts = needed;
      for (let c = needed; cols > 0 && c <= Math.min(cols, needed * 2); c++) if (cols % c === 0) { parts = c; break; }
    }
    const chunks = splitByAzimuth(mesh, s, parts);
    chunks.forEach((tris) => {
      const p = makePiece(mesh, s, tris, true, opts, minY);
      p.curveKey = key;
      pieces.push(p);
    });
  }

  nameAndGroup(pieces);
  const joints = computeJoints(mesh, pieces, opts.thicknessCm, opts.compensate !== false);
  regroupByCut(pieces);
  const bake = pieces.filter((p) => p.role !== 'decoration');
  const doughAreaCm2 = bake.reduce((sum, p) => sum + p.cut.areaCm2, 0);
  const sheetArea = opts.sheet.widthCm * opts.sheet.heightCm;
  const formedCount = bake.filter((p) => p.formed).length;
  const warnCount = bake.reduce((n, p) => n + p.warnings.length, 0);
  const difficulty = formedCount > 2 || bake.length > 24 || warnCount > 6
    ? 'Challenging'
    : formedCount > 0 || bake.length > 10 || warnCount > 2 ? 'Moderate' : 'Easy';
  return {
    mesh,
    pieces,
    joints,
    curved,
    cmPerM: f,
    thicknessCm: opts.thicknessCm,
    summary: {
      bakeCount: bake.length,
      uniqueShapes: new Set(bake.map((p) => p.shapeGroup)).size,
      formedCount,
      decorationCount: pieces.length - bake.length,
      doughAreaCm2,
      sheetsEstimate: sheetArea > 0 ? Math.max(1, Math.ceil(doughAreaCm2 / (sheetArea * 0.6))) : 0,
      difficulty,
    },
  };
}

function curveLabel(s: Surface): string {
  if (s.kind === 'dome') return 'Dome';
  if (s.kind === 'cone') return 'Cone / spire';
  return Math.abs(s.axis?.[1] ?? 1) > 0.8 ? 'Round wall' : 'Barrel roof';
}


function makePiece(mesh: Mesh, s: Surface, tris: number[], formed: boolean, opts: AnalysisOptions, minY: number): Piece {
  const f = opts.cmPerM;
  let area = 0;
  const nSum: V3 = [0, 0, 0];
  const cSum: V3 = [0, 0, 0];
  for (const t of tris) {
    const a = mesh.areas[t];
    area += a;
    for (let k = 0; k < 3; k++) {
      nSum[k] += mesh.normals[t * 3 + k] * a;
      cSum[k] += mesh.centroids[t * 3 + k] * a;
    }
  }
  const centroid: V3 = [cSum[0] / area, cSum[1] / area, cSum[2] / area];
  // For curved pieces the average normal is the direction the panel faces.
  const normal = norm(nSum);

  let u = formed && s.kind === 'dome' && s.center && s.axis && s.radius
    ? unfoldGore(mesh, tris, s.center, s.axis, s.radius)
    : unfoldTriangles(mesh, tris);
  const horizontal = Math.abs(normal[1]) > 0.97;
  if (horizontal && !formed) u = alignLongSide(u);
  if (normal[1] < -0.97) u = mirrorX(u);
  // Normalize to cm, origin at the bottom-left of the bounding box.
  let minX = Infinity, minYY = Infinity, maxX = -Infinity, maxYY = -Infinity;
  for (const [x, y] of u.outer) { minX = Math.min(minX, x); minYY = Math.min(minYY, y); maxX = Math.max(maxX, x); maxYY = Math.max(maxYY, y); }
  const toCm = (p: Vec2): Vec2 => [(p[0] - minX) * f, (p[1] - minYY) * f];
  const outer = u.outer.map(toCm);
  const holes = u.holes.map((h) => h.map(toCm));
  const tri2d = new Map<number, number[]>();
  for (const [t, v] of u.tri2d) tri2d.set(t, v.map((x, i) => (i % 2 === 0 ? (x - minX) * f : (x - minYY) * f)));
  let yLo = Infinity, yHi = -Infinity;
  for (const t of tris) for (let k = 0; k < 3; k++) {
    const y = mesh.verts[mesh.tris[t * 3 + k] * 3 + 1];
    yLo = Math.min(yLo, y);
    yHi = Math.max(yHi, y);
  }
  const widthCm = (maxX - minX) * f;
  const heightCm = (maxYY - minYY) * f;
  const areaCm2 = area * f * f;

  // Role from the facing direction.
  let role: PieceRole;
  if (normal[1] > 0.35) role = 'roof';
  else if (normal[1] < -0.7) role = centroid[1] - minY < 0.02 + gbMmToRealM(opts.detail.minFeatureMm, f) ? 'base' : 'underside';
  else role = 'wall';
  if (s.kind === 'cylinder' && formed) role = Math.abs(s.axis?.[1] ?? 1) > 0.8 ? 'wall' : 'roof';
  if ((s.kind === 'cone' || s.kind === 'dome') && formed) role = 'roof';

  const t = opts.thicknessCm;
  const shortSide = outer.length >= 3 ? 2 * minAreaRect(outer).halfWidth : 0;
  if (role !== 'base' && (areaCm2 < Math.max(3, 6 * t * t) || shortSide < Math.max(1, 1.6 * t))) role = 'decoration';

  const pitchDeg = role === 'roof' && !formed ? Math.acos(Math.min(1, Math.abs(normal[1]))) * DEG : undefined;
  let form: FormInfo | undefined;
  if (formed && s.radius) {
    // The dough lies on the outside of the form, so the form is one dough
    // thickness smaller than the finished surface.
    const t0 = opts.thicknessCm;
    const r = s.radius * f;
    let lo = Infinity, hi = -Infinity;
    if (s.axis && s.center) {
      for (const tri of tris) for (let k = 0; k < 3; k++) {
        const v = mesh.tris[tri * 3 + k];
        const h = (mesh.verts[v * 3] - s.center[0]) * s.axis[0] + (mesh.verts[v * 3 + 1] - s.center[1]) * s.axis[1] + (mesh.verts[v * 3 + 2] - s.center[2]) * s.axis[2];
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
    }
    const lengthCm = Number.isFinite(lo) ? (hi - lo) * f : heightCm;
    if (s.kind === 'dome') {
      const rf = Math.max(0.5, r - t0);
      form = { kind: 'bowl', radiusCm: rf, surfaceRadiusCm: r, lengthCm, note: '' };
    } else if (s.kind === 'cone') {
      const r2 = (s.radius2 ?? s.radius) * f;
      const rf1 = Math.max(0, r - t0), rf2 = Math.max(0.5, r2 - t0);
      form = { kind: 'cone', radiusCm: rf1, radius2Cm: rf2, surfaceRadiusCm: r2, lengthCm, note: '' };
    } else {
      const rf = Math.max(0.5, r - t0);
      form = { kind: 'cylinder', radiusCm: rf, surfaceRadiusCm: r, lengthCm, note: '' };
    }
    form.note = formNote(form, 'cm');
  }

  const warnings: string[] = [];
  if (role !== 'decoration') {
    const W = opts.sheet.widthCm - 2, H = opts.sheet.heightCm - 2;
    const r = outer.length >= 3 ? minAreaRect(outer) : undefined;
    const L = r ? 2 * r.halfLength : 0;
    const S = r ? 2 * r.halfWidth : 0;
    if (!((L <= W && S <= H) || (L <= H && S <= W))) warnings.push('Too big for your baking sheet: bake in two parts and join with icing.');
    if (shortSide < 3 * t) warnings.push('Narrow piece: roll a little thicker and move it with a spatula.');
    if (role === 'wall' && heightCm > 30 * t) warnings.push('Tall, thin wall: add an inner brace (a strip of gingerbread) so it doesn\'t bow.');
    if (pitchDeg !== undefined && pitchDeg > 55) warnings.push(`Steep roof (${Math.round(pitchDeg)}°): prop it up while the icing sets.`);
    if (role === 'underside') warnings.push('Overhang: needs support (e.g. a can) until the icing hardens.');
    if (form && form.surfaceRadiusCm < 2.5) warnings.push('Tight curve: the dough may crack. Consider switching this surface to flat facets.');
    if (u.distortion > 0.02) warnings.push(`Slightly stretched to lie flat (${(u.distortion * 100).toFixed(1)}%): trim to fit after baking.`);
  }

  return {
    id: '',
    name: '',
    role,
    surface: s.kind,
    formed,
    tris,
    outer,
    holes,
    widthCm,
    heightCm,
    areaCm2,
    normal,
    centroid,
    pitchDeg,
    form,
    distortion: u.distortion,
    warnings,
    shapeGroup: -1,
    quantity: 1,
    tri2d,
    cut: cutShape(outer, holes),
    yRange: [yLo, yHi],
  };
}

/** Plain-language tip on what to bake a curved piece over, in the given unit. */
export function formNote(form: FormInfo, unit: LenUnit): string {
  const d = 2 * form.radiusCm;
  const across = formatLen(d, unit);
  if (form.kind === 'bowl') return `Bake over the outside of an oven-safe bowl or ball about ${across} across.`;
  if (form.kind === 'cone') return `Bake over a foil-covered card cone (${formatLen(2 * (form.radius2Cm ?? form.radiusCm), unit)} across at the wide end; pattern included with the templates).`;
  const thing = d < 3 ? 'a wooden dowel' : d <= 7 ? 'a rolling pin or small can' : d <= 12 ? 'a can or jar' : d <= 32 ? 'a round cake tin or pot (on its side)' : 'a card tube';
  return `Bake over ${thing}, foil-wrapped, about ${across} across.`;
}

/** Wrap an outline as a cut shape (computes area and bounds). */
export function cutShape(outer: Vec2[], holes: Vec2[][]): CutShape {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of outer) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  if (!outer.length) minX = minY = maxX = maxY = 0;
  const areaCm2 = Math.abs(signedArea(outer)) - holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
  return { outer, holes, areaCm2, minX, minY, widthCm: maxX - minX, heightCm: maxY - minY };
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/** Compass direction a face looks toward (three.js: north is -z). */
export function facing(n: V3): string {
  const deg = (Math.atan2(n[0], -n[2]) * DEG + 360) % 360;
  return COMPASS[Math.round(deg / 45) % 8];
}

/** Sorted edge lengths: a rotation/mirror-independent description of an outline. */
const edgeLengths = (ring: Vec2[]) =>
  ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  }).sort((a, b) => a - b);

/** Same shape within baking tolerance (about 1.5 mm or 2%)? */
function sameShape(a: Piece, b: Piece, ea: number[], eb: number[]): boolean {
  if (a.role !== b.role || a.surface !== b.surface || a.formed !== b.formed || a.holes.length !== b.holes.length) return false;
  if (ea.length !== eb.length) return false;
  if (Math.abs(a.areaCm2 - b.areaCm2) > Math.max(0.5, 0.02 * a.areaCm2)) return false;
  return ea.every((x, i) => Math.abs(x - eb[i]) <= Math.max(0.15, 0.02 * x));
}

const ROLE_ORDER: Record<PieceRole, number> = { base: 0, wall: 1, roof: 2, underside: 3, decoration: 4 };

function nameAndGroup(pieces: Piece[]) {
  pieces.sort((a, b) =>
    ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || Number(a.formed) - Number(b.formed) || b.areaCm2 - a.areaCm2);
  const reps: { p: Piece; edges: number[]; group: number }[] = [];
  const counts = new Map<string, number>();
  pieces.forEach((p, i) => {
    p.id = `piece-${i + 1}`;
    const edges = edgeLengths(p.outer);
    const match = reps.find((r) => sameShape(r.p, p, r.edges, edges));
    if (match) p.shapeGroup = match.group;
    else {
      p.shapeGroup = reps.length;
      reps.push({ p, edges, group: reps.length });
    }
    let base: string;
    const dir = facing(p.normal);
    switch (p.role) {
      case 'base': base = 'Base'; break;
      case 'wall': base = p.formed ? 'Curved wall' : `${cap(dir)} wall`; break;
      case 'roof':
        base = p.surface === 'dome' && p.formed ? 'Dome section'
          : p.surface === 'cone' && p.formed ? 'Cone roof'
          : p.formed ? 'Curved roof'
          : Math.abs(p.normal[1]) > 0.97 ? 'Flat roof' : `Roof, ${dir} slope`;
        break;
      case 'underside': base = 'Underside'; break;
      default: base = 'Small detail';
    }
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    p.name = n > 1 ? `${base} ${n}` : base;
  });
  // Number the first one too when there are several with the same name.
  for (const [base, n] of counts) {
    if (n < 2) continue;
    const first = pieces.find((p) => p.name === base);
    if (first) first.name = `${base} 1`;
  }
  const size = new Map<number, number>();
  for (const p of pieces) size.set(p.shapeGroup, (size.get(p.shapeGroup) ?? 0) + 1);
  for (const p of pieces) p.quantity = size.get(p.shapeGroup)!;
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

const plural = (s: string) => (/(wall|slope|section|detail|roof|underside)$/i.test(s) ? `${s}s` : s);

/**
 * A name for a group of same-shaped pieces: "East & west walls",
 * "Roof, north & south slopes", "Dome sections". A single piece keeps its name.
 */
export function groupLabel(ps: Piece[]): string {
  if (ps.length === 1) return ps[0].name;
  const bases = [...new Set(ps.map((p) => p.name.replace(/ \d+$/, '')))];
  if (bases.length === 1) return plural(bases[0]);
  const walls = bases.map((b) => b.match(/^([A-Z][a-z-]+) wall$/)?.[1]);
  if (walls.every(Boolean)) return walls.length <= 3 ? `${cap(joinAnd(walls.map((w) => w!.toLowerCase())))} walls` : 'Walls';
  const slopes = bases.map((b) => b.match(/^Roof, ([a-z-]+) slope$/)?.[1]);
  if (slopes.every(Boolean)) return slopes.length <= 3 ? `Roof, ${joinAnd(slopes as string[])} slopes` : 'Roof slopes';
  return plural(bases[0]);
}

const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} & ${xs[xs.length - 1]}`);

/** Group pieces again by the outline that's actually cut (after thickness adjustments). */
function regroupByCut(pieces: Piece[]) {
  const reps: { p: Piece; edges: number[]; group: number }[] = [];
  for (const p of pieces) {
    const edges = edgeLengths(p.cut.outer);
    const probe = { ...p, outer: p.cut.outer, areaCm2: p.cut.areaCm2, holes: p.cut.holes };
    const match = reps.find((r) => sameShape(r.p, probe, r.edges, edges));
    if (match) p.shapeGroup = match.group;
    else {
      p.shapeGroup = reps.length;
      reps.push({ p: probe, edges, group: reps.length });
    }
  }
  const size = new Map<number, number>();
  for (const p of pieces) size.set(p.shapeGroup, (size.get(p.shapeGroup) ?? 0) + 1);
  for (const p of pieces) p.quantity = size.get(p.shapeGroup)!;
}

/** Triangle positions (meters) for one piece, for display. */
export function piecePositions(mesh: Mesh, tris: number[]): Float32Array {
  const out = new Float32Array(tris.length * 9);
  tris.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      const v = mesh.tris[t * 3 + k];
      out[i * 9 + k * 3] = mesh.verts[v * 3];
      out[i * 9 + k * 3 + 1] = mesh.verts[v * 3 + 1];
      out[i * 9 + k * 3 + 2] = mesh.verts[v * 3 + 2];
    }
  });
  return out;
}

/** Outward direction for the exploded view: away from the model's center. */
export function explodeDirection(p: Piece, modelCenter: V3): V3 {
  const away = sub(p.centroid, modelCenter);
  const d = dot(away, p.normal) > 0 || len(away) < 1e-9 ? p.normal : norm(away);
  // Curved panels: push mostly outward from the axis, keep it horizontal-ish.
  return len(d) > 0 ? d : [0, 1, 0];
}


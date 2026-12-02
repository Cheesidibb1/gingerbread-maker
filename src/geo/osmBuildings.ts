import { centroid, dedupe, distanceToPolygon, pointInPolygon, signedArea, withWinding, type Vec2 } from '../model/polygon';
import { defaultRoofHeight } from '../model/buildingGeometry';
import type { BuildingSpec, RoofShape } from '../model/types';
import { LocalProjection, type LatLon } from './projection';

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
  geometry?: LatLon[];
  members?: { type: string; ref: number; role: string; geometry?: LatLon[] }[];
}

/** A building plus the building:parts that describe it in 3D (if mapped). */
export interface BuildingGroup {
  id: string;
  label: string;
  outline: BuildingSpec;
  parts: BuildingSpec[];
  /** Distance (m) from the searched point to the footprint (0 = inside). */
  distance: number;
}

export const LEVEL_HEIGHT = 3;

/** Parse OSM length values like "12", "12 m", "40'", "40 ft", "10'6\"". Returns meters. */
export function parseLength(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim().toLowerCase().replace(',', '.');
  const ftIn = s.match(/^(\d+(?:\.\d+)?)\s*'\s*(?:(\d+(?:\.\d+)?)\s*(?:"|''))?$/);
  if (ftIn) return Number(ftIn[1]) * 0.3048 + (ftIn[2] ? Number(ftIn[2]) * 0.0254 : 0);
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*(m|meters?|metres?|ft|feet|foot|cm|mi)?$/);
  if (!m) return undefined;
  const v = Number(m[1]);
  switch (m[2]) {
    case 'ft': case 'feet': case 'foot': return v * 0.3048;
    case 'cm': return v / 100;
    case 'mi': return undefined;
    default: return v;
  }
}

const parseNum = (raw: string | undefined) => {
  if (raw === undefined) return undefined;
  const v = Number(raw.trim().replace(',', '.'));
  return Number.isFinite(v) ? v : undefined;
};

const HOUSE_TYPES = new Set([
  'house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'cabin', 'farm', 'hut',
  'chapel', 'church', 'barn', 'farm_auxiliary', 'shed', 'cottage', 'villa',
]);

const DEFAULT_LEVELS: Record<string, number> = {
  bungalow: 1, cabin: 1, garage: 1, garages: 1, shed: 1, hut: 1, carport: 1, barn: 2,
  house: 2, detached: 2, semidetached_house: 2, terrace: 2, residential: 3, apartments: 4,
  commercial: 3, retail: 1, office: 4, church: 3, chapel: 1, industrial: 2, warehouse: 2,
};

/** Map the many OSM roof:shape values to the shapes we can build. */
export function normalizeRoofShape(raw: string | undefined): RoofShape | undefined {
  switch (raw?.toLowerCase()) {
    case undefined: return undefined;
    case 'flat': return 'flat';
    case 'gabled': case 'gambrel': case 'saltbox': case 'side_half-hipped':
      return 'gabled';
    case 'hipped': case 'half-hipped': case 'mansard': case 'side_hipped':
      return 'hipped';
    case 'pyramidal':
      return 'pyramidal';
    case 'round': case 'barrel':
      return 'round';
    case 'dome': case 'onion': case 'half_dome':
      return 'dome';
    case 'cone': case 'conical':
      return 'cone';
    case 'skillion': case 'lean_to': case 'monopitch':
      return 'skillion';
    default:
      return undefined;
  }
}

/** Turn OSM tags + a footprint into a buildable spec, guessing what's missing. */
export function specFromTags(id: string, outer: Vec2[], holes: Vec2[][], tags: Record<string, string>): BuildingSpec {
  const kind = tags['building'] ?? tags['building:part'] ?? 'yes';
  const mappedShape = normalizeRoofShape(tags['roof:shape']);
  const roofShape: RoofShape = mappedShape ?? (HOUSE_TYPES.has(kind) ? 'gabled' : 'flat');
  const roofOrientation = tags['roof:orientation'] === 'across' ? 'across' : 'along';

  let roofHeight = parseLength(tags['roof:height']);
  const roofLevels = parseNum(tags['roof:levels']);
  const roofHeightGuessed = roofHeight === undefined && (roofLevels === undefined || roofShape === 'flat');
  if (roofHeight === undefined) {
    roofHeight = roofLevels !== undefined && roofShape !== 'flat'
      ? roofLevels * LEVEL_HEIGHT
      : defaultRoofHeight(outer, roofShape, roofOrientation);
  }
  if (roofShape === 'flat') roofHeight = 0;

  const minLevel = parseNum(tags['building:min_level']) ?? parseNum(tags['min_level']);
  const minHeight = parseLength(tags['min_height']) ?? (minLevel !== undefined ? minLevel * LEVEL_HEIGHT : 0);

  const height = parseLength(tags['height']) ?? parseLength(tags['building:height']);
  const levels = parseNum(tags['building:levels']) ?? parseNum(tags['levels']);
  let eaveHeight: number;
  let heightGuessed = false;
  if (height !== undefined) {
    eaveHeight = Math.max(minHeight + 0.5, height - roofHeight);
  } else if (levels !== undefined) {
    eaveHeight = Math.max(minHeight + 0.5, levels * LEVEL_HEIGHT);
  } else {
    heightGuessed = true;
    eaveHeight = Math.max(minHeight + 0.5, (DEFAULT_LEVELS[kind] ?? 2) * LEVEL_HEIGHT);
  }

  const direction = tags['roof:direction'];
  const compass: Record<string, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 };
  const roofDirection = direction === undefined ? undefined : compass[direction.toLowerCase()] ?? parseNum(direction);

  return {
    id,
    name: tags['name'] ?? tags['addr:housename'] ?? undefined,
    outer: withWinding(outer, true),
    holes: holes.map((h) => withWinding(h, false)),
    minHeight,
    eaveHeight,
    roofHeight,
    roofShape,
    roofOrientation,
    roofDirection,
    guessed: { height: heightGuessed, roofShape: mappedShape === undefined, roofHeight: roofHeightGuessed },
    tags,
  };
}

/** Join way segments (from a multipolygon relation) into closed rings. */
export function assembleRings(segments: Vec2[][]): Vec2[][] {
  const eq = (a: Vec2, b: Vec2) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
  const pending = segments.filter((s) => s.length >= 2).map((s) => s.slice());
  const rings: Vec2[][] = [];
  while (pending.length) {
    let ring = pending.shift()!;
    let guard = 0;
    while (!eq(ring[0], ring[ring.length - 1]) && guard++ < 10000) {
      const end = ring[ring.length - 1];
      const idx = pending.findIndex((s) => eq(s[0], end) || eq(s[s.length - 1], end));
      if (idx < 0) break;
      let seg = pending.splice(idx, 1)[0];
      if (!eq(seg[0], end)) seg = seg.slice().reverse();
      ring = ring.concat(seg.slice(1));
    }
    const clean = dedupe(ring);
    if (clean.length >= 3) rings.push(clean);
  }
  return rings;
}

interface RawFootprint { id: string; outer: Vec2[]; holes: Vec2[][]; tags: Record<string, string> }

function footprintsFromElement(el: OverpassElement, proj: LocalProjection): RawFootprint[] {
  const tags = el.tags ?? {};
  if (el.type === 'way' && el.geometry) {
    const ring = dedupe(el.geometry.map((p) => proj.toLocal(p)));
    return ring.length >= 3 ? [{ id: `way/${el.id}`, outer: ring, holes: [], tags }] : [];
  }
  if (el.type === 'relation' && el.members) {
    const ways = (role: string) =>
      el.members!
        .filter((m) => m.type === 'way' && m.geometry && (m.role || 'outer') === role)
        .map((m) => m.geometry!.map((p) => proj.toLocal(p)));
    const outers = assembleRings(ways('outer'));
    const inners = assembleRings(ways('inner'));
    return outers.map((outer, i) => ({
      id: outers.length > 1 ? `relation/${el.id}#${i + 1}` : `relation/${el.id}`,
      outer,
      holes: inners.filter((h) => pointInPolygon(centroid(h), outer)),
      tags,
    }));
  }
  return [];
}

function labelFor(tags: Record<string, string>, fallback: string): string {
  if (tags['name']) return tags['name'];
  const num = tags['addr:housenumber'];
  const street = tags['addr:street'];
  if (num || street) return [num, street].filter(Boolean).join(' ');
  const kind = tags['building'];
  return kind && kind !== 'yes' ? `${kind[0].toUpperCase()}${kind.slice(1)} (${fallback})` : `Building ${fallback}`;
}

/**
 * Turn an Overpass response into building groups (outline + parts), sorted so
 * the building at / nearest the searched point comes first.
 */
export function parseOverpass(elements: OverpassElement[], proj: LocalProjection, target: Vec2 = [0, 0]): BuildingGroup[] {
  const outlines: RawFootprint[] = [];
  const parts: RawFootprint[] = [];
  for (const el of elements) {
    const t = el.tags ?? {};
    if (el.type === 'relation' && t['type'] && t['type'] !== 'multipolygon' && t['type'] !== 'building') continue;
    const fps = footprintsFromElement(el, proj);
    if (t['building:part'] && t['building:part'] !== 'no') parts.push(...fps);
    else if (t['building'] && t['building'] !== 'no') outlines.push(...fps);
  }

  const groups: BuildingGroup[] = outlines
    .filter((o) => Math.abs(signedArea(o.outer)) > 1)
    .map((o) => {
      const outline = specFromTags(o.id, o.outer, o.holes, o.tags);
      const myParts = parts
        .filter((p) => pointInPolygon(centroid(p.outer), o.outer))
        .map((p) => specFromTags(p.id, p.outer, p.holes, { ...inheritable(o.tags), ...p.tags }));
      return {
        id: o.id,
        label: labelFor(o.tags, o.id),
        outline,
        parts: myParts,
        distance: distanceToPolygon(target, o.outer),
      };
    });
  groups.sort((a, b) => a.distance - b.distance || Math.abs(signedArea(b.outline.outer)) - Math.abs(signedArea(a.outline.outer)));
  return groups;
}

/** Tags a building:part may inherit from its parent outline for better guesses. */
function inheritable(tags: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (tags['building']) out['building'] = tags['building'];
  return out;
}

/** Specs that should be rendered for a group: its parts if mapped, else the outline. */
export function groupVolumes(g: BuildingGroup): BuildingSpec[] {
  return g.parts.length ? g.parts : [g.outline];
}

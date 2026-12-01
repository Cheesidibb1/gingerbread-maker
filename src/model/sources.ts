import { buildBuildingsGeometry, DEFAULT_BUILD_OPTIONS, defaultRoofHeight, type BuildOptions } from './buildingGeometry';
import { bounds, type Vec2 } from './polygon';
import type { BuildingSpec, RoofShape, SourceModel } from './types';

/** Translate specs horizontally (dx, dy) and vertically (dz), in meters. */
export function shiftSpecs(specs: BuildingSpec[], dx: number, dy: number, dz = 0): BuildingSpec[] {
  const shift = (r: Vec2[]) => r.map(([x, y]) => [x + dx, y + dy] as Vec2);
  return specs.map((s) => ({
    ...s,
    outer: shift(s.outer),
    holes: s.holes.map(shift),
    minHeight: s.minHeight + dz,
    eaveHeight: s.eaveHeight + dz,
  }));
}

/** Offset that centers the footprints on the origin and puts the lowest volume on the ground. */
export function centeringOffset(specs: BuildingSpec[]): { dx: number; dy: number; dz: number } {
  const b = bounds(specs.map((s) => s.outer));
  const lowest = Math.min(...specs.map((s) => s.minHeight));
  return { dx: -(b.minX + b.maxX) / 2, dy: -(b.minY + b.maxY) / 2, dz: lowest > 0 ? -lowest : 0 };
}

export function sourceFromBuildings(name: string, specs: BuildingSpec[], kind: 'osm' | 'template' = 'osm', opts: BuildOptions = DEFAULT_BUILD_OPTIONS): SourceModel {
  const o = centeringOffset(specs);
  const placed = shiftSpecs(specs, o.dx, o.dy, o.dz);
  return {
    kind,
    name,
    geometry: buildBuildingsGeometry(placed, opts),
    buildings: placed,
    attribution: kind === 'osm' ? 'Building data © OpenStreetMap contributors (ODbL)' : undefined,
  };
}

export interface TemplateParams {
  footprint: 'rect' | 'round';
  /** Width, or diameter for a round footprint. */
  width: number;
  depth: number;
  wallHeight: number;
  roofShape: RoofShape;
  /** Roof pitch in degrees (ignored for flat). */
  pitch: number;
}

export const DEFAULT_TEMPLATE: TemplateParams = { footprint: 'rect', width: 8, depth: 6, wallHeight: 3, roofShape: 'gabled', pitch: 40 };

/** A classic rectangular house or a round tower, useful offline or as a starting point. */
export function templateSpec(p: TemplateParams): BuildingSpec {
  const round = p.footprint === 'round';
  const hw = p.width / 2;
  const hd = round ? hw : p.depth / 2;
  const SEGMENTS = 48;
  const outer: Vec2[] = round
    ? Array.from({ length: SEGMENTS }, (_, i) => {
      const a = (2 * Math.PI * i) / SEGMENTS;
      return [hw * Math.cos(a), hw * Math.sin(a)] as Vec2;
    })
    : [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
  const halfAcross = Math.min(hw, hd);
  const tan = Math.tan((p.pitch * Math.PI) / 180);
  const roofHeight = p.roofShape === 'flat' ? 0
    : p.roofShape === 'skillion' ? 2 * halfAcross * tan
    : p.roofShape === 'dome' ? halfAcross
    : p.roofShape === 'pyramidal' || p.roofShape === 'cone' ? halfAcross * tan
    : halfAcross * tan || defaultRoofHeight(outer, p.roofShape);
  return {
    id: 'template',
    name: round ? 'Round tower' : 'Simple house',
    outer,
    holes: [],
    minHeight: 0,
    eaveHeight: p.wallHeight,
    roofHeight,
    roofShape: p.roofShape,
    roofOrientation: 'along',
    guessed: { height: false, roofShape: false, roofHeight: false },
  };
}

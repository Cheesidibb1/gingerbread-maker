import type * as THREE from 'three';
import type { Vec2 } from './polygon';

export const ROOF_SHAPES = ['flat', 'gabled', 'hipped', 'pyramidal', 'skillion', 'round', 'dome', 'cone'] as const;
export type RoofShape = (typeof ROOF_SHAPES)[number];

/**
 * One extrudable building volume (an OSM building outline or building:part,
 * or a hand-made template). Coordinates in meters, x = east, y = north.
 */
export interface BuildingSpec {
  id: string;
  name?: string;
  /** Outer ring, counter-clockwise, no closing duplicate. */
  outer: Vec2[];
  /** Inner rings (courtyards), clockwise. */
  holes: Vec2[][];
  /** Height of the bottom of this volume above ground (m). */
  minHeight: number;
  /** Height of the top of the walls / eaves above ground (m). */
  eaveHeight: number;
  /** Rise of the roof above the eaves (m). 0 for flat. */
  roofHeight: number;
  roofShape: RoofShape;
  /** Ridge runs along the long side ('along') or the short side ('across'). */
  roofOrientation: 'along' | 'across';
  /** For skillion roofs: compass direction (deg) the slope faces downhill. */
  roofDirection?: number;
  /** Which values were guessed instead of read from data (shown in the UI). */
  guessed: { height: boolean; roofShape: boolean; roofHeight: boolean };
  tags?: Record<string, string>;
}

/**
 * The model the rest of the app works with. Geometry is in real-world meters,
 * three.js Y-up, centered on the origin in X/Z, sitting on y = 0.
 */
export interface SourceModel {
  kind: 'osm' | 'mesh' | 'template';
  name: string;
  geometry: THREE.BufferGeometry;
  /** Present when the model was built from footprints (OSM/template). */
  buildings?: BuildingSpec[];
  attribution?: string;
}

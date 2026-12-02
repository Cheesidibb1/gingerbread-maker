/**
 * Detail levels. Sizes are in millimeters of *gingerbread* so the result
 * depends on how big the house will be: a feature that's 2 mm after scaling
 * can't be cut from dough, however large it is in real life.
 */
export interface DetailParams {
  level: number;
  label: string;
  /** Features smaller than this (mm of gingerbread) are smoothed away. */
  minFeatureMm: number;
  /** Faces within this angle are treated as one flat piece. */
  planarAngleDeg: number;
  /** Facets across a barrel roof / around curves built from map data. */
  curveSegments: number;
}

export const DETAIL_LEVELS: DetailParams[] = [
  { level: 1, label: 'Simple', minFeatureMm: 15, planarAngleDeg: 12, curveSegments: 6 },
  { level: 2, label: 'Basic', minFeatureMm: 10, planarAngleDeg: 8, curveSegments: 9 },
  { level: 3, label: 'Medium', minFeatureMm: 6, planarAngleDeg: 5, curveSegments: 12 },
  { level: 4, label: 'Detailed', minFeatureMm: 3, planarAngleDeg: 3, curveSegments: 18 },
  { level: 5, label: 'Very detailed', minFeatureMm: 1.5, planarAngleDeg: 2, curveSegments: 24 },
];

export const detailParams = (level: number): DetailParams =>
  DETAIL_LEVELS[Math.min(DETAIL_LEVELS.length, Math.max(1, Math.round(level))) - 1];

/** Convert a gingerbread length (mm) to real-world meters at a scale (cm per m). */
export const gbMmToRealM = (mm: number, cmPerM: number) => (cmPerM > 0 ? mm / 10 / cmPerM : 0);

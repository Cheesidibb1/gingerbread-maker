export type LenUnit = 'cm' | 'in';
export const CM_PER_IN = 2.54;

export const toCm = (v: number, unit: LenUnit) => (unit === 'in' ? v * CM_PER_IN : v);
export const fromCm = (cm: number, unit: LenUnit) => (unit === 'in' ? cm / CM_PER_IN : cm);

export function formatLen(cm: number, unit: LenUnit, digits = 1): string {
  const v = fromCm(cm, unit);
  return unit === 'in' ? `${v.toFixed(digits + 1)} in` : `${v.toFixed(digits)} cm`;
}

export function formatMeters(m: number): string {
  return m >= 10 ? `${m.toFixed(1)} m` : `${m.toFixed(2)} m`;
}

export interface Dimensions { width: number; depth: number; height: number }

export interface ScaleSettings {
  /** What the user fixes: footprint's longest side, total height, or a 1:N ratio. */
  mode: 'longest' | 'height' | 'ratio';
  /** Target length in `unit` (longest/height modes) or N (ratio mode). */
  value: number;
  unit: LenUnit;
}

export const DEFAULT_SCALE: ScaleSettings = { mode: 'longest', value: 25, unit: 'cm' };

/** Centimeters of gingerbread per real-world meter. */
export function cmPerMeter(real: Dimensions, s: ScaleSettings): number {
  if (!(s.value > 0)) return 0;
  switch (s.mode) {
    case 'ratio':
      return 100 / s.value;
    case 'height':
      return real.height > 0 ? toCm(s.value, s.unit) / real.height : 0;
    case 'longest':
    default: {
      const longest = Math.max(real.width, real.depth);
      return longest > 0 ? toCm(s.value, s.unit) / longest : 0;
    }
  }
}

export function scaledDimensions(real: Dimensions, factor: number): Dimensions {
  return { width: real.width * factor, depth: real.depth * factor, height: real.height * factor };
}

/** Practical warnings about building the scaled house out of gingerbread. */
export function scaleWarnings(d: Dimensions): string[] {
  const w: string[] = [];
  const longest = Math.max(d.width, d.depth);
  if (longest < 8) w.push('Very small: walls this size are hard to cut and decorate. Try at least 12 cm (5 in).');
  if (longest > 60) w.push('Larger than most ovens and baking sheets (about 40 × 30 cm). Pieces will need to be split.');
  if (d.height > 45) w.push('Taller than ~45 cm: gingerbread walls this tall usually need internal supports.');
  return w;
}

/** Ratio as a friendly "1:N" string. */
export function ratioLabel(factorCmPerM: number): string {
  if (!(factorCmPerM > 0)) return '—';
  const n = 100 / factorCmPerM;
  return `1:${n >= 100 ? Math.round(n) : n.toFixed(1)}`;
}

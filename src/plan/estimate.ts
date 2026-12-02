import type { Analysis } from '../analysis/pieces';

export interface Ingredient {
  name: string;
  /** Metric amount for the scaled recipe. */
  metric: string;
  /** US kitchen measure for the scaled recipe. */
  us: string;
}

export interface Estimate {
  /** Area of all cut pieces, cm². */
  doughAreaCm2: number;
  /** Raw dough needed including scraps, grams. */
  doughGrams: number;
  /** Batches of the construction gingerbread recipe below. */
  doughBatches: number;
  dough: Ingredient[];
  /** Total length of all joints, cm. */
  seamCm: number;
  icingMl: number;
  icingBatches: number;
  icing: Ingredient[];
  bakeMinutes: [number, number];
  bakeTempC: number;
  bakeTempF: number;
}

/** Raw gingerbread dough is about 1.3 g/cm³; allow ~20% for scraps and test pieces. */
const DOUGH_DENSITY = 1.3;
const WASTE = 1.2;
/** One batch of the recipe below makes about 1.45 kg of dough. */
const BATCH_GRAMS = 1450;
/** One batch of royal icing is about 400 mL. */
const ICING_BATCH_ML = 400;

interface Base { name: string; g?: number; ml?: number; us: number; usUnit: 'cup' | 'tsp' | 'tbsp' | 'whole'; note?: string }

const DOUGH_RECIPE: Base[] = [
  { name: 'All-purpose flour', g: 625, us: 5, usUnit: 'cup' },
  { name: 'Ground ginger', g: 4, us: 2, usUnit: 'tsp' },
  { name: 'Ground cinnamon', g: 5, us: 2, usUnit: 'tsp' },
  { name: 'Ground cloves', g: 2, us: 1, usUnit: 'tsp' },
  { name: 'Salt', g: 3, us: 0.5, usUnit: 'tsp' },
  { name: 'Butter or vegetable shortening', g: 225, us: 1, usUnit: 'cup' },
  { name: 'Dark brown sugar (packed)', g: 200, us: 1, usUnit: 'cup' },
  { name: 'Molasses', g: 340, us: 1, usUnit: 'cup' },
  { name: 'Water', ml: 60, us: 0.25, usUnit: 'cup' },
];

const ICING_RECIPE: Base[] = [
  { name: 'Powdered (icing) sugar', g: 450, us: 4, usUnit: 'cup' },
  { name: 'Egg whites (or 3 tbsp meringue powder + 6 tbsp water)', us: 3, usUnit: 'whole' },
  { name: 'Cream of tartar', g: 1.5, us: 0.5, usUnit: 'tsp' },
];

/** 1.5 → "1½", 0.25 → "¼". */
export function fraction(x: number): string {
  const whole = Math.floor(x + 1e-9);
  const rest = x - whole;
  const fracs: [number, string][] = [[0, ''], [0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾'], [1, '']];
  let best = fracs[0];
  for (const f of fracs) if (Math.abs(rest - f[0]) < Math.abs(rest - best[0])) best = f;
  const w = best[0] === 1 ? whole + 1 : whole;
  if (!w && !best[1]) return '0';
  return `${w || ''}${best[1]}`;
}

function usAmount(amount: number, unit: Base['usUnit']): string {
  if (unit === 'whole') return fraction(Math.ceil(amount * 2) / 2);
  if (unit === 'tsp' && amount >= 3) return usAmount(amount / 3, 'tbsp');
  if (unit === 'cup' && amount < 0.25) return usAmount(amount * 16, 'tbsp');
  const f = fraction(amount);
  const plural = unit === 'cup' && amount > 1 ? 'cups' : unit;
  return `${f} ${plural}`;
}

function metricAmount(b: Base, k: number): string {
  if (b.ml !== undefined) return `${Math.round(b.ml * k)} mL`;
  if (b.g === undefined) return '';
  const g = b.g * k;
  return g < 10 ? `${+g.toFixed(1)} g` : `${Math.round(g)} g`;
}

function scale(recipe: Base[], k: number): Ingredient[] {
  return recipe.map((b) => ({ name: b.name, metric: metricAmount(b, k), us: usAmount(b.us * k, b.usUnit) }));
}

const halfUp = (x: number) => Math.max(0.5, Math.ceil(x * 2 - 1e-9) / 2);

export function estimate(a: Analysis): Estimate {
  const bake = a.pieces.filter((p) => p.role !== 'decoration');
  const doughAreaCm2 = bake.reduce((s, p) => s + p.cut.areaCm2, 0);
  const t = a.thicknessCm;
  const doughGrams = doughAreaCm2 * t * DOUGH_DENSITY * WASTE;
  const doughBatches = halfUp(doughGrams / BATCH_GRAMS);
  const seamCm = a.joints.reduce((s, j) => s + j.lengthCm, 0);
  // A 5 mm bead of glue on each seam, plus about as much again for decorating.
  const icingMl = seamCm * 0.25 * 2 + doughAreaCm2 * 0.02;
  const icingBatches = halfUp(icingMl / ICING_BATCH_ML);
  const mm = t * 10;
  const lo = Math.round(4 + 1.5 * mm);
  return {
    doughAreaCm2,
    doughGrams,
    doughBatches,
    dough: scale(DOUGH_RECIPE, doughBatches),
    seamCm,
    icingMl,
    icingBatches,
    icing: scale(ICING_RECIPE, icingBatches),
    bakeMinutes: [lo, lo + 4],
    bakeTempC: 175,
    bakeTempF: 350,
  };
}

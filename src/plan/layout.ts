export interface PackItem {
  id: number;
  w: number;
  h: number;
  /** May be turned 90°. */
  canRotate: boolean;
}

export interface Placement {
  id: number;
  bin: number;
  x: number;
  y: number;
  /** Turned 90° (width and height swapped). */
  rotated: boolean;
  w: number;
  h: number;
}

export interface PackResult {
  placed: Placement[];
  bins: number;
  /** Items that don't fit an empty bin either way round. */
  oversize: number[];
  /** Height used in each bin. */
  usedHeight: number[];
}

interface Shelf { y: number; h: number; x: number }

/**
 * Simple shelf packing (tallest first, first fit). Good enough for laying
 * out a few dozen templates on paper or pieces on baking sheets.
 */
export function packShelves(items: PackItem[], binW: number, binH: number, gap = 0): PackResult {
  const fitsEmpty = (w: number, h: number) => w <= binW + 1e-9 && h <= binH + 1e-9;
  const oversize: number[] = [];
  const prepared: { id: number; w: number; h: number; rotated: boolean }[] = [];
  for (const it of items) {
    const asIs = fitsEmpty(it.w, it.h);
    const turned = it.canRotate && fitsEmpty(it.h, it.w);
    if (!asIs && !turned) {
      oversize.push(it.id);
      continue;
    }
    // Prefer lying flat (short side as height) to make low shelves.
    const rotate = turned && (!asIs || (it.h > it.w && it.h <= binW));
    prepared.push({ id: it.id, w: rotate ? it.h : it.w, h: rotate ? it.w : it.h, rotated: rotate });
  }
  prepared.sort((a, b) => b.h - a.h || b.w - a.w);

  const bins: Shelf[][] = [];
  const placed: Placement[] = [];
  for (const it of prepared) {
    let done = false;
    for (let b = 0; b < bins.length && !done; b++) {
      const shelves = bins[b];
      for (const s of shelves) {
        if (s.x + it.w <= binW + 1e-9 && it.h <= s.h + 1e-9) {
          placed.push({ id: it.id, bin: b, x: s.x, y: s.y, rotated: it.rotated, w: it.w, h: it.h });
          s.x += it.w + gap;
          done = true;
          break;
        }
      }
      if (done) break;
      const last = shelves[shelves.length - 1];
      const y = last ? last.y + last.h + gap : 0;
      if (y + it.h <= binH + 1e-9) {
        shelves.push({ y, h: it.h, x: it.w + gap });
        placed.push({ id: it.id, bin: b, x: 0, y, rotated: it.rotated, w: it.w, h: it.h });
        done = true;
      }
    }
    if (!done) {
      bins.push([{ y: 0, h: it.h, x: it.w + gap }]);
      placed.push({ id: it.id, bin: bins.length - 1, x: 0, y: 0, rotated: it.rotated, w: it.w, h: it.h });
    }
  }
  const usedHeight = bins.map((shelves) => {
    const last = shelves[shelves.length - 1];
    return last ? last.y + last.h : 0;
  });
  return { placed, bins: bins.length, oversize, usedHeight };
}

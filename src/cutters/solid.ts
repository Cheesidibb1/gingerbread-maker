import { ShapeUtils, Vector2 } from 'three';
import { signedArea, type Vec2 } from '../model/polygon';
import type { TracedRing } from './offset';

/**
 * A triangle soup for one printable object (millimeters, Z up). Every part
 * added is a closed shell with outward-facing triangles; parts may overlap
 * (slicers merge overlapping shells of one object).
 */
export class Solid {
  readonly data: number[] = [];

  tri(a: number[], b: number[], c: number[]) {
    this.data.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  }

  /**
   * Vertical wall along a closed ring from z0 to z1. The ring must run with
   * the solid on its left (outer boundaries counter-clockwise, inner ones clockwise).
   */
  wall(ring: Vec2[], z0: number, z1: number) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      this.tri([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1]);
      this.tri([a[0], a[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]);
    }
  }

  /** Flat face at height z covering `outer` minus `holes`, facing up or down. */
  cap(outer: Vec2[], holes: Vec2[][], z: number, up: boolean) {
    const pts = [outer, ...holes].flat();
    const faces = ShapeUtils.triangulateShape(
      outer.map(([x, y]) => new Vector2(x, y)),
      holes.map((h) => h.map(([x, y]) => new Vector2(x, y))),
    );
    for (const [i, j, k] of faces) {
      const a = pts[i], b = pts[j], c = pts[k];
      const ccw = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;
      if (ccw === up) this.tri([a[0], a[1], z], [b[0], b[1], z], [c[0], c[1], z]);
      else this.tri([a[0], a[1], z], [c[0], c[1], z], [b[0], b[1], z]);
    }
  }

  /**
   * The flat band between two rings offset from the same outline (either
   * order), at height z. The rings are zipped together by their position
   * along that outline, so every corner lines up with the wall next to it.
   */
  stitch(a: TracedRing, b: TracedRing, z: number, up: boolean) {
    const [O, I] = Math.abs(signedArea(a.pts)) >= Math.abs(signedArea(b.pts)) ? [a, b] : [b, a];
    const m = O.pts.length, n = I.pts.length, N = O.n;
    const oAt = (i: number) => (i < m ? O.at[i] : O.at[i - m] + N);
    const iAt = (j: number) => (j < n ? I.at[j] : I.at[j - n] + N);
    const o = (i: number) => O.pts[i % m], q = (j: number) => I.pts[j % n];
    const face = (p1: Vec2, p2: Vec2, p3: Vec2) => {
      const A = [p1[0], p1[1], z], B = [p2[0], p2[1], z], C = [p3[0], p3[1], z];
      if (up) this.tri(A, B, C);
      else this.tri(A, C, B);
    };
    let i = 0, j = 0;
    while (i < m || j < n) {
      if (j >= n || (i < m && oAt(i + 1) <= iAt(j + 1))) {
        face(o(i), o(i + 1), q(j));
        i++;
      } else {
        face(o(i), q(j + 1), q(j));
        j++;
      }
    }
  }

  /** A straight prism (e.g. a handle bar) from z0 to z1. */
  prism(poly: Vec2[], z0: number, z1: number) {
    const ring = ccw(poly);
    this.wall(ring, z0, z1);
    this.cap(ring, [], z0, false);
    this.cap(ring, [], z1, true);
  }

  toArray(): Float32Array {
    return new Float32Array(this.data);
  }
}

export const ccw = (r: Vec2[]) => (signedArea(r) >= 0 ? r : r.slice().reverse());
export const cw = (r: Vec2[]) => (signedArea(r) <= 0 ? r : r.slice().reverse());

/** Enclosed volume of a closed triangle soup (mm³ for mm input). */
export function meshVolume(t: ArrayLike<number>): number {
  let v = 0;
  for (let i = 0; i + 8 < t.length; i += 9) {
    const ax = t[i], ay = t[i + 1], az = t[i + 2];
    const bx = t[i + 3], by = t[i + 4], bz = t[i + 5];
    const cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

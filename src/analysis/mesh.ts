/**
 * Indexed triangle mesh with adjacency, built from a non-indexed position
 * buffer. All math here is plain arrays (no three.js) so it's easy to test.
 */
export type V3 = [number, number, number];

export interface Mesh {
  /** Welded vertex positions, xyz. */
  verts: Float64Array;
  /** Vertex indices, 3 per triangle. */
  tris: Uint32Array;
  /** Unit normal per triangle. */
  normals: Float64Array;
  areas: Float64Array;
  centroids: Float64Array;
  /** For each triangle, the neighboring triangles across each of its 3 edges (-1 = none). */
  adj: Int32Array;
  triCount: number;
}

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: V3): V3 => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

export const vert = (m: Mesh, i: number): V3 => [m.verts[i * 3], m.verts[i * 3 + 1], m.verts[i * 3 + 2]];
export const triNormal = (m: Mesh, t: number): V3 => [m.normals[t * 3], m.normals[t * 3 + 1], m.normals[t * 3 + 2]];
export const triCentroid = (m: Mesh, t: number): V3 => [m.centroids[t * 3], m.centroids[t * 3 + 1], m.centroids[t * 3 + 2]];
export const triVerts = (m: Mesh, t: number): [number, number, number] => [m.tris[t * 3], m.tris[t * 3 + 1], m.tris[t * 3 + 2]];

/** Weld duplicate vertices (within `tol`) and compute normals and adjacency. */
export function buildMesh(positions: ArrayLike<number>, tol = 1e-5): Mesh {
  const ids = new Map<string, number>();
  const verts: number[] = [];
  const q = (v: number) => Math.round(v / tol);
  const idOf = (x: number, y: number, z: number) => {
    const k = `${q(x)},${q(y)},${q(z)}`;
    let id = ids.get(k);
    if (id === undefined) {
      id = verts.length / 3;
      ids.set(k, id);
      verts.push(x, y, z);
    }
    return id;
  };
  const tris: number[] = [];
  const normals: number[] = [];
  const areas: number[] = [];
  const centroids: number[] = [];
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const a = idOf(positions[i], positions[i + 1], positions[i + 2]);
    const b = idOf(positions[i + 3], positions[i + 4], positions[i + 5]);
    const c = idOf(positions[i + 6], positions[i + 7], positions[i + 8]);
    if (a === b || b === c || a === c) continue;
    const pa: V3 = [verts[a * 3], verts[a * 3 + 1], verts[a * 3 + 2]];
    const pb: V3 = [verts[b * 3], verts[b * 3 + 1], verts[b * 3 + 2]];
    const pc: V3 = [verts[c * 3], verts[c * 3 + 1], verts[c * 3 + 2]];
    const n = cross(sub(pb, pa), sub(pc, pa));
    const area = len(n) / 2;
    if (area < 1e-12) continue;
    tris.push(a, b, c);
    normals.push(...norm(n));
    areas.push(area);
    centroids.push((pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3, (pa[2] + pb[2] + pc[2]) / 3);
  }
  const triCount = tris.length / 3;
  const adj = new Int32Array(triCount * 3).fill(-1);
  const edges = new Map<string, number[]>();
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const u = tris[t * 3 + k];
      const v = tris[t * 3 + ((k + 1) % 3)];
      const key = u < v ? `${u},${v}` : `${v},${u}`;
      const list = edges.get(key);
      if (list) list.push(t * 3 + k);
      else edges.set(key, [t * 3 + k]);
    }
  }
  for (const list of edges.values()) {
    // Only link manifold pairs; non-manifold edges act as borders.
    if (list.length !== 2) continue;
    const [e0, e1] = list;
    adj[e0] = Math.floor(e1 / 3);
    adj[e1] = Math.floor(e0 / 3);
  }
  return {
    verts: Float64Array.from(verts),
    tris: Uint32Array.from(tris),
    normals: Float64Array.from(normals),
    areas: Float64Array.from(areas),
    centroids: Float64Array.from(centroids),
    adj,
    triCount,
  };
}

/** Eigen-decomposition of a symmetric 3×3 matrix (Jacobi). Values ascending. */
export function symEigen3(m: number[][]): { values: number[]; vectors: V3[] } {
  const a = m.map((r) => r.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-15) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return {
    values: order.map((i) => a[i][i]),
    vectors: order.map((i) => [v[0][i], v[1][i], v[2][i]] as V3),
  };
}

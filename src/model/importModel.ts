import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SourceModel } from './types';

export const MODEL_UNITS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 } as const;
export type ModelUnit = keyof typeof MODEL_UNITS;
export const SUPPORTED_EXTENSIONS = ['.glb', '.gltf', '.obj', '.stl'];

export interface ImportOptions {
  unit: ModelUnit;
  /** Most CAD / 3D-print files are Z-up; glTF is always Y-up. */
  zUp: boolean;
}

async function loadObject(file: File): Promise<THREE.Object3D> {
  const ext = file.name.toLowerCase().slice(file.name.lastIndexOf('.'));
  const buf = await file.arrayBuffer();
  switch (ext) {
    case '.glb':
    case '.gltf': {
      const gltf = await new GLTFLoader().parseAsync(ext === '.gltf' ? new TextDecoder().decode(buf) : buf, '');
      return gltf.scene;
    }
    case '.obj':
      return new OBJLoader().parse(new TextDecoder().decode(buf));
    case '.stl':
      return new THREE.Mesh(new STLLoader().parse(buf));
    default:
      throw new Error(`Unsupported file type "${ext}". Use ${SUPPORTED_EXTENSIONS.join(', ')}.`);
  }
}

/** Merge every mesh into one position-only, non-indexed geometry in world space. */
export function flattenObject(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes.position) return;
    let g = new THREE.BufferGeometry();
    g.setAttribute('position', mesh.geometry.attributes.position.clone());
    if (mesh.geometry.index) g.setIndex(mesh.geometry.index.clone());
    g = g.index ? g.toNonIndexed() : g;
    g.applyMatrix4(mesh.matrixWorld);
    parts.push(g);
  });
  if (!parts.length) throw new Error('No meshes found in this file.');
  const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (!merged) throw new Error('Could not merge the meshes in this file.');
  return merged;
}

/** Convert to meters, Y-up, centered in X/Z and resting on y = 0. */
export function normalizeGeometry(g: THREE.BufferGeometry, opts: ImportOptions): THREE.BufferGeometry {
  const out = g.clone();
  if (opts.zUp) out.rotateX(-Math.PI / 2);
  const s = MODEL_UNITS[opts.unit];
  out.scale(s, s, s);
  out.computeBoundingBox();
  const bb = out.boundingBox!;
  out.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
  out.computeVertexNormals();
  out.computeBoundingBox();
  return out;
}

/** Guess sensible import options from the file extension and raw size. */
export function guessImportOptions(file: File, raw: THREE.BufferGeometry): ImportOptions {
  const ext = file.name.toLowerCase();
  const zUp = ext.endsWith('.stl');
  raw.computeBoundingBox();
  const size = raw.boundingBox!.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  // A building is a few to a few hundred meters; huge numbers are probably mm or cm.
  const unit: ModelUnit = maxDim > 2000 ? 'mm' : maxDim > 400 ? 'cm' : 'm';
  return { unit, zUp };
}

export interface LoadedFile { file: File; raw: THREE.BufferGeometry; options: ImportOptions }

export async function loadModelFile(file: File): Promise<LoadedFile> {
  const raw = flattenObject(await loadObject(file));
  return { file, raw, options: guessImportOptions(file, raw) };
}

export function sourceFromFile(loaded: LoadedFile, opts: ImportOptions = loaded.options): SourceModel {
  return {
    kind: 'mesh',
    name: loaded.file.name.replace(/\.[^.]+$/, ''),
    geometry: normalizeGeometry(loaded.raw, opts),
  };
}

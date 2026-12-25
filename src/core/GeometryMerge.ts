import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface StaticGeomPart {
  geometry: THREE.BufferGeometry;
  matrix?: THREE.Matrix4;
}

/**
 * Normalizes and merges an array of static BufferGeometries (with optional baked local transforms)
 * into a single non-indexed BufferGeometry so multi-part landmarks render in 1 draw call per material.
 * Disposes all intermediate cloned geometries.
 */
export function mergeStaticGeometries(parts: StaticGeomPart[]): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];

  for (let i = 0; i < parts.length; i++) {
    const { geometry, matrix } = parts[i];
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    if (matrix) {
      g.applyMatrix4(matrix);
    }
    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }
    // Strip any extra attributes not shared across primitives (keep position, normal, uv)
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv') {
        g.deleteAttribute(key);
      }
    }
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    prepared.push(g);
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) {
    prepared[i].dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge static geometries');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Freezes a static Object3D's local transform so Three.js skips recomputing its matrix every frame.
 */
export function freezeStaticObject(obj: THREE.Object3D): void {
  obj.updateMatrix();
  obj.matrixAutoUpdate = false;
}

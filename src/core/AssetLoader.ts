import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

export interface SubMeshPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

/**
 * Shared GLTF/DRACO asset loader for Windcrest.
 * Resolves paths via `import.meta.env.BASE_URL` so GitHub Pages subpath hosting never 404s.
 */
class AssetLoader {
  private readonly gltfLoader: GLTFLoader;

  constructor() {
    this.gltfLoader = new GLTFLoader();
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    this.gltfLoader.setDRACOLoader(dracoLoader);
  }

  public resolveModelUrl(filename: string): string {
    const base = import.meta.env.BASE_URL || './';
    const normalized = base.endsWith('/') ? base : `${base}/`;
    return `${normalized}models/${filename}`;
  }

  public loadGLB(filename: string): Promise<GLTF> {
    return new Promise((resolve, reject) => {
      this.gltfLoader.load(
        this.resolveModelUrl(filename),
        (gltf) => resolve(gltf),
        undefined,
        (err) => reject(err)
      );
    });
  }
}

export const assetLoader = new AssetLoader();

/**
 * Extracts baked static submeshes from a loaded GLTF scene, normalizes feet to y = 0,
 * scales to `targetHeight`, and converts blended foliage textures to crisp alpha-cutout
 * so instanced trees/bushes depth-sort cleanly with zero floating transparency artifacts.
 */
export function extractInstancedParts(
  gltf: GLTF,
  targetHeight: number,
  options?: { isFoliage?: boolean; tintHex?: number; emissiveFire?: boolean }
): SubMeshPart[] {
  gltf.scene.updateMatrixWorld(true);

  const bbox = new THREE.Box3().setFromObject(gltf.scene);
  const size = new THREE.Vector3();
  bbox.getSize(size);
  const scaleFactor = size.y > 0.001 ? targetHeight / size.y : 1;
  const minY = bbox.min.y;
  const centerX = (bbox.min.x + bbox.max.x) * 0.5;
  const centerZ = (bbox.min.z + bbox.max.z) * 0.5;

  const normalizeMatrix = new THREE.Matrix4()
    .makeScale(scaleFactor, scaleFactor, scaleFactor)
    .multiply(new THREE.Matrix4().makeTranslation(-centerX, -minY, -centerZ));

  const parts: SubMeshPart[] = [];

  gltf.scene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const geom = mesh.geometry.clone();
    geom.applyMatrix4(mesh.matrixWorld);
    geom.applyMatrix4(normalizeMatrix);

    const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const mat = srcMat.clone();

    if (mat instanceof THREE.MeshStandardMaterial) {
      const matName = (mat.name || '').toLowerCase();
      const isLeaf =
        options?.isFoliage ||
        matName.includes('leaf') ||
        matName.includes('leaves') ||
        matName.includes('foliage') ||
        mat.transparent;

      if (isLeaf && mat.map) {
        mat.transparent = false;
        mat.alphaTest = 0.42;
        mat.side = THREE.DoubleSide;
        mat.depthWrite = true;
        mat.roughness = 0.85;
      } else {
        mat.roughness = Math.max(mat.roughness, 0.85);
      }

      if (options?.tintHex !== undefined) {
        mat.color.setHex(options.tintHex);
      }

      if (options?.emissiveFire && (matName.includes('fire') || matName.includes('flame') || matName.includes('ember'))) {
        mat.color.setHex(0xff9b38);
        mat.emissive.setHex(0xff6a1a);
        mat.emissiveIntensity = 2.1;
        mat.roughness = 0.35;
      }

      mat.metalness = 0.0;
      mat.needsUpdate = true;
    }

    parts.push({ geometry: geom, material: mat });
  });

  return parts;
}

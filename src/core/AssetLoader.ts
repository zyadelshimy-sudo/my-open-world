import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { buildDetailGeometryForSkeleton, type SkinnedDetailPart } from '../player/CharacterDetails';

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

  public async loadExtraAnimationClips(filename: string): Promise<THREE.AnimationClip[]> {
    try {
      const res = await fetch(this.resolveModelUrl(filename));
      if (!res.ok) return [];
      const data = (await res.json()) as {
        clips?: Array<{
          name: string;
          duration: number;
          times: number[];
          tracks: Array<{ name: string; type: 'vec3' | 'quat'; values: number[] }>;
        }>;
      };
      if (!Array.isArray(data.clips)) return [];
      const clips: THREE.AnimationClip[] = [];
      for (let i = 0; i < data.clips.length; i++) {
        const c = data.clips[i];
        const tracks: THREE.KeyframeTrack[] = [];
        for (let t = 0; t < c.tracks.length; t++) {
          const tr = c.tracks[t];
          if (tr.type === 'vec3') {
            tracks.push(new THREE.VectorKeyframeTrack(tr.name, c.times, tr.values));
          } else {
            tracks.push(new THREE.QuaternionKeyframeTrack(tr.name, c.times, tr.values));
          }
        }
        clips.push(new THREE.AnimationClip(c.name, c.duration, tracks));
      }
      return clips;
    } catch {
      return [];
    }
  }
}

export const assetLoader = new AssetLoader();

/**
 * Extracts baked static submeshes from a loaded GLTF scene, normalizes feet to y = 0,
 * scales to `targetHeight`, converts blended foliage textures to crisp alpha-cutout,
 * and merges untextured opaque submeshes into a single vertex-colored draw call.
 */
export function extractInstancedParts(
  gltf: GLTF,
  targetHeight: number,
  options?: {
    isFoliage?: boolean;
    tintHex?: number;
    emissiveFire?: boolean;
    doubleSide?: boolean;
    liftDarkColors?: boolean;
  }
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

  const standaloneParts: SubMeshPart[] = [];
  const untexturedRaw: Array<{ geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }> = [];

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

      const isFire =
        Boolean(options?.emissiveFire) &&
        (matName.includes('fire') || matName.includes('flame') || matName.includes('ember'));

      if (isLeaf && mat.map) {
        mat.transparent = false;
        mat.alphaTest = 0.42;
        mat.side = THREE.DoubleSide;
        mat.depthWrite = true;
        mat.roughness = 0.85;
      } else {
        mat.roughness = Math.max(mat.roughness, 0.85);
      }

      if (options?.doubleSide) {
        mat.side = THREE.DoubleSide;
      }

      if (options?.tintHex !== undefined) {
        mat.color.setHex(options.tintHex);
      }

      if (options?.liftDarkColors && !mat.map) {
        const lum = mat.color.r * 0.299 + mat.color.g * 0.587 + mat.color.b * 0.114;
        if (lum < 0.22) {
          mat.color.setHex(0x8a6a4a);
        }
      }

      if (isFire) {
        mat.color.setHex(0xff9b38);
        mat.emissive.setHex(0xff6a1a);
        mat.emissiveIntensity = 2.1;
        mat.roughness = 0.35;
      }

      mat.metalness = 0.0;
      mat.needsUpdate = true;

      if (!mat.map && !mat.transparent && !isFire) {
        untexturedRaw.push({ geometry: geom, material: mat });
        return;
      }
    }

    standaloneParts.push({ geometry: geom, material: mat });
  });

  if (untexturedRaw.length === 1) {
    standaloneParts.push(untexturedRaw[0]);
  } else if (untexturedRaw.length > 1) {
    const prepared: THREE.BufferGeometry[] = [];
    for (let i = 0; i < untexturedRaw.length; i++) {
      const entry = untexturedRaw[i];
      const g = entry.geometry.index ? entry.geometry.toNonIndexed() : entry.geometry.clone();
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const key of Object.keys(g.attributes)) {
        if (key !== 'position' && key !== 'normal') {
          g.deleteAttribute(key);
        }
      }
      const vertCount = g.attributes.position.count;
      const colors = new Float32Array(vertCount * 3);
      const c = entry.material.color;
      for (let v = 0; v < vertCount; v++) {
        colors[v * 3] = c.r;
        colors[v * 3 + 1] = c.g;
        colors[v * 3 + 2] = c.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      prepared.push(g);
      entry.geometry.dispose();
      entry.material.dispose();
    }

    const mergedGeom = mergeGeometries(prepared, false);
    for (let i = 0; i < prepared.length; i++) prepared[i].dispose();

    if (mergedGeom) {
      mergedGeom.computeBoundingSphere();
      const mergedMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.0,
        side: options?.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      });
      standaloneParts.push({ geometry: mergedGeom, material: mergedMat });
    }
  }

  return standaloneParts;
}

const SHARED_SKINNED_MATS = new Map<number, THREE.MeshStandardMaterial>();

/**
 * Collapses all untextured solid-color `SkinnedMesh` submeshes sharing the exact same skeleton
 * (such as Quaternius `adventurer.glb`'s 17 primitives) into 1 single vertex-colored `SkinnedMesh`
 * while preserving the complete bone hierarchy, skeletal animations, and custom NPC tinting.
 */
export function mergeUntexturedSkinnedMeshes(
  root: THREE.Object3D,
  options: {
    castShadow: boolean;
    receiveShadow: boolean;
    frustumCulled: boolean;
    rimStrength?: number;
    tintColor?: (matName: string, color: THREE.Color) => void;
    enhanceVertexColor?: (
      matName: string,
      x: number,
      y: number,
      z: number,
      color: THREE.Color,
      boneName: string,
      meshName: string
    ) => void;
    extraSkinnedParts?: SkinnedDetailPart[];
  }
): THREE.SkinnedMesh | null {
  const candidates: THREE.SkinnedMesh[] = [];
  let expectedBoneCount = -1;
  let allCompatible = true;

  root.traverse((obj) => {
    if (!(obj as THREE.SkinnedMesh).isSkinnedMesh) return;
    const sm = obj as THREE.SkinnedMesh;
    const mat = Array.isArray(sm.material) ? sm.material[0] : sm.material;
    if (!(mat instanceof THREE.MeshStandardMaterial) || mat.map || mat.transparent) {
      allCompatible = false;
      return;
    }
    if (!sm.skeleton || sm.skeleton.bones.length === 0) {
      allCompatible = false;
      return;
    }
    if (expectedBoneCount < 0) {
      expectedBoneCount = sm.skeleton.bones.length;
    } else if (sm.skeleton.bones.length !== expectedBoneCount) {
      allCompatible = false;
      return;
    }
    candidates.push(sm);
  });

  if (!allCompatible || candidates.length < 2) return null;

  const first = candidates[0];
  const hostParent = first.parent;
  if (!hostParent) return null;

  const prepared: THREE.BufferGeometry[] = [];
  const tmpColor = new THREE.Color();

  for (let i = 0; i < candidates.length; i++) {
    const sm = candidates[i];
    const mat = (Array.isArray(sm.material) ? sm.material[0] : sm.material) as THREE.MeshStandardMaterial;
    const src = sm.geometry;
    if (!src.attributes.position || !src.attributes.skinIndex || !src.attributes.skinWeight) {
      for (let j = 0; j < prepared.length; j++) prepared[j].dispose();
      return null;
    }

    const g = src.index ? src.toNonIndexed() : src.clone();
    if (!g.attributes.normal) g.computeVertexNormals();

    // Normalize attribute set and typed-array kinds so mergeGeometries succeeds cleanly
    const vertCount = g.attributes.position.count;
    const out = new THREE.BufferGeometry();

    const posAttr = g.attributes.position;
    const normAttr = g.attributes.normal;
    const skinIdxAttr = g.attributes.skinIndex;
    const skinWtAttr = g.attributes.skinWeight;

    const posArr = new Float32Array(vertCount * 3);
    const normArr = new Float32Array(vertCount * 3);
    const colArr = new Float32Array(vertCount * 3);
    const idxArr = new Uint16Array(vertCount * 4);
    const wtArr = new Float32Array(vertCount * 4);

    tmpColor.copy(mat.color);
    if (options.tintColor) {
      options.tintColor((mat.name || '').toLowerCase(), tmpColor);
    }

    const matName = (mat.name || '').toLowerCase();
    for (let v = 0; v < vertCount; v++) {
      const p3 = v * 3;
      const vx = posAttr.getX(v);
      const vy = posAttr.getY(v);
      const vz = posAttr.getZ(v);
      posArr[p3] = vx;
      posArr[p3 + 1] = vy;
      posArr[p3 + 2] = vz;

      normArr[p3] = normAttr.getX(v);
      normArr[p3 + 1] = normAttr.getY(v);
      normArr[p3 + 2] = normAttr.getZ(v);

      if (options.enhanceVertexColor) {
        const prevR = tmpColor.r;
        const prevG = tmpColor.g;
        const prevB = tmpColor.b;
        // Dominant bone of this vertex (lets callers recolor sleeves vs legwear vs hands)
        let domIdx = skinIdxAttr.getX(v);
        let domW = skinWtAttr.getX(v);
        for (let k = 1; k < 4; k++) {
          const w = k === 1 ? skinWtAttr.getY(v) : k === 2 ? skinWtAttr.getZ(v) : skinWtAttr.getW(v);
          if (w > domW) {
            domW = w;
            domIdx = k === 1 ? skinIdxAttr.getY(v) : k === 2 ? skinIdxAttr.getZ(v) : skinIdxAttr.getW(v);
          }
        }
        const domBone = sm.skeleton.bones[domIdx];
        options.enhanceVertexColor(
          matName,
          vx * 100,
          vz * 100,
          -vy * 100,
          tmpColor,
          domBone ? domBone.name.replace(/\./g, '') : '',
          sm.name || ''
        );
        colArr[p3] = tmpColor.r;
        colArr[p3 + 1] = tmpColor.g;
        colArr[p3 + 2] = tmpColor.b;
        tmpColor.setRGB(prevR, prevG, prevB);
      } else {
        colArr[p3] = tmpColor.r;
        colArr[p3 + 1] = tmpColor.g;
        colArr[p3 + 2] = tmpColor.b;
      }

      const p4 = v * 4;
      idxArr[p4] = skinIdxAttr.getX(v);
      idxArr[p4 + 1] = skinIdxAttr.getY(v);
      idxArr[p4 + 2] = skinIdxAttr.getZ(v);
      idxArr[p4 + 3] = skinIdxAttr.getW(v);

      wtArr[p4] = skinWtAttr.getX(v);
      wtArr[p4 + 1] = skinWtAttr.getY(v);
      wtArr[p4 + 2] = skinWtAttr.getZ(v);
      wtArr[p4 + 3] = skinWtAttr.getW(v);
    }

    out.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    out.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    out.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idxArr, 4));
    out.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wtArr, 4));
    prepared.push(out);
    g.dispose();
  }

  if (options.extraSkinnedParts && options.extraSkinnedParts.length > 0) {
    const extraGeom = buildDetailGeometryForSkeleton(options.extraSkinnedParts, first.skeleton, true);
    if (extraGeom) {
      prepared.push(extraGeom);
    }
  }

  const mergedGeom = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
  if (!mergedGeom) return null;

  mergedGeom.computeBoundingBox();
  mergedGeom.computeBoundingSphere();

  // One shared vertex-colored skinned material for the explorer and every NPC (per rim strength)
  const rimKey = options.rimStrength ?? 0.85;
  let sharedMat = SHARED_SKINNED_MATS.get(rimKey);
  if (!sharedMat) {
    sharedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.0,
      envMapIntensity: 0.45,
    });
    applyFresnelRim(sharedMat, rimKey);
    sharedMat.needsUpdate = true;
    SHARED_SKINNED_MATS.set(rimKey, sharedMat);
  }

  const mergedSkinned = new THREE.SkinnedMesh(mergedGeom, sharedMat);
  mergedSkinned.name = 'Adventurer_Merged';
  mergedSkinned.position.copy(first.position);
  mergedSkinned.quaternion.copy(first.quaternion);
  mergedSkinned.scale.copy(first.scale);
  mergedSkinned.castShadow = options.castShadow;
  mergedSkinned.receiveShadow = options.receiveShadow;
  mergedSkinned.frustumCulled = options.frustumCulled;
  mergedSkinned.bind(first.skeleton, first.bindMatrix.clone());

  // Remove the 17 original SkinnedMesh primitives & any emptied sibling groups
  const touchedParents = new Set<THREE.Object3D>();
  for (let i = 0; i < candidates.length; i++) {
    const sm = candidates[i];
    if (sm.parent) {
      touchedParents.add(sm.parent);
      sm.parent.remove(sm);
    }
  }
  hostParent.add(mergedSkinned);

  for (const parent of touchedParents) {
    if (parent !== hostParent && parent.children.length === 0 && parent.parent) {
      parent.parent.remove(parent);
    }
  }

  return mergedSkinned;
}

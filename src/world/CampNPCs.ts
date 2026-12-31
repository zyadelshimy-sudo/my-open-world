import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mergeUntexturedSkinnedMeshes, type SubMeshPart } from '../core/AssetLoader';
import { recolorBodyVertex } from '../player/CharacterDetails';
import { buildNpcDetailParts } from '../player/CharacterDetails';
import { freezeStaticObject, mergeStaticGeometries, type StaticGeomPart } from '../core/GeometryMerge';
import { applyFresnelRim } from '../shaders/fresnelRim';
import {
  FROSTPEAK_X,
  FROSTPEAK_Z,
  getTerrainHeight,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
} from './TerrainNoise';

export type NpcId = 'elowen' | 'rowan' | 'sol';
export type MarkerState = 'available' | 'active' | 'ready' | 'done';
export type CampfireId = 'watchtower' | 'coastal' | 'sunstone' | 'frostpeak';

export interface CampNpcInfo {
  id: NpcId;
  name: string;
  role: string;
  position: THREE.Vector3;
  colliderRadius: number;
}

export interface CampfireInfo {
  id: CampfireId;
  name: string;
  position: THREE.Vector3;
  respawnPosition: THREE.Vector3;
}

interface CampPropCollider {
  x: number;
  z: number;
  radius: number;
}

const CAMPFIRE_STORAGE_KEY = 'windcrest_campfires_v1';
const CAMPFIRE_DISCOVER_DIST_SQ = 26 * 26;
const CAMP_SPARK_COUNT = 26;
const FORGE_EMBER_COUNT = 16;
const TOTAL_SPARK_COUNT = CAMP_SPARK_COUNT + FORGE_EMBER_COUNT;

/**
 * Spirals outward from (targetX, targetZ) to find a verified dry-land coordinate
 * where the center and 8 sample points across a `clearanceRadius` are strictly above `minHeight`.
 */
function findDryCampSite(
  targetX: number,
  targetZ: number,
  minHeight = WATER_LEVEL + 2.5,
  clearanceRadius = 4.0
): { x: number; z: number; y: number } {
  const isSiteDry = (cx: number, cz: number): boolean => {
    const centerY = getTerrainHeight(cx, cz);
    if (centerY < minHeight) return false;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const sx = cx + Math.cos(a) * clearanceRadius;
      const sz = cz + Math.sin(a) * clearanceRadius;
      if (getTerrainHeight(sx, sz) < minHeight) return false;
    }
    return true;
  };

  if (isSiteDry(targetX, targetZ)) {
    return { x: targetX, z: targetZ, y: getTerrainHeight(targetX, targetZ) };
  }

  for (let r = 2; r <= 64; r += 2) {
    const samples = Math.max(12, Math.floor(r * 1.5));
    for (let i = 0; i < samples; i++) {
      const a = (i / samples) * Math.PI * 2;
      const cx = targetX + Math.cos(a) * r;
      const cz = targetZ + Math.sin(a) * r;
      if (isSiteDry(cx, cz)) {
        return { x: cx, z: cz, y: getTerrainHeight(cx, cz) };
      }
    }
  }

  // Fallback safely above water if extreme terrain
  return { x: targetX, z: targetZ, y: Math.max(getTerrainHeight(targetX, targetZ), minHeight) };
}

function createMarkerTexture(symbol: string, bg: string, fg: string): THREE.CanvasTexture {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 34, 0, Math.PI * 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(255,250,238,0.9)';
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.font = 'bold 46px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(symbol, size / 2, size / 2 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function buildFallbackNpc(cloakColor: number, tunicColor: number, hairColor: number): THREE.Group {
  const g = new THREE.Group();
  const cloakMat = new THREE.MeshStandardMaterial({ color: cloakColor, roughness: 0.82, flatShading: true });
  const tunicMat = new THREE.MeshStandardMaterial({ color: tunicColor, roughness: 0.8, flatShading: true });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xf0c7a0, roughness: 0.76 });
  const hairMat = new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.88, flatShading: true });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x563925, roughness: 0.9, flatShading: true });
  applyFresnelRim(cloakMat, 1.0);
  applyFresnelRim(tunicMat, 0.95);
  applyFresnelRim(skinMat, 0.85);
  applyFresnelRim(hairMat, 0.9);
  applyFresnelRim(bootMat, 0.8);

  const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.68, 7), bootMat);
  legs.position.y = 0.34;
  legs.castShadow = true;
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.31, 0.72, 7), tunicMat);
  torso.position.y = 0.98;
  torso.castShadow = true;
  const cloak = new THREE.Mesh(
    new THREE.CylinderGeometry(0.25, 0.42, 0.65, 7, 1, false, Math.PI * 0.15, Math.PI * 1.7),
    cloakMat
  );
  cloak.position.y = 1.02;
  cloak.castShadow = true;

  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.21, 1), skinMat);
  head.position.y = 1.56;
  head.castShadow = true;

  const hair = new THREE.Mesh(new THREE.IcosahedronGeometry(0.23, 0), hairMat);
  hair.scale.set(1.02, 0.88, 1.05);
  hair.position.set(0, 1.63, -0.02);

  g.add(legs, torso, cloak, head, hair);
  return g;
}

/**
 * Places three friendly camp NPCs strictly on verified dry land plus 4 restable campfires
 * (Watchtower Base, Coastal Overlook, Sunstone Ruins, Frostpeak Shelter) sharing merged geometry:
 * - Warden Elowen (Watchtower Base Camp)
 * - Scout Rowan (Coastal Overlook Camp)
 * - Archivist Sol (Sunstone Ruins Camp beside a shaded desert awning near the Ancient Sun Arch)
 * Clones the loaded rigged `adventurer.glb` via `SkeletonUtils.clone` with distinct color tints & Idle animation.
 * Grounds every individual camp prop to `getTerrainHeight(x, z)` sunk slightly so corners never float.
 */
const NPC_CULL_DIST_SQ = 70 * 70;
const NPC_MARKER_CULL_DIST_SQ = 48 * 48;
const NPC_HALF_RATE_DIST_SQ = 30 * 30;
const FIRE_CULL_DIST_SQ = 70 * 70;
const CAMP_PROP_CULL_DIST_SQ = 90 * 90;

interface ColoredCampGeomPart {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  colorHex?: number;
}

function mergeColoredCampParts(parts: ColoredCampGeomPart[]): THREE.BufferGeometry | null {
  if (parts.length === 0) return null;
  const prepared: THREE.BufferGeometry[] = [];
  const col = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();

    const posAttr = g.attributes.position;
    const normAttr = g.attributes.normal;
    const existingCol = g.attributes.color;
    const vertCount = posAttr.count;

    const out = new THREE.BufferGeometry();
    const posArr = new Float32Array(vertCount * 3);
    const normArr = new Float32Array(vertCount * 3);
    const colArr = new Float32Array(vertCount * 3);

    if (p.colorHex !== undefined) {
      col.setHex(p.colorHex);
    } else {
      col.setHex(0xffffff);
    }

    for (let v = 0; v < vertCount; v++) {
      const p3 = v * 3;
      posArr[p3] = posAttr.getX(v);
      posArr[p3 + 1] = posAttr.getY(v);
      posArr[p3 + 2] = posAttr.getZ(v);
      normArr[p3] = normAttr.getX(v);
      normArr[p3 + 1] = normAttr.getY(v);
      normArr[p3 + 2] = normAttr.getZ(v);

      if (existingCol && p.colorHex === undefined) {
        colArr[p3] = existingCol.getX(v);
        colArr[p3 + 1] = existingCol.getY(v);
        colArr[p3 + 2] = existingCol.getZ(v);
      } else {
        colArr[p3] = col.r;
        colArr[p3 + 1] = col.g;
        colArr[p3 + 2] = col.b;
      }
    }

    out.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    out.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    prepared.push(out);
    g.dispose();
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
  if (merged) merged.computeBoundingSphere();
  return merged;
}

export class CampNPCs {
  public readonly npcs: CampNpcInfo[] = [];
  public readonly campfires: CampfireInfo[] = [];
  public readonly forgePosition = new THREE.Vector3();
  private readonly scene: THREE.Object3D;
  private readonly discoveredCampfires = new Set<CampfireId>(['watchtower']);
  private readonly propColliders: CampPropCollider[] = [];
  private readonly roots: Record<NpcId, THREE.Group>;
  private readonly fallbacks: Record<NpcId, THREE.Group>;
  private readonly markers: Record<NpcId, THREE.Sprite>;
  private readonly markerEnabled: Record<NpcId, boolean> = { elowen: true, rowan: true, sol: true };
  private readonly markerTextures: Record<'available' | 'active' | 'ready', THREE.CanvasTexture>;
  private readonly baseY: Record<NpcId, number>;
  private readonly mixersById: Partial<Record<NpcId, THREE.AnimationMixer>> = {};
  private readonly pendingMixerDt: Record<NpcId, number> = { elowen: 0, rowan: 0, sol: 0 };
  private modelsLoaded = false;
  private frameCounter = 0;

  // Sculpted GLB prop placement matrices, merged static regional camp meshes & fallback references
  private readonly tentMatrices: THREE.Matrix4[] = [];
  private readonly campfireMatrices: THREE.Matrix4[] = [];
  private readonly crateMatrices: THREE.Matrix4[] = [];
  private readonly fallbackTentMeshes: THREE.Object3D[] = [];
  private readonly fallbackCampfireMeshes: THREE.Object3D[] = [];
  private readonly fallbackCrateMeshes: THREE.Object3D[] = [];
  private readonly watchtowerStaticProps: THREE.Mesh;
  private readonly runeSlabMesh: THREE.Mesh;
  private readonly solCampObjects: THREE.Object3D[] = [];
  private emeraldGlbPropsMesh: THREE.Mesh | null = null;
  private sunstoneGlbPropsMesh: THREE.Mesh | null = null;
  private frostpeakGlbPropsMesh: THREE.Mesh | null = null;
  private campfireFireInst: THREE.InstancedMesh | null = null;
  private readonly forgeGlowMat: THREE.MeshStandardMaterial;
  private readonly clearZones: Array<{ x: number; z: number; radius: number }> = [];

  // Pre-allocated frustum culling helpers (zero per-frame allocations)
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly tmpSphere = new THREE.Sphere(new THREE.Vector3(), 2.4);

  // Campfire + Runic Forge rising embers (single draw call, zero PointLights)
  private readonly sparks: THREE.Points;
  private readonly sparkPos: Float32Array;
  private readonly sparkCol: Float32Array;
  private readonly sparkPhase = new Float32Array(TOTAL_SPARK_COUNT);
  private readonly embersMat: THREE.MeshStandardMaterial;

  constructor(scene: THREE.Object3D, particleTexture: THREE.Texture) {
    this.scene = scene;
    this.loadDiscoveredCampfires();

    this.markerTextures = {
      available: createMarkerTexture('!', '#f2b84b', '#1a222b'),
      active: createMarkerTexture('?', '#58d9f0', '#10212b'),
      ready: createMarkerTexture('✓', '#5df0b4', '#0f2920'),
    };

    const dummy = new THREE.Object3D();

    // --- 1. Warden Elowen (Flat Watchtower Base Camp terrace, cleanly spaced from Forge, Campfire & Tent) ---
    const elowenSite = findDryCampSite(25.5, -53.5, WATER_LEVEL + 2.5, 4.0);
    const elowenPos = new THREE.Vector3(elowenSite.x, elowenSite.y, elowenSite.z);

    const elowenRoot = new THREE.Group();
    elowenRoot.position.copy(elowenPos);
    elowenRoot.rotation.y = 0.55;
    const elowenFallback = buildFallbackNpc(0x1f6f78, 0xd4a63a, 0xd8c3a5);
    elowenRoot.add(elowenFallback);
    scene.add(elowenRoot);

    // Pre-compute camp sites for Rowan, Sol, and Frostpeak shelter so all 4 campfires merge into 2 draw calls total
    const rowanSite = findDryCampSite(-18, -14, WATER_LEVEL + 2.5, 4.0);
    const solSite = findDryCampSite(SUNSTONE_X - 7.5, SUNSTONE_Z + 4.5, WATER_LEVEL + 2.5, 3.5);
    const frostCampX = FROSTPEAK_X + 2.4;
    const frostCampZ = FROSTPEAK_Z + 7.4;

    const campfireConfigs: Array<{ id: CampfireId; name: string; fx: number; fz: number; rx: number; rz: number }> = [
      {
        id: 'watchtower',
        name: 'Watchtower Base Camp',
        fx: elowenSite.x + 3.5,
        fz: elowenSite.z + 1.3,
        rx: elowenSite.x + 3.2,
        rz: elowenSite.z + 3.5,
      },
      {
        id: 'coastal',
        name: 'Coastal Overlook Camp',
        fx: rowanSite.x + 1.9,
        fz: rowanSite.z + 1.2,
        rx: rowanSite.x + 2.1,
        rz: rowanSite.z + 3.2,
      },
      {
        id: 'sunstone',
        name: 'Sunstone Ruins Camp',
        fx: solSite.x + 2.1,
        fz: solSite.z + 1.5,
        rx: solSite.x + 2.0,
        rz: solSite.z + 3.6,
      },
      {
        id: 'frostpeak',
        name: 'Frostpeak Shelter Camp',
        fx: frostCampX,
        fz: frostCampZ,
        rx: frostCampX + 1.6,
        rz: frostCampZ + 1.6,
      },
    ];

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9b9082, roughness: 0.92, flatShading: true });
    const ringRockGeom = new THREE.DodecahedronGeometry(0.24, 0);
    const emberGeom = new THREE.CylinderGeometry(0.46, 0.56, 0.24, 7);
    const ringParts: StaticGeomPart[] = [];
    const emberParts: StaticGeomPart[] = [];

    for (let c = 0; c < campfireConfigs.length; c++) {
      const cfg = campfireConfigs[c];
      const fy = getTerrainHeight(cfg.fx, cfg.fz);
      const rySafe = getTerrainHeight(cfg.rx, cfg.rz);
      this.campfires.push({
        id: cfg.id,
        name: cfg.name,
        position: new THREE.Vector3(cfg.fx, fy, cfg.fz),
        respawnPosition: new THREE.Vector3(cfg.rx, rySafe, cfg.rz),
      });
      this.propColliders.push({ x: cfg.fx, z: cfg.fz, radius: 0.72 });
      this.clearZones.push({ x: cfg.fx, z: cfg.fz, radius: 6.5 });

      dummy.position.set(cfg.fx, fy - 0.08, cfg.fz);
      dummy.rotation.set(0, c * 1.15, 0);
      dummy.scale.set(1.15, 1.15, 1.15);
      dummy.updateMatrix();
      this.campfireMatrices.push(dummy.matrix.clone());

      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const rx = cfg.fx + Math.cos(a) * 0.72;
        const rz = cfg.fz + Math.sin(a) * 0.72;
        const ry = getTerrainHeight(rx, rz);
        dummy.position.set(rx, ry - 0.04, rz);
        dummy.rotation.set(0, a * 0.7, 0);
        dummy.scale.set(1.1, 0.7, 1.0);
        dummy.updateMatrix();
        ringParts.push({ geometry: ringRockGeom, matrix: dummy.matrix.clone() });
      }

      dummy.position.set(cfg.fx, fy + 0.01, cfg.fz);
      dummy.rotation.set(0, c * 0.5, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      emberParts.push({ geometry: emberGeom, matrix: dummy.matrix.clone() });
    }

    const ringMesh = new THREE.Mesh(mergeStaticGeometries(ringParts), stoneMat);
    ringMesh.castShadow = false;
    ringMesh.receiveShadow = true;
    freezeStaticObject(ringMesh);
    scene.add(ringMesh);
    this.fallbackCampfireMeshes.push(ringMesh);
    ringRockGeom.dispose();

    this.embersMat = new THREE.MeshStandardMaterial({
      color: 0xff7b33,
      emissive: 0xff6a1a,
      emissiveIntensity: 2.2,
      roughness: 0.4,
    });
    const embers = new THREE.Mesh(mergeStaticGeometries(emberParts), this.embersMat);
    freezeStaticObject(embers);
    scene.add(embers);
    this.fallbackCampfireMeshes.push(embers);
    emberGeom.dispose();

    // --- Warden Elowen's Glowing Runic Forge / Anvil (cleanly spaced west of Elowen on flat ground) ---
    const forgeX = elowenSite.x - 4.3;
    const forgeZ = elowenSite.z - 0.55;
    const forgeY = getTerrainHeight(forgeX, forgeZ);
    this.forgePosition.set(forgeX, forgeY, forgeZ);
    this.propColliders.push({ x: forgeX, z: forgeZ, radius: 1.05 });
    this.clearZones.push({ x: forgeX, z: forgeZ, radius: 5.5 });

    this.forgeGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffc66e,
      emissive: 0xff7b28,
      emissiveIntensity: 1.9,
      roughness: 0.28,
      flatShading: true,
    });

    const wtStaticParts: ColoredCampGeomPart[] = [];
    const forgeBaseG = new THREE.CylinderGeometry(1.05, 1.28, 0.58, 6);
    const forgeStepG = new THREE.CylinderGeometry(0.76, 0.92, 0.36, 6);
    dummy.position.set(forgeX, forgeY + 0.16, forgeZ);
    dummy.rotation.set(0, 0.4, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    wtStaticParts.push({ geometry: forgeBaseG, matrix: dummy.matrix.clone(), colorHex: 0x5c6674 });
    dummy.position.set(forgeX, forgeY + 0.56, forgeZ);
    dummy.updateMatrix();
    wtStaticParts.push({ geometry: forgeStepG, matrix: dummy.matrix.clone(), colorHex: 0x5c6674 });

    // Sculpted Anvil silhouette (base + waist + wide striking horn + heel)
    const anvilFootG = new THREE.BoxGeometry(0.72, 0.24, 0.52);
    const anvilWaistG = new THREE.BoxGeometry(0.46, 0.36, 0.38);
    const anvilTopG = new THREE.BoxGeometry(1.18, 0.26, 0.56);
    const anvilHornG = new THREE.ConeGeometry(0.24, 0.62, 5);
    anvilHornG.rotateZ(-Math.PI / 2);
    const anvilYaw = 0.58;
    const addAnvilPart = (g: THREE.BufferGeometry, lx: number, ly: number, lz: number): void => {
      const cosY = Math.cos(anvilYaw);
      const sinY = Math.sin(anvilYaw);
      dummy.position.set(forgeX + lx * cosY - lz * sinY, forgeY + ly, forgeZ + lx * sinY + lz * cosY);
      dummy.rotation.set(0, -anvilYaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      wtStaticParts.push({ geometry: g, matrix: dummy.matrix.clone(), colorHex: 0x384254 });
    };
    addAnvilPart(anvilFootG, 0, 0.82, 0);
    addAnvilPart(anvilWaistG, 0, 1.06, 0);
    addAnvilPart(anvilTopG, 0.04, 1.32, 0);
    addAnvilPart(anvilHornG, 0.84, 1.33, 0);

    // Wooden signpost beside the cobblestone road pointing toward the Watchtower stairs
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7d5536, roughness: 0.88, flatShading: true });
    const postX = elowenSite.x + 4.5;
    const postZ = elowenSite.z - 2.1;
    const postY = getTerrainHeight(postX, postZ);
    const postGeom = new THREE.CylinderGeometry(0.08, 0.1, 2.35, 5);
    const boardGeom = new THREE.BoxGeometry(1.15, 0.34, 0.08);
    dummy.position.set(postX, postY + 1.02, postZ);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    wtStaticParts.push({ geometry: postGeom, matrix: dummy.matrix.clone(), colorHex: 0x7d5536 });
    dummy.position.set(postX + 0.35, postY + 1.85, postZ);
    dummy.rotation.set(0, 0.4, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    wtStaticParts.push({ geometry: boardGeom, matrix: dummy.matrix.clone(), colorHex: 0x7d5536 });

    // 3 trail signposts & stone cairns along the right edge (+3.4m) of the route to Elowen (0 extra draw calls)
    const cairnGeom = new THREE.DodecahedronGeometry(0.42, 0);
    const pathAngle = Math.atan2(25.5, -53.5);
    const perpX = Math.cos(pathAngle);
    const perpZ = -Math.sin(pathAngle);
    const guideStops = [0.22, 0.48, 0.74];
    for (let i = 0; i < guideStops.length; i++) {
      const t = guideStops[i];
      const gx = 25.5 * t + perpX * 3.4;
      const gz = -53.5 * t + perpZ * 3.4;
      const gy = getTerrainHeight(gx, gz);
      dummy.position.set(gx, gy + 0.25, gz);
      dummy.rotation.set(0, i * 1.1, 0);
      dummy.scale.set(1.15, 0.72, 1.0);
      dummy.updateMatrix();
      wtStaticParts.push({ geometry: cairnGeom, matrix: dummy.matrix.clone(), colorHex: 0x9aa2a8 });

      dummy.position.set(gx, gy + 0.68, gz);
      dummy.rotation.set(0, i * 1.7 + 0.5, 0);
      dummy.scale.set(0.68, 0.55, 0.68);
      dummy.updateMatrix();
      wtStaticParts.push({ geometry: cairnGeom, matrix: dummy.matrix.clone(), colorHex: 0xb2b8be });

      dummy.position.set(gx + perpX * 0.45, gy + 0.95, gz + perpZ * 0.45);
      dummy.rotation.set(0, pathAngle, 0);
      dummy.scale.set(0.75, 0.85, 0.75);
      dummy.updateMatrix();
      wtStaticParts.push({ geometry: postGeom, matrix: dummy.matrix.clone(), colorHex: 0x7d5536 });

      dummy.position.set(gx + perpX * 0.25, gy + 1.68, gz + perpZ * 0.25);
      dummy.rotation.set(0, -pathAngle + Math.PI * 0.5, 0);
      dummy.scale.set(0.72, 0.88, 1.0);
      dummy.updateMatrix();
      wtStaticParts.push({ geometry: boardGeom, matrix: dummy.matrix.clone(), colorHex: 0xb88952 });
    }

    const wtStaticMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.0,
      flatShading: true,
    });
    const wtMergedGeom = mergeColoredCampParts(wtStaticParts)!;
    this.watchtowerStaticProps = new THREE.Mesh(wtMergedGeom, wtStaticMat);
    this.watchtowerStaticProps.castShadow = false;
    this.watchtowerStaticProps.receiveShadow = true;
    freezeStaticObject(this.watchtowerStaticProps);

    forgeBaseG.dispose();
    forgeStepG.dispose();
    anvilFootG.dispose();
    anvilWaistG.dispose();
    anvilTopG.dispose();
    anvilHornG.dispose();
    postGeom.dispose();
    boardGeom.dispose();
    cairnGeom.dispose();

    // Heated ember-glowing runic ingot slab resting directly atop the anvil (no floating rings or arches)
    const runeSlabG = new THREE.BoxGeometry(0.62, 0.06, 0.28);
    this.runeSlabMesh = new THREE.Mesh(runeSlabG, this.forgeGlowMat);
    this.runeSlabMesh.position.set(forgeX, forgeY + 1.47, forgeZ);
    this.runeSlabMesh.rotation.y = -anvilYaw;
    freezeStaticObject(this.runeSlabMesh);
    scene.add(this.watchtowerStaticProps, this.runeSlabMesh);

    // Pooled rising sparks: 26 campfire sparks + 16 subtle rising forge embers (1 draw call total!)
    this.sparkPos = new Float32Array(TOTAL_SPARK_COUNT * 3);
    this.sparkCol = new Float32Array(TOTAL_SPARK_COUNT * 3);
    for (let i = 0; i < TOTAL_SPARK_COUNT; i++) {
      this.sparkPhase[i] = Math.random();
      const idx = i * 3;
      this.sparkPos[idx + 1] = -999;
      if (i < CAMP_SPARK_COUNT) {
        // Warm golden campfire sparks
        this.sparkCol[idx] = 1.0;
        this.sparkCol[idx + 1] = 0.72;
        this.sparkCol[idx + 2] = 0.32;
      } else {
        // Subtle glowing amber-orange Runic Forge embers
        const isAmber = i % 3 !== 0;
        this.sparkCol[idx] = isAmber ? 1.0 : 0.48;
        this.sparkCol[idx + 1] = isAmber ? 0.56 : 0.94;
        this.sparkCol[idx + 2] = isAmber ? 0.18 : 0.96;
      }
    }
    const sparkGeom = new THREE.BufferGeometry();
    sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    sparkGeom.setAttribute('color', new THREE.BufferAttribute(this.sparkCol, 3));
    const sparkMat = new THREE.PointsMaterial({
      map: particleTexture,
      color: 0xffffff,
      vertexColors: true,
      size: 0.28,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sparks = new THREE.Points(sparkGeom, sparkMat);
    this.sparks.frustumCulled = false;
    freezeStaticObject(this.sparks);
    scene.add(this.sparks);

    // --- 2. Scout Rowan (Coastal Overlook Camp on verified dry land > WATER_LEVEL + 2.5) ---
    const rowanPos = new THREE.Vector3(rowanSite.x, rowanSite.y, rowanSite.z);

    const rowanRoot = new THREE.Group();
    rowanRoot.position.copy(rowanPos);
    rowanRoot.rotation.y = 0.85;
    const rowanFallback = buildFallbackNpc(0x3a6b43, 0xb85535, 0x4f3524);
    rowanRoot.add(rowanFallback);
    scene.add(rowanRoot);

    // Record sculpted Canvas Tent placements cleanly spaced well apart from NPCs, Forges, and Campfires
    const tentPlacements: Array<[number, number, number, number]> = [
      [rowanSite.x - 4.1, rowanSite.z + 2.1, 0.55, 0.92],
      [elowenSite.x - 1.6, elowenSite.z - 5.2, 0.32, 0.9],
      [frostCampX - 3.6, frostCampZ + 1.8, 0.8, 0.9],
    ];
    for (const [tx, tz, tyaw, tscale] of tentPlacements) {
      const ty = getTerrainHeight(tx, tz);
      dummy.position.set(tx, ty - 0.1, tz);
      dummy.rotation.set(0, tyaw, 0);
      dummy.scale.setScalar(tscale);
      dummy.updateMatrix();
      this.tentMatrices.push(dummy.matrix.clone());
      this.propColliders.push({ x: tx, z: tz, radius: 1.45 * tscale });
      this.clearZones.push({ x: tx, z: tz, radius: 4.4 });
    }

    // Fallback A-frame canvas tent (hidden once tent.glb loads)
    const tentX = rowanSite.x - 4.1;
    const tentZ = rowanSite.z + 2.1;
    const tentY = getTerrainHeight(tentX, tentZ);
    const tentMat = new THREE.MeshStandardMaterial({ color: 0xf0e4ca, roughness: 0.85, flatShading: true });
    const tent = new THREE.Mesh(new THREE.ConeGeometry(1.65, 2.1, 4), tentMat);
    tent.position.set(tentX, tentY + 0.92 - 0.1, tentZ);
    tent.rotation.y = 0.55;
    tent.scale.set(1.05, 1.0, 1.25);
    tent.castShadow = false;
    tent.receiveShadow = true;
    freezeStaticObject(tent);
    scene.add(tent);
    this.fallbackTentMeshes.push(tent);

    // Sculpted Wooden Supply Crates tucked neatly beside tents with zero overlap
    const cratePlacements: Array<[number, number, number, number]> = [
      [rowanSite.x - 2.4, rowanSite.z - 1.4, 0.25, 0.95],
      [rowanSite.x - 3.1, rowanSite.z - 0.7, -0.3, 0.76],
      [elowenSite.x + 1.2, elowenSite.z - 4.7, 0.55, 0.9],
      [elowenSite.x - 4.2, elowenSite.z - 3.8, -0.2, 0.8],
      [solSite.x + 2.8, solSite.z - 0.9, 0.4, 0.9],
      [frostCampX + 2.2, frostCampZ - 1.3, -0.45, 0.9],
    ];
    for (const [cx, cz, cyaw, cscale] of cratePlacements) {
      const cy = getTerrainHeight(cx, cz);
      dummy.position.set(cx, cy - 0.08, cz);
      dummy.rotation.set(0, cyaw, 0);
      dummy.scale.setScalar(cscale);
      dummy.updateMatrix();
      this.crateMatrices.push(dummy.matrix.clone());
      this.propColliders.push({ x: cx, z: cz, radius: 0.52 * cscale });
    }

    // Fallback wooden supply crates (hidden once crate.glb loads)
    const crateGeom = new THREE.BoxGeometry(0.75, 0.82, 0.75);
    const c1x = rowanSite.x - 1.35;
    const c1z = rowanSite.z - 1.15;
    const c1y = getTerrainHeight(c1x, c1z);
    dummy.position.set(c1x, c1y + 0.36 - 0.08, c1z);
    dummy.rotation.set(0, 0.25, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    const crate1Mat4 = dummy.matrix.clone();

    const c2x = rowanSite.x - 1.85;
    const c2z = rowanSite.z - 0.5;
    const c2y = getTerrainHeight(c2x, c2z);
    dummy.position.set(c2x, c2y + 0.26 - 0.08, c2z);
    dummy.rotation.set(0, -0.3, 0);
    dummy.scale.setScalar(0.75);
    dummy.updateMatrix();
    const crate2Mat4 = dummy.matrix.clone();

    const cratesMesh = new THREE.Mesh(
      mergeStaticGeometries([
        { geometry: crateGeom, matrix: crate1Mat4 },
        { geometry: crateGeom, matrix: crate2Mat4 },
      ]),
      woodMat
    );
    cratesMesh.castShadow = false;
    cratesMesh.receiveShadow = true;
    freezeStaticObject(cratesMesh);
    scene.add(cratesMesh);
    this.fallbackCrateMeshes.push(cratesMesh);
    crateGeom.dispose();

    // --- 3. Archivist Sol (Sunstone Ruins Camp on verified flat dry ground near Ancient Sun Arch) ---
    const solPos = new THREE.Vector3(solSite.x, solSite.y, solSite.z);

    const solRoot = new THREE.Group();
    solRoot.position.copy(solPos);
    solRoot.rotation.y = 2.15; // Facing toward the Ancient Sun Arch & arriving travelers
    const solFallback = buildFallbackNpc(0x2e3b6e, 0xc97b42, 0x3b2c26);
    solRoot.add(solFallback);
    scene.add(solRoot);

    // Shaded Desert Awning beside Archivist Sol (all 4 poles + table merged into 1 wood draw call)
    const awningCenterX = solSite.x - 2.2;
    const awningCenterZ = solSite.z + 1.1;
    const awningYaw = 0.32;
    const cosA = Math.cos(awningYaw);
    const sinA = Math.sin(awningYaw);
    const poleOffsets: Array<[number, number, number]> = [
      [-1.55, -1.15, 2.75],
      [1.55, -1.15, 2.75],
      [-1.55, 1.15, 2.25],
      [1.55, 1.15, 2.25],
    ];

    const poleGeom = new THREE.CylinderGeometry(0.065, 0.085, 1, 6);
    poleGeom.translate(0, 0.5, 0);
    const solWoodParts: StaticGeomPart[] = [];
    let roofTopSum = 0;
    for (let i = 0; i < poleOffsets.length; i++) {
      const [lx, lz, h] = poleOffsets[i];
      const wx = awningCenterX + lx * cosA - lz * sinA;
      const wz = awningCenterZ + lx * sinA + lz * cosA;
      const wy = getTerrainHeight(wx, wz);
      const sunkY = wy - 0.16;
      const totalH = h + 0.16;
      dummy.position.set(wx, sunkY, wz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, totalH, 1);
      dummy.updateMatrix();
      solWoodParts.push({ geometry: poleGeom, matrix: dummy.matrix.clone() });
      roofTopSum += wy + h;
    }

    // Grounded desert archive table merged with awning poles
    const tableX = awningCenterX + 0.25;
    const tableZ = awningCenterZ - 0.15;
    const tableY = getTerrainHeight(tableX, tableZ);
    const tableGeom = new THREE.BoxGeometry(1.25, 0.86, 0.72);
    dummy.position.set(tableX, tableY + 0.43 - 0.1, tableZ);
    dummy.rotation.set(0, -awningYaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    solWoodParts.push({ geometry: tableGeom, matrix: dummy.matrix.clone() });

    const solWoodMesh = new THREE.Mesh(mergeStaticGeometries(solWoodParts), woodMat);
    solWoodMesh.castShadow = false;
    solWoodMesh.receiveShadow = true;
    freezeStaticObject(solWoodMesh);
    scene.add(solWoodMesh);
    poleGeom.dispose();
    tableGeom.dispose();

    // Sloped desert canopy cloth resting cleanly atop the 4 poles
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0xd9874c,
      roughness: 0.88,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    const canopyTrimMat = new THREE.MeshStandardMaterial({
      color: 0x314073,
      roughness: 0.86,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    const avgRoofY = roofTopSum / poleOffsets.length;
    const awningGroup = new THREE.Group();
    awningGroup.position.set(awningCenterX, avgRoofY - 0.02, awningCenterZ);
    awningGroup.rotation.y = -awningYaw;

    const canopyCloth = new THREE.Mesh(new THREE.BoxGeometry(3.45, 0.08, 2.65), canopyMat);
    canopyCloth.rotation.x = 0.21;
    canopyCloth.castShadow = false;
    canopyCloth.receiveShadow = true;
    freezeStaticObject(canopyCloth);
    const canopyStripe = new THREE.Mesh(new THREE.BoxGeometry(3.48, 0.095, 0.56), canopyTrimMat);
    canopyStripe.rotation.x = 0.21;
    freezeStaticObject(canopyStripe);
    awningGroup.add(canopyCloth, canopyStripe);
    freezeStaticObject(awningGroup);
    awningGroup.updateMatrixWorld(true);
    scene.add(awningGroup);

    // Scroll & sandstone amphora beneath the awning
    const scrollMat = new THREE.MeshStandardMaterial({ color: 0xf4e4c1, roughness: 0.8, flatShading: true });
    const scroll = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.55, 6), scrollMat);
    scroll.rotation.z = Math.PI / 2;
    scroll.rotation.y = 0.45;
    scroll.position.set(tableX, tableY + 0.83, tableZ);
    freezeStaticObject(scroll);

    const potMat = new THREE.MeshStandardMaterial({ color: 0xb85e3a, roughness: 0.86, flatShading: true });
    const potX = awningCenterX - 1.05;
    const potZ = awningCenterZ + 0.35;
    const potY = getTerrainHeight(potX, potZ);
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 0.72, 7), potMat);
    pot.position.set(potX, potY + 0.36 - 0.08, potZ);
    pot.castShadow = false;
    freezeStaticObject(pot);
    scene.add(scroll, pot);
    this.solCampObjects.push(solWoodMesh, awningGroup, scroll, pot);

    this.propColliders.push({ x: tableX, z: tableZ, radius: 0.82 });

    // Floating quest markers above NPCs
    const elowenMarker = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.markerTextures.available, transparent: true, depthWrite: false })
    );
    elowenMarker.position.set(elowenPos.x, elowenPos.y + 2.48, elowenPos.z);
    elowenMarker.scale.set(0.68, 0.68, 1);
    scene.add(elowenMarker);

    const rowanMarker = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.markerTextures.available, transparent: true, depthWrite: false })
    );
    rowanMarker.position.set(rowanPos.x, rowanPos.y + 2.48, rowanPos.z);
    rowanMarker.scale.set(0.68, 0.68, 1);
    scene.add(rowanMarker);

    const solMarker = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.markerTextures.available, transparent: true, depthWrite: false })
    );
    solMarker.position.set(solPos.x, solPos.y + 2.48, solPos.z);
    solMarker.scale.set(0.68, 0.68, 1);
    scene.add(solMarker);

    this.npcs.push(
      { id: 'elowen', name: 'Warden Elowen', role: 'Watchtower Keeper', position: elowenPos, colliderRadius: 0.62 },
      { id: 'rowan', name: 'Scout Rowan', role: 'Coastal Wayfinder', position: rowanPos, colliderRadius: 0.62 },
      { id: 'sol', name: 'Archivist Sol', role: 'Sunstone Scholar', position: solPos, colliderRadius: 0.62 }
    );

    this.roots = { elowen: elowenRoot, rowan: rowanRoot, sol: solRoot };
    this.fallbacks = { elowen: elowenFallback, rowan: rowanFallback, sol: solFallback };
    this.markers = { elowen: elowenMarker, rowan: rowanMarker, sol: solMarker };
    this.baseY = { elowen: elowenSite.y, rowan: rowanSite.y, sol: solSite.y };
  }

  /**
   * Clones the already-loaded rigged `adventurer.glb` model via SkeletonUtils.clone
   * for Elowen, Rowan, and Archivist Sol, tints materials distinctly, and plays their Idle animation.
   */
  public applyLoadedModel(sourceScene: THREE.Object3D, animations: THREE.AnimationClip[]): void {
    if (this.modelsLoaded) return;
    this.modelsLoaded = true;

    const idleClip =
      animations.find((c) => c.name === 'CharacterArmature|Idle') ??
      animations.find((c) => c.name.toLowerCase().includes('idle'));

    const configs: Array<{
      id: NpcId;
      primaryHex: number;
      accentHex: number;
      clothHex: number;
      hairHex: number;
      skinHex: number;
      bootHex: number;
      sleeveHex: number;
      legHex: number;
      /** Build: horizontal (x/z) and vertical scale applied about the feet (grounded). */
      widthScale: number;
      heightScale: number;
      phaseOffset: number;
    }> = [
      // Warden Elowen: deep teal & gold armor, silver-blonde hair, fair warm skin
      { id: 'elowen', primaryHex: 0x1b6d75, accentHex: 0xe6b84c, clothHex: 0xeae2ce, hairHex: 0xd9cbb3, skinHex: 0xefc096, bootHex: 0x3a281a, sleeveHex: 0x9a5a2e, legHex: 0x34343c, widthScale: 1.14, heightScale: 0.99, phaseOffset: 0.0 },
      // Scout Rowan: forest green & rust ranger gear, warm auburn hair, tanned skin
      { id: 'rowan', primaryHex: 0x3b6e44, accentHex: 0xc85535, clothHex: 0xe5d8be, hairHex: 0x6e4128, skinHex: 0xdfa67a, bootHex: 0x4a2f1c, sleeveHex: 0xb08850, legHex: 0x3a4a2e, widthScale: 0.92, heightScale: 1.05, phaseOffset: 1.4 },
      // Archivist Sol: indigo & warm sandstone desert scholar robes, rich bronze skin
      { id: 'sol', primaryHex: 0x2f3e75, accentHex: 0xd48548, clothHex: 0xf2dfc0, hairHex: 0x362720, skinHex: 0xcf9162, bootHex: 0x4f3526, sleeveHex: 0xe8cf9c, legHex: 0xd6c59a, widthScale: 1.06, heightScale: 0.93, phaseOffset: 2.7 },
    ];

    for (const cfg of configs) {
      const cloned = cloneSkinned(sourceScene);
      cloned.updateMatrixWorld(true);

      // Normalize height to match player explorer (~1.88m) and ground feet at y = 0
      const bbox = new THREE.Box3().setFromObject(cloned);
      const size = new THREE.Vector3();
      bbox.getSize(size);
      const scale = size.y > 0.01 ? 1.88 / size.y : 1;
      // Distinct builds (width x height) scaled about the feet so boots stay grounded
      cloned.scale.set(scale * cfg.widthScale, scale * cfg.heightScale, scale * cfg.widthScale);

      cloned.updateMatrixWorld(true);
      const scaledBox = new THREE.Box3().setFromObject(cloned);
      cloned.position.y -= scaledBox.min.y;

      const mergedNpc = mergeUntexturedSkinnedMeshes(cloned, {
        castShadow: false,
        receiveShadow: true,
        frustumCulled: true,
        rimStrength: 0.85,
        tintColor: (name, color) => {
          if (name.includes('lightgreen') || name.includes('green')) {
            color.setHex(cfg.primaryHex);
          } else if (name.includes('gold')) {
            color.setHex(cfg.accentHex);
          } else if (name.includes('brown2')) {
            color.setHex(cfg.bootHex);
          } else if (name.includes('brown_02')) {
            color.setHex(cfg.bootHex);
          } else if (name === 'brown') {
            // Built-in Adventurer_Head baked eyes/brows prim: blend to skin so custom sculpted eyes render cleanly
            color.setHex(cfg.skinHex);
          } else if (name.includes('hair')) {
            color.setHex(cfg.hairHex);
          } else if (name.includes('skin')) {
            color.setHex(cfg.skinHex);
          } else if (name.includes('white')) {
            color.setHex(cfg.clothHex);
          }
        },
        enhanceVertexColor: (name, _x, _y, _z, color, bone) =>
          recolorBodyVertex(name, bone, color, {
            skin: cfg.skinHex,
            sleeve: cfg.sleeveHex,
            legwear: cfg.legHex,
            sock: cfg.clothHex,
            boot: cfg.bootHex,
            shorts: cfg.bootHex,
          }),
        extraSkinnedParts: buildNpcDetailParts(cfg.id),
      });

      if (!mergedNpc) {
        cloned.traverse((obj) => {
          if (!(obj as THREE.Mesh).isMesh) return;
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          mesh.frustumCulled = true;

          // Clone material so each NPC keeps distinct stylized matte colors with zero plastic glare
          const tintMaterial = (srcMat: THREE.Material): THREE.Material => {
            const mat = srcMat.clone();
            if (mat instanceof THREE.MeshStandardMaterial) {
              const name = (mat.name || '').toLowerCase();
              if (name.includes('lightgreen') || name.includes('green')) {
                mat.color.setHex(cfg.primaryHex);
              } else if (name.includes('gold') || name.includes('brown2')) {
                mat.color.setHex(cfg.accentHex);
              } else if (name.includes('white')) {
                mat.color.setHex(cfg.clothHex);
              }
              mat.roughness = 0.78;
              mat.metalness = 0.0;
              mat.envMapIntensity = 0.45;
              applyFresnelRim(mat, 0.85);
              mat.needsUpdate = true;
            }
            return mat;
          };

          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map(tintMaterial);
          } else if (mesh.material) {
            mesh.material = tintMaterial(mesh.material);
          }
        });
      }

      this.fallbacks[cfg.id].visible = false;
      this.roots[cfg.id].add(cloned);

      if (idleClip) {
        const mixer = new THREE.AnimationMixer(cloned);
        const action = mixer.clipAction(idleClip);
        action.time = cfg.phaseOffset;
        action.play();
        mixer.update(0);
        this.mixersById[cfg.id] = mixer;
      }
    }
  }

  /**
   * Swaps primitive camp tents, stone campfires, and wooden crates for regional merged static
   * vertex-colored CC0 `.glb` meshes (1 draw call for all Emerald Coast tents/campfires/crates!)
   * plus 1 compact distance-culled InstancedMesh for glowing campfire flames.
   */
  public applyCampPropModels(props: {
    tent?: SubMeshPart[];
    campfire?: SubMeshPart[];
    crate?: SubMeshPart[];
  }): void {
    const emeraldParts: ColoredCampGeomPart[] = [];
    const sunstoneParts: ColoredCampGeomPart[] = [];
    const frostpeakParts: ColoredCampGeomPart[] = [];

    const pushRegion = (geom: THREE.BufferGeometry, mat4: THREE.Matrix4, colorHex?: number): void => {
      const wx = mat4.elements[12];
      if (wx >= 60) {
        sunstoneParts.push({ geometry: geom, matrix: mat4, colorHex });
      } else if (wx <= -60) {
        frostpeakParts.push({ geometry: geom, matrix: mat4, colorHex });
      } else {
        emeraldParts.push({ geometry: geom, matrix: mat4, colorHex });
      }
    };

    const toDisposeGeoms: THREE.BufferGeometry[] = [];
    const collectUntextured = (
      parts: SubMeshPart[] | undefined,
      matrices: THREE.Matrix4[],
      fallbacks: THREE.Object3D[],
      isCampfire = false
    ): void => {
      if (!parts || parts.length === 0 || matrices.length === 0) return;
      for (let p = 0; p < parts.length; p++) {
        const part = parts[p];
        const m = part.material;
        const isEmissiveFire =
          isCampfire &&
          m instanceof THREE.MeshStandardMaterial &&
          m.emissiveIntensity > 0.5;

        if (isEmissiveFire) {
          const inst = new THREE.InstancedMesh(part.geometry, m, matrices.length);
          inst.castShadow = false;
          inst.receiveShadow = false;
          inst.frustumCulled = false;
          for (let i = 0; i < matrices.length; i++) {
            inst.setMatrixAt(i, matrices[i]);
          }
          inst.count = matrices.length;
          inst.instanceMatrix.needsUpdate = true;
          freezeStaticObject(inst);
          this.campfireFireInst = inst;
          this.scene.add(inst);
          continue;
        }

        if (m instanceof THREE.MeshStandardMaterial && !m.map) {
          const hasVertCol = Boolean(part.geometry.attributes.color);
          const hex = hasVertCol ? undefined : m.color.getHex();
          for (let i = 0; i < matrices.length; i++) {
            pushRegion(part.geometry, matrices[i], hex);
          }
          toDisposeGeoms.push(part.geometry);
          m.dispose();
        } else {
          const inst = new THREE.InstancedMesh(part.geometry, m, matrices.length);
          inst.castShadow = false;
          inst.receiveShadow = true;
          inst.frustumCulled = false;
          for (let i = 0; i < matrices.length; i++) {
            inst.setMatrixAt(i, matrices[i]);
          }
          inst.instanceMatrix.needsUpdate = true;
          freezeStaticObject(inst);
          this.scene.add(inst);
        }
      }
      for (let i = 0; i < fallbacks.length; i++) {
        fallbacks[i].visible = false;
      }
    };

    collectUntextured(props.tent, this.tentMatrices, this.fallbackTentMeshes, false);
    collectUntextured(props.campfire, this.campfireMatrices, this.fallbackCampfireMeshes, true);
    collectUntextured(props.crate, this.crateMatrices, this.fallbackCrateMeshes, false);

    const sharedCampMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    const mountRegionMesh = (parts: ColoredCampGeomPart[]): THREE.Mesh | null => {
      const merged = mergeColoredCampParts(parts);
      if (!merged) return null;
      const mesh = new THREE.Mesh(merged, sharedCampMat);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      freezeStaticObject(mesh);
      this.scene.add(mesh);
      return mesh;
    };

    // Fold Watchtower forge plinth, anvil & signpost directly into the unified Emerald camp static mesh (-1 dc!)
    emeraldParts.push({
      geometry: this.watchtowerStaticProps.geometry,
      matrix: new THREE.Matrix4(),
    });

    this.emeraldGlbPropsMesh = mountRegionMesh(emeraldParts);
    if (this.emeraldGlbPropsMesh) {
      this.watchtowerStaticProps.visible = false;
    }
    this.sunstoneGlbPropsMesh = mountRegionMesh(sunstoneParts);
    this.frostpeakGlbPropsMesh = mountRegionMesh(frostpeakParts);
    for (let i = 0; i < toDisposeGeoms.length; i++) {
      toDisposeGeoms[i].dispose();
    }
  }

  public getClearZones(): ReadonlyArray<{ x: number; z: number; radius: number }> {
    return this.clearZones;
  }

  public collectContactShadows(
    shadows: { emit: (x: number, y: number, z: number, d: number, s?: number) => void },
    focusPos: THREE.Vector3
  ): void {
    const maxSq = 48 * 48;
    for (let i = 0; i < this.npcs.length; i++) {
      const p = this.npcs[i].position;
      const dx = p.x - focusPos.x;
      const dz = p.z - focusPos.z;
      if (dx * dx + dz * dz <= maxSq) {
        shadows.emit(p.x, p.y, p.z, 1.25, 0.85);
      }
    }
  }

  public isNearForge(playerPos: THREE.Vector3, maxDist = 4.8): boolean {
    const dx = playerPos.x - this.forgePosition.x;
    const dz = playerPos.z - this.forgePosition.z;
    return dx * dx + dz * dz <= maxDist * maxDist && Math.abs(playerPos.y - this.forgePosition.y) < 3.5;
  }

  public getNpcPosition(id: NpcId): THREE.Vector3 {
    const found = this.npcs.find((n) => n.id === id);
    return found ? found.position : new THREE.Vector3();
  }

  public setMarkerState(id: NpcId, state: MarkerState): void {
    const sprite = this.markers[id];
    if (state === 'done') {
      this.markerEnabled[id] = false;
      sprite.visible = false;
      return;
    }
    this.markerEnabled[id] = true;
    const mat = sprite.material as THREE.SpriteMaterial;
    const nextTex = this.markerTextures[state];
    if (mat.map !== nextTex) {
      mat.map = nextTex;
      mat.needsUpdate = true;
    }
  }

  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      const dx = position.x - npc.position.x;
      const dz = position.z - npc.position.z;
      const minDist = npc.colliderRadius + playerRadius;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist && distSq > 0.0001) {
        const dist = Math.sqrt(distSq);
        const push = (minDist - dist) / dist;
        position.x += dx * push;
        position.z += dz * push;
      }
    }

    for (let i = 0; i < this.propColliders.length; i++) {
      const p = this.propColliders[i];
      const dx = position.x - p.x;
      const dz = position.z - p.z;
      const minDist = p.radius + playerRadius;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist && distSq > 0.0001) {
        const dist = Math.sqrt(distSq);
        const push = (minDist - dist) / dist;
        position.x += dx * push;
        position.z += dz * push;
      }
    }
  }

  public getNearbyNpc(playerPos: THREE.Vector3, maxDist = 4.5): CampNpcInfo | null {
    const maxDistSq = maxDist * maxDist;
    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      const dx = playerPos.x - npc.position.x;
      const dz = playerPos.z - npc.position.z;
      if (dx * dx + dz * dz <= maxDistSq) {
        return npc;
      }
    }
    return null;
  }

  public getNearbyCampfire(playerPos: THREE.Vector3, maxDist = 4.2): CampfireInfo | null {
    const maxDistSq = maxDist * maxDist;
    for (let i = 0; i < this.campfires.length; i++) {
      const fire = this.campfires[i];
      const dx = playerPos.x - fire.position.x;
      const dz = playerPos.z - fire.position.z;
      if (dx * dx + dz * dz <= maxDistSq && Math.abs(playerPos.y - fire.position.y) < 3.5) {
        return fire;
      }
    }
    return null;
  }

  public discoverCampfire(id: CampfireId): boolean {
    if (this.discoveredCampfires.has(id)) return false;
    this.discoveredCampfires.add(id);
    this.saveDiscoveredCampfires();
    return true;
  }

  public getNearestDiscoveredCampfire(playerPos: THREE.Vector3): CampfireInfo {
    let best = this.campfires[0];
    let bestDistSq = Infinity;
    for (let i = 0; i < this.campfires.length; i++) {
      const fire = this.campfires[i];
      if (!this.discoveredCampfires.has(fire.id)) continue;
      const dx = playerPos.x - fire.position.x;
      const dz = playerPos.z - fire.position.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = fire;
      }
    }
    return best;
  }

  private loadDiscoveredCampfires(): void {
    try {
      const raw = localStorage.getItem(CAMPFIRE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item === 'watchtower' || item === 'coastal' || item === 'sunstone' || item === 'frostpeak') {
            this.discoveredCampfires.add(item);
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveDiscoveredCampfires(): void {
    try {
      localStorage.setItem(CAMPFIRE_STORAGE_KEY, JSON.stringify(Array.from(this.discoveredCampfires)));
    } catch {
      // Ignore storage errors
    }
  }

  public update(
    playerPos: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    dt: number,
    elapsedTime: number,
    nightFactor: number
  ): void {
    this.frameCounter++;

    // Build camera frustum once so offscreen NPCs are never skinned or rendered
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      const id = npc.id;
      const dx = playerPos.x - npc.position.x;
      const dz = playerPos.z - npc.position.z;
      const distSq = dx * dx + dz * dz;

      const root = this.roots[id];
      const marker = this.markers[id];

      if (distSq > NPC_CULL_DIST_SQ) {
        root.visible = false;
        marker.visible = false;
        continue;
      }

      this.tmpSphere.center.set(npc.position.x, npc.position.y + 1.0, npc.position.z);
      const inView = this.frustum.intersectsSphere(this.tmpSphere);
      root.visible = inView;
      marker.visible = inView && this.markerEnabled[id] && distSq <= NPC_MARKER_CULL_DIST_SQ;

      if (!inView) continue;

      if (marker.visible) {
        marker.position.y = this.baseY[id] + 2.48 + Math.sin(elapsedTime * 2.8 + i * 1.1) * 0.1;
      }

      if (this.modelsLoaded) {
        const mixer = this.mixersById[id];
        if (mixer) {
          if (distSq <= NPC_HALF_RATE_DIST_SQ) {
            mixer.update(dt + this.pendingMixerDt[id]);
            this.pendingMixerDt[id] = 0;
          } else {
            // Beyond 30m: update skeletal animation every other frame
            this.pendingMixerDt[id] += dt;
            if (((this.frameCounter + i) & 1) === 0) {
              mixer.update(this.pendingMixerDt[id]);
              this.pendingMixerDt[id] = 0;
            }
          }
        }
      } else {
        this.fallbacks[id].scale.y = 1 + Math.sin(elapsedTime * (2.1 + i * 0.1) + i * 1.35) * 0.018;
      }
    }

    // Distance-culled Runic Forge static props & ingot glow (ingot slab <= 44m, glow/sparks <= 70m)
    const forgeDx = playerPos.x - this.forgePosition.x;
    const forgeDz = playerPos.z - this.forgePosition.z;
    const forgeDistSq = forgeDx * forgeDx + forgeDz * forgeDz;
    const nearForge = forgeDistSq <= FIRE_CULL_DIST_SQ;
    this.watchtowerStaticProps.visible = !this.emeraldGlbPropsMesh && nearForge;
    this.runeSlabMesh.visible = forgeDistSq <= 44 * 44;
    if (this.runeSlabMesh.visible) {
      this.forgeGlowMat.emissiveIntensity = 1.65 + nightFactor * 1.25 + Math.sin(elapsedTime * 4.2) * 0.28;
    }

    // Regional distance culling for merged GLB camp prop meshes & Sunstone desert camp
    const solPos = this.npcs[2].position;
    const solDx = playerPos.x - solPos.x;
    const solDz = playerPos.z - solPos.z;
    const nearSolCamp = solDx * solDx + solDz * solDz <= CAMP_PROP_CULL_DIST_SQ;
    for (let i = 0; i < this.solCampObjects.length; i++) {
      this.solCampObjects[i].visible = nearSolCamp;
    }
    if (this.sunstoneGlbPropsMesh) this.sunstoneGlbPropsMesh.visible = nearSolCamp;

    const frostCamp = this.campfires[3].position;
    const fcDx = playerPos.x - frostCamp.x;
    const fcDz = playerPos.z - frostCamp.z;
    if (this.frostpeakGlbPropsMesh) {
      this.frostpeakGlbPropsMesh.visible = fcDx * fcDx + fcDz * fcDz <= CAMP_PROP_CULL_DIST_SQ;
    }

    const rowanPos = this.npcs[1].position;
    const rwDx = playerPos.x - rowanPos.x;
    const rwDz = playerPos.z - rowanPos.z;
    if (this.emeraldGlbPropsMesh) {
      this.emeraldGlbPropsMesh.visible =
        nearForge || rwDx * rwDx + rwDz * rwDz <= CAMP_PROP_CULL_DIST_SQ;
    }

    // Track nearest campfire for discovery, compact visible campfire flames, & distance-culled rising sparks
    let nearestFire: CampfireInfo | null = null;
    let nearestDistSq = Infinity;
    let visFireCount = 0;
    for (let i = 0; i < this.campfires.length; i++) {
      const fire = this.campfires[i];
      const fdx = playerPos.x - fire.position.x;
      const fdz = playerPos.z - fire.position.z;
      const dSq = fdx * fdx + fdz * fdz;
      if (dSq <= CAMPFIRE_DISCOVER_DIST_SQ && !this.discoveredCampfires.has(fire.id)) {
        this.discoverCampfire(fire.id);
      }
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearestFire = fire;
      }
      if (this.campfireFireInst && dSq <= FIRE_CULL_DIST_SQ) {
        this.campfireFireInst.setMatrixAt(visFireCount++, this.campfireMatrices[i]);
      }
    }
    if (this.campfireFireInst) {
      this.campfireFireInst.count = visFireCount;
      this.campfireFireInst.visible = visFireCount > 0;
      if (visFireCount > 0) this.campfireFireInst.instanceMatrix.needsUpdate = true;
    }

    const nearFire = nearestFire !== null && nearestDistSq <= 48 * 48;
    const showSparks = nearFire || forgeDistSq <= 48 * 48;
    this.sparks.visible = showSparks;

    if (showSparks) {
      const attr = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;

      if (nearFire && nearestFire) {
        // Campfire embers pulse brighter at night (zero PointLights)
        this.embersMat.emissiveIntensity = 1.9 + nightFactor * 1.8 + Math.sin(elapsedTime * 7.5) * 0.35;
        const ox = nearestFire.position.x;
        const oy = nearestFire.position.y;
        const oz = nearestFire.position.z;
        for (let i = 0; i < CAMP_SPARK_COUNT; i++) {
          this.sparkPhase[i] = (this.sparkPhase[i] + dt * (0.42 + (i % 5) * 0.08)) % 1.0;
          const life = this.sparkPhase[i];
          const idx = i * 3;
          const angle = i * 2.3 + elapsedTime * 1.4;
          const swirl = 0.25 + life * 0.38;
          arr[idx] = ox + Math.cos(angle) * swirl;
          arr[idx + 1] = oy + 0.18 + life * 2.35;
          arr[idx + 2] = oz + Math.sin(angle) * swirl;
        }
      } else {
        for (let i = 0; i < CAMP_SPARK_COUNT; i++) {
          arr[i * 3 + 1] = -999;
        }
      }

      if (nearForge) {
        // Subtle rising amber/cyan forge embers drifting up from the heated Runic Anvil
        const fx = this.forgePosition.x;
        const fy = this.forgePosition.y + 1.46;
        const fz = this.forgePosition.z;
        for (let i = CAMP_SPARK_COUNT; i < TOTAL_SPARK_COUNT; i++) {
          this.sparkPhase[i] = (this.sparkPhase[i] + dt * (0.34 + (i % 4) * 0.07)) % 1.0;
          const life = this.sparkPhase[i];
          const idx = i * 3;
          const angle = i * 1.9 + elapsedTime * 1.1;
          const spread = 0.14 + life * 0.42;
          arr[idx] = fx + Math.cos(angle) * spread;
          arr[idx + 1] = fy + life * 1.65;
          arr[idx + 2] = fz + Math.sin(angle) * spread;
        }
      } else {
        for (let i = CAMP_SPARK_COUNT; i < TOTAL_SPARK_COUNT; i++) {
          arr[i * 3 + 1] = -999;
        }
      }

      attr.needsUpdate = true;
    }
  }
}

import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { freezeStaticObject, mergeStaticGeometries, type StaticGeomPart } from '../core/GeometryMerge';
import {
  getTerrainHeight,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
} from './TerrainNoise';

export type NpcId = 'elowen' | 'rowan' | 'sol';
export type MarkerState = 'available' | 'active' | 'ready' | 'done';

export interface CampNpcInfo {
  id: NpcId;
  name: string;
  role: string;
  position: THREE.Vector3;
  colliderRadius: number;
}

interface CampPropCollider {
  x: number;
  z: number;
  radius: number;
}

const SPARK_COUNT = 26;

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
 * Places three friendly camp NPCs strictly on verified dry land:
 * - Warden Elowen (Watchtower Base Camp)
 * - Scout Rowan (Coastal Overlook Camp)
 * - Archivist Sol (Sunstone Ruins Camp beside a shaded desert awning near the Ancient Sun Arch)
 * Clones the loaded rigged `adventurer.glb` via `SkeletonUtils.clone` with distinct color tints & Idle animation.
 * Grounds every individual camp prop to `getTerrainHeight(x, z)` sunk slightly so corners never float.
 */
const NPC_CULL_DIST_SQ = 70 * 70;
const NPC_HALF_RATE_DIST_SQ = 30 * 30;
const FIRE_CULL_DIST_SQ = 70 * 70;

export class CampNPCs {
  public readonly npcs: CampNpcInfo[] = [];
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

  // Pre-allocated frustum culling helpers (zero per-frame allocations)
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly tmpSphere = new THREE.Sphere(new THREE.Vector3(), 2.4);

  // Campfire rising sparks (single draw call, zero PointLights)
  private readonly sparks: THREE.Points;
  private readonly sparkPos: Float32Array;
  private readonly sparkPhase = new Float32Array(SPARK_COUNT);
  private readonly fireOrigin = new THREE.Vector3();
  private readonly embersMat: THREE.MeshStandardMaterial;

  constructor(scene: THREE.Scene, particleTexture: THREE.Texture) {
    this.markerTextures = {
      available: createMarkerTexture('!', '#f2b84b', '#1a222b'),
      active: createMarkerTexture('?', '#58d9f0', '#10212b'),
      ready: createMarkerTexture('✓', '#5df0b4', '#0f2920'),
    };

    const dummy = new THREE.Object3D();

    // --- 1. Warden Elowen (Watchtower Base Camp on verified dry ground) ---
    const elowenSite = findDryCampSite(LANDMARK_X - 5.2, LANDMARK_Z + 11.2, WATER_LEVEL + 2.5, 4.0);
    const elowenPos = new THREE.Vector3(elowenSite.x, elowenSite.y, elowenSite.z);

    const elowenRoot = new THREE.Group();
    elowenRoot.position.copy(elowenPos);
    elowenRoot.rotation.y = 0.55;
    const elowenFallback = buildFallbackNpc(0x1f6f78, 0xd4a63a, 0xd8c3a5);
    elowenRoot.add(elowenFallback);
    scene.add(elowenRoot);

    // Stone campfire ring individually grounded to slope, merged into 1 draw call (no PointLight)
    const fireX = elowenSite.x + 2.2;
    const fireZ = elowenSite.z + 1.0;
    const fireY = getTerrainHeight(fireX, fireZ);
    this.fireOrigin.set(fireX, fireY, fireZ);

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9b9082, roughness: 0.92, flatShading: true });
    const ringRockGeom = new THREE.DodecahedronGeometry(0.24, 0);
    const ringParts: StaticGeomPart[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rx = fireX + Math.cos(a) * 0.72;
      const rz = fireZ + Math.sin(a) * 0.72;
      const ry = getTerrainHeight(rx, rz);
      dummy.position.set(rx, ry - 0.04, rz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1.1, 0.7, 1.0);
      dummy.updateMatrix();
      ringParts.push({ geometry: ringRockGeom, matrix: dummy.matrix.clone() });
    }
    const ringMesh = new THREE.Mesh(mergeStaticGeometries(ringParts), stoneMat);
    ringMesh.castShadow = false;
    ringMesh.receiveShadow = true;
    freezeStaticObject(ringMesh);
    scene.add(ringMesh);
    ringRockGeom.dispose();

    this.embersMat = new THREE.MeshStandardMaterial({
      color: 0xff7b33,
      emissive: 0xff6a1a,
      emissiveIntensity: 2.2,
      roughness: 0.4,
    });
    const embers = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.56, 0.24, 7), this.embersMat);
    embers.position.set(fireX, fireY + 0.01, fireZ);
    freezeStaticObject(embers);
    scene.add(embers);

    // Wooden signpost grounded cleanly into slope (merged into 1 draw call)
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7d5536, roughness: 0.88, flatShading: true });
    const postX = elowenSite.x - 1.75;
    const postZ = elowenSite.z + 1.65;
    const postY = getTerrainHeight(postX, postZ);
    const postGeom = new THREE.CylinderGeometry(0.08, 0.1, 2.35, 5);
    const boardGeom = new THREE.BoxGeometry(1.15, 0.34, 0.08);
    dummy.position.set(postX, postY + 1.02, postZ);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    const postMat4 = dummy.matrix.clone();
    dummy.position.set(postX + 0.35, postY + 1.85, postZ);
    dummy.rotation.set(0, 0.4, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    const boardMat4 = dummy.matrix.clone();
    const signpostMesh = new THREE.Mesh(
      mergeStaticGeometries([
        { geometry: postGeom, matrix: postMat4 },
        { geometry: boardGeom, matrix: boardMat4 },
      ]),
      woodMat
    );
    signpostMesh.castShadow = false;
    signpostMesh.receiveShadow = true;
    freezeStaticObject(signpostMesh);
    scene.add(signpostMesh);
    postGeom.dispose();
    boardGeom.dispose();

    // Pooled campfire rising sparks
    this.sparkPos = new Float32Array(SPARK_COUNT * 3);
    for (let i = 0; i < SPARK_COUNT; i++) {
      this.sparkPhase[i] = Math.random();
    }
    const sparkGeom = new THREE.BufferGeometry();
    sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    const sparkMat = new THREE.PointsMaterial({
      map: particleTexture,
      color: 0xffc668,
      size: 0.32,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sparks = new THREE.Points(sparkGeom, sparkMat);
    this.sparks.frustumCulled = false;
    freezeStaticObject(this.sparks);
    scene.add(this.sparks);

    // --- 2. Scout Rowan (Coastal Overlook Camp on verified dry land > WATER_LEVEL + 2.5) ---
    const rowanSite = findDryCampSite(-18, -14, WATER_LEVEL + 2.5, 4.0);
    const rowanPos = new THREE.Vector3(rowanSite.x, rowanSite.y, rowanSite.z);

    const rowanRoot = new THREE.Group();
    rowanRoot.position.copy(rowanPos);
    rowanRoot.rotation.y = 0.85;
    const rowanFallback = buildFallbackNpc(0x3a6b43, 0xb85535, 0x4f3524);
    rowanRoot.add(rowanFallback);
    scene.add(rowanRoot);

    // Small stylized A-frame canvas tent sunk slightly (-0.08m) so corners never float on slopes
    const tentX = rowanSite.x - 2.35;
    const tentZ = rowanSite.z + 1.45;
    const tentY = getTerrainHeight(tentX, tentZ);
    const tentMat = new THREE.MeshStandardMaterial({ color: 0xf0e4ca, roughness: 0.85, flatShading: true });
    const tent = new THREE.Mesh(new THREE.ConeGeometry(1.75, 2.25, 4), tentMat);
    tent.position.set(tentX, tentY + 0.96 - 0.14, tentZ);
    tent.rotation.y = 0.45;
    tent.scale.set(1.1, 1.0, 1.35);
    tent.castShadow = false;
    tent.receiveShadow = true;
    freezeStaticObject(tent);
    scene.add(tent);

    // Wooden supply crates grounded individually (sunk by 0.08m into the slope), merged into 1 draw call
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
    crateGeom.dispose();

    // --- 3. Archivist Sol (Sunstone Ruins Camp on verified flat dry ground near Ancient Sun Arch) ---
    const solSite = findDryCampSite(SUNSTONE_X - 7.5, SUNSTONE_Z + 4.5, WATER_LEVEL + 2.5, 3.5);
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
      phaseOffset: number;
    }> = [
      // Warden Elowen: deep teal & gold cloak/tunic
      { id: 'elowen', primaryHex: 0x1b6d75, accentHex: 0xe6b84c, clothHex: 0xeae2ce, phaseOffset: 0.0 },
      // Scout Rowan: warm forest green & rust scarf/tunic
      { id: 'rowan', primaryHex: 0x3b6e44, accentHex: 0xc85535, clothHex: 0xeae2ce, phaseOffset: 1.4 },
      // Archivist Sol: warm sandstone & indigo desert scholar robes
      { id: 'sol', primaryHex: 0x2f3e75, accentHex: 0xd48548, clothHex: 0xf2dfc0, phaseOffset: 2.7 },
    ];

    for (const cfg of configs) {
      const cloned = cloneSkinned(sourceScene);
      cloned.updateMatrixWorld(true);

      // Normalize height to match player explorer (~1.88m) and ground feet at y = 0
      const bbox = new THREE.Box3().setFromObject(cloned);
      const size = new THREE.Vector3();
      bbox.getSize(size);
      const scale = size.y > 0.01 ? 1.88 / size.y : 1;
      cloned.scale.setScalar(scale);

      cloned.updateMatrixWorld(true);
      const scaledBox = new THREE.Box3().setFromObject(cloned);
      cloned.position.y -= scaledBox.min.y;

      cloned.traverse((obj) => {
        if (!(obj as THREE.Mesh).isMesh) return;
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;

        // Clone material so each NPC keeps distinct stylized colors without affecting the player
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
      marker.visible = inView && this.markerEnabled[id];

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

    // Distance-cull campfire sparks & ember pulse beyond 70m
    const fdx = playerPos.x - this.fireOrigin.x;
    const fdz = playerPos.z - this.fireOrigin.z;
    const nearFire = fdx * fdx + fdz * fdz <= FIRE_CULL_DIST_SQ;
    this.sparks.visible = nearFire;

    if (nearFire) {
      // Campfire embers pulse brighter at night (zero PointLights)
      this.embersMat.emissiveIntensity = 1.9 + nightFactor * 1.8 + Math.sin(elapsedTime * 7.5) * 0.35;

      // Rising pooled campfire sparks
      const attr = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      for (let i = 0; i < SPARK_COUNT; i++) {
        this.sparkPhase[i] = (this.sparkPhase[i] + dt * (0.42 + (i % 5) * 0.08)) % 1.0;
        const life = this.sparkPhase[i];
        const idx = i * 3;
        const angle = i * 2.3 + elapsedTime * 1.4;
        const swirl = 0.25 + life * 0.38;
        arr[idx] = this.fireOrigin.x + Math.cos(angle) * swirl;
        arr[idx + 1] = this.fireOrigin.y + 0.18 + life * 2.35;
        arr[idx + 2] = this.fireOrigin.z + Math.sin(angle) * swirl;
      }
      attr.needsUpdate = true;
    }
  }
}

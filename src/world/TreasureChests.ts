import * as THREE from 'three';
import { type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { freezeStaticObject } from '../core/GeometryMerge';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import {
  type BiomeId,
  FROSTPEAK_X,
  FROSTPEAK_Z,
  getTerrainHeight,
  getTerrainSlope,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
} from './TerrainNoise';
import { getSkyIslandDeckY, SKY_ISLANDS } from './SkyIslands';

const CHEST_STORAGE_KEY = 'windcrest_chests_v1';
const CHEST_INTERACT_DIST = 3.9;
const CHEST_CULL_DIST_SQ = 36 * 36;
const SPARKLE_COUNT = 42;

export interface ChestSpot {
  id: number;
  name: string;
  biome: BiomeId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  reward: number;
}

interface ChestRuntime {
  spot: ChestSpot;
  opened: boolean;
  lidProgress: number; // 0 = closed, 1 = fully open
}

const RAW_CHEST_DEFS: ReadonlyArray<{
  id: number;
  name: string;
  biome: BiomeId;
  tx: number;
  tz: number;
  fixedY?: number;
  yaw: number;
  reward: number;
}> = [
  // --- Emerald Coast (5 Hidden Chests: 40–50 Aether Essence) ---
  { id: 0, name: 'Mossy Bluff Cache', biome: 'emerald', tx: 22, tz: -44, yaw: 0.4, reward: 40 },
  { id: 1, name: 'Watchtower Rear Alcove', biome: 'emerald', tx: LANDMARK_X + 12, tz: LANDMARK_Z - 14, yaw: -0.9, reward: 45 },
  { id: 2, name: 'Eastern Cliff Stash', biome: 'emerald', tx: 66, tz: -28, yaw: 1.8, reward: 45 },
  { id: 3, name: 'Western Meadow Reliquary', biome: 'emerald', tx: -46, tz: -28, yaw: -0.35, reward: 45 },
  { id: 4, name: 'South Cove Lookover', biome: 'emerald', tx: 18, tz: 44, yaw: 2.6, reward: 50 },

  // --- Sunstone Canyon (5 Hidden Chests: 50–60 Aether Essence) ---
  { id: 5, name: 'Sun Arch Vault', biome: 'sunstone', tx: SUNSTONE_X + 16, tz: SUNSTONE_Z + 12, yaw: -1.1, reward: 50 },
  { id: 6, name: 'Western Mesa Coffer', biome: 'sunstone', tx: 102, tz: 148, yaw: 0.7, reward: 55 },
  { id: 7, name: 'Crimson Ridge Stash', biome: 'sunstone', tx: 186, tz: 122, yaw: -2.0, reward: 55 },
  { id: 8, name: 'Ochre Canyon Alcove', biome: 'sunstone', tx: 126, tz: 192, yaw: 0.25, reward: 55 },
  { id: 9, name: 'Sunken Dune Strongbox', biome: 'sunstone', tx: 188, tz: 174, yaw: 2.3, reward: 60 },

  // --- Frostpeak Summit (5 Hidden Chests: 55–65 Aether Essence) ---
  { id: 10, name: 'Timberline Cache', biome: 'frostpeak', tx: FROSTPEAK_X + 52, tz: FROSTPEAK_Z + 42, yaw: 0.5, reward: 55 },
  { id: 11, name: 'Glacial Ledge Coffer', biome: 'frostpeak', tx: -148, tz: -162, yaw: 1.2, reward: 60 },
  { id: 12, name: 'Snowpine Hollow Chest', biome: 'frostpeak', tx: -76, tz: -182, yaw: -1.4, reward: 60 },
  { id: 13, name: 'Western Spire Reliquary', biome: 'frostpeak', tx: -162, tz: -214, yaw: 0.9, reward: 60 },
  { id: 14, name: 'Frostpeak Crown Chest', biome: 'frostpeak', tx: FROSTPEAK_X - 10, tz: FROSTPEAK_Z - 14, yaw: -0.45, reward: 65 },

  // --- Skybound Archipelago — 5 Sky Treasure Chests (+65 Aether Essence each) ---
  {
    id: 15,
    name: 'Gale Steps Sky Coffer',
    biome: 'skybound',
    tx: SKY_ISLANDS[0].x - 5.2,
    tz: SKY_ISLANDS[0].z + 3.8,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[0], SKY_ISLANDS[0].x - 5.2, SKY_ISLANDS[0].z + 3.8),
    yaw: 0.85,
    reward: 65,
  },
  {
    id: 16,
    name: 'Mossveil Floating Vault',
    biome: 'skybound',
    tx: SKY_ISLANDS[1].x + 3.8,
    tz: SKY_ISLANDS[1].z - 3.6,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[1], SKY_ISLANDS[1].x + 3.8, SKY_ISLANDS[1].z - 3.6),
    yaw: -1.35,
    reward: 65,
  },
  {
    id: 17,
    name: 'Zephyr Terrace Reliquary',
    biome: 'skybound',
    tx: SKY_ISLANDS[2].x - 3.6,
    tz: SKY_ISLANDS[2].z - 4.0,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[2], SKY_ISLANDS[2].x - 3.6, SKY_ISLANDS[2].z - 4.0),
    yaw: 0.4,
    reward: 65,
  },
  {
    id: 18,
    name: 'Aether Arch Sky Strongbox',
    biome: 'skybound',
    tx: SKY_ISLANDS[3].x + 4.4,
    tz: SKY_ISLANDS[3].z + 4.2,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[3], SKY_ISLANDS[3].x + 4.4, SKY_ISLANDS[3].z + 4.2),
    yaw: -2.2,
    reward: 65,
  },
  {
    id: 19,
    name: 'Skybound Sanctuary Chest',
    biome: 'skybound',
    tx: SKY_ISLANDS[4].x + 0.0,
    tz: SKY_ISLANDS[4].z - 9.8,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[4], SKY_ISLANDS[4].x, SKY_ISLANDS[4].z - 9.8),
    yaw: 0.0,
    reward: 65,
  },
];

/**
 * Spirals outward from (tx, tz) if needed to verify dry ground strictly above WATER_LEVEL + 2.0
 * with gentle slope so every chest sits solidly grounded with zero floating edges.
 */
function findGroundedChestSite(tx: number, tz: number): { x: number; y: number; z: number } {
  const minH = WATER_LEVEL + 2.0;
  const isGood = (x: number, z: number): boolean => {
    const h = getTerrainHeight(x, z);
    if (h < minH) return false;
    if (getTerrainSlope(x, z) > 0.34) return false;
    // Verify small 1.2m perimeter is also dry
    return (
      getTerrainHeight(x + 1.2, z) >= minH - 0.5 &&
      getTerrainHeight(x - 1.2, z) >= minH - 0.5 &&
      getTerrainHeight(x, z + 1.2) >= minH - 0.5 &&
      getTerrainHeight(x, z - 1.2) >= minH - 0.5
    );
  };

  if (isGood(tx, tz)) {
    return { x: tx, y: getTerrainHeight(tx, tz), z: tz };
  }

  for (let r = 2; r <= 28; r += 2) {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const cx = tx + Math.cos(a) * r;
      const cz = tz + Math.sin(a) * r;
      if (isGood(cx, cz)) {
        return { x: cx, y: getTerrainHeight(cx, cz), z: cz };
      }
    }
  }

  return { x: tx, y: Math.max(minH, getTerrainHeight(tx, tz)), z: tz };
}

/**
 * 20 hidden discoverable Treasure Chests (5 per biome) rendered via 2 `THREE.InstancedMesh`
 * draw calls (base + hinged lid) + 1 subtle unopened shimmer + 1 pooled sparkle burst emitter.
 * Distance-culled beyond 110m, zero extra PointLights, zero per-frame allocations.
 */
export class TreasureChests {
  public readonly total = RAW_CHEST_DEFS.length;
  private readonly scene: THREE.Object3D;
  private readonly audio: AudioManager;
  private readonly chests: ChestRuntime[] = [];

  private baseInst: THREE.InstancedMesh;
  private lidInst: THREE.InstancedMesh;
  private lidHingeLocalY = 0.52;
  private lidHingeLocalZ = -0.34;
  private chestScale = 0.82;

  // Subtle floating golden beacon glints above unopened chests (1 draw call)
  private readonly glintInst: THREE.InstancedMesh;

  // Pooled golden sparkle burst when opening a chest (1 draw call)
  private readonly burstPoints: THREE.Points;
  private readonly burstPos = new Float32Array(SPARKLE_COUNT * 3);
  private readonly burstVel = new Float32Array(SPARKLE_COUNT * 3);
  private readonly burstLife = new Float32Array(SPARKLE_COUNT);
  private burstActive = false;

  // Contextual UI button
  private readonly openBtn: HTMLButtonElement;
  private nearbyChestIndex = -1;
  private onChestOpened?: (chest: ChestSpot, openedCount: number, total: number) => void;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly baseMat4 = new THREE.Matrix4();
  private readonly hingeMat4 = new THREE.Matrix4();
  private readonly lidRotMat4 = new THREE.Matrix4();
  private readonly lidFinalMat4 = new THREE.Matrix4();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(scene: THREE.Object3D, particleTexture: THREE.Texture, audio: AudioManager) {
    this.scene = scene;
    this.audio = audio;

    const openedSet = this.loadOpenedSet();
    for (let i = 0; i < RAW_CHEST_DEFS.length; i++) {
      const def = RAW_CHEST_DEFS[i];
      const grounded =
        def.fixedY !== undefined
          ? { x: def.tx, y: def.fixedY, z: def.tz }
          : findGroundedChestSite(def.tx, def.tz);
      const isOpened = openedSet.has(def.id);
      this.chests.push({
        spot: {
          id: def.id,
          name: def.name,
          biome: def.biome,
          x: grounded.x,
          y: grounded.y,
          z: grounded.z,
          yaw: def.yaw,
          reward: def.reward,
        },
        opened: isOpened,
        lidProgress: isOpened ? 1 : 0,
      });
    }

    // Stylized fallback hinged chest (replaced seamlessly once chest.glb finishes loading)
    const fallbackWoodMat = new THREE.MeshStandardMaterial({
      color: 0x7b4c28,
      roughness: 0.78,
      flatShading: true,
    });
    const fallbackGoldMat = new THREE.MeshStandardMaterial({
      color: 0xe6b64c,
      roughness: 0.38,
      metalness: 1.0,
      flatShading: true,
    });

    const baseGeom = new THREE.BoxGeometry(1.12, 0.56, 0.72);
    baseGeom.translate(0, 0.28, 0);
    const lidGeom = new THREE.BoxGeometry(1.16, 0.28, 0.74);
    // Offset so local origin sits at the rear hinge (0, 0, 0)
    lidGeom.translate(0, 0.14, 0.37);

    this.baseInst = this.createInstanced(baseGeom, fallbackWoodMat);
    this.lidInst = this.createInstanced(lidGeom, fallbackGoldMat);
    scene.add(this.baseInst, this.lidInst);

    // Subtle floating golden diamond shimmer above unopened chests
    const glintGeom = new THREE.OctahedronGeometry(0.18, 0);
    glintGeom.scale(0.8, 1.4, 0.8);
    const glintMat = new THREE.MeshBasicMaterial({
      color: 0xffe27a,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.glintInst = this.createInstanced(glintGeom, glintMat);
    this.glintInst.renderOrder = 4;
    scene.add(this.glintInst);

    // Pooled golden sparkle fountain
    for (let i = 0; i < SPARKLE_COUNT; i++) {
      this.burstPos[i * 3 + 1] = -999;
    }
    const burstGeom = new THREE.BufferGeometry();
    burstGeom.setAttribute('position', new THREE.BufferAttribute(this.burstPos, 3));
    const burstMat = new THREE.PointsMaterial({
      map: particleTexture,
      color: 0xffdf6e,
      size: 0.48,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.burstPoints = new THREE.Points(burstGeom, burstMat);
    this.burstPoints.visible = false;
    this.burstPoints.frustumCulled = false;
    this.burstPoints.renderOrder = 6;
    freezeStaticObject(this.burstPoints);
    scene.add(this.burstPoints);

    this.openBtn = document.getElementById('btn-open-chest') as HTMLButtonElement;
    this.openBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.tryOpenNearby();
    });

    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.code !== 'KeyF') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.closest('dialog[open]') || target.tagName === 'INPUT' || target.tagName === 'BUTTON')) {
        return;
      }
      if (this.nearbyChestIndex >= 0 && !this.openBtn.hidden) {
        this.tryOpenNearby();
      }
    });
  }

  private createInstanced(geom: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh {
    const inst = new THREE.InstancedMesh(geom, mat, this.total);
    inst.castShadow = false;
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    for (let i = 0; i < this.total; i++) {
      inst.setMatrixAt(i, this.zeroMatrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    freezeStaticObject(inst);
    return inst;
  }

  /**
   * Swaps fallback chest meshes for the bundled CC0 KayKit `chest.glb` (`chest_gold` + hinged `chest_gold_lid`)
   * rendered via 2 `InstancedMesh` draw calls with exact back-hinge pivot preserved.
   */
  public applyLoadedModel(gltf: GLTF): void {
    let baseMesh: THREE.Mesh | null = null;
    let lidMesh: THREE.Mesh | null = null;

    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const name = (obj.name || '').toLowerCase();
      if (name.includes('lid') || name.includes('top')) {
        lidMesh = obj as THREE.Mesh;
      } else if (!baseMesh) {
        baseMesh = obj as THREE.Mesh;
      }
    });

    if (!baseMesh || !lidMesh) return;

    const bm = baseMesh as THREE.Mesh;
    const lm = lidMesh as THREE.Mesh;

    const baseGeom = bm.geometry.clone();
    const lidGeom = lm.geometry.clone();

    const rawMat = Array.isArray(bm.material) ? bm.material[0] : bm.material;
    const mat = rawMat.clone();
    if (mat instanceof THREE.MeshStandardMaterial) {
      mat.roughness = Math.max(0.45, mat.roughness);
      mat.metalness = mat.metalness >= 0.5 ? 1.0 : 0.0;
      mat.needsUpdate = true;
    }

    // KayKit chest_gold_lid sits directly at its rear hinge in parent chest_gold space
    this.chestScale = 0.76;
    this.lidHingeLocalY = lm.position.y;
    this.lidHingeLocalZ = lm.position.z;

    const newBase = this.createInstanced(baseGeom, mat);
    const newLid = this.createInstanced(lidGeom, mat);

    this.scene.remove(this.baseInst, this.lidInst);
    this.baseInst.geometry.dispose();
    this.lidInst.geometry.dispose();
    (this.baseInst.material as THREE.Material).dispose();
    (this.lidInst.material as THREE.Material).dispose();

    this.baseInst = newBase;
    this.lidInst = newLid;
    this.scene.add(this.baseInst, this.lidInst);
  }

  public setOnChestOpened(cb: (chest: ChestSpot, openedCount: number, total: number) => void): void {
    this.onChestOpened = cb;
  }

  public getOpenedCount(): number {
    let count = 0;
    for (let i = 0; i < this.chests.length; i++) {
      if (this.chests[i].opened) count++;
    }
    return count;
  }

  public getChestSummaries(): ReadonlyArray<{ spot: ChestSpot; opened: boolean }> {
    return this.chests;
  }

  public getClearZones(): Array<{ x: number; z: number; radius: number }> {
    return this.chests
      .filter((c) => c.spot.biome !== 'skybound')
      .map((c) => ({ x: c.spot.x, z: c.spot.z, radius: 3.6 }));
  }

  public collectContactShadows(
    shadows: { emit: (x: number, y: number, z: number, d: number, s?: number) => void },
    focusPos: THREE.Vector3
  ): void {
    const maxSq = 44 * 44;
    for (let i = 0; i < this.chests.length; i++) {
      const s = this.chests[i].spot;
      const dx = s.x - focusPos.x;
      const dz = s.z - focusPos.z;
      if (dx * dx + dz * dz <= maxSq) {
        shadows.emit(s.x, s.y, s.z, 1.55, 0.82);
      }
    }
  }

  /**
   * Writes the nearest unopened Treasure Chest within `maxDist` (3D) into `outPos` and returns its ID, or -1.
   */
  public getNearestUnopenedWithin(
    playerPos: THREE.Vector3,
    maxDist: number,
    outPos: THREE.Vector3
  ): number {
    let bestDistSq = maxDist * maxDist;
    let bestId = -1;
    for (let i = 0; i < this.chests.length; i++) {
      const c = this.chests[i];
      if (c.opened) continue;
      const s = c.spot;
      const dx = s.x - playerPos.x;
      const dy = (s.y + 0.8) - (playerPos.y + 1.0);
      const dz = s.z - playerPos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        outPos.set(s.x, s.y + 1.1, s.z);
        bestId = s.id;
      }
    }
    return bestId;
  }

  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    for (let i = 0; i < this.chests.length; i++) {
      const s = this.chests[i].spot;
      if (Math.abs(position.y - s.y) > 2.8) continue;
      const dx = position.x - s.x;
      const dz = position.z - s.z;
      const minDist = 0.78 + playerRadius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const push = (minDist - d) / d;
        position.x += dx * push;
        position.z += dz * push;
      }
    }
  }

  private tryOpenNearby(): void {
    if (this.nearbyChestIndex < 0) return;
    const c = this.chests[this.nearbyChestIndex];
    if (!c || c.opened) return;

    c.opened = true;
    this.saveOpenedSet();
    this.audio.ensureUnlocked();
    this.audio.playChestOpen();
    nativeBridge.hapticSuccess();
    this.spawnGoldenBurst(c.spot.x, c.spot.y + 0.65, c.spot.z);
    this.onChestOpened?.(c.spot, this.getOpenedCount(), this.total);
    this.nearbyChestIndex = -1;
    this.openBtn.hidden = true;
  }

  private spawnGoldenBurst(x: number, y: number, z: number): void {
    for (let i = 0; i < SPARKLE_COUNT; i++) {
      const a = (i / SPARKLE_COUNT) * Math.PI * 2 + Math.random() * 0.4;
      const spd = 1.6 + Math.random() * 3.8;
      const p3 = i * 3;
      this.burstPos[p3] = x + (Math.random() - 0.5) * 0.45;
      this.burstPos[p3 + 1] = y + Math.random() * 0.25;
      this.burstPos[p3 + 2] = z + (Math.random() - 0.5) * 0.45;
      this.burstVel[p3] = Math.cos(a) * spd;
      this.burstVel[p3 + 1] = 3.2 + Math.random() * 4.2;
      this.burstVel[p3 + 2] = Math.sin(a) * spd;
      this.burstLife[i] = 0.55 + Math.random() * 0.45;
    }
    this.burstActive = true;
    this.burstPoints.visible = true;
  }

  public update(playerPos: THREE.Vector3, dt: number, elapsedTime: number, uiBlocked: boolean): void {
    let visCount = 0;
    let glintCount = 0;
    let closestUnopened = -1;
    let closestDistSq = CHEST_INTERACT_DIST * CHEST_INTERACT_DIST;

    for (let i = 0; i < this.chests.length; i++) {
      const c = this.chests[i];
      const s = c.spot;
      const dx = playerPos.x - s.x;
      const dy = playerPos.y - s.y;
      const dz = playerPos.z - s.z;
      const distSq = dx * dx + dz * dz;
      const dist3DSq = distSq + dy * dy;

      if (c.opened && c.lidProgress < 1) {
        c.lidProgress = Math.min(1, c.lidProgress + dt * 1.75);
      }

      if (dist3DSq > CHEST_CULL_DIST_SQ) {
        continue;
      }

      if (!uiBlocked && !c.opened && distSq <= closestDistSq && Math.abs(playerPos.y - s.y) < 3.0) {
        closestDistSq = distSq;
        closestUnopened = i;
      }

      // Base transform
      this.dummy.position.set(s.x, s.y - 0.05, s.z);
      this.dummy.rotation.set(0, s.yaw, 0);
      this.dummy.scale.setScalar(this.chestScale);
      this.dummy.updateMatrix();
      this.baseMat4.copy(this.dummy.matrix);
      this.baseInst.setMatrixAt(visCount, this.baseMat4);

      // Hinged lid transform: baseMat4 * translate(0, hingeY, hingeZ) * rotateX(-openAngle)
      const t = c.lidProgress;
      const easeOut = 1 - (1 - t) * (1 - t) * (1 - t);
      const openAngle = easeOut * 1.78; // ~102 deg smooth opening swing
      this.hingeMat4.makeTranslation(0, this.lidHingeLocalY, this.lidHingeLocalZ);
      this.lidRotMat4.makeRotationX(-openAngle);
      this.lidFinalMat4.copy(this.baseMat4).multiply(this.hingeMat4).multiply(this.lidRotMat4);
      this.lidInst.setMatrixAt(visCount, this.lidFinalMat4);
      visCount++;

      // Subtle floating golden glint above nearby unopened chests
      if (!c.opened && distSq <= 36 * 36) {
        this.dummy.position.set(s.x, s.y + 1.45 + Math.sin(elapsedTime * 3.1 + i) * 0.14, s.z);
        this.dummy.rotation.set(0, elapsedTime * 2.2 + i, 0);
        const pulse = 0.85 + Math.sin(elapsedTime * 4.5 + i) * 0.18;
        this.dummy.scale.setScalar(pulse);
        this.dummy.updateMatrix();
        this.glintInst.setMatrixAt(glintCount++, this.dummy.matrix);
      }
    }

    this.baseInst.count = visCount;
    this.lidInst.count = visCount;
    this.glintInst.count = glintCount;
    this.baseInst.visible = visCount > 0;
    this.lidInst.visible = visCount > 0;
    this.glintInst.visible = glintCount > 0;
    if (visCount > 0) {
      this.baseInst.instanceMatrix.needsUpdate = true;
      this.lidInst.instanceMatrix.needsUpdate = true;
    }
    if (glintCount > 0) {
      this.glintInst.instanceMatrix.needsUpdate = true;
    }

    this.nearbyChestIndex = closestUnopened;
    const showBtn = closestUnopened >= 0;
    if (this.openBtn.hidden === showBtn) {
      this.openBtn.hidden = !showBtn;
    }

    // Update pooled golden sparkle burst
    if (this.burstActive) {
      let alive = 0;
      const attr = this.burstPoints.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < SPARKLE_COUNT; i++) {
        if (this.burstLife[i] <= 0) {
          this.burstPos[i * 3 + 1] = -999;
          continue;
        }
        this.burstLife[i] -= dt;
        if (this.burstLife[i] <= 0) {
          this.burstPos[i * 3 + 1] = -999;
          continue;
        }
        alive++;
        const p3 = i * 3;
        this.burstVel[p3 + 1] -= 9.5 * dt;
        this.burstPos[p3] += this.burstVel[p3] * dt;
        this.burstPos[p3 + 1] += this.burstVel[p3 + 1] * dt;
        this.burstPos[p3 + 2] += this.burstVel[p3 + 2] * dt;
      }
      attr.needsUpdate = true;
      if (alive === 0) {
        this.burstActive = false;
        this.burstPoints.visible = false;
      }
    }
  }

  private loadOpenedSet(): Set<number> {
    const out = new Set<number>();
    try {
      const raw = localStorage.getItem(CHEST_STORAGE_KEY);
      if (!raw) return out;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const id of arr) {
          if (typeof id === 'number' && Number.isInteger(id)) out.add(id);
        }
      }
    } catch {
      // Ignore storage errors
    }
    return out;
  }

  private saveOpenedSet(): void {
    try {
      const ids: number[] = [];
      for (let i = 0; i < this.chests.length; i++) {
        if (this.chests[i].opened) ids.push(this.chests[i].spot.id);
      }
      localStorage.setItem(CHEST_STORAGE_KEY, JSON.stringify(ids));
    } catch {
      // Ignore storage errors
    }
  }
}

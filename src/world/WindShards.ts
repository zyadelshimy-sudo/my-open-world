import * as THREE from 'three';
import { freezeStaticObject } from '../core/GeometryMerge';
import {
  FROSTPEAK_X,
  FROSTPEAK_Z,
  getTerrainHeight,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
} from './TerrainNoise';
import { getSkyIslandDeckY, SKY_ISLANDS } from './SkyIslands';

const STORAGE_KEY = 'windcrest_collected_shards_v1';
const PICKUP_RADIUS = 2.75;
const BURST_PARTICLES = 48;
const SHARD_CULL_DIST_SQ = 110 * 110;

export interface ShardSpot {
  id: number;
  x: number;
  z: number;
  onTower?: boolean;
  fixedY?: number;
  yOffset?: number;
  noPedestal?: boolean;
}

// 30 deterministic scenic Wind Shard vantage points across all 4 biomes:
// IDs 0..23 preserved verbatim so existing localStorage saves remain 100% intact.
const SHARD_SPOTS: readonly ShardSpot[] = [
  // --- Emerald Coast (0..11) ---
  { id: 0, x: LANDMARK_X - 1.5, z: LANDMARK_Z + 4.3, onTower: true }, // Watchtower landing by glowing archway
  { id: 1, x: 14, z: -26 }, // Scenic path overlook near spawn
  { id: 2, x: -24, z: -22 }, // Western coastal meadow
  { id: 3, x: 46, z: -18 }, // Eastern grassy ridge
  { id: 4, x: -48, z: -54 }, // Northwest cliffside bluff
  { id: 5, x: 64, z: -58 }, // Northeast highland plateau
  { id: 6, x: 8, z: -102 }, // Far north ridge behind watchtower
  { id: 7, x: -16, z: 34 }, // Southern sunlit clearing
  { id: 8, x: 38, z: 28 }, // Southeast shore point
  { id: 9, x: -62, z: 10 }, // Far west peninsula
  { id: 10, x: 78, z: -6 }, // Far east lookout stone
  { id: 11, x: -34, z: -96 }, // Distant northwest sanctuary

  // --- Sunstone Canyon (12..17) ---
  { id: 12, x: SUNSTONE_X, z: SUNSTONE_Z, yOffset: 0.72, noPedestal: true }, // Under the Ancient Sun Arch dais
  { id: 13, x: 109, z: 137 }, // Western sandstone mesa
  { id: 14, x: 179, z: 109 }, // Northern sandstone mesa
  { id: 15, x: 109, z: 179 }, // Southwest terracotta mesa
  { id: 16, x: 160, z: 200 }, // Sheltered southern canyon alcove
  { id: 17, x: 200, z: 180 }, // Eastern canyon floor alcove

  // --- Frostpeak Summit (18..23) ---
  { id: 18, x: FROSTPEAK_X + 44, z: FROSTPEAK_Z + 52, yOffset: 14.5, noPedestal: true }, // Perched above Thermal Updraft 1
  { id: 19, x: FROSTPEAK_X + 26, z: FROSTPEAK_Z + 32, yOffset: 15.5, noPedestal: true }, // Perched above Thermal Updraft 2
  { id: 20, x: -151, z: -146 }, // Snow-dusted pine slope
  { id: 21, x: -163, z: -206 }, // Western glacial ridge
  { id: 22, x: -103, z: -230 }, // Northern alpine peak crest
  { id: 23, x: -67, z: -206 }, // Eastern frost ridge overlook

  // --- Skybound Archipelago — 6 Floating Sky Island Shards (24..29) ---
  {
    id: 24,
    x: SKY_ISLANDS[0].x + 2.0,
    z: SKY_ISLANDS[0].z - 2.5,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[0], SKY_ISLANDS[0].x + 2.0, SKY_ISLANDS[0].z - 2.5),
  },
  {
    id: 25,
    x: SKY_ISLANDS[1].x - 1.8,
    z: SKY_ISLANDS[1].z + 2.2,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[1], SKY_ISLANDS[1].x - 1.8, SKY_ISLANDS[1].z + 2.2),
  },
  {
    id: 26,
    x: SKY_ISLANDS[2].x + 2.4,
    z: SKY_ISLANDS[2].z + 1.5,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[2], SKY_ISLANDS[2].x + 2.4, SKY_ISLANDS[2].z + 1.5),
  },
  {
    id: 27,
    x: SKY_ISLANDS[3].x - 2.5,
    z: SKY_ISLANDS[3].z - 1.8,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[3], SKY_ISLANDS[3].x - 2.5, SKY_ISLANDS[3].z - 1.8),
  },
  {
    id: 28,
    x: SKY_ISLANDS[4].x,
    z: SKY_ISLANDS[4].z,
    fixedY: SKY_ISLANDS[4].topY + 0.72,
    noPedestal: true,
  },
  {
    id: 29,
    x: SKY_ISLANDS[5].x - 1.2,
    z: SKY_ISLANDS[5].z + 1.6,
    fixedY: getSkyIslandDeckY(SKY_ISLANDS[5], SKY_ISLANDS[5].x - 1.2, SKY_ISLANDS[5].z + 1.6),
  },
];

/**
 * 30 collectible Wind Shards across all 4 biomes rendered with only 4 draw calls total:
 * - InstancedMesh crystals
 * - InstancedMesh tall translucent sky pillars
 * - InstancedMesh small stone shrine pedestals
 * - Single pooled THREE.Points pickup burst emitter
 * Zero per-frame object allocations; progress persisted in localStorage.
 */
export class WindShards {
  public readonly total = SHARD_SPOTS.length;
  private readonly collected: boolean[] = new Array(SHARD_SPOTS.length).fill(false);
  private readonly crystalVisible: boolean[] = new Array(SHARD_SPOTS.length).fill(true);
  private readonly pillarVisible: boolean[] = new Array(SHARD_SPOTS.length).fill(true);
  private readonly basePositions: THREE.Vector3[] = [];
  private collectedCount = 0;

  private readonly crystals: THREE.InstancedMesh;
  private readonly pillars: THREE.InstancedMesh;
  private readonly pedestals: THREE.InstancedMesh;

  // Pooled burst particles
  private readonly burstPoints: THREE.Points;
  private readonly burstPos: Float32Array;
  private readonly burstVel: Float32Array;
  private readonly burstLife = new Float32Array(BURST_PARTICLES);
  private burstActive = false;

  // Pre-allocated scratch math objects
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  private onCollectCallback?: (collected: number, total: number) => void;

  constructor(scene: THREE.Scene, particleTexture: THREE.Texture) {
    this.loadProgress();

    // Precompute grounded positions above terrain (or tower deck / sky island / updraft height)
    for (let i = 0; i < SHARD_SPOTS.length; i++) {
      const s = SHARD_SPOTS[i];
      let y = s.fixedY !== undefined ? s.fixedY : getTerrainHeight(s.x, s.z);
      if (s.onTower) {
        y = getTerrainHeight(LANDMARK_X, LANDMARK_Z) + 2.05;
      } else if (s.fixedY === undefined && y < WATER_LEVEL + 0.6) {
        y = WATER_LEVEL + 0.6;
      }
      if (s.yOffset) {
        y += s.yOffset;
      }
      this.basePositions.push(new THREE.Vector3(s.x, y, s.z));
    }

    // 1. Faceted floating cyan-gold Wind Shard crystal
    const crystalGeom = new THREE.OctahedronGeometry(0.55, 0);
    crystalGeom.scale(0.68, 1.55, 0.68);
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x7efcf0,
      emissive: 0x35d6c5,
      emissiveIntensity: 1.55,
      roughness: 0.15,
      metalness: 0.15,
      flatShading: true,
    });
    this.crystals = new THREE.InstancedMesh(crystalGeom, crystalMat, this.total);
    this.crystals.frustumCulled = false;

    // 2. Tall soft translucent light pillar for distant horizon spotting
    const pillarGeom = new THREE.CylinderGeometry(0.28, 0.72, 22, 8, 1, true);
    pillarGeom.translate(0, 11, 0);
    const pillarMat = new THREE.MeshBasicMaterial({
      color: 0x9ef7ea,
      transparent: true,
      opacity: 0.13,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.pillars = new THREE.InstancedMesh(pillarGeom, pillarMat, this.total);
    this.pillars.frustumCulled = false;
    this.pillars.renderOrder = 3;

    // 3. Small weathered stone shrine pedestal beneath each open-world shard
    const pedestalGeom = new THREE.CylinderGeometry(0.85, 1.12, 0.46, 6);
    pedestalGeom.translate(0, 0.16, 0);
    const pedestalMat = new THREE.MeshStandardMaterial({
      color: 0xc8bba4,
      roughness: 0.92,
      flatShading: true,
    });
    this.pedestals = new THREE.InstancedMesh(pedestalGeom, pedestalMat, this.total);
    this.pedestals.receiveShadow = true;
    this.pedestals.frustumCulled = false;

    for (let i = 0; i < this.total; i++) {
      const p = this.basePositions[i];
      if (!SHARD_SPOTS[i].onTower && !SHARD_SPOTS[i].noPedestal) {
        this.dummy.position.set(p.x, p.y - 0.1, p.z);
        this.dummy.rotation.set(0, i * 0.7, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.pedestals.setMatrixAt(i, this.dummy.matrix);
      } else {
        this.pedestals.setMatrixAt(i, this.zeroMatrix);
      }

      if (this.collected[i]) {
        this.crystals.setMatrixAt(i, this.zeroMatrix);
        this.pillars.setMatrixAt(i, this.zeroMatrix);
        this.crystalVisible[i] = false;
        this.pillarVisible[i] = false;
      } else {
        this.dummy.position.set(p.x, p.y + 1.5, p.z);
        this.dummy.rotation.set(0, i * 0.5, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.crystals.setMatrixAt(i, this.dummy.matrix);
        this.dummy.position.set(p.x, p.y + 0.1, p.z);
        this.dummy.updateMatrix();
        this.pillars.setMatrixAt(i, this.dummy.matrix);
      }
    }
    this.pedestals.instanceMatrix.needsUpdate = true;
    this.crystals.instanceMatrix.needsUpdate = true;
    this.pillars.instanceMatrix.needsUpdate = true;

    freezeStaticObject(this.pedestals);
    freezeStaticObject(this.crystals);
    freezeStaticObject(this.pillars);
    scene.add(this.pedestals, this.crystals, this.pillars);

    // 4. Pooled pickup burst particles
    this.burstPos = new Float32Array(BURST_PARTICLES * 3);
    this.burstVel = new Float32Array(BURST_PARTICLES * 3);
    const burstGeom = new THREE.BufferGeometry();
    burstGeom.setAttribute('position', new THREE.BufferAttribute(this.burstPos, 3));
    const burstMat = new THREE.PointsMaterial({
      map: particleTexture,
      color: 0xb0fff2,
      size: 0.55,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.burstPoints = new THREE.Points(burstGeom, burstMat);
    this.burstPoints.visible = false;
    this.burstPoints.frustumCulled = false;
    freezeStaticObject(this.burstPoints);
    scene.add(this.burstPoints);
  }

  public setOnCollect(cb: (collected: number, total: number) => void): void {
    this.onCollectCallback = cb;
    cb(this.collectedCount, this.total);
  }

  public getCollectedCount(): number {
    return this.collectedCount;
  }

  public getSpots(): readonly ShardSpot[] {
    return SHARD_SPOTS;
  }

  public isCollected(index: number): boolean {
    return Boolean(this.collected[index]);
  }

  /**
   * Writes the nearest uncollected shard position into `outPos` (preferring same altitude tier).
   * Returns `false` if all 30 shards have been collected.
   */
  public getNearestUncollected(playerPos: THREE.Vector3, outPos: THREE.Vector3): boolean {
    let bestDistSq = Infinity;
    let found = false;
    for (let i = 0; i < this.total; i++) {
      if (this.collected[i]) continue;
      const p = this.basePositions[i];
      const dx = p.x - playerPos.x;
      const dy = p.y - playerPos.y;
      const dz = p.z - playerPos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        outPos.copy(p);
        found = true;
      }
    }
    return found;
  }

  /**
   * Writes the nearest uncollected Wind Shard within `maxDist` (3D) into `outPos` and returns its ID, or -1.
   */
  public getNearestUncollectedWithin(
    playerPos: THREE.Vector3,
    maxDist: number,
    outPos: THREE.Vector3
  ): number {
    let bestDistSq = maxDist * maxDist;
    let bestId = -1;
    for (let i = 0; i < this.total; i++) {
      if (this.collected[i]) continue;
      const p = this.basePositions[i];
      const dx = p.x - playerPos.x;
      const dy = (p.y + 1.5) - (playerPos.y + 1.0);
      const dz = p.z - playerPos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        outPos.set(p.x, p.y + 1.65, p.z);
        bestId = SHARD_SPOTS[i].id;
      }
    }
    return bestId;
  }

  public update(
    playerPos: THREE.Vector3,
    cameraYaw: number,
    dt: number,
    elapsedTime: number,
    nightFactor = 0
  ): void {
    let crystalsDirty = false;
    let pillarsDirty = false;
    let anyCrystalVisible = false;
    let anyPillarVisible = false;

    // Camera horizontal forward vector = (-sin(yaw), -cos(yaw))
    const fwdX = -Math.sin(cameraYaw);
    const fwdZ = -Math.cos(cameraYaw);

    for (let i = 0; i < this.total; i++) {
      if (this.collected[i]) continue;
      const p = this.basePositions[i];

      const dx = playerPos.x - p.x;
      const dz = playerPos.z - p.z;
      const dyCull = playerPos.y - p.y;
      const distSq = dx * dx + dz * dz;
      const dist3DSq = distSq + dyCull * dyCull;

      // Distance-cull Wind Shards & light pillars beyond 110m (3D)
      if (dist3DSq > SHARD_CULL_DIST_SQ) {
        if (this.crystalVisible[i]) {
          this.crystals.setMatrixAt(i, this.zeroMatrix);
          this.crystalVisible[i] = false;
          crystalsDirty = true;
        }
        if (this.pillarVisible[i]) {
          this.pillars.setMatrixAt(i, this.zeroMatrix);
          this.pillarVisible[i] = false;
          pillarsDirty = true;
        }
        continue;
      }

      // Pickup distance check (works walking, jumping, or gliding near the shard)
      const dy = playerPos.y + 1.0 - (p.y + 1.5);
      if (distSq < PICKUP_RADIUS * PICKUP_RADIUS && Math.abs(dy) < 3.4) {
        this.collectShard(i, p);
        this.crystalVisible[i] = false;
        this.pillarVisible[i] = false;
        crystalsDirty = true;
        pillarsDirty = true;
        continue;
      }

      // Cull translucent light pillars behind camera (zero allocations)
      const toX = p.x - playerPos.x;
      const toZ = p.z - playerPos.z;
      const showPillar = toX * fwdX + toZ * fwdZ > -10;
      if (showPillar) {
        anyPillarVisible = true;
        if (!this.pillarVisible[i]) {
          this.dummy.position.set(p.x, p.y + 0.1, p.z);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          this.pillars.setMatrixAt(i, this.dummy.matrix);
          this.pillarVisible[i] = true;
          pillarsDirty = true;
        }
      } else if (this.pillarVisible[i]) {
        this.pillars.setMatrixAt(i, this.zeroMatrix);
        this.pillarVisible[i] = false;
        pillarsDirty = true;
      }

      // Gentle floating spin animation for visible shards within 110m
      anyCrystalVisible = true;
      this.crystalVisible[i] = true;
      const bob = Math.sin(elapsedTime * 2.1 + i * 0.9) * 0.32;
      this.dummy.position.set(p.x, p.y + 1.65 + bob, p.z);
      this.dummy.rotation.set(0.15 * Math.sin(elapsedTime + i), elapsedTime * 1.45 + i, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.crystals.setMatrixAt(i, this.dummy.matrix);
      crystalsDirty = true;
    }

    this.crystals.visible = anyCrystalVisible;
    this.pillars.visible = anyPillarVisible;

    if (anyCrystalVisible) {
      (this.crystals.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.55 + nightFactor * 1.6;
    }
    if (anyPillarVisible) {
      (this.pillars.material as THREE.MeshBasicMaterial).opacity = 0.13 + nightFactor * 0.11;
    }

    if (crystalsDirty) {
      this.crystals.instanceMatrix.needsUpdate = true;
    }
    if (pillarsDirty) {
      this.pillars.instanceMatrix.needsUpdate = true;
    }

    // Update pooled burst particles if active
    if (this.burstActive) {
      let anyAlive = false;
      const attr = this.burstPoints.geometry.attributes.position as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      for (let i = 0; i < BURST_PARTICLES; i++) {
        if (this.burstLife[i] <= 0) continue;
        this.burstLife[i] -= dt;
        if (this.burstLife[i] <= 0) {
          arr[i * 3 + 1] = -999;
          continue;
        }
        anyAlive = true;
        const idx = i * 3;
        arr[idx] += this.burstVel[idx] * dt;
        arr[idx + 1] += this.burstVel[idx + 1] * dt;
        arr[idx + 2] += this.burstVel[idx + 2] * dt;
        this.burstVel[idx + 1] -= 4.2 * dt; // Gentle float-down
      }
      attr.needsUpdate = true;
      if (!anyAlive) {
        this.burstActive = false;
        this.burstPoints.visible = false;
      }
    }
  }

  private collectShard(index: number, pos: THREE.Vector3): void {
    this.collected[index] = true;
    this.collectedCount++;
    this.crystals.setMatrixAt(index, this.zeroMatrix);
    this.pillars.setMatrixAt(index, this.zeroMatrix);
    this.crystals.instanceMatrix.needsUpdate = true;
    this.pillars.instanceMatrix.needsUpdate = true;

    this.spawnBurst(pos.x, pos.y + 1.65, pos.z);
    this.saveProgress();
    if (this.onCollectCallback) {
      this.onCollectCallback(this.collectedCount, this.total);
    }
  }

  private spawnBurst(x: number, y: number, z: number): void {
    const attr = this.burstPoints.geometry.attributes.position as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < BURST_PARTICLES; i++) {
      const idx = i * 3;
      const angle = (i / BURST_PARTICLES) * Math.PI * 2 + Math.random() * 0.4;
      const speed = 2.4 + Math.random() * 4.2;
      arr[idx] = x;
      arr[idx + 1] = y;
      arr[idx + 2] = z;
      this.burstVel[idx] = Math.cos(angle) * speed;
      this.burstVel[idx + 1] = 2.2 + Math.random() * 4.0;
      this.burstVel[idx + 2] = Math.sin(angle) * speed;
      this.burstLife[i] = 0.55 + Math.random() * 0.45;
    }
    attr.needsUpdate = true;
    this.burstPoints.visible = true;
    this.burstActive = true;
  }

  private loadProgress(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const ids = JSON.parse(raw);
      if (!Array.isArray(ids)) return;
      let count = 0;
      for (const id of ids) {
        if (typeof id === 'number' && id >= 0 && id < this.total && !this.collected[id]) {
          this.collected[id] = true;
          count++;
        }
      }
      this.collectedCount = count;
    } catch {
      // Ignore storage errors (private browsing, etc.)
    }
  }

  private saveProgress(): void {
    try {
      const ids: number[] = [];
      for (let i = 0; i < this.total; i++) {
        if (this.collected[i]) ids.push(i);
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
    } catch {
      // Ignore storage errors
    }
  }
}

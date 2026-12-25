import * as THREE from 'three';
import { createSeededRng } from '../core/MathUtils';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { type SubMeshPart } from '../core/AssetLoader';
import { createGrassMaterial } from '../shaders/grassShader';
import { FOG_COLOR, FOG_DENSITY, FOG_DENSITY_PERFORMANCE, SUN_DIRECTION } from '../core/Engine';
import { freezeStaticObject } from '../core/GeometryMerge';
import {
  getTerrainHeight,
  getTerrainSlope,
  getTrailFactor,
  LANDMARK_X,
  LANDMARK_Z,
  SPAWN_X,
  SPAWN_Z,
  WATER_LEVEL,
  sampleTerrainColor,
} from './TerrainNoise';
import {
  createBoulderGeometry,
  createBushGeometry,
  createGrassTuftGeometry,
  createRuinGeometry,
  createTreeCanopyGeometry,
  createTreeTrunkGeometry,
  createWildflowerGeometry,
} from './PropGeometries';

export const CHUNK_SIZE = 64;
export const CHUNK_GRID_RADIUS = 2; // 5x5 = 25 active chunks
const MAX_ACTIVE_CHUNKS = (CHUNK_GRID_RADIUS * 2 + 1) ** 2; // 25
const TERRAIN_SEGMENTS = 24;

// Per-chunk instance caps (global pool size = cap * 25 chunks)
const MAX_TREES_PER_CHUNK = 6;
const MAX_BOULDERS_PER_CHUNK = 6;
const MAX_BUSHES_PER_CHUNK = 5;
const MAX_RUINS_PER_CHUNK = 2;
const MAX_GRASS_PER_CHUNK = 140;
const MAX_FLOWERS_PER_CHUNK = 24;

export interface CircleCollider {
  x: number;
  z: number;
  radius: number;
}

interface ActiveChunk {
  key: string;
  cx: number;
  cz: number;
  slot: number;
  mesh: THREE.Mesh;
  colliders: CircleCollider[];
}

interface PendingCoord {
  key: string;
  cx: number;
  cz: number;
  distSq: number;
}

/**
 * Streams 64×64-unit terrain chunks in a 5×5 grid around the player.
 * - Stores per-chunk `{ x, z, radius }` colliders for every tree trunk, boulder, and ruin
 *   and removes them cleanly when the chunk unloads.
 * - Supports hot-swapping procedural fallback pools for real sculpted CC0 `.glb` submeshes
 *   rendered via `THREE.InstancedMesh` so draw calls stay well under 100.
 */
function createLambertEquivalent(mat: THREE.Material): THREE.Material {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
  return new THREE.MeshLambertMaterial({
    color: mat.color.clone(),
    map: mat.map,
    vertexColors: mat.vertexColors,
    flatShading: mat.flatShading,
    side: mat.side,
    transparent: mat.transparent,
    opacity: mat.opacity,
    alphaTest: mat.alphaTest,
    depthWrite: mat.depthWrite,
    emissive: mat.emissive.clone(),
    emissiveIntensity: mat.emissiveIntensity,
  });
}

export class ChunkManager {
  private readonly scene: THREE.Scene;
  private readonly terrainMaterialStandard: THREE.MeshStandardMaterial;
  private readonly terrainMaterialLambert: THREE.MeshLambertMaterial;
  private useLightweightMaterials = false;
  private readonly poolMaterialPairs = new Map<
    THREE.InstancedMesh,
    { standard: THREE.Material; lambert: THREE.Material }
  >();

  private readonly activeChunks = new Map<string, ActiveChunk>();
  private readonly freeSlots: number[] = [];
  private readonly geometryPool: THREE.BufferGeometry[] = [];
  private readonly pendingQueue: PendingCoord[] = [];
  private readonly desiredKeys = new Set<string>();

  // Saved transform matrices for each prop category so GLB swaps reuse exact placement
  private readonly treeCountTotal = MAX_ACTIVE_CHUNKS * MAX_TREES_PER_CHUNK;
  private readonly boulderCountTotal = MAX_ACTIVE_CHUNKS * MAX_BOULDERS_PER_CHUNK;
  private readonly bushCountTotal = MAX_ACTIVE_CHUNKS * MAX_BUSHES_PER_CHUNK;

  private treePools: THREE.InstancedMesh[] = [];
  private boulderPools: THREE.InstancedMesh[] = [];
  private bushPools: THREE.InstancedMesh[] = [];
  private readonly ruins: THREE.InstancedMesh;
  private readonly grass: THREE.InstancedMesh;
  private readonly wildflowers: THREE.InstancedMesh;

  private readonly treeMatrices: THREE.Matrix4[] = [];
  private readonly boulderMatrices: THREE.Matrix4[] = [];
  private readonly bushMatrices: THREE.Matrix4[] = [];

  private readonly grassUniforms: {
    uTime: { value: number };
    uPlayerPos: { value: THREE.Vector3 };
    uSunDir: { value: THREE.Vector3 };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
  };

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly dummyObj = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly scratchColor = new THREE.Color();
  private readonly whiteColor = new THREE.Color(0xffffff);
  private readonly canopyPalette = [
    new THREE.Color(0x5da446),
    new THREE.Color(0x74b247),
    new THREE.Color(0x88b849),
    new THREE.Color(0x4f9246),
    new THREE.Color(0xcfa046),
  ];
  private readonly bushPalette = [
    new THREE.Color(0x559642),
    new THREE.Color(0x70a947),
    new THREE.Color(0x8bb44e),
  ];
  private readonly grassPalette = [
    new THREE.Color(0x69a44b),
    new THREE.Color(0x7fb04c),
    new THREE.Color(0x95bc50),
    new THREE.Color(0x5c9846),
  ];
  private readonly boulderPalette = [
    new THREE.Color(0xb9a892),
    new THREE.Color(0x9da085),
    new THREE.Color(0xc8b9a2),
  ];
  private readonly flowerPalette = [
    new THREE.Color(0xfce36d),
    new THREE.Color(0xf7f1e3),
    new THREE.Color(0xf28b66),
    new THREE.Color(0xb8a3e8),
  ];

  private lastCenterCx = Number.NaN;
  private lastCenterCz = Number.NaN;
  private activeGridRadius = CHUNK_GRID_RADIUS;

  constructor(scene: THREE.Scene, textures: ProceduralTextureSet) {
    this.scene = scene;

    this.terrainMaterialStandard = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.terrainDetailMap,
      bumpMap: textures.terrainBump,
      bumpScale: 0.08,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.terrainMaterialLambert = new THREE.MeshLambertMaterial({
      vertexColors: true,
      map: textures.terrainDetailMap,
    });

    for (let i = MAX_ACTIVE_CHUNKS - 1; i >= 0; i--) {
      this.freeSlots.push(i);
    }

    for (let i = 0; i < this.treeCountTotal; i++) this.treeMatrices.push(this.zeroMatrix.clone());
    for (let i = 0; i < this.boulderCountTotal; i++) this.boulderMatrices.push(this.zeroMatrix.clone());
    for (let i = 0; i < this.bushCountTotal; i++) this.bushMatrices.push(this.zeroMatrix.clone());

    // Initial lightweight procedural pools (automatically replaced once .glb files finish loading)
    const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
    const canopyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, flatShading: true });
    const rockMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.08,
      roughness: 0.92,
      flatShading: true,
    });
    const ruinMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.12,
      roughness: 0.9,
      metalness: 0.04,
      flatShading: true,
    });
    const flowerMat = new THREE.MeshStandardMaterial({ roughness: 0.72, flatShading: true });

    const grassShader = createGrassMaterial(SUN_DIRECTION, FOG_COLOR, FOG_DENSITY);
    this.grassUniforms = grassShader.uniforms;

    this.treePools = [
      this.createInstancedPool(createTreeTrunkGeometry(), trunkMat, this.treeCountTotal, true, true),
      this.createInstancedPool(createTreeCanopyGeometry(), canopyMat, this.treeCountTotal, true, true),
    ];
    this.boulderPools = [
      this.createInstancedPool(createBoulderGeometry(), rockMat, this.boulderCountTotal, false, true),
    ];
    this.bushPools = [
      this.createInstancedPool(createBushGeometry(), canopyMat.clone(), this.bushCountTotal, false, true),
    ];
    this.ruins = this.createInstancedPool(
      createRuinGeometry(),
      ruinMat,
      MAX_ACTIVE_CHUNKS * MAX_RUINS_PER_CHUNK,
      true,
      true
    );
    this.grass = this.createInstancedPool(
      createGrassTuftGeometry(),
      grassShader.material,
      MAX_ACTIVE_CHUNKS * MAX_GRASS_PER_CHUNK,
      false,
      false
    );
    this.wildflowers = this.createInstancedPool(
      createWildflowerGeometry(),
      flowerMat,
      MAX_ACTIVE_CHUNKS * MAX_FLOWERS_PER_CHUNK,
      false,
      false
    );

    for (const pool of [
      ...this.treePools,
      ...this.boulderPools,
      ...this.bushPools,
      this.ruins,
      this.wildflowers,
    ]) {
      const stdMat = pool.material as THREE.Material;
      this.poolMaterialPairs.set(pool, {
        standard: stdMat,
        lambert: createLambertEquivalent(stdMat),
      });
    }

    this.scene.add(
      ...this.treePools,
      ...this.boulderPools,
      ...this.bushPools,
      this.ruins,
      this.grass,
      this.wildflowers
    );
  }

  /**
   * Swaps procedural fallback instanced meshes for sculpted `.glb` submeshes
   * while preserving every already-streamed chunk's exact transform matrices.
   */
  public applySculptedPool(
    kind: 'tree' | 'boulder' | 'bush',
    parts: SubMeshPart[],
    castShadow: boolean,
    receiveShadow: boolean
  ): void {
    if (parts.length === 0) return;

    const oldPools =
      kind === 'tree' ? this.treePools : kind === 'boulder' ? this.boulderPools : this.bushPools;
    const matrices =
      kind === 'tree' ? this.treeMatrices : kind === 'boulder' ? this.boulderMatrices : this.bushMatrices;
    const count = matrices.length;

    const newPools: THREE.InstancedMesh[] = parts.map((part) => {
      const lambertMat = createLambertEquivalent(part.material);
      const activeMat = this.useLightweightMaterials ? lambertMat : part.material;
      const inst = new THREE.InstancedMesh(part.geometry, activeMat, count);
      inst.castShadow = castShadow;
      inst.receiveShadow = receiveShadow;
      inst.frustumCulled = false;
      for (let i = 0; i < count; i++) {
        inst.setMatrixAt(i, matrices[i]);
      }
      inst.instanceMatrix.needsUpdate = true;
      freezeStaticObject(inst);
      this.poolMaterialPairs.set(inst, {
        standard: part.material,
        lambert: lambertMat,
      });
      this.scene.add(inst);
      return inst;
    });

    for (const old of oldPools) {
      this.scene.remove(old);
      old.geometry.dispose();
      const pair = this.poolMaterialPairs.get(old);
      if (pair) {
        pair.standard.dispose();
        if (pair.lambert !== pair.standard) pair.lambert.dispose();
        this.poolMaterialPairs.delete(old);
      }
    }

    if (kind === 'tree') this.treePools = newPools;
    else if (kind === 'boulder') this.boulderPools = newPools;
    else this.bushPools = newPools;
  }

  private createInstancedPool(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    count: number,
    castShadow: boolean,
    receiveShadow: boolean
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.frustumCulled = false;

    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, this.zeroMatrix);
      mesh.setColorAt(i, this.whiteColor);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    freezeStaticObject(mesh);
    return mesh;
  }

  /**
   * Resolves smooth circle-vs-circle pushback against every tree trunk, boulder, and ruin
   * in the player's current chunk and neighboring chunks (zero allocations).
   */
  public resolveCircleCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    const baseCx = Math.floor(position.x / CHUNK_SIZE);
    const baseCz = Math.floor(position.z / CHUNK_SIZE);

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const key = `${baseCx + dx},${baseCz + dz}`;
        const chunk = this.activeChunks.get(key);
        if (!chunk) continue;

        const list = chunk.colliders;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          const ox = position.x - c.x;
          const oz = position.z - c.z;
          const minDist = c.radius + playerRadius;
          const distSq = ox * ox + oz * oz;

          if (distSq < minDist * minDist && distSq > 0.00001) {
            const dist = Math.sqrt(distSq);
            const push = (minDist - dist) / dist;
            position.x += ox * push;
            position.z += oz * push;
          }
        }
      }
    }
  }

  public prewarmAround(x: number, z: number): void {
    const centerCx = Math.floor(x / CHUNK_SIZE);
    const centerCz = Math.floor(z / CHUNK_SIZE);
    this.updateDesiredGrid(centerCx, centerCz);

    let built = 0;
    while (this.pendingQueue.length > 0 && built < 9) {
      const next = this.pendingQueue.shift()!;
      if (!this.activeChunks.has(next.key)) {
        this.buildChunk(next.cx, next.cz, next.key);
        built++;
      }
    }
  }

  public update(playerPos: THREE.Vector3, elapsedTime: number): void {
    this.grassUniforms.uTime.value = elapsedTime;
    this.grassUniforms.uPlayerPos.value.copy(playerPos);

    const centerCx = Math.floor(playerPos.x / CHUNK_SIZE);
    const centerCz = Math.floor(playerPos.z / CHUNK_SIZE);

    if (centerCx !== this.lastCenterCx || centerCz !== this.lastCenterCz) {
      this.updateDesiredGrid(centerCx, centerCz);
    }

    // Hard budget: max 1 chunk generated per frame to eliminate hitching
    while (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      if (!this.desiredKeys.has(next.key) || this.activeChunks.has(next.key)) {
        continue;
      }
      if (this.freeSlots.length === 0) break;
      this.buildChunk(next.cx, next.cz, next.key);
      break;
    }
  }

  private updateDesiredGrid(centerCx: number, centerCz: number): void {
    this.lastCenterCx = centerCx;
    this.lastCenterCz = centerCz;
    this.desiredKeys.clear();
    this.pendingQueue.length = 0;

    const r = this.activeGridRadius;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = centerCx + dx;
        const cz = centerCz + dz;
        const key = `${cx},${cz}`;
        this.desiredKeys.add(key);

        if (!this.activeChunks.has(key)) {
          this.pendingQueue.push({ key, cx, cz, distSq: dx * dx + dz * dz });
        }
      }
    }

    for (const [key, chunk] of this.activeChunks) {
      if (!this.desiredKeys.has(key)) {
        this.unloadChunk(chunk);
        this.activeChunks.delete(key);
      }
    }

    this.pendingQueue.sort((a, b) => a.distSq - b.distSq);
  }

  private acquireTerrainGeometry(): THREE.BufferGeometry {
    const recycled = this.geometryPool.pop();
    if (recycled) return recycled;

    const geom = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
    geom.rotateX(-Math.PI / 2);
    const vertCount = geom.attributes.position.count;
    geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3));
    return geom;
  }

  private buildChunk(cx: number, cz: number, key: string): void {
    const slot = this.freeSlots.pop();
    if (slot === undefined) return;

    const originX = cx * CHUNK_SIZE;
    const originZ = cz * CHUNK_SIZE;
    const centerX = originX + CHUNK_SIZE * 0.5;
    const centerZ = originZ + CHUNK_SIZE * 0.5;

    const geom = this.acquireTerrainGeometry();
    const pos = geom.attributes.position as THREE.BufferAttribute;
    const col = geom.attributes.color as THREE.BufferAttribute;

    for (let i = 0; i < pos.count; i++) {
      const worldX = centerX + pos.getX(i);
      const worldZ = centerZ + pos.getZ(i);

      const h = getTerrainHeight(worldX, worldZ);
      const slope = getTerrainSlope(worldX, worldZ);

      pos.setY(i, h);
      sampleTerrainColor(worldX, worldZ, h, slope, this.scratchColor);
      col.setXYZ(i, this.scratchColor.r, this.scratchColor.g, this.scratchColor.b);
    }

    pos.needsUpdate = true;
    col.needsUpdate = true;
    geom.computeVertexNormals();
    geom.computeBoundingSphere();

    const activeTerrainMat = this.useLightweightMaterials
      ? this.terrainMaterialLambert
      : this.terrainMaterialStandard;
    const mesh = new THREE.Mesh(geom, activeTerrainMat);
    mesh.position.set(centerX, 0, centerZ);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    freezeStaticObject(mesh);
    this.scene.add(mesh);

    const colliders: CircleCollider[] = [];
    this.populateChunkProps(cx, cz, originX, originZ, slot, colliders);

    this.activeChunks.set(key, { key, cx, cz, slot, mesh, colliders });
  }

  private populateChunkProps(
    cx: number,
    cz: number,
    originX: number,
    originZ: number,
    slot: number,
    colliders: CircleCollider[]
  ): void {
    const seed = ((cx * 73856093) ^ (cz * 19349663) ^ 0x5f3759df) | 0;
    const rng = createSeededRng(seed);

    const isClearZone = (wx: number, wz: number, margin: number): boolean => {
      const dSpawn = (wx - SPAWN_X) * (wx - SPAWN_X) + (wz - SPAWN_Z) * (wz - SPAWN_Z);
      if (dSpawn < margin * margin) return true;
      const dTower = (wx - LANDMARK_X) * (wx - LANDMARK_X) + (wz - LANDMARK_Z) * (wz - LANDMARK_Z);
      if (dTower < (margin + 7) * (margin + 7)) return true;
      return false;
    };

    // 1. Stylized Trees + solid trunk colliders
    const treeBase = slot * MAX_TREES_PER_CHUNK;
    let treeCount = 0;
    for (let attempt = 0; attempt < MAX_TREES_PER_CHUNK * 2.2 && treeCount < MAX_TREES_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 8.5)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.8 || h > 20) continue;
      if (getTerrainSlope(wx, wz) > 0.34) continue;
      if (getTrailFactor(wx, wz) > 0.28) continue;

      const scale = 0.8 + rng() * 0.55;
      const yaw = rng() * Math.PI * 2;
      const leanX = (rng() - 0.5) * 0.06;
      const leanZ = (rng() - 0.5) * 0.06;

      this.dummyObj.position.set(wx, h - 0.14, wz);
      this.dummyObj.rotation.set(leanX, yaw, leanZ);
      this.dummyObj.scale.set(scale, scale * (0.92 + rng() * 0.22), scale);
      this.dummyObj.updateMatrix();

      const idx = treeBase + treeCount;
      this.treeMatrices[idx].copy(this.dummyObj.matrix);
      for (const pool of this.treePools) {
        pool.setMatrixAt(idx, this.dummyObj.matrix);
        if (pool.instanceColor) {
          const paletteIdx = rng() > 0.88 ? 4 : Math.floor(rng() * 4);
          this.scratchColor.copy(this.canopyPalette[paletteIdx]).multiplyScalar(0.92 + rng() * 0.16);
          pool.setColorAt(idx, this.scratchColor);
        }
      }

      // Register solid trunk circle collider
      colliders.push({ x: wx, z: wz, radius: 0.48 * scale });
      treeCount++;
    }
    for (let i = treeCount; i < MAX_TREES_PER_CHUNK; i++) {
      const idx = treeBase + i;
      this.treeMatrices[idx].copy(this.zeroMatrix);
      for (const pool of this.treePools) pool.setMatrixAt(idx, this.zeroMatrix);
    }

    // 2. Boulders + solid rock colliders
    const boulderBase = slot * MAX_BOULDERS_PER_CHUNK;
    let boulderCount = 0;
    for (let attempt = 0; attempt < MAX_BOULDERS_PER_CHUNK * 2 && boulderCount < MAX_BOULDERS_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 6.5)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL - 0.3) continue;
      if (getTrailFactor(wx, wz) > 0.35) continue;

      const sx = 0.72 + rng() * 1.15;
      const sy = 0.65 + rng() * 0.95;
      const sz = 0.72 + rng() * 1.15;

      this.dummyObj.position.set(wx, h - 0.22, wz);
      this.dummyObj.rotation.set(rng() * 0.18, rng() * Math.PI * 2, rng() * 0.18);
      this.dummyObj.scale.set(sx, sy, sz);
      this.dummyObj.updateMatrix();

      const idx = boulderBase + boulderCount;
      this.boulderMatrices[idx].copy(this.dummyObj.matrix);
      for (const pool of this.boulderPools) {
        pool.setMatrixAt(idx, this.dummyObj.matrix);
        if (pool.instanceColor) {
          pool.setColorAt(idx, this.boulderPalette[Math.floor(rng() * this.boulderPalette.length)]);
        }
      }

      // Register solid boulder collider matching visual horizontal footprint
      if (h > WATER_LEVEL + 0.4) {
        colliders.push({ x: wx, z: wz, radius: Math.max(sx, sz) * 0.85 });
      }
      boulderCount++;
    }
    for (let i = boulderCount; i < MAX_BOULDERS_PER_CHUNK; i++) {
      const idx = boulderBase + i;
      this.boulderMatrices[idx].copy(this.zeroMatrix);
      for (const pool of this.boulderPools) pool.setMatrixAt(idx, this.zeroMatrix);
    }

    // 3. Bushes (soft foliage, no blocking collider so walking through feels natural)
    const bushBase = slot * MAX_BUSHES_PER_CHUNK;
    let bushCount = 0;
    for (let attempt = 0; attempt < MAX_BUSHES_PER_CHUNK * 2 && bushCount < MAX_BUSHES_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 5)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.4 || h > 19) continue;
      if (getTerrainSlope(wx, wz) > 0.35) continue;
      if (getTrailFactor(wx, wz) > 0.25) continue;

      const scale = 0.78 + rng() * 0.65;
      this.dummyObj.position.set(wx, h - 0.1, wz);
      this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
      this.dummyObj.scale.set(scale, scale * (0.85 + rng() * 0.28), scale);
      this.dummyObj.updateMatrix();

      const idx = bushBase + bushCount;
      this.bushMatrices[idx].copy(this.dummyObj.matrix);
      for (const pool of this.bushPools) {
        pool.setMatrixAt(idx, this.dummyObj.matrix);
        if (pool.instanceColor) {
          pool.setColorAt(idx, this.bushPalette[Math.floor(rng() * this.bushPalette.length)]);
        }
      }
      bushCount++;
    }
    for (let i = bushCount; i < MAX_BUSHES_PER_CHUNK; i++) {
      const idx = bushBase + i;
      this.bushMatrices[idx].copy(this.zeroMatrix);
      for (const pool of this.bushPools) pool.setMatrixAt(idx, this.zeroMatrix);
    }

    // 4. Ancient Weathered Ruins / Monoliths + solid colliders
    const ruinBase = slot * MAX_RUINS_PER_CHUNK;
    let ruinCount = 0;
    if (rng() < 0.55) {
      for (let attempt = 0; attempt < 4 && ruinCount < MAX_RUINS_PER_CHUNK; attempt++) {
        const wx = originX + rng() * CHUNK_SIZE;
        const wz = originZ + rng() * CHUNK_SIZE;
        if (isClearZone(wx, wz, 11)) continue;

        const h = getTerrainHeight(wx, wz);
        if (h < WATER_LEVEL + 2.2) continue;
        if (getTerrainSlope(wx, wz) > 0.25) continue;
        if (getTrailFactor(wx, wz) > 0.3) continue;

        const scale = 0.8 + rng() * 0.55;
        this.dummyObj.position.set(wx, h - 0.15, wz);
        this.dummyObj.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI * 2, (rng() - 0.5) * 0.16);
        this.dummyObj.scale.set(scale, scale * (0.75 + rng() * 0.5), scale);
        this.dummyObj.updateMatrix();

        const idx = ruinBase + ruinCount;
        this.ruins.setMatrixAt(idx, this.dummyObj.matrix);
        colliders.push({ x: wx, z: wz, radius: 0.78 * scale });
        ruinCount++;
      }
    }
    for (let i = ruinCount; i < MAX_RUINS_PER_CHUNK; i++) {
      this.ruins.setMatrixAt(ruinBase + i, this.zeroMatrix);
    }

    // 5. Wind-Swaying Grass Tufts
    const grassBase = slot * MAX_GRASS_PER_CHUNK;
    let grassCount = 0;
    for (let attempt = 0; attempt < MAX_GRASS_PER_CHUNK * 1.6 && grassCount < MAX_GRASS_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.5 || h > 19.5) continue;
      if (getTerrainSlope(wx, wz) > 0.32) continue;
      if (getTrailFactor(wx, wz) > 0.22) continue;

      const s = 0.8 + rng() * 0.75;
      this.dummyObj.position.set(wx, h - 0.04, wz);
      this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
      this.dummyObj.scale.set(s, s * (0.85 + rng() * 0.45), s);
      this.dummyObj.updateMatrix();

      const idx = grassBase + grassCount;
      this.grass.setMatrixAt(idx, this.dummyObj.matrix);
      this.grass.setColorAt(idx, this.grassPalette[Math.floor(rng() * this.grassPalette.length)]);
      grassCount++;
    }
    for (let i = grassCount; i < MAX_GRASS_PER_CHUNK; i++) {
      this.grass.setMatrixAt(grassBase + i, this.zeroMatrix);
    }

    // 6. Colorful Wildflower Patches
    const flowerBase = slot * MAX_FLOWERS_PER_CHUNK;
    let flowerCount = 0;
    for (let attempt = 0; attempt < MAX_FLOWERS_PER_CHUNK * 2 && flowerCount < MAX_FLOWERS_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 3.2)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.8 || h > 18.5) continue;
      if (getTerrainSlope(wx, wz) > 0.28) continue;
      if (getTrailFactor(wx, wz) > 0.18) continue;

      const s = 0.85 + rng() * 0.7;
      this.dummyObj.position.set(wx, h - 0.03, wz);
      this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
      this.dummyObj.scale.set(s, s * (0.9 + rng() * 0.35), s);
      this.dummyObj.updateMatrix();

      const idx = flowerBase + flowerCount;
      this.wildflowers.setMatrixAt(idx, this.dummyObj.matrix);
      this.wildflowers.setColorAt(idx, this.flowerPalette[Math.floor(rng() * this.flowerPalette.length)]);
      flowerCount++;
    }
    for (let i = flowerCount; i < MAX_FLOWERS_PER_CHUNK; i++) {
      this.wildflowers.setMatrixAt(flowerBase + i, this.zeroMatrix);
    }

    this.flagAllPoolsDirty();
  }

  private unloadChunk(chunk: ActiveChunk): void {
    this.scene.remove(chunk.mesh);
    this.geometryPool.push(chunk.mesh.geometry);
    chunk.colliders.length = 0;

    const slot = chunk.slot;
    const tBase = slot * MAX_TREES_PER_CHUNK;
    for (let i = 0; i < MAX_TREES_PER_CHUNK; i++) {
      this.treeMatrices[tBase + i].copy(this.zeroMatrix);
      for (const pool of this.treePools) pool.setMatrixAt(tBase + i, this.zeroMatrix);
    }
    const bBase = slot * MAX_BOULDERS_PER_CHUNK;
    for (let i = 0; i < MAX_BOULDERS_PER_CHUNK; i++) {
      this.boulderMatrices[bBase + i].copy(this.zeroMatrix);
      for (const pool of this.boulderPools) pool.setMatrixAt(bBase + i, this.zeroMatrix);
    }
    const uBase = slot * MAX_BUSHES_PER_CHUNK;
    for (let i = 0; i < MAX_BUSHES_PER_CHUNK; i++) {
      this.bushMatrices[uBase + i].copy(this.zeroMatrix);
      for (const pool of this.bushPools) pool.setMatrixAt(uBase + i, this.zeroMatrix);
    }
    this.clearSlot(this.ruins, slot, MAX_RUINS_PER_CHUNK);
    this.clearSlot(this.grass, slot, MAX_GRASS_PER_CHUNK);
    this.clearSlot(this.wildflowers, slot, MAX_FLOWERS_PER_CHUNK);
    this.flagAllPoolsDirty();

    this.freeSlots.push(slot);
  }

  private clearSlot(mesh: THREE.InstancedMesh, slot: number, cap: number): void {
    const base = slot * cap;
    for (let i = 0; i < cap; i++) {
      mesh.setMatrixAt(base + i, this.zeroMatrix);
    }
  }

  private flagAllPoolsDirty(): void {
    for (const pool of this.treePools) {
      pool.instanceMatrix.needsUpdate = true;
      if (pool.instanceColor) pool.instanceColor.needsUpdate = true;
    }
    for (const pool of this.boulderPools) {
      pool.instanceMatrix.needsUpdate = true;
      if (pool.instanceColor) pool.instanceColor.needsUpdate = true;
    }
    for (const pool of this.bushPools) {
      pool.instanceMatrix.needsUpdate = true;
      if (pool.instanceColor) pool.instanceColor.needsUpdate = true;
    }
    this.ruins.instanceMatrix.needsUpdate = true;
    this.grass.instanceMatrix.needsUpdate = true;
    if (this.grass.instanceColor) this.grass.instanceColor.needsUpdate = true;
    this.wildflowers.instanceMatrix.needsUpdate = true;
    if (this.wildflowers.instanceColor) this.wildflowers.instanceColor.needsUpdate = true;
  }

  public setGraphicsQuality(quality: 'performance' | 'balanced' | 'high'): void {
    const isPerformance = quality === 'performance';
    // Keep terrain & solid props intact; trim decorative wildflowers & drop to 3x3 chunks on Performance
    this.wildflowers.visible = !isPerformance;
    this.grassUniforms.uFogDensity.value =
      isPerformance ? FOG_DENSITY_PERFORMANCE : FOG_DENSITY;

    if (isPerformance !== this.useLightweightMaterials) {
      this.useLightweightMaterials = isPerformance;
      const nextTerrainMat = isPerformance
        ? this.terrainMaterialLambert
        : this.terrainMaterialStandard;
      for (const chunk of this.activeChunks.values()) {
        chunk.mesh.material = nextTerrainMat;
      }
      for (const [pool, pair] of this.poolMaterialPairs) {
        pool.material = isPerformance ? pair.lambert : pair.standard;
      }
    }

    const nextRadius = isPerformance ? 1 : CHUNK_GRID_RADIUS;
    if (nextRadius !== this.activeGridRadius) {
      this.activeGridRadius = nextRadius;
      if (!Number.isNaN(this.lastCenterCx) && !Number.isNaN(this.lastCenterCz)) {
        this.updateDesiredGrid(this.lastCenterCx, this.lastCenterCz);
      }
    }
  }

  public syncFogColor(color: THREE.Color): void {
    this.grassUniforms.uFogColor.value.copy(color);
  }

  public getActiveChunkCount(): number {
    return this.activeChunks.size;
  }

  public dispose(): void {
    for (const chunk of this.activeChunks.values()) {
      this.scene.remove(chunk.mesh);
      chunk.mesh.geometry.dispose();
    }
    this.activeChunks.clear();
    for (const geom of this.geometryPool) geom.dispose();
    this.geometryPool.length = 0;
    this.terrainMaterialStandard.dispose();
    this.terrainMaterialLambert.dispose();

    const allPools = [
      ...this.treePools,
      ...this.boulderPools,
      ...this.bushPools,
      this.ruins,
      this.grass,
      this.wildflowers,
    ];
    for (const pool of allPools) {
      this.scene.remove(pool);
      pool.geometry.dispose();
      const pair = this.poolMaterialPairs.get(pool);
      if (pair) {
        pair.standard.dispose();
        if (pair.lambert !== pair.standard) pair.lambert.dispose();
        this.poolMaterialPairs.delete(pool);
      } else if (Array.isArray(pool.material)) {
        pool.material.forEach((m) => m.dispose());
      } else {
        pool.material.dispose();
      }
    }
  }
}

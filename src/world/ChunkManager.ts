import * as THREE from 'three';
import { createSeededRng } from '../core/MathUtils';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { createGrassMaterial } from '../shaders/grassShader';
import { FOG_COLOR, FOG_DENSITY, SUN_DIRECTION } from '../core/Engine';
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
const TERRAIN_SEGMENTS = 24; // 24x24 quads = 1,152 tris per chunk (~28.8k tris total)

// Per-chunk instance caps (global pool size = cap * 25 chunks)
const MAX_TREES_PER_CHUNK = 16;
const MAX_BOULDERS_PER_CHUNK = 8;
const MAX_BUSHES_PER_CHUNK = 12;
const MAX_RUINS_PER_CHUNK = 2;
const MAX_GRASS_PER_CHUNK = 160;
const MAX_FLOWERS_PER_CHUNK = 28;

interface ActiveChunk {
  key: string;
  cx: number;
  cz: number;
  slot: number;
  mesh: THREE.Mesh;
}

interface PendingCoord {
  key: string;
  cx: number;
  cz: number;
  distSq: number;
}

/**
 * Streams 64×64-unit terrain chunks in a 5×5 grid around the player.
 * Enforces max 1 chunk generated per frame, pools terrain BufferGeometries,
 * and uses global slot-pooled InstancedMeshes so all 25 chunks render props in 7 draw calls.
 */
export class ChunkManager {
  private readonly scene: THREE.Scene;
  private readonly terrainMaterial: THREE.MeshStandardMaterial;

  private readonly activeChunks = new Map<string, ActiveChunk>();
  private readonly freeSlots: number[] = [];
  private readonly geometryPool: THREE.BufferGeometry[] = [];
  private readonly pendingQueue: PendingCoord[] = [];
  private readonly desiredKeys = new Set<string>();

  // Global instanced prop pools (7 draw calls total across entire 5x5 world!)
  private readonly treeTrunks: THREE.InstancedMesh;
  private readonly treeCanopies: THREE.InstancedMesh;
  private readonly boulders: THREE.InstancedMesh;
  private readonly bushes: THREE.InstancedMesh;
  private readonly ruins: THREE.InstancedMesh;
  private readonly grass: THREE.InstancedMesh;
  private readonly wildflowers: THREE.InstancedMesh;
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
  private readonly canopyPalette = [
    new THREE.Color(0x5da446),
    new THREE.Color(0x74b247),
    new THREE.Color(0x88b849),
    new THREE.Color(0x4f9246),
    new THREE.Color(0xcfa046), // Warm golden-hour amber tree accent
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
    new THREE.Color(0x9da085), // Subtle mossy boulder tint
    new THREE.Color(0xc8b9a2),
  ];
  private readonly flowerPalette = [
    new THREE.Color(0xfce36d), // Sunlit buttercup
    new THREE.Color(0xf7f1e3), // Meadow daisy
    new THREE.Color(0xf28b66), // Warm poppy
    new THREE.Color(0xb8a3e8), // Soft lavender
  ];

  private lastCenterCx = Number.NaN;
  private lastCenterCz = Number.NaN;

  constructor(scene: THREE.Scene, textures: ProceduralTextureSet) {
    this.scene = scene;

    this.terrainMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.terrainDetailMap,
      bumpMap: textures.terrainBump,
      bumpScale: 0.08,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: false,
    });

    for (let i = MAX_ACTIVE_CHUNKS - 1; i >= 0; i--) {
      this.freeSlots.push(i);
    }

    // Create shared instanced meshes
    const trunkMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.84,
      metalness: 0,
      flatShading: true,
    });
    const rockMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.08,
      roughness: 0.92,
      metalness: 0,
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
    const flowerMat = new THREE.MeshStandardMaterial({
      roughness: 0.72,
      metalness: 0,
      flatShading: true,
    });

    const grassShader = createGrassMaterial(SUN_DIRECTION, FOG_COLOR, FOG_DENSITY);
    this.grassUniforms = grassShader.uniforms;

    this.treeTrunks = this.createInstancedPool(
      createTreeTrunkGeometry(),
      trunkMat,
      MAX_ACTIVE_CHUNKS * MAX_TREES_PER_CHUNK,
      true,
      true
    );
    this.treeCanopies = this.createInstancedPool(
      createTreeCanopyGeometry(),
      canopyMat,
      MAX_ACTIVE_CHUNKS * MAX_TREES_PER_CHUNK,
      true,
      true
    );
    this.boulders = this.createInstancedPool(
      createBoulderGeometry(),
      rockMat,
      MAX_ACTIVE_CHUNKS * MAX_BOULDERS_PER_CHUNK,
      true,
      true
    );
    this.bushes = this.createInstancedPool(
      createBushGeometry(),
      canopyMat,
      MAX_ACTIVE_CHUNKS * MAX_BUSHES_PER_CHUNK,
      true,
      true
    );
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

    this.scene.add(
      this.treeTrunks,
      this.treeCanopies,
      this.boulders,
      this.bushes,
      this.ruins,
      this.grass,
      this.wildflowers
    );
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
    mesh.frustumCulled = false; // Global pool spans entire 5x5 grid

    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, this.zeroMatrix);
      mesh.setColorAt(i, white);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return mesh;
  }

  /**
   * Immediately generates the immediate 3×3 chunks around spawn during startup
   * so the player never spawns into empty air; remaining outer ring streams at 1/frame.
   */
  public prewarmAround(x: number, z: number): void {
    const centerCx = Math.floor(x / CHUNK_SIZE);
    const centerCz = Math.floor(z / CHUNK_SIZE);
    this.updateDesiredGrid(centerCx, centerCz);

    // Synchronously generate inner 3x3 (9 chunks) for instant playable first frame
    let built = 0;
    while (this.pendingQueue.length > 0 && built < 9) {
      const next = this.pendingQueue.shift()!;
      if (!this.activeChunks.has(next.key)) {
        this.buildChunk(next.cx, next.cz, next.key);
        built++;
      }
    }
  }

  /**
   * Updates chunk streaming (max 1 chunk generated per frame) and wind uniforms.
   */
  public update(playerPos: THREE.Vector3, elapsedTime: number): void {
    this.grassUniforms.uTime.value = elapsedTime;
    this.grassUniforms.uPlayerPos.value.copy(playerPos);

    const centerCx = Math.floor(playerPos.x / CHUNK_SIZE);
    const centerCz = Math.floor(playerPos.z / CHUNK_SIZE);

    if (centerCx !== this.lastCenterCx || centerCz !== this.lastCenterCz) {
      this.updateDesiredGrid(centerCx, centerCz);
    }

    // Hard budget: at most 1 chunk generated per frame to prevent hitching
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

    for (let dz = -CHUNK_GRID_RADIUS; dz <= CHUNK_GRID_RADIUS; dz++) {
      for (let dx = -CHUNK_GRID_RADIUS; dx <= CHUNK_GRID_RADIUS; dx++) {
        const cx = centerCx + dx;
        const cz = centerCz + dz;
        const key = `${cx},${cz}`;
        this.desiredKeys.add(key);

        if (!this.activeChunks.has(key)) {
          this.pendingQueue.push({ key, cx, cz, distSq: dx * dx + dz * dz });
        }
      }
    }

    // Unload any chunk outside the 5x5 window and recycle its slot + geometry
    for (const [key, chunk] of this.activeChunks) {
      if (!this.desiredKeys.has(key)) {
        this.unloadChunk(chunk);
        this.activeChunks.delete(key);
      }
    }

    // Closest chunks stream in first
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
      const localX = pos.getX(i);
      const localZ = pos.getZ(i);
      const worldX = centerX + localX;
      const worldZ = centerZ + localZ;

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

    const mesh = new THREE.Mesh(geom, this.terrainMaterial);
    mesh.position.set(centerX, 0, centerZ);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.scene.add(mesh);

    this.populateChunkProps(cx, cz, originX, originZ, slot);

    this.activeChunks.set(key, { key, cx, cz, slot, mesh });
  }

  private populateChunkProps(
    cx: number,
    cz: number,
    originX: number,
    originZ: number,
    slot: number
  ): void {
    const seed = ((cx * 73856093) ^ (cz * 19349663) ^ 0x5f3759df) | 0;
    const rng = createSeededRng(seed);

    const isClearZone = (wx: number, wz: number, margin: number): boolean => {
      const dSpawn = (wx - SPAWN_X) * (wx - SPAWN_X) + (wz - SPAWN_Z) * (wz - SPAWN_Z);
      if (dSpawn < margin * margin) return true;
      const dTower = (wx - LANDMARK_X) * (wx - LANDMARK_X) + (wz - LANDMARK_Z) * (wz - LANDMARK_Z);
      if (dTower < (margin + 6) * (margin + 6)) return true;
      return false;
    };

    // 1. Stylized Trees
    const treeBase = slot * MAX_TREES_PER_CHUNK;
    let treeCount = 0;
    for (let attempt = 0; attempt < MAX_TREES_PER_CHUNK * 2 && treeCount < MAX_TREES_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 8)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.8 || h > 20) continue;
      const slope = getTerrainSlope(wx, wz);
      if (slope > 0.34) continue;
      if (getTrailFactor(wx, wz) > 0.28) continue;

      const scale = 0.78 + rng() * 0.65;
      const yaw = rng() * Math.PI * 2;
      const leanX = (rng() - 0.5) * 0.1;
      const leanZ = (rng() - 0.5) * 0.1;

      this.dummyObj.position.set(wx, h - 0.15, wz);
      this.dummyObj.rotation.set(leanX, yaw, leanZ);
      this.dummyObj.scale.set(scale, scale * (0.9 + rng() * 0.25), scale);
      this.dummyObj.updateMatrix();

      const idx = treeBase + treeCount;
      this.treeTrunks.setMatrixAt(idx, this.dummyObj.matrix);
      this.treeCanopies.setMatrixAt(idx, this.dummyObj.matrix);

      // Rich BotW foliage hue variation (occasional warm amber tree)
      const paletteIdx = rng() > 0.88 ? 4 : Math.floor(rng() * 4);
      this.scratchColor.copy(this.canopyPalette[paletteIdx]);
      const brightness = 0.92 + rng() * 0.16;
      this.scratchColor.multiplyScalar(brightness);
      this.treeCanopies.setColorAt(idx, this.scratchColor);
      treeCount++;
    }
    for (let i = treeCount; i < MAX_TREES_PER_CHUNK; i++) {
      this.treeTrunks.setMatrixAt(treeBase + i, this.zeroMatrix);
      this.treeCanopies.setMatrixAt(treeBase + i, this.zeroMatrix);
    }

    // 2. Boulders
    const boulderBase = slot * MAX_BOULDERS_PER_CHUNK;
    let boulderCount = 0;
    for (let attempt = 0; attempt < MAX_BOULDERS_PER_CHUNK * 2 && boulderCount < MAX_BOULDERS_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 6)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL - 0.3) continue;
      if (getTrailFactor(wx, wz) > 0.35) continue;

      const sx = 0.65 + rng() * 1.45;
      const sy = 0.55 + rng() * 1.1;
      const sz = 0.65 + rng() * 1.45;

      this.dummyObj.position.set(wx, h - 0.2, wz);
      this.dummyObj.rotation.set(rng() * 0.3, rng() * Math.PI * 2, rng() * 0.3);
      this.dummyObj.scale.set(sx, sy, sz);
      this.dummyObj.updateMatrix();

      const idx = boulderBase + boulderCount;
      this.boulders.setMatrixAt(idx, this.dummyObj.matrix);
      this.boulders.setColorAt(idx, this.boulderPalette[Math.floor(rng() * this.boulderPalette.length)]);
      boulderCount++;
    }
    for (let i = boulderCount; i < MAX_BOULDERS_PER_CHUNK; i++) {
      this.boulders.setMatrixAt(boulderBase + i, this.zeroMatrix);
    }

    // 3. Bushes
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

      const scale = 0.75 + rng() * 0.75;
      this.dummyObj.position.set(wx, h - 0.08, wz);
      this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
      this.dummyObj.scale.set(scale, scale * (0.8 + rng() * 0.3), scale);
      this.dummyObj.updateMatrix();

      const idx = bushBase + bushCount;
      this.bushes.setMatrixAt(idx, this.dummyObj.matrix);
      this.bushes.setColorAt(idx, this.bushPalette[Math.floor(rng() * this.bushPalette.length)]);
      bushCount++;
    }
    for (let i = bushCount; i < MAX_BUSHES_PER_CHUNK; i++) {
      this.bushes.setMatrixAt(bushBase + i, this.zeroMatrix);
    }

    // 4. Ancient Weathered Ruins / Monoliths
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
        this.dummyObj.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI * 2, (rng() - 0.5) * 0.22);
        this.dummyObj.scale.set(scale, scale * (0.75 + rng() * 0.5), scale);
        this.dummyObj.updateMatrix();

        const idx = ruinBase + ruinCount;
        this.ruins.setMatrixAt(idx, this.dummyObj.matrix);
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
    // Pool terrain geometry for zero-leak recycling
    this.geometryPool.push(chunk.mesh.geometry);

    const slot = chunk.slot;
    this.clearSlot(this.treeTrunks, slot, MAX_TREES_PER_CHUNK);
    this.clearSlot(this.treeCanopies, slot, MAX_TREES_PER_CHUNK);
    this.clearSlot(this.boulders, slot, MAX_BOULDERS_PER_CHUNK);
    this.clearSlot(this.bushes, slot, MAX_BUSHES_PER_CHUNK);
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
    this.treeTrunks.instanceMatrix.needsUpdate = true;
    this.treeCanopies.instanceMatrix.needsUpdate = true;
    if (this.treeCanopies.instanceColor) this.treeCanopies.instanceColor.needsUpdate = true;
    this.boulders.instanceMatrix.needsUpdate = true;
    if (this.boulders.instanceColor) this.boulders.instanceColor.needsUpdate = true;
    this.bushes.instanceMatrix.needsUpdate = true;
    if (this.bushes.instanceColor) this.bushes.instanceColor.needsUpdate = true;
    this.ruins.instanceMatrix.needsUpdate = true;
    this.grass.instanceMatrix.needsUpdate = true;
    if (this.grass.instanceColor) this.grass.instanceColor.needsUpdate = true;
    this.wildflowers.instanceMatrix.needsUpdate = true;
    if (this.wildflowers.instanceColor) this.wildflowers.instanceColor.needsUpdate = true;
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

    this.terrainMaterial.dispose();
    for (const pool of [
      this.treeTrunks,
      this.treeCanopies,
      this.boulders,
      this.bushes,
      this.ruins,
      this.grass,
      this.wildflowers,
    ]) {
      this.scene.remove(pool);
      pool.geometry.dispose();
      if (Array.isArray(pool.material)) {
        pool.material.forEach((m) => m.dispose());
      } else {
        pool.material.dispose();
      }
    }
  }
}

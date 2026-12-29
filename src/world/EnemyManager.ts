import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { freezeStaticObject } from '../core/GeometryMerge';
import { clamp, lerpAngle } from '../core/MathUtils';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { FreezeShardPool } from './FreezeShardPool';
import {
  FROSTPEAK_X,
  FROSTPEAK_Z,
  getTerrainHeight,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
} from './TerrainNoise';
import { SKY_ISLANDS } from './SkyIslands';

export type EnemyType = 'stalker' | 'golem' | 'wisp' | 'sentinel';

type EnemyAIState = 'patrol' | 'chase' | 'telegraph' | 'attack' | 'recover' | 'stagger';

interface ColoredPart {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  color: number;
}

interface EnemyEntity {
  id: number;
  type: EnemyType;
  typeSlot: number; // 0..4 within its type's InstancedMesh
  homeX: number;
  homeZ: number;
  fixedBaseY?: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  hp: number;
  maxHp: number;
  radius: number;
  height: number;
  alive: boolean;
  respawnTimer: number;
  aiState: EnemyAIState;
  stateTimer: number;
  attackCooldown: number;
  hitFlashTimer: number;
  stunFlashTimer: number;
  patrolPhase: number;
  lungeHitDone: boolean;
  slamDone: boolean;
  staggerDropY: number;
  frozenTimer: number;
  freezeElapsed: number;
  chillTimer: number;
  essenceDrops: number;
}

interface SolarArrow {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  charged: boolean;
}

interface IceShard {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  life: number;
  maxLife: number;
  scale: number;
}

interface GustProjectile {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
}

interface IceBolt {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
}

interface ShockwaveRing {
  active: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  maxRadius: number;
  age: number;
  maxAge: number;
  hitPlayer: boolean;
}

interface EssenceOrb {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  minFloorY: number;
}

export interface EnemyCombatHooks {
  onPlayerHit: (damage: number, sourceX: number, sourceZ: number) => void;
  onHitStop: (seconds: number, shake: number) => void;
  onEssenceCollected: (amount: number) => void;
  onEnemyDefeated?: (type: EnemyType, x: number, z: number) => void;
  onCheckExternalGustHit?: (x: number, y: number, z: number, gustMultiplier: number) => boolean;
  onCheckExternalArrowHit?: (
    x: number,
    y: number,
    z: number,
    damage: number,
    charged: boolean
  ) => boolean;
  onFrostShatter?: () => void;
}

const ENEMY_CULL_DIST_SQ = 75 * 75;
const HP_BAR_DIST_SQ = 48 * 48;
const LOCK_ON_RANGE = 10.0;
const RESPAWN_TIME = 45.0;
const RESPAWN_SAFE_DIST_SQ = 28 * 28;
const FREEZE_DURATION = 3.5;

const MAX_GUST_PROJ = 4;
const MAX_SOLAR_ARROWS = 8;
const MAX_ICE_SHARDS = 36;
const MAX_ICE_BOLTS = 10;
const MAX_SHOCKWAVES = 5;
const MAX_ESSENCE_ORBS = 32;
const PARTICLE_POOL_SIZE = 96;

/**
 * Merges multiple primitives with baked per-vertex colors into a single BufferGeometry
 * so each distinct enemy species renders its full sculpted silhouette in 1 InstancedMesh draw call.
 */
function buildColoredMergedGeometry(parts: ColoredPart[]): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  const col = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal') {
        g.deleteAttribute(key);
      }
    }
    const vertCount = g.attributes.position.count;
    const colorArr = new Float32Array(vertCount * 3);
    col.setHex(p.color);
    for (let v = 0; v < vertCount; v++) {
      colorArr[v * 3] = col.r;
      colorArr[v * 3 + 1] = col.g;
      colorArr[v * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
    prepared.push(g);
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) {
    prepared[i].dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge enemy geometry');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Spirals outward from (tx, tz) if needed to guarantee dry ground above WATER_LEVEL + 1.5.
 */
function ensureDrySpawn(tx: number, tz: number): { x: number; z: number; y: number } {
  const minH = WATER_LEVEL + 1.5;
  if (getTerrainHeight(tx, tz) >= minH) {
    return { x: tx, z: tz, y: getTerrainHeight(tx, tz) };
  }
  for (let r = 2; r <= 32; r += 2) {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const cx = tx + Math.cos(a) * r;
      const cz = tz + Math.sin(a) * r;
      const cy = getTerrainHeight(cx, cz);
      if (cy >= minH) return { x: cx, z: cz, y: cy };
    }
  }
  return { x: tx, z: tz, y: Math.max(minH, getTerrainHeight(tx, tz)) };
}

/**
 * Modular, zero-allocation enemy & 3-weapon elemental combat system across all 4 Windcrest realms:
 * - Emerald Coast: 5 nimble Moss Stalkers
 * - Sunstone Canyon: 5 heavy Sandstone Golems
 * - Frostpeak Summit: 5 hovering Frost Wisps
 * - Skybound Archipelago: 4 agile crystal-ring Sky Sentinels
 *
 * Supports Wind Blade 3-hit + Plunge Slam, Sun Bow Solar Arrows (normal & charged),
 * Frost Staff Freeze (translucent crystalline ice prisons for 3.5s), and Frost Shatter
 * burst combos with pooled tumbling 3D ice shards. Zero extra PointLights, zero idle draw calls.
 */
export class EnemyManager {
  private readonly enemies: EnemyEntity[] = [];
  private readonly audio: AudioManager;
  private hooks: EnemyCombatHooks | null = null;

  // Instanced Enemy Meshes (2 draw calls per biome, hidden when all are > 75m away or dead)
  private readonly stalkerBody: THREE.InstancedMesh;
  private readonly stalkerGlow: THREE.InstancedMesh;
  private readonly golemBody: THREE.InstancedMesh;
  private readonly golemGlow: THREE.InstancedMesh;
  private readonly wispBody: THREE.InstancedMesh;
  private readonly wispAura: THREE.InstancedMesh;
  private readonly sentinelBody: THREE.InstancedMesh;
  private readonly sentinelAura: THREE.InstancedMesh;

  // Pooled Translucent Frost-Freeze Angled Shards & Shatter Shards (0 draw calls when idle)
  private readonly freezeShards: FreezeShardPool;
  private readonly iceShardMesh: THREE.InstancedMesh;
  private readonly iceShards: IceShard[] = [];

  // Instanced World-Space HP Bars (visible ONLY when damaged!)
  private readonly hpBarBg: THREE.InstancedMesh;
  private readonly hpBarFill: THREE.InstancedMesh;

  // Soft Target Lock-On Reticle (1 draw call, hidden when no target in range)
  private readonly lockReticle: THREE.Mesh;
  private readonly lockReticleMat: THREE.MeshBasicMaterial;
  private lockedEnemyId = -1;

  // Pooled Combat Projectiles & Shockwave Rings
  private readonly gustMesh: THREE.InstancedMesh;
  private readonly gustProjs: GustProjectile[] = [];
  private readonly solarArrowMesh: THREE.InstancedMesh;
  private readonly solarArrows: SolarArrow[] = [];
  private readonly iceBoltMesh: THREE.InstancedMesh;
  private readonly iceBolts: IceBolt[] = [];
  private readonly shockwaveMesh: THREE.InstancedMesh;
  private readonly shockwaves: ShockwaveRing[] = [];

  // Pooled Magnetic Aether Essence Orbs
  private readonly essenceMesh: THREE.InstancedMesh;
  private readonly essenceOrbs: EssenceOrb[] = [];

  // Single Pooled Vertex-Colored Particle Emitter (dust, hit sparks, shatter debris)
  private readonly particlePoints: THREE.Points;
  private readonly particlePos = new Float32Array(PARTICLE_POOL_SIZE * 3);
  private readonly particleVel = new Float32Array(PARTICLE_POOL_SIZE * 3);
  private readonly particleCol = new Float32Array(PARTICLE_POOL_SIZE * 3);
  private readonly particleLife = new Float32Array(PARTICLE_POOL_SIZE);
  private readonly particleMaxLife = new Float32Array(PARTICLE_POOL_SIZE);
  private particleCursor = 0;
  private particlesActive = false;

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly tmpColor = new THREE.Color();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly colorWhite = new THREE.Color(0xffffff);
  private readonly colorFlash = new THREE.Color(0xfff6e0);
  private readonly colorTelegraph = new THREE.Color(0xff7a1a);
  private readonly colorStalkerEye = new THREE.Color(0xc2ff4d);
  private readonly colorGolemCore = new THREE.Color(0xff9b38);
  private readonly colorWispCore = new THREE.Color(0x7af4ff);
  private readonly colorWispStagger = new THREE.Color(0xffd066);
  private readonly colorSentinelCore = new THREE.Color(0x64faff);
  private readonly colorOwlStun = new THREE.Color(0x52f8ff);
  private readonly colorFrozen = new THREE.Color(0x76e8ff);

  constructor(scene: THREE.Object3D, particleTexture: THREE.Texture, audio: AudioManager) {
    this.audio = audio;

    // --- 1. Build Sculpted Low-Poly Enemy Geometries ---
    const stalkerGeoms = this.createStalkerGeometries();
    const golemGeoms = this.createGolemGeometries();
    const wispGeoms = this.createWispGeometries();
    const sentinelGeoms = this.createSentinelGeometries();

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.0,
      flatShading: true,
    });
    applyFresnelRim(bodyMat, 1.12);
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    const auraMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.stalkerBody = this.createEnemyInstancedMesh(stalkerGeoms.body, bodyMat, 5);
    this.stalkerGlow = this.createEnemyInstancedMesh(stalkerGeoms.glow, glowMat, 5);
    this.golemBody = this.createEnemyInstancedMesh(golemGeoms.body, bodyMat, 5);
    this.golemGlow = this.createEnemyInstancedMesh(golemGeoms.glow, glowMat, 5);
    this.wispBody = this.createEnemyInstancedMesh(wispGeoms.body, bodyMat, 5);
    this.wispAura = this.createEnemyInstancedMesh(wispGeoms.glow, auraMat, 5);
    this.wispAura.renderOrder = 3;
    this.sentinelBody = this.createEnemyInstancedMesh(sentinelGeoms.body, bodyMat, 4);
    this.sentinelAura = this.createEnemyInstancedMesh(sentinelGeoms.glow, auraMat, 4);
    this.sentinelAura.renderOrder = 3;

    scene.add(
      this.stalkerBody,
      this.stalkerGlow,
      this.golemBody,
      this.golemGlow,
      this.wispBody,
      this.wispAura,
      this.sentinelBody,
      this.sentinelAura
    );

    // --- 2. Spawn 19 Enemies Across All 4 Biomes (5 per ground biome + 4 Sky Sentinels) ---
    const stalkerCoords: Array<[number, number]> = [
      [12, -26], // Trail overlook north of spawn
      [44, -22], // Eastern grassy ridge
      [-44, -48], // Northwest cliffside bluff
      [60, -54], // Northeast highland plateau
      [-14, 30], // Southern sunlit clearing
    ];
    const golemCoords: Array<[number, number]> = [
      [SUNSTONE_X + 12, SUNSTONE_Z - 12], // Ancient Sun Arch eastern plaza
      [112, 138], // Western sandstone mesa
      [176, 114], // Northern sandstone mesa
      [116, 178], // Southwest terracotta mesa
      [166, 192], // Southern canyon alcove
    ];
    const wispCoords: Array<[number, number]> = [
      [FROSTPEAK_X + 34, FROSTPEAK_Z + 42], // Lower thermal updraft ridge
      [FROSTPEAK_X + 18, FROSTPEAK_Z + 22], // Mid-upper alpine approach
      [-146, -150], // Snow-dusted pine slope
      [-158, -202], // Western glacial ridge
      [-98, -224], // Northern alpine crest
    ];

    let nextId = 0;
    for (let i = 0; i < stalkerCoords.length; i++) {
      const site = ensureDrySpawn(stalkerCoords[i][0], stalkerCoords[i][1]);
      this.enemies.push({
        id: nextId++,
        type: 'stalker',
        typeSlot: i,
        homeX: site.x,
        homeZ: site.z,
        x: site.x,
        y: site.y,
        z: site.z,
        vx: 0,
        vz: 0,
        yaw: i * 1.2,
        hp: 60,
        maxHp: 60,
        radius: 0.72,
        height: 1.45,
        alive: true,
        respawnTimer: 0,
        aiState: 'patrol',
        stateTimer: 0,
        attackCooldown: 0.5,
        hitFlashTimer: 0,
        stunFlashTimer: 0,
        patrolPhase: i * 1.4,
        lungeHitDone: false,
        slamDone: false,
        staggerDropY: 0,
        frozenTimer: 0,
        freezeElapsed: 0,
        chillTimer: 0,
        essenceDrops: 2,
      });
    }

    for (let i = 0; i < golemCoords.length; i++) {
      const site = ensureDrySpawn(golemCoords[i][0], golemCoords[i][1]);
      this.enemies.push({
        id: nextId++,
        type: 'golem',
        typeSlot: i,
        homeX: site.x,
        homeZ: site.z,
        x: site.x,
        y: site.y,
        z: site.z,
        vx: 0,
        vz: 0,
        yaw: i * 1.1,
        hp: 120,
        maxHp: 120,
        radius: 1.18,
        height: 2.8,
        alive: true,
        respawnTimer: 0,
        aiState: 'patrol',
        stateTimer: 0,
        attackCooldown: 1.0,
        hitFlashTimer: 0,
        stunFlashTimer: 0,
        patrolPhase: i * 1.7,
        lungeHitDone: false,
        slamDone: false,
        staggerDropY: 0,
        frozenTimer: 0,
        freezeElapsed: 0,
        chillTimer: 0,
        essenceDrops: 4,
      });
    }

    for (let i = 0; i < wispCoords.length; i++) {
      const [wx, wz] = wispCoords[i];
      const wy = getTerrainHeight(wx, wz) + 2.65;
      this.enemies.push({
        id: nextId++,
        type: 'wisp',
        typeSlot: i,
        homeX: wx,
        homeZ: wz,
        x: wx,
        y: wy,
        z: wz,
        vx: 0,
        vz: 0,
        yaw: i * 0.9,
        hp: 75,
        maxHp: 75,
        radius: 0.78,
        height: 1.7,
        alive: true,
        respawnTimer: 0,
        aiState: 'patrol',
        stateTimer: 0,
        attackCooldown: 1.4,
        hitFlashTimer: 0,
        stunFlashTimer: 0,
        patrolPhase: i * 1.3,
        lungeHitDone: false,
        slamDone: false,
        staggerDropY: 0,
        frozenTimer: 0,
        freezeElapsed: 0,
        chillTimer: 0,
        essenceDrops: 3,
      });
    }

    // 4 Agile Floating Sky Sentinels patrolling Sky Islands 1, 2, 3, and 4 (distance-culled when on ground)
    const sentinelIslandIndices = [1, 2, 3, 4];
    for (let i = 0; i < sentinelIslandIndices.length; i++) {
      const isl = SKY_ISLANDS[sentinelIslandIndices[i]];
      const sx = isl.x + (i % 2 === 0 ? 3.2 : -3.2);
      const sz = isl.z + (i < 2 ? -2.2 : 2.8);
      this.enemies.push({
        id: nextId++,
        type: 'sentinel',
        typeSlot: i,
        homeX: sx,
        homeZ: sz,
        fixedBaseY: isl.topY,
        x: sx,
        y: isl.topY + 2.25,
        z: sz,
        vx: 0,
        vz: 0,
        yaw: i * 1.5,
        hp: 95,
        maxHp: 95,
        radius: 0.85,
        height: 1.9,
        alive: true,
        respawnTimer: 0,
        aiState: 'patrol',
        stateTimer: 0,
        attackCooldown: 1.5,
        hitFlashTimer: 0,
        stunFlashTimer: 0,
        patrolPhase: i * 1.6,
        lungeHitDone: false,
        slamDone: false,
        staggerDropY: 0,
        frozenTimer: 0,
        freezeElapsed: 0,
        chillTimer: 0,
        essenceDrops: 4,
      });
    }

    // --- 2.5. Pooled Translucent Angled Ice Shards (Frost Staff) & Shatter Shards (0 draw calls when idle) ---
    this.freezeShards = new FreezeShardPool(scene, this.enemies.length);

    const shardGeom = new THREE.OctahedronGeometry(0.24, 0);
    shardGeom.scale(0.62, 1.48, 0.52);
    const shardMat = new THREE.MeshBasicMaterial({
      color: 0xc2f8ff,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.iceShardMesh = this.createEnemyInstancedMesh(shardGeom, shardMat, MAX_ICE_SHARDS);
    this.iceShardMesh.renderOrder = 6;
    scene.add(this.iceShardMesh);
    for (let i = 0; i < MAX_ICE_SHARDS; i++) {
      this.iceShards.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        life: 0,
        maxLife: 0.7,
        scale: 1,
      });
    }

    // --- 3. World-Space Enemy HP Bars (visible only when damaged) ---
    const bgGeom = new THREE.PlaneGeometry(1.36, 0.16);
    const bgMat = new THREE.MeshBasicMaterial({
      color: 0x0f1620,
      transparent: true,
      opacity: 0.82,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.hpBarBg = this.createEnemyInstancedMesh(bgGeom, bgMat, this.enemies.length);
    this.hpBarBg.renderOrder = 6;

    const fillGeom = new THREE.PlaneGeometry(1.26, 0.095);
    fillGeom.translate(0.63, 0, 0.01); // Left-aligned so scale.x drains cleanly left-to-right
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0xff5a4e,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.hpBarFill = this.createEnemyInstancedMesh(fillGeom, fillMat, this.enemies.length);
    this.hpBarFill.renderOrder = 7;
    scene.add(this.hpBarBg, this.hpBarFill);

    // --- 4. Compact Lock-On Reticle (~40% smaller, thin cyan diamond/ring + dark contrast backing for snow) ---
    const bakeReticlePart = (
      innerR: number,
      outerR: number,
      segs: number,
      zOff: number,
      hex: number
    ): THREE.BufferGeometry => {
      const g = new THREE.RingGeometry(innerR, outerR, segs).toNonIndexed();
      g.translate(0, 0, zOff);
      const count = g.attributes.position.count;
      const arr = new Float32Array(count * 3);
      const col = new THREE.Color(hex);
      for (let v = 0; v < count; v++) {
        arr[v * 3] = col.r;
        arr[v * 3 + 1] = col.g;
        arr[v * 3 + 2] = col.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const rDiamondBack = bakeReticlePart(0.365, 0.475, 4, -0.002, 0x071a26);
    const rRingBack = bakeReticlePart(0.225, 0.295, 20, -0.002, 0x071a26);
    const rDiamondFront = bakeReticlePart(0.395, 0.445, 4, 0.002, 0x4ef6ff);
    const rRingFront = bakeReticlePart(0.245, 0.275, 20, 0.002, 0x94fbff);
    const reticleGeom = mergeGeometries(
      [rDiamondBack, rRingBack, rDiamondFront, rRingFront],
      false
    ) ?? new THREE.RingGeometry(0.39, 0.45, 4);
    rDiamondBack.dispose();
    rRingBack.dispose();
    rDiamondFront.dispose();
    rRingFront.dispose();

    this.lockReticleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      toneMapped: false,
    });
    this.lockReticle = new THREE.Mesh(reticleGeom, this.lockReticleMat);
    this.lockReticle.visible = false;
    this.lockReticle.renderOrder = 8;
    scene.add(this.lockReticle);

    // --- 5. Pooled Player Gust Blast & Sun Bow Solar Arrow Projectiles ---
    const gustCore = new THREE.OctahedronGeometry(0.36, 0);
    const gustHalo = new THREE.TorusGeometry(0.56, 0.075, 5, 14);
    const gustMerged = buildColoredMergedGeometry([
      { geometry: gustCore, matrix: new THREE.Matrix4(), color: 0xaaffff },
      { geometry: gustHalo, matrix: new THREE.Matrix4().makeRotationX(Math.PI / 2), color: 0x4ef2e0 },
    ]);
    gustCore.dispose();
    gustHalo.dispose();

    const gustMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.gustMesh = this.createEnemyInstancedMesh(gustMerged, gustMat, MAX_GUST_PROJ);
    this.gustMesh.renderOrder = 5;
    scene.add(this.gustMesh);
    for (let i = 0; i < MAX_GUST_PROJ; i++) {
      this.gustProjs.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
    }

    const arrowTipG = new THREE.ConeGeometry(0.16, 0.56, 5);
    const arrowShaftG = new THREE.CylinderGeometry(0.055, 0.032, 1.35, 5);
    const arrowFletchG = new THREE.OctahedronGeometry(0.18, 0);
    const arrowMerged = buildColoredMergedGeometry([
      { geometry: arrowTipG, matrix: new THREE.Matrix4().makeTranslation(0, 0.72, 0), color: 0xfff8b8 },
      { geometry: arrowShaftG, matrix: new THREE.Matrix4().makeTranslation(0, -0.05, 0), color: 0xffc842 },
      { geometry: arrowFletchG, matrix: new THREE.Matrix4().makeTranslation(0, -0.68, 0), color: 0xff9428 },
    ]);
    arrowTipG.dispose();
    arrowShaftG.dispose();
    arrowFletchG.dispose();

    const arrowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.solarArrowMesh = this.createEnemyInstancedMesh(arrowMerged, arrowMat, MAX_SOLAR_ARROWS);
    this.solarArrowMesh.renderOrder = 6;
    scene.add(this.solarArrowMesh);
    for (let i = 0; i < MAX_SOLAR_ARROWS; i++) {
      this.solarArrows.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        charged: false,
      });
    }

    // --- 6. Pooled Frost Wisp Ice Bolts ---
    const iceGeom = new THREE.OctahedronGeometry(0.28, 0);
    iceGeom.scale(0.65, 0.65, 2.2);
    const iceMat = new THREE.MeshBasicMaterial({
      color: 0x9cf4ff,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.iceBoltMesh = this.createEnemyInstancedMesh(iceGeom, iceMat, MAX_ICE_BOLTS);
    this.iceBoltMesh.renderOrder = 5;
    scene.add(this.iceBoltMesh);
    for (let i = 0; i < MAX_ICE_BOLTS; i++) {
      this.iceBolts.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
    }

    // --- 7. Pooled Sandstone Golem Ground-Slam Shockwave Rings ---
    const shockGeom = new THREE.RingGeometry(0.76, 1.0, 28);
    shockGeom.rotateX(-Math.PI / 2);
    const shockMat = new THREE.MeshBasicMaterial({
      color: 0xffa038,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.shockwaveMesh = this.createEnemyInstancedMesh(shockGeom, shockMat, MAX_SHOCKWAVES);
    this.shockwaveMesh.renderOrder = 4;
    scene.add(this.shockwaveMesh);
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      this.shockwaves.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        radius: 0,
        maxRadius: 7.2,
        age: 0,
        maxAge: 0.72,
        hitPlayer: false,
      });
    }

    // --- 8. Pooled Magnetic Aether Essence Orbs ---
    const orbGeom = new THREE.OctahedronGeometry(0.26, 0);
    const orbMat = new THREE.MeshBasicMaterial({
      color: 0xc29eff,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.essenceMesh = this.createEnemyInstancedMesh(orbGeom, orbMat, MAX_ESSENCE_ORBS);
    this.essenceMesh.renderOrder = 5;
    scene.add(this.essenceMesh);
    for (let i = 0; i < MAX_ESSENCE_ORBS; i++) {
      this.essenceOrbs.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, minFloorY: 0 });
    }

    // --- 9. Shared Pooled Particle System (Dodge Dust, Hit Sparks, Enemy Death Shatter) ---
    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      this.particlePos[i * 3 + 1] = -999;
      this.particleCol[i * 3] = 1;
      this.particleCol[i * 3 + 1] = 1;
      this.particleCol[i * 3 + 2] = 1;
    }
    const pGeom = new THREE.BufferGeometry();
    pGeom.setAttribute('position', new THREE.BufferAttribute(this.particlePos, 3));
    pGeom.setAttribute('color', new THREE.BufferAttribute(this.particleCol, 3));
    const pMat = new THREE.PointsMaterial({
      map: particleTexture,
      size: 0.44,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.particlePoints = new THREE.Points(pGeom, pMat);
    this.particlePoints.visible = false;
    this.particlePoints.frustumCulled = false;
    this.particlePoints.renderOrder = 6;
    freezeStaticObject(this.particlePoints);
    scene.add(this.particlePoints);
  }

  public setCombatHooks(hooks: EnemyCombatHooks): void {
    this.hooks = hooks;
  }

  private meleeDamageMultiplier = 1.0;
  private meleeReachBonus = 0.0;
  private gustDamageMultiplier = 1.0;
  private bowDamageMultiplier = 1.0;
  private bladeFrostChillEnabled = false;

  public setDamageMultipliers(
    meleeMult: number,
    gustMult: number,
    bladeTier = 0,
    bowMult = 1.0,
    bladeFrostChill = false
  ): void {
    this.meleeDamageMultiplier = meleeMult;
    this.gustDamageMultiplier = gustMult;
    this.meleeReachBonus = bladeTier * 0.28;
    this.bowDamageMultiplier = bowMult;
    this.bladeFrostChillEnabled = bladeFrostChill;
  }

  /**
   * Finds the nearest alive enemy of a given species for Storyline compass waypoints (zero allocations).
   */
  public collectContactShadows(
    shadows: { emit: (x: number, y: number, z: number, d: number, s?: number) => void },
    focusPos: THREE.Vector3
  ): void {
    const maxSq = 50 * 50;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const dx = e.x - focusPos.x;
      const dz = e.z - focusPos.z;
      if (dx * dx + dz * dz <= maxSq) {
        const groundY = e.fixedBaseY !== undefined ? e.fixedBaseY : getTerrainHeight(e.x, e.z);
        const hAbove = Math.max(0, e.y - groundY);
        const strength = Math.max(0.28, 0.88 - hAbove * 0.14);
        const diam = Math.max(0.9, e.radius * 2.65);
        shadows.emit(e.x, groundY, e.z, diam, strength);
      }
    }
  }

  public getNearestAliveOfType(
    type: EnemyType,
    playerPos: THREE.Vector3,
    outPos: THREE.Vector3
  ): boolean {
    let best: EnemyEntity | null = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || e.type !== type) continue;
      const dx = e.x - playerPos.x;
      const dz = e.z - playerPos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = e;
      }
    }
    if (!best) return false;
    outPos.set(best.x, best.y, best.z);
    return true;
  }

  private createEnemyInstancedMesh(
    geom: THREE.BufferGeometry,
    mat: THREE.Material,
    count: number
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geom, mat, count);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.visible = false;
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, this.zeroMatrix);
      mesh.setColorAt(i, this.colorWhite);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    freezeStaticObject(mesh);
    return mesh;
  }

  private createStalkerGeometries(): { body: THREE.BufferGeometry; glow: THREE.BufferGeometry } {
    const d = new THREE.Object3D();
    const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
      d.position.set(px, py, pz);
      d.rotation.set(rx, ry, rz);
      d.scale.set(sx, sy, sz);
      d.updateMatrix();
      return d.matrix.clone();
    };

    const torsoG = new THREE.DodecahedronGeometry(0.46, 0);
    const headG = new THREE.ConeGeometry(0.32, 0.58, 5);
    const legG = new THREE.CylinderGeometry(0.11, 0.08, 0.62, 5);
    const hornG = new THREE.ConeGeometry(0.08, 0.42, 4);
    const tailG = new THREE.ConeGeometry(0.14, 0.72, 5);

    const body = buildColoredMergedGeometry([
      { geometry: torsoG, matrix: bake(0, 0.72, -0.04, 0.18, 0, 0, 0.95, 0.85, 1.32), color: 0x355c32 },
      { geometry: headG, matrix: bake(0, 0.92, 0.56, Math.PI * 0.46, 0, 0), color: 0x263d28 },
      { geometry: hornG, matrix: bake(-0.2, 1.18, 0.42, -0.45, 0, 0.35), color: 0x6f4c7a },
      { geometry: hornG, matrix: bake(0.2, 1.18, 0.42, -0.45, 0, -0.35), color: 0x6f4c7a },
      { geometry: legG, matrix: bake(-0.34, 0.32, 0.28, -0.18, 0, 0), color: 0x2a3624 },
      { geometry: legG, matrix: bake(0.34, 0.32, 0.28, -0.18, 0, 0), color: 0x2a3624 },
      { geometry: legG, matrix: bake(-0.32, 0.32, -0.36, 0.18, 0, 0), color: 0x2a3624 },
      { geometry: legG, matrix: bake(0.32, 0.32, -0.36, 0.18, 0, 0), color: 0x2a3624 },
      { geometry: tailG, matrix: bake(0, 0.68, -0.78, -Math.PI * 0.44, 0, 0), color: 0x456e3a },
    ]);

    const eyeG = new THREE.OctahedronGeometry(0.09, 0);
    const spineG = new THREE.OctahedronGeometry(0.13, 0);
    const glow = buildColoredMergedGeometry([
      { geometry: eyeG, matrix: bake(-0.14, 0.96, 0.72), color: 0xffffff },
      { geometry: eyeG, matrix: bake(0.14, 0.96, 0.72), color: 0xffffff },
      { geometry: spineG, matrix: bake(0, 1.16, 0.02, 0, 0, 0, 0.7, 1.4, 0.8), color: 0xffffff },
      { geometry: spineG, matrix: bake(0, 1.06, -0.34, -0.3, 0, 0, 0.6, 1.2, 0.7), color: 0xffffff },
    ]);

    torsoG.dispose();
    headG.dispose();
    legG.dispose();
    hornG.dispose();
    tailG.dispose();
    eyeG.dispose();
    spineG.dispose();
    return { body, glow };
  }

  private createGolemGeometries(): { body: THREE.BufferGeometry; glow: THREE.BufferGeometry } {
    const d = new THREE.Object3D();
    const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
      d.position.set(px, py, pz);
      d.rotation.set(rx, ry, rz);
      d.scale.set(sx, sy, sz);
      d.updateMatrix();
      return d.matrix.clone();
    };

    const torsoG = new THREE.BoxGeometry(1.38, 1.25, 0.96);
    const shoulderG = new THREE.DodecahedronGeometry(0.56, 0);
    const armG = new THREE.BoxGeometry(0.48, 1.18, 0.52);
    const legG = new THREE.BoxGeometry(0.46, 0.88, 0.54);
    const headG = new THREE.CylinderGeometry(0.32, 0.42, 0.48, 6);

    const body = buildColoredMergedGeometry([
      { geometry: torsoG, matrix: bake(0, 1.48, 0), color: 0xc97b46 },
      { geometry: headG, matrix: bake(0, 2.26, 0.08), color: 0xa45432 },
      { geometry: shoulderG, matrix: bake(-0.92, 1.94, 0, 0.1, 0.2, 0.18), color: 0xb66238 },
      { geometry: shoulderG, matrix: bake(0.92, 1.94, 0, 0.1, -0.2, -0.18), color: 0xb66238 },
      { geometry: armG, matrix: bake(-1.02, 1.08, 0.14, -0.12, 0, 0.08), color: 0x7c4632 },
      { geometry: armG, matrix: bake(1.02, 1.08, 0.14, -0.12, 0, -0.08), color: 0x7c4632 },
      { geometry: legG, matrix: bake(-0.42, 0.44, 0), color: 0x6b3e2e },
      { geometry: legG, matrix: bake(0.42, 0.44, 0), color: 0x6b3e2e },
    ]);

    const coreG = new THREE.OctahedronGeometry(0.32, 0);
    const visorG = new THREE.BoxGeometry(0.44, 0.11, 0.12);
    const glow = buildColoredMergedGeometry([
      { geometry: coreG, matrix: bake(0, 1.48, 0.46, 0, 0, 0, 1.0, 1.15, 0.5), color: 0xffffff },
      { geometry: visorG, matrix: bake(0, 2.28, 0.36), color: 0xffffff },
    ]);

    torsoG.dispose();
    shoulderG.dispose();
    armG.dispose();
    legG.dispose();
    headG.dispose();
    coreG.dispose();
    visorG.dispose();
    return { body, glow };
  }

  private createWispGeometries(): { body: THREE.BufferGeometry; glow: THREE.BufferGeometry } {
    const d = new THREE.Object3D();
    const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
      d.position.set(px, py, pz);
      d.rotation.set(rx, ry, rz);
      d.scale.set(sx, sy, sz);
      d.updateMatrix();
      return d.matrix.clone();
    };

    const crystalG = new THREE.OctahedronGeometry(0.48, 0);
    const finG = new THREE.OctahedronGeometry(0.22, 0);
    const body = buildColoredMergedGeometry([
      { geometry: crystalG, matrix: bake(0, 0, 0, 0, 0, 0, 0.85, 1.55, 0.85), color: 0xaef6ff },
      { geometry: finG, matrix: bake(-0.56, 0.18, 0, 0, 0, 0.42, 0.5, 1.35, 0.5), color: 0x5cc8f2 },
      { geometry: finG, matrix: bake(0.56, 0.18, 0, 0, 0, -0.42, 0.5, 1.35, 0.5), color: 0x5cc8f2 },
      { geometry: finG, matrix: bake(0, 0.18, -0.56, -0.42, 0, 0, 0.5, 1.35, 0.5), color: 0x5cc8f2 },
      { geometry: finG, matrix: bake(0, 0.18, 0.56, 0.42, 0, 0, 0.5, 1.35, 0.5), color: 0x5cc8f2 },
    ]);

    const ringG = new THREE.TorusGeometry(0.84, 0.055, 5, 18);
    const glow = buildColoredMergedGeometry([
      { geometry: ringG, matrix: bake(0, 0, 0, Math.PI * 0.46, 0, 0), color: 0xffffff },
    ]);

    crystalG.dispose();
    finG.dispose();
    ringG.dispose();
    return { body, glow };
  }

  /**
   * Sculpted floating crystal-ring Sky Sentinel (1 body draw call + 1 glowing energy ring aura).
   */
  private createSentinelGeometries(): { body: THREE.BufferGeometry; glow: THREE.BufferGeometry } {
    const d = new THREE.Object3D();
    const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
      d.position.set(px, py, pz);
      d.rotation.set(rx, ry, rz);
      d.scale.set(sx, sy, sz);
      d.updateMatrix();
      return d.matrix.clone();
    };

    const coreG = new THREE.OctahedronGeometry(0.42, 0);
    const petalG = new THREE.ConeGeometry(0.18, 0.72, 4);
    const ringSegG = new THREE.BoxGeometry(0.24, 0.14, 0.56);

    const bodyParts: ColoredPart[] = [
      { geometry: coreG, matrix: bake(0, 0, 0, 0, 0, 0, 0.9, 1.38, 0.9), color: 0xf4eee0 },
      { geometry: petalG, matrix: bake(0, 0.84, 0, 0, 0, 0), color: 0xe6c878 },
      { geometry: petalG, matrix: bake(0, -0.84, 0, Math.PI, 0, 0), color: 0xe6c878 },
    ];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      bodyParts.push({
        geometry: ringSegG,
        matrix: bake(Math.cos(a) * 0.92, 0, Math.sin(a) * 0.92, 0, -a, 0.22),
        color: i % 2 === 0 ? 0xd9e8f5 : 0xe8cc7a,
      });
    }
    const body = buildColoredMergedGeometry(bodyParts);

    const outerRingG = new THREE.TorusGeometry(1.06, 0.06, 5, 20);
    const innerRingG = new THREE.TorusGeometry(0.72, 0.045, 5, 16);
    const glow = buildColoredMergedGeometry([
      { geometry: outerRingG, matrix: bake(0, 0, 0, Math.PI * 0.42, 0, 0), color: 0xffffff },
      { geometry: innerRingG, matrix: bake(0, 0, 0, -Math.PI * 0.32, Math.PI * 0.25, 0), color: 0xffffff },
    ]);

    coreG.dispose();
    petalG.dispose();
    ringSegG.dispose();
    outerRingG.dispose();
    innerRingG.dispose();
    return { body, glow };
  }

  /**
   * Finds the nearest alive enemy actively near the player for the Spirit Owl's Combat Assist swoop.
   * Returns enemy ID (>= 0) and writes its 3D target point into `outPos`, or returns -1 if none.
   */
  public findNearestCombatEnemy(
    playerPos: THREE.Vector3,
    maxDist: number,
    outPos: THREE.Vector3
  ): number {
    let bestEnemy: EnemyEntity | null = null;
    let bestDistSq = maxDist * maxDist;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      // Only assist in active combat (chasing, telegraphing, attacking, recovering, or damaged/very close)
      const inCombat = e.aiState !== 'patrol' || e.hp < e.maxHp;
      const dx = e.x - playerPos.x;
      const dy = e.y - playerPos.y;
      const dz = e.z - playerPos.z;
      const dist3DSq = dx * dx + dy * dy + dz * dz;
      if (!inCombat && dist3DSq > 12.5 * 12.5) continue;
      if (dist3DSq < bestDistSq) {
        bestDistSq = dist3DSq;
        bestEnemy = e;
      }
    }

    if (!bestEnemy) return -1;
    const isHover = bestEnemy.type === 'wisp' || bestEnemy.type === 'sentinel';
    outPos.set(bestEnemy.x, isHover ? bestEnemy.y : bestEnemy.y + bestEnemy.height * 0.65, bestEnemy.z);
    return bestEnemy.id;
  }

  /**
   * Applies the Spirit Owl's Combat Assist swoop strike: light damage + 1.5s stun with cyan flash!
   */
  public applyOwlAssistStrike(
    enemyId: number,
    playerPos: THREE.Vector3,
    damage = 18,
    stunSeconds = 1.5
  ): boolean {
    let target: EnemyEntity | null = null;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].id === enemyId) {
        target = this.enemies[i];
        break;
      }
    }
    if (!target || !target.alive) return false;

    const dx = target.x - playerPos.x;
    const dz = target.z - playerPos.z;
    const len = Math.max(0.1, Math.hypot(dx, dz));

    this.damageEnemy(target, damage, dx / len, dz / len, 6.5, true);
    if (target.alive) {
      target.aiState = 'stagger';
      target.stateTimer = Math.max(target.stateTimer, stunSeconds);
      target.stunFlashTimer = stunSeconds;
      if (target.type === 'wisp' || target.type === 'sentinel') {
        target.staggerDropY = 1.45;
      }
    }
    const burstY = target.type === 'wisp' || target.type === 'sentinel' ? target.y : target.y + target.height * 0.65;
    this.spawnParticles(target.x, burstY, target.z, 18, 0.38, 0.98, 1.0, 5.8);
    return true;
  }

  /**
   * Finds the closest alive enemy within `maxRange` in front of the player for soft lock-on.
   * Writes the enemy's 3D center mass into `outPos` (zero allocations).
   */
  public getSoftLockTarget(
    playerPos: THREE.Vector3,
    fwdX: number,
    fwdZ: number,
    outPos: THREE.Vector3,
    maxRange = LOCK_ON_RANGE
  ): boolean {
    let bestEnemy: EnemyEntity | null = null;
    let bestScore = Infinity;
    const maxRangeSq = maxRange * maxRange;
    const maxVertical = maxRange > 14 ? 22.0 : 7.5;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      if (Math.abs(e.y - playerPos.y) > maxVertical) continue;
      const dx = e.x - playerPos.x;
      const dz = e.z - playerPos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > maxRangeSq || distSq < 0.0001) continue;

      const dist = Math.sqrt(distSq);
      const dot = (dx * fwdX + dz * fwdZ) / dist;
      const minDot = maxRange > 14 ? 0.42 : 0.12;
      if (dot < minDot && dist > 4.5) continue;

      const score = dist * (1.25 - Math.max(0, dot) * 0.45);
      if (score < bestScore) {
        bestScore = score;
        bestEnemy = e;
      }
    }

    if (!bestEnemy) {
      this.lockedEnemyId = -1;
      return false;
    }

    this.lockedEnemyId = bestEnemy.id;
    const isHover = bestEnemy.type === 'wisp' || bestEnemy.type === 'sentinel';
    const targetY = isHover ? bestEnemy.y : bestEnemy.y + bestEnemy.height * 0.52;
    outPos.set(bestEnemy.x, targetY, bestEnemy.z);
    return true;
  }

  /**
   * Resolves horizontal circle pushback against grounded alive enemies (skipped during dodge-roll).
   */
  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || e.type === 'wisp' || e.type === 'sentinel') continue;
      if (Math.abs(position.y - e.y) > 3.2) continue;
      const dx = position.x - e.x;
      const dz = position.z - e.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > ENEMY_CULL_DIST_SQ) continue;
      const minDist = e.radius + playerRadius;
      if (distSq < minDist * minDist && distSq > 0.0001) {
        const dist = Math.sqrt(distSq);
        const push = (minDist - dist) / dist;
        position.x += dx * push;
        position.z += dz * push;
      }
    }
  }

  /**
   * Triggers a high-damage Frost Shatter burst when hitting a frozen enemy with Wind Blade or Plunge Slam!
   */
  private triggerFrostShatter(e: EnemyEntity, dirX: number, dirZ: number): void {
    e.frozenTimer = 0;
    e.freezeElapsed = 0;
    const isHover = e.type === 'wisp' || e.type === 'sentinel';
    const burstY = isHover ? e.y : e.y + e.height * 0.56;
    const shatterBonus = Math.round(58 * this.meleeDamageMultiplier);

    this.spawnIceShards(e.x, burstY, e.z, 16);
    this.spawnParticles(e.x, burstY, e.z, 22, 0.72, 0.96, 1.0, 8.2);
    this.audio.playFrostShatter();
    nativeBridge.hapticHeavy();
    this.hooks?.onHitStop(0.055, 0.28);
    this.hooks?.onFrostShatter?.();

    this.damageEnemy(e, shatterBonus, dirX, dirZ, 15.0, true);

    // Small 3.8m radial shatter AoE splashing adjacent foes
    const splashDmg = Math.round(26 * this.meleeDamageMultiplier);
    for (let j = 0; j < this.enemies.length; j++) {
      const other = this.enemies[j];
      if (!other.alive || other.id === e.id) continue;
      const sdx = other.x - e.x;
      const sdz = other.z - e.z;
      const sDistSq = sdx * sdx + sdz * sdz;
      if (sDistSq > 3.8 * 3.8 || Math.abs(other.y - e.y) > 3.6) continue;
      const sDist = Math.max(0.1, Math.sqrt(sDistSq));
      this.damageEnemy(other, splashDmg, sdx / sDist, sdz / sDist, 9.5, false);
    }
  }

  private spawnIceShards(x: number, y: number, z: number, count: number): void {
    let spawned = 0;
    for (let i = 0; i < MAX_ICE_SHARDS && spawned < count; i++) {
      const s = this.iceShards[i];
      if (s.active) continue;
      const a = (spawned / Math.max(1, count)) * Math.PI * 2 + Math.random() * 0.5;
      const spd = 4.2 + Math.random() * 5.6;
      s.active = true;
      s.x = x + (Math.random() - 0.5) * 0.55;
      s.y = y + (Math.random() - 0.5) * 0.55;
      s.z = z + (Math.random() - 0.5) * 0.55;
      s.vx = Math.cos(a) * spd;
      s.vy = 3.2 + Math.random() * 5.8;
      s.vz = Math.sin(a) * spd;
      s.rx = Math.random() * Math.PI * 2;
      s.ry = Math.random() * Math.PI * 2;
      s.rz = Math.random() * Math.PI * 2;
      s.vrx = (Math.random() - 0.5) * 14.0;
      s.vry = (Math.random() - 0.5) * 14.0;
      s.maxLife = 0.52 + Math.random() * 0.34;
      s.life = s.maxLife;
      s.scale = 0.72 + Math.random() * 0.65;
      spawned++;
    }
  }

  /**
   * Applies 3-hit melee combo or aerial dive-attack hit detection with Frost Shatter, knockback & hit-stop.
   */
  public handleMeleeSwing(
    origin: THREE.Vector3,
    facingYaw: number,
    comboStep: number,
    isDive: boolean
  ): void {
    const reach = (isDive ? 3.3 : comboStep === 2 ? 3.45 : 2.95) + this.meleeReachBonus;
    const rawDmg = isDive ? 26 : comboStep === 2 ? 32 : comboStep === 1 ? 23 : 20;
    const baseDmg = Math.round(rawDmg * this.meleeDamageMultiplier);
    const knockForce = isDive ? 10.5 : comboStep === 2 ? 12.5 : 8.0;
    const fwdX = Math.sin(facingYaw);
    const fwdZ = Math.cos(facingYaw);
    let anyHit = false;
    let anyShatter = false;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const dx = e.x - origin.x;
      const dz = e.z - origin.z;
      const maxR = reach + e.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq > maxR * maxR) continue;

      const isHover = e.type === 'wisp' || e.type === 'sentinel';
      const enemyMidY = isHover ? e.y : e.y + e.height * 0.5;
      const dy = Math.abs(origin.y + 1.0 - enemyMidY);
      if (dy > (isDive ? 3.2 : 2.6)) continue;

      const dist = Math.sqrt(distSq);
      if (!isDive && comboStep < 2 && dist > 1.1) {
        const dot = (dx * fwdX + dz * fwdZ) / dist;
        if (dot < -0.1) continue;
      }

      const dmg = isDive && isHover ? Math.round(baseDmg * 1.8) : baseDmg;
      const dirX = dist > 0.05 ? dx / dist : fwdX;
      const dirZ = dist > 0.05 ? dz / dist : fwdZ;
      const wasFrozen = e.frozenTimer > 0;
      this.damageEnemy(e, dmg, dirX, dirZ, knockForce, isDive && isHover);
      if (this.bladeFrostChillEnabled && e.alive) {
        e.chillTimer = 3.0;
      }
      if (wasFrozen) {
        this.triggerFrostShatter(e, dirX, dirZ);
        anyShatter = true;
      }
      anyHit = true;
    }

    if (anyHit && !anyShatter) {
      this.audio.playHitImpact(comboStep === 2 || isDive);
      this.hooks?.onHitStop(0.035, comboStep === 2 || isDive ? 0.16 : 0.09);
    }
  }

  /**
   * Radial cyan wind shockwave AoE burst when landing a Mid-Air Plunge Slam (shatters frozen foes!).
   */
  public handleDiveLand(origin: THREE.Vector3): void {
    this.spawnParticles(origin.x, origin.y + 0.35, origin.z, 26, 0.38, 0.98, 1.0, 7.2);
    let anyHit = false;
    let anyShatter = false;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      if (Math.abs(e.y - origin.y) > 5.5) continue;
      const dx = e.x - origin.x;
      const dz = e.z - origin.z;
      const maxR = 5.4 + this.meleeReachBonus + e.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq > maxR * maxR) continue;
      const dist = Math.max(0.1, Math.sqrt(distSq));
      const isHover = e.type === 'wisp' || e.type === 'sentinel';
      const dmg = Math.round((isHover ? 52 : 40) * this.meleeDamageMultiplier);
      const wasFrozen = e.frozenTimer > 0;
      this.damageEnemy(e, dmg, dx / dist, dz / dist, 16.5, isHover);
      if (this.bladeFrostChillEnabled && e.alive) {
        e.chillTimer = 3.0;
      }
      if (wasFrozen) {
        this.triggerFrostShatter(e, dx / dist, dz / dist);
        anyShatter = true;
      }
      anyHit = true;
    }
    if (!anyShatter) {
      this.hooks?.onHitStop(anyHit ? 0.04 : 0, anyHit ? 0.28 : 0.18);
    }
  }

  /**
   * Launches a pooled fast glowing golden Sun Bow solar arrow (snipes aerial foes & Boss Shield Crystals).
   */
  public spawnSolarArrow(
    origin: THREE.Vector3,
    dirX: number,
    dirY: number,
    dirZ: number,
    charged: boolean
  ): void {
    for (let i = 0; i < MAX_SOLAR_ARROWS; i++) {
      const a = this.solarArrows[i];
      if (a.active) continue;
      const spd = charged ? 48.0 : 38.0;
      a.active = true;
      a.x = origin.x;
      a.y = origin.y;
      a.z = origin.z;
      a.vx = dirX * spd;
      a.vy = dirY * spd;
      a.vz = dirZ * spd;
      a.life = 1.6;
      a.charged = charged;
      this.spawnParticles(origin.x, origin.y, origin.z, charged ? 10 : 5, 1.0, 0.88, 0.36, 3.6);
      return;
    }
  }

  /**
   * Casts the Frost Staff's short-range sweeping ice wave, freezing normal foes solid for 3.5s!
   */
  public handleFrostWave(origin: THREE.Vector3, facingYaw: number): void {
    const reach = 7.6 + this.meleeReachBonus;
    const chillDmg = Math.round(16 * this.meleeDamageMultiplier);
    const fwdX = Math.sin(facingYaw);
    const fwdZ = Math.cos(facingYaw);

    this.spawnParticles(
      origin.x + fwdX * 1.8,
      origin.y + 1.0,
      origin.z + fwdZ * 1.8,
      18,
      0.56,
      0.92,
      1.0,
      6.4
    );

    let frozeAny = false;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const dx = e.x - origin.x;
      const dz = e.z - origin.z;
      const maxR = reach + e.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq > maxR * maxR) continue;
      if (Math.abs(e.y - origin.y) > 4.2) continue;

      const dist = Math.sqrt(distSq);
      if (dist > 2.2) {
        const dot = (dx * fwdX + dz * fwdZ) / dist;
        if (dot < 0.36) continue;
      }

      const dirX = dist > 0.05 ? dx / dist : fwdX;
      const dirZ = dist > 0.05 ? dz / dist : fwdZ;
      this.damageEnemy(e, chillDmg, dirX, dirZ, 2.2, false);
      if (e.alive) {
        e.frozenTimer = FREEZE_DURATION;
        e.freezeElapsed = 0;
        e.vx = 0;
        e.vz = 0;
        e.aiState = 'recover';
        e.stateTimer = 0.4;
        e.lungeHitDone = false;
        e.slamDone = false;
        if (e.type === 'wisp' || e.type === 'sentinel') {
          e.staggerDropY = 1.45;
        }
        const burstY = e.type === 'wisp' || e.type === 'sentinel' ? e.y : e.y + e.height * 0.55;
        this.spawnParticles(e.x, burstY, e.z, 12, 0.68, 0.96, 1.0, 4.2);
        frozeAny = true;
      }
    }

    if (frozeAny) {
      nativeBridge.hapticMedium();
      this.hooks?.onHitStop(0.025, 0.1);
    }
  }

  /**
   * Launches a pooled fast glowing Gust Blast projectile.
   */
  public spawnGustBlast(origin: THREE.Vector3, dirX: number, dirY: number, dirZ: number): void {
    for (let i = 0; i < MAX_GUST_PROJ; i++) {
      const p = this.gustProjs[i];
      if (p.active) continue;
      p.active = true;
      p.x = origin.x + dirX * 0.6;
      p.y = origin.y + dirY * 0.4;
      p.z = origin.z + dirZ * 0.6;
      p.vx = dirX * 26.5;
      p.vy = dirY * 26.5;
      p.vz = dirZ * 26.5;
      p.life = 1.45;
      this.spawnParticles(p.x, p.y, p.z, 8, 0.45, 0.98, 0.95, 3.2);
      return;
    }
  }

  /**
   * Spawns a pooled earthy dust burst at the player's feet during a Dodge Roll.
   */
  public spawnDodgeDust(origin: THREE.Vector3): void {
    this.spawnParticles(origin.x, origin.y + 0.18, origin.z, 10, 0.85, 0.88, 0.78, 3.4);
  }

  /**
   * Spawns terrain-matched dust puffs on footsteps, takeoff, and landing (reuses existing particle pool, +0 draw calls).
   */
  public spawnSurfaceDust(
    origin: THREE.Vector3,
    surface: 'grass' | 'dirt' | 'sand' | 'stone' | 'snow' | 'water',
    count = 8
  ): void {
    if (surface === 'snow') {
      this.spawnParticles(origin.x, origin.y + 0.14, origin.z, count, 0.92, 0.96, 1.0, 2.8);
    } else if (surface === 'sand') {
      this.spawnParticles(origin.x, origin.y + 0.14, origin.z, count, 0.92, 0.78, 0.54, 2.9);
    } else if (surface === 'dirt') {
      this.spawnParticles(origin.x, origin.y + 0.14, origin.z, count, 0.72, 0.58, 0.42, 2.6);
    } else if (surface === 'stone') {
      this.spawnParticles(origin.x, origin.y + 0.14, origin.z, count, 0.78, 0.80, 0.82, 2.5);
    } else if (surface === 'grass') {
      this.spawnParticles(origin.x, origin.y + 0.14, origin.z, count, 0.72, 0.78, 0.56, 2.4);
    }
  }

  /**
   * Spawns trailing dust & amber sparks during a Downhill Slope Slide, Wall-Run, or Bridge Grind.
   */
  public spawnSlideSparks(origin: THREE.Vector3): void {
    this.spawnParticles(origin.x, origin.y + 0.14, origin.z, 5, 0.96, 0.84, 0.56, 3.2);
  }

  /**
   * Spawns a crisp swirling cyan wind burst for Wind Vault double-jump, Grapple zip, and Wind Elevator.
   */
  public spawnWindBurst(origin: THREE.Vector3, count = 12): void {
    this.spawnParticles(origin.x, origin.y + 0.25, origin.z, count, 0.42, 0.98, 1.0, 4.4);
  }

  /**
   * Spawns a celebratory golden spark burst on clean 360° Hoverboard Air Spin landing!
   */
  public spawnGoldenBurst(origin: THREE.Vector3): void {
    this.spawnParticles(origin.x, origin.y + 0.32, origin.z, 18, 1.0, 0.88, 0.34, 5.6);
  }

  /**
   * Spawns a warm golden hearth shimmer when resting at a campfire.
   */
  public spawnHealBurst(origin: THREE.Vector3): void {
    this.spawnParticles(origin.x, origin.y + 0.8, origin.z, 20, 1.0, 0.84, 0.42, 4.0);
  }

  /**
   * Clears hostile projectiles & disengages aggro cleanly after player campfire respawn.
   */
  public resetAllAggro(): void {
    for (let i = 0; i < MAX_ICE_BOLTS; i++) this.iceBolts[i].active = false;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) this.shockwaves[i].active = false;
    for (let i = 0; i < MAX_SOLAR_ARROWS; i++) this.solarArrows[i].active = false;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      e.aiState = 'patrol';
      e.stateTimer = 0;
      e.frozenTimer = 0;
      e.freezeElapsed = 0;
      e.attackCooldown = 1.2;
      e.vx = 0;
      e.vz = 0;
    }
    this.freezeShards.clearAll();
  }

  private damageEnemy(
    e: EnemyEntity,
    amount: number,
    dirX: number,
    dirZ: number,
    knockForce: number,
    staggerHover: boolean
  ): void {
    if (!e.alive) return;
    e.hp = Math.max(0, e.hp - amount);
    e.hitFlashTimer = 0.13;

    const resist = e.type === 'golem' ? 0.42 : 1.0;
    e.vx += dirX * knockForce * resist;
    e.vz += dirZ * knockForce * resist;

    const isHover = e.type === 'wisp' || e.type === 'sentinel';
    const sparkY = isHover ? e.y : e.y + e.height * 0.55;
    this.spawnParticles(e.x, sparkY, e.z, 9, 0.48, 0.98, 1.0, 5.2);

    if (staggerHover && isHover && e.hp > 0) {
      e.aiState = 'stagger';
      e.stateTimer = Math.max(e.stateTimer, 2.0);
      e.staggerDropY = 1.55;
    }

    if (e.hp <= 0) {
      e.alive = false;
      e.respawnTimer = RESPAWN_TIME;
      if (this.lockedEnemyId === e.id) this.lockedEnemyId = -1;
      this.audio.playEnemyDefeat();
      nativeBridge.hapticMedium();

      // Pooled death shatter particles colored to the enemy's biome species
      if (e.type === 'stalker') {
        this.spawnParticles(e.x, e.y + 0.8, e.z, 20, 0.45, 0.92, 0.36, 6.4);
      } else if (e.type === 'golem') {
        this.spawnParticles(e.x, e.y + 1.3, e.z, 24, 0.96, 0.58, 0.28, 7.2);
      } else {
        this.spawnParticles(e.x, e.y, e.z, 22, 0.52, 0.94, 1.0, 6.8);
      }

      // Drop glowing magnetic Aether Essence orbs
      const baseFloor = e.fixedBaseY !== undefined ? e.fixedBaseY : getTerrainHeight(e.x, e.z);
      this.spawnEssenceOrbs(e.x, sparkY, e.z, e.essenceDrops, baseFloor);
      this.hooks?.onEnemyDefeated?.(e.type, e.x, e.z);
    }
  }

  private spawnEssenceOrbs(x: number, y: number, z: number, count: number, minFloorY = 0): void {
    let spawned = 0;
    for (let i = 0; i < MAX_ESSENCE_ORBS && spawned < count; i++) {
      const orb = this.essenceOrbs[i];
      if (orb.active) continue;
      const angle = (spawned / Math.max(1, count)) * Math.PI * 2 + Math.random() * 0.6;
      const spd = 2.2 + Math.random() * 1.8;
      orb.active = true;
      orb.x = x;
      orb.y = y;
      orb.z = z;
      orb.vx = Math.cos(angle) * spd;
      orb.vy = 4.6 + Math.random() * 2.2;
      orb.vz = Math.sin(angle) * spd;
      orb.age = 0;
      orb.minFloorY = minFloorY;
      spawned++;
    }
  }

  private spawnShockwave(x: number, y: number, z: number): void {
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const sw = this.shockwaves[i];
      if (sw.active) continue;
      sw.active = true;
      sw.x = x;
      sw.y = y + 0.14;
      sw.z = z;
      sw.radius = 1.0;
      sw.maxRadius = 7.2;
      sw.age = 0;
      sw.maxAge = 0.72;
      sw.hitPlayer = false;
      return;
    }
  }

  private spawnIceBolt(e: EnemyEntity, targetPos: THREE.Vector3): void {
    for (let i = 0; i < MAX_ICE_BOLTS; i++) {
      const b = this.iceBolts[i];
      if (b.active) continue;
      const dx = targetPos.x - e.x;
      const dy = targetPos.y + 1.1 - e.y;
      const dz = targetPos.z - e.z;
      const len = Math.max(0.1, Math.hypot(dx, dy, dz));
      const spd = 11.2;
      b.active = true;
      b.x = e.x + (dx / len) * 0.7;
      b.y = e.y + (dy / len) * 0.5;
      b.z = e.z + (dz / len) * 0.7;
      b.vx = (dx / len) * spd;
      b.vy = (dy / len) * spd;
      b.vz = (dz / len) * spd;
      b.life = 3.2;
      return;
    }
  }

  private spawnParticles(
    x: number,
    y: number,
    z: number,
    count: number,
    r: number,
    g: number,
    b: number,
    speed: number
  ): void {
    for (let k = 0; k < count; k++) {
      const idx = this.particleCursor;
      this.particleCursor = (this.particleCursor + 1) % PARTICLE_POOL_SIZE;
      const p3 = idx * 3;
      const a = Math.random() * Math.PI * 2;
      const spd = speed * (0.4 + Math.random() * 0.75);
      this.particlePos[p3] = x + (Math.random() - 0.5) * 0.35;
      this.particlePos[p3 + 1] = y + (Math.random() - 0.5) * 0.35;
      this.particlePos[p3 + 2] = z + (Math.random() - 0.5) * 0.35;
      this.particleVel[p3] = Math.cos(a) * spd;
      this.particleVel[p3 + 1] = 1.8 + Math.random() * speed * 0.8;
      this.particleVel[p3 + 2] = Math.sin(a) * spd;
      this.particleCol[p3] = r;
      this.particleCol[p3 + 1] = g;
      this.particleCol[p3 + 2] = b;
      const life = 0.32 + Math.random() * 0.38;
      this.particleLife[idx] = life;
      this.particleMaxLife[idx] = life;
    }
    this.particlesActive = true;
    this.particlePoints.visible = true;
  }

  public update(
    playerPos: THREE.Vector3,
    playerFacingYaw: number,
    camera: THREE.PerspectiveCamera,
    dt: number,
    elapsedTime: number,
    paused: boolean,
    activeWeapon: 'blade' | 'bow' | 'staff' = 'blade'
  ): void {
    // 1. Soft Lock-On Reticle update (36m camera-ahead for Sun Bow, 10m for Blade/Staff)
    let lockFwdX = Math.sin(playerFacingYaw);
    let lockFwdZ = Math.cos(playerFacingYaw);
    let lockRange = LOCK_ON_RANGE;
    if (activeWeapon === 'bow') {
      camera.getWorldDirection(this.tmpDir);
      const horizLen = Math.hypot(this.tmpDir.x, this.tmpDir.z);
      if (horizLen > 0.01) {
        lockFwdX = this.tmpDir.x / horizLen;
        lockFwdZ = this.tmpDir.z / horizLen;
      }
      lockRange = 36.0;
      this.lockReticleMat.color.setHex(0xfff0c2);
    } else if (activeWeapon === 'staff') {
      this.lockReticleMat.color.setHex(0xd4faff);
    } else {
      this.lockReticleMat.color.setHex(0xffffff);
    }

    const hasTarget = this.getSoftLockTarget(playerPos, lockFwdX, lockFwdZ, this.tmpVec, lockRange);
    this.lockReticle.visible = hasTarget;
    if (hasTarget) {
      this.lockReticle.position.copy(this.tmpVec);
      this.lockReticle.quaternion.copy(camera.quaternion);
      this.lockReticle.rotateZ(elapsedTime * 2.4);
      const pulse = 0.94 + Math.sin(elapsedTime * 7.5) * 0.08;
      this.lockReticle.scale.setScalar(pulse);
    }

    if (paused) return;

    // 2. Update Enemies (distance-culled beyond 75m in 3D)
    let anyStalkerVis = false;
    let anyGolemVis = false;
    let anyWispVis = false;
    let anySentinelVis = false;
    let anyHpBarVis = false;
    this.freezeShards.beginFrame();

    this.tmpQuat.copy(camera.quaternion);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat);

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];

      // Handle respawning dead enemies once player moves > 28m away
      if (!e.alive) {
        if (e.respawnTimer > 0) {
          e.respawnTimer -= dt;
        } else {
          const hdx = playerPos.x - e.homeX;
          const hdz = playerPos.z - e.homeZ;
          const hdy = e.fixedBaseY !== undefined ? playerPos.y - e.fixedBaseY : 0;
          if (hdx * hdx + hdz * hdz + hdy * hdy > RESPAWN_SAFE_DIST_SQ) {
            e.alive = true;
            e.hp = e.maxHp;
            e.x = e.homeX;
            e.z = e.homeZ;
            e.y =
              e.fixedBaseY !== undefined
                ? e.fixedBaseY + 2.25
                : getTerrainHeight(e.homeX, e.homeZ) + (e.type === 'wisp' ? 2.65 : 0);
            e.vx = 0;
            e.vz = 0;
            e.aiState = 'patrol';
            e.stateTimer = 0;
            e.hitFlashTimer = 0;
            e.stunFlashTimer = 0;
            e.staggerDropY = 0;
            e.frozenTimer = 0;
            e.freezeElapsed = 0;
          }
        }
        this.hideEnemySlot(e, i);
        continue;
      }

      const pdx = playerPos.x - e.x;
      const pdy = playerPos.y - e.y;
      const pdz = playerPos.z - e.z;
      const distSq = pdx * pdx + pdz * pdz;
      const dist3DSq = distSq + pdy * pdy;

      // Distance-cull beyond 75m (3D) and cleanly cull Sky Sentinels when player is on the ground!
      if (dist3DSq > ENEMY_CULL_DIST_SQ || (e.type === 'sentinel' && Math.abs(pdy) > 36)) {
        this.hideEnemySlot(e, i);
        continue;
      }

      const dist = Math.sqrt(distSq);
      if (e.attackCooldown > 0) e.attackCooldown = Math.max(0, e.attackCooldown - dt);
      if (e.hitFlashTimer > 0) e.hitFlashTimer = Math.max(0, e.hitFlashTimer - dt);
      if (e.stunFlashTimer > 0) e.stunFlashTimer = Math.max(0, e.stunFlashTimer - dt);
      if (e.chillTimer > 0) e.chillTimer = Math.max(0, e.chillTimer - dt);

      const isFrozen = e.frozenTimer > 0;
      if (isFrozen) {
        e.frozenTimer = Math.max(0, e.frozenTimer - dt);
        e.freezeElapsed += dt;
        e.vx = 0;
        e.vz = 0;
        if (e.frozenTimer === 0) {
          e.freezeElapsed = 0;
        }
      } else {
        // Apply damped knockback physics
        if (e.vx !== 0 || e.vz !== 0) {
          e.x += e.vx * dt;
          e.z += e.vz * dt;
          const dampK = Math.exp(-8.5 * dt);
          e.vx *= dampK;
          e.vz *= dampK;
          if (Math.abs(e.vx) < 0.04) e.vx = 0;
          if (Math.abs(e.vz) < 0.04) e.vz = 0;
        }

        // Run species-specific AI (slowed to 55% speed when chilled by Aegis of Frost)
        const aiDt = e.chillTimer > 0 ? dt * 0.55 : dt;
        this.updateEnemyAI(e, playerPos, pdx, pdz, dist, aiDt, elapsedTime);
      }

      // Ground or hover height update
      const groundY =
        e.fixedBaseY !== undefined
          ? e.fixedBaseY
          : Math.max(getTerrainHeight(e.x, e.z), WATER_LEVEL + 0.1);
      if (e.type === 'wisp' || e.type === 'sentinel') {
        const dropTarget =
          isFrozen || e.aiState === 'stagger' ? (e.type === 'sentinel' ? 1.35 : 1.85) : 0;
        e.staggerDropY += (dropTarget - e.staggerDropY) * Math.min(1, dt * 7);
        const hoverBob = isFrozen
          ? 0
          : e.aiState === 'stagger'
            ? Math.sin(elapsedTime * 18) * 0.08
            : Math.sin(elapsedTime * 2.6 + e.id) * 0.28;
        const baseHover = e.type === 'sentinel' ? 2.25 : 2.65;
        e.y = groundY + baseHover - e.staggerDropY + hoverBob;
      } else {
        e.y = groundY;
      }

      // Pooled 5 angled ice crystal shards bursting up around frozen enemy base (0 draw calls when none frozen)
      if (isFrozen && e.frozenTimer > 0) {
        const isHover = e.type === 'wisp' || e.type === 'sentinel';
        const shardBaseY = isHover ? e.y - 0.95 : e.y;
        this.freezeShards.emitTarget(
          e.x,
          shardBaseY,
          e.z,
          e.radius,
          e.height,
          e.id,
          e.freezeElapsed,
          e.frozenTimer
        );
      }

      // Write instanced transforms + hit-flash / frozen / telegraph / Owl cyan stun colors
      const isFlashing = e.hitFlashTimer > 0;
      const isOwlStun = e.stunFlashTimer > 0;
      const isTelegraph = !isFrozen && e.aiState === 'telegraph';
      const telegraphPulse = isTelegraph ? 0.55 + 0.45 * Math.sin(elapsedTime * 28) : 0;

      if (e.type === 'stalker') {
        anyStalkerVis = true;
        const hop = isFrozen
          ? 0
          : e.aiState === 'chase'
            ? Math.abs(Math.sin(elapsedTime * 11 + e.id)) * 0.22
            : e.aiState === 'patrol'
              ? Math.abs(Math.sin(elapsedTime * 6 + e.id)) * 0.08
              : 0;
        const crouchY = isTelegraph ? 0.78 : e.aiState === 'attack' ? 0.92 : 1.0;
        const stretchZ = isTelegraph ? 0.85 : e.aiState === 'attack' ? 1.28 : 1.0;
        this.dummy.position.set(e.x, e.y + hop, e.z);
        this.dummy.rotation.set(
          e.aiState === 'attack' ? 0.22 : isTelegraph ? -0.18 : 0,
          e.yaw,
          isOwlStun && !isFrozen ? Math.sin(elapsedTime * 24) * 0.16 : 0
        );
        this.dummy.scale.set(1.0, crouchY, stretchZ);
        this.dummy.updateMatrix();
        this.stalkerBody.setMatrixAt(e.typeSlot, this.dummy.matrix);
        this.stalkerGlow.setMatrixAt(e.typeSlot, this.dummy.matrix);

        if (isFlashing) {
          this.tmpColor.setRGB(3.6, 3.6, 3.6);
        } else if (isFrozen) {
          this.tmpColor.setRGB(0.62, 1.18, 1.55);
        } else if (isOwlStun) {
          const sPulse = 1.35 + 0.45 * Math.sin(elapsedTime * 18);
          this.tmpColor.setRGB(0.45 * sPulse, 1.55 * sPulse, 1.75 * sPulse);
        } else if (isTelegraph) {
          const boost = 1.65 + telegraphPulse * 0.95;
          this.tmpColor.setRGB(boost * 1.35, boost * 0.62, boost * 0.16);
        } else {
          this.tmpColor.copy(this.colorWhite);
        }
        this.stalkerBody.setColorAt(e.typeSlot, this.tmpColor);

        this.tmpColor.copy(
          isFlashing
            ? this.colorFlash
            : isFrozen
              ? this.colorFrozen
              : isOwlStun
                ? this.colorOwlStun
                : isTelegraph
                  ? this.colorTelegraph
                  : this.colorStalkerEye
        );
        this.stalkerGlow.setColorAt(e.typeSlot, this.tmpColor);
      } else if (e.type === 'golem') {
        anyGolemVis = true;
        const stomp = !isFrozen && e.aiState === 'chase' ? Math.abs(Math.sin(elapsedTime * 5.2 + e.id)) * 0.14 : 0;
        const lift = isTelegraph ? 0.42 * (1 - e.stateTimer / 0.78) : 0;
        const slamSquash = e.aiState === 'attack' ? 0.84 : 1.0;
        this.dummy.position.set(e.x, e.y + stomp + lift, e.z);
        this.dummy.rotation.set(
          isTelegraph ? -0.15 : e.aiState === 'attack' ? 0.16 : 0,
          e.yaw,
          isOwlStun && !isFrozen
            ? Math.sin(elapsedTime * 22) * 0.12
            : !isFrozen && e.aiState === 'chase'
              ? Math.sin(elapsedTime * 5.2 + e.id) * 0.06
              : 0
        );
        this.dummy.scale.set(1.0, slamSquash, 1.0);
        this.dummy.updateMatrix();
        this.golemBody.setMatrixAt(e.typeSlot, this.dummy.matrix);
        this.golemGlow.setMatrixAt(e.typeSlot, this.dummy.matrix);

        if (isFlashing) {
          this.tmpColor.setRGB(3.4, 3.4, 3.4);
        } else if (isFrozen) {
          this.tmpColor.setRGB(0.62, 1.18, 1.55);
        } else if (isOwlStun) {
          const sPulse = 1.3 + 0.45 * Math.sin(elapsedTime * 18);
          this.tmpColor.setRGB(0.45 * sPulse, 1.55 * sPulse, 1.75 * sPulse);
        } else if (isTelegraph) {
          const boost = 1.55 + telegraphPulse * 0.95;
          this.tmpColor.setRGB(boost * 1.35, boost * 0.65, boost * 0.18);
        } else {
          this.tmpColor.copy(this.colorWhite);
        }
        this.golemBody.setColorAt(e.typeSlot, this.tmpColor);

        this.tmpColor.copy(
          isFlashing
            ? this.colorFlash
            : isFrozen
              ? this.colorFrozen
              : isOwlStun
                ? this.colorOwlStun
                : isTelegraph
                  ? this.colorTelegraph
                  : this.colorGolemCore
        );
        this.golemGlow.setColorAt(e.typeSlot, this.tmpColor);
      } else if (e.type === 'wisp') {
        anyWispVis = true;
        const spin = isFrozen ? e.yaw : elapsedTime * (isTelegraph ? 8.5 : e.aiState === 'stagger' ? 1.0 : 2.1) + e.id;
        this.dummy.position.set(e.x, e.y, e.z);
        this.dummy.rotation.set(
          isFrozen
            ? 0
            : e.aiState === 'stagger'
              ? Math.sin(elapsedTime * 16) * 0.4
              : 0.12 * Math.sin(elapsedTime * 2 + e.id),
          spin,
          0
        );
        const wScale = isTelegraph ? 1.15 + telegraphPulse * 0.12 : 1.0;
        this.dummy.scale.setScalar(wScale);
        this.dummy.updateMatrix();
        this.wispBody.setMatrixAt(e.typeSlot, this.dummy.matrix);

        this.dummy.rotation.set(
          isFrozen ? 0.2 : Math.sin(elapsedTime * 2.2 + e.id) * 0.4,
          -spin * 1.4,
          isFrozen ? 0 : Math.cos(elapsedTime * 2 + e.id) * 0.4
        );
        this.dummy.updateMatrix();
        this.wispAura.setMatrixAt(e.typeSlot, this.dummy.matrix);

        if (isFlashing) {
          this.tmpColor.setRGB(3.6, 3.6, 3.6);
        } else if (isFrozen) {
          this.tmpColor.setRGB(0.68, 1.25, 1.65);
        } else if (isOwlStun) {
          this.tmpColor.copy(this.colorOwlStun);
        } else if (e.aiState === 'stagger') {
          this.tmpColor.copy(this.colorWispStagger);
        } else {
          this.tmpColor.copy(this.colorWhite);
        }
        this.wispBody.setColorAt(e.typeSlot, this.tmpColor);
        this.tmpColor.copy(
          isFlashing || isTelegraph
            ? this.colorFlash
            : isFrozen
              ? this.colorFrozen
              : isOwlStun
                ? this.colorOwlStun
                : this.colorWispCore
        );
        this.wispAura.setColorAt(e.typeSlot, this.tmpColor);
      } else {
        // Sky Sentinel (agile floating crystal-ring guardian patrolling Sky Islands)
        anySentinelVis = true;
        const spin = isFrozen ? e.yaw : elapsedTime * (isTelegraph ? 10.5 : e.aiState === 'stagger' ? 1.2 : 2.8) + e.id;
        this.dummy.position.set(e.x, e.y, e.z);
        this.dummy.rotation.set(
          isFrozen
            ? 0
            : e.aiState === 'stagger'
              ? Math.sin(elapsedTime * 18) * 0.38
              : 0.14 * Math.sin(elapsedTime * 2.5 + e.id),
          spin,
          0
        );
        const sScale = isTelegraph ? 1.16 + telegraphPulse * 0.16 : 1.0;
        this.dummy.scale.setScalar(sScale);
        this.dummy.updateMatrix();
        this.sentinelBody.setMatrixAt(e.typeSlot, this.dummy.matrix);

        this.dummy.rotation.set(
          isFrozen ? 0.25 : Math.sin(elapsedTime * 3.1 + e.id) * 0.55,
          -spin * 1.65,
          isFrozen ? 0 : Math.cos(elapsedTime * 2.6 + e.id) * 0.55
        );
        this.dummy.updateMatrix();
        this.sentinelAura.setMatrixAt(e.typeSlot, this.dummy.matrix);

        if (isFlashing) {
          this.tmpColor.setRGB(3.6, 3.6, 3.6);
        } else if (isFrozen) {
          this.tmpColor.setRGB(0.68, 1.25, 1.65);
        } else if (isOwlStun) {
          this.tmpColor.copy(this.colorOwlStun);
        } else if (isTelegraph) {
          const boost = 1.55 + telegraphPulse * 0.95;
          this.tmpColor.setRGB(boost * 1.3, boost * 0.72, boost * 0.28);
        } else if (e.aiState === 'stagger') {
          this.tmpColor.copy(this.colorWispStagger);
        } else {
          this.tmpColor.copy(this.colorWhite);
        }
        this.sentinelBody.setColorAt(e.typeSlot, this.tmpColor);
        this.tmpColor.copy(
          isFlashing
            ? this.colorFlash
            : isFrozen
              ? this.colorFrozen
              : isTelegraph
                ? this.colorTelegraph
                : isOwlStun
                  ? this.colorOwlStun
                  : this.colorSentinelCore
        );
        this.sentinelAura.setColorAt(e.typeSlot, this.tmpColor);
      }

      // World-space HP bar (visible ONLY when damaged and within 48m!)
      if (e.hp < e.maxHp && dist3DSq <= HP_BAR_DIST_SQ) {
        anyHpBarVis = true;
        const isHover = e.type === 'wisp' || e.type === 'sentinel';
        const barY = isHover ? e.y + 1.28 : e.y + e.height + 0.42;
        this.dummy.position.set(e.x, barY, e.z);
        this.dummy.quaternion.copy(this.tmpQuat);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.hpBarBg.setMatrixAt(i, this.dummy.matrix);

        const hpRatio = clamp(e.hp / e.maxHp, 0.02, 1);
        this.dummy.position.set(
          e.x - this.tmpRight.x * 0.63,
          barY - this.tmpRight.y * 0.63,
          e.z - this.tmpRight.z * 0.63
        );
        this.dummy.quaternion.copy(this.tmpQuat);
        this.dummy.scale.set(hpRatio, 1, 1);
        this.dummy.updateMatrix();
        this.hpBarFill.setMatrixAt(i, this.dummy.matrix);
      } else {
        this.hpBarBg.setMatrixAt(i, this.zeroMatrix);
        this.hpBarFill.setMatrixAt(i, this.zeroMatrix);
      }
    }

    this.flushEnemyMesh(this.stalkerBody, anyStalkerVis);
    this.flushEnemyMesh(this.stalkerGlow, anyStalkerVis);
    this.flushEnemyMesh(this.golemBody, anyGolemVis);
    this.flushEnemyMesh(this.golemGlow, anyGolemVis);
    this.flushEnemyMesh(this.wispBody, anyWispVis);
    this.flushEnemyMesh(this.wispAura, anyWispVis);
    this.flushEnemyMesh(this.sentinelBody, anySentinelVis);
    this.flushEnemyMesh(this.sentinelAura, anySentinelVis);

    this.freezeShards.commit();

    this.hpBarBg.visible = anyHpBarVis;
    this.hpBarFill.visible = anyHpBarVis;
    if (anyHpBarVis) {
      this.hpBarBg.instanceMatrix.needsUpdate = true;
      this.hpBarFill.instanceMatrix.needsUpdate = true;
    }

    // 3. Update Player Gust Blast & Sun Bow Solar Arrows
    this.updateGustProjectiles(dt, elapsedTime);
    this.updateSolarArrows(dt);

    // 4. Update Frost Wisp & Sky Sentinel Bolts
    this.updateIceBolts(playerPos, dt);

    // 5. Update Sandstone Golem & Sky Sentinel Pulse Shockwave Rings
    this.updateShockwaves(playerPos, dt);

    // 6. Update Magnetic Aether Essence Orbs
    this.updateEssenceOrbs(playerPos, dt, elapsedTime);

    // 7. Update Pooled Frost Shatter 3D Ice Shards & Combat Particles
    this.updateIceShards(dt);
    this.updateParticles(dt);
  }

  private hideEnemySlot(e: EnemyEntity, globalIdx: number): void {
    if (e.type === 'stalker') {
      this.stalkerBody.setMatrixAt(e.typeSlot, this.zeroMatrix);
      this.stalkerGlow.setMatrixAt(e.typeSlot, this.zeroMatrix);
    } else if (e.type === 'golem') {
      this.golemBody.setMatrixAt(e.typeSlot, this.zeroMatrix);
      this.golemGlow.setMatrixAt(e.typeSlot, this.zeroMatrix);
    } else if (e.type === 'wisp') {
      this.wispBody.setMatrixAt(e.typeSlot, this.zeroMatrix);
      this.wispAura.setMatrixAt(e.typeSlot, this.zeroMatrix);
    } else {
      this.sentinelBody.setMatrixAt(e.typeSlot, this.zeroMatrix);
      this.sentinelAura.setMatrixAt(e.typeSlot, this.zeroMatrix);
    }
    this.hpBarBg.setMatrixAt(globalIdx, this.zeroMatrix);
    this.hpBarFill.setMatrixAt(globalIdx, this.zeroMatrix);
  }

  private flushEnemyMesh(mesh: THREE.InstancedMesh, visible: boolean): void {
    mesh.visible = visible;
    if (visible) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private updateEnemyAI(
    e: EnemyEntity,
    playerPos: THREE.Vector3,
    pdx: number,
    pdz: number,
    dist: number,
    dt: number,
    elapsedTime: number
  ): void {
    const homeDx = e.homeX - e.x;
    const homeDz = e.homeZ - e.z;
    const distFromHome = Math.hypot(homeDx, homeDz);

    // Stagger state (Frost Wisp grounded after Gust Blast or Dive-Attack)
    if (e.aiState === 'stagger') {
      e.stateTimer -= dt;
      if (e.stateTimer <= 0) {
        e.aiState = 'chase';
        e.attackCooldown = 1.0;
      }
      return;
    }

    if (e.type === 'stalker') {
      // --- Emerald Coast: Moss Stalker ---
      if (e.aiState === 'patrol') {
        if (dist <= 14.0) {
          e.aiState = 'chase';
          return;
        }
        e.patrolPhase += dt * 0.72;
        const tx = e.homeX + Math.cos(e.patrolPhase) * 4.5;
        const tz = e.homeZ + Math.sin(e.patrolPhase * 1.4) * 3.8;
        const mx = tx - e.x;
        const mz = tz - e.z;
        const mLen = Math.hypot(mx, mz);
        if (mLen > 0.25) {
          e.x += (mx / mLen) * 2.4 * dt;
          e.z += (mz / mLen) * 2.4 * dt;
          e.yaw = lerpAngle(e.yaw, Math.atan2(mx, mz), 1 - Math.exp(-7 * dt));
        }
      } else if (e.aiState === 'chase') {
        if (dist > 22.0 || distFromHome > 28.0) {
          e.aiState = 'patrol';
          return;
        }
        const targetYaw = Math.atan2(pdx, pdz);
        e.yaw = lerpAngle(e.yaw, targetYaw, 1 - Math.exp(-10 * dt));
        if (dist <= 4.3 && e.attackCooldown <= 0) {
          e.aiState = 'telegraph';
          e.stateTimer = 0.48;
          e.lungeHitDone = false;
          this.audio.playEnemyTelegraph('lunge');
          return;
        }
        if (dist > 1.8) {
          e.x += (pdx / dist) * 6.3 * dt;
          e.z += (pdz / dist) * 6.3 * dt;
        }
      } else if (e.aiState === 'telegraph') {
        e.yaw = lerpAngle(e.yaw, Math.atan2(pdx, pdz), 1 - Math.exp(-12 * dt));
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) {
          e.aiState = 'attack';
          e.stateTimer = 0.3;
        }
      } else if (e.aiState === 'attack') {
        e.stateTimer -= dt;
        const lungeSpd = 14.5;
        e.x += Math.sin(e.yaw) * lungeSpd * dt;
        e.z += Math.cos(e.yaw) * lungeSpd * dt;
        if (!e.lungeHitDone) {
          const hitDx = playerPos.x - e.x;
          const hitDz = playerPos.z - e.z;
          const hitDy = Math.abs(playerPos.y - e.y);
          if (hitDx * hitDx + hitDz * hitDz <= 1.48 * 1.48 && hitDy < 1.8) {
            e.lungeHitDone = true;
            this.hooks?.onPlayerHit(1, e.x, e.z);
          }
        }
        if (e.stateTimer <= 0) {
          e.aiState = 'recover';
          e.stateTimer = 0.65;
          e.attackCooldown = 1.35;
        }
      } else if (e.aiState === 'recover') {
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) e.aiState = 'chase';
      }
      return;
    }

    if (e.type === 'golem') {
      // --- Sunstone Canyon: Sandstone Golem ---
      if (e.aiState === 'patrol') {
        if (dist <= 16.0) {
          e.aiState = 'chase';
          return;
        }
        e.patrolPhase += dt * 0.36;
        const tx = e.homeX + Math.cos(e.patrolPhase) * 3.4;
        const tz = e.homeZ + Math.sin(e.patrolPhase) * 3.4;
        const mx = tx - e.x;
        const mz = tz - e.z;
        const mLen = Math.hypot(mx, mz);
        if (mLen > 0.3) {
          e.x += (mx / mLen) * 1.5 * dt;
          e.z += (mz / mLen) * 1.5 * dt;
          e.yaw = lerpAngle(e.yaw, Math.atan2(mx, mz), 1 - Math.exp(-4.5 * dt));
        }
      } else if (e.aiState === 'chase') {
        if (dist > 25.0 || distFromHome > 30.0) {
          e.aiState = 'patrol';
          return;
        }
        e.yaw = lerpAngle(e.yaw, Math.atan2(pdx, pdz), 1 - Math.exp(-5.5 * dt));
        if (dist <= 5.6 && e.attackCooldown <= 0) {
          e.aiState = 'telegraph';
          e.stateTimer = 0.78;
          e.slamDone = false;
          this.audio.playEnemyTelegraph('slam');
          return;
        }
        if (dist > 2.4) {
          e.x += (pdx / dist) * 3.6 * dt;
          e.z += (pdz / dist) * 3.6 * dt;
        }
      } else if (e.aiState === 'telegraph') {
        e.yaw = lerpAngle(e.yaw, Math.atan2(pdx, pdz), 1 - Math.exp(-4 * dt));
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) {
          e.aiState = 'attack';
          e.stateTimer = 0.35;
          if (!e.slamDone) {
            e.slamDone = true;
            this.spawnShockwave(e.x, e.y, e.z);
            this.spawnParticles(e.x, e.y + 0.3, e.z, 16, 1.0, 0.62, 0.25, 5.5);
            this.audio.playShockwaveSlam();
            if (dist < 14) {
              this.hooks?.onHitStop(0, 0.24);
            }
          }
        }
      } else if (e.aiState === 'attack') {
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) {
          e.aiState = 'recover';
          e.stateTimer = 1.1;
          e.attackCooldown = 2.4;
        }
      } else if (e.aiState === 'recover') {
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) e.aiState = 'chase';
      }
      return;
    }

    if (e.type === 'sentinel') {
      // --- Skybound Archipelago: Sky Sentinel (agile crystal-ring guardian with telegraphed energy pulses) ---
      if (e.aiState === 'patrol') {
        if (dist <= 15.0 && Math.abs(playerPos.y - e.y) < 10.0) {
          e.aiState = 'chase';
          return;
        }
        e.patrolPhase += dt * 0.85;
        const tx = e.homeX + Math.cos(e.patrolPhase) * 4.4;
        const tz = e.homeZ + Math.sin(e.patrolPhase * 1.25) * 4.4;
        const mx = tx - e.x;
        const mz = tz - e.z;
        const mLen = Math.hypot(mx, mz);
        if (mLen > 0.2) {
          e.x += (mx / mLen) * 4.2 * dt;
          e.z += (mz / mLen) * 4.2 * dt;
        }
      } else if (e.aiState === 'chase') {
        if (dist > 22.0 || distFromHome > 11.5 || Math.abs(playerPos.y - e.y) > 14.0) {
          e.aiState = 'patrol';
          return;
        }
        const orbitDir = e.id % 2 === 0 ? 1 : -1;
        const tangentX = (-pdz / Math.max(0.1, dist)) * orbitDir;
        const tangentZ = (pdx / Math.max(0.1, dist)) * orbitDir;
        let radialPull = 0;
        if (dist > 8.5) radialPull = 1.0;
        else if (dist < 4.8) radialPull = -0.85;

        const moveX = tangentX * 4.8 + (pdx / Math.max(0.1, dist)) * radialPull * 3.8;
        const moveZ = tangentZ * 4.8 + (pdz / Math.max(0.1, dist)) * radialPull * 3.8;
        const nextX = e.x + moveX * dt;
        const nextZ = e.z + moveZ * dt;
        // Stay cleanly tethered over its floating island deck
        if (Math.hypot(nextX - e.homeX, nextZ - e.homeZ) < 9.5) {
          e.x = nextX;
          e.z = nextZ;
        }

        if (e.attackCooldown <= 0 && dist <= 13.5) {
          e.aiState = 'telegraph';
          e.stateTimer = 0.62;
          this.audio.playEnemyTelegraph('ice');
        }
      } else if (e.aiState === 'telegraph') {
        e.x += Math.cos(elapsedTime * 11 + e.id) * 0.45 * dt;
        e.z += Math.sin(elapsedTime * 11 + e.id) * 0.45 * dt;
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) {
          // Telegraphed energy pulse: expanding deck pulse ring + aimed crystal energy bolt!
          const deckY = e.fixedBaseY !== undefined ? e.fixedBaseY : e.y - 2.0;
          this.spawnShockwave(e.x, deckY, e.z);
          this.spawnIceBolt(e, playerPos);
          this.spawnParticles(e.x, e.y, e.z, 14, 0.48, 0.96, 1.0, 5.2);
          this.audio.playShockwaveSlam();
          e.aiState = 'chase';
          e.attackCooldown = 2.65;
        }
      }
      return;
    }

    // --- Frostpeak Summit: Frost Wisp ---
    if (e.aiState === 'patrol') {
      if (dist <= 18.0) {
        e.aiState = 'chase';
        return;
      }
      e.patrolPhase += dt * 0.65;
      const tx = e.homeX + Math.cos(e.patrolPhase) * 5.2;
      const tz = e.homeZ + Math.sin(e.patrolPhase) * 5.2;
      const mx = tx - e.x;
      const mz = tz - e.z;
      const mLen = Math.hypot(mx, mz);
      if (mLen > 0.2) {
        e.x += (mx / mLen) * 3.8 * dt;
        e.z += (mz / mLen) * 3.8 * dt;
      }
    } else if (e.aiState === 'chase') {
      if (dist > 28.0 || distFromHome > 34.0) {
        e.aiState = 'patrol';
        return;
      }
      // Orbit smoothly around the player at 7.5–10.5m
      const orbitDir = e.id % 2 === 0 ? 1 : -1;
      const tangentX = (-pdz / Math.max(0.1, dist)) * orbitDir;
      const tangentZ = (pdx / Math.max(0.1, dist)) * orbitDir;
      let radialPull = 0;
      if (dist > 10.5) radialPull = 1.0;
      else if (dist < 6.5) radialPull = -0.8;

      const moveX = tangentX * 3.6 + (pdx / Math.max(0.1, dist)) * radialPull * 3.4;
      const moveZ = tangentZ * 3.6 + (pdz / Math.max(0.1, dist)) * radialPull * 3.4;
      e.x += moveX * dt;
      e.z += moveZ * dt;

      if (e.attackCooldown <= 0 && dist <= 16.5) {
        e.aiState = 'telegraph';
        e.stateTimer = 0.58;
        this.audio.playEnemyTelegraph('ice');
      }
    } else if (e.aiState === 'telegraph') {
      // Hover & charge ice bolt
      e.x += Math.cos(elapsedTime * 8 + e.id) * 0.35 * dt;
      e.z += Math.sin(elapsedTime * 8 + e.id) * 0.35 * dt;
      e.stateTimer -= dt;
      if (e.stateTimer <= 0) {
        this.spawnIceBolt(e, playerPos);
        e.aiState = 'chase';
        e.attackCooldown = 2.55;
      }
    }
  }

  private updateGustProjectiles(dt: number, elapsedTime: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_GUST_PROJ; i++) {
      const p = this.gustProjs[i];
      if (!p.active) {
        this.gustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this.gustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      // Terrain impact check
      const groundY = getTerrainHeight(p.x, p.z);
      if (p.y < groundY + 0.15) {
        p.active = false;
        this.spawnParticles(p.x, groundY + 0.25, p.z, 10, 0.45, 0.98, 0.95, 4.2);
        this.gustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      // External combat target check (e.g. Ancient Storm Guardian & Phase 2 Shield Crystals)
      if (this.hooks?.onCheckExternalGustHit?.(p.x, p.y, p.z, this.gustDamageMultiplier)) {
        this.spawnParticles(p.x, p.y, p.z, 14, 0.48, 1.0, 0.95, 5.8);
        p.active = false;
        this.gustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      // Enemy hit check
      let hit = false;
      for (let j = 0; j < this.enemies.length; j++) {
        const e = this.enemies[j];
        if (!e.alive) continue;
        const isHover = e.type === 'wisp' || e.type === 'sentinel';
        const ey = isHover ? e.y : e.y + e.height * 0.52;
        const dx = p.x - e.x;
        const dy = p.y - ey;
        const dz = p.z - e.z;
        const hitR = e.radius + 0.72;
        if (dx * dx + dy * dy + dz * dz <= hitR * hitR) {
          const spd = Math.max(0.1, Math.hypot(p.vx, p.vz));
          const gustDmg = Math.round((isHover ? 42 : 28) * this.gustDamageMultiplier);
          this.damageEnemy(e, gustDmg, p.vx / spd, p.vz / spd, 11.5, isHover);
          this.audio.playHitImpact(isHover);
          this.spawnParticles(p.x, p.y, p.z, 14, 0.48, 1.0, 0.95, 5.8);
          this.hooks?.onHitStop(0.025, 0.12);
          p.active = false;
          hit = true;
          break;
        }
      }

      if (hit) {
        this.gustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      anyActive = true;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(elapsedTime * 7, elapsedTime * 11, elapsedTime * 5);
      this.dummy.scale.setScalar(1.0);
      this.dummy.updateMatrix();
      this.gustMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.gustMesh.visible = anyActive;
    if (anyActive) {
      this.gustMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private updateSolarArrows(dt: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_SOLAR_ARROWS; i++) {
      const a = this.solarArrows[i];
      if (!a.active) {
        this.solarArrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      a.life -= dt;
      if (a.life <= 0) {
        a.active = false;
        this.solarArrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      a.x += a.vx * dt;
      a.y += a.vy * dt;
      a.z += a.vz * dt;
      // Subtle realistic arrow arc gravity (charged arrows fly flatter)
      a.vy -= (a.charged ? 2.4 : 4.2) * dt;

      const groundY = getTerrainHeight(a.x, a.z);
      if (a.y < groundY + 0.1) {
        a.active = false;
        this.spawnParticles(a.x, groundY + 0.2, a.z, a.charged ? 12 : 7, 1.0, 0.84, 0.34, 4.4);
        this.solarArrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      const baseArrowDmg = Math.round(
        (a.charged ? 44 : 22) * this.meleeDamageMultiplier * this.bowDamageMultiplier
      );

      // External boss & Phase 2 Shield Crystal snipe check!
      if (this.hooks?.onCheckExternalArrowHit?.(a.x, a.y, a.z, baseArrowDmg, a.charged)) {
        this.spawnParticles(a.x, a.y, a.z, a.charged ? 18 : 11, 1.0, 0.88, 0.34, 6.2);
        a.active = false;
        this.solarArrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      // Enemy hit check (1.45x aerial snipe bonus against Frost Wisps & Sky Sentinels!)
      let hit = false;
      for (let j = 0; j < this.enemies.length; j++) {
        const e = this.enemies[j];
        if (!e.alive) continue;
        const isHover = e.type === 'wisp' || e.type === 'sentinel';
        const ey = isHover ? e.y : e.y + e.height * 0.54;
        const dx = a.x - e.x;
        const dy = a.y - ey;
        const dz = a.z - e.z;
        const hitR = e.radius + (a.charged ? 0.92 : 0.72);
        if (dx * dx + dy * dy + dz * dz <= hitR * hitR) {
          const hSpd = Math.max(0.1, Math.hypot(a.vx, a.vz));
          const dmg = isHover ? Math.round(baseArrowDmg * 1.45) : baseArrowDmg;
          this.damageEnemy(e, dmg, a.vx / hSpd, a.vz / hSpd, a.charged ? 11.0 : 5.5, isHover || a.charged);
          this.audio.playHitImpact(a.charged || isHover);
          this.spawnParticles(a.x, a.y, a.z, a.charged ? 16 : 10, 1.0, 0.86, 0.34, 5.8);
          this.hooks?.onHitStop(a.charged ? 0.03 : 0.015, a.charged ? 0.14 : 0.07);
          a.active = false;
          hit = true;
          break;
        }
      }

      if (hit) {
        this.solarArrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      anyActive = true;
      this.tmpDir.set(a.vx, a.vy, a.vz).normalize();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
      this.dummy.position.set(a.x, a.y, a.z);
      this.dummy.quaternion.copy(this.tmpQuat);
      const s = a.charged ? 1.42 : 1.0;
      this.dummy.scale.set(s, a.charged ? 1.55 : 1.15, s);
      this.dummy.updateMatrix();
      this.solarArrowMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.solarArrowMesh.visible = anyActive;
    if (anyActive) {
      this.solarArrowMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private updateIceShards(dt: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_ICE_SHARDS; i++) {
      const s = this.iceShards[i];
      if (!s.active) {
        this.iceShardMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      s.life -= dt;
      if (s.life <= 0) {
        s.active = false;
        this.iceShardMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      s.vy -= 18.0 * dt;
      s.rx += s.vrx * dt;
      s.ry += s.vry * dt;

      const t = clamp(s.life / Math.max(0.01, s.maxLife), 0, 1);
      const curScale = s.scale * (0.25 + 0.75 * t);
      anyActive = true;
      this.dummy.position.set(s.x, s.y, s.z);
      this.dummy.rotation.set(s.rx, s.ry, s.rz);
      this.dummy.scale.setScalar(curScale);
      this.dummy.updateMatrix();
      this.iceShardMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.iceShardMesh.visible = anyActive;
    if (anyActive) {
      this.iceShardMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private updateIceBolts(playerPos: THREE.Vector3, dt: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_ICE_BOLTS; i++) {
      const b = this.iceBolts[i];
      if (!b.active) {
        this.iceBoltMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      b.life -= dt;
      if (b.life <= 0) {
        b.active = false;
        this.iceBoltMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;

      const groundY = getTerrainHeight(b.x, b.z);
      if (b.y <= groundY + 0.1) {
        b.active = false;
        this.spawnParticles(b.x, groundY + 0.2, b.z, 8, 0.65, 0.94, 1.0, 3.6);
        this.iceBoltMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      // Check collision with player
      const dx = b.x - playerPos.x;
      const dy = b.y - (playerPos.y + 1.05);
      const dz = b.z - playerPos.z;
      if (dx * dx + dy * dy + dz * dz <= 0.95 * 0.95) {
        b.active = false;
        this.spawnParticles(b.x, b.y, b.z, 10, 0.65, 0.94, 1.0, 4.4);
        this.hooks?.onPlayerHit(1, b.x - b.vx * 0.2, b.z - b.vz * 0.2);
        this.iceBoltMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      anyActive = true;
      this.dummy.position.set(b.x, b.y, b.z);
      this.dummy.rotation.set(0, Math.atan2(b.vx, b.vz), 0);
      this.dummy.scale.setScalar(1.0);
      this.dummy.updateMatrix();
      this.iceBoltMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.iceBoltMesh.visible = anyActive;
    if (anyActive) {
      this.iceBoltMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private updateShockwaves(playerPos: THREE.Vector3, dt: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const sw = this.shockwaves[i];
      if (!sw.active) {
        this.shockwaveMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      sw.age += dt;
      const t = sw.age / sw.maxAge;
      if (t >= 1) {
        sw.active = false;
        this.shockwaveMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      sw.radius = 1.0 + t * (sw.maxRadius - 1.0);

      // Ring hits player ONLY if player is near the expanding ring edge AND on the ground (jumping > 0.9m clears it!)
      if (!sw.hitPlayer) {
        const dx = playerPos.x - sw.x;
        const dz = playerPos.z - sw.z;
        const dist = Math.hypot(dx, dz);
        const groundAtPlayer = getTerrainHeight(playerPos.x, playerPos.z);
        const playerClearance = playerPos.y - groundAtPlayer;
        if (Math.abs(dist - sw.radius) < 0.78 && playerClearance < 0.95) {
          sw.hitPlayer = true;
          this.hooks?.onPlayerHit(1, sw.x, sw.z);
        }
      }

      anyActive = true;
      this.dummy.position.set(sw.x, sw.y, sw.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(sw.radius, 1, sw.radius);
      this.dummy.updateMatrix();
      this.shockwaveMesh.setMatrixAt(i, this.dummy.matrix);

      // Fade brightness smoothly toward end of expansion
      const fade = (1 - t) * (1 - t);
      this.tmpColor.setRGB(1.0 * fade, 0.65 * fade, 0.22 * fade);
      this.shockwaveMesh.setColorAt(i, this.tmpColor);
    }

    this.shockwaveMesh.visible = anyActive;
    if (anyActive) {
      this.shockwaveMesh.instanceMatrix.needsUpdate = true;
      if (this.shockwaveMesh.instanceColor) this.shockwaveMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateEssenceOrbs(playerPos: THREE.Vector3, dt: number, elapsedTime: number): void {
    let anyActive = false;
    let collectedThisFrame = 0;

    for (let i = 0; i < MAX_ESSENCE_ORBS; i++) {
      const orb = this.essenceOrbs[i];
      if (!orb.active) {
        this.essenceMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      orb.age += dt;
      if (orb.age > 35.0) {
        orb.active = false;
        this.essenceMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      const dx = playerPos.x - orb.x;
      const dy = playerPos.y + 1.05 - orb.y;
      const dz = playerPos.z - orb.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      // Magnetic pull toward player within 9.5m after brief 0.25s pop-out
      if (orb.age > 0.25 && distSq < 9.5 * 9.5) {
        const dist = Math.max(0.05, Math.sqrt(distSq));
        if (dist < 1.35) {
          orb.active = false;
          collectedThisFrame++;
          this.essenceMesh.setMatrixAt(i, this.zeroMatrix);
          continue;
        }
        const pull = 16.5 + (1 - dist / 9.5) * 18.0;
        orb.vx += ((dx / dist) * pull - orb.vx) * Math.min(1, dt * 8.5);
        orb.vy += ((dy / dist) * pull - orb.vy) * Math.min(1, dt * 8.5);
        orb.vz += ((dz / dist) * pull - orb.vz) * Math.min(1, dt * 8.5);
      } else {
        // Gentle gravity bounce until resting hover height above ground
        orb.vy -= 13.5 * dt;
        orb.vx *= Math.exp(-2.8 * dt);
        orb.vz *= Math.exp(-2.8 * dt);
      }

      orb.x += orb.vx * dt;
      orb.y += orb.vy * dt;
      orb.z += orb.vz * dt;

      const floorY = Math.max(getTerrainHeight(orb.x, orb.z), orb.minFloorY) + 0.55;
      if (orb.y < floorY && orb.age <= 0.25 || (orb.y < floorY && distSq >= 9.5 * 9.5)) {
        orb.y = floorY;
        orb.vy = Math.abs(orb.vy) * 0.35;
      }

      anyActive = true;
      const bob = Math.sin(elapsedTime * 5.2 + i) * 0.1;
      this.dummy.position.set(orb.x, orb.y + bob, orb.z);
      this.dummy.rotation.set(elapsedTime * 2.5 + i, elapsedTime * 3.4, 0);
      const s = 0.85 + Math.sin(elapsedTime * 7 + i) * 0.15;
      this.dummy.scale.setScalar(s);
      this.dummy.updateMatrix();
      this.essenceMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.essenceMesh.visible = anyActive;
    if (anyActive) {
      this.essenceMesh.instanceMatrix.needsUpdate = true;
    }

    if (collectedThisFrame > 0) {
      this.audio.playEssencePickup();
      nativeBridge.hapticLight();
      this.hooks?.onEssenceCollected(collectedThisFrame);
    }
  }

  private updateParticles(dt: number): void {
    if (!this.particlesActive) return;
    let anyAlive = false;
    const posAttr = this.particlePoints.geometry.attributes.position as THREE.BufferAttribute;
    const colAttr = this.particlePoints.geometry.attributes.color as THREE.BufferAttribute;

    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      if (this.particleLife[i] <= 0) continue;
      this.particleLife[i] -= dt;
      const p3 = i * 3;
      if (this.particleLife[i] <= 0) {
        this.particlePos[p3 + 1] = -999;
        continue;
      }
      anyAlive = true;
      this.particlePos[p3] += this.particleVel[p3] * dt;
      this.particlePos[p3 + 1] += this.particleVel[p3 + 1] * dt;
      this.particlePos[p3 + 2] += this.particleVel[p3 + 2] * dt;
      this.particleVel[p3 + 1] -= 9.5 * dt;
      const dim = 1 - Math.min(0.25, dt * 1.4);
      this.particleCol[p3] *= dim;
      this.particleCol[p3 + 1] *= dim;
      this.particleCol[p3 + 2] *= dim;
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    if (!anyAlive) {
      this.particlesActive = false;
      this.particlePoints.visible = false;
    }
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type ProceduralTextureSet } from '../core/ProceduralTextures';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { type ContactShadows } from '../world/ContactShadows';
import { FreezeShardPool } from '../world/FreezeShardPool';
import {
  intersectSegmentCylinderT,
  pointToSegmentDistSq,
  type ShrineChamber,
  type ShrinePhysicsEnv,
  type ShrinePromptInfo,
} from './ShrineTypes';
import {
  clampPointInArena,
  ENDLESS_FROST_ARENA_RADIUS,
  ENDLESS_FROST_EXIT_POS,
  ENDLESS_FROST_FLOOR_Y,
  ENDLESS_FROST_PEDESTAL_RADIUS,
  ENDLESS_FROST_PILLARS,
  ENDLESS_FROST_UPDRAFTS,
  ENDLESS_FROST_WAVES,
  type FrostEnemyKind,
} from './endlessFrostData';

export const EF_MAX_WAVE_ENEMIES = 4;
export const EF_WAVE_TRANSITION_DELAY = 0.85;
export const EF_CHILL_DURATION = 3.0;
export const EF_CHILL_SPEED_MULT = 0.55;
export const EF_FREEZE_DURATION_STD = 3.5;
export const EF_FREEZE_DURATION_GUARDIAN = 2.2;
export const EF_SHATTER_MELEE_MULT = 1.6;
export const EF_SHATTER_ARROW_MULT = 1.5;
export const EF_BOLT_SPEED = 15.5;
export const EF_SHOCKWAVE_MAX_RADIUS = 10.5;
export const EF_SHOCKWAVE_JUMP_CLEAR_Y = 1.15;

const MAX_ARROWS = 8;
const MAX_GUSTS = 4;
const MAX_ENEMY_BOLTS = 8;
const MAX_PARTICLES = 64;
const SNOW_FLAKE_COUNT = 360;

interface EnemySlot {
  active: boolean;
  alive: boolean;
  kind: FrostEnemyKind;
  hp: number;
  maxHp: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  radius: number;
  height: number;
  speed: number;
  seedId: number;
  frozenTimer: number;
  freezeElapsed: number;
  chillTimer: number;
  flashTimer: number;
  attackCd: number;
  windupTimer: number;
  attackKind: 'lunge' | 'bolt' | 'sweep' | 'shockwave';
  strafeSign: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
}

interface ProjSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  charged: boolean;
  damageMult: number;
}

interface ParticleSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  scale: number;
}

interface ShockwaveState {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  hitPlayer: boolean;
}

export interface EndlessFrostCallbacks {
  alreadyCleared: boolean;
  hasBladeFrostChill: () => boolean;
  getMeleeDamageMultiplier: () => number;
  getWindBladeRangeBonus: () => number;
  onDamagePlayer: (amount: number, srcX: number, srcZ: number) => void;
  onHitStop: (seconds: number, shake: number) => void;
  onClaimRelic: () => void;
  onRequestExit: () => void;
}

/** Colors a non-indexed geometry uniformly so merged parts render in 1 draw call via vertexColors */
function tintNonIndexed(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const ni = g.index ? g.toNonIndexed() : g;
  if (ni !== g) g.dispose();
  const count = ni.attributes.position.count;
  const col = new THREE.Color(hex);
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = col.r;
    arr[i * 3 + 1] = col.g;
    arr[i * 3 + 2] = col.b;
  }
  ni.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return ni;
}

function addPart(
  parts: THREE.BufferGeometry[],
  g: THREE.BufferGeometry,
  hex: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0
): void {
  const ni = tintNonIndexed(g, hex);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
  ni.applyMatrix4(m);
  parts.push(ni);
}

function buildStalkerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  addPart(parts, new THREE.ConeGeometry(0.62, 1.35, 6), 0x4b7496, 0, 0.72, 0);
  addPart(parts, new THREE.OctahedronGeometry(0.38, 0), 0x6ea6d4, 0, 1.48, 0.14);
  // Ice dorsal spikes + eyes
  addPart(parts, new THREE.ConeGeometry(0.16, 0.65, 5), 0x9de6ff, 0, 1.35, -0.35, -0.5, 0, 0);
  addPart(parts, new THREE.BoxGeometry(0.12, 0.08, 0.08), 0x4df6ff, -0.14, 1.52, 0.44);
  addPart(parts, new THREE.BoxGeometry(0.12, 0.08, 0.08), 0x4df6ff, 0.14, 1.52, 0.44);
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('Failed to build Frost Stalker geometry');
  merged.computeVertexNormals();
  return merged;
}

function buildWispGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  addPart(parts, new THREE.OctahedronGeometry(0.55, 0), 0x5bc2ef, 0, 0.1, 0);
  addPart(parts, new THREE.TorusGeometry(0.75, 0.08, 6, 12), 0xaeeeff, 0, 0.1, 0, Math.PI * 0.5, 0, 0);
  addPart(parts, new THREE.ConeGeometry(0.22, 0.85, 5), 0x3f8ac2, 0, -0.55, 0, Math.PI, 0, 0);
  addPart(parts, new THREE.BoxGeometry(0.14, 0.1, 0.1), 0xe8fdff, -0.16, 0.16, 0.46);
  addPart(parts, new THREE.BoxGeometry(0.14, 0.1, 0.1), 0xe8fdff, 0.16, 0.16, 0.46);
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('Failed to build Glacial Wisp geometry');
  merged.computeVertexNormals();
  return merged;
}

function buildGuardianGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Massive armored torso, shoulders, helm, gauntlets
  addPart(parts, new THREE.CylinderGeometry(0.95, 0.72, 1.9, 6), 0x395c7c, 0, 1.45, 0);
  addPart(parts, new THREE.BoxGeometry(2.3, 0.85, 1.05), 0x588cb6, 0, 2.25, 0);
  addPart(parts, new THREE.OctahedronGeometry(0.58, 0), 0x7cbde8, 0, 2.95, 0.08);
  // Frost armor crest & glowing visor
  addPart(parts, new THREE.ConeGeometry(0.26, 0.95, 5), 0xa8ecff, -1.08, 2.85, 0, 0, 0, 0.25);
  addPart(parts, new THREE.ConeGeometry(0.26, 0.95, 5), 0xa8ecff, 1.08, 2.85, 0, 0, 0, -0.25);
  addPart(parts, new THREE.BoxGeometry(0.58, 0.14, 0.14), 0x54f4ff, 0, 2.96, 0.48);
  // Heavy arms & legs
  addPart(parts, new THREE.BoxGeometry(0.52, 1.55, 0.56), 0x456e92, -1.18, 1.38, 0.16);
  addPart(parts, new THREE.BoxGeometry(0.52, 1.55, 0.56), 0x456e92, 1.18, 1.38, 0.16);
  addPart(parts, new THREE.BoxGeometry(0.55, 0.95, 0.65), 0x2d4862, -0.45, 0.48, 0);
  addPart(parts, new THREE.BoxGeometry(0.55, 0.95, 0.65), 0x2d4862, 0.45, 0.48, 0);
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('Failed to build Frost Guardian geometry');
  merged.computeVertexNormals();
  return merged;
}

function segmentHitsCircle2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  r: number
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  let t = 0;
  if (lenSq > 1e-6) {
    t = ((cx - ax) * dx + (cz - az) * dz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const px = ax + dx * t - cx;
  const pz = az + dz * t - cz;
  return px * px + pz * pz <= r * r;
}

function isBlockedByPillars(ax: number, az: number, bx: number, bz: number, pad = 0.15): boolean {
  for (let i = 0; i < ENDLESS_FROST_PILLARS.length; i++) {
    const p = ENDLESS_FROST_PILLARS[i];
    if (segmentHitsCircle2D(ax, az, bx, bz, p.x, p.z, p.radius + pad)) {
      return true;
    }
  }
  return false;
}

/**
 * Shrine 3 — Endless Frost (Frostpeak Summit):
 * Crystalline octagonal alpine arena with GPU snowfall, 2 perimeter updrafts,
 * 4 ice pillars, chamber-owned FreezeShardPool, and 3 escalating waves culminating
 * in Twin Elite Frost-Armored Guardians. Reward: Aegis of Frost.
 */
export class EndlessFrostShrine implements ShrineChamber {
  public readonly id = 'endless_frost' as const;
  public readonly root = new THREE.Group();
  public readonly fogColorHex = 0x82a6c4;
  public readonly fogDensity = 0.0065;
  public readonly startPos = new THREE.Vector3(0, ENDLESS_FROST_FLOOR_Y, 11.0);
  public readonly startYaw = Math.PI;
  public readonly physicsEnv: ShrinePhysicsEnv;

  private readonly callbacks: EndlessFrostCallbacks;
  private readonly audio: AudioManager;
  private readonly ownedGeoms: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];

  private readonly stalkerGeom: THREE.BufferGeometry;
  private readonly wispGeom: THREE.BufferGeometry;
  private readonly guardianGeom: THREE.BufferGeometry;
  private readonly freezeShards: FreezeShardPool;

  private readonly enemies: EnemySlot[] = [];
  private readonly hpBgMesh: THREE.InstancedMesh;
  private readonly hpFillMesh: THREE.InstancedMesh;

  private readonly arrows: ProjSlot[] = [];
  private readonly arrowMesh: THREE.InstancedMesh;
  private readonly gusts: ProjSlot[] = [];
  private readonly gustMesh: THREE.InstancedMesh;
  private readonly bolts: ProjSlot[] = [];
  private readonly boltMesh: THREE.InstancedMesh;
  private readonly particles: ParticleSlot[] = [];
  private readonly particleMesh: THREE.InstancedMesh;

  private readonly shockwaveMesh: THREE.Mesh;
  private readonly shockwaveMat: THREE.MeshBasicMaterial;
  private readonly shockwave: ShockwaveState = { active: false, x: 0, z: 0, radius: 0, hitPlayer: false };

  private readonly snowUniforms = { uTime: { value: 0 } };
  private readonly altarCrystal: THREE.Mesh;
  private readonly altarMat: THREE.MeshStandardMaterial;
  private readonly exitRing: THREE.Mesh;
  private readonly exitRingMat: THREE.MeshBasicMaterial;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpPosObj = { x: 0, z: 0 };

  private waveIndex = 0;
  private waveCooldown = 0;
  private victoryTriggered = false;
  private relicClaimed: boolean;
  private seedCounter = 1;

  constructor(
    textures: ProceduralTextureSet,
    audio: AudioManager,
    callbacks: EndlessFrostCallbacks
  ) {
    this.audio = audio;
    this.callbacks = callbacks;
    this.relicClaimed = callbacks.alreadyCleared;

    // --- 1. Arena Floor (1 draw call) ---
    const floorGeom = new THREE.CylinderGeometry(
      ENDLESS_FROST_ARENA_RADIUS + 1.2,
      ENDLESS_FROST_ARENA_RADIUS + 2.0,
      1.2,
      8
    );
    const floorMat = new THREE.MeshStandardMaterial({
      map: textures.iceMap,
      normalMap: textures.iceNormal,
      aoMap: textures.iceAoRough,
      aoMapIntensity: 0.45,
      roughnessMap: textures.iceAoRough,
      color: 0xd2e8f8,
      roughness: 0.92,
      metalness: 0.05,
    });
    const fUv = floorGeom.attributes.uv;
    for (let i = 0; i < fUv.count; i++) {
      fUv.setXY(i, fUv.getX(i) * 4.5, fUv.getY(i) * 4.5);
    }
    this.ownedGeoms.push(floorGeom);
    this.ownedMats.push(floorMat);
    const floorMesh = new THREE.Mesh(floorGeom, floorMat);
    floorMesh.position.set(0, ENDLESS_FROST_FLOOR_Y - 0.6, 0);
    floorMesh.receiveShadow = true;
    this.root.add(floorMesh);

    // --- 2. Merged ice rim walls + 4 ice pillars + central pedestal + exit frame (1 draw call) ---
    const iceParts: THREE.BufferGeometry[] = [];
    const tmpDummy = new THREE.Object3D();
    const pushGeom = (g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) => {
      const ni = g.index ? g.toNonIndexed() : g;
      if (ni !== g) g.dispose();
      tmpDummy.position.set(x, y, z);
      tmpDummy.rotation.set(0, ry, 0);
      tmpDummy.scale.set(1, 1, 1);
      tmpDummy.updateMatrix();
      ni.applyMatrix4(tmpDummy.matrix);
      // Triplanar world-scaled UVs so crystalline ice shows clean facets with zero horizontal rock stripes
      const pos = ni.attributes.position;
      const norm = ni.attributes.normal;
      const uAttr = ni.attributes.uv;
      const tile = 3.8;
      for (let i = 0; i < pos.count; i++) {
        const ax = Math.abs(norm.getX(i));
        const ay = Math.abs(norm.getY(i));
        if (ay > 0.6) {
          uAttr.setXY(i, pos.getX(i) / tile, pos.getZ(i) / tile);
        } else if (ax > 0.5) {
          uAttr.setXY(i, pos.getZ(i) / tile, pos.getY(i) / tile);
        } else {
          uAttr.setXY(i, pos.getX(i) / tile, pos.getY(i) / tile);
        }
      }
      iceParts.push(ni);
    };

    // 8 low perimeter ice walls framing the octagonal arena
    const segLen = 2 * (ENDLESS_FROST_ARENA_RADIUS + 0.5) * Math.tan(Math.PI / 8) + 0.6;
    for (let i = 0; i < 8; i++) {
      const ang = (i + 0.5) * (Math.PI / 4);
      const wx = Math.sin(ang) * (ENDLESS_FROST_ARENA_RADIUS + 0.25);
      const wz = Math.cos(ang) * (ENDLESS_FROST_ARENA_RADIUS + 0.25);
      pushGeom(new THREE.BoxGeometry(segLen, 1.8, 1.15), wx, ENDLESS_FROST_FLOOR_Y + 0.75, wz, ang);
      // Corner spire accents
      const ca = i * (Math.PI / 4);
      const sx = Math.sin(ca) * (ENDLESS_FROST_ARENA_RADIUS + 0.9);
      const sz = Math.cos(ca) * (ENDLESS_FROST_ARENA_RADIUS + 0.9);
      pushGeom(new THREE.ConeGeometry(1.15, 5.2, 5), sx, ENDLESS_FROST_FLOOR_Y + 2.4, sz, ca);
    }

    // 4 tall ice pillars
    for (const p of ENDLESS_FROST_PILLARS) {
      pushGeom(
        new THREE.CylinderGeometry(p.radius * 0.78, p.radius, 7.6, 6),
        p.x,
        ENDLESS_FROST_FLOOR_Y + 3.8,
        p.z
      );
      pushGeom(
        new THREE.ConeGeometry(p.radius * 0.85, 2.2, 6),
        p.x,
        ENDLESS_FROST_FLOOR_Y + 8.6,
        p.z
      );
    }

    // Central altar pedestal
    pushGeom(
      new THREE.CylinderGeometry(ENDLESS_FROST_PEDESTAL_RADIUS * 0.88, ENDLESS_FROST_PEDESTAL_RADIUS, 1.15, 8),
      0,
      ENDLESS_FROST_FLOOR_Y + 0.55,
      0
    );

    // Exit arch frame
    pushGeom(new THREE.BoxGeometry(0.75, 4.4, 0.75), ENDLESS_FROST_EXIT_POS.x - 1.9, ENDLESS_FROST_FLOOR_Y + 2.2, ENDLESS_FROST_EXIT_POS.z);
    pushGeom(new THREE.BoxGeometry(0.75, 4.4, 0.75), ENDLESS_FROST_EXIT_POS.x + 1.9, ENDLESS_FROST_FLOOR_Y + 2.2, ENDLESS_FROST_EXIT_POS.z);
    pushGeom(new THREE.BoxGeometry(4.6, 0.75, 0.95), ENDLESS_FROST_EXIT_POS.x, ENDLESS_FROST_FLOOR_Y + 4.5, ENDLESS_FROST_EXIT_POS.z);

    const iceMerged = mergeGeometries(iceParts, false);
    for (const p of iceParts) p.dispose();
    const iceMat = new THREE.MeshStandardMaterial({
      map: textures.iceMap,
      normalMap: textures.iceNormal,
      aoMap: textures.iceAoRough,
      aoMapIntensity: 0.45,
      roughnessMap: textures.iceAoRough,
      color: 0xa8dcf4,
      roughness: 0.78,
      metalness: 0.08,
    });
    this.ownedMats.push(iceMat);
    if (iceMerged) {
      iceMerged.computeVertexNormals();
      this.ownedGeoms.push(iceMerged);
      const iceMesh = new THREE.Mesh(iceMerged, iceMat);
      iceMesh.receiveShadow = true;
      iceMesh.castShadow = false;
      this.root.add(iceMesh);
    }

    // --- 3. Two perimeter updraft vortex cylinders merged (1 draw call, soft wispy shader) ---
    const upParts: THREE.BufferGeometry[] = [];
    for (const u of ENDLESS_FROST_UPDRAFTS) {
      const h = u.topY - u.baseY;
      const g = new THREE.CylinderGeometry(u.radius * 0.95, u.radius * 0.65, h, 12, 1, true).toNonIndexed();
      g.translate(u.x, u.baseY + h * 0.5, u.z);
      upParts.push(g);
    }
    const upMerged = mergeGeometries(upParts, false);
    for (const p of upParts) p.dispose();
    const upMat = new THREE.MeshBasicMaterial({
      color: 0x70cfe6,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.ownedMats.push(upMat);
    if (upMerged) {
      this.ownedGeoms.push(upMerged);
      this.root.add(new THREE.Mesh(upMerged, upMat));
    }

    // --- 4. GPU vertex-shader snowfall (1 draw call, zero CPU updates) ---
    const snowPositions = new Float32Array(SNOW_FLAKE_COUNT * 3);
    const snowSeeds = new Float32Array(SNOW_FLAKE_COUNT);
    for (let i = 0; i < SNOW_FLAKE_COUNT; i++) {
      // Deterministic pseudo-random distribution inside ±23m × [20, 35]
      const h1 = Math.sin(i * 12.9898 + 1.23) * 43758.5453;
      const h2 = Math.sin(i * 78.233 + 4.56) * 43758.5453;
      const h3 = Math.sin(i * 39.425 + 7.89) * 43758.5453;
      snowPositions[i * 3] = ((h1 - Math.floor(h1)) * 2 - 1) * 23.0;
      snowPositions[i * 3 + 1] = ENDLESS_FROST_FLOOR_Y + (h2 - Math.floor(h2)) * 15.0;
      snowPositions[i * 3 + 2] = ((h3 - Math.floor(h3)) * 2 - 1) * 23.0;
      snowSeeds[i] = h1 - Math.floor(h1);
    }
    const snowGeom = new THREE.BufferGeometry();
    snowGeom.setAttribute('position', new THREE.BufferAttribute(snowPositions, 3));
    snowGeom.setAttribute('aSeed', new THREE.BufferAttribute(snowSeeds, 1));
    const snowMat = new THREE.ShaderMaterial({
      uniforms: this.snowUniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform float uTime;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          float fallSpeed = 2.6 + aSeed * 2.2;
          p.y = ${ENDLESS_FROST_FLOOR_Y.toFixed(1)} + mod(p.y - ${ENDLESS_FROST_FLOOR_Y.toFixed(1)} - uTime * fallSpeed, 15.0);
          p.x += sin(uTime * 0.9 + aSeed * 19.0) * 1.1;
          p.z += cos(uTime * 0.7 + aSeed * 13.0) * 1.1;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(24.0 / max(1.0, -mv.z), 1.5, 4.5);
          vAlpha = 0.55 + 0.35 * sin(uTime * 2.0 + aSeed * 31.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = dot(c, c);
          if (d > 0.25) discard;
          gl_FragColor = vec4(0.84, 0.92, 0.96, vAlpha * (1.0 - d * 3.5));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.ownedGeoms.push(snowGeom);
    this.ownedMats.push(snowMat);
    const snowPts = new THREE.Points(snowGeom, snowMat);
    snowPts.frustumCulled = false;
    this.root.add(snowPts);

    // --- 5. Central Aegis of Frost crystal & Exit Ring ---
    const crystalGeom = new THREE.OctahedronGeometry(0.72, 0);
    this.altarMat = new THREE.MeshStandardMaterial({
      color: 0x9cf0ff,
      emissive: 0x35d9ff,
      emissiveIntensity: 0.2,
      roughness: 0.16,
      metalness: 0.0,
    });
    this.ownedGeoms.push(crystalGeom);
    this.ownedMats.push(this.altarMat);
    this.altarCrystal = new THREE.Mesh(crystalGeom, this.altarMat);
    this.altarCrystal.position.set(0, ENDLESS_FROST_FLOOR_Y + 2.3, 0);
    this.altarCrystal.visible = false;
    this.root.add(this.altarCrystal);

    const exitRingGeom = new THREE.TorusGeometry(1.3, 0.11, 8, 24);
    this.exitRingMat = new THREE.MeshBasicMaterial({
      color: 0x7de8ff,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
    });
    this.ownedGeoms.push(exitRingGeom);
    this.ownedMats.push(this.exitRingMat);
    this.exitRing = new THREE.Mesh(exitRingGeom, this.exitRingMat);
    this.exitRing.position.set(ENDLESS_FROST_EXIT_POS.x, ENDLESS_FROST_FLOOR_Y + 2.15, ENDLESS_FROST_EXIT_POS.z);
    this.root.add(this.exitRing);

    // --- 6. Chamber-owned FreezeShardPool (MUST dispose on exit!) ---
    this.freezeShards = new FreezeShardPool(this.root, 8);

    // --- 7. Pre-built enemy archetypes & pooled enemy slots ---
    this.stalkerGeom = buildStalkerGeometry();
    this.wispGeom = buildWispGeometry();
    this.guardianGeom = buildGuardianGeometry();
    this.ownedGeoms.push(this.stalkerGeom, this.wispGeom, this.guardianGeom);

    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.55,
        metalness: 0.0,
        emissive: 0x000000,
        emissiveIntensity: 0,
      });
      this.ownedMats.push(mat);
      const mesh = new THREE.Mesh(this.stalkerGeom, mat);
      mesh.visible = false;
      mesh.receiveShadow = false;
      mesh.castShadow = false;
      this.root.add(mesh);
      this.enemies.push({
        active: false,
        alive: false,
        kind: 'stalker',
        hp: 0,
        maxHp: 1,
        x: 0,
        y: ENDLESS_FROST_FLOOR_Y,
        z: 0,
        vx: 0,
        vz: 0,
        yaw: 0,
        radius: 0.9,
        height: 1.8,
        speed: 4.5,
        seedId: 1,
        frozenTimer: 0,
        freezeElapsed: 0,
        chillTimer: 0,
        flashTimer: 0,
        attackCd: 1.2,
        windupTimer: 0,
        attackKind: 'lunge',
        strafeSign: i % 2 === 0 ? 1 : -1,
        mesh,
        mat,
      });
    }

    // Instanced enemy HP bars (2 draw calls total)
    const hpBgGeom = new THREE.PlaneGeometry(1.4, 0.16);
    const hpBgMat = new THREE.MeshBasicMaterial({ color: 0x0a1420, side: THREE.DoubleSide, transparent: true, opacity: 0.78 });
    const hpFillGeom = new THREE.PlaneGeometry(1.28, 0.09);
    const hpFillMat = new THREE.MeshBasicMaterial({ color: 0x62e5ff, side: THREE.DoubleSide });
    this.ownedGeoms.push(hpBgGeom, hpFillGeom);
    this.ownedMats.push(hpBgMat, hpFillMat);
    this.hpBgMesh = new THREE.InstancedMesh(hpBgGeom, hpBgMat, EF_MAX_WAVE_ENEMIES);
    this.hpFillMesh = new THREE.InstancedMesh(hpFillGeom, hpFillMat, EF_MAX_WAVE_ENEMIES);
    this.hpBgMesh.frustumCulled = false;
    this.hpFillMesh.frustumCulled = false;
    this.hpBgMesh.visible = false;
    this.hpFillMesh.visible = false;
    this.root.add(this.hpBgMesh, this.hpFillMesh);

    // --- 8. Pooled VFX (arrows, gusts, ice bolts, particles, shockwave ring) ---
    const arrowGeom = new THREE.CylinderGeometry(0.06, 0.02, 1.5, 5);
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0xffe878, toneMapped: false });
    this.ownedGeoms.push(arrowGeom);
    this.ownedMats.push(arrowMat);
    this.arrowMesh = new THREE.InstancedMesh(arrowGeom, arrowMat, MAX_ARROWS);
    this.arrowMesh.frustumCulled = false;
    this.arrowMesh.visible = false;
    for (let i = 0; i < MAX_ARROWS; i++) {
      this.arrows.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, charged: false, damageMult: 1 });
      this.arrowMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.root.add(this.arrowMesh);

    const gustGeom = new THREE.SphereGeometry(0.55, 8, 6);
    const gustMat = new THREE.MeshBasicMaterial({ color: 0x7effea, transparent: true, opacity: 0.72, depthWrite: false, blending: THREE.AdditiveBlending });
    this.ownedGeoms.push(gustGeom);
    this.ownedMats.push(gustMat);
    this.gustMesh = new THREE.InstancedMesh(gustGeom, gustMat, MAX_GUSTS);
    this.gustMesh.frustumCulled = false;
    this.gustMesh.visible = false;
    for (let i = 0; i < MAX_GUSTS; i++) {
      this.gusts.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, charged: false, damageMult: 1 });
      this.gustMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.root.add(this.gustMesh);

    const boltGeom = new THREE.OctahedronGeometry(0.32, 0);
    const boltMat = new THREE.MeshBasicMaterial({ color: 0x52ebff, toneMapped: false });
    this.ownedGeoms.push(boltGeom);
    this.ownedMats.push(boltMat);
    this.boltMesh = new THREE.InstancedMesh(boltGeom, boltMat, MAX_ENEMY_BOLTS);
    this.boltMesh.frustumCulled = false;
    this.boltMesh.visible = false;
    for (let i = 0; i < MAX_ENEMY_BOLTS; i++) {
      this.bolts.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, charged: false, damageMult: 1 });
      this.boltMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.root.add(this.boltMesh);

    const partGeom = new THREE.OctahedronGeometry(0.16, 0);
    const partMat = new THREE.MeshBasicMaterial({ color: 0xa6f4ff, transparent: true, opacity: 0.9, depthWrite: false });
    this.ownedGeoms.push(partGeom);
    this.ownedMats.push(partMat);
    this.particleMesh = new THREE.InstancedMesh(partGeom, partMat, MAX_PARTICLES);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.visible = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.5, scale: 1 });
      this.particleMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.root.add(this.particleMesh);

    const swGeom = new THREE.TorusGeometry(1.0, 0.08, 6, 28);
    swGeom.rotateX(Math.PI * 0.5);
    this.shockwaveMat = new THREE.MeshBasicMaterial({
      color: 0x62f2ff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.ownedGeoms.push(swGeom);
    this.ownedMats.push(this.shockwaveMat);
    this.shockwaveMesh = new THREE.Mesh(swGeom, this.shockwaveMat);
    this.shockwaveMesh.visible = false;
    this.root.add(this.shockwaveMesh);

    // --- 9. Physics isolation ---
    this.physicsEnv = {
      getFloorHeight: (x, z, curY) => {
        if (Math.hypot(x, z) <= ENDLESS_FROST_ARENA_RADIUS + 0.5 && curY >= ENDLESS_FROST_FLOOR_Y - 1.2) {
          return ENDLESS_FROST_FLOOR_Y;
        }
        return -9999;
      },
      resolveCollisions: (pos, radius) => {
        clampPointInArena(pos, radius);
      },
      getUpdraftLift: (pos) => {
        for (let i = 0; i < ENDLESS_FROST_UPDRAFTS.length; i++) {
          const u = ENDLESS_FROST_UPDRAFTS[i];
          if (pos.y >= u.baseY - 0.5 && pos.y <= u.topY && Math.hypot(pos.x - u.x, pos.z - u.z) <= u.radius) {
            return u.lift;
          }
        }
        return 0;
      },
      getCarryDelta: (_pos, _dt, out) => out.set(0, 0, 0),
      getCameraFloorHeight: () => ENDLESS_FROST_FLOOR_Y,
      clipCameraPosition: (target, desiredPos, outPos) => {
        let bestT = 1.0;
        const dx = desiredPos.x - target.x;
        const dy = desiredPos.y - target.y;
        const dz = desiredPos.z - target.z;
        for (let i = 0; i < ENDLESS_FROST_PILLARS.length; i++) {
          const p = ENDLESS_FROST_PILLARS[i];
          const t = intersectSegmentCylinderT(
            target.x, target.y, target.z,
            desiredPos.x, desiredPos.y, desiredPos.z,
            p.x, p.z, p.radius,
            ENDLESS_FROST_FLOOR_Y, ENDLESS_FROST_FLOOR_Y + 10.0,
            0.45
          );
          if (t < bestT) bestT = t;
        }
        const totalLen = Math.hypot(dx, dy, dz);
        if (totalLen > 0.001 && bestT < 1.0) {
          const minT = Math.min(1.0, 1.8 / totalLen);
          bestT = Math.max(minT, bestT - 0.02);
        }
        let cx = target.x + dx * bestT;
        let cy = target.y + dy * bestT;
        let cz = target.z + dz * bestT;
        const maxR = ENDLESS_FROST_ARENA_RADIUS - 0.9;
        const r = Math.hypot(cx, cz);
        if (r > maxR && r > 0.001) {
          cx = (cx / r) * maxR;
          cz = (cz / r) * maxR;
        }
        if (cy < ENDLESS_FROST_FLOOR_Y + 0.85) cy = ENDLESS_FROST_FLOOR_Y + 0.85;
        outPos.set(cx, cy, cz);
      },
    };

    // Spawn Wave 1 immediately
    this.spawnWave(0);
  }

  private spawnWave(idx: number): void {
    const wave = ENDLESS_FROST_WAVES[idx];
    if (!wave) return;
    this.waveIndex = idx;
    this.waveCooldown = 0;
    this.shockwave.active = false;
    this.shockwaveMesh.visible = false;

    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const slot = this.enemies[i];
      if (i >= wave.spawns.length) {
        slot.active = false;
        slot.alive = false;
        slot.frozenTimer = 0;
        slot.chillTimer = 0;
        slot.mesh.visible = false;
        continue;
      }
      const def = wave.spawns[i];
      this.tmpPosObj.x = def.x;
      this.tmpPosObj.z = def.z;
      clampPointInArena(this.tmpPosObj, def.radius);

      slot.active = true;
      slot.alive = true;
      slot.kind = def.kind;
      slot.hp = def.hp;
      slot.maxHp = def.hp;
      slot.x = this.tmpPosObj.x;
      slot.y = def.kind === 'wisp' ? ENDLESS_FROST_FLOOR_Y + 2.3 : ENDLESS_FROST_FLOOR_Y;
      slot.z = this.tmpPosObj.z;
      slot.vx = 0;
      slot.vz = 0;
      slot.yaw = Math.atan2(-slot.x, 15.2 - slot.z);
      slot.radius = def.radius;
      slot.height = def.height;
      slot.speed = def.speed;
      slot.seedId = this.seedCounter++;
      slot.frozenTimer = 0;
      slot.freezeElapsed = 0;
      slot.chillTimer = 0;
      slot.flashTimer = 0;
      slot.attackCd = 1.0 + i * 0.35;
      slot.windupTimer = 0;
      slot.attackKind = def.kind === 'wisp' ? 'bolt' : def.kind === 'guardian' ? 'sweep' : 'lunge';
      slot.strafeSign = i % 2 === 0 ? 1 : -1;

      slot.mesh.geometry =
        def.kind === 'guardian'
          ? this.guardianGeom
          : def.kind === 'wisp'
            ? this.wispGeom
            : this.stalkerGeom;
      slot.mesh.position.set(slot.x, slot.y, slot.z);
      slot.mesh.rotation.y = slot.yaw;
      slot.mesh.visible = true;
      slot.mat.emissive.setHex(0x000000);
      slot.mat.emissiveIntensity = 0;
      this.spawnBurst(slot.x, slot.y + 1.1, slot.z, 10, 5.2);
    }
    this.audio.playBossRoar(idx === 2 ? 2 : 1);
  }

  private spawnBurst(x: number, y: number, z: number, count: number, speed: number): void {
    let spawned = 0;
    for (let i = 0; i < MAX_PARTICLES && spawned < count; i++) {
      const p = this.particles[i];
      if (p.active) continue;
      const a = Math.random() * Math.PI * 2;
      const elev = Math.random() * 0.9 + 0.1;
      const spd = speed * (0.45 + Math.random() * 0.65);
      p.active = true;
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = Math.cos(a) * spd;
      p.vy = elev * spd * 0.8;
      p.vz = Math.sin(a) * spd;
      p.maxLife = 0.28 + Math.random() * 0.25;
      p.life = p.maxLife;
      p.scale = 0.8 + Math.random() * 0.8;
      spawned++;
    }
  }

  private damageEnemy(
    e: EnemySlot,
    rawDmg: number,
    kx: number,
    kz: number,
    knockForce: number,
    isMeleeOrDive: boolean,
    isArrow = false
  ): void {
    if (!e.alive) return;
    let dmg = rawDmg;
    const wasFrozen = e.frozenTimer > 0;
    if (wasFrozen && (isMeleeOrDive || isArrow)) {
      dmg = Math.round(dmg * (isArrow ? EF_SHATTER_ARROW_MULT : EF_SHATTER_MELEE_MULT));
      e.frozenTimer = 0;
      e.freezeElapsed = 0;
      this.spawnBurst(e.x, e.y + e.height * 0.55, e.z, 14, 7.6);
      this.audio.playFrostShatter();
      this.callbacks.onHitStop(0.055, 0.24);
    } else {
      this.audio.playHitImpact(knockForce > 10);
      this.spawnBurst(e.x, e.y + e.height * 0.55, e.z, 6, 4.5);
    }

    if (isMeleeOrDive && this.callbacks.hasBladeFrostChill()) {
      e.chillTimer = EF_CHILL_DURATION;
    }

    e.hp -= dmg;
    e.flashTimer = 0.14;
    const knockScale = e.kind === 'guardian' ? 0.35 : 1.0;
    e.vx += kx * knockForce * knockScale;
    e.vz += kz * knockForce * knockScale;

    if (e.hp <= 0) {
      e.hp = 0;
      e.alive = false;
      e.active = false;
      e.frozenTimer = 0;
      e.chillTimer = 0;
      e.mesh.visible = false;
      this.spawnBurst(e.x, e.y + e.height * 0.5, e.z, 16, 8.2);
      this.audio.playEnemyDefeat();
    }
  }

  public getSoftLockTarget(
    playerPos: THREE.Vector3,
    fwdX: number,
    fwdZ: number,
    outPos: THREE.Vector3,
    maxRange = 28.0
  ): boolean {
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const dx = e.x - playerPos.x;
      const dz = e.z - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > maxRange || dist < 0.2) continue;
      const dot = (dx * fwdX + dz * fwdZ) / dist;
      if (dot < 0.2) continue;
      const score = dist * (1.35 - dot * 0.55);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return false;
    const tgt = this.enemies[bestIdx];
    outPos.set(tgt.x, tgt.y + tgt.height * 0.55, tgt.z);
    return true;
  }

  public onMeleeSwing(origin: THREE.Vector3, yaw: number, comboStep: number, isDive: boolean): void {
    const reach = (isDive ? 3.4 : comboStep === 2 ? 3.5 : 3.0) + this.callbacks.getWindBladeRangeBonus();
    const base = isDive ? 26 : comboStep === 2 ? 32 : comboStep === 1 ? 23 : 20;
    const dmg = Math.round(base * this.callbacks.getMeleeDamageMultiplier());
    const knock = isDive ? 10.5 : comboStep === 2 ? 12.5 : 8.0;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const dx = e.x - origin.x;
      const dz = e.z - origin.z;
      const d = Math.hypot(dx, dz);
      if (d > reach + e.radius) continue;
      if (d > 0.6 && (dx * fwdX + dz * fwdZ) / d < 0.05) continue;
      const inv = d > 0.01 ? 1 / d : 0;
      this.damageEnemy(e, dmg, dx * inv, dz * inv, knock, true, false);
    }
  }

  public onDiveLand(origin: THREE.Vector3): void {
    this.spawnBurst(origin.x, origin.y + 0.35, origin.z, 18, 7.2);
    const maxR = 5.4 + this.callbacks.getWindBladeRangeBonus();
    const dmgBase = this.callbacks.getMeleeDamageMultiplier();
    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const dx = e.x - origin.x;
      const dz = e.z - origin.z;
      const d = Math.hypot(dx, dz);
      if (d > maxR + e.radius) continue;
      const inv = d > 0.01 ? 1 / d : 0;
      this.damageEnemy(e, Math.round((e.kind === 'wisp' ? 52 : 40) * dmgBase), dx * inv, dz * inv, 14.0, true, false);
    }
  }

  public onFrostWave(origin: THREE.Vector3, yaw: number): void {
    const reach = 7.8 + this.callbacks.getWindBladeRangeBonus();
    const dmg = Math.round(16 * this.callbacks.getMeleeDamageMultiplier());
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    this.spawnBurst(origin.x + fwdX * 1.8, origin.y + 1.0, origin.z + fwdZ * 1.8, 14, 6.0);
    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const dx = e.x - origin.x;
      const dz = e.z - origin.z;
      const d = Math.hypot(dx, dz);
      if (d > reach + e.radius) continue;
      if (d > 0.8 && (dx * fwdX + dz * fwdZ) / d < 0.25) continue;
      e.frozenTimer = e.kind === 'guardian' ? EF_FREEZE_DURATION_GUARDIAN : EF_FREEZE_DURATION_STD;
      e.freezeElapsed = 0;
      e.windupTimer = 0;
      const inv = d > 0.01 ? 1 / d : 0;
      this.damageEnemy(e, dmg, dx * inv, dz * inv, 2.5, false, false);
    }
  }

  public onSolarArrow(
    origin: THREE.Vector3,
    dx: number,
    dy: number,
    dz: number,
    charged: boolean,
    damageMult: number
  ): void {
    for (let i = 0; i < MAX_ARROWS; i++) {
      const a = this.arrows[i];
      if (a.active) continue;
      const spd = charged ? 46.0 : 36.0;
      a.active = true;
      a.x = origin.x;
      a.y = origin.y;
      a.z = origin.z;
      a.vx = dx * spd;
      a.vy = dy * spd;
      a.vz = dz * spd;
      a.life = 1.6;
      a.charged = charged;
      a.damageMult = damageMult;
      return;
    }
  }

  public onGustBlast(origin: THREE.Vector3, dx: number, dy: number, dz: number, gustMult: number): void {
    for (let i = 0; i < MAX_GUSTS; i++) {
      const g = this.gusts[i];
      if (g.active) continue;
      g.active = true;
      g.x = origin.x + dx * 0.6;
      g.y = origin.y + dy * 0.3;
      g.z = origin.z + dz * 0.6;
      g.vx = dx * 26.0;
      g.vy = dy * 26.0;
      g.vz = dz * 26.0;
      g.life = 1.3;
      g.charged = false;
      g.damageMult = gustMult;
      this.spawnBurst(g.x, g.y, g.z, 6, 3.2);
      return;
    }
  }

  private getAliveCount(): number {
    let n = 0;
    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      if (this.enemies[i].alive) n++;
    }
    return n;
  }

  public update(
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    _playerYaw: number,
    camera: THREE.PerspectiveCamera,
    contactShadows: ContactShadows
  ): void {
    this.snowUniforms.uTime.value = elapsed;

    // 1. Update Enemies & AI + FreezeShardPool + HP Bars
    this.freezeShards.beginFrame();
    let anyAlive = false;

    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const e = this.enemies[i];
      if (!e.alive) {
        this.hpBgMesh.setMatrixAt(i, this.zeroMatrix);
        this.hpFillMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      anyAlive = true;

      if (e.flashTimer > 0) e.flashTimer = Math.max(0, e.flashTimer - dt);
      if (e.chillTimer > 0) e.chillTimer = Math.max(0, e.chillTimer - dt);

      if (e.frozenTimer > 0) {
        e.frozenTimer = Math.max(0, e.frozenTimer - dt);
        e.freezeElapsed += dt;
        this.freezeShards.emitTarget(
          e.x,
          ENDLESS_FROST_FLOOR_Y,
          e.z,
          e.radius,
          e.height,
          e.seedId,
          e.freezeElapsed,
          e.frozenTimer
        );
      } else if (dt > 0) {
        const dx = playerPos.x - e.x;
        const dz = playerPos.z - e.z;
        const dist = Math.hypot(dx, dz) || 0.001;
        const dirX = dx / dist;
        const dirZ = dz / dist;
        e.yaw = Math.atan2(dirX, dirZ);

        const chillMul = e.chillTimer > 0 ? EF_CHILL_SPEED_MULT : 1.0;
        const moveSpd = e.speed * chillMul;

        // Tangential pillar avoidance steering so enemies never get stuck on ice pillars
        let steerX = dirX;
        let steerZ = dirZ;
        for (let p = 0; p < ENDLESS_FROST_PILLARS.length; p++) {
          const pil = ENDLESS_FROST_PILLARS[p];
          const px = e.x - pil.x;
          const pz = e.z - pil.z;
          const pd = Math.hypot(px, pz) || 0.001;
          if (pd < pil.radius + e.radius + 1.9) {
            steerX += (-pz / pd) * e.strafeSign * 1.45;
            steerZ += (px / pd) * e.strafeSign * 1.45;
          }
        }
        const sLen = Math.hypot(steerX, steerZ) || 1;
        steerX /= sLen;
        steerZ /= sLen;

        if (e.attackCd > 0) e.attackCd -= dt * chillMul;

        if (e.windupTimer > 0) {
          e.windupTimer -= dt;
          if (e.windupTimer <= 0) {
            if (e.attackKind === 'lunge') {
              if (dist <= e.radius + 2.35 && Math.abs(playerPos.y - ENDLESS_FROST_FLOOR_Y) < 1.8) {
                this.callbacks.onDamagePlayer(1, e.x, e.z);
              }
              e.vx += dirX * 8.0;
              e.vz += dirZ * 8.0;
              e.attackCd = 1.65;
            } else if (e.attackKind === 'bolt') {
              for (let b = 0; b < MAX_ENEMY_BOLTS; b++) {
                const slot = this.bolts[b];
                if (slot.active) continue;
                const ty = playerPos.y + 1.1;
                const bdx = playerPos.x - e.x;
                const bdy = ty - e.y;
                const bdz = playerPos.z - e.z;
                const bLen = Math.hypot(bdx, bdy, bdz) || 1;
                slot.active = true;
                slot.x = e.x + (bdx / bLen) * 0.9;
                slot.y = e.y;
                slot.z = e.z + (bdz / bLen) * 0.9;
                slot.vx = (bdx / bLen) * EF_BOLT_SPEED;
                slot.vy = (bdy / bLen) * EF_BOLT_SPEED;
                slot.vz = (bdz / bLen) * EF_BOLT_SPEED;
                slot.life = 2.6;
                break;
              }
              e.attackCd = 2.35;
            } else if (e.attackKind === 'sweep') {
              if (dist <= e.radius + 3.6 && Math.abs(playerPos.y - ENDLESS_FROST_FLOOR_Y) < 2.2) {
                this.callbacks.onDamagePlayer(1, e.x, e.z);
              }
              this.spawnBurst(e.x + dirX * 2.2, ENDLESS_FROST_FLOOR_Y + 0.8, e.z + dirZ * 2.2, 8, 5.2);
              e.attackCd = 1.9;
            } else if (e.attackKind === 'shockwave') {
              if (!this.shockwave.active) {
                this.shockwave.active = true;
                this.shockwave.x = e.x;
                this.shockwave.z = e.z;
                this.shockwave.radius = 1.4;
                this.shockwave.hitPlayer = false;
                this.audio.playShockwaveSlam();
                this.callbacks.onHitStop(0.03, 0.22);
              }
              e.attackCd = 3.1;
            }
          }
        } else if (e.kind === 'wisp') {
          if (dist < 7.5) {
            e.x -= steerX * moveSpd * 0.7 * dt;
            e.z -= steerZ * moveSpd * 0.7 * dt;
          } else if (dist > 13.5) {
            e.x += steerX * moveSpd * 0.8 * dt;
            e.z += steerZ * moveSpd * 0.8 * dt;
          } else {
            e.x += -dirZ * e.strafeSign * moveSpd * 0.55 * dt;
            e.z += dirX * e.strafeSign * moveSpd * 0.55 * dt;
          }
          if (e.attackCd <= 0 && !isBlockedByPillars(e.x, e.z, playerPos.x, playerPos.z, 0.1)) {
            e.attackKind = 'bolt';
            e.windupTimer = 0.52;
            this.audio.playEnemyTelegraph('ice');
          }
        } else if (e.kind === 'stalker') {
          if (dist > e.radius + 1.4) {
            e.x += steerX * moveSpd * dt;
            e.z += steerZ * moveSpd * dt;
          }
          if (e.attackCd <= 0 && dist <= e.radius + 2.15) {
            e.attackKind = 'lunge';
            e.windupTimer = 0.45;
            this.audio.playEnemyTelegraph('lunge');
          }
        } else {
          // Twin Elite Frost-Armored Guardian
          if (dist > e.radius + 2.5) {
            e.x += steerX * moveSpd * dt;
            e.z += steerZ * moveSpd * dt;
          }
          if (e.attackCd <= 0) {
            if (dist <= e.radius + 3.4) {
              e.attackKind = 'sweep';
              e.windupTimer = 0.55;
              this.audio.playEnemyTelegraph('lunge');
            } else if (!this.shockwave.active && dist <= EF_SHOCKWAVE_MAX_RADIUS) {
              e.attackKind = 'shockwave';
              e.windupTimer = 0.65;
              this.audio.playEnemyTelegraph('slam');
            }
          }
        }
      }

      // Apply velocity & drag + hard arena clamping on every tick
      e.x += e.vx * dt;
      e.z += e.vz * dt;
      const damp = Math.exp(-8.5 * dt);
      e.vx *= damp;
      e.vz *= damp;

      this.tmpPosObj.x = e.x;
      this.tmpPosObj.z = e.z;
      clampPointInArena(this.tmpPosObj, e.radius);
      e.x = this.tmpPosObj.x;
      e.z = this.tmpPosObj.z;

      if (e.kind === 'wisp') {
        e.y = ENDLESS_FROST_FLOOR_Y + 2.3 + Math.sin(elapsed * 2.8 + e.seedId) * 0.25;
      }

      e.mesh.position.set(e.x, e.y, e.z);
      e.mesh.rotation.y = e.yaw;

      // Visual state tint (hit flash > windup telegraph > freeze > chill)
      if (e.flashTimer > 0) {
        e.mat.emissive.setHex(0xffffff);
        e.mat.emissiveIntensity = 0.9;
      } else if (e.windupTimer > 0) {
        e.mat.emissive.setHex(e.attackKind === 'shockwave' ? 0x3ef0ff : 0xff6e52);
        e.mat.emissiveIntensity = 0.55 + Math.sin(elapsed * 22.0) * 0.25;
      } else if (e.frozenTimer > 0) {
        e.mat.emissive.setHex(0x28b8ff);
        e.mat.emissiveIntensity = 0.4;
      } else if (e.chillTimer > 0) {
        e.mat.emissive.setHex(0x1f6fb8);
        e.mat.emissiveIntensity = 0.28;
      } else {
        e.mat.emissive.setHex(0x000000);
        e.mat.emissiveIntensity = 0;
      }

      // Soft contact shadow
      contactShadows.emit(e.x, ENDLESS_FROST_FLOOR_Y, e.z, e.radius * 2.1, e.kind === 'wisp' ? 0.28 : 0.44);

      // Billboarded HP bar
      const hpRatio = Math.max(0, Math.min(1, e.hp / e.maxHp));
      const barY = e.y + e.height + 0.55;
      this.dummy.position.set(e.x, barY, e.z);
      this.dummy.quaternion.copy(camera.quaternion);
      this.dummy.scale.set(e.kind === 'guardian' ? 1.55 : 1.0, 1.0, 1.0);
      this.dummy.updateMatrix();
      this.hpBgMesh.setMatrixAt(i, this.dummy.matrix);

      this.dummy.scale.set((e.kind === 'guardian' ? 1.55 : 1.0) * hpRatio, 1.0, 1.0);
      this.dummy.translateX((hpRatio - 1) * 0.64 * (e.kind === 'guardian' ? 1.55 : 1.0));
      this.dummy.translateZ(0.04);
      this.dummy.updateMatrix();
      this.hpFillMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.freezeShards.commit();
    this.hpBgMesh.visible = anyAlive;
    this.hpFillMesh.visible = anyAlive;
    if (anyAlive) {
      this.hpBgMesh.instanceMatrix.needsUpdate = true;
      this.hpFillMesh.instanceMatrix.needsUpdate = true;
    }

    // 2. Guardian shockwave ring update (jumpable!)
    if (this.shockwave.active) {
      this.shockwave.radius += 9.5 * dt;
      if (this.shockwave.radius >= EF_SHOCKWAVE_MAX_RADIUS) {
        this.shockwave.active = false;
        this.shockwaveMesh.visible = false;
      } else {
        this.shockwaveMesh.visible = true;
        this.shockwaveMesh.position.set(this.shockwave.x, ENDLESS_FROST_FLOOR_Y + 0.22, this.shockwave.z);
        this.shockwaveMesh.scale.set(this.shockwave.radius, 1, this.shockwave.radius);
        this.shockwaveMat.opacity = (1 - this.shockwave.radius / EF_SHOCKWAVE_MAX_RADIUS) * 0.85;
        if (!this.shockwave.hitPlayer) {
          const pd = Math.hypot(playerPos.x - this.shockwave.x, playerPos.z - this.shockwave.z);
          if (Math.abs(pd - this.shockwave.radius) < 0.75 && playerPos.y < ENDLESS_FROST_FLOOR_Y + EF_SHOCKWAVE_JUMP_CLEAR_Y) {
            this.shockwave.hitPlayer = true;
            this.callbacks.onDamagePlayer(1, this.shockwave.x, this.shockwave.z);
          }
        }
      }
    }

    // 3. Update player solar arrows (pillar-occluded)
    let anyArrow = false;
    for (let i = 0; i < MAX_ARROWS; i++) {
      const a = this.arrows[i];
      if (!a.active) continue;
      a.life -= dt;
      const px = a.x;
      const pz = a.z;
      a.x += a.vx * dt;
      a.y += a.vy * dt;
      a.z += a.vz * dt;
      a.vy -= (a.charged ? 1.8 : 3.2) * dt;
      if (a.life <= 0 || a.y <= ENDLESS_FROST_FLOOR_Y + 0.05 || Math.hypot(a.x, a.z) > ENDLESS_FROST_ARENA_RADIUS + 0.6 || isBlockedByPillars(px, pz, a.x, a.z, 0.1)) {
        a.active = false;
        this.arrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      let hit = false;
      for (let eIdx = 0; eIdx < EF_MAX_WAVE_ENEMIES; eIdx++) {
        const e = this.enemies[eIdx];
        if (!e.alive) continue;
        if (Math.hypot(a.x - e.x, a.z - e.z) <= e.radius + 0.45 && a.y >= e.y && a.y <= e.y + e.height + 0.5) {
          const base = a.charged ? 52 : 26;
          this.damageEnemy(e, Math.round(base * a.damageMult), a.vx * 0.03, a.vz * 0.03, a.charged ? 11 : 6, false, true);
          hit = true;
          break;
        }
      }
      if (hit) {
        a.active = false;
        this.arrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      anyArrow = true;
      this.tmpDir.set(a.vx, a.vy, a.vz).normalize();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
      this.dummy.position.set(a.x, a.y, a.z);
      this.dummy.quaternion.copy(this.tmpQuat);
      this.dummy.scale.setScalar(a.charged ? 1.25 : 1.0);
      this.dummy.updateMatrix();
      this.arrowMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.arrowMesh.visible = anyArrow;
    if (anyArrow) this.arrowMesh.instanceMatrix.needsUpdate = true;

    // 4. Update Gust blasts (damage + knockback + destroy ice bolts!)
    let anyGust = false;
    for (let i = 0; i < MAX_GUSTS; i++) {
      const g = this.gusts[i];
      if (!g.active) continue;
      g.life -= dt;
      g.x += g.vx * dt;
      g.y += g.vy * dt;
      g.z += g.vz * dt;
      if (g.life <= 0 || Math.hypot(g.x, g.z) > ENDLESS_FROST_ARENA_RADIUS + 0.6) {
        g.active = false;
        this.gustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      // Deflect/destroy enemy ice bolts in gust path
      for (let b = 0; b < MAX_ENEMY_BOLTS; b++) {
        const bolt = this.bolts[b];
        if (!bolt.active) continue;
        if (Math.hypot(g.x - bolt.x, g.y - bolt.y, g.z - bolt.z) < 1.9) {
          bolt.active = false;
          this.boltMesh.setMatrixAt(b, this.zeroMatrix);
          this.spawnBurst(bolt.x, bolt.y, bolt.z, 5, 4.0);
        }
      }
      let hit = false;
      for (let eIdx = 0; eIdx < EF_MAX_WAVE_ENEMIES; eIdx++) {
        const e = this.enemies[eIdx];
        if (!e.alive) continue;
        if (Math.hypot(g.x - e.x, g.z - e.z) <= e.radius + 1.0) {
          this.damageEnemy(e, Math.round(24 * g.damageMult), g.vx * 0.04, g.vz * 0.04, 15.0, false, false);
          hit = true;
          break;
        }
      }
      if (hit) {
        g.active = false;
        this.gustMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      anyGust = true;
      this.dummy.position.set(g.x, g.y, g.z);
      this.dummy.rotation.set(0, elapsed * 5.0, 0);
      this.dummy.scale.setScalar(1.0);
      this.dummy.updateMatrix();
      this.gustMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.gustMesh.visible = anyGust;
    if (anyGust) this.gustMesh.instanceMatrix.needsUpdate = true;

    // 5. Update enemy ice bolts (pillar-occluded)
    let anyBolt = false;
    for (let i = 0; i < MAX_ENEMY_BOLTS; i++) {
      const b = this.bolts[i];
      if (!b.active) continue;
      b.life -= dt;
      const px = b.x;
      const pz = b.z;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      if (b.life <= 0 || Math.hypot(b.x, b.z) > ENDLESS_FROST_ARENA_RADIUS + 0.5 || isBlockedByPillars(px, pz, b.x, b.z, 0.05)) {
        b.active = false;
        this.boltMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      if (Math.hypot(b.x - playerPos.x, b.z - playerPos.z) < 0.95 && Math.abs(b.y - (playerPos.y + 1.0)) < 1.2) {
        b.active = false;
        this.boltMesh.setMatrixAt(i, this.zeroMatrix);
        this.callbacks.onDamagePlayer(1, b.x, b.z);
        continue;
      }
      anyBolt = true;
      this.dummy.position.set(b.x, b.y, b.z);
      this.dummy.rotation.set(elapsed * 4.0, elapsed * 3.0, 0);
      this.dummy.scale.setScalar(1.0);
      this.dummy.updateMatrix();
      this.boltMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.boltMesh.visible = anyBolt;
    if (anyBolt) this.boltMesh.instanceMatrix.needsUpdate = true;

    // 6. Update particles
    let anyPart = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this.particleMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vy -= 12.0 * dt;
      anyPart = true;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(p.scale * (p.life / p.maxLife));
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.particleMesh.visible = anyPart;
    if (anyPart) this.particleMesh.instanceMatrix.needsUpdate = true;

    // 7. Strict wave progression — advances ONLY when aliveCount === 0; victory fires ONCE
    if (!this.victoryTriggered && this.getAliveCount() === 0) {
      if (this.waveIndex < ENDLESS_FROST_WAVES.length - 1) {
        this.waveCooldown += dt;
        if (this.waveCooldown >= EF_WAVE_TRANSITION_DELAY) {
          this.spawnWave(this.waveIndex + 1);
        }
      } else {
        this.victoryTriggered = true;
        this.altarMat.emissiveIntensity = 1.9;
        this.audio.playBossVictoryFanfare();
        nativeBridge.hapticSuccess();
        this.spawnBurst(0, ENDLESS_FROST_FLOOR_Y + 2.3, 0, 26, 7.5);
      }
    }

    // 8. Altar crystal & exit ring animation
    this.altarCrystal.visible = this.victoryTriggered && !this.relicClaimed;
    if (this.altarCrystal.visible) {
      this.altarCrystal.rotation.y = elapsed * 1.6;
      this.altarCrystal.position.y = ENDLESS_FROST_FLOOR_Y + 2.3 + Math.sin(elapsed * 2.5) * 0.22;
    }
    this.exitRing.rotation.z = elapsed * 0.7;
    const rx = ENDLESS_FROST_EXIT_POS.x;
    const ry = ENDLESS_FROST_FLOOR_Y + 2.15;
    const rz = ENDLESS_FROST_EXIT_POS.z;
    const segDistSq = pointToSegmentDistSq(
      rx, ry, rz,
      camera.position.x, camera.position.y, camera.position.z,
      playerPos.x, playerPos.y + 1.3, playerPos.z
    );
    const camDistSq =
      (camera.position.x - rx) * (camera.position.x - rx) +
      (camera.position.y - ry) * (camera.position.y - ry) +
      (camera.position.z - rz) * (camera.position.z - rz);
    const fadeProx = Math.min(segDistSq / (2.6 * 2.6), camDistSq / (3.8 * 3.8));
    this.exitRingMat.opacity = fadeProx < 1.0 ? 0.08 + Math.max(0, fadeProx) * 0.84 : 0.92;
  }

  public getHudObjective(): { title: string; subtitle: string } {
    if (this.relicClaimed) {
      return { title: 'Shrine of Endless Frost', subtitle: 'Cleared · Step through the Exit Arch' };
    }
    if (this.victoryTriggered) {
      return { title: 'Shrine of Endless Frost', subtitle: 'Victory · Claim the Aegis of Frost at the Center!' };
    }
    const wave = ENDLESS_FROST_WAVES[this.waveIndex];
    const alive = this.getAliveCount();
    return {
      title: 'Shrine of Endless Frost',
      subtitle: `${wave ? wave.label : ''} · Remaining: ${alive}`,
    };
  }

  public getNearbyPrompt(playerPos: THREE.Vector3): ShrinePromptInfo | null {
    if (this.victoryTriggered && !this.relicClaimed && Math.hypot(playerPos.x, playerPos.z) <= 4.2) {
      return { label: 'Claim Aegis of Frost', kind: 'altar' };
    }
    if (Math.hypot(playerPos.x - ENDLESS_FROST_EXIT_POS.x, playerPos.z - ENDLESS_FROST_EXIT_POS.z) <= 3.6) {
      return { label: 'Exit Shrine', kind: 'exit' };
    }
    return null;
  }

  public interact(playerPos: THREE.Vector3): void {
    if (this.victoryTriggered && !this.relicClaimed && Math.hypot(playerPos.x, playerPos.z) <= 4.2) {
      this.relicClaimed = true;
      this.altarMat.emissiveIntensity = 0.25;
      this.callbacks.onClaimRelic();
      return;
    }
    if (Math.hypot(playerPos.x - ENDLESS_FROST_EXIT_POS.x, playerPos.z - ENDLESS_FROST_EXIT_POS.z) <= 3.6) {
      this.callbacks.onRequestExit();
    }
  }

  public getWaveState() {
    let aliveCount = 0;
    let frozenCount = 0;
    let chilledCount = 0;
    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      aliveCount++;
      if (e.frozenTimer > 0) frozenCount++;
      if (e.chillTimer > 0) chilledCount++;
    }
    return {
      waveIndex: this.waveIndex,
      totalWaves: ENDLESS_FROST_WAVES.length,
      aliveCount,
      frozenCount,
      chilledCount,
      victoryTriggered: this.victoryTriggered,
      relicClaimed: this.relicClaimed,
      freezeShardsVisible: this.freezeShards.mesh.visible,
    };
  }

  public damageEnemyForTest(index: number, dmg: number): void {
    const e = this.enemies[index];
    if (e && e.alive) {
      this.damageEnemy(e, dmg, 0, 0, 0, true, false);
    }
  }

  public defeatCurrentWaveForTest(): void {
    for (let i = 0; i < EF_MAX_WAVE_ENEMIES; i++) {
      const e = this.enemies[i];
      if (e.alive) {
        this.damageEnemy(e, e.maxHp + 999, 0, 0, 0, true, false);
      }
    }
  }

  public isCompleted(): boolean {
    return this.relicClaimed;
  }

  public dispose(): void {
    this.freezeShards.dispose();
    for (const g of this.ownedGeoms) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    this.ownedGeoms.length = 0;
    this.ownedMats.length = 0;
    this.root.clear();
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, lerpAngle } from '../core/MathUtils';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { createUpdraftMaterial } from '../shaders/updraftShader';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z } from './TerrainNoise';

const BOSS_MAX_HP = 600;
const PHASE2_HP = BOSS_MAX_HP * 0.65; // 390
const PHASE3_HP = BOSS_MAX_HP * 0.30; // 180

const MAX_LIGHTNING_ORBS = 12;
const MAX_BOSS_SHOCKWAVES = 4;
const BOSS_PARTICLE_POOL = 128;
const UPDRAFT_COUNT = 3;
const RINGS_PER_UPDRAFT = 3;

type BossPhase = 1 | 2 | 3;
type BossState =
  | 'idle'
  | 'intro'
  | 'p1_orb_telegraph'
  | 'p1_orb_fire'
  | 'p1_shock_telegraph'
  | 'p1_shock_fire'
  | 'vulnerable'
  | 'p2_shielded'
  | 'staggered'
  | 'p3_beam_telegraph'
  | 'p3_beam_sweep'
  | 'p3_double_shock_telegraph'
  | 'p3_double_shock_fire'
  | 'p3_orb_telegraph'
  | 'p3_orb_fire';

interface ColoredPart {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  color: number;
}

interface ArenaUpdraft {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
}

interface ShieldCrystal {
  alive: boolean;
  hp: number;
  angle: number;
  radius: number;
  x: number;
  y: number;
  z: number;
  hitFlash: number;
}

interface LightningOrb {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
}

interface BossShockwave {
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

export interface StormBossHooks {
  onFightStarted: () => void;
  onPlayerHit: (damage: number, sourceX: number, sourceZ: number) => void;
  onHitStop: (seconds: number, shake: number) => void;
  onVictory: (clearTimeSeconds: number) => void;
  onToast: (title: string, subtitle: string, isFrost?: boolean) => void;
}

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
    throw new Error('Failed to merge Storm Guardian geometry');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Act IV Final Boss: The Ancient Storm Guardian atop the Watchtower Summit plateau.
 * - Multi-phase encounter (Phase 1 Volleys + Shockwave + Vulnerable Window,
 *   Phase 2 Floating Storm Shield Crystals + Arena Updrafts + Stagger,
 *   Phase 3 Sweeping Beam + Double Shockwaves + Rapid Volleys).
 * - Zero extra PointLights, zero per-frame allocations, hidden when inactive (0 draw calls in free roam).
 */
export class StormGuardianBoss {
  private readonly audio: AudioManager;
  private hooks: StormBossHooks | null = null;

  // Encounter state
  private active = false;
  private phase: BossPhase = 1;
  private state: BossState = 'idle';
  private stateTimer = 0;
  private fightElapsed = 0;
  private hp = BOSS_MAX_HP;
  private hitFlashTimer = 0;
  private skyFlashIntensity = 0;
  private stormRumbleTimer = 2.8;
  private p2OrbCooldown = 2.2;
  private p3SecondShockPending = false;
  private p3SecondShockTimer = 0;
  private p3CycleStep = 0;

  // Boss world transform (stays clear of Watchtower shaft radius 3.55m)
  private orbitAngle = 0.72;
  private readonly bossPos = new THREE.Vector3();
  private bossYaw = 0;
  private targetHoverOffset = 3.2;
  private currentHoverOffset = 3.2;

  // Sweeping beam state (Phase 3)
  private beamStartYaw = 0;
  private beamSweepDir = 1;
  private beamCurrentYaw = 0;
  private beamHitCooldown = 0;
  private chillTimer = 0;

  public applyBladeChill(duration = 3.0): void {
    this.chillTimer = Math.max(this.chillTimer, duration);
  }

  // 3 Perimeter Arena Updrafts around Watchtower Summit plateau
  private readonly updrafts: ArenaUpdraft[] = [];
  private readonly updraftColumnsMesh: THREE.InstancedMesh;
  private readonly updraftRingsMesh: THREE.InstancedMesh;
  private readonly updraftUniforms: { uTime: { value: number }; uNightFactor: { value: number } };

  // Articulated Boss Construct (hidden when inactive)
  private readonly bossRoot = new THREE.Group();
  private readonly bodyMesh: THREE.Mesh;
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly coreMesh: THREE.Mesh;
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly outerRingMesh: THREE.Mesh;
  private readonly innerRingMesh: THREE.Mesh;
  private readonly leftArmMesh: THREE.Mesh;
  private readonly rightArmMesh: THREE.Mesh;
  private readonly shieldBubbleMesh: THREE.Mesh;
  private readonly shieldBubbleMat: THREE.MeshBasicMaterial;

  // Phase 2: 2 Floating Storm Shield Crystals + Energy Tethers
  private readonly crystals: ShieldCrystal[] = [
    { alive: false, hp: 50, angle: 0, radius: 10.5, x: 0, y: 0, z: 0, hitFlash: 0 },
    { alive: false, hp: 50, angle: Math.PI, radius: 10.5, x: 0, y: 0, z: 0, hitFlash: 0 },
  ];
  private readonly crystalMesh: THREE.InstancedMesh;
  private readonly tetherMesh: THREE.InstancedMesh;

  // Pooled Boss Projectiles, Shockwaves, Sweeping Beam & Shatter Particles
  private readonly orbMesh: THREE.InstancedMesh;
  private readonly orbs: LightningOrb[] = [];
  private readonly shockwaveMesh: THREE.InstancedMesh;
  private readonly shockwaves: BossShockwave[] = [];
  private readonly beamTelegraphMesh: THREE.Mesh;
  private readonly beamCoreMesh: THREE.Mesh;

  private readonly particlePoints: THREE.Points;
  private readonly particlePos = new Float32Array(BOSS_PARTICLE_POOL * 3);
  private readonly particleVel = new Float32Array(BOSS_PARTICLE_POOL * 3);
  private readonly particleCol = new Float32Array(BOSS_PARTICLE_POOL * 3);
  private readonly particleLife = new Float32Array(BOSS_PARTICLE_POOL);
  private particleCursor = 0;
  private particlesActive = false;

  // HUD DOM refs
  private readonly challengeBtn: HTMLButtonElement;
  private readonly bossHudEl: HTMLElement;
  private readonly bossFillEl: HTMLElement;
  private readonly bossPhaseEl: HTMLElement;
  private lastHudHpPct = -1;
  private lastHudPhaseText = '';
  private canChallengeNow = false;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly tmpColor = new THREE.Color();
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly colCoreNormal = new THREE.Color(0x9a6bff);
  private readonly colCoreTelegraph = new THREE.Color(0xff9a38);
  private readonly colCoreVulnerable = new THREE.Color(0x5ef8ec);
  private readonly colCoreStagger = new THREE.Color(0xffe066);
  private readonly colCorePhase3 = new THREE.Color(0xff54c8);
  private readonly colWhite = new THREE.Color(0xffffff);
  private readonly colBodyBase = new THREE.Color(0xffffff);
  private readonly colBodyFlash = new THREE.Color(0xfff6e0);
  private readonly colBodyStagger = new THREE.Color(0xd8f2ff);

  constructor(scene: THREE.Object3D, particleTexture: THREE.Texture, audio: AudioManager) {
    this.audio = audio;

    this.challengeBtn = document.getElementById('btn-boss-challenge') as HTMLButtonElement;
    this.bossHudEl = document.getElementById('boss-hud')!;
    this.bossFillEl = document.getElementById('boss-hp-fill')!;
    this.bossPhaseEl = document.getElementById('boss-phase-label')!;

    this.challengeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.canChallengeNow && !this.active) {
        this.startFight();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.code !== 'KeyF') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.closest('dialog[open]') || target.tagName === 'INPUT' || target.tagName === 'BUTTON')) {
        return;
      }
      if (this.canChallengeNow && !this.active && !this.challengeBtn.hidden) {
        this.startFight();
      }
    });

    // --- 1. Build Articulated Ancient Storm Guardian Construct ---
    const d = new THREE.Object3D();
    const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 => {
      d.position.set(px, py, pz);
      d.rotation.set(rx, ry, rz);
      d.scale.set(sx, sy, sz);
      d.updateMatrix();
      return d.matrix.clone();
    };

    const torsoTopG = new THREE.CylinderGeometry(1.45, 0.95, 1.85, 6);
    const torsoLowerG = new THREE.ConeGeometry(0.95, 1.9, 6);
    const pauldronG = new THREE.BoxGeometry(1.15, 1.35, 1.15);
    const crownBaseG = new THREE.CylinderGeometry(0.82, 1.05, 0.85, 6);
    const hornG = new THREE.ConeGeometry(0.24, 1.45, 5);
    const runePlateG = new THREE.BoxGeometry(0.45, 1.4, 0.28);

    const bodyGeom = buildColoredMergedGeometry([
      { geometry: torsoTopG, matrix: bake(0, 1.15, 0), color: 0x35314a },
      { geometry: torsoLowerG, matrix: bake(0, -1.05, 0, Math.PI, 0, 0), color: 0x262238 },
      { geometry: pauldronG, matrix: bake(-1.82, 1.45, 0, 0, 0, 0.24), color: 0x4b4466 },
      { geometry: pauldronG, matrix: bake(1.82, 1.45, 0, 0, 0, -0.24), color: 0x4b4466 },
      { geometry: crownBaseG, matrix: bake(0, 2.55, 0), color: 0x524870 },
      { geometry: hornG, matrix: bake(-0.78, 3.35, 0, 0, 0, 0.26), color: 0xd9a84e },
      { geometry: hornG, matrix: bake(0.78, 3.35, 0, 0, 0, -0.26), color: 0xd9a84e },
      { geometry: hornG, matrix: bake(0, 3.65, -0.15, -0.15, 0, 0), color: 0xf4c868 },
      { geometry: runePlateG, matrix: bake(0, 1.2, 1.18), color: 0xcaa054 },
      { geometry: runePlateG, matrix: bake(0, 1.2, -1.18), color: 0xcaa054 },
    ]);
    torsoTopG.dispose();
    torsoLowerG.dispose();
    pauldronG.dispose();
    crownBaseG.dispose();
    hornG.dispose();
    runePlateG.dispose();

    this.bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.0,
      flatShading: true,
    });
    applyFresnelRim(this.bodyMat, 1.15);
    this.bodyMesh = new THREE.Mesh(bodyGeom, this.bodyMat);
    this.bodyMesh.castShadow = false;
    this.bodyMesh.receiveShadow = false;
    this.bossRoot.add(this.bodyMesh);

    // Glowing Crystal Core inside Guardian torso
    const coreGeom = new THREE.OctahedronGeometry(0.92, 0);
    coreGeom.scale(0.88, 1.38, 0.88);
    this.coreMat = new THREE.MeshBasicMaterial({
      color: 0x9a6bff,
      toneMapped: false,
    });
    this.coreMesh = new THREE.Mesh(coreGeom, this.coreMat);
    this.coreMesh.position.set(0, 0.85, 0.25);
    this.bossRoot.add(this.coreMesh);

    // 2 Counter-Rotating Orbiting Stone Rings with runic gold accents
    const ringOuterG = new THREE.TorusGeometry(2.75, 0.22, 5, 12);
    const ringStudG = new THREE.OctahedronGeometry(0.36, 0);
    const outerRingParts: ColoredPart[] = [
      { geometry: ringOuterG, matrix: bake(0, 0, 0), color: 0x4c4668 },
    ];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      outerRingParts.push({
        geometry: ringStudG,
        matrix: bake(Math.cos(a) * 2.75, Math.sin(a) * 2.75, 0, 0, 0, a),
        color: i % 2 === 0 ? 0x62f4ff : 0xe4b856,
      });
    }
    const outerRingMerged = buildColoredMergedGeometry(outerRingParts);
    ringOuterG.dispose();

    const ringInnerG = new THREE.TorusGeometry(2.05, 0.16, 5, 10);
    const innerRingParts: ColoredPart[] = [
      { geometry: ringInnerG, matrix: bake(0, 0, 0), color: 0x5c537a },
    ];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      innerRingParts.push({
        geometry: ringStudG,
        matrix: bake(Math.cos(a) * 2.05, Math.sin(a) * 2.05, 0, 0, 0, a),
        color: 0xb784ff,
      });
    }
    const innerRingMerged = buildColoredMergedGeometry(innerRingParts);
    ringInnerG.dispose();
    ringStudG.dispose();

    this.outerRingMesh = new THREE.Mesh(outerRingMerged, this.bodyMat);
    this.outerRingMesh.position.set(0, 1.0, 0);
    this.innerRingMesh = new THREE.Mesh(innerRingMerged, this.bodyMat);
    this.innerRingMesh.position.set(0, 1.0, 0);
    this.bossRoot.add(this.outerRingMesh, this.innerRingMesh);

    // 2 Articulated Floating Runic Arms / Gauntlets
    const fistG = new THREE.BoxGeometry(0.88, 1.65, 0.88);
    const knuckleG = new THREE.OctahedronGeometry(0.45, 0);
    const armMerged = buildColoredMergedGeometry([
      { geometry: fistG, matrix: bake(0, 0, 0), color: 0x3e3957 },
      { geometry: knuckleG, matrix: bake(0, -0.95, 0.2), color: 0x6ef6ff },
      { geometry: knuckleG, matrix: bake(0, 0.9, 0), color: 0xdca84c },
    ]);
    fistG.dispose();
    knuckleG.dispose();

    this.leftArmMesh = new THREE.Mesh(armMerged, this.bodyMat);
    this.leftArmMesh.position.set(-2.75, 0.75, 0.4);
    this.rightArmMesh = new THREE.Mesh(armMerged, this.bodyMat);
    this.rightArmMesh.position.set(2.75, 0.75, 0.4);
    this.bossRoot.add(this.leftArmMesh, this.rightArmMesh);

    // Translucent Phase 2 Storm Shield Bubble around Boss
    const shieldGeom = new THREE.IcosahedronGeometry(3.65, 1);
    this.shieldBubbleMat = new THREE.MeshBasicMaterial({
      color: 0x9b6eff,
      transparent: true,
      opacity: 0.24,
      wireframe: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.shieldBubbleMesh = new THREE.Mesh(shieldGeom, this.shieldBubbleMat);
    this.shieldBubbleMesh.position.set(0, 1.0, 0);
    this.shieldBubbleMesh.visible = false;
    this.bossRoot.add(this.shieldBubbleMesh);

    this.bossRoot.visible = false;
    scene.add(this.bossRoot);

    // --- 2. Build 3 Perimeter Arena Updrafts (hidden until fight starts) ---
    const updraftAngles = [0.45, 0.45 + (Math.PI * 2) / 3, 0.45 + (Math.PI * 4) / 3];
    for (let i = 0; i < UPDRAFT_COUNT; i++) {
      const a = updraftAngles[i];
      const ux = LANDMARK_X + Math.cos(a) * 12.6;
      const uz = LANDMARK_Z + Math.sin(a) * 12.6;
      const uy = getTerrainHeight(ux, uz);
      this.updrafts.push({ x: ux, y: uy, z: uz, radius: 3.85, height: 18.0 });
    }

    const colGeom = new THREE.CylinderGeometry(2.5, 3.3, 1, 12, 1, true);
    colGeom.translate(0, 0.5, 0);
    const updraftShader = createUpdraftMaterial();
    this.updraftUniforms = updraftShader.uniforms;
    this.updraftColumnsMesh = new THREE.InstancedMesh(colGeom, updraftShader.material, UPDRAFT_COUNT);
    this.updraftColumnsMesh.frustumCulled = false;
    this.updraftColumnsMesh.renderOrder = 3;
    this.updraftColumnsMesh.visible = false;
    for (let i = 0; i < UPDRAFT_COUNT; i++) {
      const u = this.updrafts[i];
      this.dummy.position.set(u.x, u.y - 0.5, u.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, u.height, 1);
      this.dummy.updateMatrix();
      this.updraftColumnsMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.updraftColumnsMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.updraftColumnsMesh);

    const ringGeom = new THREE.TorusGeometry(2.25, 0.065, 5, 18);
    ringGeom.rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const totalRings = UPDRAFT_COUNT * RINGS_PER_UPDRAFT;
    this.updraftRingsMesh = new THREE.InstancedMesh(ringGeom, ringMat, totalRings);
    this.updraftRingsMesh.frustumCulled = false;
    this.updraftRingsMesh.renderOrder = 4;
    this.updraftRingsMesh.visible = false;
    for (let i = 0; i < totalRings; i++) {
      this.updraftRingsMesh.setMatrixAt(i, this.zeroMatrix);
      this.updraftRingsMesh.setColorAt(i, this.colWhite);
    }
    this.updraftRingsMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.updraftRingsMesh);

    // --- 3. Phase 2: 2 Floating Storm Shield Crystals + Tethers ---
    const crysGeom = new THREE.OctahedronGeometry(1.15, 0);
    crysGeom.scale(0.85, 1.55, 0.85);
    const crysMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.crystalMesh = new THREE.InstancedMesh(crysGeom, crysMat, 2);
    this.crystalMesh.frustumCulled = false;
    this.crystalMesh.visible = false;
    for (let i = 0; i < 2; i++) {
      this.crystalMesh.setMatrixAt(i, this.zeroMatrix);
      this.crystalMesh.setColorAt(i, this.colCoreVulnerable);
    }
    scene.add(this.crystalMesh);

    const tetherGeom = new THREE.CylinderGeometry(0.11, 0.11, 1, 6, 1, true);
    const tetherMat = new THREE.MeshBasicMaterial({
      color: 0xa274ff,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.tetherMesh = new THREE.InstancedMesh(tetherGeom, tetherMat, 2);
    this.tetherMesh.frustumCulled = false;
    this.tetherMesh.renderOrder = 4;
    this.tetherMesh.visible = false;
    for (let i = 0; i < 2; i++) {
      this.tetherMesh.setMatrixAt(i, this.zeroMatrix);
    }
    scene.add(this.tetherMesh);

    // --- 4. Pooled Lightning Orbs & Expanding Shockwave Rings ---
    const orbGeom = new THREE.IcosahedronGeometry(0.54, 0);
    const orbMat = new THREE.MeshBasicMaterial({
      color: 0xb68aff,
      toneMapped: false,
    });
    this.orbMesh = new THREE.InstancedMesh(orbGeom, orbMat, MAX_LIGHTNING_ORBS);
    this.orbMesh.frustumCulled = false;
    this.orbMesh.visible = false;
    for (let i = 0; i < MAX_LIGHTNING_ORBS; i++) {
      this.orbs.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
      this.orbMesh.setMatrixAt(i, this.zeroMatrix);
    }
    scene.add(this.orbMesh);

    const swGeom = new THREE.RingGeometry(0.84, 1.0, 28);
    swGeom.rotateX(-Math.PI / 2);
    const swMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.shockwaveMesh = new THREE.InstancedMesh(swGeom, swMat, MAX_BOSS_SHOCKWAVES);
    this.shockwaveMesh.frustumCulled = false;
    this.shockwaveMesh.renderOrder = 5;
    this.shockwaveMesh.visible = false;
    for (let i = 0; i < MAX_BOSS_SHOCKWAVES; i++) {
      this.shockwaves.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        radius: 1,
        maxRadius: 22,
        age: 0,
        maxAge: 1.5,
        hitPlayer: false,
      });
      this.shockwaveMesh.setMatrixAt(i, this.zeroMatrix);
      this.shockwaveMesh.setColorAt(i, this.colWhite);
    }
    scene.add(this.shockwaveMesh);

    // --- 5. Phase 3 Sweeping Beam (Telegraph Line + Blazing Plasma Cylinder) ---
    const beamLen = 28;
    const telGeom = new THREE.CylinderGeometry(0.14, 0.14, beamLen, 6, 1, true);
    telGeom.rotateX(Math.PI / 2);
    telGeom.translate(0, 0, beamLen * 0.5);
    const telMat = new THREE.MeshBasicMaterial({
      color: 0xffa43b,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.beamTelegraphMesh = new THREE.Mesh(telGeom, telMat);
    this.beamTelegraphMesh.renderOrder = 5;
    this.beamTelegraphMesh.visible = false;
    scene.add(this.beamTelegraphMesh);

    const beamGeom = new THREE.CylinderGeometry(0.62, 0.92, beamLen, 8, 1, true);
    beamGeom.rotateX(Math.PI / 2);
    beamGeom.translate(0, 0, beamLen * 0.5);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xd978ff,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.beamCoreMesh = new THREE.Mesh(beamGeom, beamMat);
    this.beamCoreMesh.renderOrder = 6;
    this.beamCoreMesh.visible = false;
    scene.add(this.beamCoreMesh);

    // --- 6. Pooled Shatter & Spark Particles ---
    const pGeom = new THREE.BufferGeometry();
    for (let i = 0; i < BOSS_PARTICLE_POOL; i++) {
      this.particlePos[i * 3 + 1] = -999;
    }
    pGeom.setAttribute('position', new THREE.BufferAttribute(this.particlePos, 3));
    pGeom.setAttribute('color', new THREE.BufferAttribute(this.particleCol, 3));
    const pMat = new THREE.PointsMaterial({
      map: particleTexture,
      size: 0.55,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.particlePoints = new THREE.Points(pGeom, pMat);
    this.particlePoints.frustumCulled = false;
    this.particlePoints.renderOrder = 7;
    this.particlePoints.visible = false;
    scene.add(this.particlePoints);
  }

  public setHooks(hooks: StormBossHooks): void {
    this.hooks = hooks;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getStormSkyTarget(): number {
    return this.active ? 1.0 : 0.0;
  }

  public getSkyFlashIntensity(): number {
    return this.skyFlashIntensity;
  }

  public getBossPosition(outPos: THREE.Vector3): THREE.Vector3 {
    return outPos.copy(this.bossPos);
  }

  /**
   * Returns upward lift velocity when player is inside one of the 3 active Arena Updrafts.
   */
  public getUpdraftLift(playerPos: THREE.Vector3): number {
    if (!this.active) return 0;
    for (let i = 0; i < UPDRAFT_COUNT; i++) {
      const u = this.updrafts[i];
      if (playerPos.y < u.y - 1.2 || playerPos.y > u.y + u.height) continue;
      const dx = playerPos.x - u.x;
      const dz = playerPos.z - u.z;
      if (dx * dx + dz * dz <= u.radius * u.radius) {
        return 11.4;
      }
    }
    return 0;
  }

  /**
   * Shows the "Challenge Storm Guardian" contextual prompt when standing inside the awakened Storm Citadel Seal.
   */
  public updateSealPrompt(
    playerPos: THREE.Vector3,
    watchtowerGroundY: number,
    sealAwakened: boolean,
    bossDefeatedBefore: boolean,
    uiBlocked: boolean
  ): void {
    if (!sealAwakened || this.active || uiBlocked) {
      this.canChallengeNow = false;
      if (!this.challengeBtn.hidden) this.challengeBtn.hidden = true;
      return;
    }

    const sealX = LANDMARK_X + 2.85;
    const sealZ = LANDMARK_Z - 2.45;
    const summitY = watchtowerGroundY + 17.20;
    const dx = playerPos.x - sealX;
    const dz = playerPos.z - sealZ;
    const nearSeal =
      dx * dx + dz * dz <= 3.6 * 3.6 &&
      playerPos.y >= summitY - 1.5 &&
      playerPos.y <= summitY + 4.5;
    this.canChallengeNow = nearSeal;
    if (this.challengeBtn.hidden === nearSeal) {
      this.challengeBtn.hidden = !nearSeal;
      if (nearSeal) {
        this.challengeBtn.textContent = bossDefeatedBefore
          ? '⚡ Rematch Storm Guardian'
          : '⚡ Challenge Storm Guardian';
      }
    }
  }

  /**
   * Starts the Act IV Ancient Storm Guardian encounter!
   */
  public startFight(): void {
    if (this.active) return;
    this.audio.ensureUnlocked();

    this.active = true;
    this.phase = 1;
    this.state = 'intro';
    this.stateTimer = 1.4;
    this.fightElapsed = 0;
    this.hp = BOSS_MAX_HP;
    this.hitFlashTimer = 0;
    this.skyFlashIntensity = 0.95;
    this.stormRumbleTimer = 3.2;
    this.p3SecondShockPending = false;
    this.p3CycleStep = 0;
    this.beamHitCooldown = 0;

    // Position boss on the open south-east rim of the Watchtower plateau
    this.orbitAngle = 0.65;
    const bx = LANDMARK_X + Math.cos(this.orbitAngle) * 10.6;
    const bz = LANDMARK_Z + Math.sin(this.orbitAngle) * 10.6;
    const groundY = getTerrainHeight(bx, bz);
    this.currentHoverOffset = 5.5;
    this.targetHoverOffset = 3.2;
    this.bossPos.set(bx, groundY + this.currentHoverOffset, bz);
    this.bossYaw = Math.atan2(LANDMARK_X - bx, LANDMARK_Z - bz);

    // Clear any lingering crystals, orbs, shockwaves, beams
    this.clearCombatEffects();

    this.bossRoot.visible = true;
    this.bossRoot.position.copy(this.bossPos);
    this.updraftColumnsMesh.visible = true;
    this.updraftRingsMesh.visible = true;
    this.challengeBtn.hidden = true;
    this.canChallengeNow = false;

    this.bossHudEl.hidden = false;
    this.lastHudHpPct = -1;
    this.lastHudPhaseText = '';
    this.syncBossHud('PHASE I · TEMPEST AWAKENS');

    this.spawnParticles(this.bossPos.x, this.bossPos.y + 1.0, this.bossPos.z, 36, 0.72, 0.45, 1.0, 8.5);
    this.audio.playBossRoar(1);
    nativeBridge.hapticHeavy();
    this.hooks?.onHitStop(0, 0.34);
    this.hooks?.onFightStarted();
    this.hooks?.onToast('Ancient Storm Guardian', 'Dodge volleys, ride updrafts, and shatter the tempest!', false);
  }

  /**
   * Cleanly aborts and resets the fight (e.g., if player is defeated).
   */
  public abortFight(): void {
    if (!this.active) return;
    this.active = false;
    this.chillTimer = 0;
    this.state = 'idle';
    this.bossRoot.visible = false;
    this.updraftColumnsMesh.visible = false;
    this.updraftRingsMesh.visible = false;
    this.bossHudEl.hidden = true;
    this.clearCombatEffects();
  }

  private clearCombatEffects(): void {
    for (let i = 0; i < 2; i++) {
      this.crystals[i].alive = false;
      this.crystalMesh.setMatrixAt(i, this.zeroMatrix);
      this.tetherMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.crystalMesh.visible = false;
    this.tetherMesh.visible = false;
    this.shieldBubbleMesh.visible = false;

    for (let i = 0; i < MAX_LIGHTNING_ORBS; i++) {
      this.orbs[i].active = false;
      this.orbMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.orbMesh.visible = false;

    for (let i = 0; i < MAX_BOSS_SHOCKWAVES; i++) {
      this.shockwaves[i].active = false;
      this.shockwaveMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.shockwaveMesh.visible = false;

    this.beamTelegraphMesh.visible = false;
    this.beamCoreMesh.visible = false;
  }

  /**
   * Soft-lock helper: prioritizes floating Phase 2 Storm Shield Crystals (up to maxRange)
   * so Sun Bow, Gust Blast, and aerial Dive Attacks lock cleanly onto them, else locks onto the Guardian.
   */
  public getSoftLockTarget(
    playerPos: THREE.Vector3,
    fwdX: number,
    fwdZ: number,
    outPos: THREE.Vector3,
    maxRange = 28.0
  ): boolean {
    if (!this.active) return false;
    const effRange = Math.max(26.0, maxRange);

    // 1. Prioritize active Shield Crystals in Phase 2
    let bestCrystalIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < 2; i++) {
      const c = this.crystals[i];
      if (!c.alive) continue;
      const dx = c.x - playerPos.x;
      const dz = c.z - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > effRange) continue;
      const dot = dist > 0.1 ? (dx * fwdX + dz * fwdZ) / dist : 1;
      const score = dist * (1.25 - 0.35 * dot);
      if (score < bestScore) {
        bestScore = score;
        bestCrystalIdx = i;
      }
    }
    if (bestCrystalIdx !== -1) {
      const c = this.crystals[bestCrystalIdx];
      outPos.set(c.x, c.y, c.z);
      return true;
    }

    // 2. Otherwise lock onto the Storm Guardian's crystal core within range
    const dx = this.bossPos.x - playerPos.x;
    const dz = this.bossPos.z - playerPos.z;
    if (dx * dx + dz * dz <= effRange * effRange) {
      outPos.set(this.bossPos.x, this.bossPos.y + 0.9, this.bossPos.z);
      return true;
    }
    return false;
  }

  /**
   * Handles player's 3-hit melee combo or aerial dive-attack against Boss & Shield Crystals.
   */
  public handleMeleeSwing(
    origin: THREE.Vector3,
    facingYaw: number,
    comboStep: number,
    isDive: boolean,
    meleeMultiplier: number,
    reachBonus: number
  ): boolean {
    if (!this.active || this.state === 'intro') return false;

    const reach = (isDive ? 3.8 : comboStep === 2 ? 4.0 : 3.4) + reachBonus;
    const rawDmg = isDive ? 28 : comboStep === 2 ? 34 : comboStep === 1 ? 24 : 21;
    const baseDmg = Math.round(rawDmg * meleeMultiplier);
    const fwdX = Math.sin(facingYaw);
    const fwdZ = Math.cos(facingYaw);
    let hitAny = false;

    // Check Phase 2 Shield Crystals (aerial glide-slash / dive-attack)
    for (let i = 0; i < 2; i++) {
      const c = this.crystals[i];
      if (!c.alive) continue;
      const dx = c.x - origin.x;
      const dy = c.y - (origin.y + 1.1);
      const dz = c.z - origin.z;
      const hitR = reach + 1.35;
      if (dx * dx + dy * dy + dz * dz <= hitR * hitR) {
        this.damageCrystal(i, isDive ? 50 : Math.max(28, baseDmg));
        hitAny = true;
      }
    }

    // Check Guardian body/core
    const dx = this.bossPos.x - origin.x;
    const dz = this.bossPos.z - origin.z;
    const maxR = reach + 2.3;
    const distSq = dx * dx + dz * dz;
    if (distSq <= maxR * maxR) {
      const dy = Math.abs(origin.y + 1.0 - (this.bossPos.y + 0.9));
      if (dy <= (isDive ? 4.4 : 3.5)) {
        const dist = Math.sqrt(distSq);
        const facingOk = isDive || comboStep === 2 || dist < 1.8 || (dx * fwdX + dz * fwdZ) / dist > -0.2;
        if (facingOk) {
          this.damageBoss(baseDmg, comboStep === 2 || isDive);
          hitAny = true;
        }
      }
    }

    return hitAny;
  }

  /**
   * Handles radial dive-attack landing impact against Boss & nearby Shield Crystals.
   */
  public handleDiveLand(origin: THREE.Vector3, meleeMultiplier: number, reachBonus: number): boolean {
    if (!this.active || this.state === 'intro') return false;
    const maxR = 4.8 + reachBonus + 2.1;
    const dx = this.bossPos.x - origin.x;
    const dz = this.bossPos.z - origin.z;
    if (dx * dx + dz * dz <= maxR * maxR && Math.abs(origin.y - this.bossPos.y) < 4.5) {
      const dmg = Math.round(40 * meleeMultiplier);
      this.damageBoss(dmg, true);
      return true;
    }
    return false;
  }

  /**
   * Called by EnemyManager for every active Gust Blast projectile — shatters Shield Crystals in 1 hit
   * and deals crisp ranged damage to the Guardian!
   */
  public checkGustProjectileHit(x: number, y: number, z: number, gustMultiplier: number): boolean {
    if (!this.active || this.state === 'intro') return false;

    // 1. Check Shield Crystals first (1 Gust Blast shatters a crystal cleanly!)
    for (let i = 0; i < 2; i++) {
      const c = this.crystals[i];
      if (!c.alive) continue;
      const dx = x - c.x;
      const dy = y - c.y;
      const dz = z - c.z;
      if (dx * dx + dy * dy + dz * dz <= 2.25 * 2.25) {
        this.damageCrystal(i, 60);
        return true;
      }
    }

    // 2. Check Guardian body
    const dx = x - this.bossPos.x;
    const dy = y - (this.bossPos.y + 1.0);
    const dz = z - this.bossPos.z;
    if (dx * dx + dy * dy + dz * dz <= 2.65 * 2.65) {
      const dmg = Math.round(32 * gustMultiplier);
      this.damageBoss(dmg, false);
      return true;
    }

    return false;
  }

  /**
   * Called by EnemyManager for every active Sun Bow solar arrow — ideal for sniping
   * Phase 2 Storm Shield Crystals (1 charged shot shatters a crystal!) and Guardian core.
   */
  public checkSolarArrowHit(
    x: number,
    y: number,
    z: number,
    damage: number,
    charged: boolean
  ): boolean {
    if (!this.active || this.state === 'intro') return false;

    for (let i = 0; i < 2; i++) {
      const c = this.crystals[i];
      if (!c.alive) continue;
      const dx = x - c.x;
      const dy = y - c.y;
      const dz = z - c.z;
      const hitR = charged ? 2.55 : 2.25;
      if (dx * dx + dy * dy + dz * dz <= hitR * hitR) {
        this.damageCrystal(i, charged ? 60 : Math.max(28, damage));
        return true;
      }
    }

    const dx = x - this.bossPos.x;
    const dy = y - (this.bossPos.y + 1.0);
    const dz = z - this.bossPos.z;
    if (dx * dx + dy * dy + dz * dz <= 2.75 * 2.75) {
      this.damageBoss(damage, charged);
      return true;
    }
    return false;
  }

  /**
   * Handles Frost Staff sweeping wave against the Guardian (deals crisp frost damage; boss resists full freeze).
   */
  public handleFrostWave(
    origin: THREE.Vector3,
    facingYaw: number,
    meleeMultiplier: number
  ): boolean {
    if (!this.active || this.state === 'intro') return false;
    const dx = this.bossPos.x - origin.x;
    const dz = this.bossPos.z - origin.z;
    const distSq = dx * dx + dz * dz;
    const maxR = 8.4 + 2.2;
    if (distSq > maxR * maxR || Math.abs(origin.y - this.bossPos.y) > 5.0) return false;
    const dist = Math.max(0.1, Math.sqrt(distSq));
    const fwdX = Math.sin(facingYaw);
    const fwdZ = Math.cos(facingYaw);
    if (dist > 2.6 && (dx * fwdX + dz * fwdZ) / dist < 0.32) return false;

    const dmg = Math.round(24 * meleeMultiplier);
    this.spawnParticles(this.bossPos.x, this.bossPos.y + 1.0, this.bossPos.z, 16, 0.65, 0.96, 1.0, 6.2);
    this.damageBoss(dmg, false);
    return true;
  }

  private damageCrystal(index: number, amount: number): void {
    const c = this.crystals[index];
    if (!c.alive) return;
    c.hp -= amount;
    c.hitFlash = 0.16;
    this.spawnParticles(c.x, c.y, c.z, 18, 0.45, 0.98, 1.0, 6.2);

    if (c.hp <= 0) {
      c.alive = false;
      this.spawnParticles(c.x, c.y, c.z, 34, 0.65, 0.92, 1.0, 9.2);
      const remaining = (this.crystals[0].alive ? 1 : 0) + (this.crystals[1].alive ? 1 : 0);
      if (remaining === 0) {
        // Both crystals shattered -> Stagger Guardian crashing to ground for heavy bonus damage!
        this.state = 'staggered';
        this.stateTimer = 5.5;
        this.targetHoverOffset = 1.05;
        this.shieldBubbleMesh.visible = false;
        this.skyFlashIntensity = 0.85;
        this.audio.playBossCrystalShatter(true);
        nativeBridge.hapticHeavy();
        this.hooks?.onHitStop(0.05, 0.34);
        this.hooks?.onToast('Storm Shield Shattered!', 'Guardian Staggered — Unload Heavy Combos!', false);
      } else {
        this.audio.playBossCrystalShatter(false);
        nativeBridge.hapticMedium();
        this.hooks?.onHitStop(0.035, 0.2);
        this.hooks?.onToast('1 Storm Crystal Remaining', 'Ride an updraft or use Gust Blast!', true);
      }
    } else {
      this.audio.playHitImpact(false);
      nativeBridge.hapticLight();
      this.hooks?.onHitStop(0.025, 0.12);
    }
  }

  private damageBoss(rawAmount: number, heavy: boolean): void {
    if (!this.active || this.hp <= 0) return;

    let mult = 1.0;
    if (this.state === 'p2_shielded') {
      mult = 0.15; // Shielded by floating Storm Shield Crystals
    } else if (this.state === 'staggered') {
      mult = 1.65; // Heavy bonus damage while staggered!
    } else if (this.state === 'vulnerable') {
      mult = 1.2;
    }

    const dmg = Math.max(2, Math.round(rawAmount * mult));
    this.hp = Math.max(0, this.hp - dmg);
    this.hitFlashTimer = 0.13;

    this.spawnParticles(
      this.bossPos.x,
      this.bossPos.y + 1.0,
      this.bossPos.z,
      heavy ? 16 : 10,
      this.state === 'staggered' ? 1.0 : 0.65,
      this.state === 'staggered' ? 0.88 : 0.96,
      this.state === 'staggered' ? 0.35 : 1.0,
      heavy ? 6.8 : 5.0
    );
    this.audio.playHitImpact(heavy || this.state === 'staggered');
    if (heavy || this.state === 'staggered') {
      nativeBridge.hapticMedium();
    } else {
      nativeBridge.hapticLight();
    }
    this.hooks?.onHitStop(heavy ? 0.04 : 0.025, heavy ? 0.18 : 0.1);

    // Check Defeat
    if (this.hp <= 0) {
      this.triggerVictory();
      return;
    }

    // Phase Transitions: Phase 1 -> Phase 2 at 65% HP, Phase 2 -> Phase 3 at 30% HP
    if (this.phase === 1 && this.hp <= PHASE2_HP) {
      this.enterPhase2();
    } else if (this.phase === 2 && this.hp <= PHASE3_HP) {
      this.enterPhase3();
    }
  }

  private enterPhase2(): void {
    this.phase = 2;
    this.state = 'p2_shielded';
    this.stateTimer = 18.0;
    this.p2OrbCooldown = 2.1;
    this.targetHoverOffset = 4.9;
    this.skyFlashIntensity = 0.95;

    for (let i = 0; i < 2; i++) {
      const c = this.crystals[i];
      c.alive = true;
      c.hp = 50;
      c.angle = this.orbitAngle + i * Math.PI + 0.6;
      c.radius = 9.5;
      c.hitFlash = 0;
    }
    this.shieldBubbleMesh.visible = true;
    this.audio.playBossRoar(2);
    nativeBridge.hapticHeavy();
    this.hooks?.onHitStop(0, 0.3);
    this.hooks?.onToast('Phase II · Storm Shield Active', 'Shatter both floating crystals via Updrafts or Gust Blast!', true);
  }

  private enterPhase3(): void {
    this.phase = 3;
    this.state = 'p3_beam_telegraph';
    this.stateTimer = 1.0;
    this.p3CycleStep = 0;
    this.p3SecondShockPending = false;
    this.targetHoverOffset = 3.1;
    this.skyFlashIntensity = 1.0;

    // Clear any leftover Phase 2 crystals
    this.crystals[0].alive = false;
    this.crystals[1].alive = false;
    this.shieldBubbleMesh.visible = false;

    this.audio.playBossRoar(3);
    nativeBridge.hapticHeavy();
    this.hooks?.onHitStop(0, 0.36);
    this.hooks?.onToast('Phase III · Eye of the Maelstrom', 'Watch for the sweeping beam & double shockwaves!', false);
  }

  private triggerVictory(): void {
    const clearTime = this.fightElapsed;
    this.active = false;
    this.state = 'idle';
    this.skyFlashIntensity = 1.0;

    // Massive dramatic pooled shatter burst
    this.spawnParticles(this.bossPos.x, this.bossPos.y + 1.2, this.bossPos.z, 72, 0.78, 0.52, 1.0, 12.5);
    this.spawnParticles(this.bossPos.x, this.bossPos.y + 1.2, this.bossPos.z, 56, 1.0, 0.88, 0.42, 10.5);

    this.bossRoot.visible = false;
    this.updraftColumnsMesh.visible = false;
    this.updraftRingsMesh.visible = false;
    this.bossHudEl.hidden = true;
    this.clearCombatEffects();

    this.audio.playBossVictoryFanfare();
    nativeBridge.hapticSuccess();
    this.hooks?.onHitStop(0.06, 0.4);
    this.hooks?.onVictory(clearTime);
  }

  public update(
    playerPos: THREE.Vector3,
    dt: number,
    elapsedTime: number,
    paused: boolean
  ): void {
    // Decay sky flash & update shatter particles even after victory!
    if (this.skyFlashIntensity > 0) {
      this.skyFlashIntensity = Math.max(0, this.skyFlashIntensity - dt * 2.4);
    }
    this.updateParticles(dt);

    if (!this.active || paused) return;

    this.fightElapsed += dt;
    if (this.hitFlashTimer > 0) this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    if (this.beamHitCooldown > 0) this.beamHitCooldown = Math.max(0, this.beamHitCooldown - dt);
    if (this.chillTimer > 0) this.chillTimer = Math.max(0, this.chillTimer - dt);

    // Occasional ambient storm sky flashes (zero PointLights!)
    this.stormRumbleTimer -= dt;
    if (this.stormRumbleTimer <= 0) {
      this.stormRumbleTimer = this.phase === 3 ? 2.6 + Math.random() * 2.2 : 4.2 + Math.random() * 3.0;
      this.skyFlashIntensity = Math.max(this.skyFlashIntensity, 0.45 + Math.random() * 0.25);
    }

    // Smoothly move Guardian around Watchtower hilltop perimeter (never clipping into tower shaft!)
    const baseOrbitSpeed =
      this.state === 'vulnerable' || this.state === 'staggered'
        ? 0.08
        : this.state === 'p3_beam_sweep' || this.state === 'p3_beam_telegraph'
          ? 0.04
          : this.phase === 3
            ? 0.44
            : 0.28;
    const orbitSpeed = this.chillTimer > 0 ? baseOrbitSpeed * 0.72 : baseOrbitSpeed;
    this.orbitAngle += dt * orbitSpeed;
    const orbitR = this.state === 'vulnerable' || this.state === 'staggered' ? 10.8 : 10.2;
    const targetX = LANDMARK_X + Math.cos(this.orbitAngle) * orbitR;
    const targetZ = LANDMARK_Z + Math.sin(this.orbitAngle) * orbitR;
    const groundAtBoss = getTerrainHeight(targetX, targetZ);

    this.currentHoverOffset += (this.targetHoverOffset - this.currentHoverOffset) * (1 - Math.exp(-5.0 * dt));
    const bob =
      this.state === 'staggered'
        ? Math.sin(elapsedTime * 14) * 0.08
        : Math.sin(elapsedTime * 2.2) * 0.35;

    this.bossPos.x += (targetX - this.bossPos.x) * (1 - Math.exp(-3.6 * dt));
    this.bossPos.z += (targetZ - this.bossPos.z) * (1 - Math.exp(-3.6 * dt));
    this.bossPos.y = groundAtBoss + this.currentHoverOffset + bob;

    // Face player unless sweeping beam
    const pdx = playerPos.x - this.bossPos.x;
    const pdz = playerPos.z - this.bossPos.z;
    const desiredYaw = Math.atan2(pdx, pdz);
    if (this.state !== 'p3_beam_sweep') {
      this.bossYaw = lerpAngle(this.bossYaw, desiredYaw, 1 - Math.exp(-6.5 * dt));
    }

    // Run Boss AI State Machine
    this.updateAI(playerPos, desiredYaw, dt, elapsedTime);

    // Update pending second shockwave in Phase 3
    if (this.p3SecondShockPending) {
      this.p3SecondShockTimer -= dt;
      if (this.p3SecondShockTimer <= 0) {
        this.p3SecondShockPending = false;
        this.spawnShockwave(this.bossPos.x, getTerrainHeight(this.bossPos.x, this.bossPos.z), this.bossPos.z, 24, 1.32);
        this.skyFlashIntensity = 0.75;
        this.audio.playShockwaveSlam();
        nativeBridge.hapticHeavy();
        this.hooks?.onHitStop(0, 0.24);
      }
    }

    // Animate Boss Construct meshes
    this.updateBossVisuals(elapsedTime);

    // Animate 3 Arena Updrafts
    this.updateUpdrafts(elapsedTime);

    // Update Phase 2 Storm Shield Crystals & Tethers
    this.updateShieldCrystals(dt, elapsedTime);

    // Update Pooled Orbs & Shockwaves
    this.updateLightningOrbs(playerPos, dt);
    this.updateShockwaves(playerPos, dt);

    // Sync Boss HUD bar & phase text
    this.syncBossHud(this.getPhaseSubtitle());
  }

  private updateAI(playerPos: THREE.Vector3, yawToPlayer: number, dt: number, _elapsedTime: number): void {
    this.stateTimer -= dt;

    if (this.state === 'intro') {
      if (this.stateTimer <= 0) {
        this.state = 'p1_orb_telegraph';
        this.stateTimer = 0.65;
        this.audio.playEnemyTelegraph('ice');
      }
      return;
    }

    // --- Phase 1 Cycle: Lightning Orb Volley -> Shockwave Ring -> 3.0s Vulnerable Window ---
    if (this.state === 'p1_orb_telegraph') {
      this.targetHoverOffset = 3.4;
      if (this.stateTimer <= 0) {
        this.fireLightningVolley(playerPos, 4, 0.26, 13.8);
        this.state = 'p1_orb_fire';
        this.stateTimer = 1.15;
      }
      return;
    }

    if (this.state === 'p1_orb_fire') {
      if (this.stateTimer <= 0) {
        this.state = 'p1_shock_telegraph';
        this.stateTimer = 0.75;
        this.targetHoverOffset = 4.6;
        this.audio.playEnemyTelegraph('slam');
      }
      return;
    }

    if (this.state === 'p1_shock_telegraph') {
      if (this.stateTimer <= 0) {
        this.targetHoverOffset = 1.5;
        const gy = getTerrainHeight(this.bossPos.x, this.bossPos.z);
        this.spawnShockwave(this.bossPos.x, gy, this.bossPos.z, 22, 1.55);
        this.spawnParticles(this.bossPos.x, gy + 0.4, this.bossPos.z, 22, 0.72, 0.55, 1.0, 6.5);
        this.skyFlashIntensity = 0.7;
        this.audio.playShockwaveSlam();
        nativeBridge.hapticHeavy();
        this.hooks?.onHitStop(0, 0.24);
        this.state = 'p1_shock_fire';
        this.stateTimer = 0.95;
      }
      return;
    }

    if (this.state === 'p1_shock_fire') {
      if (this.stateTimer <= 0) {
        // 3.0s Vulnerable Window for Wind Blade combos!
        this.state = 'vulnerable';
        this.stateTimer = 3.0;
        this.targetHoverOffset = 1.35;
      }
      return;
    }

    if (this.state === 'vulnerable') {
      this.targetHoverOffset = 1.35;
      if (this.stateTimer <= 0) {
        if (this.phase === 3) {
          this.advancePhase3Attack(yawToPlayer);
        } else {
          this.state = 'p1_orb_telegraph';
          this.stateTimer = 0.65;
          this.targetHoverOffset = 3.4;
          this.audio.playEnemyTelegraph('ice');
        }
      }
      return;
    }

    // --- Phase 2: Storm Shield Crystals Active -> Stagger on shatter ---
    if (this.state === 'p2_shielded') {
      this.targetHoverOffset = 4.9;
      this.p2OrbCooldown -= dt;
      if (this.p2OrbCooldown <= 0) {
        this.p2OrbCooldown = 2.9;
        this.fireLightningVolley(playerPos, 3, 0.24, 13.0);
      }
      return;
    }

    if (this.state === 'staggered') {
      this.targetHoverOffset = 1.05;
      if (this.stateTimer <= 0) {
        if (this.hp <= PHASE3_HP) {
          this.enterPhase3();
        } else {
          // Recover with a shockwave and re-raise Storm Shield Crystals if still in Phase 2
          const gy = getTerrainHeight(this.bossPos.x, this.bossPos.z);
          this.spawnShockwave(this.bossPos.x, gy, this.bossPos.z, 20, 1.45);
          this.audio.playShockwaveSlam();
          nativeBridge.hapticMedium();
          this.hooks?.onHitStop(0, 0.24);
          this.enterPhase2();
        }
      }
      return;
    }

    // --- Phase 3: Telegraphed Sweeping Beam + Double Shockwaves + Rapid Volley -> Vulnerable ---
    if (this.state === 'p3_beam_telegraph') {
      this.targetHoverOffset = 2.3;
      if (this.stateTimer <= 0.85 && !this.beamTelegraphMesh.visible) {
        // Lock sweep starting angle 55 degrees to one side of the player
        this.beamSweepDir = this.p3CycleStep % 2 === 0 ? 1 : -1;
        this.beamStartYaw = yawToPlayer - this.beamSweepDir * 0.95;
        this.beamCurrentYaw = this.beamStartYaw;
        this.beamTelegraphMesh.visible = true;
        this.beamCoreMesh.visible = false;
        this.audio.playBossBeamCharge();
        nativeBridge.hapticLight();
      }
      if (this.beamTelegraphMesh.visible) {
        this.beamTelegraphMesh.position.set(this.bossPos.x, this.bossPos.y + 0.9, this.bossPos.z);
        this.beamTelegraphMesh.rotation.set(0, this.beamStartYaw, 0);
      }
      if (this.stateTimer <= 0) {
        this.beamTelegraphMesh.visible = false;
        this.beamCoreMesh.visible = true;
        this.beamCurrentYaw = this.beamStartYaw;
        this.state = 'p3_beam_sweep';
        this.stateTimer = 1.35;
        this.skyFlashIntensity = 0.72;
        this.audio.playBossBeamFire();
        nativeBridge.hapticHeavy();
        this.hooks?.onHitStop(0, 0.2);
      }
      return;
    }

    if (this.state === 'p3_beam_sweep') {
      const progress = clamp(1 - this.stateTimer / 1.35, 0, 1);
      const sweepSpan = 1.9; // ~110 degrees
      this.beamCurrentYaw = this.beamStartYaw + this.beamSweepDir * sweepSpan * progress;
      this.bossYaw = this.beamCurrentYaw;

      const beamY = this.bossPos.y + 0.9;
      this.beamCoreMesh.position.set(this.bossPos.x, beamY, this.bossPos.z);
      this.beamCoreMesh.rotation.set(0, this.beamCurrentYaw, 0);

      // Sweeping beam line-segment vs player hit check (avoidable via Roll i-frames, updraft glide, or distance)
      if (this.beamHitCooldown <= 0) {
        const dirX = Math.sin(this.beamCurrentYaw);
        const dirZ = Math.cos(this.beamCurrentYaw);
        const relX = playerPos.x - this.bossPos.x;
        const relZ = playerPos.z - this.bossPos.z;
        const along = relX * dirX + relZ * dirZ;
        if (along > 1.2 && along < 27.5) {
          const perp = Math.abs(relX * dirZ - relZ * dirX);
          const dy = Math.abs(playerPos.y + 1.0 - beamY);
          if (perp < 1.15 && dy < 2.2) {
            this.beamHitCooldown = 0.65;
            this.hooks?.onPlayerHit(1, this.bossPos.x, this.bossPos.z);
          }
        }
      }

      if (this.stateTimer <= 0) {
        this.beamCoreMesh.visible = false;
        this.advancePhase3Attack(yawToPlayer);
      }
      return;
    }

    if (this.state === 'p3_double_shock_telegraph') {
      this.targetHoverOffset = 4.8;
      if (this.stateTimer <= 0) {
        this.targetHoverOffset = 1.5;
        const gy = getTerrainHeight(this.bossPos.x, this.bossPos.z);
        this.spawnShockwave(this.bossPos.x, gy, this.bossPos.z, 24, 1.38);
        this.spawnParticles(this.bossPos.x, gy + 0.4, this.bossPos.z, 24, 0.98, 0.42, 0.9, 7.2);
        this.skyFlashIntensity = 0.85;
        this.audio.playShockwaveSlam();
        nativeBridge.hapticHeavy();
        this.hooks?.onHitStop(0, 0.26);

        // Queue second shockwave 0.55s later!
        this.p3SecondShockPending = true;
        this.p3SecondShockTimer = 0.55;
        this.state = 'p3_double_shock_fire';
        this.stateTimer = 1.25;
      }
      return;
    }

    if (this.state === 'p3_double_shock_fire') {
      if (this.stateTimer <= 0) {
        this.advancePhase3Attack(yawToPlayer);
      }
      return;
    }

    if (this.state === 'p3_orb_telegraph') {
      this.targetHoverOffset = 3.2;
      if (this.stateTimer <= 0) {
        this.fireLightningVolley(playerPos, 5, 0.22, 15.2);
        this.state = 'p3_orb_fire';
        this.stateTimer = 0.95;
      }
      return;
    }

    if (this.state === 'p3_orb_fire') {
      if (this.stateTimer <= 0) {
        // Brief 2.8s vulnerable landing window for Wind Blade combos
        this.state = 'vulnerable';
        this.stateTimer = 2.8;
        this.targetHoverOffset = 1.3;
      }
    }
  }

  private advancePhase3Attack(_yawToPlayer: number): void {
    this.p3CycleStep = (this.p3CycleStep + 1) % 3;
    if (this.p3CycleStep === 0) {
      this.state = 'p3_beam_telegraph';
      this.stateTimer = 0.95;
    } else if (this.p3CycleStep === 1) {
      this.state = 'p3_double_shock_telegraph';
      this.stateTimer = 0.65;
      this.audio.playEnemyTelegraph('slam');
    } else {
      this.state = 'p3_orb_telegraph';
      this.stateTimer = 0.52;
      this.audio.playEnemyTelegraph('ice');
    }
  }

  private fireLightningVolley(playerPos: THREE.Vector3, count: number, spreadRad: number, speed: number): void {
    const ox = this.bossPos.x;
    const oy = this.bossPos.y + 1.1;
    const oz = this.bossPos.z;

    const dx = playerPos.x - ox;
    const dy = playerPos.y + 1.0 - oy;
    const dz = playerPos.z - oz;
    const horizDist = Math.max(0.1, Math.hypot(dx, dz));
    const baseYaw = Math.atan2(dx, dz);
    const pitch = Math.atan2(dy, horizDist);

    const half = (count - 1) * 0.5;
    for (let k = 0; k < count; k++) {
      const slot = this.findFreeOrbSlot();
      if (slot === -1) break;
      const yaw = baseYaw + (k - half) * spreadRad;
      const cosP = Math.cos(pitch);
      const orb = this.orbs[slot];
      orb.active = true;
      orb.x = ox + Math.sin(yaw) * 1.4;
      orb.y = oy;
      orb.z = oz + Math.cos(yaw) * 1.4;
      orb.vx = Math.sin(yaw) * cosP * speed;
      orb.vy = Math.sin(pitch) * speed;
      orb.vz = Math.cos(yaw) * cosP * speed;
      orb.life = 3.2;
    }

    this.skyFlashIntensity = Math.max(this.skyFlashIntensity, 0.55);
    this.audio.playBossLightningVolley();
    nativeBridge.hapticLight();
  }

  private findFreeOrbSlot(): number {
    for (let i = 0; i < MAX_LIGHTNING_ORBS; i++) {
      if (!this.orbs[i].active) return i;
    }
    return -1;
  }

  private spawnShockwave(x: number, y: number, z: number, maxRadius: number, maxAge: number): void {
    for (let i = 0; i < MAX_BOSS_SHOCKWAVES; i++) {
      const sw = this.shockwaves[i];
      if (sw.active) continue;
      sw.active = true;
      sw.x = x;
      sw.y = y + 0.25;
      sw.z = z;
      sw.radius = 1.2;
      sw.maxRadius = maxRadius;
      sw.age = 0;
      sw.maxAge = maxAge;
      sw.hitPlayer = false;
      return;
    }
  }

  private updateBossVisuals(elapsedTime: number): void {
    this.bossRoot.position.copy(this.bossPos);
    this.bossRoot.rotation.set(
      this.state === 'staggered' ? 0.28 : 0,
      this.bossYaw,
      this.state === 'staggered' ? Math.sin(elapsedTime * 11) * 0.14 : 0
    );

    const isTelegraph =
      this.state === 'p1_orb_telegraph' ||
      this.state === 'p1_shock_telegraph' ||
      this.state === 'p3_beam_telegraph' ||
      this.state === 'p3_double_shock_telegraph' ||
      this.state === 'p3_orb_telegraph';

    // Core color & pulse
    if (this.hitFlashTimer > 0) {
      this.coreMat.color.copy(this.colWhite);
      this.bodyMat.color.copy(this.colBodyFlash);
    } else if (this.state === 'staggered') {
      this.coreMat.color.copy(this.colCoreStagger);
      this.bodyMat.color.copy(this.colBodyStagger);
    } else if (this.state === 'vulnerable') {
      this.coreMat.color.copy(this.colCoreVulnerable);
      this.bodyMat.color.copy(this.colBodyBase);
    } else if (isTelegraph) {
      this.coreMat.color.copy(this.colCoreTelegraph);
      this.bodyMat.color.copy(this.colBodyBase);
    } else if (this.phase === 3) {
      this.coreMat.color.copy(this.colCorePhase3);
      this.bodyMat.color.copy(this.colBodyBase);
    } else {
      this.coreMat.color.copy(this.colCoreNormal);
      this.bodyMat.color.copy(this.colBodyBase);
    }

    const corePulse = 1 + Math.sin(elapsedTime * (isTelegraph ? 16 : 5)) * 0.12;
    this.coreMesh.scale.setScalar(corePulse);
    this.coreMesh.rotation.y = elapsedTime * 1.9;

    // Counter-rotating orbiting stone rings
    const ringSpin = this.state === 'staggered' ? 0.35 : this.phase === 3 ? 2.6 : 1.45;
    this.outerRingMesh.rotation.set(0.42, elapsedTime * ringSpin, Math.sin(elapsedTime * 0.9) * 0.25);
    this.innerRingMesh.rotation.set(-0.55, -elapsedTime * ringSpin * 1.45, Math.cos(elapsedTime * 1.1) * 0.3);

    // Articulated floating runic gauntlets
    const armLift = isTelegraph ? 1.35 : this.state === 'staggered' ? -0.95 : Math.sin(elapsedTime * 3.1) * 0.28;
    const armSpread = this.state === 'p3_beam_sweep' ? 3.55 : 2.75;
    this.leftArmMesh.position.set(-armSpread, 0.8 + armLift, 0.45);
    this.rightArmMesh.position.set(armSpread, 0.8 + armLift, 0.45);
    this.leftArmMesh.rotation.set(isTelegraph ? -0.45 : 0.1, 0, isTelegraph ? 0.3 : 0.08);
    this.rightArmMesh.rotation.set(isTelegraph ? -0.45 : 0.1, 0, isTelegraph ? -0.3 : -0.08);

    if (this.shieldBubbleMesh.visible) {
      this.shieldBubbleMesh.rotation.y = elapsedTime * 0.85;
      this.shieldBubbleMesh.rotation.x = Math.sin(elapsedTime * 0.6) * 0.2;
      this.shieldBubbleMat.opacity = 0.2 + Math.sin(elapsedTime * 5.2) * 0.06;
    }
  }

  private updateUpdrafts(elapsedTime: number): void {
    this.updraftUniforms.uTime.value = elapsedTime;
    this.updraftUniforms.uNightFactor.value = 0.72;

    for (let i = 0; i < UPDRAFT_COUNT; i++) {
      const u = this.updrafts[i];
      for (let r = 0; r < RINGS_PER_UPDRAFT; r++) {
        const idx = i * RINGS_PER_UPDRAFT + r;
        const phase = ((elapsedTime * 0.46 + r / RINGS_PER_UPDRAFT + i * 0.23) % 1 + 1) % 1;
        const yPos = u.y + phase * u.height;
        const radiusScale = 1.2 - phase * 0.32;
        const spin = elapsedTime * 3.2 + r * 2.1 + phase * 6.283;

        this.dummy.position.set(u.x + Math.cos(spin) * 0.2, yPos, u.z + Math.sin(spin) * 0.2);
        this.dummy.rotation.set(Math.sin(spin) * 0.12, spin, Math.cos(spin) * 0.12);
        this.dummy.scale.set(radiusScale, 1, radiusScale);
        this.dummy.updateMatrix();
        this.updraftRingsMesh.setMatrixAt(idx, this.dummy.matrix);

        const fade = Math.sin(phase * Math.PI);
        const lum = fade * fade * 0.92;
        this.tmpColor.setRGB(0.55 * lum, 0.92 * lum, 1.0 * lum);
        this.updraftRingsMesh.setColorAt(idx, this.tmpColor);
      }
    }
    this.updraftRingsMesh.instanceMatrix.needsUpdate = true;
    if (this.updraftRingsMesh.instanceColor) this.updraftRingsMesh.instanceColor.needsUpdate = true;
  }

  private updateShieldCrystals(dt: number, elapsedTime: number): void {
    let anyAlive = false;
    for (let i = 0; i < 2; i++) {
      const c = this.crystals[i];
      if (!c.alive) {
        this.crystalMesh.setMatrixAt(i, this.zeroMatrix);
        this.tetherMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      anyAlive = true;
      if (c.hitFlash > 0) c.hitFlash = Math.max(0, c.hitFlash - dt);
      c.angle += dt * 0.42;

      // Orbit around Watchtower plateau at comfortable updraft/Gust Blast height!
      c.x = LANDMARK_X + Math.cos(c.angle) * 11.4;
      c.z = LANDMARK_Z + Math.sin(c.angle) * 11.4;
      const gy = getTerrainHeight(c.x, c.z);
      c.y = gy + 6.4 + Math.sin(elapsedTime * 2.5 + i * 2.2) * 0.65;

      this.dummy.position.set(c.x, c.y, c.z);
      this.dummy.rotation.set(0.2 * Math.sin(elapsedTime * 2 + i), elapsedTime * 2.4 + i, 0);
      const sc = c.hitFlash > 0 ? 1.24 : 1.0 + Math.sin(elapsedTime * 5 + i) * 0.08;
      this.dummy.scale.setScalar(sc);
      this.dummy.updateMatrix();
      this.crystalMesh.setMatrixAt(i, this.dummy.matrix);

      this.tmpColor.setHex(c.hitFlash > 0 ? 0xffffff : 0x62f8ff);
      this.crystalMesh.setColorAt(i, this.tmpColor);

      // Tether beam from Crystal to Boss Core
      this.tmpVecA.set(c.x, c.y, c.z);
      this.tmpVecB.set(this.bossPos.x, this.bossPos.y + 1.0, this.bossPos.z);
      const dist = this.tmpVecA.distanceTo(this.tmpVecB);
      this.dummy.position.copy(this.tmpVecA).add(this.tmpVecB).multiplyScalar(0.5);
      this.tmpVecB.sub(this.tmpVecA).normalize();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpVecB);
      this.dummy.quaternion.copy(this.tmpQuat);
      this.dummy.scale.set(1, dist, 1);
      this.dummy.updateMatrix();
      this.tetherMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.crystalMesh.visible = anyAlive;
    this.tetherMesh.visible = anyAlive;
    if (anyAlive) {
      this.crystalMesh.instanceMatrix.needsUpdate = true;
      if (this.crystalMesh.instanceColor) this.crystalMesh.instanceColor.needsUpdate = true;
      this.tetherMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private updateLightningOrbs(playerPos: THREE.Vector3, dt: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_LIGHTNING_ORBS; i++) {
      const o = this.orbs[i];
      if (!o.active) {
        this.orbMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      o.life -= dt;
      if (o.life <= 0) {
        o.active = false;
        this.orbMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      o.x += o.vx * dt;
      o.y += o.vy * dt;
      o.z += o.vz * dt;

      const gy = getTerrainHeight(o.x, o.z);
      if (o.y <= gy + 0.15) {
        o.active = false;
        this.spawnParticles(o.x, gy + 0.25, o.z, 8, 0.72, 0.56, 1.0, 4.2);
        this.orbMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      // Hit player check (dodgeable with Roll i-frames!)
      const dx = o.x - playerPos.x;
      const dy = o.y - (playerPos.y + 1.05);
      const dz = o.z - playerPos.z;
      if (dx * dx + dy * dy + dz * dz <= 1.05 * 1.05) {
        o.active = false;
        this.spawnParticles(o.x, o.y, o.z, 12, 0.78, 0.52, 1.0, 4.8);
        this.hooks?.onPlayerHit(1, o.x - o.vx * 0.15, o.z - o.vz * 0.15);
        this.orbMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      anyActive = true;
      this.dummy.position.set(o.x, o.y, o.z);
      this.dummy.rotation.set(o.life * 7, o.life * 11, 0);
      this.dummy.scale.setScalar(1.0);
      this.dummy.updateMatrix();
      this.orbMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.orbMesh.visible = anyActive;
    if (anyActive) {
      this.orbMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private updateShockwaves(playerPos: THREE.Vector3, dt: number): void {
    let anyActive = false;
    for (let i = 0; i < MAX_BOSS_SHOCKWAVES; i++) {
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

      sw.radius = 1.2 + t * (sw.maxRadius - 1.2);

      // Jump or glide over the shockwave (> 0.95m above terrain clears it cleanly!)
      if (!sw.hitPlayer) {
        const dx = playerPos.x - sw.x;
        const dz = playerPos.z - sw.z;
        const dist = Math.hypot(dx, dz);
        const groundAtPlayer = getTerrainHeight(playerPos.x, playerPos.z);
        const clearance = playerPos.y - groundAtPlayer;
        if (Math.abs(dist - sw.radius) < 0.95 && clearance < 0.95) {
          sw.hitPlayer = true;
          this.hooks?.onPlayerHit(1, sw.x, sw.z);
        }
      }

      anyActive = true;
      // Place ring slightly above hillside terrain for crisp readability
      this.dummy.position.set(sw.x, sw.y, sw.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(sw.radius, 1, sw.radius);
      this.dummy.updateMatrix();
      this.shockwaveMesh.setMatrixAt(i, this.dummy.matrix);

      const fade = (1 - t) * (1 - t);
      if (this.phase === 3) {
        this.tmpColor.setRGB(1.0 * fade, 0.38 * fade, 0.92 * fade);
      } else {
        this.tmpColor.setRGB(0.72 * fade, 0.56 * fade, 1.0 * fade);
      }
      this.shockwaveMesh.setColorAt(i, this.tmpColor);
    }

    this.shockwaveMesh.visible = anyActive;
    if (anyActive) {
      this.shockwaveMesh.instanceMatrix.needsUpdate = true;
      if (this.shockwaveMesh.instanceColor) this.shockwaveMesh.instanceColor.needsUpdate = true;
    }
  }

  private getPhaseSubtitle(): string {
    if (this.state === 'staggered') return 'STAGGERED · HEAVY BONUS DAMAGE!';
    if (this.state === 'vulnerable') return 'VULNERABLE · STRIKE NOW!';
    if (this.state === 'p2_shielded') {
      const left = (this.crystals[0].alive ? 1 : 0) + (this.crystals[1].alive ? 1 : 0);
      return `PHASE II · SHATTER STORM CRYSTALS (${left} LEFT)`;
    }
    if (this.phase === 3) return 'PHASE III · EYE OF THE MAELSTROM';
    return 'PHASE I · TEMPEST AWAKENS';
  }

  private syncBossHud(phaseText: string): void {
    const pct = Math.round((this.hp / BOSS_MAX_HP) * 1000) / 10;
    if (pct !== this.lastHudHpPct) {
      this.lastHudHpPct = pct;
      this.bossFillEl.style.width = `${pct}%`;
    }
    if (phaseText !== this.lastHudPhaseText) {
      this.lastHudPhaseText = phaseText;
      this.bossPhaseEl.textContent = phaseText;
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
    for (let i = 0; i < count; i++) {
      const idx = this.particleCursor;
      this.particleCursor = (this.particleCursor + 1) % BOSS_PARTICLE_POOL;
      const p3 = idx * 3;
      const theta = Math.random() * Math.PI * 2;
      const up = 0.2 + Math.random() * 0.9;
      const spd = speed * (0.45 + Math.random() * 0.75);

      this.particlePos[p3] = x + (Math.random() - 0.5) * 0.8;
      this.particlePos[p3 + 1] = y + (Math.random() - 0.5) * 0.8;
      this.particlePos[p3 + 2] = z + (Math.random() - 0.5) * 0.8;
      this.particleVel[p3] = Math.cos(theta) * spd;
      this.particleVel[p3 + 1] = up * spd;
      this.particleVel[p3 + 2] = Math.sin(theta) * spd;
      this.particleCol[p3] = r;
      this.particleCol[p3 + 1] = g;
      this.particleCol[p3 + 2] = b;
      this.particleLife[idx] = 0.55 + Math.random() * 0.55;
    }
    this.particlesActive = true;
    this.particlePoints.visible = true;
  }

  private updateParticles(dt: number): void {
    if (!this.particlesActive) return;
    let anyAlive = false;
    const posAttr = this.particlePoints.geometry.attributes.position as THREE.BufferAttribute;
    const colAttr = this.particlePoints.geometry.attributes.color as THREE.BufferAttribute;

    for (let i = 0; i < BOSS_PARTICLE_POOL; i++) {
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
      this.particleVel[p3 + 1] -= 7.8 * dt;
      const dim = 1 - Math.min(0.24, dt * 1.15);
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

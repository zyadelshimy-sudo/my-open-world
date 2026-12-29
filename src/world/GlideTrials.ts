import * as THREE from 'three';
import { freezeStaticObject } from '../core/GeometryMerge';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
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

const TRIAL_STORAGE_KEY = 'windcrest_glide_trials_v1';

export type GlideTrialId = 'watchtower_plunge' | 'canyon_run' | 'frostpeak_descent';
export type TrialMedal = 'none' | 'bronze' | 'silver' | 'gold';

export interface GlideTrialRecord {
  bestTime: number | null;
  medal: TrialMedal;
  claimedBronze: boolean;
  claimedSilver: boolean;
  claimedGold: boolean;
}

export interface GlideTrialSummary {
  id: GlideTrialId;
  name: string;
  route: string;
  medal: TrialMedal;
  bestTime: number | null;
  goldTime: number;
  silverTime: number;
  bronzeTime: number;
  ringCount: number;
}

interface RingDef {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface TrialCourse {
  id: GlideTrialId;
  name: string;
  route: string;
  gateX: number;
  gateY: number;
  gateZ: number;
  launchYaw: number;
  launchYOffset: number;
  goldTime: number;
  silverTime: number;
  bronzeTime: number;
  rings: RingDef[];
}

export interface GlideTrialHooks {
  onStartLaunch: (x: number, y: number, z: number, yaw: number) => void;
  onRingPass: (staminaRefill: number, boostDuration: number, boostSpeed: number, upwardLift: number) => void;
  onEssenceReward: (amount: number) => void;
  onToast: (title: string, subtitle: string, isFrost?: boolean) => void;
  onRecordsChanged?: () => void;
}

const MEDAL_REWARDS = {
  bronze: 25,
  silver: 40,
  gold: 60,
} as const;

const GATE_CULL_DIST_SQ = 52 * 52;
const RING_PASS_RADIUS = 4.35;
const RING_PARTICLE_POOL = 48;
const MAX_RINGS_PER_COURSE = 10;

function makeDefaultRecord(): GlideTrialRecord {
  return {
    bestTime: null,
    medal: 'none',
    claimedBronze: false,
    claimedSilver: false,
    claimedGold: false,
  };
}

function buildCourseRings(
  gateX: number,
  gateZ: number,
  waypoints: ReadonlyArray<readonly [number, number, number]>
): RingDef[] {
  const rings: RingDef[] = [];
  for (let i = 0; i < waypoints.length; i++) {
    const [wx, wyPlan, wz] = waypoints[i];
    const groundY = Math.max(getTerrainHeight(wx, wz), WATER_LEVEL);
    const y = Math.max(wyPlan, groundY + 4.4);
    const prevX = i === 0 ? gateX : waypoints[i - 1][0];
    const prevZ = i === 0 ? gateZ : waypoints[i - 1][2];
    const yaw = Math.atan2(wx - prevX, wz - prevZ);
    rings.push({ x: wx, y, z: wz, yaw });
  }
  return rings;
}

/**
 * Three replayable timed Aerial Sky-Ring Glide Trials across Windcrest:
 * 1. Watchtower Plunge (Watchtower Summit -> Emerald Coast Bay)
 * 2. Canyon Run (Sunstone Arch -> Desert Canyon Floor)
 * 3. Frostpeak Descent (Frostpeak Summit -> Emerald Valley)
 *
 * Strictly zero extra PointLights, zero per-frame allocations, 2 InstancedMeshes for
 * all 3 Trial Gates + 2 InstancedMeshes for active Sky-Rings (0 draw calls when inactive).
 */
export class GlideTrials {
  private readonly audio: AudioManager;
  private hooks: GlideTrialHooks | null = null;
  private readonly courses: TrialCourse[];
  private readonly records: Record<GlideTrialId, GlideTrialRecord>;

  // Gate meshes (all 3 launch gates in 2 InstancedMesh draw calls)
  private readonly gateArchMesh: THREE.InstancedMesh;
  private readonly gatePortalMesh: THREE.InstancedMesh;

  // Pooled Sky-Rings (2 InstancedMesh draw calls ONLY while a trial is active)
  private readonly ringOuterMesh: THREE.InstancedMesh;
  private readonly ringHaloMesh: THREE.InstancedMesh;

  // Pooled golden-cyan sparkle burst when passing through a ring
  private readonly particlePoints: THREE.Points;
  private readonly particlePos = new Float32Array(RING_PARTICLE_POOL * 3);
  private readonly particleVel = new Float32Array(RING_PARTICLE_POOL * 3);
  private readonly particleCol = new Float32Array(RING_PARTICLE_POOL * 3);
  private readonly particleLife = new Float32Array(RING_PARTICLE_POOL);
  private particleCursor = 0;
  private particlesActive = false;

  // Active trial state
  private activeCourse: TrialCourse | null = null;
  private nextRingIdx = 0;
  private trialTimer = 0;
  private groundedGraceTimer = 0;
  private nearbyCourse: TrialCourse | null = null;
  private lastNearbyId: GlideTrialId | null = null;

  // DOM refs
  private readonly startBtn: HTMLButtonElement;
  private readonly trialHudEl: HTMLElement;
  private readonly trialNameEl: HTMLElement;
  private readonly trialTimerEl: HTMLElement;
  private readonly trialRingsEl: HTMLElement;
  private readonly trialCancelBtn: HTMLButtonElement;
  private hudThrottle = 0;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly colGold = new THREE.Color(0xffdf5c);
  private readonly colCyan = new THREE.Color(0x5ef8ff);
  private readonly colHaloActive = new THREE.Color(0xfff1a6);
  private readonly colHaloNext = new THREE.Color(0x64f0ff);

  constructor(scene: THREE.Object3D, particleTexture: THREE.Texture, audio: AudioManager) {
    this.audio = audio;
    this.records = {
      watchtower_plunge: makeDefaultRecord(),
      canyon_run: makeDefaultRecord(),
      frostpeak_descent: makeDefaultRecord(),
    };
    this.loadRecords();

    // --- Define 3 Scenic Courses with Terrain-Verified Elevations ---
    // 1. Watchtower Plunge: Watchtower Summit Balcony SW launch rim -> Emerald Coast Bay
    const wtGateX = LANDMARK_X - 3.35;
    const wtGateZ = LANDMARK_Z + 3.35;
    const wtGateY = getTerrainHeight(LANDMARK_X, LANDMARK_Z) + 17.20;
    const wtRings = buildCourseRings(wtGateX, wtGateZ, [
      [19.0, 27.5, -47.0],
      [11.0, 22.8, -30.5],
      [2.0, 18.2, -14.5],
      [-8.5, 14.2, 2.5],
      [-20.0, 11.2, 19.5],
      [-31.5, 8.8, 36.5],
      [-43.0, 6.8, 52.5],
      [-55.0, 5.4, 68.0],
    ]);

    // 2. Canyon Run: Sunstone Arch Mesa -> Western Desert Canyon Floor
    const sunGateX = SUNSTONE_X - 11.0;
    const sunGateZ = SUNSTONE_Z - 4.0;
    const sunGateY = getTerrainHeight(sunGateX, sunGateZ);
    const sunRings = buildCourseRings(sunGateX, sunGateZ, [
      [116.0, 30.0, 138.0],
      [96.0, 29.0, 130.0],
      [76.0, 25.5, 121.0],
      [56.0, 21.0, 110.0],
      [38.0, 16.5, 98.0],
      [22.0, 13.0, 86.0],
      [8.0, 10.5, 72.0],
      [-6.0, 8.5, 58.0],
    ]);

    // 3. Frostpeak Descent: Frostpeak Summit Overlook -> Emerald Valley
    const fpGateX = FROSTPEAK_X + 10.0;
    const fpGateZ = FROSTPEAK_Z + 11.0;
    const fpGateY = getTerrainHeight(fpGateX, fpGateZ);
    const fpRings = buildCourseRings(fpGateX, fpGateZ, [
      [-94.0, 41.5, -162.0],
      [-86.0, 37.5, -142.0],
      [-76.0, 32.0, -122.0],
      [-65.0, 26.0, -104.0],
      [-54.0, 20.5, -86.0],
      [-43.0, 15.5, -68.0],
      [-32.0, 11.5, -50.0],
      [-20.0, 8.5, -32.0],
      [-8.0, 6.5, -14.0],
    ]);

    this.courses = [
      {
        id: 'watchtower_plunge',
        name: 'Watchtower Plunge',
        route: 'Watchtower Summit → Emerald Coast Bay',
        gateX: wtGateX,
        gateY: wtGateY,
        gateZ: wtGateZ,
        launchYaw: Math.atan2(wtRings[0].x - wtGateX, wtRings[0].z - wtGateZ),
        launchYOffset: 2.2,
        goldTime: 13.5,
        silverTime: 18.0,
        bronzeTime: 25.0,
        rings: wtRings,
      },
      {
        id: 'canyon_run',
        name: 'Canyon Run',
        route: 'Sunstone Arch → Desert Canyon Floor',
        gateX: sunGateX,
        gateY: sunGateY,
        gateZ: sunGateZ,
        launchYaw: Math.atan2(sunRings[0].x - sunGateX, sunRings[0].z - sunGateZ),
        launchYOffset: 15.0,
        goldTime: 14.5,
        silverTime: 19.5,
        bronzeTime: 27.0,
        rings: sunRings,
      },
      {
        id: 'frostpeak_descent',
        name: 'Frostpeak Descent',
        route: 'Frostpeak Summit → Emerald Valley',
        gateX: fpGateX,
        gateY: fpGateY,
        gateZ: fpGateZ,
        launchYaw: Math.atan2(fpRings[0].x - fpGateX, fpRings[0].z - fpGateZ),
        launchYOffset: 10.5,
        goldTime: 16.0,
        silverTime: 21.5,
        bronzeTime: 30.0,
        rings: fpRings,
      },
    ];

    // --- Build Glowing Cyan-Gold Trial Gates (2 InstancedMesh draw calls) ---
    const gateArchG = new THREE.TorusGeometry(2.15, 0.22, 6, 18, Math.PI);
    gateArchG.translate(0, 1.8, 0);
    const gateArchMat = new THREE.MeshStandardMaterial({
      color: 0xf4cc68,
      emissive: 0xd49a28,
      emissiveIntensity: 0.72,
      roughness: 0.35,
      metalness: 1.0,
      flatShading: true,
    });
    this.gateArchMesh = new THREE.InstancedMesh(gateArchG, gateArchMat, this.courses.length);
    this.gateArchMesh.frustumCulled = false;
    this.gateArchMesh.castShadow = false;
    this.gateArchMesh.receiveShadow = false;

    const portalG = new THREE.RingGeometry(1.45, 2.05, 20, 1, 0, Math.PI);
    portalG.translate(0, 1.8, 0);
    const portalMat = new THREE.MeshBasicMaterial({
      color: 0x5ef8ff,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.gatePortalMesh = new THREE.InstancedMesh(portalG, portalMat, this.courses.length);
    this.gatePortalMesh.frustumCulled = false;
    this.gatePortalMesh.renderOrder = 4;

    for (let i = 0; i < this.courses.length; i++) {
      const c = this.courses[i];
      const isWatchtowerSummit = c.id === 'watchtower_plunge';
      const gateScale = isWatchtowerSummit ? 0.78 : 1.0;
      const ySink = isWatchtowerSummit ? 0.0 : -0.25;
      this.dummy.position.set(c.gateX, c.gateY + ySink, c.gateZ);
      this.dummy.rotation.set(0, c.launchYaw, 0);
      this.dummy.scale.setScalar(gateScale);
      this.dummy.updateMatrix();
      this.gateArchMesh.setMatrixAt(i, this.dummy.matrix);
      this.gatePortalMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.gateArchMesh.instanceMatrix.needsUpdate = true;
    this.gatePortalMesh.instanceMatrix.needsUpdate = true;
    freezeStaticObject(this.gateArchMesh);
    freezeStaticObject(this.gatePortalMesh);
    scene.add(this.gateArchMesh, this.gatePortalMesh);

    // --- Build Pooled Sky-Rings (2 InstancedMesh draw calls, hidden when no trial active) ---
    const outerG = new THREE.TorusGeometry(3.45, 0.22, 6, 22);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.ringOuterMesh = new THREE.InstancedMesh(outerG, outerMat, MAX_RINGS_PER_COURSE);
    this.ringOuterMesh.frustumCulled = false;
    this.ringOuterMesh.visible = false;

    const haloG = new THREE.RingGeometry(2.6, 3.35, 22);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.ringHaloMesh = new THREE.InstancedMesh(haloG, haloMat, MAX_RINGS_PER_COURSE);
    this.ringHaloMesh.frustumCulled = false;
    this.ringHaloMesh.renderOrder = 4;
    this.ringHaloMesh.visible = false;

    for (let i = 0; i < MAX_RINGS_PER_COURSE; i++) {
      this.ringOuterMesh.setMatrixAt(i, this.zeroMatrix);
      this.ringOuterMesh.setColorAt(i, this.colCyan);
      this.ringHaloMesh.setMatrixAt(i, this.zeroMatrix);
      this.ringHaloMesh.setColorAt(i, this.colHaloNext);
    }
    scene.add(this.ringOuterMesh, this.ringHaloMesh);

    // --- Pooled Ring Pass Sparkles ---
    const pGeom = new THREE.BufferGeometry();
    for (let i = 0; i < RING_PARTICLE_POOL; i++) {
      this.particlePos[i * 3 + 1] = -999;
    }
    pGeom.setAttribute('position', new THREE.BufferAttribute(this.particlePos, 3));
    pGeom.setAttribute('color', new THREE.BufferAttribute(this.particleCol, 3));
    const pMat = new THREE.PointsMaterial({
      map: particleTexture,
      size: 0.48,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.particlePoints = new THREE.Points(pGeom, pMat);
    this.particlePoints.frustumCulled = false;
    this.particlePoints.renderOrder = 6;
    this.particlePoints.visible = false;
    scene.add(this.particlePoints);

    // --- Wire DOM Elements ---
    this.startBtn = document.getElementById('btn-start-trial') as HTMLButtonElement;
    this.trialHudEl = document.getElementById('trial-hud')!;
    this.trialNameEl = document.getElementById('trial-hud-name')!;
    this.trialTimerEl = document.getElementById('trial-hud-timer')!;
    this.trialRingsEl = document.getElementById('trial-hud-rings')!;
    this.trialCancelBtn = document.getElementById('trial-hud-cancel') as HTMLButtonElement;

    this.startBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.nearbyCourse && !this.activeCourse) {
        this.startTrial(this.nearbyCourse);
      }
    });

    this.trialCancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cancelTrial('Trial Cancelled');
    });

    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.code !== 'KeyF') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.closest('dialog[open]') || target.tagName === 'INPUT' || target.tagName === 'BUTTON')) {
        return;
      }
      if (this.nearbyCourse && !this.activeCourse && !this.startBtn.hidden) {
        this.startTrial(this.nearbyCourse);
      }
    });
  }

  public setHooks(hooks: GlideTrialHooks): void {
    this.hooks = hooks;
  }

  public isActive(): boolean {
    return this.activeCourse !== null;
  }

  public getClearZones(): Array<{ x: number; z: number; radius: number }> {
    return this.courses.map((c) => ({ x: c.gateX, z: c.gateZ, radius: 5.2 }));
  }

  public getGatePosition(id: GlideTrialId, outPos: THREE.Vector3): boolean {
    const c = this.courses.find((course) => course.id === id);
    if (!c) return false;
    outPos.set(c.gateX, c.gateY + 2.0, c.gateZ);
    return true;
  }

  public getActiveRingTarget(outPos: THREE.Vector3): { label: string; color: string } | null {
    if (!this.activeCourse) return null;
    const ring = this.activeCourse.rings[this.nextRingIdx];
    if (!ring) return null;
    outPos.set(ring.x, ring.y, ring.z);
    return {
      label: `Ring ${this.nextRingIdx + 1}/${this.activeCourse.rings.length}`,
      color: '#ffdf5c',
    };
  }

  public getCourseSummaries(): GlideTrialSummary[] {
    return this.courses.map((c) => {
      const rec = this.records[c.id];
      return {
        id: c.id,
        name: c.name,
        route: c.route,
        medal: rec.medal,
        bestTime: rec.bestTime,
        goldTime: c.goldTime,
        silverTime: c.silverTime,
        bronzeTime: c.bronzeTime,
        ringCount: c.rings.length,
      };
    });
  }

  private startTrial(course: TrialCourse): void {
    this.audio.ensureUnlocked();
    this.activeCourse = course;
    this.nextRingIdx = 0;
    this.trialTimer = 0;
    this.groundedGraceTimer = 0;
    this.hudThrottle = 0;

    this.startBtn.hidden = true;
    this.trialNameEl.textContent = course.name;
    this.trialTimerEl.textContent = '0.0s';
    this.trialRingsEl.textContent = `0 / ${course.rings.length}`;
    this.trialHudEl.hidden = false;

    this.ringOuterMesh.visible = true;
    this.ringHaloMesh.visible = true;

    this.audio.playGliderOpen();
    nativeBridge.hapticMedium();
    this.hooks?.onStartLaunch(
      course.gateX,
      course.gateY + course.launchYOffset,
      course.gateZ,
      course.launchYaw
    );
    this.hooks?.onToast(course.name, `Fly through all ${course.rings.length} Sky-Rings! Gold ≤ ${course.goldTime.toFixed(0)}s`, false);
  }

  public cancelTrial(reason?: string): void {
    if (!this.activeCourse) return;
    const name = this.activeCourse.name;
    this.activeCourse = null;
    this.ringOuterMesh.visible = false;
    this.ringHaloMesh.visible = false;
    this.trialHudEl.hidden = true;
    if (reason) {
      this.hooks?.onToast(reason, `${name} · Return to the Trial Gate to retry`, false);
    }
  }

  public update(
    playerPos: THREE.Vector3,
    isGrounded: boolean,
    dt: number,
    elapsedTime: number,
    uiBlocked: boolean
  ): void {
    this.updateParticles(dt);

    // 1. 3D Distance-cull & compact Trial Gates when far away
    let visGates = 0;
    let foundNear: TrialCourse | null = null;
    for (let i = 0; i < this.courses.length; i++) {
      const c = this.courses[i];
      const dx = playerPos.x - c.gateX;
      const dy = playerPos.y - c.gateY;
      const dz = playerPos.z - c.gateZ;
      const distSq = dx * dx + dz * dz;
      const dist3DSq = distSq + dy * dy;
      if (dist3DSq <= GATE_CULL_DIST_SQ) {
        const isWatchtowerSummit = c.id === 'watchtower_plunge';
        const gateScale = isWatchtowerSummit ? 0.78 : 1.0;
        const ySink = isWatchtowerSummit ? 0.0 : -0.25;
        this.dummy.position.set(c.gateX, c.gateY + ySink, c.gateZ);
        this.dummy.rotation.set(0, c.launchYaw, 0);
        this.dummy.scale.setScalar(gateScale);
        this.dummy.updateMatrix();
        this.gateArchMesh.setMatrixAt(visGates, this.dummy.matrix);
        this.gatePortalMesh.setMatrixAt(visGates, this.dummy.matrix);
        visGates++;
      }
      const triggerR = c.id === 'watchtower_plunge' ? 3.5 : 5.2;
      const maxDy = c.id === 'watchtower_plunge' ? 2.8 : 4.5;
      if (!this.activeCourse && distSq <= triggerR * triggerR && Math.abs(dy) < maxDy) {
        foundNear = c;
      }
    }
    this.gateArchMesh.count = visGates;
    this.gatePortalMesh.count = visGates;
    this.gateArchMesh.visible = visGates > 0;
    this.gatePortalMesh.visible = visGates > 0;
    if (visGates > 0) {
      this.gateArchMesh.instanceMatrix.needsUpdate = true;
      this.gatePortalMesh.instanceMatrix.needsUpdate = true;
      (this.gatePortalMesh.material as THREE.MeshBasicMaterial).opacity =
        0.5 + Math.sin(elapsedTime * 3.4) * 0.14;
    }

    // 2. Contextual Start Glide Trial button
    this.nearbyCourse = uiBlocked ? null : foundNear;
    const showStart = this.nearbyCourse !== null && !this.activeCourse && !uiBlocked;
    if (this.startBtn.hidden === showStart) {
      this.startBtn.hidden = !showStart;
    }
    if (this.nearbyCourse && this.nearbyCourse.id !== this.lastNearbyId) {
      this.lastNearbyId = this.nearbyCourse.id;
      this.startBtn.textContent = `🪽 Start Glide Trial · ${this.nearbyCourse.name}`;
    } else if (!this.nearbyCourse) {
      this.lastNearbyId = null;
    }

    // 3. Active Sky-Ring Glide Trial update
    const course = this.activeCourse;
    if (!course || uiBlocked) return;

    this.trialTimer += dt;
    this.hudThrottle += dt;
    if (this.hudThrottle >= 0.08) {
      this.hudThrottle = 0;
      this.trialTimerEl.textContent = `${this.trialTimer.toFixed(1)}s`;
    }

    // Touching the ground for > 2.4s ends the aerial glide trial cleanly
    if (isGrounded && this.trialTimer > 1.2) {
      this.groundedGraceTimer += dt;
      if (this.groundedGraceTimer >= 2.4) {
        this.cancelTrial('Landed Early');
        return;
      }
    } else {
      this.groundedGraceTimer = 0;
    }

    // Check pass through active target ring
    const targetRing = course.rings[this.nextRingIdx];
    if (targetRing) {
      const dx = playerPos.x - targetRing.x;
      const dy = playerPos.y + 1.0 - targetRing.y;
      const dz = playerPos.z - targetRing.z;
      if (dx * dx + dy * dy + dz * dz <= RING_PASS_RADIUS * RING_PASS_RADIUS) {
        this.spawnRingParticles(targetRing.x, targetRing.y, targetRing.z);
        this.audio.playTrialRingChime(this.nextRingIdx, course.rings.length);
        nativeBridge.hapticLight();
        // Refill +25% stamina + crisp forward glide speed burst + slight glide lift!
        this.hooks?.onRingPass(0.25, 1.35, 17.5, 2.1);

        this.nextRingIdx++;
        this.trialRingsEl.textContent = `${this.nextRingIdx} / ${course.rings.length}`;

        if (this.nextRingIdx >= course.rings.length) {
          this.completeTrial(course, this.trialTimer);
          return;
        }
      }
    }

    // Render remaining rings (active ring = pulsing gold, upcoming rings = cyan guide)
    for (let i = 0; i < MAX_RINGS_PER_COURSE; i++) {
      if (i < this.nextRingIdx || i >= course.rings.length) {
        this.ringOuterMesh.setMatrixAt(i, this.zeroMatrix);
        this.ringHaloMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }
      const r = course.rings[i];
      const isCurrent = i === this.nextRingIdx;
      const pulse = isCurrent ? 1.08 + Math.sin(elapsedTime * 7.5) * 0.08 : 0.92;
      const bob = Math.sin(elapsedTime * 2.4 + i * 0.7) * 0.25;

      this.dummy.position.set(r.x, r.y + bob, r.z);
      this.dummy.rotation.set(0, r.yaw, isCurrent ? elapsedTime * 1.4 : elapsedTime * 0.5);
      this.dummy.scale.setScalar(pulse);
      this.dummy.updateMatrix();
      this.ringOuterMesh.setMatrixAt(i, this.dummy.matrix);
      this.ringOuterMesh.setColorAt(i, isCurrent ? this.colGold : this.colCyan);

      this.dummy.scale.setScalar(pulse * 0.98);
      this.dummy.updateMatrix();
      this.ringHaloMesh.setMatrixAt(i, this.dummy.matrix);
      this.ringHaloMesh.setColorAt(i, isCurrent ? this.colHaloActive : this.colHaloNext);
    }
    this.ringOuterMesh.instanceMatrix.needsUpdate = true;
    this.ringHaloMesh.instanceMatrix.needsUpdate = true;
    if (this.ringOuterMesh.instanceColor) this.ringOuterMesh.instanceColor.needsUpdate = true;
    if (this.ringHaloMesh.instanceColor) this.ringHaloMesh.instanceColor.needsUpdate = true;
  }

  private completeTrial(course: TrialCourse, clearTime: number): void {
    this.activeCourse = null;
    this.ringOuterMesh.visible = false;
    this.ringHaloMesh.visible = false;
    this.trialHudEl.hidden = true;

    const medal: 'gold' | 'silver' | 'bronze' =
      clearTime <= course.goldTime
        ? 'gold'
        : clearTime <= course.silverTime
          ? 'silver'
          : 'bronze';

    const rec = this.records[course.id];
    if (rec.bestTime === null || clearTime < rec.bestTime) {
      rec.bestTime = Math.round(clearTime * 10) / 10;
    }

    const rank: Record<TrialMedal, number> = { none: 0, bronze: 1, silver: 2, gold: 3 };
    if (rank[medal] > rank[rec.medal]) {
      rec.medal = medal;
    }

    // Award Aether Essence on first clear per medal tier (clearing Gold awards unclaimed Bronze+Silver+Gold!)
    let reward = 0;
    if (!rec.claimedBronze) {
      rec.claimedBronze = true;
      reward += MEDAL_REWARDS.bronze;
    }
    if ((medal === 'silver' || medal === 'gold') && !rec.claimedSilver) {
      rec.claimedSilver = true;
      reward += MEDAL_REWARDS.silver;
    }
    if (medal === 'gold' && !rec.claimedGold) {
      rec.claimedGold = true;
      reward += MEDAL_REWARDS.gold;
    }

    this.saveRecords();
    if (reward > 0) {
      this.hooks?.onEssenceReward(reward);
    }

    const medalEmoji = medal === 'gold' ? '🥇 GOLD' : medal === 'silver' ? '🥈 SILVER' : '🥉 BRONZE';
    const rewardStr = reward > 0 ? ` · +${reward} Aether Essence` : ' · New Record Check';
    this.audio.playTrialComplete(medal);
    nativeBridge.hapticSuccess();
    this.hooks?.onToast(
      `${course.name} · ${medalEmoji}`,
      `Clear Time: ${clearTime.toFixed(1)}s${rewardStr}`,
      course.id === 'frostpeak_descent'
    );
    this.hooks?.onRecordsChanged?.();
  }

  private spawnRingParticles(x: number, y: number, z: number): void {
    for (let i = 0; i < 16; i++) {
      const idx = this.particleCursor;
      this.particleCursor = (this.particleCursor + 1) % RING_PARTICLE_POOL;
      const p3 = idx * 3;
      const a = (i / 16) * Math.PI * 2;
      const spd = 3.5 + Math.random() * 4.2;
      this.particlePos[p3] = x + Math.cos(a) * 1.4;
      this.particlePos[p3 + 1] = y + Math.sin(a) * 1.4;
      this.particlePos[p3 + 2] = z + (Math.random() - 0.5) * 1.0;
      this.particleVel[p3] = Math.cos(a) * spd;
      this.particleVel[p3 + 1] = Math.sin(a) * spd + 1.5;
      this.particleVel[p3 + 2] = (Math.random() - 0.5) * spd;
      const isGold = i % 2 === 0;
      this.particleCol[p3] = isGold ? 1.0 : 0.42;
      this.particleCol[p3 + 1] = isGold ? 0.88 : 0.98;
      this.particleCol[p3 + 2] = isGold ? 0.36 : 1.0;
      this.particleLife[idx] = 0.45 + Math.random() * 0.35;
    }
    this.particlesActive = true;
    this.particlePoints.visible = true;
  }

  private updateParticles(dt: number): void {
    if (!this.particlesActive) return;
    let anyAlive = false;
    const posAttr = this.particlePoints.geometry.attributes.position as THREE.BufferAttribute;
    const colAttr = this.particlePoints.geometry.attributes.color as THREE.BufferAttribute;

    for (let i = 0; i < RING_PARTICLE_POOL; i++) {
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
      const dim = 1 - Math.min(0.24, dt * 1.5);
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

  private loadRecords(): void {
    try {
      const raw = localStorage.getItem(TRIAL_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<Record<GlideTrialId, Partial<GlideTrialRecord>>>;
      const ids: GlideTrialId[] = ['watchtower_plunge', 'canyon_run', 'frostpeak_descent'];
      for (const id of ids) {
        const src = parsed[id];
        if (!src) continue;
        const dst = this.records[id];
        if (typeof src.bestTime === 'number' && Number.isFinite(src.bestTime) && src.bestTime > 0) {
          dst.bestTime = src.bestTime;
        }
        if (src.medal === 'bronze' || src.medal === 'silver' || src.medal === 'gold' || src.medal === 'none') {
          dst.medal = src.medal;
        }
        if (typeof src.claimedBronze === 'boolean') dst.claimedBronze = src.claimedBronze;
        if (typeof src.claimedSilver === 'boolean') dst.claimedSilver = src.claimedSilver;
        if (typeof src.claimedGold === 'boolean') dst.claimedGold = src.claimedGold;
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveRecords(): void {
    try {
      localStorage.setItem(TRIAL_STORAGE_KEY, JSON.stringify(this.records));
    } catch {
      // Ignore storage errors
    }
  }
}

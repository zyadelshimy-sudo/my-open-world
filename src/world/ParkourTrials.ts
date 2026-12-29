import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { freezeStaticObject } from '../core/GeometryMerge';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { type ProceduralTextureSet } from '../core/ProceduralTextures';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { type ClimbHitInfo } from './ChunkManager';
import { type TrialMedal } from './GlideTrials';
import { SKY_ISLANDS } from './SkyIslands';
import {
  getTerrainHeight,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
} from './TerrainNoise';

export const PARKOUR_STORAGE_KEY = 'windcrest_parkour_trials_v1';

export type ParkourTrialId = 'watchtower_cliff_run' | 'sunstone_slingshot' | 'skybound_ascent';

export interface ParkourTrialRecord {
  bestTime: number | null;
  medal: TrialMedal;
  claimedBronze: boolean;
  claimedSilver: boolean;
  claimedGold: boolean;
}

export interface ParkourTrialSummary {
  id: ParkourTrialId;
  name: string;
  route: string;
  medal: TrialMedal;
  bestTime: number | null;
  goldTime: number;
  silverTime: number;
  bronzeTime: number;
  checkpointCount: number;
}

interface CheckpointDef {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface ParkourCourse {
  id: ParkourTrialId;
  name: string;
  route: string;
  gateX: number;
  gateY: number;
  gateZ: number;
  startYaw: number;
  goldTime: number;
  silverTime: number;
  bronzeTime: number;
  checkpoints: CheckpointDef[];
}

interface WallRunPanel {
  cx: number;
  cz: number;
  baseY: number;
  topY: number;
  halfLen: number;
  halfThick: number;
  dirX: number; // Unit tangent along wall length
  dirZ: number;
  normX: number; // Unit normal perpendicular to wall face (-dirZ, dirX)
  normZ: number;
}

interface PillarCollider {
  x: number;
  z: number;
  baseY: number;
  topY: number;
  radius: number;
}

export interface ParkourTrialHooks {
  onStartCourse: (x: number, y: number, z: number, yaw: number) => void;
  onCheckpointPass: (x: number, y: number, z: number) => void;
  onEssenceReward: (amount: number) => void;
  onToast: (title: string, subtitle: string, isFrost?: boolean) => void;
  onRecordsChanged?: () => void;
}

const PARKOUR_MEDAL_REWARDS = {
  bronze: 30,
  silver: 45,
  gold: 70,
} as const;

const GATE_CULL_DIST_SQ = 120 * 120;
const PROPS_CULL_DIST_SQ = 140 * 140;
const CHECKPOINT_RADIUS = 5.4;
const MAX_CHECKPOINTS = 8;

function makeDefaultRecord(): ParkourTrialRecord {
  return {
    bestTime: null,
    medal: 'none',
    claimedBronze: false,
    claimedSilver: false,
    claimedGold: false,
  };
}

function buildColoredMeshGeometry(
  parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: number }>
): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  const col = new THREE.Color();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position;
    const norm = g.attributes.normal;
    const count = pos.count;
    const uvs = new Float32Array(count * 2);
    const tile = 3.2;
    for (let v = 0; v < count; v++) {
      const ax = Math.abs(norm.getX(v));
      const ay = Math.abs(norm.getY(v));
      if (ay > 0.5) {
        uvs[v * 2] = pos.getX(v) / tile;
        uvs[v * 2 + 1] = pos.getZ(v) / tile;
      } else if (ax > 0.5) {
        uvs[v * 2] = pos.getZ(v) / tile;
        uvs[v * 2 + 1] = pos.getY(v) / tile;
      } else {
        uvs[v * 2] = pos.getX(v) / tile;
        uvs[v * 2 + 1] = pos.getY(v) / tile;
      }
    }
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal') g.deleteAttribute(key);
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    const colors = new Float32Array(count * 3);
    col.setHex(p.color);
    for (let v = 0; v < count; v++) {
      colors[v * 3] = col.r;
      colors[v * 3 + 1] = col.g;
      colors[v * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    prepared.push(g);
  }
  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
  if (!merged) throw new Error('Failed to merge ParkourTrials geometry');
  merged.computeBoundingSphere();
  return merged;
}

function buildGateGeometry(): THREE.BufferGeometry {
  const dummy = new THREE.Object3D();
  const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    dummy.position.set(px, py, pz);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };

  const pillarG = new THREE.CylinderGeometry(0.24, 0.34, 4.4, 6);
  const plinthG = new THREE.BoxGeometry(0.86, 0.45, 0.86);
  const chevronG = new THREE.BoxGeometry(2.15, 0.24, 0.24);
  const crystalG = new THREE.OctahedronGeometry(0.46, 0);

  const geom = buildColoredMeshGeometry([
    { geometry: plinthG, matrix: bake(-2.1, 0.22, 0), color: 0x3b5864 },
    { geometry: plinthG, matrix: bake(2.1, 0.22, 0), color: 0x3b5864 },
    { geometry: pillarG, matrix: bake(-2.1, 2.35, 0, 0, 0, -0.07), color: 0x2d4e5a },
    { geometry: pillarG, matrix: bake(2.1, 2.35, 0, 0, 0, 0.07), color: 0x2d4e5a },
    { geometry: chevronG, matrix: bake(-1.02, 4.65, 0, 0, 0, 0.34), color: 0x45f5d8 },
    { geometry: chevronG, matrix: bake(1.02, 4.65, 0, 0, 0, -0.34), color: 0x45f5d8 },
    { geometry: crystalG, matrix: bake(0, 5.22, 0, 0, 0, 0, 0.72, 1.35, 0.72), color: 0x9cffff },
  ]);

  pillarG.dispose();
  plinthG.dispose();
  chevronG.dispose();
  crystalG.dispose();
  return geom;
}

function buildCheckpointGeometry(): THREE.BufferGeometry {
  const dummy = new THREE.Object3D();
  const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    dummy.position.set(px, py, pz);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };

  const outerRingG = new THREE.TorusGeometry(3.2, 0.16, 6, 4);
  const innerRingG = new THREE.TorusGeometry(2.35, 0.08, 5, 4);
  const coreG = new THREE.OctahedronGeometry(0.45, 0);

  const geom = buildColoredMeshGeometry([
    { geometry: outerRingG, matrix: bake(0, 0, 0, 0, 0, Math.PI * 0.25), color: 0xffffff },
    { geometry: innerRingG, matrix: bake(0, 0, 0, 0, 0, Math.PI * 0.25), color: 0xd0ffff },
    { geometry: coreG, matrix: bake(0, 0, 0, 0, 0, 0, 0.7, 1.25, 0.7), color: 0xffffff },
  ]);

  outerRingG.dispose();
  innerRingG.dispose();
  coreG.dispose();
  return geom;
}

function buildCourseCheckpoints(
  startX: number,
  startZ: number,
  points: ReadonlyArray<readonly [number, number, number]>
): CheckpointDef[] {
  const out: CheckpointDef[] = [];
  for (let i = 0; i < points.length; i++) {
    const [x, y, z] = points[i];
    const prevX = i === 0 ? startX : points[i - 1][0];
    const prevZ = i === 0 ? startZ : points[i - 1][2];
    const yaw = Math.atan2(x - prevX, z - prevZ);
    out.push({ x, y, z, yaw });
  }
  return out;
}

/**
 * Three replayable timed Grapple-Parkour Trials across Windcrest (distinct from Sky-Ring Glide Trials):
 * 1. Watchtower Cliff Run (wall-runs & grapple anchors scaling the Emerald Coast cliffs)
 * 2. Sunstone Canyon Slingshot (high-speed grapple chain through sculpted desert arches)
 * 3. Skybound Spire Ascent (aerial grapple + updraft chain across the Floating Sky Islands)
 *
 * Strictly zero extra PointLights, zero per-frame allocations, 1 InstancedMesh for Start Gates,
 * 1 static merged mesh for cliff wall-run masonry panels & canyon arches, and 1 InstancedMesh for
 * active checkpoints (0 draw calls when inactive).
 */
export class ParkourTrials {
  private readonly audio: AudioManager;
  private hooks: ParkourTrialHooks | null = null;
  private readonly courses: ParkourCourse[];
  private readonly records: Record<ParkourTrialId, ParkourTrialRecord>;

  private readonly wallPanels: WallRunPanel[] = [];
  private readonly pillarColliders: PillarCollider[] = [];

  // Visual meshes (ultra-lean draw call footprint)
  private readonly gateMesh: THREE.InstancedMesh;
  private readonly coursePropsMesh: THREE.Mesh;
  private readonly checkpointMesh: THREE.InstancedMesh;

  // Active trial state
  private activeCourse: ParkourCourse | null = null;
  private nextCpIdx = 0;
  private trialTimer = 0;
  private nearbyCourse: ParkourCourse | null = null;
  private lastNearbyId: ParkourTrialId | null = null;
  private hudThrottle = 0;

  // Shared HUD + dedicated contextual Start Parkour Trial button
  private readonly startBtn: HTMLButtonElement;
  private readonly trialHudEl: HTMLElement;
  private readonly trialNameEl: HTMLElement;
  private readonly trialTimerEl: HTMLElement;
  private readonly trialRingsEl: HTMLElement;
  private readonly trialCancelBtn: HTMLButtonElement;

  // Pre-allocated scratch math objects
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly colActiveCp = new THREE.Color(0x52ffde);
  private readonly colNextCp = new THREE.Color(0x6ad4ff);
  private readonly colFinishCp = new THREE.Color(0xffe066);

  constructor(scene: THREE.Object3D, audio: AudioManager, textures: ProceduralTextureSet) {
    this.audio = audio;
    this.records = {
      watchtower_cliff_run: makeDefaultRecord(),
      sunstone_slingshot: makeDefaultRecord(),
      skybound_ascent: makeDefaultRecord(),
    };
    this.loadRecords();

    const groundLift = (x: number, z: number, h: number): number =>
      Math.max(getTerrainHeight(x, z), WATER_LEVEL) + h;
    const wtY = getTerrainHeight(LANDMARK_X, LANDMARK_Z);
    const sunY = getTerrainHeight(SUNSTONE_X, SUNSTONE_Z);
    const gale = SKY_ISLANDS[0];
    const moss = SKY_ISLANDS[1];
    const zephyr = SKY_ISLANDS[2];
    const aether = SKY_ISLANDS[3];
    const sanctuary = SKY_ISLANDS[4];
    const starspire = SKY_ISLANDS[5];

    // --- 1. Watchtower Cliff Run (Emerald Coast Cliffs -> Wall-Run Masonry -> Watchtower Summit) ---
    const wtGateX = 15.5;
    const wtGateZ = -31.0;
    const wtGateY = Math.max(getTerrainHeight(wtGateX, wtGateZ), WATER_LEVEL + 0.5);
    const wtCheckpoints = buildCourseCheckpoints(wtGateX, wtGateZ, [
      [15.2, groundLift(15.2, -39.5, 3.4), -39.5], // Mid Wall-Run Panel 1
      [14.0, groundLift(14.0, -45.0, 8.2), -45.0], // Grapple wt_cliff_1
      [11.5, groundLift(11.5, -62.0, 11.2), -62.0], // Wall-Run Panel 2 / Grapple wt_cliff_2
      [21.0, groundLift(21.0, -74.0, 12.4), -74.0], // Grapple wt_cliff_3
      [LANDMARK_X - 4.8, wtY + 19.6, LANDMARK_Z - 4.6], // Grapple wt_ledge_nw
      [LANDMARK_X - 0.5, wtY + 19.0, LANDMARK_Z - 1.2], // Watchtower Summit Finish
    ]);

    // --- 2. Sunstone Canyon Slingshot (Desert Approach -> Sculpted Sandstone Arches -> Sunstone Arch) ---
    const sunGateX = 109.0;
    const sunGateZ = 121.0;
    const sunGateY = Math.max(getTerrainHeight(sunGateX, sunGateZ), WATER_LEVEL + 0.5);
    const sunCheckpoints = buildCourseCheckpoints(sunGateX, sunGateZ, [
      [118.0, groundLift(118.0, 128.0, 11.6), 128.0], // Canyon Arch 1 / sun_arch_1
      [132.0, groundLift(132.0, 137.0, 13.6), 137.0], // sun_overhang_1
      [SUNSTONE_X, sunY + 11.8, SUNSTONE_Z], // Iconic Sunstone Arch / sun_hero_arch
      [SUNSTONE_X + 7.4, sunY + 14.2, SUNSTONE_Z - 1.8], // sun_obelisk_crown
      [166.0, groundLift(166.0, 162.0, 12.6), 162.0], // Canyon Arch 2 / sun_arch_2
      [150.0, groundLift(150.0, 178.0, 13.0), 178.0], // Canyon Arch 3 Finish / sun_arch_3
    ]);

    // --- 3. Skybound Spire Ascent (Gale Steps -> Floating Sky Island Grapple + Updraft Chain -> Starspire Crown) ---
    const skyGateX = gale.x - 4.5;
    const skyGateZ = gale.z + 3.5;
    const skyGateY = gale.topY;
    const skyCheckpoints = buildCourseCheckpoints(skyGateX, skyGateZ, [
      [moss.x + 10.2, moss.topY + 2.2, moss.z - 1.2], // sky_moss_edge
      [zephyr.x + 10.2, zephyr.topY - 0.4, zephyr.z + 8.4], // sky_zephyr_under
      [-53.0, zephyr.topY + 8.5, -118.0], // Zephyr -> Aether updraft crest
      [aether.x - 3.6, aether.topY + 5.6, aether.z + 4.4], // sky_aether_arch
      [sanctuary.x - 13.6, sanctuary.topY - 0.4, sanctuary.z - 1.2], // sky_sanctuary_under
      [sanctuary.x, sanctuary.topY + 9.0, sanctuary.z], // sky_sanctuary_halo
      [starspire.x - 10.4, starspire.topY + 2.2, starspire.z - 2.0], // Starspire Crown Finish
    ]);

    this.courses = [
      {
        id: 'watchtower_cliff_run',
        name: 'Watchtower Cliff Run',
        route: 'Emerald Coast Cliffs → Watchtower Summit',
        gateX: wtGateX,
        gateY: wtGateY,
        gateZ: wtGateZ,
        startYaw: Math.atan2(wtCheckpoints[0].x - wtGateX, wtCheckpoints[0].z - wtGateZ),
        goldTime: 18.0,
        silverTime: 25.0,
        bronzeTime: 36.0,
        checkpoints: wtCheckpoints,
      },
      {
        id: 'sunstone_slingshot',
        name: 'Sunstone Canyon Slingshot',
        route: 'Sunstone Approach → Canyon Arches',
        gateX: sunGateX,
        gateY: sunGateY,
        gateZ: sunGateZ,
        startYaw: Math.atan2(sunCheckpoints[0].x - sunGateX, sunCheckpoints[0].z - sunGateZ),
        goldTime: 17.0,
        silverTime: 24.0,
        bronzeTime: 35.0,
        checkpoints: sunCheckpoints,
      },
      {
        id: 'skybound_ascent',
        name: 'Skybound Spire Ascent',
        route: 'Gale Steps Isle → Starspire Crown',
        gateX: skyGateX,
        gateY: skyGateY,
        gateZ: skyGateZ,
        startYaw: Math.atan2(skyCheckpoints[0].x - skyGateX, skyCheckpoints[0].z - skyGateZ),
        goldTime: 22.0,
        silverTime: 32.0,
        bronzeTime: 46.0,
        checkpoints: skyCheckpoints,
      },
    ];

    // --- Build Sculpted Cliffside Wall-Run Masonry Panels & Sunstone Canyon Arches (1 merged mesh!) ---
    this.coursePropsMesh = this.buildParkourArchitecture(textures);
    scene.add(this.coursePropsMesh);

    // --- 1 InstancedMesh for all 3 glowing emerald-cyan Parkour Start Gates ---
    const gateGeom = buildGateGeometry();
    const gateMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: false,
    });
    this.gateMesh = new THREE.InstancedMesh(gateGeom, gateMat, this.courses.length);
    this.gateMesh.frustumCulled = false;
    this.gateMesh.visible = false;
    for (let i = 0; i < this.courses.length; i++) {
      this.gateMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.gateMesh.instanceMatrix.needsUpdate = true;
    freezeStaticObject(this.gateMesh);
    scene.add(this.gateMesh);

    // --- 1 InstancedMesh for Active Course Checkpoints (0 draw calls when inactive!) ---
    const cpGeom = buildCheckpointGeometry();
    const cpMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.checkpointMesh = new THREE.InstancedMesh(cpGeom, cpMat, MAX_CHECKPOINTS);
    this.checkpointMesh.frustumCulled = false;
    this.checkpointMesh.renderOrder = 6;
    this.checkpointMesh.visible = false;
    for (let i = 0; i < MAX_CHECKPOINTS; i++) {
      this.checkpointMesh.setMatrixAt(i, this.zeroMatrix);
      this.checkpointMesh.setColorAt(i, this.colActiveCp);
    }
    this.checkpointMesh.instanceMatrix.needsUpdate = true;
    freezeStaticObject(this.checkpointMesh);
    scene.add(this.checkpointMesh);

    // --- Wire DOM Elements ---
    this.startBtn = document.getElementById('btn-start-parkour') as HTMLButtonElement;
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
      if (this.activeCourse) {
        this.cancelTrial('Parkour Trial Cancelled');
      }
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

  /**
   * Builds 2 sculpted cliffside Wall-Run masonry walls on Emerald Coast and 3 sculpted Sandstone
   * Canyon Arches framing the Sunstone Slingshot grapple anchors into a single merged draw call.
   */
  private buildParkourArchitecture(textures: ProceduralTextureSet): THREE.Mesh {
    const parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: number }> = [];
    const dummy = new THREE.Object3D();

    const addWallPanel = (
      cx: number,
      cz: number,
      length: number,
      height: number,
      thickness: number,
      dirX: number,
      dirZ: number,
      stoneHex: number,
      trimHex: number
    ) => {
      const len = Math.hypot(dirX, dirZ) || 1;
      const ux = dirX / len;
      const uz = dirZ / len;
      const yaw = Math.atan2(ux, uz);
      const baseY = getTerrainHeight(cx, cz) - 1.2;

      this.wallPanels.push({
        cx,
        cz,
        baseY,
        topY: baseY + height,
        halfLen: length * 0.5,
        halfThick: thickness * 0.5,
        dirX: ux,
        dirZ: uz,
        normX: -uz,
        normZ: ux,
      });

      const bodyG = new THREE.BoxGeometry(thickness, height, length);
      dummy.position.set(cx, baseY + height * 0.5, cz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      parts.push({ geometry: bodyG, matrix: dummy.matrix.clone(), color: stoneHex });

      // Stepped carved plinth base anchoring wall solidly into meadow terrain
      const plinthG = new THREE.BoxGeometry(thickness + 0.42, 0.95, length + 0.55);
      dummy.position.set(cx, baseY + 0.47, cz);
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      parts.push({ geometry: plinthG, matrix: dummy.matrix.clone(), color: 0x8c8474 });

      // Recessed end pilasters & mid rib for sculpted ancient ruin silhouette
      const pilasterG = new THREE.BoxGeometry(thickness + 0.34, height + 0.35, 0.72);
      for (const offset of [-length * 0.47, 0, length * 0.47]) {
        dummy.position.set(cx + ux * offset, baseY + height * 0.5, cz + uz * offset);
        dummy.rotation.set(0, yaw, 0);
        dummy.updateMatrix();
        parts.push({ geometry: pilasterG, matrix: dummy.matrix.clone(), color: 0x9b9280 });
      }

      // Glowing cyan-teal parkour chevron stripe etched along both sides of the wall-run panel!
      const stripeG = new THREE.BoxGeometry(thickness + 0.14, 0.30, length * 0.86);
      dummy.position.set(cx, baseY + height * 0.56, cz);
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      parts.push({ geometry: stripeG, matrix: dummy.matrix.clone(), color: trimHex });

      // Coping stones capping top lip
      const capG = new THREE.BoxGeometry(thickness + 0.36, 0.46, length + 0.48);
      dummy.position.set(cx, baseY + height + 0.18, cz);
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      parts.push({ geometry: capG, matrix: dummy.matrix.clone(), color: 0x8a8272 });

      bodyG.dispose();
      plinthG.dispose();
      pilasterG.dispose();
      stripeG.dispose();
      capG.dispose();
    };

    // Watchtower Cliff Run: 2 dedicated sculpted stone wall-run panels
    addWallPanel(18.0, -39.0, 10.6, 6.8, 1.15, -0.18, -0.98, 0xbab19c, 0x42d6c2);
    addWallPanel(7.6, -54.0, 10.8, 7.6, 1.15, -0.15, -0.99, 0xbab19c, 0x42d6c2);

    // Sunstone Canyon Slingshot: 3 dramatic sculpted sandstone arches framing the grapple anchors!
    const addCanyonArch = (cx: number, cz: number, span: number, archH: number, yaw: number) => {
      const groundY = Math.max(getTerrainHeight(cx, cz), WATER_LEVEL);
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const halfSpan = span * 0.5;
      const pHeight = archH + 2.5;
      const baseY = groundY - 2.2;

      const pillarG = new THREE.CylinderGeometry(0.95, 1.38, pHeight, 6);
      const lintelG = new THREE.BoxGeometry(span + 2.8, 1.85, 2.25);
      const accentG = new THREE.BoxGeometry(span * 0.72, 0.32, 2.42);

      for (let side = -1; side <= 1; side += 2) {
        const px = cx + cosY * halfSpan * side;
        const pz = cz - sinY * halfSpan * side;
        dummy.position.set(px, baseY + pHeight * 0.5, pz);
        dummy.rotation.set(0, yaw, side * -0.06);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        parts.push({ geometry: pillarG, matrix: dummy.matrix.clone(), color: 0xc8844c });

        this.pillarColliders.push({
          x: px,
          z: pz,
          baseY,
          topY: baseY + pHeight,
          radius: 1.35,
        });
      }

      dummy.position.set(cx, groundY + archH + 0.95, cz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      parts.push({ geometry: lintelG, matrix: dummy.matrix.clone(), color: 0xd89458 });

      dummy.position.set(cx, groundY + archH + 0.22, cz);
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      parts.push({ geometry: accentG, matrix: dummy.matrix.clone(), color: 0x42d6c2 });

      pillarG.dispose();
      lintelG.dispose();
      accentG.dispose();
    };

    addCanyonArch(118.0, 128.0, 9.2, 12.6, -0.62);
    addCanyonArch(166.0, 162.0, 9.6, 13.6, 0.74);
    addCanyonArch(150.0, 178.0, 9.8, 14.0, -0.78);

    const geom = buildColoredMeshGeometry(parts);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: textures.stoneMap,
      normalMap: textures.stoneNormal,
      aoMap: textures.stoneAoRough,
      aoMapIntensity: 0.65,
      roughnessMap: textures.stoneAoRough,
      roughness: 0.94,
      metalness: 0.0,
    });
    applyFresnelRim(mat, 0.7);

    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    freezeStaticObject(mesh);
    return mesh;
  }

  public setHooks(hooks: ParkourTrialHooks): void {
    this.hooks = hooks;
  }

  public isActive(): boolean {
    return this.activeCourse !== null;
  }

  public getClearZones(): Array<{ x: number; z: number; radius: number }> {
    const zones: Array<{ x: number; z: number; radius: number }> = [];
    for (let i = 0; i < this.courses.length; i++) {
      const c = this.courses[i];
      if (c.id !== 'skybound_ascent') {
        zones.push({ x: c.gateX, z: c.gateZ, radius: 5.5 });
      }
    }
    for (let i = 0; i < this.wallPanels.length; i++) {
      const w = this.wallPanels[i];
      zones.push({ x: w.cx, z: w.cz, radius: w.halfLen + 2.2 });
    }
    return zones;
  }

  public getGatePosition(id: ParkourTrialId, outPos: THREE.Vector3): boolean {
    for (let i = 0; i < this.courses.length; i++) {
      if (this.courses[i].id === id) {
        const c = this.courses[i];
        outPos.set(c.gateX, c.gateY + 2.0, c.gateZ);
        return true;
      }
    }
    return false;
  }

  public getActiveCheckpointTarget(outPos: THREE.Vector3): { label: string; color: string } | null {
    if (!this.activeCourse) return null;
    const cp = this.activeCourse.checkpoints[this.nextCpIdx];
    if (!cp) return null;
    outPos.set(cp.x, cp.y, cp.z);
    return {
      label: `Gate ${this.nextCpIdx + 1}/${this.activeCourse.checkpoints.length}`,
      color: '#52ffde',
    };
  }

  public getCourseSummaries(): ParkourTrialSummary[] {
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
        checkpointCount: c.checkpoints.length,
      };
    });
  }

  /**
   * Resolves horizontal player collision against sculpted cliffside wall-run panels and desert arch pillars.
   */
  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    // 1. Oriented wall-run masonry panels
    for (let i = 0; i < this.wallPanels.length; i++) {
      const w = this.wallPanels[i];
      if (position.y > w.topY + 0.1 || position.y + 1.8 < w.baseY) continue;
      const rx = position.x - w.cx;
      const rz = position.z - w.cz;
      const along = rx * w.dirX + rz * w.dirZ;
      const across = rx * w.normX + rz * w.normZ;
      const maxAlong = w.halfLen + playerRadius;
      const maxAcross = w.halfThick + playerRadius;
      if (Math.abs(along) < maxAlong && Math.abs(across) < maxAcross) {
        const penAlong = maxAlong - Math.abs(along);
        const penAcross = maxAcross - Math.abs(across);
        if (penAcross <= penAlong) {
          const sign = across >= 0 ? 1 : -1;
          position.x += w.normX * penAcross * sign;
          position.z += w.normZ * penAcross * sign;
        } else {
          const sign = along >= 0 ? 1 : -1;
          position.x += w.dirX * penAlong * sign;
          position.z += w.dirZ * penAlong * sign;
        }
      }
    }

    // 2. Canyon arch sandstone pillars
    for (let i = 0; i < this.pillarColliders.length; i++) {
      const p = this.pillarColliders[i];
      if (position.y > p.topY || position.y + 1.8 < p.baseY) continue;
      const dx = position.x - p.x;
      const dz = position.z - p.z;
      const minD = p.radius + playerRadius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minD * minD && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const push = (minD - d) / d;
        position.x += dx * push;
        position.z += dz * push;
      }
    }
  }

  /**
   * Detects adjacent sculpted parkour wall-run panels for effortless diagonal Wall-Running (zero allocations).
   */
  public readonly findWallRunWall = (
    pos: THREE.Vector3,
    moveDirX: number,
    moveDirZ: number,
    playerRadius: number,
    outHit: ClimbHitInfo
  ): boolean => {
    for (let i = 0; i < this.wallPanels.length; i++) {
      const w = this.wallPanels[i];
      if (pos.y < w.baseY - 0.5 || pos.y > w.topY - 0.7) continue;
      const rx = pos.x - w.cx;
      const rz = pos.z - w.cz;
      const along = rx * w.dirX + rz * w.dirZ;
      if (Math.abs(along) > w.halfLen - 0.3) continue;

      const across = rx * w.normX + rz * w.normZ;
      const distFromFace = Math.abs(across) - (w.halfThick + playerRadius);
      if (distFromFace > 1.25 || distFromFace < -0.5) continue;

      const sign = across >= 0 ? 1 : -1;
      const nx = w.normX * sign;
      const nz = w.normZ * sign;
      if (Math.abs(moveDirX * nx + moveDirZ * nz) > 0.76) continue;

      outHit.normalX = nx;
      outHit.normalZ = nz;
      const faceDist = w.halfThick + playerRadius + 0.06;
      outHit.wallX = w.cx + w.dirX * along + nx * faceDist;
      outHit.wallZ = w.cz + w.dirZ * along + nz * faceDist;
      outHit.topY = w.topY;
      return true;
    }
    return false;
  };

  private startTrial(course: ParkourCourse): void {
    this.audio.ensureUnlocked();
    this.activeCourse = course;
    this.nextCpIdx = 0;
    this.trialTimer = 0;
    this.hudThrottle = 0;

    this.startBtn.hidden = true;
    this.trialNameEl.textContent = course.name;
    this.trialTimerEl.textContent = '0.0s';
    this.trialRingsEl.textContent = `0 / ${course.checkpoints.length}`;
    this.trialHudEl.classList.add('is-parkour');
    this.trialHudEl.hidden = false;

    this.checkpointMesh.visible = true;
    this.audio.playGrappleZip();
    nativeBridge.hapticMedium();
    this.hooks?.onStartCourse(course.gateX, course.gateY, course.gateZ, course.startYaw);
    this.hooks?.onToast(
      course.name,
      `Chain Wall-Runs & Grapple Anchors through ${course.checkpoints.length} gates! Gold ≤ ${course.goldTime.toFixed(0)}s`,
      false
    );
  }

  public cancelTrial(reason?: string): void {
    if (!this.activeCourse) return;
    const name = this.activeCourse.name;
    this.activeCourse = null;
    this.nextCpIdx = 0;
    this.trialTimer = 0;
    this.checkpointMesh.visible = false;
    this.trialHudEl.classList.remove('is-parkour');
    this.trialHudEl.hidden = true;
    if (reason) {
      this.hooks?.onToast(reason, `Return to ${name} gate anytime to try again.`, false);
    }
  }

  private completeTrial(): void {
    if (!this.activeCourse) return;
    const course = this.activeCourse;
    const finalTime = this.trialTimer;
    const rec = this.records[course.id];

    const isNewBest = rec.bestTime === null || finalTime < rec.bestTime;
    if (isNewBest) {
      rec.bestTime = Math.round(finalTime * 10) / 10;
    }

    let earnedMedal: 'bronze' | 'silver' | 'gold' = 'bronze';
    if (finalTime <= course.goldTime) {
      earnedMedal = 'gold';
    } else if (finalTime <= course.silverTime) {
      earnedMedal = 'silver';
    } else if (finalTime <= course.bronzeTime) {
      earnedMedal = 'bronze';
    }

    const rank: Record<TrialMedal, number> = { none: 0, bronze: 1, silver: 2, gold: 3 };
    if (rank[earnedMedal] > rank[rec.medal]) {
      rec.medal = earnedMedal;
    }

    let essenceBonus = 0;
    if (!rec.claimedBronze && rank[earnedMedal] >= 1) {
      rec.claimedBronze = true;
      essenceBonus += PARKOUR_MEDAL_REWARDS.bronze;
    }
    if (!rec.claimedSilver && rank[earnedMedal] >= 2) {
      rec.claimedSilver = true;
      essenceBonus += PARKOUR_MEDAL_REWARDS.silver;
    }
    if (!rec.claimedGold && rank[earnedMedal] >= 3) {
      rec.claimedGold = true;
      essenceBonus += PARKOUR_MEDAL_REWARDS.gold;
    }

    this.saveRecords();
    this.activeCourse = null;
    this.checkpointMesh.visible = false;
    this.trialHudEl.classList.remove('is-parkour');
    this.trialHudEl.hidden = true;

    this.audio.playTrialComplete(earnedMedal);
    nativeBridge.hapticSuccess();
    if (essenceBonus > 0) {
      this.hooks?.onEssenceReward(essenceBonus);
    }
    this.hooks?.onRecordsChanged?.();

    const medalLabel = earnedMedal === 'gold' ? 'GOLD' : earnedMedal === 'silver' ? 'SILVER' : 'BRONZE';
    const rewardText = essenceBonus > 0 ? ` · +${essenceBonus} Aether Essence!` : isNewBest ? ' · New Personal Best!' : '';
    this.hooks?.onToast(`${course.name} · ${medalLabel}!`, `Finished in ${finalTime.toFixed(1)}s${rewardText}`, false);
  }

  public update(
    playerPos: THREE.Vector3,
    dt: number,
    elapsedTime: number,
    uiBlocked: boolean
  ): void {
    // Distance-cull sculpted parkour masonry & canyon arches cleanly when player is far from both sites
    const dWtSq = (playerPos.x - 14) * (playerPos.x - 14) + (playerPos.z + 48) * (playerPos.z + 48);
    const dSunSq = (playerPos.x - 145) * (playerPos.x - 145) + (playerPos.z - 150) * (playerPos.z - 150);
    this.coursePropsMesh.visible = dWtSq <= PROPS_CULL_DIST_SQ || dSunSq <= PROPS_CULL_DIST_SQ;

    // 1. Update 3 Glowing Parkour Start Gates & proximity prompt (compacted count)
    let visGates = 0;
    let foundNearby: ParkourCourse | null = null;

    for (let i = 0; i < this.courses.length; i++) {
      const c = this.courses[i];
      const dx = playerPos.x - c.gateX;
      const dy = playerPos.y - c.gateY;
      const dz = playerPos.z - c.gateZ;
      const distSq = dx * dx + dz * dz + dy * dy;

      if (distSq > GATE_CULL_DIST_SQ) {
        continue;
      }

      const pulse = 1.0 + Math.sin(elapsedTime * 3.2 + i * 1.4) * 0.03;
      this.dummy.position.set(c.gateX, c.gateY, c.gateZ);
      this.dummy.rotation.set(0, c.startYaw, 0);
      this.dummy.scale.set(pulse, 1.0, pulse);
      this.dummy.updateMatrix();
      this.gateMesh.setMatrixAt(visGates++, this.dummy.matrix);

      if (
        !this.activeCourse &&
        !uiBlocked &&
        dx * dx + dz * dz <= 4.4 * 4.4 &&
        Math.abs(dy) <= 3.6
      ) {
        foundNearby = c;
      }
    }

    this.gateMesh.count = visGates;
    this.gateMesh.visible = visGates > 0;
    if (visGates > 0) {
      this.gateMesh.instanceMatrix.needsUpdate = true;
    }

    this.nearbyCourse = foundNearby;
    const showPrompt = foundNearby !== null;
    if (this.startBtn.hidden === showPrompt) {
      this.startBtn.hidden = !showPrompt;
    }
    if (foundNearby && this.lastNearbyId !== foundNearby.id) {
      this.lastNearbyId = foundNearby.id;
      const rec = this.records[foundNearby.id];
      const bestTxt = rec.bestTime !== null ? ` (Best ${rec.bestTime.toFixed(1)}s)` : '';
      this.startBtn.textContent = `⚡ Start Parkour · ${foundNearby.name}${bestTxt}`;
    } else if (!foundNearby) {
      this.lastNearbyId = null;
    }

    if (!this.activeCourse) return;

    // 2. Active Parkour Course timer & checkpoint capture
    this.trialTimer += dt;
    const cps = this.activeCourse.checkpoints;
    const targetCp = cps[this.nextCpIdx];

    if (targetCp) {
      const dx = playerPos.x - targetCp.x;
      const dy = playerPos.y + 1.0 - targetCp.y;
      const dz = playerPos.z - targetCp.z;
      if (dx * dx + dy * dy + dz * dz <= CHECKPOINT_RADIUS * CHECKPOINT_RADIUS) {
        this.hooks?.onCheckpointPass(targetCp.x, targetCp.y, targetCp.z);
        this.audio.playTrialRingChime(this.nextCpIdx, cps.length);
        nativeBridge.hapticMedium();
        this.nextCpIdx++;
        this.trialRingsEl.textContent = `${this.nextCpIdx} / ${cps.length}`;

        if (this.nextCpIdx >= cps.length) {
          this.completeTrial();
          return;
        }
      }
    }

    // Cancel cleanly if timer runs way past Bronze or player falls far below Skybound islands
    if (this.trialTimer > this.activeCourse.bronzeTime + 28) {
      this.cancelTrial('Time Expired');
      return;
    }
    if (this.activeCourse.id === 'skybound_ascent' && playerPos.y < 24.0) {
      this.cancelTrial('Fell From Sky Spire');
      return;
    }

    // 3. Render active + upcoming checkpoint beacons
    for (let i = 0; i < MAX_CHECKPOINTS; i++) {
      if (i < this.nextCpIdx || i >= cps.length) {
        this.checkpointMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      const cp = cps[i];
      const isCurrent = i === this.nextCpIdx;
      const isFinish = i === cps.length - 1;
      const bob = Math.sin(elapsedTime * 3.8 + i) * 0.28;
      const scale = isCurrent
        ? 1.08 + Math.sin(elapsedTime * 7.5) * 0.08
        : i === this.nextCpIdx + 1
          ? 0.84
          : 0.62;

      this.dummy.position.set(cp.x, cp.y + bob, cp.z);
      this.dummy.rotation.set(0, cp.yaw + (isCurrent ? Math.sin(elapsedTime * 2.2) * 0.16 : 0), 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.checkpointMesh.setMatrixAt(i, this.dummy.matrix);
      this.checkpointMesh.setColorAt(
        i,
        isFinish ? this.colFinishCp : isCurrent ? this.colActiveCp : this.colNextCp
      );
    }
    this.checkpointMesh.instanceMatrix.needsUpdate = true;
    if (this.checkpointMesh.instanceColor) this.checkpointMesh.instanceColor.needsUpdate = true;

    this.hudThrottle += dt;
    if (this.hudThrottle >= 0.08) {
      this.hudThrottle = 0;
      this.trialTimerEl.textContent = `${this.trialTimer.toFixed(1)}s`;
    }
  }

  private loadRecords(): void {
    try {
      const raw = localStorage.getItem(PARKOUR_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<Record<ParkourTrialId, Partial<ParkourTrialRecord>>>;
      const ids: ParkourTrialId[] = ['watchtower_cliff_run', 'sunstone_slingshot', 'skybound_ascent'];
      for (const id of ids) {
        const entry = parsed[id];
        if (!entry) continue;
        this.records[id] = {
          bestTime: typeof entry.bestTime === 'number' ? entry.bestTime : null,
          medal:
            entry.medal === 'gold' || entry.medal === 'silver' || entry.medal === 'bronze'
              ? entry.medal
              : 'none',
          claimedBronze: Boolean(entry.claimedBronze),
          claimedSilver: Boolean(entry.claimedSilver),
          claimedGold: Boolean(entry.claimedGold),
        };
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveRecords(): void {
    try {
      localStorage.setItem(PARKOUR_STORAGE_KEY, JSON.stringify(this.records));
    } catch {
      // Ignore storage errors
    }
  }
}

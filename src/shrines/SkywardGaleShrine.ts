import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type ProceduralTextureSet } from '../core/ProceduralTextures';
import { type ClimbHitInfo } from '../world/ChunkManager';
import { type GrappleAnchor } from '../world/GrappleSystem';
import { type ContactShadows } from '../world/ContactShadows';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { createUpdraftMaterial } from '../shaders/updraftShader';
import {
  intersectSegmentAABBT,
  type ShrineChamber,
  type ShrinePhysicsEnv,
  type ShrinePromptInfo,
} from './ShrineTypes';

export const SKYWARD_GALE_FALL_MARGIN = 11.0;

export interface StaticSlabDef {
  id: string;
  x: number;
  y: number; // Top walkable surface Y
  z: number;
  width: number;
  depth: number;
  thickness: number;
  isCheckpoint?: boolean;
  checkpointIdx?: number;
}

export interface MovingPlatformDef {
  id: string;
  baseX: number;
  baseY: number;
  baseZ: number;
  width: number;
  depth: number;
  thickness: number;
  ampX: number;
  ampZ: number;
  speed: number;
  phase: number;
}

export interface UpdraftDef {
  x: number;
  z: number;
  baseY: number;
  topY: number;
  radius: number;
  lift: number;
}

export interface WallRunPanelDef {
  cx: number;
  cz: number;
  baseY: number;
  topY: number;
  halfLen: number;
  halfThick: number;
  normX: number; // Unit normal facing inward toward chamber center
  normZ: number;
}

export const SKYWARD_GALE_STAGES = {
  slabs: [
    { id: 'start', x: 0, y: 20.0, z: 0, width: 8.5, depth: 8.5, thickness: 1.4, isCheckpoint: true, checkpointIdx: 0 },
    { id: 'cp1', x: 0, y: 20.0, z: -24.0, width: 8.5, depth: 8.5, thickness: 1.4, isCheckpoint: true, checkpointIdx: 1 },
    { id: 'ledge_a', x: 0, y: 26.5, z: -38.0, width: 8.5, depth: 7.0, thickness: 1.4 },
    { id: 'cp2', x: 0, y: 26.5, z: -56.0, width: 8.5, depth: 8.5, thickness: 1.4, isCheckpoint: true, checkpointIdx: 2 },
    { id: 'cp3', x: 0, y: 29.0, z: -87.0, width: 8.5, depth: 8.5, thickness: 1.4, isCheckpoint: true, checkpointIdx: 3 },
    { id: 'sanctum', x: 0, y: 35.5, z: -134.0, width: 12.0, depth: 12.0, thickness: 1.8 },
  ] as readonly StaticSlabDef[],
  movingPlatforms: [
    { id: 'plat_a', baseX: 0, baseY: 20.0, baseZ: -12.5, width: 5.5, depth: 5.5, thickness: 0.9, ampX: 0, ampZ: 4.2, speed: 1.05, phase: 0 },
    { id: 'plat_b', baseX: 0, baseY: 26.5, baseZ: -47.0, width: 5.5, depth: 5.5, thickness: 0.9, ampX: 4.0, ampZ: 0, speed: 1.0, phase: 0.6 },
  ] as readonly MovingPlatformDef[],
  updrafts: [
    { x: 0, z: -31.5, baseY: 19.0, topY: 32.5, radius: 3.6, lift: 13.5 },
    { x: 0, z: -71.5, baseY: 23.5, topY: 35.5, radius: 4.0, lift: 13.5 },
  ] as readonly UpdraftDef[],
  wallPanels: [
    { cx: -3.8, cz: -66.5, baseY: 25.5, topY: 32.5, halfLen: 5.8, halfThick: 0.55, normX: 1, normZ: 0 },
    { cx: 3.8, cz: -76.5, baseY: 26.5, topY: 33.5, halfLen: 5.8, halfThick: 0.55, normX: -1, normZ: 0 },
  ] as readonly WallRunPanelDef[],
  grappleAnchors: [
    { id: 'sg_anchor_1', x: 0, y: 34.5, z: -101.0, region: 'emerald' },
    { id: 'sg_anchor_2', x: 0, y: 38.5, z: -118.0, region: 'emerald' },
  ] as readonly GrappleAnchor[],
  altarPos: { x: 0, y: 35.5, z: -133.2 },
  exitPos: { x: 0, y: 35.5, z: -137.8 },
} as const;

export interface SkywardGaleCallbacks {
  alreadyCleared: boolean;
  onClaimRelic: () => void;
  onRequestExit: () => void;
  onFallRespawn: (x: number, y: number, z: number, yaw: number) => void;
}

/**
 * Shrine 1 — Skyward Gale (Emerald Coast):
 * Four sequential floating white-marble aerial stages featuring moving platforms
 * that smoothly carry the player, updraft columns, twin wall-run panels, and two
 * Wind Anchor Crystals leading to the Gale Crest Sanctum Altar.
 */
export class SkywardGaleShrine implements ShrineChamber {
  public readonly id = 'skyward_gale' as const;
  public readonly root = new THREE.Group();
  public readonly fogColorHex = 0x7ab0d4;
  public readonly fogDensity = 0.0044;
  public readonly startPos = new THREE.Vector3(0, 20.0, 1.5);
  public readonly startYaw = Math.PI; // Face downrange along -Z
  public readonly physicsEnv: ShrinePhysicsEnv;

  private readonly callbacks: SkywardGaleCallbacks;
  private readonly audio: AudioManager;
  private readonly ownedGeoms: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];

  private readonly movingMeshes: THREE.Mesh[] = [];
  private readonly movingPrevX: number[] = [];
  private readonly movingPrevZ: number[] = [];
  private readonly movingCurX: number[] = [];
  private readonly movingCurZ: number[] = [];
  private readonly updraftRings: THREE.Mesh[] = [];
  private readonly updraftTimeUniform: { value: number };
  private readonly cpRings: Array<{ idx: number; mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
  private readonly altarCrystal: THREE.Mesh;
  private readonly exitRing: THREE.Mesh;
  private readonly anchors: GrappleAnchor[];

  private activeCheckpointIdx = 0;
  private relicClaimed: boolean;
  private simTime = 0;

  constructor(
    textures: ProceduralTextureSet,
    audio: AudioManager,
    callbacks: SkywardGaleCallbacks
  ) {
    this.audio = audio;
    this.callbacks = callbacks;
    this.relicClaimed = callbacks.alreadyCleared;
    this.anchors = SKYWARD_GALE_STAGES.grappleAnchors.map((a) => ({ ...a }));

    // --- Shared chamber materials (tracked for full dispose) ---
    const marbleMat = new THREE.MeshStandardMaterial({
      map: textures.marbleMap,
      normalMap: textures.marbleNormal,
      aoMap: textures.marbleAoRough,
      aoMapIntensity: 0.55,
      roughnessMap: textures.marbleAoRough,
      color: 0xf2f0ea,
      roughness: 0.85,
      metalness: 0.0,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      map: textures.marbleMap,
      normalMap: textures.marbleNormal,
      aoMap: textures.marbleAoRough,
      aoMapIntensity: 0.6,
      roughnessMap: textures.marbleAoRough,
      color: 0xcfb98f,
      roughness: 0.92,
      metalness: 0.12,
    });
    const movingMat = new THREE.MeshStandardMaterial({
      map: textures.marbleMap,
      normalMap: textures.marbleNormal,
      color: 0xbde6ee,
      roughness: 0.42,
      metalness: 0.0,
      emissive: 0x165e6b,
      emissiveIntensity: 0.35,
    });
    const updraftShader = createUpdraftMaterial();
    this.updraftTimeUniform = updraftShader.uniforms.uTime;
    const updraftColMat = updraftShader.material;
    const updraftRingMat = new THREE.MeshBasicMaterial({
      color: 0x7fd8ea,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    const glowCyanMat = new THREE.MeshBasicMaterial({
      color: 0x45d8e6,
    });
    const altarGoldMat = new THREE.MeshStandardMaterial({
      color: 0xffe49e,
      emissive: 0x5ef8e8,
      emissiveIntensity: this.relicClaimed ? 0.35 : 1.35,
      roughness: 0.25,
      metalness: 1.0,
    });
    this.ownedMats.push(
      marbleMat,
      trimMat,
      movingMat,
      updraftColMat,
      updraftRingMat,
      glowCyanMat,
      altarGoldMat
    );

    // --- 1. Merge ALL static marble slabs, pillars, wall-run panels, and altar base into 2 draw calls ---
    const marbleParts: THREE.BufferGeometry[] = [];
    const trimParts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();

    const pushBox = (
      list: THREE.BufferGeometry[],
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number
    ) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      // World-scaled UVs per box face so veined marble never stretches or looks flat
      const pos = g.attributes.position;
      const norm = g.attributes.normal;
      const uv = g.attributes.uv;
      const tile = 3.2;
      for (let i = 0; i < pos.count; i++) {
        const ax = Math.abs(norm.getX(i));
        const ay = Math.abs(norm.getY(i));
        if (ay > 0.5) {
          uv.setXY(i, (pos.getX(i) + x) / tile, (pos.getZ(i) + z) / tile);
        } else if (ax > 0.5) {
          uv.setXY(i, (pos.getZ(i) + z) / tile, (pos.getY(i) + y) / tile);
        } else {
          uv.setXY(i, (pos.getX(i) + x) / tile, (pos.getY(i) + y) / tile);
        }
      }
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      g.applyMatrix4(dummy.matrix);
      list.push(g);
    };

    for (const s of SKYWARD_GALE_STAGES.slabs) {
      pushBox(marbleParts, s.x, s.y - s.thickness * 0.5, s.z, s.width, s.thickness, s.depth);
      pushBox(trimParts, s.x, s.y - s.thickness - 0.22, s.z, s.width - 0.7, 0.44, s.depth - 0.7);
      // Decorative corner pylons for visual silhouette & depth cues
      const cornerX = s.width * 0.5 - 0.45;
      const cornerZ = s.depth * 0.5 - 0.45;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          pushBox(trimParts, s.x + sx * cornerX, s.y + 0.38, s.z + sz * cornerZ, 0.55, 0.76, 0.55);
        }
      }
      // Subtle under-spire marble column fading into sky mist
      pushBox(trimParts, s.x, s.y - s.thickness - 6.0, s.z, s.width * 0.34, 11.2, s.depth * 0.34);
    }

    // Wall-run panels with bright glowing wind-chevron guide bars
    for (const w of SKYWARD_GALE_STAGES.wallPanels) {
      const h = w.topY - w.baseY;
      const cy = w.baseY + h * 0.5;
      pushBox(marbleParts, w.cx, cy, w.cz, w.halfThick * 2, h, w.halfLen * 2);
      pushBox(
        glowParts,
        w.cx + w.normX * (w.halfThick + 0.04),
        w.baseY + h * 0.58,
        w.cz,
        0.08,
        0.42,
        w.halfLen * 1.75
      );
      pushBox(
        glowParts,
        w.cx + w.normX * (w.halfThick + 0.04),
        w.baseY + h * 0.36,
        w.cz,
        0.08,
        0.22,
        w.halfLen * 1.55
      );
    }

    // Sanctum Altar pedestal & Exit Arch
    const ap = SKYWARD_GALE_STAGES.altarPos;
    pushBox(trimParts, ap.x, ap.y + 0.55, ap.z, 2.1, 1.1, 2.1);
    const ep = SKYWARD_GALE_STAGES.exitPos;
    pushBox(marbleParts, ep.x - 1.9, ep.y + 2.2, ep.z, 0.75, 4.4, 0.75);
    pushBox(marbleParts, ep.x + 1.9, ep.y + 2.2, ep.z, 0.75, 4.4, 0.75);
    pushBox(marbleParts, ep.x, ep.y + 4.5, ep.z, 4.6, 0.7, 0.9);

    const addMerged = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const merged = mergeGeometries(parts, false);
      for (const p of parts) p.dispose();
      if (!merged) return;
      merged.computeVertexNormals();
      this.ownedGeoms.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      this.root.add(mesh);
    };

    addMerged(marbleParts, marbleMat);
    addMerged(trimParts, trimMat);
    addMerged(glowParts, glowCyanMat);

    // --- 2. Moving marble platforms (2 draw calls) ---
    for (let i = 0; i < SKYWARD_GALE_STAGES.movingPlatforms.length; i++) {
      const mp = SKYWARD_GALE_STAGES.movingPlatforms[i];
      const g = new THREE.BoxGeometry(mp.width, mp.thickness, mp.depth);
      this.ownedGeoms.push(g);
      const m = new THREE.Mesh(g, movingMat);
      m.position.set(mp.baseX, mp.baseY - mp.thickness * 0.5, mp.baseZ);
      m.receiveShadow = true;
      this.root.add(m);
      this.movingMeshes.push(m);
      this.movingPrevX.push(mp.baseX);
      this.movingPrevZ.push(mp.baseZ);
      this.movingCurX.push(mp.baseX);
      this.movingCurZ.push(mp.baseZ);
    }

    // --- 3. Updraft wind columns + animated lift rings (4 draw calls) ---
    for (const u of SKYWARD_GALE_STAGES.updrafts) {
      const h = u.topY - u.baseY;
      const colG = new THREE.CylinderGeometry(u.radius * 0.85, u.radius * 0.95, h, 14, 1, true);
      const ringG = new THREE.TorusGeometry(u.radius * 0.72, 0.08, 6, 20);
      this.ownedGeoms.push(colG, ringG);
      const col = new THREE.Mesh(colG, updraftColMat);
      col.position.set(u.x, u.baseY + h * 0.5, u.z);
      this.root.add(col);
      const ring = new THREE.Mesh(ringG, updraftRingMat);
      ring.rotation.x = Math.PI * 0.5;
      ring.position.set(u.x, u.baseY + 1.0, u.z);
      this.root.add(ring);
      this.updraftRings.push(ring);
    }

    // --- 4. Checkpoint rings ---
    const cpGeom = new THREE.RingGeometry(1.4, 1.85, 24);
    cpGeom.rotateX(-Math.PI * 0.5);
    this.ownedGeoms.push(cpGeom);
    for (const s of SKYWARD_GALE_STAGES.slabs) {
      if (!s.isCheckpoint || s.checkpointIdx === undefined || s.checkpointIdx === 0) continue;
      const mat = new THREE.MeshBasicMaterial({
        color: 0x67e8f9,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
      });
      this.ownedMats.push(mat);
      const ring = new THREE.Mesh(cpGeom, mat);
      ring.position.set(s.x, s.y + 0.04, s.z);
      this.root.add(ring);
      this.cpRings.push({ idx: s.checkpointIdx, mesh: ring, mat });
    }

    // --- 5. Gale Crest Altar Crystal & Exit Ring ---
    const crystalG = new THREE.OctahedronGeometry(0.65, 0);
    this.ownedGeoms.push(crystalG);
    this.altarCrystal = new THREE.Mesh(crystalG, altarGoldMat);
    this.altarCrystal.position.set(ap.x, ap.y + 2.15, ap.z);
    this.root.add(this.altarCrystal);

    const exitRingG = new THREE.TorusGeometry(1.35, 0.12, 8, 24);
    this.ownedGeoms.push(exitRingG);
    this.exitRing = new THREE.Mesh(exitRingG, glowCyanMat);
    this.exitRing.position.set(ep.x, ep.y + 2.15, ep.z);
    this.root.add(this.exitRing);

    // --- 6. Chamber physics provider ---
    this.physicsEnv = {
      getFloorHeight: (x, z, curY) => this.getFloorHeight(x, z, curY),
      resolveCollisions: (pos, radius) => this.resolveCollisions(pos, radius),
      getUpdraftLift: (pos) => this.getUpdraftLift(pos),
      getCarryDelta: (pos, dt, outDelta) => this.getCarryDelta(pos, dt, outDelta),
      findWallRunWall: (pos, dx, dz, r, out) => this.findWallRunWall(pos, dx, dz, r, out),
      getCameraFloorHeight: () => -999,
      clipCameraPosition: (target, desiredPos, outPos) => {
        let bestT = 1.0;
        const dx = desiredPos.x - target.x;
        const dy = desiredPos.y - target.y;
        const dz = desiredPos.z - target.z;
        for (let i = 0; i < SKYWARD_GALE_STAGES.wallPanels.length; i++) {
          const w = SKYWARD_GALE_STAGES.wallPanels[i];
          const t = intersectSegmentAABBT(
            target.x, target.y, target.z,
            desiredPos.x, desiredPos.y, desiredPos.z,
            w.cx - w.halfThick, w.cx + w.halfThick,
            w.baseY, w.topY,
            w.cz - w.halfLen, w.cz + w.halfLen,
            0.45
          );
          if (t < bestT) bestT = t;
        }
        const totalLen = Math.hypot(dx, dy, dz);
        if (totalLen > 0.001 && bestT < 1.0) {
          const minT = Math.min(1.0, 1.8 / totalLen);
          bestT = Math.max(minT, bestT - 0.02);
        }
        outPos.set(target.x + dx * bestT, target.y + dy * bestT, target.z + dz * bestT);
      },
    };
  }

  public getGrappleAnchors(): GrappleAnchor[] {
    return this.anchors;
  }

  private getFloorHeight(x: number, z: number, curY: number): number {
    let best = -9999;
    const pad = 0.25;
    for (const s of SKYWARD_GALE_STAGES.slabs) {
      if (
        Math.abs(x - s.x) <= s.width * 0.5 + pad &&
        Math.abs(z - s.z) <= s.depth * 0.5 + pad &&
        curY >= s.y - 1.35 &&
        s.y > best
      ) {
        best = s.y;
      }
    }
    for (let i = 0; i < SKYWARD_GALE_STAGES.movingPlatforms.length; i++) {
      const mp = SKYWARD_GALE_STAGES.movingPlatforms[i];
      const cx = this.movingCurX[i];
      const cz = this.movingCurZ[i];
      if (
        Math.abs(x - cx) <= mp.width * 0.5 + pad &&
        Math.abs(z - cz) <= mp.depth * 0.5 + pad &&
        curY >= mp.baseY - 1.25 &&
        mp.baseY > best
      ) {
        best = mp.baseY;
      }
    }
    return best;
  }

  private getCarryDelta(pos: THREE.Vector3, _dt: number, outDelta: THREE.Vector3): void {
    outDelta.set(0, 0, 0);
    for (let i = 0; i < SKYWARD_GALE_STAGES.movingPlatforms.length; i++) {
      const mp = SKYWARD_GALE_STAGES.movingPlatforms[i];
      const cx = this.movingCurX[i];
      const cz = this.movingCurZ[i];
      if (
        Math.abs(pos.x - cx) <= mp.width * 0.5 + 0.3 &&
        Math.abs(pos.z - cz) <= mp.depth * 0.5 + 0.3 &&
        Math.abs(pos.y - mp.baseY) <= 0.45
      ) {
        outDelta.set(cx - this.movingPrevX[i], 0, cz - this.movingPrevZ[i]);
        return;
      }
    }
  }

  private getUpdraftLift(pos: THREE.Vector3): number {
    for (const u of SKYWARD_GALE_STAGES.updrafts) {
      const d = Math.hypot(pos.x - u.x, pos.z - u.z);
      if (d <= u.radius && pos.y >= u.baseY - 1.0 && pos.y <= u.topY) {
        return u.lift;
      }
    }
    return 0;
  }

  private resolveCollisions(pos: THREE.Vector3, radius: number): void {
    for (const w of SKYWARD_GALE_STAGES.wallPanels) {
      if (pos.y < w.baseY - 0.5 || pos.y > w.topY + 0.2) continue;
      if (Math.abs(pos.z - w.cz) <= w.halfLen + radius) {
        const dx = pos.x - w.cx;
        const minSep = w.halfThick + radius;
        if (Math.abs(dx) < minSep) {
          pos.x = w.cx + (dx >= 0 ? minSep : -minSep);
        }
      }
    }
    const ap = SKYWARD_GALE_STAGES.altarPos;
    if (pos.y < ap.y + 2.0) {
      const dx = pos.x - ap.x;
      const dz = pos.z - ap.z;
      const minD = 1.15 + radius;
      const d = Math.hypot(dx, dz);
      if (d > 0.001 && d < minD) {
        pos.x = ap.x + (dx / d) * minD;
        pos.z = ap.z + (dz / d) * minD;
      }
    }
  }

  private findWallRunWall(
    pos: THREE.Vector3,
    moveDirX: number,
    moveDirZ: number,
    radius: number,
    outHit: ClimbHitInfo
  ): boolean {
    for (const w of SKYWARD_GALE_STAGES.wallPanels) {
      if (pos.y < w.baseY - 0.4 || pos.y > w.topY + 0.3) continue;
      if (Math.abs(pos.z - w.cz) > w.halfLen + 0.6) continue;
      const faceX = w.cx + w.normX * w.halfThick;
      const distToFace = (pos.x - faceX) * w.normX;
      if (distToFace >= -0.25 && distToFace <= radius + 1.15) {
        // Check moving somewhat parallel along Z
        if (Math.abs(moveDirX * w.normX + moveDirZ * w.normZ) < 0.78) {
          outHit.normalX = w.normX;
          outHit.normalZ = w.normZ;
          outHit.wallX = faceX + w.normX * (radius + 0.06);
          outHit.wallZ = pos.z;
          outHit.topY = w.topY;
          return true;
        }
      }
    }
    return false;
  }

  public update(
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    _playerYaw: number,
    _camera: THREE.PerspectiveCamera,
    _contactShadows: ContactShadows
  ): void {
    this.simTime += dt;
    this.updraftTimeUniform.value = this.simTime;

    // Move marble platforms deterministically
    for (let i = 0; i < SKYWARD_GALE_STAGES.movingPlatforms.length; i++) {
      const mp = SKYWARD_GALE_STAGES.movingPlatforms[i];
      this.movingPrevX[i] = this.movingCurX[i];
      this.movingPrevZ[i] = this.movingCurZ[i];
      const s = Math.sin(this.simTime * mp.speed + mp.phase);
      const nx = mp.baseX + s * mp.ampX;
      const nz = mp.baseZ + s * mp.ampZ;
      this.movingCurX[i] = nx;
      this.movingCurZ[i] = nz;
      this.movingMeshes[i].position.set(nx, mp.baseY - mp.thickness * 0.5, nz);
    }

    // Animate updraft lift rings
    for (let i = 0; i < SKYWARD_GALE_STAGES.updrafts.length; i++) {
      const u = SKYWARD_GALE_STAGES.updrafts[i];
      const phase = ((elapsed * 0.75 + i * 0.45) % 1 + 1) % 1;
      this.updraftRings[i].position.y = u.baseY + phase * (u.topY - u.baseY);
    }

    // Update checkpoints
    for (const s of SKYWARD_GALE_STAGES.slabs) {
      if (!s.isCheckpoint || s.checkpointIdx === undefined) continue;
      if (s.checkpointIdx > this.activeCheckpointIdx) {
        if (Math.hypot(playerPos.x - s.x, playerPos.z - s.z) <= 3.8 && Math.abs(playerPos.y - s.y) < 3.0) {
          this.activeCheckpointIdx = s.checkpointIdx;
          this.audio.playShardPickup(s.checkpointIdx, 3);
          nativeBridge.hapticLight();
        }
      }
    }
    for (const r of this.cpRings) {
      const active = this.activeCheckpointIdx >= r.idx;
      r.mat.color.setHex(active ? 0x67f59c : 0x67e8f9);
      r.mat.opacity = active ? 0.85 : 0.45;
    }

    // Animate Altar Crystal & Exit Ring
    this.altarCrystal.rotation.y = elapsed * 1.4;
    this.altarCrystal.position.y = SKYWARD_GALE_STAGES.altarPos.y + 2.15 + Math.sin(elapsed * 2.5) * 0.22;
    this.altarCrystal.visible = !this.relicClaimed;
    this.exitRing.rotation.z = elapsed * 0.65;

    // Check fall below current checkpoint -> return cleanly to last checkpoint
    const cp = this.getActiveCheckpointSlab();
    if (playerPos.y < cp.y - SKYWARD_GALE_FALL_MARGIN) {
      this.callbacks.onFallRespawn(cp.x, cp.y + 0.15, cp.z, Math.PI);
    }
  }

  private getActiveCheckpointSlab(): StaticSlabDef {
    for (const s of SKYWARD_GALE_STAGES.slabs) {
      if (s.isCheckpoint && s.checkpointIdx === this.activeCheckpointIdx) return s;
    }
    return SKYWARD_GALE_STAGES.slabs[0];
  }

  public getHudObjective(): { title: string; subtitle: string } {
    if (this.relicClaimed) {
      return { title: 'Shrine of the Skyward Gale', subtitle: 'Cleared · Step through the Exit Arch' };
    }
    const labels = [
      'Stage 1/4 · Ride the marble platform',
      'Stage 2/4 · Ride updraft & cross platform',
      'Stage 3/4 · Wall-run & glide across',
      'Stage 4/4 · Grapple to the Gale Crest Altar',
    ];
    return {
      title: 'Shrine of the Skyward Gale',
      subtitle: labels[Math.min(3, this.activeCheckpointIdx)],
    };
  }

  public getNearbyPrompt(playerPos: THREE.Vector3): ShrinePromptInfo | null {
    const ap = SKYWARD_GALE_STAGES.altarPos;
    if (
      !this.relicClaimed &&
      Math.hypot(playerPos.x - ap.x, playerPos.z - ap.z) <= 3.8 &&
      Math.abs(playerPos.y - ap.y) < 3.0
    ) {
      return { label: 'Claim Gale Crest', kind: 'altar' };
    }
    const ep = SKYWARD_GALE_STAGES.exitPos;
    if (
      Math.hypot(playerPos.x - ep.x, playerPos.z - ep.z) <= 3.2 &&
      Math.abs(playerPos.y - ep.y) < 3.0
    ) {
      return { label: 'Exit Shrine', kind: 'exit' };
    }
    return null;
  }

  public interact(playerPos: THREE.Vector3): void {
    const p = this.getNearbyPrompt(playerPos);
    if (!p) return;
    if (p.kind === 'altar' && !this.relicClaimed) {
      this.relicClaimed = true;
      this.callbacks.onClaimRelic();
    } else if (p.kind === 'exit') {
      this.callbacks.onRequestExit();
    }
  }

  public isCompleted(): boolean {
    return this.relicClaimed;
  }

  public getMovingPlatformPos(index: number): { x: number; z: number } | null {
    if (index < 0 || index >= this.movingCurX.length) return null;
    return { x: this.movingCurX[index], z: this.movingCurZ[index] };
  }

  public dispose(): void {
    for (const g of this.ownedGeoms) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    this.ownedGeoms.length = 0;
    this.ownedMats.length = 0;
    this.root.clear();
  }
}

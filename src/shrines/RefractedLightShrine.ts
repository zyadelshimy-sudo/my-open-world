import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type ProceduralTextureSet } from '../core/ProceduralTextures';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { type ContactShadows } from '../world/ContactShadows';
import {
  intersectSegmentAABBT,
  type ShrineChamber,
  type ShrinePhysicsEnv,
  type ShrinePromptInfo,
} from './ShrineTypes';
import {
  evaluateRefractedLightOptics,
  isSegmentBlockedByWalls,
  REFRACTED_LIGHT_ALTAR,
  REFRACTED_LIGHT_BEAM_Y,
  REFRACTED_LIGHT_EMITTER,
  REFRACTED_LIGHT_EXIT,
  REFRACTED_LIGHT_FLOOR_Y,
  REFRACTED_LIGHT_HALF_SIZE,
  REFRACTED_LIGHT_MIRRORS,
  REFRACTED_LIGHT_RELAY,
  REFRACTED_LIGHT_SANCTUM,
  REFRACTED_LIGHT_START_ANGLES,
  REFRACTED_LIGHT_SWITCHES,
  REFRACTED_LIGHT_WALLS,
} from './refractedLightMath';

interface ChamberArrow {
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

const MAX_CHAMBER_ARROWS = 8;
const MAX_BEAM_SEGMENTS = 5;

export interface RefractedLightCallbacks {
  alreadyCleared: boolean;
  onClaimRelic: () => void;
  onRequestExit: () => void;
}

/**
 * Shrine 2 — Refracted Light (Sunstone Canyon):
 * Golden sandstone solar chamber featuring 3 rotatable Mirror Pedestals (45° steps with
 * stone-scrape audio & safe haptics), Relay + Sanctum solar receivers, central wall occlusion,
 * and 2 elevated Sun Switches hit strictly by Sun Bow arrows. Reward: Solar Prism.
 */
export class RefractedLightShrine implements ShrineChamber {
  public readonly id = 'refracted_light' as const;
  public readonly root = new THREE.Group();
  public readonly fogColorHex = 0xd8a86a;
  public readonly fogDensity = 0.005;
  public readonly startPos = new THREE.Vector3(-8.4, REFRACTED_LIGHT_FLOOR_Y, 11.4);
  public readonly startYaw = Math.PI - 0.22;
  public readonly physicsEnv: ShrinePhysicsEnv;

  private readonly callbacks: RefractedLightCallbacks;
  private readonly audio: AudioManager;
  private readonly ownedGeoms: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];

  private readonly angles: [number, number, number] = [
    REFRACTED_LIGHT_START_ANGLES[0],
    REFRACTED_LIGHT_START_ANGLES[1],
    REFRACTED_LIGHT_START_ANGLES[2],
  ];
  private readonly mirrorGroups: THREE.Group[] = [];
  private readonly beamMeshes: THREE.Mesh[] = [];
  private readonly relayMat: THREE.MeshStandardMaterial;
  private readonly sanctumMat: THREE.MeshStandardMaterial;
  private readonly switchMats: THREE.MeshStandardMaterial[] = [];
  private readonly switchMeshes: THREE.Mesh[] = [];
  private readonly altarCrystal: THREE.Mesh;
  private readonly altarMat: THREE.MeshStandardMaterial;
  private readonly exitRing: THREE.Mesh;

  private readonly arrows: ChamberArrow[] = [];
  private readonly arrowMesh: THREE.InstancedMesh;
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly dummy = new THREE.Object3D();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  private relayLit = false;
  private sanctumLit = false;
  private switchHit: [boolean, boolean] = [false, false];
  private puzzleSolved = false;
  private relicClaimed: boolean;

  constructor(
    textures: ProceduralTextureSet,
    audio: AudioManager,
    callbacks: RefractedLightCallbacks
  ) {
    this.audio = audio;
    this.callbacks = callbacks;
    this.relicClaimed = callbacks.alreadyCleared;

    // --- Materials (tracked for dispose) ---
    const sandstoneMat = new THREE.MeshStandardMaterial({
      map: textures.sandstoneMap,
      normalMap: textures.sandstoneNormal,
      aoMap: textures.sandstoneAoRough,
      aoMapIntensity: 0.65,
      roughnessMap: textures.sandstoneAoRough,
      color: 0xfff4de,
      roughness: 0.92,
      metalness: 0.0,
    });
    const floorMat = new THREE.MeshStandardMaterial({
      map: textures.sandstoneMap,
      normalMap: textures.sandstoneNormal,
      aoMap: textures.sandstoneAoRough,
      aoMapIntensity: 0.55,
      roughnessMap: textures.sandstoneAoRough,
      color: 0xf8e6c6,
      roughness: 0.95,
      metalness: 0.0,
    });
    const goldMetalMat = new THREE.MeshStandardMaterial({
      color: 0xffc857,
      roughness: 0.25,
      metalness: 1.0,
    });
    const mirrorGlassMat = new THREE.MeshStandardMaterial({
      color: 0xe6f8ff,
      roughness: 0.08,
      metalness: 1.0,
      emissive: 0xffe49e,
      emissiveIntensity: 0.28,
    });
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffdf68,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.relayMat = new THREE.MeshStandardMaterial({
      color: 0x99703a,
      emissive: 0xffd04a,
      emissiveIntensity: 0.15,
      roughness: 0.4,
      metalness: 0.0,
    });
    this.sanctumMat = new THREE.MeshStandardMaterial({
      color: 0x99703a,
      emissive: 0xffd04a,
      emissiveIntensity: 0.15,
      roughness: 0.4,
      metalness: 0.0,
    });
    this.altarMat = new THREE.MeshStandardMaterial({
      color: 0xffdf6e,
      emissive: 0xffb82c,
      emissiveIntensity: 0.25,
      roughness: 0.25,
      metalness: 1.0,
    });
    const exitMat = new THREE.MeshBasicMaterial({ color: 0xffcf54, toneMapped: false });

    this.ownedMats.push(
      sandstoneMat,
      floorMat,
      goldMetalMat,
      mirrorGlassMat,
      beamMat,
      this.relayMat,
      this.sanctumMat,
      this.altarMat,
      exitMat
    );

    // --- 1. Floor (1 draw call) ---
    const floorSize = REFRACTED_LIGHT_HALF_SIZE * 2 + 1.2;
    const floorG = new THREE.BoxGeometry(floorSize, 1.0, floorSize);
    const fPos = floorG.attributes.position;
    const fNorm = floorG.attributes.normal;
    const uv = floorG.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      if (Math.abs(fNorm.getY(i)) > 0.5) {
        uv.setXY(i, fPos.getX(i) / 4.8, fPos.getZ(i) / 4.8);
      } else {
        uv.setXY(i, (fPos.getX(i) + fPos.getZ(i)) / 4.8, fPos.getY(i) / 4.8);
      }
    }
    this.ownedGeoms.push(floorG);
    const floorMesh = new THREE.Mesh(floorG, floorMat);
    floorMesh.position.set(0, REFRACTED_LIGHT_FLOOR_Y - 0.5, 0);
    floorMesh.receiveShadow = true;
    this.root.add(floorMesh);

    // --- 2. Merged walls + pedestals + emitter base + altar base (1 draw call) ---
    const wallParts: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const pushBox = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const pos = g.attributes.position;
      const norm = g.attributes.normal;
      const uAttr = g.attributes.uv;
      const tile = 4.2;
      for (let i = 0; i < pos.count; i++) {
        const ax = Math.abs(norm.getX(i));
        const ay = Math.abs(norm.getY(i));
        if (ay > 0.5) {
          uAttr.setXY(i, (pos.getX(i) + x) / tile, (pos.getZ(i) + z) / tile);
        } else if (ax > 0.5) {
          uAttr.setXY(i, (pos.getZ(i) + z) / tile, (pos.getY(i) + y) / tile);
        } else {
          uAttr.setXY(i, (pos.getX(i) + x) / tile, (pos.getY(i) + y) / tile);
        }
      }
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      g.applyMatrix4(dummy.matrix);
      wallParts.push(g);
    };
    for (const w of REFRACTED_LIGHT_WALLS) {
      pushBox(
        (w.minX + w.maxX) * 0.5,
        (w.minY + w.maxY) * 0.5,
        (w.minZ + w.maxZ) * 0.5,
        w.maxX - w.minX,
        w.maxY - w.minY,
        w.maxZ - w.minZ
      );
    }
    pushBox(REFRACTED_LIGHT_EMITTER.x, REFRACTED_LIGHT_FLOOR_Y + 1.2, REFRACTED_LIGHT_EMITTER.z, 1.6, 2.4, 1.6);
    pushBox(REFRACTED_LIGHT_RELAY.x, REFRACTED_LIGHT_FLOOR_Y + 0.9, REFRACTED_LIGHT_RELAY.z, 1.2, 1.8, 1.2);
    pushBox(REFRACTED_LIGHT_SANCTUM.x, REFRACTED_LIGHT_FLOOR_Y + 0.9, REFRACTED_LIGHT_SANCTUM.z, 1.4, 1.8, 1.4);
    for (const m of REFRACTED_LIGHT_MIRRORS) {
      pushBox(m.x, REFRACTED_LIGHT_FLOOR_Y + 0.7, m.z, 1.6, 1.4, 1.6);
    }
    pushBox(REFRACTED_LIGHT_ALTAR.x, REFRACTED_LIGHT_ALTAR.y + 0.55, REFRACTED_LIGHT_ALTAR.z, 2.2, 1.1, 2.2);
    // Exit frame
    pushBox(REFRACTED_LIGHT_EXIT.x - 1.9, REFRACTED_LIGHT_FLOOR_Y + 2.2, REFRACTED_LIGHT_EXIT.z, 0.7, 4.4, 0.7);
    pushBox(REFRACTED_LIGHT_EXIT.x + 1.9, REFRACTED_LIGHT_FLOOR_Y + 2.2, REFRACTED_LIGHT_EXIT.z, 0.7, 4.4, 0.7);
    pushBox(REFRACTED_LIGHT_EXIT.x, REFRACTED_LIGHT_FLOOR_Y + 4.5, REFRACTED_LIGHT_EXIT.z, 4.5, 0.7, 0.9);

    const wallMerged = mergeGeometries(wallParts, false);
    for (const p of wallParts) p.dispose();
    if (wallMerged) {
      wallMerged.computeVertexNormals();
      this.ownedGeoms.push(wallMerged);
      const wallMesh = new THREE.Mesh(wallMerged, sandstoneMat);
      wallMesh.receiveShadow = true;
      wallMesh.castShadow = false;
      this.root.add(wallMesh);
    }

    // --- 3. Emitter glowing core, Relay & Sanctum receivers ---
    const orbG = new THREE.OctahedronGeometry(0.62, 0);
    this.ownedGeoms.push(orbG);
    const emitterCore = new THREE.Mesh(orbG, beamMat);
    emitterCore.position.set(REFRACTED_LIGHT_EMITTER.x, REFRACTED_LIGHT_BEAM_Y, REFRACTED_LIGHT_EMITTER.z);
    this.root.add(emitterCore);

    const relayOrb = new THREE.Mesh(orbG, this.relayMat);
    relayOrb.position.set(REFRACTED_LIGHT_RELAY.x, REFRACTED_LIGHT_BEAM_Y, REFRACTED_LIGHT_RELAY.z);
    this.root.add(relayOrb);

    const sanctumOrb = new THREE.Mesh(orbG, this.sanctumMat);
    sanctumOrb.position.set(REFRACTED_LIGHT_SANCTUM.x, REFRACTED_LIGHT_BEAM_Y, REFRACTED_LIGHT_SANCTUM.z);
    this.root.add(sanctumOrb);

    // --- 4. 3 Rotatable Mirror Pedestals (45° steps) ---
    const frameG = new THREE.BoxGeometry(0.24, 2.0, 2.2);
    const paneG = new THREE.BoxGeometry(0.08, 1.65, 1.85);
    this.ownedGeoms.push(frameG, paneG);
    for (let i = 0; i < REFRACTED_LIGHT_MIRRORS.length; i++) {
      const m = REFRACTED_LIGHT_MIRRORS[i];
      const grp = new THREE.Group();
      grp.position.set(m.x, REFRACTED_LIGHT_BEAM_Y, m.z);
      const back = new THREE.Mesh(frameG, goldMetalMat);
      back.position.x = -0.14;
      const pane = new THREE.Mesh(paneG, mirrorGlassMat);
      pane.position.x = 0.04;
      grp.add(back, pane);
      this.root.add(grp);
      this.mirrorGroups.push(grp);
    }

    // --- 5. Pooled solar beam segments (5 max) ---
    const beamG = new THREE.CylinderGeometry(0.16, 0.16, 1.0, 8, 1, true);
    this.ownedGeoms.push(beamG);
    for (let i = 0; i < MAX_BEAM_SEGMENTS; i++) {
      const bm = new THREE.Mesh(beamG, beamMat);
      bm.visible = false;
      this.root.add(bm);
      this.beamMeshes.push(bm);
    }

    // --- 6. 2 Elevated Sun Switches (hit strictly by Sun Bow arrows, never through walls) ---
    const swG = new THREE.OctahedronGeometry(0.95, 0);
    this.ownedGeoms.push(swG);
    for (let i = 0; i < REFRACTED_LIGHT_SWITCHES.length; i++) {
      const sw = REFRACTED_LIGHT_SWITCHES[i];
      const mat = new THREE.MeshStandardMaterial({
        color: 0xcc7e36,
        emissive: 0xffaa22,
        emissiveIntensity: 0.45,
        roughness: 0.35,
        metalness: 1.0,
      });
      this.ownedMats.push(mat);
      this.switchMats.push(mat);
      const mesh = new THREE.Mesh(swG, mat);
      mesh.position.set(sw.x, sw.y, sw.z);
      this.root.add(mesh);
      this.switchMeshes.push(mesh);
    }

    // --- 7. Chamber-pooled Sun Bow arrows ---
    const arrowG = new THREE.CylinderGeometry(0.06, 0.02, 1.6, 5);
    this.ownedGeoms.push(arrowG);
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0xffe878, toneMapped: false });
    this.ownedMats.push(arrowMat);
    this.arrowMesh = new THREE.InstancedMesh(arrowG, arrowMat, MAX_CHAMBER_ARROWS);
    this.arrowMesh.frustumCulled = false;
    this.arrowMesh.visible = false;
    for (let i = 0; i < MAX_CHAMBER_ARROWS; i++) {
      this.arrows.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, charged: false });
      this.arrowMesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.arrowMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.arrowMesh);

    // --- 8. Solar Prism Altar Crystal & Exit Ring ---
    const crystalG = new THREE.OctahedronGeometry(0.68, 0);
    this.ownedGeoms.push(crystalG);
    this.altarCrystal = new THREE.Mesh(crystalG, this.altarMat);
    this.altarCrystal.position.set(REFRACTED_LIGHT_ALTAR.x, REFRACTED_LIGHT_ALTAR.y + 2.15, REFRACTED_LIGHT_ALTAR.z);
    this.root.add(this.altarCrystal);

    const exitRingG = new THREE.TorusGeometry(1.3, 0.11, 8, 24);
    this.ownedGeoms.push(exitRingG);
    this.exitRing = new THREE.Mesh(exitRingG, exitMat);
    this.exitRing.position.set(REFRACTED_LIGHT_EXIT.x, REFRACTED_LIGHT_FLOOR_Y + 2.15, REFRACTED_LIGHT_EXIT.z);
    this.root.add(this.exitRing);

    this.physicsEnv = {
      getFloorHeight: (x, z, curY) => {
        if (
          Math.abs(x) <= REFRACTED_LIGHT_HALF_SIZE + 0.5 &&
          Math.abs(z) <= REFRACTED_LIGHT_HALF_SIZE + 0.5 &&
          curY >= REFRACTED_LIGHT_FLOOR_Y - 1.2
        ) {
          return REFRACTED_LIGHT_FLOOR_Y;
        }
        return -9999;
      },
      resolveCollisions: (pos, radius) => this.resolveCollisions(pos, radius),
      getUpdraftLift: () => 0,
      getCarryDelta: (_pos, _dt, out) => out.set(0, 0, 0),
      getCameraFloorHeight: () => REFRACTED_LIGHT_FLOOR_Y,
      clipCameraPosition: (target, desiredPos, outPos) => {
        let bestT = 1.0;
        const dx = desiredPos.x - target.x;
        const dy = desiredPos.y - target.y;
        const dz = desiredPos.z - target.z;
        for (let i = 0; i < REFRACTED_LIGHT_WALLS.length; i++) {
          const w = REFRACTED_LIGHT_WALLS[i];
          const t = intersectSegmentAABBT(
            target.x, target.y, target.z,
            desiredPos.x, desiredPos.y, desiredPos.z,
            w.minX, w.maxX, w.minY, w.maxY, w.minZ, w.maxZ,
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
        const bound = REFRACTED_LIGHT_HALF_SIZE - 0.75;
        if (cx < -bound) cx = -bound;
        if (cx > bound) cx = bound;
        if (cz < -bound) cz = -bound;
        if (cz > bound) cz = bound;
        if (cy < REFRACTED_LIGHT_FLOOR_Y + 0.85) cy = REFRACTED_LIGHT_FLOOR_Y + 0.85;
        if (cy > REFRACTED_LIGHT_FLOOR_Y + 9.8) cy = REFRACTED_LIGHT_FLOOR_Y + 9.8;
        outPos.set(cx, cy, cz);
      },
    };

    this.recomputeOptics(false);
  }

  private resolveCollisions(pos: THREE.Vector3, radius: number): void {
    const limit = REFRACTED_LIGHT_HALF_SIZE - 0.55 - radius;
    if (pos.x < -limit) pos.x = -limit;
    if (pos.x > limit) pos.x = limit;
    if (pos.z < -limit) pos.z = -limit;
    if (pos.z > limit) pos.z = limit;

    // Central divider wall pushback
    const div = REFRACTED_LIGHT_WALLS[0];
    if (pos.y < div.maxY && pos.y + 1.5 > div.minY) {
      const exMinX = div.minX - radius;
      const exMaxX = div.maxX + radius;
      const exMinZ = div.minZ - radius;
      const exMaxZ = div.maxZ + radius;
      if (pos.x > exMinX && pos.x < exMaxX && pos.z > exMinZ && pos.z < exMaxZ) {
        const dL = pos.x - exMinX;
        const dR = exMaxX - pos.x;
        const dN = pos.z - exMinZ;
        const dS = exMaxZ - pos.z;
        const m = Math.min(dL, dR, dN, dS);
        if (m === dL) pos.x = exMinX;
        else if (m === dR) pos.x = exMaxX;
        else if (m === dN) pos.z = exMinZ;
        else pos.z = exMaxZ;
      }
    }

    // Mirror, relay, sanctum & altar pedestal circles
    const pushCircle = (cx: number, cz: number, r: number) => {
      const dx = pos.x - cx;
      const dz = pos.z - cz;
      const minD = r + radius;
      const d = Math.hypot(dx, dz);
      if (d > 0.001 && d < minD) {
        pos.x = cx + (dx / d) * minD;
        pos.z = cz + (dz / d) * minD;
      }
    };
    for (const m of REFRACTED_LIGHT_MIRRORS) pushCircle(m.x, m.z, 1.0);
    pushCircle(REFRACTED_LIGHT_EMITTER.x, REFRACTED_LIGHT_EMITTER.z, 1.0);
    pushCircle(REFRACTED_LIGHT_RELAY.x, REFRACTED_LIGHT_RELAY.z, 0.85);
    pushCircle(REFRACTED_LIGHT_SANCTUM.x, REFRACTED_LIGHT_SANCTUM.z, 0.9);
    pushCircle(REFRACTED_LIGHT_ALTAR.x, REFRACTED_LIGHT_ALTAR.z, 1.25);
  }

  public rotateMirror(index: number): void {
    if (index < 0 || index >= 3) return;
    this.angles[index] = ((this.angles[index] + 1) % 8) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
    this.audio.playStoneScrape();
    nativeBridge.hapticMedium();
    this.recomputeOptics(true);
  }

  public setMirrorAnglesForTest(a0: number, a1: number, a2: number): void {
    this.angles[0] = ((a0 % 8) + 8) % 8;
    this.angles[1] = ((a1 % 8) + 8) % 8;
    this.angles[2] = ((a2 % 8) + 8) % 8;
    this.recomputeOptics(true);
  }

  public getMirrorAngles(): [number, number, number] {
    return [this.angles[0], this.angles[1], this.angles[2]];
  }

  private recomputeOptics(playChime: boolean): void {
    for (let i = 0; i < 3; i++) {
      // Mirror local +X face points along normal n = (cos(theta), sin(theta)) in XZ
      // In Three.js rotation.y = -theta maps local +X -> (cos(theta), 0, sin(theta))!
      this.mirrorGroups[i].rotation.y = -this.angles[i] * (Math.PI / 4);
    }

    const prevRelay = this.relayLit;
    const prevSanctum = this.sanctumLit;
    const ev = evaluateRefractedLightOptics(this.angles);
    this.relayLit = ev.relayLit;
    this.sanctumLit = ev.sanctumLit;

    if (playChime && ((!prevRelay && this.relayLit) || (!prevSanctum && this.sanctumLit))) {
      this.audio.playSolarBeamLock();
      nativeBridge.hapticSuccess();
    }

    this.relayMat.emissiveIntensity = this.relayLit ? 1.8 : 0.15;
    this.sanctumMat.emissiveIntensity = this.sanctumLit ? 1.9 : 0.15;

    for (let i = 0; i < MAX_BEAM_SEGMENTS; i++) {
      const bm = this.beamMeshes[i];
      if (i >= ev.segments.length) {
        bm.visible = false;
        continue;
      }
      const s = ev.segments[i];
      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const dz = s.bz - s.az;
      const len = Math.hypot(dx, dy, dz);
      if (len < 0.05) {
        bm.visible = false;
        continue;
      }
      bm.visible = true;
      bm.position.set((s.ax + s.bx) * 0.5, (s.ay + s.by) * 0.5, (s.az + s.bz) * 0.5);
      this.tmpDir.set(dx / len, dy / len, dz / len);
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
      bm.quaternion.copy(this.tmpQuat);
      bm.scale.set(1, len, 1);
    }

    this.checkPuzzleSolved();
  }

  private checkPuzzleSolved(): void {
    const solved = this.relayLit && this.sanctumLit && this.switchHit[0] && this.switchHit[1];
    if (solved && !this.puzzleSolved) {
      this.puzzleSolved = true;
      this.audio.playStoryFanfare();
      nativeBridge.hapticSuccess();
    }
    this.altarMat.emissiveIntensity = this.relicClaimed ? 0.3 : this.puzzleSolved ? 1.85 : 0.22;
  }

  public getSoftLockTarget(
    playerPos: THREE.Vector3,
    fwdX: number,
    fwdZ: number,
    outPos: THREE.Vector3,
    maxRange = 36.0
  ): boolean {
    let bestIdx = -1;
    let bestScore = Infinity;
    const eyeY = playerPos.y + 1.32;
    for (let i = 0; i < REFRACTED_LIGHT_SWITCHES.length; i++) {
      if (this.switchHit[i]) continue;
      const sw = REFRACTED_LIGHT_SWITCHES[i];
      const dx = sw.x - playerPos.x;
      const dy = sw.y - eyeY;
      const dz = sw.z - playerPos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxRange || dist < 1.0) continue;
      const hLen = Math.hypot(dx, dz) || 1;
      const dot = (dx * fwdX + dz * fwdZ) / hLen;
      if (dot < 0.32) continue;
      // Never soft-lock through sandstone walls!
      if (isSegmentBlockedByWalls(playerPos.x, eyeY, playerPos.z, sw.x, sw.y, sw.z, REFRACTED_LIGHT_WALLS)) {
        continue;
      }
      const score = dist * (1.3 - dot * 0.5);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return false;
    const target = REFRACTED_LIGHT_SWITCHES[bestIdx];
    outPos.set(target.x, target.y, target.z);
    return true;
  }

  public onSolarArrow(
    origin: THREE.Vector3,
    dx: number,
    dy: number,
    dz: number,
    charged: boolean,
    _damageMult: number
  ): void {
    const slot = this.arrows.find((a) => !a.active);
    if (!slot) return;
    const speed = charged ? 44.0 : 34.0;
    slot.active = true;
    slot.x = origin.x;
    slot.y = origin.y;
    slot.z = origin.z;
    slot.vx = dx * speed;
    slot.vy = dy * speed;
    slot.vz = dz * speed;
    slot.life = 2.0;
    slot.charged = charged;
  }

  public update(
    dt: number,
    elapsed: number,
    _playerPos: THREE.Vector3,
    _playerYaw: number,
    _camera: THREE.PerspectiveCamera,
    _contactShadows: ContactShadows
  ): void {
    // Update chamber-pooled solar arrows with continuous wall occlusion checks
    let anyArrow = false;
    for (let i = 0; i < MAX_CHAMBER_ARROWS; i++) {
      const a = this.arrows[i];
      if (!a.active) continue;
      a.life -= dt;
      if (a.life <= 0) {
        a.active = false;
        this.arrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      const prevX = a.x;
      const prevY = a.y;
      const prevZ = a.z;
      a.x += a.vx * dt;
      a.y += a.vy * dt;
      a.z += a.vz * dt;
      a.vy -= (a.charged ? 2.0 : 3.6) * dt;

      // Wall occlusion FIRST — arrows NEVER pass through central or perimeter sandstone walls!
      if (
        a.y <= REFRACTED_LIGHT_FLOOR_Y + 0.05 ||
        isSegmentBlockedByWalls(prevX, prevY, prevZ, a.x, a.y, a.z, REFRACTED_LIGHT_WALLS)
      ) {
        a.active = false;
        this.arrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      let hitSwitch = false;
      for (let s = 0; s < REFRACTED_LIGHT_SWITCHES.length; s++) {
        if (this.switchHit[s]) continue;
        const sw = REFRACTED_LIGHT_SWITCHES[s];
        const sx = a.x - sw.x;
        const sy = a.y - sw.y;
        const sz = a.z - sw.z;
        if (sx * sx + sy * sy + sz * sz <= (sw.radius + 0.55) * (sw.radius + 0.55)) {
          this.switchHit[s] = true;
          this.switchMats[s].emissive.setHex(0x66ff99);
          this.switchMats[s].emissiveIntensity = 1.85;
          this.audio.playSwitchHit();
          nativeBridge.hapticSuccess();
          this.checkPuzzleSolved();
          hitSwitch = true;
          break;
        }
      }
      if (hitSwitch) {
        a.active = false;
        this.arrowMesh.setMatrixAt(i, this.zeroMatrix);
        continue;
      }

      anyArrow = true;
      this.tmpDir.set(a.vx, a.vy, a.vz).normalize();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
      this.dummy.position.set(a.x, a.y, a.z);
      this.dummy.quaternion.copy(this.tmpQuat);
      this.dummy.scale.setScalar(a.charged ? 1.3 : 1.0);
      this.dummy.updateMatrix();
      this.arrowMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.arrowMesh.visible = anyArrow;
    if (anyArrow) this.arrowMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.switchMeshes.length; i++) {
      this.switchMeshes[i].rotation.y = elapsed * (this.switchHit[i] ? 3.2 : 1.1) + i;
    }

    this.altarCrystal.rotation.y = elapsed * 1.4;
    this.altarCrystal.position.y = REFRACTED_LIGHT_ALTAR.y + 2.15 + Math.sin(elapsed * 2.5) * 0.2;
    this.altarCrystal.visible = this.puzzleSolved && !this.relicClaimed;
    this.exitRing.rotation.z = elapsed * 0.65;
  }

  public getHudObjective(): { title: string; subtitle: string } {
    if (this.relicClaimed) {
      return { title: 'Shrine of Refracted Light', subtitle: 'Cleared · Step through the Exit Arch' };
    }
    if (this.puzzleSolved) {
      return { title: 'Shrine of Refracted Light', subtitle: 'Altar Unsealed · Claim the Solar Prism!' };
    }
    const beamsDone = (this.relayLit ? 1 : 0) + (this.sanctumLit ? 1 : 0);
    const swDone = (this.switchHit[0] ? 1 : 0) + (this.switchHit[1] ? 1 : 0);
    return {
      title: 'Shrine of Refracted Light',
      subtitle: `Receivers ${beamsDone}/2 · Sun Switches ${swDone}/2 (Sun Bow)`,
    };
  }

  public getNearbyPrompt(playerPos: THREE.Vector3): ShrinePromptInfo | null {
    for (let i = 0; i < REFRACTED_LIGHT_MIRRORS.length; i++) {
      const m = REFRACTED_LIGHT_MIRRORS[i];
      if (Math.hypot(playerPos.x - m.x, playerPos.z - m.z) <= 3.6) {
        return { label: `Rotate Mirror ${i + 1} (45°)`, kind: 'interact' };
      }
    }
    if (
      this.puzzleSolved &&
      !this.relicClaimed &&
      Math.hypot(playerPos.x - REFRACTED_LIGHT_ALTAR.x, playerPos.z - REFRACTED_LIGHT_ALTAR.z) <= 3.8
    ) {
      return { label: 'Claim Solar Prism', kind: 'altar' };
    }
    if (Math.hypot(playerPos.x - REFRACTED_LIGHT_EXIT.x, playerPos.z - REFRACTED_LIGHT_EXIT.z) <= 3.4) {
      return { label: 'Exit Shrine', kind: 'exit' };
    }
    return null;
  }

  public interact(playerPos: THREE.Vector3): void {
    for (let i = 0; i < REFRACTED_LIGHT_MIRRORS.length; i++) {
      const m = REFRACTED_LIGHT_MIRRORS[i];
      if (Math.hypot(playerPos.x - m.x, playerPos.z - m.z) <= 3.6) {
        this.rotateMirror(i);
        return;
      }
    }
    if (
      this.puzzleSolved &&
      !this.relicClaimed &&
      Math.hypot(playerPos.x - REFRACTED_LIGHT_ALTAR.x, playerPos.z - REFRACTED_LIGHT_ALTAR.z) <= 3.8
    ) {
      this.relicClaimed = true;
      this.altarMat.emissiveIntensity = 0.3;
      this.callbacks.onClaimRelic();
      return;
    }
    if (Math.hypot(playerPos.x - REFRACTED_LIGHT_EXIT.x, playerPos.z - REFRACTED_LIGHT_EXIT.z) <= 3.4) {
      this.callbacks.onRequestExit();
    }
  }

  public getPuzzleState() {
    return {
      angles: this.getMirrorAngles(),
      relayLit: this.relayLit,
      sanctumLit: this.sanctumLit,
      switchHit: [...this.switchHit] as [boolean, boolean],
      puzzleSolved: this.puzzleSolved,
      relicClaimed: this.relicClaimed,
    };
  }

  public isCompleted(): boolean {
    return this.relicClaimed;
  }

  public dispose(): void {
    for (const g of this.ownedGeoms) g.dispose();
    for (const m of this.ownedMats) m.dispose();
    this.ownedGeoms.length = 0;
    this.ownedMats.length = 0;
    this.root.clear();
  }
}

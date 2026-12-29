import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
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
import { SKY_ISLANDS } from './SkyIslands';

export interface GrappleAnchor {
  id: string;
  x: number;
  y: number;
  z: number;
  region: 'emerald' | 'sunstone' | 'frostpeak' | 'skybound';
}

const ANCHOR_CULL_DIST_SQ = 96 * 96;
export const GRAPPLE_MAX_RANGE = 34.0;
const GRAPPLE_MIN_RANGE = 3.2;

function buildAnchorGeometry(): THREE.BufferGeometry {
  const dummy = new THREE.Object3D();
  const parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: number }> = [];

  const coreG = new THREE.OctahedronGeometry(0.56, 0);
  dummy.position.set(0, 0, 0);
  dummy.rotation.set(0, 0, 0);
  dummy.scale.set(0.72, 1.38, 0.72);
  dummy.updateMatrix();
  parts.push({ geometry: coreG, matrix: dummy.matrix.clone(), color: 0x8efeff });

  const ringG = new THREE.TorusGeometry(0.86, 0.065, 5, 16);
  dummy.position.set(0, 0, 0);
  dummy.rotation.set(Math.PI * 0.42, 0.25, 0);
  dummy.scale.set(1, 1, 1);
  dummy.updateMatrix();
  parts.push({ geometry: ringG, matrix: dummy.matrix.clone(), color: 0x3ef2e6 });

  const shardG = new THREE.OctahedronGeometry(0.18, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    dummy.position.set(Math.cos(a) * 0.92, Math.sin(a * 2) * 0.16, Math.sin(a) * 0.92);
    dummy.rotation.set(0, a, 0.35);
    dummy.scale.set(0.65, 1.25, 0.65);
    dummy.updateMatrix();
    parts.push({ geometry: shardG, matrix: dummy.matrix.clone(), color: 0xd4ffff });
  }

  const prepared: THREE.BufferGeometry[] = [];
  const col = new THREE.Color();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal') g.deleteAttribute(key);
    }
    const vertCount = g.attributes.position.count;
    const arr = new Float32Array(vertCount * 3);
    col.setHex(p.color);
    for (let v = 0; v < vertCount; v++) {
      arr[v * 3] = col.r;
      arr[v * 3 + 1] = col.g;
      arr[v * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    prepared.push(g);
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
  coreG.dispose();
  ringG.dispose();
  shardG.dispose();

  if (!merged) {
    throw new Error('Failed to build GrappleAnchor geometry');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Wind-Hook Grapple Tether system:
 * - 26 glowing cyan Wind Anchor Crystals placed on cliff overhangs, Watchtower ledges,
 *   Sunstone Canyon arches, Frostpeak crags, and Floating Sky Island undersides/edges.
 * - Strictly 1 InstancedMesh for all 26 crystals (distance-culled cleanly to 0 draw calls when far),
 *   1 floating lock-on diamond mesh (0 draw calls when no anchor is within 34m ahead of camera),
 *   and 1 glowing cyan energy tether beam (0 draw calls when not actively zipping).
 * - Zero PointLights, zero per-frame allocations.
 */
export class GrappleSystem {
  public readonly anchors: GrappleAnchor[];

  private readonly crystalMesh: THREE.InstancedMesh;
  private readonly lockDiamond: THREE.Mesh;
  private readonly tetherBeam: THREE.Mesh;
  private readonly tetherMat: THREE.MeshBasicMaterial;

  private lockedIndex = -1;
  private overrideAnchors: GrappleAnchor[] | null = null;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly camFwd = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpDiff = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly colIdle = new THREE.Color(0x98ffff);
  private readonly colLocked = new THREE.Color(0xffffff);

  constructor(scene: THREE.Scene) {
    const wtY = getTerrainHeight(LANDMARK_X, LANDMARK_Z);
    const sunY = getTerrainHeight(SUNSTONE_X, SUNSTONE_Z);
    const frostY = getTerrainHeight(FROSTPEAK_X, FROSTPEAK_Z);

    const groundLift = (x: number, z: number, h: number): number =>
      Math.max(getTerrainHeight(x, z), WATER_LEVEL) + h;

    const gale = SKY_ISLANDS[0];
    const moss = SKY_ISLANDS[1];
    const zephyr = SKY_ISLANDS[2];
    const aether = SKY_ISLANDS[3];
    const sanctuary = SKY_ISLANDS[4];
    const starspire = SKY_ISLANDS[5];

    this.anchors = [
      // --- Emerald Coast Cliffs & Watchtower Ledges (8 anchors) ---
      { id: 'wt_cliff_1', x: 14.0, y: groundLift(14.0, -45.0, 7.6), z: -45.0, region: 'emerald' },
      { id: 'wt_cliff_2', x: 11.5, y: groundLift(11.5, -62.0, 10.6), z: -62.0, region: 'emerald' },
      { id: 'wt_cliff_3', x: 21.0, y: groundLift(21.0, -74.0, 11.8), z: -74.0, region: 'emerald' },
      { id: 'wt_ledge_sw', x: LANDMARK_X - 4.4, y: wtY + 12.2, z: LANDMARK_Z + 4.4, region: 'emerald' },
      { id: 'wt_ledge_nw', x: LANDMARK_X - 4.8, y: wtY + 19.0, z: LANDMARK_Z - 4.6, region: 'emerald' },
      { id: 'wt_ledge_e', x: LANDMARK_X + 6.4, y: wtY + 18.6, z: LANDMARK_Z + 0.6, region: 'emerald' },
      { id: 'emerald_west_bluff', x: -34.0, y: groundLift(-34.0, -36.0, 9.8), z: -36.0, region: 'emerald' },
      { id: 'emerald_east_crag', x: 54.0, y: groundLift(54.0, -34.0, 9.4), z: -34.0, region: 'emerald' },

      // --- Sunstone Canyon Arches & Desert Overhangs (8 anchors) ---
      { id: 'sun_arch_1', x: 118.0, y: groundLift(118.0, 128.0, 11.2), z: 128.0, region: 'sunstone' },
      { id: 'sun_overhang_1', x: 132.0, y: groundLift(132.0, 137.0, 13.2), z: 137.0, region: 'sunstone' },
      { id: 'sun_hero_arch', x: SUNSTONE_X, y: sunY + 11.4, z: SUNSTONE_Z, region: 'sunstone' },
      { id: 'sun_obelisk_crown', x: SUNSTONE_X + 7.4, y: sunY + 13.8, z: SUNSTONE_Z - 1.8, region: 'sunstone' },
      { id: 'sun_arch_2', x: 166.0, y: groundLift(166.0, 162.0, 12.2), z: 162.0, region: 'sunstone' },
      { id: 'sun_arch_3', x: 150.0, y: groundLift(150.0, 178.0, 12.6), z: 178.0, region: 'sunstone' },
      { id: 'sun_west_mesa', x: 122.0, y: groundLift(122.0, 166.0, 11.5), z: 166.0, region: 'sunstone' },
      { id: 'sun_north_arch', x: 168.0, y: groundLift(168.0, 124.0, 11.2), z: 124.0, region: 'sunstone' },

      // --- Floating Sky Islands Undersides & Rim Edges (7 anchors) ---
      { id: 'sky_gale_under', x: gale.x + 9.8, y: gale.topY - 1.8, z: gale.z + 7.8, region: 'skybound' },
      { id: 'sky_moss_edge', x: moss.x + 10.2, y: moss.topY + 1.4, z: moss.z - 1.2, region: 'skybound' },
      { id: 'sky_zephyr_under', x: zephyr.x + 10.2, y: zephyr.topY - 1.4, z: zephyr.z + 8.4, region: 'skybound' },
      { id: 'sky_aether_arch', x: aether.x - 3.6, y: aether.topY + 5.2, z: aether.z + 4.4, region: 'skybound' },
      { id: 'sky_sanctuary_under', x: sanctuary.x - 13.6, y: sanctuary.topY - 1.5, z: sanctuary.z - 1.2, region: 'skybound' },
      { id: 'sky_sanctuary_halo', x: sanctuary.x, y: sanctuary.topY + 8.6, z: sanctuary.z, region: 'skybound' },
      { id: 'sky_starspire_edge', x: starspire.x - 10.4, y: starspire.topY + 1.4, z: starspire.z - 2.0, region: 'skybound' },

      // --- Frostpeak Alpine Crags & Shrine (3 anchors) ---
      { id: 'frost_ridge_low', x: -74.0, y: groundLift(-74.0, -142.0, 11.5), z: -142.0, region: 'frostpeak' },
      { id: 'frost_ridge_mid', x: -94.0, y: groundLift(-94.0, -166.0, 12.2), z: -166.0, region: 'frostpeak' },
      { id: 'frost_shrine_crown', x: FROSTPEAK_X, y: frostY + 9.2, z: FROSTPEAK_Z, region: 'frostpeak' },
    ];

    // 1. All 26 glowing cyan Wind Anchor Crystals in 1 InstancedMesh (distance-culled cleanly)
    const crystalGeom = buildAnchorGeometry();
    const crystalMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: false,
    });
    this.crystalMesh = new THREE.InstancedMesh(crystalGeom, crystalMat, this.anchors.length);
    this.crystalMesh.frustumCulled = false;
    this.crystalMesh.visible = false;
    for (let i = 0; i < this.anchors.length; i++) {
      this.crystalMesh.setMatrixAt(i, this.zeroMatrix);
      this.crystalMesh.setColorAt(i, this.colIdle);
    }
    this.crystalMesh.instanceMatrix.needsUpdate = true;
    if (this.crystalMesh.instanceColor) this.crystalMesh.instanceColor.needsUpdate = true;
    freezeStaticObject(this.crystalMesh);
    scene.add(this.crystalMesh);

    // 2. Sleek Floating Lock-On Diamond Reticle with dark contrast rim for snow/sand readability (0 draw calls when none locked)
    const bakeColoredRing = (
      innerR: number,
      outerR: number,
      segs: number,
      zOff: number,
      hex: number
    ): THREE.BufferGeometry => {
      const g = new THREE.RingGeometry(innerR, outerR, segs).toNonIndexed();
      g.translate(0, 0, zOff);
      const vCount = g.attributes.position.count;
      const arr = new Float32Array(vCount * 3);
      const col = new THREE.Color(hex);
      for (let v = 0; v < vCount; v++) {
        arr[v * 3] = col.r;
        arr[v * 3 + 1] = col.g;
        arr[v * 3 + 2] = col.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const outerBack = bakeColoredRing(0.68, 0.86, 4, -0.002, 0x071a26);
    const outerFront = bakeColoredRing(0.73, 0.81, 4, 0.002, 0x52f8ff);
    const innerBack = bakeColoredRing(0.24, 0.36, 4, -0.002, 0x071a26);
    const innerFront = bakeColoredRing(0.28, 0.33, 4, 0.002, 0xb8ffff);
    const diamondMerged = mergeGeometries([outerBack, innerBack, outerFront, innerFront], false);
    outerBack.dispose();
    outerFront.dispose();
    innerBack.dispose();
    innerFront.dispose();
    const diamondMat = new THREE.MeshBasicMaterial({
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
    this.lockDiamond = new THREE.Mesh(diamondMerged ?? new THREE.RingGeometry(0.68, 0.82, 4), diamondMat);
    this.lockDiamond.visible = false;
    this.lockDiamond.renderOrder = 10;
    scene.add(this.lockDiamond);

    // 3. Glowing Cyan Energy Tether Beam (stretched cylinder from explorer to anchor while zipping)
    const tetherGeom = new THREE.CylinderGeometry(0.055, 0.085, 1.0, 6, 1, true);
    this.tetherMat = new THREE.MeshBasicMaterial({
      color: 0x62fbff,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.tetherBeam = new THREE.Mesh(tetherGeom, this.tetherMat);
    this.tetherBeam.visible = false;
    this.tetherBeam.renderOrder = 6;
    scene.add(this.tetherBeam);
  }

  public setOverrideAnchors(anchors: GrappleAnchor[] | null): void {
    this.overrideAnchors = anchors;
    this.lockedIndex = -1;
    this.lockDiamond.visible = false;
    this.tetherBeam.visible = false;
  }

  public hasLockedTarget(): boolean {
    return this.lockedIndex >= 0;
  }

  public getLockedAnchorPosition(outPos: THREE.Vector3): boolean {
    const active = this.overrideAnchors ?? this.anchors;
    if (this.lockedIndex < 0 || this.lockedIndex >= active.length) return false;
    const a = active[this.lockedIndex];
    outPos.set(a.x, a.y, a.z);
    return true;
  }

  public getAnchorById(id: string): GrappleAnchor | undefined {
    const active = this.overrideAnchors ?? this.anchors;
    for (let i = 0; i < active.length; i++) {
      if (active[i].id === id) return active[i];
    }
    return undefined;
  }

  /**
   * Updates distance-culled Wind Anchor Crystals, camera-ahead lock-on diamond (<= 34m),
   * and live glowing energy tether beam with zero per-frame allocations.
   */
  public update(
    playerPos: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    elapsedTime: number,
    isGrappling: boolean,
    grappleTargetPos: THREE.Vector3,
    lockDisabled: boolean,
    tetherStartPos?: THREE.Vector3
  ): void {
    const active = this.overrideAnchors ?? this.anchors;
    camera.getWorldDirection(this.camFwd);
    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;

    let visCount = 0;
    let bestIdx = -1;
    let bestScore = Infinity;

    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      const dx = a.x - playerPos.x;
      const dy = a.y - (playerPos.y + 1.2);
      const dz = a.z - playerPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq > ANCHOR_CULL_DIST_SQ) {
        continue;
      }

      const bob = Math.sin(elapsedTime * 2.5 + i * 0.9) * 0.22;
      const isCurrentLocked = i === this.lockedIndex;
      const pulse = isCurrentLocked
        ? 1.18 + Math.sin(elapsedTime * 9.0) * 0.1
        : 1.0 + Math.sin(elapsedTime * 3.4 + i) * 0.05;

      this.dummy.position.set(a.x, a.y + bob, a.z);
      this.dummy.rotation.set(0, elapsedTime * 1.35 + i * 0.6, Math.sin(elapsedTime * 1.8 + i) * 0.12);
      this.dummy.scale.setScalar(pulse);
      this.dummy.updateMatrix();
      this.crystalMesh.setMatrixAt(visCount, this.dummy.matrix);
      this.crystalMesh.setColorAt(visCount, isCurrentLocked ? this.colLocked : this.colIdle);
      visCount++;

      // Lock-on eligibility: within 34m of explorer and roughly ahead of camera
      if (
        !lockDisabled &&
        !isGrappling &&
        distSq <= GRAPPLE_MAX_RANGE * GRAPPLE_MAX_RANGE &&
        distSq >= GRAPPLE_MIN_RANGE * GRAPPLE_MIN_RANGE
      ) {
        const cdx = a.x - camX;
        const cdy = a.y - camY;
        const cdz = a.z - camZ;
        const cDist = Math.hypot(cdx, cdy, cdz);
        if (cDist > 0.5) {
          const dot = (cdx * this.camFwd.x + cdy * this.camFwd.y + cdz * this.camFwd.z) / cDist;
          if (dot > 0.42) {
            const pDist = Math.sqrt(distSq);
            // Strongly favor anchors centered in front of the camera and reasonably close
            const score = pDist * (1.35 - dot * 0.72);
            if (score < bestScore) {
              bestScore = score;
              bestIdx = i;
            }
          }
        }
      }
    }

    this.lockedIndex = bestIdx;

    this.crystalMesh.count = visCount;
    this.crystalMesh.visible = visCount > 0;
    if (visCount > 0) {
      this.crystalMesh.instanceMatrix.needsUpdate = true;
      if (this.crystalMesh.instanceColor) this.crystalMesh.instanceColor.needsUpdate = true;
    }

    // Floating Lock-On Diamond over locked anchor crystal
    if (bestIdx >= 0 && !isGrappling) {
      const a = active[bestIdx];
      const bob = Math.sin(elapsedTime * 2.5 + bestIdx * 0.9) * 0.22;
      this.lockDiamond.visible = true;
      this.lockDiamond.position.set(a.x, a.y + bob, a.z);
      this.lockDiamond.quaternion.copy(camera.quaternion);
      this.lockDiamond.rotateZ(Math.sin(elapsedTime * 4.5) * 0.14);
      const dScale = 1.0 + Math.sin(elapsedTime * 9.5) * 0.11;
      this.lockDiamond.scale.setScalar(dScale);
    } else {
      this.lockDiamond.visible = false;
    }

    // Glowing Cyan Energy Tether Beam during active grapple slingshot
    if (isGrappling) {
      const startX = tetherStartPos ? tetherStartPos.x : playerPos.x;
      const startY = tetherStartPos ? tetherStartPos.y : playerPos.y + 1.28;
      const startZ = tetherStartPos ? tetherStartPos.z : playerPos.z;
      this.tmpDiff.set(
        grappleTargetPos.x - startX,
        grappleTargetPos.y - startY,
        grappleTargetPos.z - startZ
      );
      const len = this.tmpDiff.length();
      if (len > 0.25) {
        this.tetherBeam.visible = true;
        this.tmpMid.set(
          (startX + grappleTargetPos.x) * 0.5,
          (startY + grappleTargetPos.y) * 0.5,
          (startZ + grappleTargetPos.z) * 0.5
        );
        this.tmpDir.copy(this.tmpDiff).multiplyScalar(1 / len);
        this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);

        this.tetherBeam.position.copy(this.tmpMid);
        this.tetherBeam.quaternion.copy(this.tmpQuat);
        const pulseW = 1.0 + Math.sin(elapsedTime * 42) * 0.24;
        this.tetherBeam.scale.set(pulseW, len, pulseW);
        this.tetherMat.opacity = 0.85 + Math.sin(elapsedTime * 36) * 0.12;
      } else {
        this.tetherBeam.visible = false;
      }
    } else if (this.tetherBeam.visible) {
      this.tetherBeam.visible = false;
    }
  }
}

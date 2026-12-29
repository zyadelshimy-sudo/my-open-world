import * as THREE from 'three';
import { type ClimbHitInfo } from '../world/ChunkManager';
import { type GrappleAnchor } from '../world/GrappleSystem';
import { type ContactShadows } from '../world/ContactShadows';

export type ShrineId = 'skyward_gale' | 'refracted_light' | 'endless_frost';
export type RelicId = 'gale_crest' | 'solar_prism' | 'aegis_of_frost';
export type PlayerAbilityId = 'wind_hook' | 'glide' | 'sun_bow' | 'wind_blade' | 'frost_staff';

export interface ShrineRelicModifiers {
  doubleJumpVelMultiplier: number;
  grappleCooldownMultiplier: number;
  grappleSpeedMultiplier: number;
  bowDamageMultiplier: number;
  bowChargeSpeedMultiplier: number;
  maxHeartsBonus: number;
  bladeFrostChill: boolean;
}

export interface ShrinePhysicsEnv {
  getFloorHeight(x: number, z: number, curY: number): number;
  resolveCollisions(pos: THREE.Vector3, radius: number): void;
  getUpdraftLift(pos: THREE.Vector3): number;
  getCarryDelta(pos: THREE.Vector3, dt: number, outDelta: THREE.Vector3): void;
  findWallRunWall?(
    pos: THREE.Vector3,
    dirX: number,
    dirZ: number,
    radius: number,
    outHit: ClimbHitInfo
  ): boolean;
  getCameraFloorHeight(x: number, z: number): number;
  clipCameraPosition?(target: THREE.Vector3, desiredPos: THREE.Vector3, outPos: THREE.Vector3): void;
}

export interface ShrinePromptInfo {
  label: string;
  kind: 'interact' | 'altar' | 'exit';
}

export interface ShrineRecord {
  discovered: boolean;
  cleared: boolean;
  relicClaimed: boolean;
  essenceClaimed: boolean;
}

export interface ShrineSaveState {
  shrines: Record<ShrineId, ShrineRecord>;
  activePortalOnExit: ShrineId | null;
}

export interface ShrineChamber {
  readonly id: ShrineId;
  readonly root: THREE.Group;
  readonly fogColorHex: number;
  readonly fogDensity: number;
  readonly startPos: THREE.Vector3;
  readonly startYaw: number;
  readonly physicsEnv: ShrinePhysicsEnv;
  getGrappleAnchors?(): GrappleAnchor[];
  update(
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    playerYaw: number,
    camera: THREE.PerspectiveCamera,
    contactShadows: ContactShadows
  ): void;
  getHudObjective(): { title: string; subtitle: string };
  getNearbyPrompt(playerPos: THREE.Vector3): ShrinePromptInfo | null;
  interact(playerPos: THREE.Vector3): void;
  getSoftLockTarget?(
    playerPos: THREE.Vector3,
    fwdX: number,
    fwdZ: number,
    outPos: THREE.Vector3,
    maxRange?: number
  ): boolean;
  onMeleeSwing?(origin: THREE.Vector3, yaw: number, comboStep: number, isDive: boolean): void;
  onDiveLand?(origin: THREE.Vector3): void;
  onSolarArrow?(
    origin: THREE.Vector3,
    dx: number,
    dy: number,
    dz: number,
    charged: boolean,
    damageMult: number
  ): void;
  onFrostWave?(origin: THREE.Vector3, yaw: number): void;
  onGustBlast?(origin: THREE.Vector3, dx: number, dy: number, dz: number, gustMult: number): void;
  isCompleted(): boolean;
  dispose(): void;
}

/**
 * Returns the parametric hit t in [0, 1] along segment A -> B against an expanded AABB,
 * or 1.0 if there is no intersection. Zero allocations.
 */
export function intersectSegmentAABBT(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
  margin = 0.45
): number {
  const loX = minX - margin;
  const hiX = maxX + margin;
  const loY = minY - margin;
  const hiY = maxY + margin;
  const loZ = minZ - margin;
  const hiZ = maxZ + margin;

  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;

  let tMin = 0.0;
  let tMax = 1.0;

  if (Math.abs(dx) < 1e-6) {
    if (ax < loX || ax > hiX) return 1.0;
  } else {
    const inv = 1 / dx;
    let t1 = (loX - ax) * inv;
    let t2 = (hiX - ax) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return 1.0;
  }

  if (Math.abs(dy) < 1e-6) {
    if (ay < loY || ay > hiY) return 1.0;
  } else {
    const inv = 1 / dy;
    let t1 = (loY - ay) * inv;
    let t2 = (hiY - ay) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return 1.0;
  }

  if (Math.abs(dz) < 1e-6) {
    if (az < loZ || az > hiZ) return 1.0;
  } else {
    const inv = 1 / dz;
    let t1 = (loZ - az) * inv;
    let t2 = (hiZ - az) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return 1.0;
  }

  return tMin > 0.0 ? tMin : 1.0;
}

/**
 * Returns parametric hit t in [0, 1] for 3D segment A -> B against a vertical cylinder.
 * Zero allocations.
 */
export function intersectSegmentCylinderT(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cz: number,
  radius: number,
  minY: number,
  maxY: number,
  margin = 0.45
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const a = dx * dx + dz * dz;
  if (a < 1e-6) return 1.0;
  const fx = ax - cx;
  const fz = az - cz;
  const r = radius + margin;
  const b = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return 1.0;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t > 0.0 && t < 1.0) {
    const hy = ay + (by - ay) * t;
    if (hy >= minY - margin && hy <= maxY + margin) {
      return t;
    }
  }
  return 1.0;
}

/**
 * Squared distance from point P to segment A -> B (used for fading portal rings between camera and player).
 */
export function pointToSegmentDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  if (abLenSq < 1e-6) {
    const dx = px - ax;
    const dy = py - ay;
    const dz = pz - az;
    return dx * dx + dy * dy + dz * dz;
  }
  let t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / abLenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = ax + abx * t - px;
  const qy = ay + aby * t - py;
  const qz = az + abz * t - pz;
  return qx * qx + qy * qy + qz * qz;
}


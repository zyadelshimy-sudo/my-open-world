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

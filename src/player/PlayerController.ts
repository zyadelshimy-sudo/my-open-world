import * as THREE from 'three';
import { clamp, damp, lerpAngle } from '../core/MathUtils';
import { InputManager } from '../controls/InputManager';
import {
  getBiomeAt,
  getTerrainHeight,
  getTerrainSlope,
  getTrailFactor,
  LANDMARK_X,
  LANDMARK_Z,
  SPAWN_X,
  SPAWN_Z,
  WATER_LEVEL,
} from '../world/TerrainNoise';
import { Watchtower } from '../world/Watchtower';
import { ChunkManager, type ClimbHitInfo } from '../world/ChunkManager';
import { CampNPCs } from '../world/CampNPCs';
import { BiomeLandmarks } from '../world/BiomeLandmarks';
import { LandmarkPuzzles } from '../world/LandmarkPuzzles';
import { SkyIslands, type WindBridgeGrindInfo } from '../world/SkyIslands';
import { GrappleSystem } from '../world/GrappleSystem';
import { WaterEffects } from '../world/WaterEffects';
import { AudioManager, type SurfaceType } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { CharacterMesh, type WeaponId } from './CharacterMesh';
import { createDefaultAnimInput, type CharacterAnimInput, type PlayerAnimState } from './PlayerAnimator';
import { type ShrinePhysicsEnv } from '../shrines/ShrineTypes';

export const WEAPON_STORAGE_KEY = 'windcrest_active_weapon_v1';
export const FROST_WAVE_COOLDOWN = 2.5;

const WALK_SPEED = 5.4;
const SPRINT_SPEED = 9.6;
const GLIDE_SPEED = 11.4;
const DASH_SPEED = 15.6;
const SLIDE_SPEED = 16.8;
const SLIDE_MAX_SPEED = 20.2;
const HOVER_HEIGHT = 0.45;
const HOVER_CRUISE_SPEED = 15.8;
const HOVER_BOOST_SPEED = 23.8;
const HOVER_BRIDGE_GRIND_SPEED = 26.8;
const HOVER_BOOST_DURATION = 0.65;
const HOVER_BOOST_COOLDOWN = 0.55;
const HOVER_JUMP_VELOCITY = 12.2;
const AIR_SPIN_DURATION = 0.48;
const DASH_DURATION = 0.30;
const DODGE_IFRAME_DURATION = 0.35;
const DASH_COOLDOWN = 0.62;
const HURT_IFRAME_DURATION = 0.80;

// Pro movement feel constants
const COYOTE_TIME = 0.12;
const JUMP_BUFFER_TIME = 0.15;
const JUMP_VELOCITY = 10.6;
const WIND_VAULT_VELOCITY = 10.4;
const WALL_RUN_MAX_DURATION = 2.0;
const WALL_RUN_SPEED = 11.6;
const CLIMB_SPEED = 4.2;
const MANTLE_DURATION = 0.26;
const ELEVATOR_DURATION = 1.35;

const ATTACK_DURATIONS = [0.23, 0.23, 0.31] as const;
const ATTACK_LUNGES = [7.4, 8.2, 10.6] as const;
const COMBO_WINDOW = 0.78;
export const GUST_BLAST_COOLDOWN = 4.0;
const DIVE_FALL_SPEED = -25.0;

const GRAVITY = -23.0;
const GLIDE_GRAVITY = -3.4;
const GLIDE_MAX_FALL = -2.6;
const PLAYER_RADIUS = 0.45;

export interface PlayerCombatCallbacks {
  getSoftLockTarget: (
    playerPos: THREE.Vector3,
    fwdX: number,
    fwdZ: number,
    outPos: THREE.Vector3,
    maxRange?: number
  ) => boolean;
  onMeleeSwing: (
    origin: THREE.Vector3,
    facingYaw: number,
    comboStep: number,
    isDive: boolean
  ) => void;
  onDiveLand: (origin: THREE.Vector3) => void;
  onSolarArrow: (
    origin: THREE.Vector3,
    dirX: number,
    dirY: number,
    dirZ: number,
    charged: boolean
  ) => void;
  onFrostWave: (origin: THREE.Vector3, facingYaw: number) => void;
  onGustBlast: (
    origin: THREE.Vector3,
    dirX: number,
    dirY: number,
    dirZ: number
  ) => void;
  onDodgeDust: (origin: THREE.Vector3) => void;
  onSurfaceDust?: (origin: THREE.Vector3, surface: SurfaceType, count: number) => void;
  onSlideSparks?: (origin: THREE.Vector3) => void;
  onWindBurst?: (origin: THREE.Vector3, count?: number) => void;
  onGoldenBurst?: (origin: THREE.Vector3) => void;
  onLandingDip?: (strength: number) => void;
  onWeaponChanged?: (weapon: WeaponId) => void;
  onPlayerDamaged: (health: number, maxHealth: number) => void;
  onPlayerDefeated: () => void;
}

/**
 * Handles Genshin / Breath-of-the-Wild style player locomotion & 3-weapon elemental combat:
 * - Coyote time (0.12s) & jump buffering (0.15s)
 * - Wind-Hook Grapple Tether slingshot directly into Glider, Double Jump, or Wall-Run
 * - Snappy Wall-Running (up to 2.0s) & high-momentum Wall-Jump vaults
 * - Rideable Wind-Hoverboard with 360° Air Spins (+20% Stamina) & Sky-Bridge Grinding
 * - Double Jump / Wind Vault, Cliff Climbing & Ledge Mantle, Downhill Slope Slide
 * - 3-Weapon Elemental Combat: Wind Blade (3-hit + Plunge Slam), Sun Bow (charged solar arrows),
 *   and Frost Staff (2.5s CD sweeping freeze wave -> Wind Blade/Plunge Frost Shatter burst!)
 */
export class PlayerController {
  public readonly mesh: CharacterMesh;
  public readonly position = new THREE.Vector3();
  public isGrounded = true;
  public isGliding = false;
  public isDashing = false;
  public isDodgeRolling = false;
  public isDiveAttacking = false;
  public isSprinting = false;
  public isSliding = false;
  public isClimbing = false;
  public isMantling = false;
  public isOnElevator = false;
  public isMounted = false;
  public isHoverBoosting = false;
  public realtimeShadowsEnabled = true;
  public isBridgeGrinding = false;
  public isGrappling = false;
  public isWallRunning = false;
  public wallRunSide = 0; // -1 wall on left, +1 wall on right
  public readonly grappleTarget = new THREE.Vector3();
  public stamina = 1.0;
  public isExhausted = false;
  public glideSpeedMultiplier = 1.0;
  public currentGlideDuration = 0;

  // Health & 3-Weapon Elemental Combat State
  public maxHealth = 5;
  public health = 5;
  public activeWeapon: WeaponId = 'blade';
  public frostWaveCooldown = 0;
  public bowChargeRatio = 0;
  public gustCooldown = 0;
  public gustCooldownDuration = GUST_BLAST_COOLDOWN;
  public staminaDrainMultiplier = 1.0;
  public staminaRegenRate = 0.42;
  public staminaRegenDelayBase = 0.35;
  public glideMaxFall = GLIDE_MAX_FALL;
  public upgradeGlideSpeedMultiplier = 1.0;
  public doubleJumpVelMultiplier = 1.0;
  public grappleCooldownMultiplier = 1.0;
  public grappleSpeedMultiplier = 1.0;
  public bowChargeSpeedMultiplier = 1.0;
  public isRespawning = false;
  public isDead = false;
  public showcaseOverride: {
    state: PlayerAnimState;
    weapon: WeaponId;
    bowCharge: number;
    turnBank: number;
    deathTime: number;
    forceWeaponDrawn?: boolean;
    combo?: number;
    progress?: number;
    grappleDir?: [number, number, number];
  } | null = null;
  private sprintDustToggle = false;
  private readonly animInput: CharacterAnimInput = createDefaultAnimInput();

  public readonly velocity = new THREE.Vector3();
  private facingYaw = Math.PI - 0.34;
  private animPhase = 0;
  private dashTimer = 0;
  private dashCooldown = 0;
  private dodgeIframeTimer = 0;
  private hurtIframeTimer = 0;
  private staminaRegenDelay = 0;
  private airTime = 0;
  private wasGrounded = true;
  private wasGliding = false;
  private wasInUpdraft = false;
  private stepTimer = 0;
  private rippleTimer = 0;
  private hoverTrailTimer = 0;
  private hoverBoostTimer = 0;
  private hoverBoostCooldown = 0;
  private airSpinTimer = 0;
  private airSpinReadyReward = false;
  private boardPitch = 0;
  private turnBank = 0;
  private glideBoostTimer = 0;
  private glideBoostSpeed = 0;

  // Pro movement timers & states (zero per-frame allocations)
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private hasDoubleJumped = false;
  private jumpHoldAirTimer = 0;
  private slideTimer = 0;
  private slideTotalTimer = 0;
  private slideSparkTimer = 0;

  // Wind-Hook Grapple Tether state
  private readonly grappleStart = new THREE.Vector3();
  private grappleElapsed = 0;
  private grappleDuration = 0.45;
  private grappleCooldown = 0;
  private grappleSparkTimer = 0;

  // Wall-Running state (up to 2.0s)
  private wallRunTimer = 0;
  private wallRunCooldown = 0;
  private wallRunNormalX = 0;
  private wallRunNormalZ = 1;
  private wallRunTanX = 0;
  private wallRunTanZ = 1;
  private wallRunStepTimer = 0;
  private wallRunSparkTimer = 0;

  // Cliff / boulder / ruin climbing & ledge mantle state
  private climbNormalX = 0;
  private climbNormalZ = 1;
  private climbTargetTopY = 0;
  private climbPhase = 0;
  private climbCooldown = 0;
  private climbIsTerrain = false;
  private mantleTimer = 0;
  private readonly mantleStart = new THREE.Vector3();
  private readonly mantleEnd = new THREE.Vector3();

  // Watchtower Wind Elevator swirling ascent state
  private elevatorElapsed = 0;
  private elevatorParticleTimer = 0;
  private readonly elevatorStart = new THREE.Vector3();
  private readonly elevatorEnd = new THREE.Vector3();
  private onElevatorArrive?: () => void;

  // 3-hit melee combo & Sun Bow charge state
  private attackTimer = 0;
  private comboStep = 0;
  private comboWindowTimer = 0;
  private attackBuffered = false;
  private diveHitCooldown = 0;
  private isBowDrawing = false;
  private bowDrawTimer = 0;
  private bowShotCooldown = 0;

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly tmpLockPos = new THREE.Vector3();
  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpCarry = new THREE.Vector3();
  private readonly tmpClimbHit: ClimbHitInfo = {
    wallX: 0,
    wallZ: 0,
    normalX: 0,
    normalZ: 1,
    topY: 0,
  };
  private readonly tmpBridgeGrind: WindBridgeGrindInfo = {
    centerX: 0,
    centerY: 0,
    centerZ: 0,
    dirX: 0,
    dirZ: 1,
  };
  public readonly contactShadowState = {
    visible: true,
    x: 0,
    surfaceY: 0,
    z: 0,
    diameter: 1.25,
    strength: 0.72,
  };
  private combatCallbacks: PlayerCombatCallbacks | null = null;

  constructor(scene: THREE.Scene, contactShadowTexture: THREE.Texture) {
    this.mesh = new CharacterMesh(contactShadowTexture);
    this.activeWeapon = this.loadSavedWeapon();
    this.mesh.setActiveWeapon(this.activeWeapon, false);
    const startY = getTerrainHeight(SPAWN_X, SPAWN_Z);
    this.position.set(SPAWN_X, startY, SPAWN_Z);
    this.mesh.root.position.copy(this.position);
    this.mesh.root.rotation.y = this.facingYaw;
    this.mesh.contactShadow.visible = false;
    this.contactShadowState.x = SPAWN_X;
    this.contactShadowState.surfaceY = startY;
    this.contactShadowState.z = SPAWN_Z;
    scene.add(this.mesh.root);
    scene.add(this.mesh.plungeShockwave);
  }

  private loadSavedWeapon(): WeaponId {
    try {
      const raw = localStorage.getItem(WEAPON_STORAGE_KEY);
      if (raw === 'blade' || raw === 'bow' || raw === 'staff') {
        return raw;
      }
    } catch {
      // Ignore storage errors
    }
    return 'blade';
  }

  private saveActiveWeapon(weapon: WeaponId): void {
    try {
      localStorage.setItem(WEAPON_STORAGE_KEY, weapon);
    } catch {
      // Ignore storage errors
    }
  }

  public setWeapon(weapon: WeaponId, audio: AudioManager): void {
    if (this.activeWeapon === weapon) return;
    audio.ensureUnlocked();
    this.activeWeapon = weapon;
    this.isBowDrawing = false;
    this.bowDrawTimer = 0;
    this.bowChargeRatio = 0;
    this.mesh.setBowChargeProgress(0);
    this.mesh.setActiveWeapon(weapon, true);
    this.saveActiveWeapon(weapon);
    audio.playWeaponSwap(weapon);
    nativeBridge.hapticLight();
    this.combatCallbacks?.onWeaponChanged?.(weapon);
  }

  public cycleWeapon(audio: AudioManager): void {
    const next: WeaponId =
      this.activeWeapon === 'blade' ? 'bow' : this.activeWeapon === 'bow' ? 'staff' : 'blade';
    this.setWeapon(next, audio);
  }

  /**
   * Returns live grass bend radius for the instanced grass vertex shader
   * (boots, wide dodge-roll/slide parting, and hoverboard air cushion wake).
   */
  public getGrassBendRadius(): number {
    if (this.isMounted) {
      return this.isHoverBoosting || this.isBridgeGrinding ? 3.35 : 2.78;
    }
    if (this.isDodgeRolling || this.isSliding) {
      return 2.45;
    }
    return 1.68;
  }

  public setCombatCallbacks(cbs: PlayerCombatCallbacks): void {
    this.combatCallbacks = cbs;
  }

  public applyForgeStats(opts: {
    maxHearts: number;
    gustCooldown: number;
    staminaDrainMultiplier: number;
    staminaRegenRate: number;
    staminaRegenDelay: number;
    glideSpeedMultiplier: number;
    glideMaxFall: number;
    bladeTier: number;
    wingTier: number;
    healDelta?: boolean;
    doubleJumpVelMultiplier?: number;
    grappleCooldownMultiplier?: number;
    grappleSpeedMultiplier?: number;
    bowChargeSpeedMultiplier?: number;
  }): void {
    const prevMax = this.maxHealth;
    this.maxHealth = opts.maxHearts;
    if (opts.healDelta && opts.maxHearts > prevMax) {
      this.health = Math.min(this.maxHealth, this.health + (opts.maxHearts - prevMax));
    } else if (this.health > this.maxHealth) {
      this.health = this.maxHealth;
    }
    this.gustCooldownDuration = opts.gustCooldown;
    if (this.gustCooldown > this.gustCooldownDuration) {
      this.gustCooldown = this.gustCooldownDuration;
    }
    this.staminaDrainMultiplier = opts.staminaDrainMultiplier;
    this.staminaRegenRate = opts.staminaRegenRate;
    this.staminaRegenDelayBase = opts.staminaRegenDelay;
    this.upgradeGlideSpeedMultiplier = opts.glideSpeedMultiplier;
    this.glideMaxFall = opts.glideMaxFall;
    this.doubleJumpVelMultiplier = opts.doubleJumpVelMultiplier ?? 1.0;
    this.grappleCooldownMultiplier = opts.grappleCooldownMultiplier ?? 1.0;
    this.grappleSpeedMultiplier = opts.grappleSpeedMultiplier ?? 1.0;
    this.bowChargeSpeedMultiplier = opts.bowChargeSpeedMultiplier ?? 1.0;
    this.mesh.setBladeUpgradeTier(opts.bladeTier);
    this.mesh.setGliderWingTier(opts.wingTier);
  }

  public getFacingYaw(): number {
    return this.facingYaw;
  }

  public isInvulnerable(): boolean {
    return this.hurtIframeTimer > 0 || this.dodgeIframeTimer > 0 || this.isRespawning || this.isOnElevator;
  }

  public isHurtIframe(): boolean {
    return this.hurtIframeTimer > 0;
  }

  public healFull(): void {
    this.health = this.maxHealth;
    this.stamina = 1.0;
    this.isExhausted = false;
    this.hurtIframeTimer = 0;
  }

  private resetKineticStates(): void {
    this.isGrappling = false;
    this.isWallRunning = false;
    this.wallRunSide = 0;
    this.isBridgeGrinding = false;
    this.airSpinTimer = 0;
    this.airSpinReadyReward = false;
    this.isBowDrawing = false;
    this.bowDrawTimer = 0;
    this.bowChargeRatio = 0;
    this.mesh.setBowChargeProgress(0);
  }

  /**
   * Launches the explorer smoothly up the Watchtower Wind Elevator onto the walkable Summit Balcony.
   */
  public startTowerElevator(
    startPos: THREE.Vector3,
    summitPos: THREE.Vector3,
    audio: AudioManager,
    onArrive?: () => void
  ): void {
    if (this.isOnElevator) return;
    this.resetKineticStates();
    this.isOnElevator = true;
    this.isGrounded = false;
    this.isGliding = false;
    this.isDashing = false;
    this.isSliding = false;
    this.isClimbing = false;
    this.isMantling = false;
    this.isDiveAttacking = false;
    this.isMounted = false;
    this.isHoverBoosting = false;
    this.hoverBoostTimer = 0;
    this.attackTimer = 0;
    this.attackBuffered = false;
    this.hasDoubleJumped = false;
    this.velocity.set(0, 0, 0);

    this.elevatorElapsed = 0;
    this.elevatorParticleTimer = 0;
    this.elevatorStart.copy(startPos);
    this.elevatorEnd.copy(summitPos);
    this.onElevatorArrive = onArrive;

    // Face smoothly toward the Watchtower spire during ascent
    this.facingYaw = Math.atan2(LANDMARK_X - summitPos.x, LANDMARK_Z - summitPos.z);
    this.mesh.triggerWindVaultEffect();
    this.combatCallbacks?.onWindBurst?.(this.position, 18);
    audio.playWindElevator();
    nativeBridge.hapticMedium();
  }

  /**
   * Deals damage to the player if not invulnerable, triggering knockback, 0.8s i-frames,
   * strong haptic feedback, hurt animation, and defeat callback at 0 hearts.
   */
  public takeDamage(amount: number, sourceX: number, sourceZ: number, audio: AudioManager): boolean {
    if (this.isInvulnerable() || amount <= 0) return false;

    this.resetKineticStates();
    this.health = Math.max(0, this.health - amount);
    this.hurtIframeTimer = HURT_IFRAME_DURATION;
    this.attackTimer = 0;
    this.attackBuffered = false;
    this.isDiveAttacking = false;
    this.isGliding = false;
    this.isSliding = false;
    this.isClimbing = false;
    this.isMantling = false;
    this.isMounted = false;
    this.isHoverBoosting = false;
    this.hoverBoostTimer = 0;

    // Knockback away from attacker
    const dx = this.position.x - sourceX;
    const dz = this.position.z - sourceZ;
    const dist = Math.hypot(dx, dz);
    const kx = dist > 0.01 ? dx / dist : -Math.sin(this.facingYaw);
    const kz = dist > 0.01 ? dz / dist : -Math.cos(this.facingYaw);
    this.velocity.x = kx * 8.2;
    this.velocity.z = kz * 8.2;
    if (this.isGrounded) {
      this.velocity.y = 4.2;
      this.isGrounded = false;
    }

    if (this.health <= 0) {
      this.isDead = true;
      this.isRespawning = true;
      this.hurtIframeTimer = 0; // Keep solid visible during Death animation
      this.mesh.triggerDeathAnim();
      this.combatCallbacks?.onPlayerDefeated();
    } else {
      this.mesh.triggerHurtAnim();
    }
    audio.playPlayerHurt();
    nativeBridge.hapticHeavy();
    this.combatCallbacks?.onPlayerDamaged(this.health, this.maxHealth);
    return true;
  }

  public teleportTo(x: number, y: number, z: number, yaw?: number): void {
    this.resetKineticStates();
    this.position.set(x, y + 0.1, z);
    if (yaw !== undefined) {
      this.facingYaw = yaw;
      this.mesh.root.rotation.y = yaw;
    }
    this.velocity.set(0, 0, 0);
    this.isGrounded = true;
    this.isGliding = false;
    this.isDashing = false;
    this.isDodgeRolling = false;
    this.isDiveAttacking = false;
    this.isSliding = false;
    this.isClimbing = false;
    this.isMantling = false;
    this.isOnElevator = false;
    this.isMounted = false;
    this.isHoverBoosting = false;
    this.hoverBoostTimer = 0;
    this.isSprinting = false;
    this.hasDoubleJumped = false;
    this.coyoteTimer = COYOTE_TIME;
    this.jumpBufferTimer = 0;
    this.attackTimer = 0;
    this.attackBuffered = false;
    this.wasInUpdraft = false;
    this.currentGlideDuration = 0;
    this.stamina = 1.0;
    this.isExhausted = false;
    this.isRespawning = false;
    this.isDead = false;
    this.dodgeIframeTimer = 0;
    this.mesh.resetDeathState();
    this.mesh.root.position.copy(this.position);
    this.mesh.contactShadow.position.set(x, y + 0.055, z);
  }

  public respawnAt(x: number, y: number, z: number, yaw?: number): void {
    this.teleportTo(x, y, z, yaw);
    this.health = this.maxHealth;
    this.hurtIframeTimer = 1.5;
    this.dodgeIframeTimer = 0;
    this.isRespawning = false;
    this.isDead = false;
  }

  public refillStamina(amount: number): void {
    this.stamina = Math.min(1.0, this.stamina + amount);
    if (this.stamina > 0.15) {
      this.isExhausted = false;
    }
  }

  public triggerGlideBoost(duration: number, boostSpeed: number, upwardLift = 1.8): void {
    this.glideBoostTimer = Math.max(this.glideBoostTimer, duration);
    this.glideBoostSpeed = Math.max(this.glideBoostSpeed, boostSpeed);
    const fx = Math.sin(this.facingYaw);
    const fz = Math.cos(this.facingYaw);
    this.velocity.x = fx * boostSpeed;
    this.velocity.z = fz * boostSpeed;
    if (!this.isGrounded && this.velocity.y < upwardLift) {
      this.velocity.y = upwardLift;
    }
  }

  public launchIntoGlide(x: number, y: number, z: number, facingYaw: number): void {
    this.resetKineticStates();
    this.position.set(x, y, z);
    this.facingYaw = facingYaw;
    this.isGrounded = false;
    this.isGliding = true;
    this.isDashing = false;
    this.isDodgeRolling = false;
    this.isDiveAttacking = false;
    this.isSliding = false;
    this.isClimbing = false;
    this.isMantling = false;
    this.isOnElevator = false;
    this.isMounted = false;
    this.isHoverBoosting = false;
    this.hoverBoostTimer = 0;
    this.hasDoubleJumped = true;
    this.attackTimer = 0;
    this.attackBuffered = false;
    this.airTime = 0.5;
    this.stamina = 1.0;
    this.isExhausted = false;
    this.glideBoostTimer = 1.2;
    this.glideBoostSpeed = 16.0;
    this.velocity.set(Math.sin(facingYaw) * 15.5, 1.5, Math.cos(facingYaw) * 15.5);
    this.mesh.root.position.copy(this.position);
    this.mesh.root.rotation.y = this.facingYaw;
  }

  private toggleHoverboard(audio: AudioManager): void {
    audio.ensureUnlocked();
    if (this.isMounted) {
      this.isMounted = false;
      this.isHoverBoosting = false;
      this.isBridgeGrinding = false;
      this.hoverBoostTimer = 0;
      this.airSpinTimer = 0;
      this.airSpinReadyReward = false;
      audio.playHoverMount(false);
      nativeBridge.hapticLight();
      return;
    }

    // Summon sleek Wind-Hoverboard beneath boots with cyan energy ripple + haptic tap
    this.resetKineticStates();
    this.isMounted = true;
    this.isGliding = false;
    this.isClimbing = false;
    this.isMantling = false;
    this.isSliding = false;
    this.isDashing = false;
    this.isDiveAttacking = false;
    this.attackTimer = 0;
    this.attackBuffered = false;
    this.hoverBoostTimer = 0;
    this.hasDoubleJumped = false;
    if (this.isGrounded) {
      this.position.y += 0.28;
    }
    this.mesh.triggerWindVaultEffect();
    this.combatCallbacks?.onWindBurst?.(this.position, 16);
    audio.playHoverMount(true);
    nativeBridge.hapticMedium();
  }

  private performGroundJump(audio: AudioManager, isSlideJump = false): void {
    this.velocity.y = isSlideJump ? JUMP_VELOCITY * 1.06 : JUMP_VELOCITY;
    this.isGrounded = false;
    this.isGliding = false;
    this.isDiveAttacking = false;
    this.isSliding = false;
    this.slideTimer = 0;
    this.attackTimer = 0;
    this.attackBuffered = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.airTime = 0;
    this.jumpHoldAirTimer = 0;
    this.hasDoubleJumped = false;
    this.mesh.triggerJumpTakeoff(false);
    const jumpSurf = this.detectSurfaceType(this.position.x, this.position.z, getTerrainHeight(this.position.x, this.position.z), false, false, false);
    this.combatCallbacks?.onSurfaceDust?.(this.position, jumpSurf, 4);
    if (isSlideJump) {
      this.mesh.triggerWindVaultEffect();
      this.combatCallbacks?.onWindBurst?.(this.position, 8);
    }
    audio.playJump();
    nativeBridge.hapticLight();
  }

  private performWindVault(wishX: number, wishZ: number, moveMag: number, audio: AudioManager): void {
    this.velocity.y = WIND_VAULT_VELOCITY * this.doubleJumpVelMultiplier;
    this.hasDoubleJumped = true;
    this.isGliding = false;
    this.jumpBufferTimer = 0;
    this.jumpHoldAirTimer = 0;
    if (moveMag > 0.1) {
      const dirX = wishX / moveMag;
      const dirZ = wishZ / moveMag;
      this.facingYaw = Math.atan2(dirX, dirZ);
      this.velocity.x = Math.max(Math.abs(this.velocity.x), 7.2) * dirX;
      this.velocity.z = Math.max(Math.abs(this.velocity.z), 7.2) * dirZ;
    }
    this.mesh.triggerJumpTakeoff(true);
    this.mesh.triggerWindVaultEffect();
    this.combatCallbacks?.onWindBurst?.(this.position, 14);
    audio.playWindVault();
    nativeBridge.hapticLight();
  }

  private detectSurfaceType(
    x: number,
    z: number,
    terrainY: number,
    overWater: boolean,
    onStone: boolean,
    inShrine: boolean
  ): SurfaceType {
    if (inShrine || onStone) return 'stone';
    if (overWater) return 'water';
    const biome = getBiomeAt(x, z);
    if (biome === 'frostpeak') {
      return getTerrainSlope(x, z) > 0.62 ? 'stone' : 'snow';
    }
    if (biome === 'sunstone') {
      return getTerrainSlope(x, z) > 0.58 ? 'stone' : 'sand';
    }
    if (terrainY < WATER_LEVEL + 2.4) return 'sand';
    if (getTrailFactor(x, z) > 0.35) return 'dirt';
    if (getTerrainSlope(x, z) > 0.58) return 'stone';
    return 'grass';
  }

  private beginMantle(targetX: number, targetY: number, targetZ: number, audio: AudioManager): void {
    this.isClimbing = false;
    this.isWallRunning = false;
    this.wallRunSide = 0;
    this.isMantling = true;
    this.mantleTimer = 0;
    this.mantleStart.copy(this.position);
    this.mantleEnd.set(targetX, targetY, targetZ);
    this.velocity.set(0, 0, 0);
    this.hasDoubleJumped = false;
    this.climbCooldown = 0.25;
    audio.playLedgeMantle();
    nativeBridge.hapticLight();
  }

  private performMeleeSwing(audio: AudioManager): void {
    const step = this.comboStep;
    this.attackTimer = ATTACK_DURATIONS[step];
    this.comboWindowTimer = COMBO_WINDOW;
    this.comboStep = (step + 1) % 3;

    const fwdX = Math.sin(this.facingYaw);
    const fwdZ = Math.cos(this.facingYaw);
    if (
      this.combatCallbacks &&
      this.combatCallbacks.getSoftLockTarget(this.position, fwdX, fwdZ, this.tmpLockPos)
    ) {
      const tx = this.tmpLockPos.x - this.position.x;
      const tz = this.tmpLockPos.z - this.position.z;
      if (tx * tx + tz * tz > 0.04) {
        this.facingYaw = Math.atan2(tx, tz);
      }
    }

    const lunge = ATTACK_LUNGES[step];
    this.velocity.x = Math.sin(this.facingYaw) * lunge;
    this.velocity.z = Math.cos(this.facingYaw) * lunge;

    this.mesh.triggerSlashEffect(step, false);
    audio.playSwordSwing(step);
    if (step === 2) {
      nativeBridge.hapticMedium();
    } else {
      nativeBridge.hapticLight();
    }
    this.combatCallbacks?.onMeleeSwing(this.position, this.facingYaw, step, false);
  }

  /**
   * Fires a glowing golden Sun Bow solar arrow toward the soft-locked aerial/ground target (up to 36m)
   * or cleanly along camera forward if no enemy/crystal is locked.
   */
  private fireSolarArrow(
    cameraYaw: number,
    cameraPitch: number,
    charged: boolean,
    audio: AudioManager
  ): void {
    this.bowShotCooldown = charged ? 0.34 : 0.24;
    this.attackTimer = 0.20;
    this.isBowDrawing = false;
    this.bowDrawTimer = 0;
    this.bowChargeRatio = 0;
    this.mesh.setBowChargeProgress(0);

    const sinCam = Math.sin(cameraYaw);
    const cosCam = Math.cos(cameraYaw);
    const camFwdX = -sinCam;
    const camFwdZ = -cosCam;

    this.tmpOrigin.set(this.position.x, this.position.y + 1.32, this.position.z);

    let dirX = camFwdX;
    let dirY = clamp(-Math.sin(cameraPitch) + 0.09, -0.45, 0.72);
    let dirZ = camFwdZ;
    const baseLen = Math.hypot(dirX, dirY, dirZ);
    if (baseLen > 0.001) {
      dirX /= baseLen;
      dirY /= baseLen;
      dirZ /= baseLen;
    }

    if (
      this.combatCallbacks &&
      this.combatCallbacks.getSoftLockTarget(this.position, camFwdX, camFwdZ, this.tmpLockPos, 36.0)
    ) {
      const tx = this.tmpLockPos.x - this.tmpOrigin.x;
      const ty = this.tmpLockPos.y - this.tmpOrigin.y;
      const tz = this.tmpLockPos.z - this.tmpOrigin.z;
      const len = Math.hypot(tx, ty, tz);
      if (len > 0.1) {
        dirX = tx / len;
        dirY = ty / len;
        dirZ = tz / len;
      }
    }

    this.facingYaw = Math.atan2(dirX, dirZ);
    this.tmpOrigin.x += dirX * 0.65;
    this.tmpOrigin.z += dirZ * 0.65;

    this.mesh.triggerBowShot(charged);
    audio.playBowShot(charged);
    if (charged) {
      nativeBridge.hapticMedium();
    } else {
      nativeBridge.hapticLight();
    }
    this.combatCallbacks?.onSolarArrow(this.tmpOrigin, dirX, dirY, dirZ, charged);
  }

  /**
   * Probes nearby sculpted parkour walls, ruin/boulder faces, Watchtower masonry, and steep cliff walls
   * to latch smoothly into a snappy directional Wall-Run (up to 2.0s). Zero allocations.
   */
  private tryStartWallRun(
    dirX: number,
    dirZ: number,
    chunkManager: ChunkManager,
    watchtower: Watchtower,
    findExtraWallRun?: (
      pos: THREE.Vector3,
      moveDirX: number,
      moveDirZ: number,
      radius: number,
      outHit: ClimbHitInfo
    ) => boolean,
    chamberOnly = false
  ): boolean {
    let found = false;

    // 1. Dedicated Grapple-Parkour / Shrine Chamber wall-run panels
    if (findExtraWallRun && findExtraWallRun(this.position, dirX, dirZ, PLAYER_RADIUS, this.tmpClimbHit)) {
      found = true;
    }

    // 2. Chunk stones, boulders, canyon spires & stone ruin pillars/arches
    if (!chamberOnly && !found && chunkManager.findWallRunObstacle(this.position, dirX, dirZ, PLAYER_RADIUS, this.tmpClimbHit)) {
      found = true;
    }

    // 3. Watchtower stone shaft flank
    if (!chamberOnly && !found) {
      const dx = this.position.x - LANDMARK_X;
      const dz = this.position.z - LANDMARK_Z;
      const dist = Math.hypot(dx, dz);
      const wtBaseY = watchtower.worldPosition.y;
      if (
        dist > 3.35 &&
        dist < 5.05 &&
        this.position.y > wtBaseY + 1.8 &&
        this.position.y < wtBaseY + 15.8
      ) {
        const nx = dx / dist;
        const nz = dz / dist;
        const glancing = Math.abs(dirX * nx + dirZ * nz);
        if (glancing < 0.72) {
          this.tmpClimbHit.normalX = nx;
          this.tmpClimbHit.normalZ = nz;
          this.tmpClimbHit.wallX = LANDMARK_X + nx * (3.55 + PLAYER_RADIUS + 0.08);
          this.tmpClimbHit.wallZ = LANDMARK_Z + nz * (3.55 + PLAYER_RADIUS + 0.08);
          this.tmpClimbHit.topY = wtBaseY + 16.9;
          found = true;
        }
      }
    }

    // 4. Steep terrain cliff faces & Sunstone canyon walls on left or right flank
    if (!chamberOnly && !found) {
      for (let side = -1; side <= 1; side += 2) {
        // side = -1 -> player left (+dirZ, -dirX); side = +1 -> player right (-dirZ, +dirX)
        const flankX = side === 1 ? -dirZ : dirZ;
        const flankZ = side === 1 ? dirX : -dirX;
        const px = this.position.x + flankX * 1.18 + dirX * 0.45;
        const pz = this.position.z + flankZ * 1.18 + dirZ * 0.45;
        const flankY = getTerrainHeight(px, pz);
        const rise = flankY - this.position.y;
        if (rise > 0.85 && rise < 6.2 && flankY > WATER_LEVEL + 1.2) {
          const hL = getTerrainHeight(px - 0.6, pz);
          const hR = getTerrainHeight(px + 0.6, pz);
          const hD = getTerrainHeight(px, pz - 0.6);
          const hU = getTerrainHeight(px, pz + 0.6);
          const gx = hL - hR;
          const gz = hD - hU;
          const gLen = Math.hypot(gx, gz);
          if (gLen / 1.2 > 0.62) {
            const nx = gx / gLen;
            const nz = gz / gLen;
            if (Math.abs(dirX * nx + dirZ * nz) < 0.72) {
              this.tmpClimbHit.normalX = nx;
              this.tmpClimbHit.normalZ = nz;
              this.tmpClimbHit.wallX = this.position.x;
              this.tmpClimbHit.wallZ = this.position.z;
              this.tmpClimbHit.topY = flankY + 1.2;
              found = true;
              break;
            }
          }
        }
      }
    }

    if (!found) return false;

    const nx = this.tmpClimbHit.normalX;
    const nz = this.tmpClimbHit.normalZ;
    // Choose wall tangent aligned with the explorer's travel direction
    let tx = -nz;
    let tz = nx;
    if (tx * dirX + tz * dirZ < 0) {
      tx = -tx;
      tz = -tz;
    }

    this.isWallRunning = true;
    this.isGrounded = false;
    this.isGliding = false;
    this.isSliding = false;
    this.isDashing = false;
    this.hasDoubleJumped = false;
    this.wallRunTimer = 0;
    this.wallRunStepTimer = 0.05;
    this.wallRunSparkTimer = 0.03;
    this.wallRunNormalX = nx;
    this.wallRunNormalZ = nz;
    this.wallRunTanX = tx;
    this.wallRunTanZ = tz;
    // +1 wall on explorer's right (lean left), -1 wall on explorer's left (lean right)
    this.wallRunSide = nx * tz - nz * tx >= 0 ? 1 : -1;
    this.facingYaw = Math.atan2(tx, tz);
    this.velocity.set(tx * WALL_RUN_SPEED, Math.max(this.velocity.y * 0.35, 2.2), tz * WALL_RUN_SPEED);
    if (!chamberOnly) {
      this.position.y = Math.max(this.position.y, getTerrainHeight(this.position.x, this.position.z) + 0.55);
    }
    this.combatCallbacks?.onSlideSparks?.(this.position);
    nativeBridge.hapticLight();
    return true;
  }

  public update(
    input: InputManager,
    cameraYaw: number,
    cameraPitch: number,
    watchtower: Watchtower,
    chunkManager: ChunkManager,
    campNpcs: CampNPCs,
    biomeLandmarks: BiomeLandmarks,
    landmarkPuzzles: LandmarkPuzzles,
    skyIslands: SkyIslands,
    grappleSystem: GrappleSystem,
    waterEffects: WaterEffects,
    audio: AudioManager,
    dt: number,
    elapsedTime: number,
    resolveEnemyCollisions?: (pos: THREE.Vector3, radius: number) => void,
    extraUpdraftLift = 0,
    findExtraWallRun?: (
      pos: THREE.Vector3,
      moveDirX: number,
      moveDirZ: number,
      radius: number,
      outHit: ClimbHitInfo
    ) => boolean,
    shrineEnv?: ShrinePhysicsEnv,
    windStrength = 1.0
  ): void {
    const jumpPressed = input.consumeJump();
    const glideDashPressed = input.consumeGlideOrDash();
    const attackPressed = input.consumeAttack();
    const attackReleased = input.consumeAttackRelease();
    const gustPressed = input.consumeGustBlast();
    const mountPressed = input.consumeMountToggle();
    const grapplePressed = input.consumeGrapple();
    const weaponSwapPressed = input.consumeWeaponSwap();
    const directWeapon = input.consumeDirectWeapon();
    const activeWallRunFinder = shrineEnv ? shrineEnv.findWallRunWall : findExtraWallRun;

    // Deterministic animation showcase hook (used only by screenshot/verification script)
    if (this.showcaseOverride) {
      this.mesh.root.position.copy(this.position);
      this.mesh.root.rotation.y = this.facingYaw;
      this.mesh.applyShowcaseOverride(
        this.showcaseOverride.state,
        this.showcaseOverride.weapon,
        dt,
        elapsedTime,
        this.showcaseOverride.bowCharge,
        this.showcaseOverride.turnBank,
        this.showcaseOverride.deathTime,
        this.showcaseOverride.forceWeaponDrawn,
        this.showcaseOverride.combo,
        this.showcaseOverride.progress,
        this.showcaseOverride.grappleDir
      );
      return;
    }

    if (shrineEnv && this.isMounted) {
      this.isMounted = false;
      this.isHoverBoosting = false;
      this.isBridgeGrinding = false;
      this.hoverBoostTimer = 0;
    }

    if (this.isRespawning) {
      audio.updateHoverboardHum(false, 0, false, false);
      // Settle smoothly onto floor while playing full Death animation
      const dFloor = shrineEnv
        ? shrineEnv.getFloorHeight(this.position.x, this.position.z, this.position.y)
        : Math.max(getTerrainHeight(this.position.x, this.position.z), WATER_LEVEL - 0.5);
      if (this.position.y > dFloor + 0.04) {
        this.velocity.y += GRAVITY * dt;
        this.position.y = Math.max(dFloor, this.position.y + this.velocity.y * dt);
        this.mesh.root.position.copy(this.position);
      }
      const ai = this.animInput;
      ai.horizSpeed = 0; ai.velY = 0; ai.isGrounded = true; ai.isGliding = false;
      ai.isDashing = false; ai.isSliding = false; ai.isClimbing = false; ai.isMantling = false;
      ai.isMounted = false; ai.isHoverBoosting = false; ai.isBridgeGrinding = false;
      ai.boardPitch = 0; ai.airSpinProgress = 0; ai.isGrappling = false; ai.wallRunSide = 0;
      ai.isAttacking = false; ai.isDiveAttacking = false; ai.isBowDrawing = false;
      ai.bowChargeRatio = 0; ai.isHurtIframe = false; ai.isDead = this.isDead;
      ai.turnBank = 0; ai.windStrength = windStrength; ai.elapsedTime = elapsedTime;
      this.mesh.updateAnimation(ai, dt);
      return;
    }

    // --- 0. Watchtower Wind Elevator swirling ascent ---
    if (this.isOnElevator) {
      audio.updateHoverboardHum(false, 0, false, false);
      this.elevatorElapsed += dt;
      const rawT = clamp(this.elevatorElapsed / ELEVATOR_DURATION, 0, 1);
      const ease = rawT < 0.5
        ? 2 * rawT * rawT
        : 1 - Math.pow(-2 * rawT + 2, 2) * 0.5;
      const bow = Math.sin(rawT * Math.PI);

      const spiralAngle = rawT * Math.PI * 2;
      const outBowX = Math.sin(Math.atan2(-1.4, 3.6)) * bow * 2.6 + Math.cos(spiralAngle) * bow * 0.55;
      const outBowZ = Math.cos(Math.atan2(-1.4, 3.6)) * bow * 2.6 + Math.sin(spiralAngle) * bow * 0.55;

      this.position.lerpVectors(this.elevatorStart, this.elevatorEnd, ease);
      this.position.x += outBowX;
      this.position.z += outBowZ;
      this.position.y += bow * 1.4;

      this.elevatorParticleTimer += dt;
      if (this.elevatorParticleTimer >= 0.08) {
        this.elevatorParticleTimer = 0;
        this.combatCallbacks?.onWindBurst?.(this.position, 6);
      }

      this.mesh.root.position.copy(this.position);
      this.mesh.root.rotation.y = this.facingYaw + rawT * Math.PI * 2;
      this.mesh.contactShadow.position.set(this.position.x, this.elevatorEnd.y + 0.055, this.position.z);
      (this.mesh.contactShadow.material as THREE.MeshBasicMaterial).opacity = 0.16;
      const ai = this.animInput;
      ai.horizSpeed = 6.0; ai.velY = 8.0; ai.isGrounded = false; ai.isGliding = false;
      ai.isDashing = false; ai.isSliding = false; ai.isClimbing = false; ai.isMantling = false;
      ai.isMounted = false; ai.isHoverBoosting = false; ai.isBridgeGrinding = false;
      ai.boardPitch = 0; ai.airSpinProgress = 0; ai.isGrappling = false; ai.wallRunSide = 0;
      ai.isAttacking = false; ai.isDiveAttacking = false; ai.isBowDrawing = false;
      ai.bowChargeRatio = 0; ai.isHurtIframe = false; ai.isDead = false;
      ai.turnBank = 0; ai.windStrength = windStrength; ai.elapsedTime = elapsedTime;
      this.mesh.updateAnimation(ai, dt);

      if (rawT >= 1) {
        this.isOnElevator = false;
        this.position.copy(this.elevatorEnd);
        this.velocity.set(0, 0, 0);
        this.isGrounded = true;
        this.hasDoubleJumped = false;
        this.stamina = 1.0;
        this.isExhausted = false;
        this.facingYaw = Math.atan2(LANDMARK_X - this.position.x, LANDMARK_Z - this.position.z);
        this.mesh.root.position.copy(this.position);
        this.mesh.root.rotation.y = this.facingYaw;
        this.mesh.triggerWindVaultEffect();
        this.combatCallbacks?.onWindBurst?.(this.position, 14);
        this.combatCallbacks?.onLandingDip?.(0.2);
        nativeBridge.hapticSuccess();
        const cb = this.onElevatorArrive;
        this.onElevatorArrive = undefined;
        cb?.();
      }
      return;
    }

    // 1-Tap Weapon Swap (Wind Blade -> Sun Bow -> Frost Staff)
    if (directWeapon) {
      this.setWeapon(directWeapon, audio);
    } else if (weaponSwapPressed) {
      this.cycleWeapon(audio);
    }

    if (!shrineEnv && mountPressed && !this.isMantling && !this.isGrappling) {
      this.toggleHoverboard(audio);
    }

    if (this.dashCooldown > 0) this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.hoverBoostCooldown > 0) this.hoverBoostCooldown = Math.max(0, this.hoverBoostCooldown - dt);
    if (this.hoverBoostTimer > 0) {
      this.hoverBoostTimer = Math.max(0, this.hoverBoostTimer - dt);
      if (this.hoverBoostTimer <= 0 || !this.isMounted || this.isExhausted) {
        this.hoverBoostTimer = 0;
        this.isHoverBoosting = false;
      }
    } else {
      this.isHoverBoosting = false;
    }
    if (this.dodgeIframeTimer > 0) this.dodgeIframeTimer = Math.max(0, this.dodgeIframeTimer - dt);
    if (this.hurtIframeTimer > 0) this.hurtIframeTimer = Math.max(0, this.hurtIframeTimer - dt);
    if (this.gustCooldown > 0) this.gustCooldown = Math.max(0, this.gustCooldown - dt);
    if (this.frostWaveCooldown > 0) this.frostWaveCooldown = Math.max(0, this.frostWaveCooldown - dt);
    if (this.bowShotCooldown > 0) this.bowShotCooldown = Math.max(0, this.bowShotCooldown - dt);
    if (this.grappleCooldown > 0) this.grappleCooldown = Math.max(0, this.grappleCooldown - dt);
    if (this.wallRunCooldown > 0) this.wallRunCooldown = Math.max(0, this.wallRunCooldown - dt);
    if (this.diveHitCooldown > 0) this.diveHitCooldown = Math.max(0, this.diveHitCooldown - dt);
    if (this.glideBoostTimer > 0) this.glideBoostTimer = Math.max(0, this.glideBoostTimer - dt);
    if (this.climbCooldown > 0) this.climbCooldown = Math.max(0, this.climbCooldown - dt);

    // Coyote time & jump input buffer timers
    if (this.isGrounded) {
      this.coyoteTimer = COYOTE_TIME;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }
    if (jumpPressed) {
      this.jumpBufferTimer = JUMP_BUFFER_TIME;
    } else if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    // --- 0.5. Wind-Hook Grapple Tether initiation & high-velocity slingshot zip ---
    if (
      grapplePressed &&
      !this.isGrappling &&
      !this.isMantling &&
      this.grappleCooldown <= 0 &&
      grappleSystem.getLockedAnchorPosition(this.grappleTarget)
    ) {
      this.isGrappling = true;
      this.isGrounded = false;
      this.isGliding = false;
      this.isClimbing = false;
      this.isWallRunning = false;
      this.wallRunSide = 0;
      this.isSliding = false;
      this.isDashing = false;
      this.isDiveAttacking = false;
      this.isMounted = false;
      this.isHoverBoosting = false;
      this.isBridgeGrinding = false;
      this.hoverBoostTimer = 0;
      this.airSpinTimer = 0;
      this.airSpinReadyReward = false;
      this.isBowDrawing = false;
      this.bowDrawTimer = 0;
      this.bowChargeRatio = 0;
      this.mesh.setBowChargeProgress(0);
      this.attackTimer = 0;
      this.attackBuffered = false;

      this.grappleStart.copy(this.position);
      const dist = this.grappleStart.distanceTo(this.grappleTarget);
      this.grappleDuration = clamp(dist / (31.0 * this.grappleSpeedMultiplier), 0.18, 0.72);
      this.grappleElapsed = 0;
      this.grappleSparkTimer = 0;
      const gdx = this.grappleTarget.x - this.position.x;
      const gdz = this.grappleTarget.z - this.position.z;
      if (gdx * gdx + gdz * gdz > 0.04) {
        this.facingYaw = Math.atan2(gdx, gdz);
      }
      audio.playGrappleZip();
      nativeBridge.hapticMedium();
      this.combatCallbacks?.onWindBurst?.(this.position, 14);
    }

    if (this.isGrappling) {
      audio.updateHoverboardHum(false, 0, false, false);
      this.grappleElapsed += dt;
      const rawT = clamp(this.grappleElapsed / this.grappleDuration, 0, 1);
      // Fast slingshot pull curve with gentle upward arc clearing overhangs cleanly
      const ease = 0.28 * rawT + 0.72 * rawT * rawT;
      this.position.lerpVectors(this.grappleStart, this.grappleTarget, ease);
      this.position.y += Math.sin(rawT * Math.PI) * 1.45;

      this.grappleSparkTimer += dt;
      if (this.grappleSparkTimer >= 0.06) {
        this.grappleSparkTimer = 0;
        this.combatCallbacks?.onWindBurst?.(this.position, 5);
      }

      const gFloor = shrineEnv
        ? shrineEnv.getFloorHeight(this.position.x, this.position.z, this.position.y)
        : Math.max(
            getTerrainHeight(this.position.x, this.position.z),
            skyIslands.getFloorHeight(this.position.x, this.position.z, this.position.y),
            WATER_LEVEL
          );
      this.mesh.root.position.copy(this.position);
      this.mesh.root.rotation.y = this.facingYaw;
      if (gFloor > -500) {
        this.contactShadowState.visible = true;
        this.contactShadowState.x = this.position.x;
        this.contactShadowState.surfaceY = gFloor;
        this.contactShadowState.z = this.position.z;
        this.contactShadowState.strength = clamp(0.62 - Math.max(0, this.position.y - gFloor) * 0.05, 0.06, 0.55);
      } else {
        this.contactShadowState.visible = false;
      }

      const earlyRelease = jumpPressed && rawT > 0.28;
      if (rawT >= 1.0 || earlyRelease) {
        this.isGrappling = false;
        this.grappleCooldown = 0.24 * this.grappleCooldownMultiplier;
        this.hasDoubleJumped = false;
        this.airTime = 0.16;
        this.jumpBufferTimer = 0;
        this.refillStamina(0.16);

        const gx = this.grappleTarget.x - this.grappleStart.x;
        const gz = this.grappleTarget.z - this.grappleStart.z;
        const gHoriz = Math.hypot(gx, gz);
        const launchDirX = gHoriz > 0.2 ? gx / gHoriz : Math.sin(this.facingYaw);
        const launchDirZ = gHoriz > 0.2 ? gz / gHoriz : Math.cos(this.facingYaw);
        this.facingYaw = Math.atan2(launchDirX, launchDirZ);
        this.velocity.set(launchDirX * 13.8, 11.4, launchDirZ * 13.8);
        this.position.y += 0.45;
        this.mesh.triggerWindVaultEffect();
        this.combatCallbacks?.onWindBurst?.(this.position, 14);
        nativeBridge.hapticLight();
      }

      const ai = this.animInput;
      ai.horizSpeed = 24.0; ai.velY = 2.0; ai.isGrounded = false; ai.isGliding = false;
      ai.isDashing = false; ai.isSliding = false; ai.isClimbing = false; ai.isMantling = false;
      ai.climbPhase = 0; ai.isMounted = false; ai.isHoverBoosting = false; ai.isBridgeGrinding = false;
      ai.boardPitch = 0; ai.airSpinProgress = 0; ai.isGrappling = this.isGrappling; ai.wallRunSide = 0;
      ai.grappleDirX = this.grappleTarget.x - this.position.x; ai.grappleDirY = this.grappleTarget.y - this.position.y; ai.grappleDirZ = this.grappleTarget.z - this.position.z;
      ai.isAttacking = false; ai.isDiveAttacking = false; ai.isBowDrawing = false;
      ai.bowChargeRatio = 0; ai.isHurtIframe = this.hurtIframeTimer > 0; ai.isDead = false;
      ai.turnBank = 0; ai.windStrength = windStrength; ai.elapsedTime = elapsedTime;
      this.mesh.updateAnimation(ai, dt);
      this.wasGrounded = false;
      this.wasGliding = false;
      return;
    }

    // --- 1. Smooth Ledge Mantle completion ---
    if (this.isMantling) {
      audio.updateHoverboardHum(false, 0, false, false);
      this.mantleTimer += dt;
      const t = clamp(this.mantleTimer / MANTLE_DURATION, 0, 1);
      const ease = 1 - (1 - t) * (1 - t);
      this.position.lerpVectors(this.mantleStart, this.mantleEnd, ease);
      this.position.y += Math.sin(t * Math.PI) * 0.42;

      this.mesh.root.position.copy(this.position);
      this.mesh.root.rotation.y = this.facingYaw;
      this.mesh.contactShadow.position.set(this.position.x, this.mantleEnd.y + 0.055, this.position.z);
      const ai = this.animInput;
      ai.horizSpeed = 4.0; ai.velY = 4.0; ai.isGrounded = false; ai.isGliding = false;
      ai.isDashing = false; ai.isSliding = false; ai.isClimbing = false; ai.isMantling = true;
      ai.climbPhase = 0; ai.isMounted = false; ai.isHoverBoosting = false; ai.isBridgeGrinding = false;
      ai.boardPitch = 0; ai.airSpinProgress = 0; ai.isGrappling = false; ai.wallRunSide = 0;
      ai.isAttacking = false; ai.isDiveAttacking = false; ai.isBowDrawing = false;
      ai.bowChargeRatio = 0; ai.isHurtIframe = false; ai.isDead = false;
      ai.turnBank = 0; ai.windStrength = windStrength; ai.elapsedTime = elapsedTime;
      this.mesh.updateAnimation(ai, dt);

      if (t >= 1) {
        this.isMantling = false;
        this.isGrounded = true;
        this.position.copy(this.mantleEnd);
        this.velocity.set(Math.sin(this.facingYaw) * 2.2, 0, Math.cos(this.facingYaw) * 2.2);
        this.coyoteTimer = COYOTE_TIME;
        this.hasDoubleJumped = false;
      }
      return;
    }

    const moveMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
    const sinCam = Math.sin(cameraYaw);
    const cosCam = Math.cos(cameraYaw);
    const wishX = input.moveX * cosCam - input.moveY * sinCam;
    const wishZ = -input.moveX * sinCam - input.moveY * cosCam;

    // --- 1.5. Active Wall-Running & Wall-Jump Vaults (up to 2.0s) ---
    if (this.isWallRunning) {
      audio.updateHoverboardHum(false, 0, false, false);
      this.isSprinting = false;
      this.isSliding = false;
      this.isGliding = false;
      this.isGrounded = false;
      this.wallRunTimer += dt;

      const pullingAway =
        moveMag > 0.25 && wishX * this.wallRunNormalX + wishZ * this.wallRunNormalZ > 0.65;

      if (jumpPressed || this.jumpBufferTimer > 0) {
        // High-momentum Wall-Jump Vault kicking cleanly off the wall!
        const kickX = this.wallRunNormalX * 8.2 + this.wallRunTanX * 10.6;
        const kickZ = this.wallRunNormalZ * 8.2 + this.wallRunTanZ * 10.6;
        this.velocity.set(kickX, 11.6, kickZ);
        this.facingYaw = Math.atan2(kickX, kickZ);
        this.isWallRunning = false;
        this.wallRunSide = 0;
        this.wallRunCooldown = 0.28;
        this.jumpBufferTimer = 0;
        this.hasDoubleJumped = false;
        this.airTime = 0.08;
        this.mesh.triggerWindVaultEffect();
        this.combatCallbacks?.onWindBurst?.(this.position, 14);
        audio.playWallJump();
        nativeBridge.hapticMedium();
      } else if (
        this.wallRunTimer >= WALL_RUN_MAX_DURATION ||
        this.isExhausted ||
        this.stamina <= 0.02 ||
        pullingAway
      ) {
        this.isWallRunning = false;
        this.wallRunSide = 0;
        this.wallRunCooldown = 0.30;
        this.velocity.set(
          this.wallRunTanX * 8.4 + this.wallRunNormalX * 2.8,
          Math.max(this.velocity.y, 1.8),
          this.wallRunTanZ * 8.4 + this.wallRunNormalZ * 2.8
        );
      } else {
        const normT = this.wallRunTimer / WALL_RUN_MAX_DURATION;
        this.velocity.x = this.wallRunTanX * WALL_RUN_SPEED;
        this.velocity.z = this.wallRunTanZ * WALL_RUN_SPEED;
        this.velocity.y = 2.0 - normT * 3.8;

        this.position.x += (this.velocity.x - this.wallRunNormalX * 1.5) * dt;
        this.position.y += this.velocity.y * dt;
        this.position.z += (this.velocity.z - this.wallRunNormalZ * 1.5) * dt;

        // Keep flush against world & parkour masonry walls (or shrine walls only)
        if (shrineEnv) {
          shrineEnv.resolveCollisions(this.position, PLAYER_RADIUS);
        } else {
          chunkManager.resolveCircleCollisions(this.position, PLAYER_RADIUS);
          watchtower.resolveHorizontalCollision(this.position, PLAYER_RADIUS);
          biomeLandmarks.resolveCollisions(this.position, PLAYER_RADIUS);
          skyIslands.resolveCollisions(this.position, PLAYER_RADIUS);
          if (resolveEnemyCollisions) {
            resolveEnemyCollisions(this.position, PLAYER_RADIUS);
          }
        }

        // Verify the wall still supports the explorer on their running flank
        let wallStillPresent = false;
        if (
          activeWallRunFinder &&
          activeWallRunFinder(this.position, this.wallRunTanX, this.wallRunTanZ, PLAYER_RADIUS, this.tmpClimbHit)
        ) {
          wallStillPresent = true;
        } else if (
          !shrineEnv &&
          chunkManager.findWallRunObstacle(
            this.position,
            this.wallRunTanX,
            this.wallRunTanZ,
            PLAYER_RADIUS,
            this.tmpClimbHit
          )
        ) {
          wallStillPresent = true;
        } else if (!shrineEnv) {
          // Check Watchtower shaft flank or steep cliff flank along -wallRunNormal
          const wtDist = Math.hypot(this.position.x - LANDMARK_X, this.position.z - LANDMARK_Z);
          const wtBaseY = watchtower.worldPosition.y;
          if (
            wtDist > 3.25 &&
            wtDist < 5.35 &&
            this.position.y > wtBaseY + 1.4 &&
            this.position.y < wtBaseY + 16.4
          ) {
            wallStillPresent = true;
            const invD = 1 / wtDist;
            this.wallRunNormalX = (this.position.x - LANDMARK_X) * invD;
            this.wallRunNormalZ = (this.position.z - LANDMARK_Z) * invD;
            let tx = -this.wallRunNormalZ;
            let tz = this.wallRunNormalX;
            if (tx * this.wallRunTanX + tz * this.wallRunTanZ < 0) {
              tx = -tx;
              tz = -tz;
            }
            this.wallRunTanX = tx;
            this.wallRunTanZ = tz;
          } else {
            const checkX = this.position.x - this.wallRunNormalX * 1.45;
            const checkZ = this.position.z - this.wallRunNormalZ * 1.45;
            const flankY = getTerrainHeight(checkX, checkZ);
            if (flankY - this.position.y > 0.45 && flankY > WATER_LEVEL + 1.0) {
              wallStillPresent = true;
            }
          }
        }

        this.stamina = Math.max(0, this.stamina - 0.12 * this.staminaDrainMultiplier * dt);
        this.staminaRegenDelay = this.staminaRegenDelayBase;
        if (this.stamina <= 0.001) this.isExhausted = true;

        this.facingYaw = lerpAngle(
          this.facingYaw,
          Math.atan2(this.wallRunTanX, this.wallRunTanZ),
          1 - Math.exp(-16 * dt)
        );
        this.animPhase += dt * 13.5;

        this.wallRunSparkTimer -= dt;
        if (this.wallRunSparkTimer <= 0) {
          this.wallRunSparkTimer = 0.09;
          this.combatCallbacks?.onSlideSparks?.(this.position);
        }
        this.wallRunStepTimer -= dt;
        if (this.wallRunStepTimer <= 0) {
          this.wallRunStepTimer = 0.17;
          audio.playFootstep('stone', true);
        }

        const gFloor = shrineEnv
          ? shrineEnv.getFloorHeight(this.position.x, this.position.z, this.position.y)
          : Math.max(
              getTerrainHeight(this.position.x, this.position.z),
              watchtower.getFloorHeight(this.position.x, this.position.z, this.position.y),
              skyIslands.getFloorHeight(this.position.x, this.position.z, this.position.y)
            );

        if (!wallStillPresent) {
          this.isWallRunning = false;
          this.wallRunSide = 0;
          this.wallRunCooldown = 0.24;
          this.velocity.y = Math.max(this.velocity.y, 2.4);
        } else if (this.position.y <= gFloor + 0.08 && this.velocity.y <= 0) {
          this.position.y = gFloor;
          this.velocity.y = 0;
          this.isWallRunning = false;
          this.wallRunSide = 0;
          this.wallRunCooldown = 0.22;
          this.isGrounded = true;
        }

        this.mesh.root.position.copy(this.position);
        this.mesh.root.rotation.y = this.facingYaw;
        if (gFloor > -500) {
          this.contactShadowState.visible = true;
          this.contactShadowState.x = this.position.x;
          this.contactShadowState.surfaceY = gFloor;
          this.contactShadowState.z = this.position.z;
          this.contactShadowState.strength = clamp(0.62 - Math.max(0, this.position.y - gFloor) * 0.08, 0.08, 0.62);
        } else {
          this.contactShadowState.visible = false;
        }
        const ai = this.animInput;
        ai.horizSpeed = WALL_RUN_SPEED; ai.velY = this.velocity.y; ai.isGrounded = false; ai.isGliding = false;
        ai.isDashing = false; ai.isSliding = false; ai.isClimbing = false; ai.isMantling = false;
        ai.climbPhase = 0; ai.isMounted = false; ai.isHoverBoosting = false; ai.isBridgeGrinding = false;
        ai.boardPitch = 0; ai.airSpinProgress = 0; ai.isGrappling = false; ai.wallRunSide = this.wallRunSide;
        ai.isAttacking = false; ai.isDiveAttacking = false; ai.isBowDrawing = false;
        ai.bowChargeRatio = 0; ai.isHurtIframe = this.hurtIframeTimer > 0; ai.isDead = false;
        ai.turnBank = 0; ai.windStrength = windStrength; ai.elapsedTime = elapsedTime;
        this.mesh.updateAnimation(ai, dt);
        this.wasGrounded = this.isGrounded;
        this.wasGliding = false;
        return;
      }
    }

    // --- 2. Active Cliff / Boulder / Ruin Climbing ---
    if (this.isClimbing) {
      audio.updateHoverboardHum(false, 0, false, false);
      this.isSprinting = false;
      this.isSliding = false;
      this.isGliding = false;
      this.isGrounded = false;
      this.hasDoubleJumped = false;

      // Face into the wall
      const intoX = -this.climbNormalX;
      const intoZ = -this.climbNormalZ;
      this.facingYaw = lerpAngle(this.facingYaw, Math.atan2(intoX, intoZ), 1 - Math.exp(-16 * dt));

      // Project movement stick into wall-up (pushing into wall) and wall-tangent (shimmy)
      const pushIntoWall = moveMag > 0.08 ? (wishX * intoX + wishZ * intoZ) : 0;
      const tanX = -this.climbNormalZ;
      const tanZ = this.climbNormalX;
      const shimmy = moveMag > 0.08 ? (wishX * tanX + wishZ * tanZ) : 0;

      // Pulling firmly away from the wall releases grip cleanly
      if (pushIntoWall < -0.55 || this.isExhausted || this.stamina <= 0.01) {
        this.isClimbing = false;
        this.climbCooldown = 0.35;
        this.velocity.set(this.climbNormalX * 3.2, 1.2, this.climbNormalZ * 3.2);
      } else if (jumpPressed) {
        // Crisp Wall Vault Leap upward while climbing!
        this.stamina = Math.max(0, this.stamina - 0.14 * this.staminaDrainMultiplier);
        this.staminaRegenDelay = this.staminaRegenDelayBase;
        if (this.stamina <= 0.001) this.isExhausted = true;
        this.position.y += 1.15;
        this.climbPhase += 2.6;
        audio.playJump();
        nativeBridge.hapticLight();
        this.combatCallbacks?.onDodgeDust(this.position);
      } else {
        const climbMove = clamp(pushIntoWall, -0.5, 1.0);
        const dy = climbMove * CLIMB_SPEED * dt;
        this.position.y += dy;
        this.position.x += tanX * shimmy * 2.5 * dt;
        this.position.z += tanZ * shimmy * 2.5 * dt;

        const movingOnWall = Math.abs(climbMove) + Math.abs(shimmy);
        if (movingOnWall > 0.1) {
          this.climbPhase += dt * 7.8 * Math.min(1.4, movingOnWall);
          this.stepTimer += dt;
          if (this.stepTimer >= 0.34) {
            this.stepTimer = 0;
            audio.playFootstep('stone', false);
          }
          this.stamina = Math.max(0, this.stamina - 0.20 * this.staminaDrainMultiplier * dt);
          this.staminaRegenDelay = this.staminaRegenDelayBase;
          if (this.stamina <= 0.001) this.isExhausted = true;
        }
      }

      // Check if we reached the top lip for a smooth Ledge Mantle!
      if (this.isClimbing) {
        const lipX = this.position.x + intoX * 1.15;
        const lipZ = this.position.z + intoZ * 1.15;
        if (this.climbIsTerrain) {
          const lipTerrainY = getTerrainHeight(lipX, lipZ);
          const beyondY = getTerrainHeight(lipX + intoX * 0.85, lipZ + intoZ * 0.85);
          const slopeBeyond = Math.abs(beyondY - lipTerrainY) / 0.85;
          if (lipTerrainY - this.position.y <= 1.2 && slopeBeyond < 0.58) {
            this.beginMantle(lipX, Math.max(lipTerrainY, this.position.y + 0.35), lipZ, audio);
            return;
          }
          const feetY = getTerrainHeight(this.position.x, this.position.z);
          if (this.position.y < feetY) {
            this.position.y = feetY;
            this.isClimbing = false;
            this.isGrounded = true;
          }
        } else {
          if (this.climbTargetTopY - this.position.y <= 1.25) {
            const landX = this.position.x + intoX * 1.05;
            const landZ = this.position.z + intoZ * 1.05;
            this.beginMantle(landX, this.climbTargetTopY, landZ, audio);
            return;
          }
          const gY = getTerrainHeight(this.position.x, this.position.z);
          if (this.position.y <= gY + 0.05 && pushIntoWall <= 0) {
            this.position.y = gY;
            this.isClimbing = false;
            this.isGrounded = true;
          }
        }
      }

      this.mesh.root.position.copy(this.position);
      this.mesh.root.rotation.y = this.facingYaw;
      const gFloor = getTerrainHeight(this.position.x, this.position.z);
      this.mesh.contactShadow.position.set(this.position.x, gFloor + 0.055, this.position.z);
      (this.mesh.contactShadow.material as THREE.MeshBasicMaterial).opacity =
        clamp(0.62 - Math.max(0, this.position.y - gFloor) * 0.08, 0.08, 0.62);
      const ai = this.animInput;
      ai.horizSpeed = 0; ai.velY = 0; ai.isGrounded = false; ai.isGliding = false;
      ai.isDashing = false; ai.isSliding = false; ai.isClimbing = true; ai.isMantling = false;
      ai.climbPhase = this.climbPhase; ai.isMounted = false; ai.isHoverBoosting = false; ai.isBridgeGrinding = false;
      ai.boardPitch = 0; ai.airSpinProgress = 0; ai.isGrappling = false; ai.wallRunSide = 0;
      ai.isAttacking = false; ai.isDiveAttacking = false; ai.isBowDrawing = false;
      ai.bowChargeRatio = 0; ai.isHurtIframe = this.hurtIframeTimer > 0; ai.isDead = false;
      ai.turnBank = 0; ai.windStrength = windStrength; ai.elapsedTime = elapsedTime;
      this.mesh.updateAnimation(ai, dt);
      return;
    }

    if (this.dashTimer > 0) {
      this.dashTimer = Math.max(0, this.dashTimer - dt);
      this.isDashing = this.dashTimer > 0;
    } else {
      this.isDashing = false;
    }
    this.isDodgeRolling = this.dodgeIframeTimer > 0;

    if (this.attackTimer > 0) {
      this.attackTimer = Math.max(0, this.attackTimer - dt);
    }
    if (this.comboWindowTimer > 0) {
      this.comboWindowTimer = Math.max(0, this.comboWindowTimer - dt);
      if (this.comboWindowTimer === 0) {
        this.comboStep = 0;
      }
    }

    // Hoverboard 360° Air Spin progress
    let airSpinProgress = 0;
    if (this.airSpinTimer > 0) {
      this.airSpinTimer = Math.max(0, this.airSpinTimer - dt);
      airSpinProgress = clamp(1 - this.airSpinTimer / AIR_SPIN_DURATION, 0, 1);
      if (airSpinProgress >= 0.80 && !this.isGrounded && this.isMounted) {
        this.airSpinReadyReward = true;
      }
    }

    // Compute slope along current movement direction for Downhill Slope Slide detection
    const curHorizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const probeDirX = moveMag > 0.08 ? wishX / moveMag : Math.sin(this.facingYaw);
    const probeDirZ = moveMag > 0.08 ? wishZ / moveMag : Math.cos(this.facingYaw);
    const curTerrainY = getTerrainHeight(this.position.x, this.position.z);
    const aheadTerrainY = getTerrainHeight(this.position.x + probeDirX * 1.15, this.position.z + probeDirZ * 1.15);
    const slopeAlongMove = (aheadTerrainY - curTerrainY) / 1.15;

    // --- 3. Wind-Hoverboard Boost / 360° Air Spin / Dodge-Roll / Slope Slide / Airborne Glide ---
    if (glideDashPressed) {
      if (this.isMounted) {
        if (this.isGrounded) {
          if (this.hoverBoostCooldown <= 0 && !this.isExhausted && this.stamina >= 0.16) {
            this.hoverBoostTimer = HOVER_BOOST_DURATION;
            this.hoverBoostCooldown = HOVER_BOOST_COOLDOWN;
            this.isHoverBoosting = true;
            this.dodgeIframeTimer = 0.25;
            this.stamina = Math.max(0, this.stamina - 0.22 * this.staminaDrainMultiplier);
            this.staminaRegenDelay = this.staminaRegenDelayBase;
            if (this.stamina <= 0.001) this.isExhausted = true;
            this.facingYaw = Math.atan2(probeDirX, probeDirZ);
            this.velocity.x = probeDirX * HOVER_BOOST_SPEED;
            this.velocity.z = probeDirZ * HOVER_BOOST_SPEED;
            this.mesh.triggerWindVaultEffect();
            this.combatCallbacks?.onWindBurst?.(this.position, 10);
            audio.playHoverBoost();
            nativeBridge.hapticLight();
          }
        } else if (this.airTime > 0.08 && this.airSpinTimer <= 0) {
          // Stylish Airborne Hoverboard 360° Air Spin! Clean landing refills +20% Stamina + golden spark ring!
          this.airSpinTimer = AIR_SPIN_DURATION;
          this.airSpinReadyReward = false;
          this.velocity.y = Math.max(this.velocity.y, 2.8);
          this.combatCallbacks?.onWindBurst?.(this.position, 10);
          audio.playHoverBoost();
          nativeBridge.hapticLight();
        }
      } else if (this.isGrounded) {
        const wantsDownhillSlide =
          slopeAlongMove < -0.15 &&
          (input.sprinting || curHorizSpeed > 5.8) &&
          !this.isSliding;

        if (wantsDownhillSlide && this.dashCooldown <= 0 && !this.isExhausted && this.stamina >= 0.12) {
          this.isSliding = true;
          this.slideTimer = 0.72;
          this.slideTotalTimer = 0;
          this.slideSparkTimer = 0;
          this.dashCooldown = 0.55;
          this.dodgeIframeTimer = 0.25;
          this.attackTimer = 0;
          this.attackBuffered = false;
          this.stamina = Math.max(0, this.stamina - 0.14 * this.staminaDrainMultiplier);
          this.staminaRegenDelay = this.staminaRegenDelayBase;
          if (this.stamina <= 0.001) this.isExhausted = true;
          this.facingYaw = Math.atan2(probeDirX, probeDirZ);
          const boost = clamp(SLIDE_SPEED + Math.abs(slopeAlongMove) * 7.5, SLIDE_SPEED, SLIDE_MAX_SPEED);
          this.velocity.x = probeDirX * boost;
          this.velocity.z = probeDirZ * boost;
          audio.playSlopeSlide();
          nativeBridge.hapticLight();
          this.combatCallbacks?.onSlideSparks?.(this.position);
        } else if (this.dashCooldown <= 0 && !this.isExhausted && this.stamina >= 0.14) {
          this.isSliding = false;
          this.dashTimer = DASH_DURATION;
          this.dodgeIframeTimer = DODGE_IFRAME_DURATION;
          this.dashCooldown = DASH_COOLDOWN;
          this.isDashing = true;
          this.isDodgeRolling = true;
          this.attackTimer = 0;
          this.attackBuffered = false;
          this.stamina = Math.max(0, this.stamina - 0.22 * this.staminaDrainMultiplier);
          this.staminaRegenDelay = this.staminaRegenDelayBase;
          if (this.stamina <= 0.001) this.isExhausted = true;
          this.facingYaw = Math.atan2(probeDirX, probeDirZ);
          this.velocity.x = probeDirX * DASH_SPEED;
          this.velocity.z = probeDirZ * DASH_SPEED;
          audio.playDash();
          nativeBridge.hapticLight();
          this.combatCallbacks?.onDodgeDust(this.position);
        }
      } else if (!this.isDiveAttacking && (!this.isExhausted || this.isGliding)) {
        this.isGliding = !this.isGliding;
      }
    }

    // Active Downhill Slope Slide update
    if (this.isSliding) {
      this.slideTimer -= dt;
      this.slideTotalTimer += dt;
      this.slideSparkTimer += dt;
      if (this.slideSparkTimer >= 0.065) {
        this.slideSparkTimer = 0;
        this.combatCallbacks?.onSlideSparks?.(this.position);
      }
      if (slopeAlongMove < -0.18 && this.slideTotalTimer < 1.45) {
        this.slideTimer = Math.max(this.slideTimer, 0.2);
      }
      if (this.slideTimer <= 0 || !this.isGrounded || curHorizSpeed < 4.5) {
        this.isSliding = false;
      }
    }

    // --- 4. Jump (Hoverboard Big-Air Launch + Jump-to-Glider OR Coyote + Wind Vault + Glider) ---
    if (this.jumpBufferTimer > 0 && (this.isGrounded || this.coyoteTimer > 0)) {
      if (this.isMounted) {
        const rampLift = clamp(slopeAlongMove * 4.5, 0, 3.2);
        this.velocity.y = HOVER_JUMP_VELOCITY + rampLift;
        this.isGrounded = false;
        this.isGliding = false;
        this.isBridgeGrinding = false;
        this.coyoteTimer = 0;
        this.jumpBufferTimer = 0;
        this.airTime = 0;
        this.jumpHoldAirTimer = 0;
        this.hasDoubleJumped = false;
        this.mesh.triggerWindVaultEffect();
        this.combatCallbacks?.onWindBurst?.(this.position, 10);
        audio.playWindVault();
        nativeBridge.hapticLight();
      } else {
        this.performGroundJump(audio, this.isSliding);
      }
    } else if (jumpPressed && !this.isGrounded && !this.isDiveAttacking) {
      if (this.isMounted && this.airTime > 0.08 && !this.isExhausted) {
        // Tapping Jump mid-air on Hoverboard smoothly transitions straight into the backpack glider!
        this.isMounted = false;
        this.isHoverBoosting = false;
        this.isBridgeGrinding = false;
        this.hoverBoostTimer = 0;
        this.airSpinTimer = 0;
        this.airSpinReadyReward = false;
        this.isGliding = true;
        this.hasDoubleJumped = true;
        this.jumpBufferTimer = 0;
        if (this.velocity.y < 1.2) this.velocity.y = 1.2;
        this.mesh.triggerWindVaultEffect();
        nativeBridge.hapticLight();
      } else if (!this.hasDoubleJumped && !this.isGliding && this.airTime > 0.06) {
        this.performWindVault(wishX, wishZ, moveMag, audio);
      } else if (this.airTime > 0.14 && (!this.isExhausted || this.isGliding)) {
        this.isGliding = !this.isGliding;
        this.jumpBufferTimer = 0;
      }
    }

    // Hold Jump in mid-air to smoothly unfurl glider after peak / Wind Vault / Hoverboard jump
    if (
      input.jumpHeld &&
      !this.isGrounded &&
      !this.isGliding &&
      !this.isDiveAttacking &&
      !this.isExhausted &&
      this.velocity.y < -0.6 &&
      this.airTime > 0.22
    ) {
      this.jumpHoldAirTimer += dt;
      if (this.jumpHoldAirTimer >= 0.18) {
        this.isMounted = false;
        this.isHoverBoosting = false;
        this.isBridgeGrinding = false;
        this.hoverBoostTimer = 0;
        this.airSpinTimer = 0;
        this.airSpinReadyReward = false;
        this.isGliding = true;
      }
    } else {
      this.jumpHoldAirTimer = 0;
    }

    // --- 5. Three-Weapon Elemental Combat (Wind Blade / Sun Bow / Frost Staff) ---
    if (this.activeWeapon === 'blade') {
      if (attackPressed) {
        if (this.isMounted) {
          this.isMounted = false;
          this.isHoverBoosting = false;
          this.isBridgeGrinding = false;
          this.hoverBoostTimer = 0;
          this.airSpinTimer = 0;
          this.airSpinReadyReward = false;
        }
        if (!this.isGrounded && (this.isGliding || this.airTime > 0.08) && !this.isDiveAttacking) {
          this.isDiveAttacking = true;
          this.isGliding = false;
          this.isSliding = false;
          this.velocity.y = DIVE_FALL_SPEED;
          const fwdX = Math.sin(this.facingYaw);
          const fwdZ = Math.cos(this.facingYaw);
          if (
            this.combatCallbacks &&
            this.combatCallbacks.getSoftLockTarget(this.position, fwdX, fwdZ, this.tmpLockPos)
          ) {
            const tx = this.tmpLockPos.x - this.position.x;
            const tz = this.tmpLockPos.z - this.position.z;
            const d = Math.hypot(tx, tz);
            if (d > 0.2) {
              this.facingYaw = Math.atan2(tx, tz);
              this.velocity.x = (tx / d) * Math.min(12, d * 2.6);
              this.velocity.z = (tz / d) * Math.min(12, d * 2.6);
            }
          }
          this.mesh.triggerSlashEffect(2, true);
          this.combatCallbacks?.onWindBurst?.(this.position, 10);
          audio.playSwordSwing(2);
          nativeBridge.hapticMedium();
          this.combatCallbacks?.onMeleeSwing(this.position, this.facingYaw, 2, true);
          this.diveHitCooldown = 0.16;
        } else if (this.isGrounded && !this.isDashing) {
          this.isSliding = false;
          if (this.attackTimer <= 0.04) {
            this.performMeleeSwing(audio);
          } else if (this.attackTimer <= 0.13) {
            this.attackBuffered = true;
          }
        }
      }

      if (this.attackBuffered && this.attackTimer <= 0 && this.isGrounded && !this.isDashing) {
        this.attackBuffered = false;
        this.performMeleeSwing(audio);
      }
    } else if (this.activeWeapon === 'bow') {
      if (attackPressed && this.bowShotCooldown <= 0 && !this.isDashing) {
        if (this.isMounted) {
          this.isMounted = false;
          this.isHoverBoosting = false;
          this.isBridgeGrinding = false;
          this.hoverBoostTimer = 0;
          this.airSpinTimer = 0;
          this.airSpinReadyReward = false;
        }
        this.isSliding = false;
        this.isBowDrawing = true;
        this.bowDrawTimer = 0;
        this.bowChargeRatio = 0.08;
        this.mesh.setBowChargeProgress(this.bowChargeRatio);
      }

      if (this.isBowDrawing) {
        if (input.attackHeld && !attackReleased) {
          this.bowDrawTimer = Math.min(0.65, this.bowDrawTimer + dt * this.bowChargeSpeedMultiplier);
          this.bowChargeRatio = clamp(this.bowDrawTimer / 0.42, 0.08, 1.0);
          this.mesh.setBowChargeProgress(this.bowChargeRatio);

          // Gently orient explorer toward locked target or camera aim while drawing Sun Bow
          const camFwdX = -sinCam;
          const camFwdZ = -cosCam;
          let aimYaw = Math.atan2(camFwdX, camFwdZ);
          if (
            this.combatCallbacks &&
            this.combatCallbacks.getSoftLockTarget(this.position, camFwdX, camFwdZ, this.tmpLockPos, 36.0)
          ) {
            const tx = this.tmpLockPos.x - this.position.x;
            const tz = this.tmpLockPos.z - this.position.z;
            if (tx * tx + tz * tz > 0.04) aimYaw = Math.atan2(tx, tz);
          }
          this.facingYaw = lerpAngle(this.facingYaw, aimYaw, 1 - Math.exp(-16 * dt));
        } else {
          const charged = this.bowDrawTimer >= 0.34;
          this.fireSolarArrow(cameraYaw, cameraPitch, charged, audio);
        }
      }
    } else {
      // Frost Staff (Ice Blue — Control): 2.5s CD sweeping frost wave freezing normal foes solid for 3.5s
      if (attackPressed && this.frostWaveCooldown <= 0 && !this.isDashing) {
        if (this.isMounted) {
          this.isMounted = false;
          this.isHoverBoosting = false;
          this.isBridgeGrinding = false;
          this.hoverBoostTimer = 0;
          this.airSpinTimer = 0;
          this.airSpinReadyReward = false;
        }
        this.isSliding = false;
        this.isGliding = false;
        this.frostWaveCooldown = FROST_WAVE_COOLDOWN;
        this.attackTimer = 0.28;

        const fwdX = Math.sin(this.facingYaw);
        const fwdZ = Math.cos(this.facingYaw);
        if (
          this.combatCallbacks &&
          this.combatCallbacks.getSoftLockTarget(this.position, fwdX, fwdZ, this.tmpLockPos, 10.5)
        ) {
          const tx = this.tmpLockPos.x - this.position.x;
          const tz = this.tmpLockPos.z - this.position.z;
          if (tx * tx + tz * tz > 0.04) {
            this.facingYaw = Math.atan2(tx, tz);
          }
        }

        this.mesh.triggerFrostWaveEffect();
        audio.playFrostWave();
        nativeBridge.hapticMedium();
        this.combatCallbacks?.onFrostWave(this.position, this.facingYaw);
      }
    }

    if (this.isDiveAttacking && this.diveHitCooldown <= 0) {
      this.diveHitCooldown = 0.14;
      this.combatCallbacks?.onMeleeSwing(this.position, this.facingYaw, 2, true);
    }

    // --- 6. Gust Blast (Ranged Wind Projectile) ---
    if (gustPressed && this.gustCooldown <= 0) {
      this.gustCooldown = this.gustCooldownDuration;
      this.tmpOrigin.set(this.position.x, this.position.y + 1.25, this.position.z);

      const camFwdX = -sinCam;
      const camFwdZ = -cosCam;
      let dirX = Math.sin(this.facingYaw);
      let dirY = 0;
      let dirZ = Math.cos(this.facingYaw);

      if (
        this.combatCallbacks &&
        this.combatCallbacks.getSoftLockTarget(this.position, camFwdX, camFwdZ, this.tmpLockPos)
      ) {
        const tx = this.tmpLockPos.x - this.tmpOrigin.x;
        const ty = this.tmpLockPos.y - this.tmpOrigin.y;
        const tz = this.tmpLockPos.z - this.tmpOrigin.z;
        const len = Math.hypot(tx, ty, tz);
        if (len > 0.1) {
          dirX = tx / len;
          dirY = ty / len;
          dirZ = tz / len;
          this.facingYaw = Math.atan2(tx, tz);
        }
      } else if (moveMag > 0.08) {
        dirX = wishX / moveMag;
        dirZ = wishZ / moveMag;
        this.facingYaw = Math.atan2(dirX, dirZ);
      }

      this.mesh.triggerSlashEffect(0, false);
      audio.playGustBlast();
      nativeBridge.hapticLight();
      this.combatCallbacks?.onGustBlast(this.tmpOrigin, dirX, dirY, dirZ);
    }

    if (this.isGliding && !this.wasGliding) {
      audio.playGliderOpen();
    }

    if (this.isGliding) {
      this.currentGlideDuration += dt;
    } else {
      this.currentGlideDuration = 0;
    }

    // Sky-Bridge Grinding detection when riding Wind-Hoverboard onto any glowing Sky Island Wind Bridge
    let grindingBridge = false;
    let bridgeDirX = 0;
    let bridgeDirZ = 0;
    if (
      this.isMounted &&
      this.velocity.y <= 3.5 &&
      skyIslands.getWindBridgeGrindInfo(
        this.position.x,
        this.position.y,
        this.position.z,
        this.tmpBridgeGrind
      )
    ) {
      grindingBridge = true;
      const refX = moveMag > 0.12 ? wishX : Math.sin(this.facingYaw);
      const refZ = moveMag > 0.12 ? wishZ : Math.cos(this.facingYaw);
      const sign = refX * this.tmpBridgeGrind.dirX + refZ * this.tmpBridgeGrind.dirZ >= 0 ? 1 : -1;
      bridgeDirX = this.tmpBridgeGrind.dirX * sign;
      bridgeDirZ = this.tmpBridgeGrind.dirZ * sign;
      if (!this.isBridgeGrinding) {
        nativeBridge.hapticMedium();
      }
      this.refillStamina(0.18 * dt);
    }
    this.isBridgeGrinding = grindingBridge;

    const isAttacking = this.attackTimer > 0 || this.isBowDrawing;
    const wantsSprint =
      !this.isMounted &&
      input.sprinting &&
      moveMag > 0.05 &&
      this.isGrounded &&
      !this.isExhausted &&
      !isAttacking &&
      !this.isSliding;
    this.isSprinting = wantsSprint;

    if (this.isGliding) {
      this.stamina = Math.max(0, this.stamina - 0.18 * this.staminaDrainMultiplier * dt);
      this.staminaRegenDelay = this.staminaRegenDelayBase;
      if (this.stamina <= 0.001) {
        this.isExhausted = true;
        this.isGliding = false;
      }
    } else if (this.isHoverBoosting) {
      this.stamina = Math.max(0, this.stamina - 0.24 * this.staminaDrainMultiplier * dt);
      this.staminaRegenDelay = this.staminaRegenDelayBase;
      if (this.stamina <= 0.001) {
        this.isExhausted = true;
        this.isHoverBoosting = false;
        this.hoverBoostTimer = 0;
      }
    } else if (wantsSprint) {
      this.stamina = Math.max(0, this.stamina - 0.24 * this.staminaDrainMultiplier * dt);
      this.staminaRegenDelay = this.staminaRegenDelayBase;
      if (this.stamina <= 0.001) {
        this.isExhausted = true;
      }
    } else if (this.staminaRegenDelay > 0) {
      this.staminaRegenDelay = Math.max(0, this.staminaRegenDelay - dt);
    } else if (this.isGrounded) {
      this.stamina = Math.min(1, this.stamina + this.staminaRegenRate * dt);
      if (this.isExhausted && this.stamina >= 0.32) {
        this.isExhausted = false;
      }
    }

    let targetSpeed = 0;
    if (this.isMounted) {
      if (this.isBridgeGrinding) {
        targetSpeed = HOVER_BRIDGE_GRIND_SPEED;
      } else if (this.isHoverBoosting) {
        targetSpeed = HOVER_BOOST_SPEED;
      } else if (moveMag > 0.05) {
        const hoverCruise = input.sprinting ? HOVER_CRUISE_SPEED : HOVER_CRUISE_SPEED * (0.45 + 0.55 * moveMag);
        targetSpeed = hoverCruise;
      } else {
        targetSpeed = 0;
      }
    } else if (this.isSliding) {
      const slopeBoost = slopeAlongMove < -0.08 ? Math.abs(slopeAlongMove) * 8.5 : 0;
      targetSpeed = clamp(SLIDE_SPEED + slopeBoost - this.slideTotalTimer * 2.2, 8.5, SLIDE_MAX_SPEED);
    } else if (this.isDashing) {
      targetSpeed = DASH_SPEED;
    } else if (isAttacking) {
      targetSpeed = moveMag > 0.15 ? (this.isBowDrawing ? 3.2 : 2.2) : 0;
    } else if (this.isGliding) {
      const baseGlide = GLIDE_SPEED * this.glideSpeedMultiplier * this.upgradeGlideSpeedMultiplier;
      const effGlide = this.glideBoostTimer > 0 ? Math.max(baseGlide, this.glideBoostSpeed) : baseGlide;
      targetSpeed = moveMag > 0.08 ? effGlide * (0.65 + 0.35 * moveMag) : effGlide * 0.72;
    } else if (moveMag > 0.05) {
      targetSpeed = wantsSprint ? SPRINT_SPEED : WALK_SPEED * (0.4 + 0.6 * moveMag);
    }

    const dirX = this.isBridgeGrinding
      ? bridgeDirX
      : moveMag > 0.05
        ? wishX / moveMag
        : Math.sin(this.facingYaw);
    const dirZ = this.isBridgeGrinding
      ? bridgeDirZ
      : moveMag > 0.05
        ? wishZ / moveMag
        : Math.cos(this.facingYaw);

    const targetVx = targetSpeed > 0 ? dirX * targetSpeed : 0;
    const targetVz = targetSpeed > 0 ? dirZ * targetSpeed : 0;

    const dotMove = this.velocity.x * dirX + this.velocity.z * dirZ;
    const isReversing = moveMag > 0.25 && dotMove < 0.25 * Math.hypot(this.velocity.x, this.velocity.z);
    const accel = this.isMounted
      ? this.isBridgeGrinding
        ? 11.0
        : this.isHoverBoosting
          ? 8.8
          : moveMag > 0.05
            ? 6.4
            : 3.2
      : this.isSliding
        ? 4.2
        : isAttacking
          ? 7.8
          : this.isGrounded
            ? moveMag > 0.05
              ? isReversing
                ? 17.2
                : 14.8
              : 17.5
            : this.isGliding
              ? 4.8
              : moveMag > 0.05
                ? 7.2
                : 1.6;
    this.velocity.x = damp(this.velocity.x, targetVx, accel, dt);
    this.velocity.z = damp(this.velocity.z, targetVz, accel, dt);

    // Thermal updraft lift (chamber-only when inside a Shrine)
    const updraft = shrineEnv
      ? shrineEnv.getUpdraftLift(this.position)
      : Math.max(
          biomeLandmarks.getUpdraftLift(this.position),
          skyIslands.getUpdraftLift(this.position),
          extraUpdraftLift
        );
    const inUpdraft = updraft > 0 && !this.isDiveAttacking;
    if (inUpdraft && !this.wasInUpdraft) {
      nativeBridge.hapticMedium();
    }
    this.wasInUpdraft = inUpdraft;

    if (this.isDiveAttacking) {
      this.velocity.y = Math.min(this.velocity.y, DIVE_FALL_SPEED);
    } else if (inUpdraft) {
      this.velocity.y = damp(this.velocity.y, this.isGliding ? updraft : updraft * 0.62, 6.5, dt);
      this.isGrounded = false;
    } else if (this.isGliding) {
      this.velocity.y = Math.max(this.glideMaxFall, this.velocity.y + GLIDE_GRAVITY * dt);
    } else {
      this.velocity.y += GRAVITY * dt;
    }

    if (shrineEnv && this.isGrounded) {
      this.tmpCarry.set(0, 0, 0);
      shrineEnv.getCarryDelta(this.position, dt, this.tmpCarry);
      this.position.add(this.tmpCarry);
    }

    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // Smooth rail centering while Sky-Bridge Grinding
    if (this.isBridgeGrinding) {
      this.position.x = damp(this.position.x, this.tmpBridgeGrind.centerX, 8.5, dt);
      this.position.z = damp(this.position.z, this.tmpBridgeGrind.centerZ, 8.5, dt);
    }

    // --- 7. Wall-Run Latch (diagonal sprint/jump alongside walls) OR Head-On Cliff/Ruin Climb Latch ---
    let startedWallRun = false;
    if (
      !this.isMounted &&
      this.wallRunCooldown <= 0 &&
      !this.isExhausted &&
      this.stamina > 0.12 &&
      !this.isDiveAttacking &&
      !this.isSliding &&
      !this.isDashing &&
      !isAttacking &&
      moveMag > 0.25 &&
      (!this.isGrounded || input.sprinting || curHorizSpeed > 5.0)
    ) {
      startedWallRun = this.tryStartWallRun(
        dirX,
        dirZ,
        chunkManager,
        watchtower,
        activeWallRunFinder,
        Boolean(shrineEnv)
      );
    }

    if (
      !shrineEnv &&
      !startedWallRun &&
      !this.isMounted &&
      this.climbCooldown <= 0 &&
      !this.isExhausted &&
      this.stamina > 0.14 &&
      !this.isDiveAttacking &&
      !this.isSliding &&
      !this.isDashing &&
      !isAttacking &&
      moveMag > 0.25
    ) {
      // A. Climbable boulders, desert spires, ice rocks, ruin pillars & arches
      if (chunkManager.findClimbableObstacle(this.position, dirX, dirZ, PLAYER_RADIUS, this.tmpClimbHit)) {
        this.isClimbing = true;
        this.isGliding = false;
        this.climbIsTerrain = false;
        this.climbNormalX = this.tmpClimbHit.normalX;
        this.climbNormalZ = this.tmpClimbHit.normalZ;
        this.climbTargetTopY = this.tmpClimbHit.topY;
        this.position.x = this.tmpClimbHit.wallX;
        this.position.z = this.tmpClimbHit.wallZ;
        this.velocity.set(0, 0, 0);
        nativeBridge.hapticLight();
      } else {
        // B. Steep terrain cliff face (slope > 34° ahead and rising above waist)
        const probeX = this.position.x + dirX * 0.9;
        const probeZ = this.position.z + dirZ * 0.9;
        const cliffAheadY = getTerrainHeight(probeX, probeZ);
        const rise = cliffAheadY - this.position.y;
        const towerCheck = watchtower.getFloorHeight(probeX, probeZ, this.position.y);
        if (rise > 0.72 && rise < 4.5 && towerCheck < -1000 && cliffAheadY > WATER_LEVEL + 1.2) {
          const hL = getTerrainHeight(probeX - 0.6, probeZ);
          const hR = getTerrainHeight(probeX + 0.6, probeZ);
          const hD = getTerrainHeight(probeX, probeZ - 0.6);
          const hU = getTerrainHeight(probeX, probeZ + 0.6);
          const gx = hL - hR;
          const gz = hD - hU;
          const gLen = Math.hypot(gx, gz);
          if (gLen > 0.01) {
            this.isClimbing = true;
            this.isGliding = false;
            this.climbIsTerrain = true;
            this.climbNormalX = gx / gLen;
            this.climbNormalZ = gz / gLen;
            this.climbTargetTopY = cliffAheadY + 1.0;
            this.velocity.set(0, 0, 0);
            nativeBridge.hapticLight();
          }
        }
      }
    }

    // Smooth circle-vs-circle pushback against world props (or chamber walls/pillars only)
    let terrainY = -9999;
    let towerFloorY = -9999;
    let climbableFloorY = -9999;
    let skyFloorY = -9999;
    let baseSurfaceY = -9999;
    let floorY = -9999;
    let overWater = false;
    let onStone = true;

    if (shrineEnv) {
      shrineEnv.resolveCollisions(this.position, PLAYER_RADIUS);
      baseSurfaceY = shrineEnv.getFloorHeight(this.position.x, this.position.z, this.position.y);
      floorY = baseSurfaceY;
    } else {
      chunkManager.resolveCircleCollisions(this.position, PLAYER_RADIUS);
      watchtower.resolveHorizontalCollision(this.position, PLAYER_RADIUS);
      campNpcs.resolveCollisions(this.position, PLAYER_RADIUS);
      biomeLandmarks.resolveCollisions(this.position, PLAYER_RADIUS);
      landmarkPuzzles.resolveCollisions(this.position, PLAYER_RADIUS);
      skyIslands.resolveCollisions(this.position, PLAYER_RADIUS);
      if (resolveEnemyCollisions && !this.isDodgeRolling) {
        resolveEnemyCollisions(this.position, PLAYER_RADIUS);
      }

      terrainY = getTerrainHeight(this.position.x, this.position.z);
      towerFloorY = watchtower.getFloorHeight(this.position.x, this.position.z, this.position.y);
      climbableFloorY = chunkManager.getClimbableFloorY(this.position.x, this.position.z, this.position.y);
      skyFloorY = skyIslands.getFloorHeight(this.position.x, this.position.z, this.position.y);
      baseSurfaceY = Math.max(terrainY, towerFloorY, climbableFloorY, skyFloorY);
      floorY = this.isMounted
        ? Math.max(baseSurfaceY, WATER_LEVEL) + HOVER_HEIGHT
        : Math.max(baseSurfaceY, WATER_LEVEL - 0.55);

      overWater =
        terrainY < WATER_LEVEL + 0.14 &&
        towerFloorY < -1000 &&
        climbableFloorY < -1000 &&
        skyFloorY < -1000;
      onStone =
        towerFloorY >= terrainY - 0.1 ||
        climbableFloorY >= terrainY - 0.1 ||
        skyFloorY >= terrainY - 0.1;
    }

    const prevFallSpeed = -this.velocity.y;
    const snapTolerance = this.isMounted ? 0.72 : 0.55;
    if (this.position.y <= floorY + 0.06 && this.velocity.y <= 0 && floorY > -500) {
      if (this.isMounted) {
        this.position.y = damp(this.position.y, floorY, 22, dt);
        if (this.position.y < floorY - 0.12) this.position.y = floorY - 0.12;
      } else {
        this.position.y = floorY;
      }
      this.velocity.y = 0;
      this.isGrounded = true;
      this.isGliding = false;
      this.airTime = 0;
      this.hasDoubleJumped = false;

      // Clean 360° Hoverboard Air Spin Landing reward (+20% Stamina, golden spark ring & chime!)
      if (this.isMounted && this.airSpinReadyReward) {
        this.airSpinReadyReward = false;
        this.airSpinTimer = 0;
        this.mesh.triggerTrickLandRing();
        this.combatCallbacks?.onGoldenBurst?.(this.position);
        audio.playTrickLandChime();
        nativeBridge.hapticSuccess();
        this.refillStamina(0.20);
      } else if (this.airSpinTimer > 0) {
        this.airSpinTimer = 0;
      }

      if (this.isDiveAttacking) {
        this.isDiveAttacking = false;
        this.attackTimer = 0.16;
        this.mesh.triggerPlungeShockwave(this.position);
        this.combatCallbacks?.onLandingDip?.(0.46);
        audio.playPlungeSlam();
        nativeBridge.hapticHeavy();
        this.combatCallbacks?.onDiveLand(this.position);
      }
    } else {
      if (this.isGrounded && floorY > -500 && this.position.y - floorY < snapTolerance && this.velocity.y <= 0) {
        this.position.y = this.isMounted ? damp(this.position.y, floorY, 18, dt) : floorY;
        this.velocity.y = 0;
      } else {
        this.isGrounded = false;
        this.airTime += dt;
      }
    }

    // Landing feedback + squash + surface-matched dust & SFX + subtle camera landing dip
    if (this.isGrounded && !this.wasGrounded && prevFallSpeed > 1.8) {
      const impact = clamp((prevFallSpeed - 1.5) / 14.0, 0.25, 1.0);
      const dipStrength = clamp((prevFallSpeed - 2.0) / 28.0, 0.12, 0.38);
      this.mesh.triggerLandingSquash(impact);
      this.combatCallbacks?.onLandingDip?.(dipStrength);
      nativeBridge.hapticMedium();
      if (overWater) {
        const strength = clamp(prevFallSpeed / 9.5, 0.7, 1.35);
        waterEffects.spawnSplash(this.position.x, this.position.z, strength);
        audio.playWaterSplash(strength);
      } else if (this.isMounted) {
        this.combatCallbacks?.onWindBurst?.(this.position, 8);
      } else {
        const landSurf = this.detectSurfaceType(
          this.position.x,
          this.position.z,
          terrainY,
          overWater,
          onStone,
          Boolean(shrineEnv)
        );
        const puffCount = Math.round(6 + impact * 8);
        this.combatCallbacks?.onSurfaceDust?.(this.position, landSurf, puffCount);
        audio.playLand(landSurf, impact);
      }
    }

    const shadowSurfaceY = this.isMounted ? Math.max(baseSurfaceY, WATER_LEVEL) : floorY;
    if (shadowSurfaceY > -500) {
      const heightAboveFloor = Math.max(0, this.position.y - shadowSurfaceY);
      const showContactShadow = !this.realtimeShadowsEnabled || !this.isGrounded || this.isMounted;
      this.contactShadowState.visible = showContactShadow || this.isGrounded;
      const shadowScale = clamp(1.0 - heightAboveFloor * 0.08, 0.35, 1.0);
      this.contactShadowState.x = this.position.x;
      this.contactShadowState.surfaceY = shadowSurfaceY;
      this.contactShadowState.z = this.position.z;
      this.contactShadowState.diameter = 1.25 * shadowScale;
      this.contactShadowState.strength = showContactShadow
        ? clamp(0.95 - heightAboveFloor * 0.09, 0.22, 0.95)
        : 0.45;
    } else {
      this.contactShadowState.visible = false;
    }

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    let yawRate = 0;
    if (horizSpeed > 0.35 && !isAttacking) {
      const targetFacing = Math.atan2(this.velocity.x, this.velocity.z);
      const prevYaw = this.facingYaw;
      const turnRate = this.isMounted
        ? this.isBridgeGrinding
          ? 14.0
          : 8.6
        : this.isGliding
          ? 6.0
          : this.isSliding
            ? 7.2
            : wantsSprint
              ? 13.5
              : 16.0;
      this.facingYaw = lerpAngle(this.facingYaw, targetFacing, 1 - Math.exp(-turnRate * dt));
      let yawDiff = ((this.facingYaw - prevYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      // Frame-rate independent angular velocity for lean/carving bank!
      yawRate = clamp(yawDiff / Math.max(dt, 0.004), -12, 12);
    }

    // Smooth lean-into-turns & terrain-aligned board pitch while carving!
    const speedFactor = clamp(horizSpeed / SPRINT_SPEED, 0, 1.2);
    const targetBank = this.isMounted
      ? clamp(-yawRate * 0.085, -0.44, 0.44)
      : this.isGliding
        ? clamp(-yawRate * 0.075, -0.34, 0.34)
        : this.isSliding
          ? clamp(-yawRate * 0.06, -0.26, 0.26)
          : clamp(-yawRate * 0.045 * speedFactor, -0.20, 0.20);
    this.turnBank = damp(this.turnBank, targetBank, 9.5, dt);

    const targetBoardPitch = this.isMounted
      ? this.isGrounded
        ? clamp(-slopeAlongMove * 0.48, -0.32, 0.32)
        : clamp(-this.velocity.y * 0.025, -0.36, 0.36)
      : 0;
    this.boardPitch = damp(this.boardPitch, targetBoardPitch, 10, dt);

    // Continuous Web Audio Wind-Hoverboard & Sky-Bridge Grind harmonic hum
    audio.updateHoverboardHum(
      this.isMounted,
      clamp(horizSpeed / HOVER_CRUISE_SPEED, 0, 1.45),
      this.isHoverBoosting,
      this.isBridgeGrinding
    );

    // Wind-Hoverboard water wake ripples, bridge-grind energy sparks, dust trails OR terrain footstep audio
    if (this.isMounted) {
      if (this.isBridgeGrinding) {
        this.hoverTrailTimer += dt;
        if (this.hoverTrailTimer >= 0.045) {
          this.hoverTrailTimer = 0;
          this.combatCallbacks?.onSlideSparks?.(this.position);
        }
      } else if (this.isGrounded && horizSpeed > 1.8) {
        if (overWater) {
          this.rippleTimer += dt;
          const wakeInterval = this.isHoverBoosting ? 0.08 : 0.12;
          if (this.rippleTimer >= wakeInterval) {
            this.rippleTimer = 0;
            waterEffects.spawnRipple(
              this.position.x,
              this.position.z,
              this.isHoverBoosting ? 1.15 : 0.88,
              0.78
            );
            if (this.isHoverBoosting || horizSpeed > 11) {
              waterEffects.spawnSplash(this.position.x, this.position.z, this.isHoverBoosting ? 0.65 : 0.42);
            }
          }
        } else {
          this.hoverTrailTimer += dt;
          const trailInterval = this.isHoverBoosting ? 0.055 : 0.095;
          if (this.hoverTrailTimer >= trailInterval) {
            this.hoverTrailTimer = 0;
            this.combatCallbacks?.onSlideSparks?.(this.position);
          }
        }
      }
    } else if (this.isGrounded && horizSpeed > 0.6 && !this.isDashing && !this.isSliding) {
      const stepInterval = wantsSprint ? 0.27 : 0.42;
      this.stepTimer += dt;
      if (this.stepTimer >= stepInterval) {
        this.stepTimer = 0;
        const surface = this.detectSurfaceType(
          this.position.x,
          this.position.z,
          terrainY,
          overWater,
          onStone,
          Boolean(shrineEnv)
        );
        audio.playFootstep(surface, wantsSprint);
        if (wantsSprint && !overWater) {
          this.sprintDustToggle = !this.sprintDustToggle;
          if (this.sprintDustToggle) {
            this.combatCallbacks?.onSurfaceDust?.(this.position, surface, 3);
          }
        }
      }

      if (overWater) {
        this.rippleTimer += dt;
        const rippleInterval = wantsSprint ? 0.2 : 0.32;
        if (this.rippleTimer >= rippleInterval) {
          this.rippleTimer = 0;
          waterEffects.spawnRipple(this.position.x, this.position.z, wantsSprint ? 0.85 : 0.65, 0.9);
        }
      }
    } else {
      this.stepTimer = 0.2;
      this.rippleTimer = 0.15;
    }

    this.mesh.root.position.copy(this.position);
    this.mesh.root.rotation.y = this.facingYaw;

    if (horizSpeed > 0.1) {
      this.animPhase += dt * (6.5 + clamp(horizSpeed / SPRINT_SPEED, 0, 1.2) * 6.0);
    }

    const ai = this.animInput;
    ai.horizSpeed = horizSpeed;
    ai.velY = this.velocity.y;
    ai.isGrounded = this.isGrounded;
    ai.isGliding = this.isGliding;
    ai.isDashing = this.isDashing;
    ai.isSliding = this.isSliding;
    ai.isClimbing = false;
    ai.isMantling = false;
    ai.climbPhase = this.climbPhase;
    ai.isMounted = this.isMounted;
    ai.isHoverBoosting = this.isHoverBoosting;
    ai.isBridgeGrinding = this.isBridgeGrinding;
    ai.boardPitch = this.boardPitch;
    ai.airSpinProgress = airSpinProgress;
    ai.isGrappling = false;
    ai.wallRunSide = 0;
    ai.isAttacking = isAttacking;
    ai.isDiveAttacking = this.isDiveAttacking;
    ai.isBowDrawing = this.isBowDrawing;
    ai.bowChargeRatio = this.bowChargeRatio;
    ai.isHurtIframe = this.hurtIframeTimer > 0 && !this.isDead;
    ai.isDead = this.isDead;
    ai.turnBank = this.turnBank;
    ai.windStrength = windStrength;
    ai.elapsedTime = elapsedTime;
    this.mesh.updateAnimation(ai, dt);

    this.wasGrounded = this.isGrounded;
    this.wasGliding = this.isGliding;
  }
}

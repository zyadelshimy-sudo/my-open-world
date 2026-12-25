import * as THREE from 'three';
import { clamp, damp, lerpAngle } from '../core/MathUtils';
import { InputManager } from '../controls/InputManager';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z, SPAWN_X, SPAWN_Z, WATER_LEVEL } from '../world/TerrainNoise';
import { Watchtower } from '../world/Watchtower';
import { ChunkManager, type ClimbHitInfo } from '../world/ChunkManager';
import { CampNPCs } from '../world/CampNPCs';
import { BiomeLandmarks } from '../world/BiomeLandmarks';
import { LandmarkPuzzles } from '../world/LandmarkPuzzles';
import { SkyIslands } from '../world/SkyIslands';
import { WaterEffects } from '../world/WaterEffects';
import { AudioManager, type SurfaceType } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { CharacterMesh } from './CharacterMesh';

const WALK_SPEED = 5.4;
const SPRINT_SPEED = 9.6;
const GLIDE_SPEED = 11.4;
const DASH_SPEED = 15.6;
const SLIDE_SPEED = 16.8;
const SLIDE_MAX_SPEED = 20.2;
const HOVER_HEIGHT = 0.45;
const HOVER_CRUISE_SPEED = 15.8;
const HOVER_BOOST_SPEED = 23.8;
const HOVER_BOOST_DURATION = 0.65;
const HOVER_BOOST_COOLDOWN = 0.55;
const HOVER_JUMP_VELOCITY = 12.2;
const DASH_DURATION = 0.30;
const DODGE_IFRAME_DURATION = 0.35;
const DASH_COOLDOWN = 0.62;
const HURT_IFRAME_DURATION = 0.80;

// Pro movement feel constants
const COYOTE_TIME = 0.12;
const JUMP_BUFFER_TIME = 0.15;
const JUMP_VELOCITY = 10.6;
const WIND_VAULT_VELOCITY = 10.4;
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
    outPos: THREE.Vector3
  ) => boolean;
  onMeleeSwing: (
    origin: THREE.Vector3,
    facingYaw: number,
    comboStep: number,
    isDive: boolean
  ) => void;
  onDiveLand: (origin: THREE.Vector3) => void;
  onGustBlast: (
    origin: THREE.Vector3,
    dirX: number,
    dirY: number,
    dirZ: number
  ) => void;
  onDodgeDust: (origin: THREE.Vector3) => void;
  onSlideSparks?: (origin: THREE.Vector3) => void;
  onWindBurst?: (origin: THREE.Vector3, count?: number) => void;
  onLandingDip?: (strength: number) => void;
  onPlayerDamaged: (health: number, maxHealth: number) => void;
  onPlayerDefeated: () => void;
}

/**
 * Handles Genshin / Breath-of-the-Wild style player locomotion & combat:
 * - Coyote time (0.12s) & jump buffering (0.15s)
 * - Rideable Wind-Hoverboard mount skimming ~0.45m over land, dunes, snow, Sky Islands, AND ocean
 * - Double Jump / Wind Vault with swirling cyan boot ring + hold/third-tap glider
 * - Automatic Cliff, Boulder & Ruin Climbing with smooth Ledge Mantle
 * - Downhill Slope Slide-Dash with extra downhill momentum & trailing dust sparks
 * - Mid-Air Plunge Slam (folds glider, rockets down, AoE shockwave + knockback + haptics)
 * - Watchtower Wind Elevator swirling ascent up to the Summit Balcony
 * - Smooth lean-into-turns, 3-hit Wind Blade combo, Gust Blast, stamina, and audio/haptics.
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
  public stamina = 1.0;
  public isExhausted = false;
  public glideSpeedMultiplier = 1.0;
  public currentGlideDuration = 0;

  // Health & Combat State
  public maxHealth = 5;
  public health = 5;
  public gustCooldown = 0;
  public gustCooldownDuration = GUST_BLAST_COOLDOWN;
  public staminaDrainMultiplier = 1.0;
  public staminaRegenRate = 0.42;
  public staminaRegenDelayBase = 0.35;
  public glideMaxFall = GLIDE_MAX_FALL;
  public upgradeGlideSpeedMultiplier = 1.0;
  public isRespawning = false;

  private readonly velocity = new THREE.Vector3();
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

  // 3-hit melee combo state
  private attackTimer = 0;
  private comboStep = 0;
  private comboWindowTimer = 0;
  private attackBuffered = false;
  private diveHitCooldown = 0;

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly tmpLockPos = new THREE.Vector3();
  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpClimbHit: ClimbHitInfo = {
    wallX: 0,
    wallZ: 0,
    normalX: 0,
    normalZ: 1,
    topY: 0,
  };
  private combatCallbacks: PlayerCombatCallbacks | null = null;

  constructor(scene: THREE.Scene, contactShadowTexture: THREE.Texture) {
    this.mesh = new CharacterMesh(contactShadowTexture);
    const startY = getTerrainHeight(SPAWN_X, SPAWN_Z);
    this.position.set(SPAWN_X, startY, SPAWN_Z);
    this.mesh.root.position.copy(this.position);
    this.mesh.root.rotation.y = this.facingYaw;
    this.mesh.contactShadow.position.set(SPAWN_X, startY + 0.06, SPAWN_Z);
    scene.add(this.mesh.root);
    scene.add(this.mesh.contactShadow);
    scene.add(this.mesh.plungeShockwave);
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

    this.mesh.triggerHurtAnim();
    audio.playPlayerHurt();
    nativeBridge.hapticHeavy();
    this.combatCallbacks?.onPlayerDamaged(this.health, this.maxHealth);

    if (this.health <= 0) {
      this.isRespawning = true;
      this.combatCallbacks?.onPlayerDefeated();
    }
    return true;
  }

  public teleportTo(x: number, y: number, z: number): void {
    this.position.set(x, y + 0.1, z);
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
    this.mesh.root.position.copy(this.position);
    this.mesh.contactShadow.position.set(x, y + 0.055, z);
  }

  public respawnAt(x: number, y: number, z: number): void {
    this.teleportTo(x, y, z);
    this.health = this.maxHealth;
    this.hurtIframeTimer = 1.5;
    this.dodgeIframeTimer = 0;
    this.isRespawning = false;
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
      this.hoverBoostTimer = 0;
      audio.playHoverMount(false);
      nativeBridge.hapticLight();
      return;
    }

    // Summon sleek Wind-Hoverboard beneath boots with cyan energy ripple + haptic tap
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
    if (isSlideJump) {
      this.mesh.triggerWindVaultEffect();
      this.combatCallbacks?.onWindBurst?.(this.position, 8);
    }
    audio.playJump();
    nativeBridge.hapticLight();
  }

  private performWindVault(wishX: number, wishZ: number, moveMag: number, audio: AudioManager): void {
    this.velocity.y = WIND_VAULT_VELOCITY;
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
    this.mesh.triggerWindVaultEffect();
    this.combatCallbacks?.onWindBurst?.(this.position, 14);
    audio.playWindVault();
    nativeBridge.hapticLight();
  }

  private beginMantle(targetX: number, targetY: number, targetZ: number, audio: AudioManager): void {
    this.isClimbing = false;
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

  public update(
    input: InputManager,
    cameraYaw: number,
    watchtower: Watchtower,
    chunkManager: ChunkManager,
    campNpcs: CampNPCs,
    biomeLandmarks: BiomeLandmarks,
    landmarkPuzzles: LandmarkPuzzles,
    skyIslands: SkyIslands,
    waterEffects: WaterEffects,
    audio: AudioManager,
    dt: number,
    elapsedTime: number,
    resolveEnemyCollisions?: (pos: THREE.Vector3, radius: number) => void,
    extraUpdraftLift = 0
  ): void {
    const jumpPressed = input.consumeJump();
    const glideDashPressed = input.consumeGlideOrDash();
    const attackPressed = input.consumeAttack();
    const gustPressed = input.consumeGustBlast();
    const mountPressed = input.consumeMountToggle();

    if (this.isRespawning) {
      audio.updateHoverboardHum(false, 0, false);
      this.mesh.updateAnimation(0, true, false, false, 0, dt, this.animPhase, elapsedTime, false, false, false);
      return;
    }

    // --- 0. Watchtower Wind Elevator swirling ascent ---
    if (this.isOnElevator) {
      audio.updateHoverboardHum(false, 0, false);
      this.elevatorElapsed += dt;
      const rawT = clamp(this.elevatorElapsed / ELEVATOR_DURATION, 0, 1);
      // Smooth ease-in-out vertical rise with gentle outward bow clearing the tower edge
      const ease = rawT < 0.5
        ? 2 * rawT * rawT
        : 1 - Math.pow(-2 * rawT + 2, 2) * 0.5;
      const bow = Math.sin(rawT * Math.PI);

      // Gentle spiral offset outward along front of tower so player never clips stonework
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
      this.mesh.updateAnimation(6.0, false, false, false, 0, dt, this.animPhase, elapsedTime, false, false, false);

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

    if (mountPressed && !this.isMantling) {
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

    // --- 1. Smooth Ledge Mantle completion ---
    if (this.isMantling) {
      this.mantleTimer += dt;
      const t = clamp(this.mantleTimer / MANTLE_DURATION, 0, 1);
      const ease = 1 - (1 - t) * (1 - t);
      this.position.lerpVectors(this.mantleStart, this.mantleEnd, ease);
      this.position.y += Math.sin(t * Math.PI) * 0.42;

      this.mesh.root.position.copy(this.position);
      this.mesh.root.rotation.y = this.facingYaw;
      this.mesh.contactShadow.position.set(this.position.x, this.mantleEnd.y + 0.055, this.position.z);
      this.mesh.updateAnimation(4.0, false, false, false, 0, dt, this.animPhase, elapsedTime, false, false, false, false, false, true);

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

    // --- 2. Active Cliff / Boulder / Ruin Climbing ---
    if (this.isClimbing) {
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
          // Stay snug against the cliff slope
          const feetY = getTerrainHeight(this.position.x, this.position.z);
          if (this.position.y < feetY) {
            this.position.y = feetY;
            this.isClimbing = false;
            this.isGrounded = true;
          }
        } else {
          // Boulder, ruin wall, or Watchtower plinth lip
          if (this.climbTargetTopY - this.position.y <= 1.25) {
            const landX = this.position.x + intoX * 1.05;
            const landZ = this.position.z + intoZ * 1.05;
            this.beginMantle(landX, this.climbTargetTopY, landZ, audio);
            return;
          }
          // Dropped back down to ground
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
      this.mesh.updateAnimation(
        0,
        false,
        false,
        false,
        0,
        dt,
        this.animPhase,
        elapsedTime,
        false,
        this.hurtIframeTimer > 0,
        false,
        false,
        true,
        false,
        this.climbPhase
      );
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

    // Compute slope along current movement direction for Downhill Slope Slide detection
    const curHorizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const probeDirX = moveMag > 0.08 ? wishX / moveMag : Math.sin(this.facingYaw);
    const probeDirZ = moveMag > 0.08 ? wishZ / moveMag : Math.cos(this.facingYaw);
    const curTerrainY = getTerrainHeight(this.position.x, this.position.z);
    const aheadTerrainY = getTerrainHeight(this.position.x + probeDirX * 1.15, this.position.z + probeDirZ * 1.15);
    const slopeAlongMove = (aheadTerrainY - curTerrainY) / 1.15;

    // --- 3. Wind-Hoverboard Boost / Dodge-Roll / Downhill Slope Slide-Dash / Airborne Glide toggle ---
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
        } else if (!this.isExhausted) {
          // Mid-air while mounted: smoothly dismount straight into the backpack glider!
          this.isMounted = false;
          this.isHoverBoosting = false;
          this.hoverBoostTimer = 0;
          this.isGliding = true;
          this.hasDoubleJumped = true;
        }
      } else if (this.isGrounded) {
        const wantsDownhillSlide =
          slopeAlongMove < -0.15 &&
          (input.sprinting || curHorizSpeed > 5.8) &&
          !this.isSliding;

        if (wantsDownhillSlide && this.dashCooldown <= 0 && !this.isExhausted && this.stamina >= 0.12) {
          // Fast Downhill Slope Slide with extra momentum & trailing dust sparks!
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
      // Extend slide gently while racing down a steep hill (up to 1.45s)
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
        // Launch cleanly off hills/ocean into big air preserving hover momentum!
        const rampLift = clamp(slopeAlongMove * 4.5, 0, 3.2);
        this.velocity.y = HOVER_JUMP_VELOCITY + rampLift;
        this.isGrounded = false;
        this.isGliding = false;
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
        this.hoverBoostTimer = 0;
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
        this.hoverBoostTimer = 0;
        this.isGliding = true;
      }
    } else {
      this.jumpHoldAirTimer = 0;
    }

    // --- 5. Melee Attack (3-hit grounded combo OR Mid-Air Plunge Slam!) ---
    if (attackPressed) {
      if (this.isMounted) {
        // Auto-dismount cleanly if the explorer swings their Wind Blade
        this.isMounted = false;
        this.isHoverBoosting = false;
        this.hoverBoostTimer = 0;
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

    const isAttacking = this.attackTimer > 0;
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
      if (this.isHoverBoosting) {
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
      targetSpeed = moveMag > 0.15 ? 2.2 : 0;
    } else if (this.isGliding) {
      const baseGlide = GLIDE_SPEED * this.glideSpeedMultiplier * this.upgradeGlideSpeedMultiplier;
      const effGlide = this.glideBoostTimer > 0 ? Math.max(baseGlide, this.glideBoostSpeed) : baseGlide;
      targetSpeed = moveMag > 0.08 ? effGlide * (0.65 + 0.35 * moveMag) : effGlide * 0.72;
    } else if (moveMag > 0.05) {
      targetSpeed = wantsSprint ? SPRINT_SPEED : WALK_SPEED * (0.4 + 0.6 * moveMag);
    }

    const dirX = moveMag > 0.05 ? wishX / moveMag : Math.sin(this.facingYaw);
    const dirZ = moveMag > 0.05 ? wishZ / moveMag : Math.cos(this.facingYaw);

    const targetVx = targetSpeed > 0 ? dirX * targetSpeed : 0;
    const targetVz = targetSpeed > 0 ? dirZ * targetSpeed : 0;

    const accel = this.isMounted
      ? this.isHoverBoosting
        ? 8.5
        : moveMag > 0.05
          ? 5.8
          : 2.8
      : this.isSliding
        ? 4.2
        : isAttacking
          ? 7.5
          : this.isGrounded
            ? 13
            : this.isGliding
              ? 4.5
              : 6.4;
    this.velocity.x = damp(this.velocity.x, targetVx, accel, dt);
    this.velocity.z = damp(this.velocity.z, targetVz, accel, dt);

    // Thermal updraft lift ascending Frostpeak Summit + Skybound Archipelago + Watchtower Boss Arena
    const updraft = Math.max(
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

    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // --- 7. Automatic Cliff, Boulder, Ruin & Plinth Climb Latch (disabled on Hoverboard) ---
    if (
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

    // Smooth circle-vs-circle pushback against world props, tower walls, NPCs, landmarks, puzzles, sky pillars & enemies
    chunkManager.resolveCircleCollisions(this.position, PLAYER_RADIUS);
    watchtower.resolveHorizontalCollision(this.position, PLAYER_RADIUS);
    campNpcs.resolveCollisions(this.position, PLAYER_RADIUS);
    biomeLandmarks.resolveCollisions(this.position, PLAYER_RADIUS);
    landmarkPuzzles.resolveCollisions(this.position, PLAYER_RADIUS);
    skyIslands.resolveCollisions(this.position, PLAYER_RADIUS);
    if (resolveEnemyCollisions && !this.isDodgeRolling) {
      resolveEnemyCollisions(this.position, PLAYER_RADIUS);
    }

    const terrainY = getTerrainHeight(this.position.x, this.position.z);
    const towerFloorY = watchtower.getFloorHeight(this.position.x, this.position.z, this.position.y);
    const climbableFloorY = chunkManager.getClimbableFloorY(this.position.x, this.position.z, this.position.y);
    const skyFloorY = skyIslands.getFloorHeight(this.position.x, this.position.z, this.position.y);
    const baseSurfaceY = Math.max(terrainY, towerFloorY, climbableFloorY, skyFloorY);
    const floorY = this.isMounted
      ? Math.max(baseSurfaceY, WATER_LEVEL) + HOVER_HEIGHT
      : Math.max(baseSurfaceY, WATER_LEVEL - 0.55);

    const overWater =
      terrainY < WATER_LEVEL + 0.14 &&
      towerFloorY < -1000 &&
      climbableFloorY < -1000 &&
      skyFloorY < -1000;
    const onStone =
      towerFloorY >= terrainY - 0.1 ||
      climbableFloorY >= terrainY - 0.1 ||
      skyFloorY >= terrainY - 0.1;

    const prevFallSpeed = -this.velocity.y;
    const snapTolerance = this.isMounted ? 0.72 : 0.55;
    if (this.position.y <= floorY + 0.06 && this.velocity.y <= 0) {
      if (this.isMounted) {
        // Smooth springy hover suspension cushion (~0.45m above terrain & ocean)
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
      if (this.isGrounded && this.position.y - floorY < snapTolerance && this.velocity.y <= 0) {
        this.position.y = this.isMounted ? damp(this.position.y, floorY, 18, dt) : floorY;
        this.velocity.y = 0;
      } else {
        this.isGrounded = false;
        this.airTime += dt;
      }
    }

    // Landing feedback + subtle camera landing dip
    if (this.isGrounded && !this.wasGrounded && prevFallSpeed > 2.2) {
      const dipStrength = clamp((prevFallSpeed - 2.0) / 28.0, 0.12, 0.38);
      this.combatCallbacks?.onLandingDip?.(dipStrength);
      nativeBridge.hapticMedium();
      if (overWater) {
        const strength = clamp(prevFallSpeed / 9.5, 0.7, 1.35);
        waterEffects.spawnSplash(this.position.x, this.position.z, strength);
        audio.playWaterSplash(strength);
      } else if (this.isMounted) {
        this.combatCallbacks?.onWindBurst?.(this.position, 8);
      }
    }

    const shadowSurfaceY = this.isMounted ? Math.max(baseSurfaceY, WATER_LEVEL) : floorY;
    const heightAboveFloor = Math.max(0, this.position.y - shadowSurfaceY);
    const shadowScale = clamp(1.0 - heightAboveFloor * 0.08, 0.35, 1.0);
    this.mesh.contactShadow.position.set(this.position.x, shadowSurfaceY + 0.055, this.position.z);
    this.mesh.contactShadow.scale.set(shadowScale, 1, shadowScale);
    (this.mesh.contactShadow.material as THREE.MeshBasicMaterial).opacity =
      clamp(0.72 - heightAboveFloor * 0.075, 0.08, 0.72);

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    let yawDiff = 0;
    if (horizSpeed > 0.35 && !isAttacking) {
      const targetFacing = Math.atan2(this.velocity.x, this.velocity.z);
      const prevYaw = this.facingYaw;
      const turnRate = this.isMounted
        ? 8.2
        : this.isGliding
          ? 5.5
          : this.isSliding
            ? 6.8
            : 12.5;
      this.facingYaw = lerpAngle(this.facingYaw, targetFacing, 1 - Math.exp(-turnRate * dt));
      yawDiff = ((this.facingYaw - prevYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    }

    // Smooth lean-into-turns & terrain-aligned board pitch while carving!
    const speedFactor = clamp(horizSpeed / SPRINT_SPEED, 0, 1.2);
    const targetBank = this.isMounted
      ? clamp(-yawDiff * 15.5, -0.42, 0.42)
      : this.isGliding
        ? clamp(-yawDiff * 14, -0.34, 0.34)
        : this.isSliding
          ? clamp(-yawDiff * 11, -0.26, 0.26)
          : clamp(-yawDiff * 8.5 * speedFactor, -0.2, 0.2);
    this.turnBank = damp(this.turnBank, targetBank, 9.5, dt);

    const targetBoardPitch = this.isMounted
      ? this.isGrounded
        ? clamp(-slopeAlongMove * 0.48, -0.32, 0.32)
        : clamp(-this.velocity.y * 0.025, -0.36, 0.36)
      : 0;
    this.boardPitch = damp(this.boardPitch, targetBoardPitch, 10, dt);

    // Continuous Web Audio Wind-Hoverboard hum
    audio.updateHoverboardHum(
      this.isMounted,
      clamp(horizSpeed / HOVER_CRUISE_SPEED, 0, 1.35),
      this.isHoverBoosting
    );

    // Wind-Hoverboard water wake ripples & warm land dust/spark trails OR footstep audio
    if (this.isMounted) {
      if (this.isGrounded && horizSpeed > 1.8) {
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
      const stepInterval = wantsSprint ? 0.28 : 0.43;
      this.stepTimer += dt;
      if (this.stepTimer >= stepInterval) {
        this.stepTimer = 0;
        const surface: SurfaceType = overWater
          ? 'water'
          : onStone
            ? 'stone'
            : terrainY < WATER_LEVEL + 2.4
              ? 'sand'
              : 'grass';
        audio.playFootstep(surface, wantsSprint);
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

    this.mesh.updateAnimation(
      horizSpeed,
      this.isGrounded,
      this.isGliding,
      this.isDashing,
      this.turnBank,
      dt,
      this.animPhase,
      elapsedTime,
      isAttacking,
      this.hurtIframeTimer > 0,
      this.isDiveAttacking,
      this.isSliding,
      false,
      false,
      this.climbPhase,
      this.isMounted,
      this.isHoverBoosting,
      this.boardPitch
    );

    this.wasGrounded = this.isGrounded;
    this.wasGliding = this.isGliding;
  }
}

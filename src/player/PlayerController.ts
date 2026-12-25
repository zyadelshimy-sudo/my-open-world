import * as THREE from 'three';
import { clamp, damp, lerpAngle } from '../core/MathUtils';
import { InputManager } from '../controls/InputManager';
import { getTerrainHeight, SPAWN_X, SPAWN_Z, WATER_LEVEL } from '../world/TerrainNoise';
import { Watchtower } from '../world/Watchtower';
import { ChunkManager } from '../world/ChunkManager';
import { CampNPCs } from '../world/CampNPCs';
import { BiomeLandmarks } from '../world/BiomeLandmarks';
import { LandmarkPuzzles } from '../world/LandmarkPuzzles';
import { WaterEffects } from '../world/WaterEffects';
import { AudioManager, type SurfaceType } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { CharacterMesh } from './CharacterMesh';

const WALK_SPEED = 5.4;
const SPRINT_SPEED = 9.4;
const GLIDE_SPEED = 11.2;
const DASH_SPEED = 15.6;
const DASH_DURATION = 0.30;
const DODGE_IFRAME_DURATION = 0.35;
const DASH_COOLDOWN = 0.62;
const HURT_IFRAME_DURATION = 0.80;

const ATTACK_DURATIONS = [0.23, 0.23, 0.31] as const;
const ATTACK_LUNGES = [7.4, 8.2, 10.6] as const;
const COMBO_WINDOW = 0.78;
export const GUST_BLAST_COOLDOWN = 4.0;
const DIVE_FALL_SPEED = -21.5;

const GRAVITY = -23.0;
const GLIDE_GRAVITY = -3.4;
const GLIDE_MAX_FALL = -2.6;
const JUMP_VELOCITY = 10.6;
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
  onPlayerDamaged: (health: number, maxHealth: number) => void;
  onPlayerDefeated: () => void;
}

/**
 * Handles player locomotion, health, dodge-roll invulnerability, 3-hit melee Wind Blade combo,
 * aerial dive-attacks, Gust Blast ranged ability, solid collisions, thermal updraft lift,
 * stamina, glide duration tracking, teleporting for Fast Travel, water splashes, and audio cues.
 */
export class PlayerController {
  public readonly mesh: CharacterMesh;
  public readonly position = new THREE.Vector3();
  public isGrounded = true;
  public isGliding = false;
  public isDashing = false;
  public isDodgeRolling = false;
  public isDiveAttacking = false;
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
  private turnBank = 0;
  private glideBoostTimer = 0;
  private glideBoostSpeed = 0;

  // 3-hit melee combo state
  private attackTimer = 0;
  private comboStep = 0;
  private comboWindowTimer = 0;
  private attackBuffered = false;
  private diveHitCooldown = 0;

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly tmpLockPos = new THREE.Vector3();
  private readonly tmpOrigin = new THREE.Vector3();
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
    return this.hurtIframeTimer > 0 || this.dodgeIframeTimer > 0 || this.isRespawning;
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
    this.hurtIframeTimer = 1.5; // Brief safe window after respawning
    this.dodgeIframeTimer = 0;
    this.isRespawning = false;
  }

  /**
   * Refills stamina by a fraction (e.g. +0.25 per Sky-Ring) and clears exhaustion.
   */
  public refillStamina(amount: number): void {
    this.stamina = Math.min(1.0, this.stamina + amount);
    if (this.stamina > 0.15) {
      this.isExhausted = false;
    }
  }

  /**
   * Triggers a forward speed burst + gentle upward glide lift (used when flying through a Sky-Ring).
   */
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

  /**
   * Launches the player smoothly into an active glide from a Sky-Ring Trial Gate facing ring #1.
   */
  public launchIntoGlide(x: number, y: number, z: number, facingYaw: number): void {
    this.position.set(x, y, z);
    this.facingYaw = facingYaw;
    this.isGrounded = false;
    this.isGliding = true;
    this.isDashing = false;
    this.isDodgeRolling = false;
    this.isDiveAttacking = false;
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

  private performMeleeSwing(audio: AudioManager): void {
    const step = this.comboStep;
    this.attackTimer = ATTACK_DURATIONS[step];
    this.comboWindowTimer = COMBO_WINDOW;
    this.comboStep = (step + 1) % 3;

    // Soft-lock aim toward closest enemy within 10m in front of player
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

    if (this.isRespawning) {
      this.mesh.updateAnimation(0, true, false, false, 0, dt, this.animPhase, elapsedTime, false, false, false);
      return;
    }

    if (this.dashCooldown > 0) this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.dodgeIframeTimer > 0) this.dodgeIframeTimer = Math.max(0, this.dodgeIframeTimer - dt);
    if (this.hurtIframeTimer > 0) this.hurtIframeTimer = Math.max(0, this.hurtIframeTimer - dt);
    if (this.gustCooldown > 0) this.gustCooldown = Math.max(0, this.gustCooldown - dt);
    if (this.diveHitCooldown > 0) this.diveHitCooldown = Math.max(0, this.diveHitCooldown - dt);
    if (this.glideBoostTimer > 0) this.glideBoostTimer = Math.max(0, this.glideBoostTimer - dt);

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

    const moveMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
    const sinCam = Math.sin(cameraYaw);
    const cosCam = Math.cos(cameraYaw);

    const wishX = input.moveX * cosCam - input.moveY * sinCam;
    const wishZ = -input.moveX * sinCam - input.moveY * cosCam;

    // Dodge-Roll / Dash / Glide (can cancel attack recovery for snappy touchscreen feel!)
    if (glideDashPressed) {
      if (this.isGrounded) {
        if (this.dashCooldown <= 0 && !this.isExhausted && this.stamina >= 0.14) {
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
          const dirX = moveMag > 0.08 ? wishX / moveMag : Math.sin(this.facingYaw);
          const dirZ = moveMag > 0.08 ? wishZ / moveMag : Math.cos(this.facingYaw);
          this.facingYaw = Math.atan2(dirX, dirZ);
          this.velocity.x = dirX * DASH_SPEED;
          this.velocity.z = dirZ * DASH_SPEED;
          audio.playDash();
          nativeBridge.hapticLight();
          this.combatCallbacks?.onDodgeDust(this.position);
        }
      } else if (!this.isDiveAttacking && (!this.isExhausted || this.isGliding)) {
        this.isGliding = !this.isGliding;
      }
    }

    // Jump / Airborne Glide toggle
    if (jumpPressed) {
      if (this.isGrounded) {
        this.velocity.y = JUMP_VELOCITY;
        this.isGrounded = false;
        this.isGliding = false;
        this.isDiveAttacking = false;
        this.attackTimer = 0;
        this.attackBuffered = false;
        this.airTime = 0;
        audio.playJump();
        nativeBridge.hapticLight();
      } else if (this.airTime > 0.16 && !this.isExhausted && !this.isDiveAttacking) {
        this.isGliding = !this.isGliding;
      }
    }

    // Melee Attack (3-hit grounded combo OR Aerial Dive-Attack while airborne!)
    if (attackPressed) {
      if (!this.isGrounded && this.airTime > 0.12 && !this.isDiveAttacking) {
        this.isDiveAttacking = true;
        this.isGliding = false;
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
            this.velocity.x = (tx / d) * Math.min(11, d * 2.5);
            this.velocity.z = (tz / d) * Math.min(11, d * 2.5);
          }
        }
        this.mesh.triggerSlashEffect(2, true);
        audio.playSwordSwing(2);
        nativeBridge.hapticMedium();
        this.combatCallbacks?.onMeleeSwing(this.position, this.facingYaw, 2, true);
        this.diveHitCooldown = 0.18;
      } else if (this.isGrounded && !this.isDashing) {
        if (this.attackTimer <= 0.04) {
          this.performMeleeSwing(audio);
        } else if (this.attackTimer <= 0.13) {
          this.attackBuffered = true;
        }
      }
    }

    // Execute buffered combo chain immediately when previous swing completes
    if (this.attackBuffered && this.attackTimer <= 0 && this.isGrounded && !this.isDashing) {
      this.attackBuffered = false;
      this.performMeleeSwing(audio);
    }

    // Mid-air dive-attack continuous slash check against airborne Frost Wisps
    if (this.isDiveAttacking && this.diveHitCooldown <= 0) {
      this.diveHitCooldown = 0.14;
      this.combatCallbacks?.onMeleeSwing(this.position, this.facingYaw, 2, true);
    }

    // Gust Blast (Ranged Wind Projectile with Gale Mastery cooldown scaling)
    if (gustPressed && this.gustCooldown <= 0) {
      this.gustCooldown = this.gustCooldownDuration;
      this.tmpOrigin.set(this.position.x, this.position.y + 1.25, this.position.z);

      // Prefer soft-locked target in 3D (hits hovering Frost Wisps reliably!)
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
      input.sprinting && moveMag > 0.05 && this.isGrounded && !this.isExhausted && !isAttacking;

    if (this.isGliding) {
      this.stamina = Math.max(0, this.stamina - 0.18 * this.staminaDrainMultiplier * dt);
      this.staminaRegenDelay = this.staminaRegenDelayBase;
      if (this.stamina <= 0.001) {
        this.isExhausted = true;
        this.isGliding = false;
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
    if (this.isDashing) {
      targetSpeed = DASH_SPEED;
    } else if (isAttacking) {
      // Gentle forward carry during sword swing without overriding lunge burst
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

    const accel = isAttacking ? 7.5 : this.isGrounded ? 13 : this.isGliding ? 4.5 : 6.0;
    this.velocity.x = damp(this.velocity.x, targetVx, accel, dt);
    this.velocity.z = damp(this.velocity.z, targetVz, accel, dt);

    // Thermal updraft lift ascending Frostpeak Summit + Watchtower Boss Arena Updrafts
    const updraft = Math.max(biomeLandmarks.getUpdraftLift(this.position), extraUpdraftLift);
    const inUpdraft = updraft > 0 && !this.isDiveAttacking;
    if (inUpdraft && !this.wasInUpdraft) {
      nativeBridge.hapticMedium();
    }
    this.wasInUpdraft = inUpdraft;

    if (this.isDiveAttacking) {
      this.velocity.y = Math.min(this.velocity.y, DIVE_FALL_SPEED);
    } else if (inUpdraft) {
      this.velocity.y = damp(this.velocity.y, this.isGliding ? updraft : updraft * 0.55, 6.5, dt);
      this.isGrounded = false;
    } else if (this.isGliding) {
      this.velocity.y = Math.max(this.glideMaxFall, this.velocity.y + GLIDE_GRAVITY * dt);
    } else {
      this.velocity.y += GRAVITY * dt;
    }

    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // Smooth circle-vs-circle pushback against world props, tower walls, NPCs, landmarks, puzzles & enemies
    chunkManager.resolveCircleCollisions(this.position, PLAYER_RADIUS);
    watchtower.resolveHorizontalCollision(this.position, PLAYER_RADIUS);
    campNpcs.resolveCollisions(this.position, PLAYER_RADIUS);
    biomeLandmarks.resolveCollisions(this.position, PLAYER_RADIUS);
    landmarkPuzzles.resolveCollisions(this.position, PLAYER_RADIUS);
    if (resolveEnemyCollisions && !this.isDodgeRolling) {
      resolveEnemyCollisions(this.position, PLAYER_RADIUS);
    }

    const terrainY = getTerrainHeight(this.position.x, this.position.z);
    const towerFloorY = watchtower.getFloorHeight(this.position.x, this.position.z);
    const floorY = Math.max(terrainY, towerFloorY, WATER_LEVEL - 0.55);

    const inWater = terrainY < WATER_LEVEL + 0.14 && towerFloorY < -1000;
    const onStone = towerFloorY >= terrainY - 0.1;

    const prevFallSpeed = -this.velocity.y;
    if (this.position.y <= floorY + 0.06 && this.velocity.y <= 0) {
      this.position.y = floorY;
      this.velocity.y = 0;
      this.isGrounded = true;
      this.isGliding = false;
      this.airTime = 0;
      if (this.isDiveAttacking) {
        this.isDiveAttacking = false;
        this.attackTimer = 0.14;
        audio.playHitImpact(true);
        nativeBridge.hapticHeavy();
        this.combatCallbacks?.onDiveLand(this.position);
      }
    } else {
      if (this.isGrounded && this.position.y - floorY < 0.55 && this.velocity.y <= 0) {
        this.position.y = floorY;
        this.velocity.y = 0;
      } else {
        this.isGrounded = false;
        this.airTime += dt;
      }
    }

    if (this.isGrounded && !this.wasGrounded && prevFallSpeed > 2.2) {
      nativeBridge.hapticMedium();
      if (inWater) {
        const strength = clamp(prevFallSpeed / 9.5, 0.7, 1.35);
        waterEffects.spawnSplash(this.position.x, this.position.z, strength);
        audio.playWaterSplash(strength);
      }
    }

    const heightAboveFloor = Math.max(0, this.position.y - floorY);
    const shadowScale = clamp(1.0 - heightAboveFloor * 0.08, 0.35, 1.0);
    this.mesh.contactShadow.position.set(this.position.x, floorY + 0.055, this.position.z);
    this.mesh.contactShadow.scale.set(shadowScale, 1, shadowScale);
    (this.mesh.contactShadow.material as THREE.MeshBasicMaterial).opacity =
      clamp(0.72 - heightAboveFloor * 0.075, 0.08, 0.72);

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    let yawDiff = 0;
    if (horizSpeed > 0.35 && !isAttacking) {
      const targetFacing = Math.atan2(this.velocity.x, this.velocity.z);
      const prevYaw = this.facingYaw;
      const turnRate = this.isGliding ? 5.5 : 12.0;
      this.facingYaw = lerpAngle(this.facingYaw, targetFacing, 1 - Math.exp(-turnRate * dt));
      yawDiff = ((this.facingYaw - prevYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    }

    const targetBank = this.isGliding ? clamp(-yawDiff * 14, -0.34, 0.34) : 0;
    this.turnBank = damp(this.turnBank, targetBank, 9, dt);

    if (this.isGrounded && horizSpeed > 0.6 && !this.isDashing) {
      const stepInterval = wantsSprint ? 0.28 : 0.43;
      this.stepTimer += dt;
      if (this.stepTimer >= stepInterval) {
        this.stepTimer = 0;
        const surface: SurfaceType = inWater
          ? 'water'
          : onStone
            ? 'stone'
            : terrainY < WATER_LEVEL + 2.4
              ? 'sand'
              : 'grass';
        audio.playFootstep(surface, wantsSprint);
      }

      if (inWater) {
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
      this.isDiveAttacking
    );

    this.wasGrounded = this.isGrounded;
    this.wasGliding = this.isGliding;
  }
}

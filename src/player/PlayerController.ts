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
const DASH_SPEED = 16.5;
const DASH_DURATION = 0.24;
const DASH_COOLDOWN = 0.95;

const GRAVITY = -23.0;
const GLIDE_GRAVITY = -3.4;
const GLIDE_MAX_FALL = -2.6;
const JUMP_VELOCITY = 10.6;
const PLAYER_RADIUS = 0.45;

/**
 * Handles player locomotion, solid collisions (including camp NPCs, biome landmarks, and puzzles),
 * thermal updraft lift, stamina, glide duration tracking, teleporting for Fast Travel,
 * water wading ripples/splashes, Web Audio cues, and backpack wing glider animations.
 */
export class PlayerController {
  public readonly mesh: CharacterMesh;
  public readonly position = new THREE.Vector3();
  public isGrounded = true;
  public isGliding = false;
  public isDashing = false;
  public stamina = 1.0;
  public isExhausted = false;
  public glideSpeedMultiplier = 1.0;
  public currentGlideDuration = 0;

  private readonly velocity = new THREE.Vector3();
  private facingYaw = Math.PI - 0.34;
  private animPhase = 0;
  private dashTimer = 0;
  private dashCooldown = 0;
  private staminaRegenDelay = 0;
  private airTime = 0;
  private wasGrounded = true;
  private wasGliding = false;
  private wasInUpdraft = false;
  private stepTimer = 0;
  private rippleTimer = 0;
  private turnBank = 0;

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

  public teleportTo(x: number, y: number, z: number): void {
    this.position.set(x, y + 0.1, z);
    this.velocity.set(0, 0, 0);
    this.isGrounded = true;
    this.isGliding = false;
    this.isDashing = false;
    this.wasInUpdraft = false;
    this.currentGlideDuration = 0;
    this.stamina = 1.0;
    this.isExhausted = false;
    this.mesh.root.position.copy(this.position);
    this.mesh.contactShadow.position.set(x, y + 0.055, z);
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
    elapsedTime: number
  ): void {
    const jumpPressed = input.consumeJump();
    const glideDashPressed = input.consumeGlideOrDash();

    if (this.dashCooldown > 0) this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.dashTimer > 0) {
      this.dashTimer = Math.max(0, this.dashTimer - dt);
      this.isDashing = this.dashTimer > 0;
    } else {
      this.isDashing = false;
    }

    const moveMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
    const sinCam = Math.sin(cameraYaw);
    const cosCam = Math.cos(cameraYaw);

    const wishX = input.moveX * cosCam - input.moveY * sinCam;
    const wishZ = -input.moveX * sinCam - input.moveY * cosCam;

    if (jumpPressed) {
      if (this.isGrounded) {
        this.velocity.y = JUMP_VELOCITY;
        this.isGrounded = false;
        this.isGliding = false;
        this.airTime = 0;
        audio.playJump();
        nativeBridge.hapticLight();
      } else if (this.airTime > 0.16 && !this.isExhausted) {
        this.isGliding = !this.isGliding;
      }
    }

    if (glideDashPressed) {
      if (this.isGrounded) {
        if (this.dashCooldown <= 0 && !this.isExhausted && this.stamina >= 0.16) {
          this.dashTimer = DASH_DURATION;
          this.dashCooldown = DASH_COOLDOWN;
          this.isDashing = true;
          this.stamina = Math.max(0, this.stamina - 0.24);
          this.staminaRegenDelay = 0.4;
          if (this.stamina <= 0.001) this.isExhausted = true;
          const dirX = moveMag > 0.1 ? wishX / moveMag : Math.sin(this.facingYaw);
          const dirZ = moveMag > 0.1 ? wishZ / moveMag : Math.cos(this.facingYaw);
          this.velocity.x = dirX * DASH_SPEED;
          this.velocity.z = dirZ * DASH_SPEED;
          audio.playDash();
          nativeBridge.hapticLight();
        }
      } else if (!this.isExhausted || this.isGliding) {
        this.isGliding = !this.isGliding;
      }
    }

    if (this.isGliding && !this.wasGliding) {
      audio.playGliderOpen();
    }

    if (this.isGliding) {
      this.currentGlideDuration += dt;
    } else {
      this.currentGlideDuration = 0;
    }

    const wantsSprint = input.sprinting && moveMag > 0.05 && this.isGrounded && !this.isExhausted;
    if (this.isGliding) {
      this.stamina = Math.max(0, this.stamina - 0.18 * dt);
      this.staminaRegenDelay = 0.35;
      if (this.stamina <= 0.001) {
        this.isExhausted = true;
        this.isGliding = false;
      }
    } else if (wantsSprint) {
      this.stamina = Math.max(0, this.stamina - 0.24 * dt);
      this.staminaRegenDelay = 0.35;
      if (this.stamina <= 0.001) {
        this.isExhausted = true;
      }
    } else if (this.staminaRegenDelay > 0) {
      this.staminaRegenDelay = Math.max(0, this.staminaRegenDelay - dt);
    } else if (this.isGrounded) {
      this.stamina = Math.min(1, this.stamina + 0.42 * dt);
      if (this.isExhausted && this.stamina >= 0.32) {
        this.isExhausted = false;
      }
    }

    let targetSpeed = 0;
    if (this.isDashing) {
      targetSpeed = DASH_SPEED;
    } else if (this.isGliding) {
      const baseGlide = GLIDE_SPEED * this.glideSpeedMultiplier;
      targetSpeed = moveMag > 0.08 ? baseGlide * (0.65 + 0.35 * moveMag) : baseGlide * 0.6;
    } else if (moveMag > 0.05) {
      targetSpeed = wantsSprint ? SPRINT_SPEED : WALK_SPEED * (0.4 + 0.6 * moveMag);
    }

    const dirX = moveMag > 0.05 ? wishX / moveMag : Math.sin(this.facingYaw);
    const dirZ = moveMag > 0.05 ? wishZ / moveMag : Math.cos(this.facingYaw);

    const targetVx = targetSpeed > 0 ? dirX * targetSpeed : 0;
    const targetVz = targetSpeed > 0 ? dirZ * targetSpeed : 0;

    const accel = this.isGrounded ? 13 : this.isGliding ? 4.5 : 6.0;
    this.velocity.x = damp(this.velocity.x, targetVx, accel, dt);
    this.velocity.z = damp(this.velocity.z, targetVz, accel, dt);

    // Thermal updraft lift ascending Frostpeak Summit
    const updraft = biomeLandmarks.getUpdraftLift(this.position);
    const inUpdraft = updraft > 0;
    if (inUpdraft && !this.wasInUpdraft) {
      nativeBridge.hapticMedium();
    }
    this.wasInUpdraft = inUpdraft;

    if (inUpdraft) {
      this.velocity.y = damp(this.velocity.y, this.isGliding ? updraft : updraft * 0.55, 6.5, dt);
      this.isGrounded = false;
    } else if (this.isGliding) {
      this.velocity.y = Math.max(GLIDE_MAX_FALL, this.velocity.y + GLIDE_GRAVITY * dt);
    } else {
      this.velocity.y += GRAVITY * dt;
    }

    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // Smooth circle-vs-circle pushback against world props, tower walls, NPCs, biome landmarks, and puzzles
    chunkManager.resolveCircleCollisions(this.position, PLAYER_RADIUS);
    watchtower.resolveHorizontalCollision(this.position, PLAYER_RADIUS);
    campNpcs.resolveCollisions(this.position, PLAYER_RADIUS);
    biomeLandmarks.resolveCollisions(this.position, PLAYER_RADIUS);
    landmarkPuzzles.resolveCollisions(this.position, PLAYER_RADIUS);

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
    if (horizSpeed > 0.35) {
      const targetFacing = Math.atan2(this.velocity.x, this.velocity.z);
      const prevYaw = this.facingYaw;
      const turnRate = this.isGliding ? 5.5 : 12.0;
      this.facingYaw = lerpAngle(this.facingYaw, targetFacing, 1 - Math.exp(-turnRate * dt));
      yawDiff = ((this.facingYaw - prevYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    }

    const targetBank = this.isGliding ? clamp(-yawDiff * 14, -0.34, 0.34) : 0;
    this.turnBank = damp(this.turnBank, targetBank, 9, dt);

    if (this.isGrounded && horizSpeed > 0.6) {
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
      elapsedTime
    );

    this.wasGrounded = this.isGrounded;
    this.wasGliding = this.isGliding;
  }
}

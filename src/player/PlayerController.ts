import * as THREE from 'three';
import { clamp, damp, lerpAngle } from '../core/MathUtils';
import { InputManager } from '../controls/InputManager';
import { getTerrainHeight, SPAWN_X, SPAWN_Z, WATER_LEVEL } from '../world/TerrainNoise';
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

/**
 * Handles player locomotion, terrain grounding, jumping, gliding, dashing,
 * and smooth procedural limb/scarf/glider animation with zero per-frame allocations.
 */
export class PlayerController {
  public readonly mesh: CharacterMesh;
  public readonly position = new THREE.Vector3();
  public isGrounded = true;
  public isGliding = false;
  public isDashing = false;

  private readonly velocity = new THREE.Vector3();
  private facingYaw = Math.PI - 0.34; // Face toward the Watchtower at spawn
  private animPhase = 0;
  private dashTimer = 0;
  private dashCooldown = 0;
  private gliderScale = 0;
  private airTime = 0;

  constructor(scene: THREE.Scene) {
    this.mesh = new CharacterMesh();
    const startY = getTerrainHeight(SPAWN_X, SPAWN_Z);
    this.position.set(SPAWN_X, startY, SPAWN_Z);
    this.mesh.root.position.copy(this.position);
    this.mesh.root.rotation.y = this.facingYaw;
    scene.add(this.mesh.root);
  }

  public update(input: InputManager, cameraYaw: number, dt: number, elapsedTime: number): void {
    const jumpPressed = input.consumeJump();
    const glideDashPressed = input.consumeGlideOrDash();

    if (this.dashCooldown > 0) this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.dashTimer > 0) {
      this.dashTimer = Math.max(0, this.dashTimer - dt);
      this.isDashing = this.dashTimer > 0;
    } else {
      this.isDashing = false;
    }

    // Camera-relative movement direction (camera looks along (-sin(yaw), -cos(yaw)))
    const moveMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
    const sinCam = Math.sin(cameraYaw);
    const cosCam = Math.cos(cameraYaw);

    // Forward = (-sinCam, -cosCam), Right = (cosCam, -sinCam)
    const wishX = input.moveX * cosCam - input.moveY * sinCam;
    const wishZ = -input.moveX * sinCam - input.moveY * cosCam;

    // Jump or mid-air Glide toggle
    if (jumpPressed) {
      if (this.isGrounded) {
        this.velocity.y = JUMP_VELOCITY;
        this.isGrounded = false;
        this.isGliding = false;
        this.airTime = 0;
      } else if (this.airTime > 0.16) {
        this.isGliding = !this.isGliding;
      }
    }

    // Secondary button: Dash on ground, toggle Glide in mid-air
    if (glideDashPressed) {
      if (this.isGrounded) {
        if (this.dashCooldown <= 0) {
          this.dashTimer = DASH_DURATION;
          this.dashCooldown = DASH_COOLDOWN;
          this.isDashing = true;
          const dirX = moveMag > 0.1 ? wishX / moveMag : Math.sin(this.facingYaw);
          const dirZ = moveMag > 0.1 ? wishZ / moveMag : Math.cos(this.facingYaw);
          this.velocity.x = dirX * DASH_SPEED;
          this.velocity.z = dirZ * DASH_SPEED;
        }
      } else {
        this.isGliding = !this.isGliding;
      }
    }

    // Horizontal velocity target
    let targetSpeed = 0;
    if (this.isDashing) {
      targetSpeed = DASH_SPEED;
    } else if (this.isGliding) {
      targetSpeed = moveMag > 0.08 ? GLIDE_SPEED * (0.65 + 0.35 * moveMag) : GLIDE_SPEED * 0.6;
    } else if (moveMag > 0.05) {
      targetSpeed = input.sprinting ? SPRINT_SPEED : WALK_SPEED * (0.4 + 0.6 * moveMag);
    }

    const dirX = moveMag > 0.05 ? wishX / moveMag : Math.sin(this.facingYaw);
    const dirZ = moveMag > 0.05 ? wishZ / moveMag : Math.cos(this.facingYaw);

    const targetVx = targetSpeed > 0 ? dirX * targetSpeed : 0;
    const targetVz = targetSpeed > 0 ? dirZ * targetSpeed : 0;

    const accel = this.isGrounded ? 13 : this.isGliding ? 4.5 : 6.0;
    this.velocity.x = damp(this.velocity.x, targetVx, accel, dt);
    this.velocity.z = damp(this.velocity.z, targetVz, accel, dt);

    // Vertical physics
    if (this.isGliding) {
      this.velocity.y = Math.max(GLIDE_MAX_FALL, this.velocity.y + GLIDE_GRAVITY * dt);
    } else {
      this.velocity.y += GRAVITY * dt;
    }

    // Integrate position
    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // Ground & water surface clamping
    const terrainY = getTerrainHeight(this.position.x, this.position.z);
    const floorY = Math.max(terrainY, WATER_LEVEL - 0.55);

    if (this.position.y <= floorY + 0.04 && this.velocity.y <= 0) {
      this.position.y = floorY;
      this.velocity.y = 0;
      this.isGrounded = true;
      this.isGliding = false;
      this.airTime = 0;
    } else {
      // Smoothly follow gentle downhill slopes without micro-bouncing
      if (this.isGrounded && this.position.y - floorY < 0.45 && this.velocity.y <= 0) {
        this.position.y = floorY;
        this.velocity.y = 0;
      } else {
        this.isGrounded = false;
        this.airTime += dt;
      }
    }

    // Smoothly turn character toward travel direction
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (horizSpeed > 0.35) {
      const targetFacing = Math.atan2(this.velocity.x, this.velocity.z);
      const turnRate = this.isGliding ? 5.5 : 12.0;
      this.facingYaw = lerpAngle(this.facingYaw, targetFacing, 1 - Math.exp(-turnRate * dt));
    }

    // Apply transform to character root
    this.mesh.root.position.copy(this.position);
    this.mesh.root.rotation.y = this.facingYaw;

    // Procedural articulated animations
    this.updateProceduralAnimation(horizSpeed, dt, elapsedTime);
  }

  private updateProceduralAnimation(horizSpeed: number, dt: number, elapsedTime: number): void {
    const m = this.mesh;

    // Smooth glider deploy / fold scale
    const targetGlider = this.isGliding ? 1 : 0;
    this.gliderScale = damp(this.gliderScale, targetGlider, 14, dt);
    m.gliderGroup.visible = this.gliderScale > 0.03;
    if (m.gliderGroup.visible) {
      m.gliderGroup.scale.set(this.gliderScale, this.gliderScale, this.gliderScale);
    }

    if (this.isGliding) {
      // Gliding pose: arms raised gripping glider, legs trailing gracefully, gentle bob
      m.bodyPivot.position.y = damp(m.bodyPivot.position.y, Math.sin(elapsedTime * 3.0) * 0.05, 8, dt);
      m.bodyPivot.rotation.x = damp(m.bodyPivot.rotation.x, 0.24, 8, dt);
      m.leftArmPivot.rotation.x = damp(m.leftArmPivot.rotation.x, -2.65, 12, dt);
      m.rightArmPivot.rotation.x = damp(m.rightArmPivot.rotation.x, -2.65, 12, dt);
      m.leftArmPivot.rotation.z = damp(m.leftArmPivot.rotation.z, -0.35, 10, dt);
      m.rightArmPivot.rotation.z = damp(m.rightArmPivot.rotation.z, 0.35, 10, dt);
      m.leftLegPivot.rotation.x = damp(m.leftLegPivot.rotation.x, 0.32 + Math.sin(elapsedTime * 4) * 0.06, 8, dt);
      m.rightLegPivot.rotation.x = damp(m.rightLegPivot.rotation.x, 0.22 - Math.sin(elapsedTime * 4) * 0.06, 8, dt);
      m.scarfPivot.rotation.x = damp(m.scarfPivot.rotation.x, 1.05 + Math.sin(elapsedTime * 11) * 0.16, 12, dt);
      return;
    }

    if (!this.isGrounded) {
      // Jump / airborne pose
      const rise = clamp(this.velocity.y / 10, -1, 1);
      m.bodyPivot.position.y = damp(m.bodyPivot.position.y, 0, 10, dt);
      m.bodyPivot.rotation.x = damp(m.bodyPivot.rotation.x, 0.12 - rise * 0.08, 10, dt);
      m.leftArmPivot.rotation.x = damp(m.leftArmPivot.rotation.x, -0.75 - rise * 0.35, 10, dt);
      m.rightArmPivot.rotation.x = damp(m.rightArmPivot.rotation.x, -0.55 - rise * 0.35, 10, dt);
      m.leftArmPivot.rotation.z = damp(m.leftArmPivot.rotation.z, -0.25, 10, dt);
      m.rightArmPivot.rotation.z = damp(m.rightArmPivot.rotation.z, 0.25, 10, dt);
      m.leftLegPivot.rotation.x = damp(m.leftLegPivot.rotation.x, -0.35, 10, dt);
      m.rightLegPivot.rotation.x = damp(m.rightLegPivot.rotation.x, 0.45, 10, dt);
      m.scarfPivot.rotation.x = damp(m.scarfPivot.rotation.x, 0.65 - rise * 0.4 + Math.sin(elapsedTime * 9) * 0.1, 10, dt);
      return;
    }

    // Grounded Idle / Walk / Run / Dash
    const speedNorm = clamp(horizSpeed / SPRINT_SPEED, 0, 1.3);
    if (speedNorm > 0.05) {
      const strideFreq = 6.5 + speedNorm * 6.0;
      this.animPhase += dt * strideFreq;
      const swing = Math.sin(this.animPhase);
      const bounce = Math.abs(Math.cos(this.animPhase)) * 0.09 * Math.min(speedNorm, 1);
      const limbAmp = 0.32 + Math.min(speedNorm, 1.1) * 0.52;

      m.bodyPivot.position.y = damp(m.bodyPivot.position.y, bounce, 18, dt);
      m.bodyPivot.rotation.x = damp(
        m.bodyPivot.rotation.x,
        this.isDashing ? 0.36 : 0.06 + speedNorm * 0.16,
        12,
        dt
      );
      m.leftLegPivot.rotation.x = swing * limbAmp;
      m.rightLegPivot.rotation.x = -swing * limbAmp;
      m.leftArmPivot.rotation.x = -swing * limbAmp * 0.85;
      m.rightArmPivot.rotation.x = swing * limbAmp * 0.85;
      m.leftArmPivot.rotation.z = damp(m.leftArmPivot.rotation.z, -0.08, 10, dt);
      m.rightArmPivot.rotation.z = damp(m.rightArmPivot.rotation.z, 0.08, 10, dt);
      m.scarfPivot.rotation.x = damp(
        m.scarfPivot.rotation.x,
        0.25 + speedNorm * 0.65 + Math.sin(elapsedTime * 10) * 0.1,
        10,
        dt
      );
    } else {
      // Relaxed breathing idle
      const breath = Math.sin(elapsedTime * 2.3) * 0.025;
      m.bodyPivot.position.y = damp(m.bodyPivot.position.y, breath, 8, dt);
      m.bodyPivot.rotation.x = damp(m.bodyPivot.rotation.x, 0, 8, dt);
      m.leftLegPivot.rotation.x = damp(m.leftLegPivot.rotation.x, 0, 10, dt);
      m.rightLegPivot.rotation.x = damp(m.rightLegPivot.rotation.x, 0, 10, dt);
      m.leftArmPivot.rotation.x = damp(m.leftArmPivot.rotation.x, 0.04, 10, dt);
      m.rightArmPivot.rotation.x = damp(m.rightArmPivot.rotation.x, -0.04, 10, dt);
      m.leftArmPivot.rotation.z = damp(m.leftArmPivot.rotation.z, -0.06, 10, dt);
      m.rightArmPivot.rotation.z = damp(m.rightArmPivot.rotation.z, 0.06, 10, dt);
      m.scarfPivot.rotation.x = damp(m.scarfPivot.rotation.x, 0.18 + Math.sin(elapsedTime * 2.6) * 0.08, 8, dt);
    }
  }
}

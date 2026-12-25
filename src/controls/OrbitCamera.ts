import * as THREE from 'three';
import { clamp, damp } from '../core/MathUtils';
import { getTerrainHeight, WATER_LEVEL } from '../world/TerrainNoise';

/**
 * Smoothly damped 3rd-person orbit camera with terrain collision avoidance.
 * Zero per-frame heap allocations.
 */
export class OrbitCamera {
  public yaw = -0.34; // Initial view aimed slightly right-of-north straight toward the Watchtower!
  public pitch = 0.13;
  public sensitivity = 1.0;

  private targetYaw = -0.34;
  private targetPitch = 0.13;
  private currentDistance = 7.4;

  private readonly minPitch = -0.18;
  private readonly maxPitch = 1.05;
  private readonly baseDistance = 7.6;

  private readonly smoothedTarget = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private initialized = false;
  private shakeIntensity = 0;
  private shakePhase = 0;

  // Cinematic Watchtower victory orbit state
  private victoryOrbitActive = false;
  private victoryAngle = 0;
  private readonly victoryCenter = new THREE.Vector3();

  public applyLookDelta(dx: number, dy: number): void {
    if (this.victoryOrbitActive) return;
    this.targetYaw -= dx * this.sensitivity;
    this.targetPitch = clamp(this.targetPitch + dy * this.sensitivity, this.minPitch, this.maxPitch);
  }

  /**
   * Aligns camera behind a heading yaw (used when launching a Sky-Ring Glide Trial).
   */
  public alignBehindYaw(facingYaw: number, pitch = 0.16): void {
    // Camera looks in (-sin(yaw), -cos(yaw)), so behind facingYaw is facingYaw + PI
    const behind = facingYaw + Math.PI;
    this.targetYaw = behind;
    this.yaw = behind;
    this.targetPitch = clamp(pitch, this.minPitch, this.maxPitch);
    this.pitch = this.targetPitch;
  }

  /**
   * Smoothly orbits the camera around the Watchtower during the post-boss golden sunrise victory cutscene.
   */
  public startVictoryOrbit(centerX: number, centerY: number, centerZ: number): void {
    this.victoryOrbitActive = true;
    this.victoryCenter.set(centerX, centerY + 11.5, centerZ);
    this.victoryAngle = this.yaw;
  }

  public stopVictoryOrbit(): void {
    this.victoryOrbitActive = false;
  }

  public isVictoryOrbitActive(): boolean {
    return this.victoryOrbitActive;
  }

  /**
   * Adds a brief damped camera micro-shake for melee impacts, golem slams, or taking damage.
   */
  public addShake(amount: number): void {
    if (amount > this.shakeIntensity) {
      this.shakeIntensity = Math.min(0.42, amount);
    }
  }

  public update(
    camera: THREE.PerspectiveCamera,
    playerPos: THREE.Vector3,
    isGliding: boolean,
    isDashing: boolean,
    dt: number
  ): void {
    if (this.victoryOrbitActive) {
      this.victoryAngle += dt * 0.48;
      const radius = 26.5;
      const camX = this.victoryCenter.x + Math.sin(this.victoryAngle) * radius;
      const camZ = this.victoryCenter.z + Math.cos(this.victoryAngle) * radius;
      const camY = this.victoryCenter.y + 5.5 + Math.sin(this.victoryAngle * 0.7) * 1.4;
      this.desiredPos.set(camX, camY, camZ);
      camera.position.lerp(this.desiredPos, 1 - Math.exp(-3.2 * dt));
      this.lookTarget.set(this.victoryCenter.x, this.victoryCenter.y - 1.5, this.victoryCenter.z);
      camera.lookAt(this.lookTarget);
      return;
    }

    if (!this.initialized) {
      this.smoothedTarget.set(playerPos.x, playerPos.y + 1.55, playerPos.z);
      this.initialized = true;
    }

    // Smoothly damp orientation
    this.yaw = damp(this.yaw, this.targetYaw, 14, dt);
    this.pitch = damp(this.pitch, this.targetPitch, 14, dt);

    // Follow player smoothly
    const targetX = playerPos.x;
    const targetY = playerPos.y + (isGliding ? 1.85 : 1.55);
    const targetZ = playerPos.z;
    this.smoothedTarget.x = damp(this.smoothedTarget.x, targetX, 12, dt);
    this.smoothedTarget.y = damp(this.smoothedTarget.y, targetY, 10, dt);
    this.smoothedTarget.z = damp(this.smoothedTarget.z, targetZ, 12, dt);

    // Slightly pull back when gliding or dashing for dramatic openness
    const desiredDist = isGliding ? 9.4 : isDashing ? 8.4 : this.baseDistance;
    this.currentDistance = damp(this.currentDistance, desiredDist, 6, dt);

    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);

    // Compute unobstructed camera offset
    let camX = this.smoothedTarget.x + sinYaw * cosPitch * this.currentDistance;
    let camY = this.smoothedTarget.y + sinPitch * this.currentDistance;
    let camZ = this.smoothedTarget.z + cosYaw * cosPitch * this.currentDistance;

    // Terrain collision avoidance: sample 3 points along the camera boom and push above ground
    const groundAtCam = Math.max(getTerrainHeight(camX, camZ), WATER_LEVEL);
    const midX = (this.smoothedTarget.x + camX) * 0.5;
    const midZ = (this.smoothedTarget.z + camZ) * 0.5;
    const groundAtMid = Math.max(getTerrainHeight(midX, midZ), WATER_LEVEL);

    const minCamY = Math.max(groundAtCam + 0.95, groundAtMid + 0.55);
    if (camY < minCamY) {
      camY = minCamY;
      // Pull camera slightly closer when pressed up against a steep slope behind the player
      const liftRatio = clamp((minCamY - (this.smoothedTarget.y + sinPitch * this.currentDistance)) / 4.0, 0, 0.45);
      const pulledDist = this.currentDistance * (1 - liftRatio);
      camX = this.smoothedTarget.x + sinYaw * cosPitch * pulledDist;
      camZ = this.smoothedTarget.z + cosYaw * cosPitch * pulledDist;
    }

    this.desiredPos.set(camX, camY, camZ);
    camera.position.lerp(this.desiredPos, 1 - Math.exp(-18 * dt));

    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeIntensity > 0.002) {
      this.shakePhase += dt * 52;
      shakeX = Math.sin(this.shakePhase) * this.shakeIntensity;
      shakeY = Math.cos(this.shakePhase * 1.37) * this.shakeIntensity * 0.72;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 1.65);
      camera.position.x += shakeX;
      camera.position.y += shakeY;
    }

    this.lookTarget.set(
      this.smoothedTarget.x + shakeX * 0.35,
      this.smoothedTarget.y + 0.15 + shakeY * 0.35,
      this.smoothedTarget.z
    );
    camera.lookAt(this.lookTarget);
  }
}

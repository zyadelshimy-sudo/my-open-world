import * as THREE from 'three';
import { clamp, damp } from '../core/MathUtils';
import { getTerrainHeight, WATER_LEVEL } from '../world/TerrainNoise';

/**
 * Smoothly damped 3rd-person orbit camera with terrain collision avoidance,
 * cinematic Watchtower Title Screen orbit, smooth ~0.9s intro fly-in,
 * post-boss sunrise victory orbit, and free-orbit Photo Mode.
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

  // Cinematic Watchtower Title Screen orbit state
  private titleOrbitActive = false;
  private titleAngle = 0.58;
  private readonly titleCenter = new THREE.Vector3();
  private readonly currentCamLook = new THREE.Vector3();

  // Smooth ~0.9s camera fly-in from Watchtower Title Screen to behind explorer
  private flyInActive = false;
  private flyInElapsed = 0;
  private flyInDuration = 0.9;
  private readonly flyInStartPos = new THREE.Vector3();
  private readonly flyInStartLook = new THREE.Vector3();
  private readonly flyInEndPos = new THREE.Vector3();
  private readonly flyInEndLook = new THREE.Vector3();

  // Cinematic Watchtower victory orbit state
  private victoryOrbitActive = false;
  private victoryAngle = 0;
  private readonly victoryCenter = new THREE.Vector3();

  // Photo Mode free-orbit + zoom state
  private photoModeActive = false;
  private photoDistance = 7.8;

  public applyLookDelta(dx: number, dy: number): void {
    if (this.victoryOrbitActive || this.titleOrbitActive || this.flyInActive) return;
    this.targetYaw -= dx * this.sensitivity;
    const minP = this.photoModeActive ? -0.35 : this.minPitch;
    const maxP = this.photoModeActive ? 1.25 : this.maxPitch;
    this.targetPitch = clamp(this.targetPitch + dy * this.sensitivity, minP, maxP);
  }

  public applyZoomDelta(delta: number): void {
    if (!this.photoModeActive) return;
    this.photoDistance = clamp(this.photoDistance + delta, 3.2, 22.0);
  }

  public setPhotoMode(active: boolean): void {
    this.photoModeActive = active;
    if (active) {
      this.photoDistance = clamp(this.currentDistance, 4.5, 16.0);
    }
  }

  public isPhotoMode(): boolean {
    return this.photoModeActive;
  }

  /**
   * Slowly orbits the live 3D camera around the Watchtower at golden hour for the Title Screen.
   */
  public startTitleOrbit(
    centerX: number,
    centerY: number,
    centerZ: number,
    snapCamera?: THREE.PerspectiveCamera
  ): void {
    this.titleOrbitActive = true;
    this.flyInActive = false;
    this.victoryOrbitActive = false;
    this.photoModeActive = false;
    this.titleCenter.set(centerX, centerY + 11.2, centerZ);
    if (snapCamera) {
      const radius = 31.5;
      const camX = this.titleCenter.x + Math.sin(this.titleAngle) * radius;
      const camZ = this.titleCenter.z + Math.cos(this.titleAngle) * radius;
      const camY = this.titleCenter.y + 6.8 + Math.sin(this.titleAngle * 0.65) * 1.4;
      snapCamera.position.set(camX, camY, camZ);
      this.currentCamLook.set(this.titleCenter.x, this.titleCenter.y - 0.8, this.titleCenter.z);
      snapCamera.lookAt(this.currentCamLook);
    }
  }

  public isTitleOrbitActive(): boolean {
    return this.titleOrbitActive;
  }

  public isFlyInActive(): boolean {
    return this.flyInActive;
  }

  /**
   * Smoothly flies the camera from the Title Screen Watchtower orbit to behind the explorer (~0.9s).
   */
  public startIntroFlyIn(
    camera: THREE.PerspectiveCamera,
    playerPos: THREE.Vector3,
    duration = 0.9
  ): void {
    this.titleOrbitActive = false;
    this.flyInActive = true;
    this.flyInElapsed = 0;
    this.flyInDuration = Math.max(0.35, duration);

    this.flyInStartPos.copy(camera.position);
    this.flyInStartLook.copy(this.currentCamLook);

    this.smoothedTarget.set(playerPos.x, playerPos.y + 1.55, playerPos.z);
    this.initialized = true;
    this.yaw = -0.34;
    this.targetYaw = -0.34;
    this.pitch = 0.13;
    this.targetPitch = 0.13;
    this.currentDistance = this.baseDistance;

    this.computeStandardCameraPos(this.smoothedTarget, this.baseDistance, this.flyInEndPos);
    this.flyInEndLook.set(this.smoothedTarget.x, this.smoothedTarget.y + 0.15, this.smoothedTarget.z);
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

  private computeStandardCameraPos(target: THREE.Vector3, distance: number, outPos: THREE.Vector3): void {
    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);

    let camX = target.x + sinYaw * cosPitch * distance;
    let camY = target.y + sinPitch * distance;
    let camZ = target.z + cosYaw * cosPitch * distance;

    const groundAtCam = Math.max(getTerrainHeight(camX, camZ), WATER_LEVEL);
    const midX = (target.x + camX) * 0.5;
    const midZ = (target.z + camZ) * 0.5;
    const groundAtMid = Math.max(getTerrainHeight(midX, midZ), WATER_LEVEL);

    const minCamY = Math.max(groundAtCam + 0.95, groundAtMid + 0.55);
    if (camY < minCamY) {
      camY = minCamY;
      const liftRatio = clamp((minCamY - (target.y + sinPitch * distance)) / 4.0, 0, 0.45);
      const pulledDist = distance * (1 - liftRatio);
      camX = target.x + sinYaw * cosPitch * pulledDist;
      camZ = target.z + cosYaw * cosPitch * pulledDist;
    }

    outPos.set(camX, camY, camZ);
  }

  public update(
    camera: THREE.PerspectiveCamera,
    playerPos: THREE.Vector3,
    isGliding: boolean,
    isDashing: boolean,
    dt: number
  ): void {
    if (this.titleOrbitActive) {
      this.titleAngle += dt * 0.14;
      const radius = 31.5;
      const camX = this.titleCenter.x + Math.sin(this.titleAngle) * radius;
      const camZ = this.titleCenter.z + Math.cos(this.titleAngle) * radius;
      const camY = this.titleCenter.y + 6.8 + Math.sin(this.titleAngle * 0.65) * 1.4;
      this.desiredPos.set(camX, camY, camZ);
      camera.position.lerp(this.desiredPos, 1 - Math.exp(-2.6 * dt));
      this.currentCamLook.set(this.titleCenter.x, this.titleCenter.y - 0.8, this.titleCenter.z);
      camera.lookAt(this.currentCamLook);
      return;
    }

    if (this.flyInActive) {
      this.flyInElapsed += dt;
      const rawT = clamp(this.flyInElapsed / this.flyInDuration, 0, 1);
      // Smooth quintic ease-in-out for a cinematic zero-jank glide behind the explorer
      const ease = rawT < 0.5
        ? 4 * rawT * rawT * rawT
        : 1 - Math.pow(-2 * rawT + 2, 3) * 0.5;

      this.smoothedTarget.set(playerPos.x, playerPos.y + 1.55, playerPos.z);
      this.computeStandardCameraPos(this.smoothedTarget, this.baseDistance, this.flyInEndPos);
      this.flyInEndLook.set(this.smoothedTarget.x, this.smoothedTarget.y + 0.15, this.smoothedTarget.z);

      camera.position.lerpVectors(this.flyInStartPos, this.flyInEndPos, ease);
      // Subtle graceful upward arc mid-flight so camera clears hillside trees cleanly
      camera.position.y += Math.sin(rawT * Math.PI) * 3.8;
      this.currentCamLook.lerpVectors(this.flyInStartLook, this.flyInEndLook, ease);
      camera.lookAt(this.currentCamLook);

      if (rawT >= 1) {
        this.flyInActive = false;
      }
      return;
    }

    if (this.victoryOrbitActive) {
      this.victoryAngle += dt * 0.48;
      const radius = 26.5;
      const camX = this.victoryCenter.x + Math.sin(this.victoryAngle) * radius;
      const camZ = this.victoryCenter.z + Math.cos(this.victoryAngle) * radius;
      const camY = this.victoryCenter.y + 5.5 + Math.sin(this.victoryAngle * 0.7) * 1.4;
      this.desiredPos.set(camX, camY, camZ);
      camera.position.lerp(this.desiredPos, 1 - Math.exp(-3.2 * dt));
      this.lookTarget.set(this.victoryCenter.x, this.victoryCenter.y - 1.5, this.victoryCenter.z);
      this.currentCamLook.copy(this.lookTarget);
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

    // Pull back when gliding/dashing, or honor user zoom distance in Photo Mode
    const desiredDist = this.photoModeActive
      ? this.photoDistance
      : isGliding
        ? 9.4
        : isDashing
          ? 8.4
          : this.baseDistance;
    this.currentDistance = damp(this.currentDistance, desiredDist, 7, dt);

    this.computeStandardCameraPos(this.smoothedTarget, this.currentDistance, this.desiredPos);
    camera.position.lerp(this.desiredPos, 1 - Math.exp(-18 * dt));

    let shakeX = 0;
    let shakeY = 0;
    if (!this.photoModeActive && this.shakeIntensity > 0.002) {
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
    this.currentCamLook.copy(this.lookTarget);
    camera.lookAt(this.lookTarget);
  }
}

import * as THREE from 'three';
import { clamp, damp } from '../core/MathUtils';
import { getTerrainHeight, WATER_LEVEL } from '../world/TerrainNoise';

const BASE_FOV = 58;
const FAST_FOV_BOOST = 6.0; // +6° during sprint, slope slide, dash, and fast gliding

/**
 * Smoothly damped 3rd-person orbit camera with terrain collision avoidance,
 * cinematic Watchtower Title Screen orbit, smooth ~0.9s intro fly-in,
 * 4-second 360° panoramic Watchtower Beacon synchronization sweep,
 * dynamic FOV widening (+6°), subtle landing camera dip,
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
  private currentFov = BASE_FOV;

  // Subtle damped landing camera dip (zero allocations)
  private landingDip = 0;
  private landingDipVel = 0;

  private readonly minPitch = -0.18;
  private readonly maxPitch = 1.05;
  private readonly baseDistance = 7.6;

  private readonly smoothedTarget = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private initialized = false;
  private shakeAmplitude = 0;
  private shakeTimer = 0;
  private shakeDuration = 0.15;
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

  // 4-second 360° Panoramic Watchtower Beacon Sync Sweep
  private beaconSweepActive = false;
  private beaconSweepElapsed = 0;
  private beaconSweepDuration = 4.0;
  private beaconStartYaw = 0;
  private readonly beaconCenter = new THREE.Vector3();
  private readonly beaconReturnPos = new THREE.Vector3();
  private readonly beaconReturnLook = new THREE.Vector3();
  private onBeaconSweepComplete?: () => void;

  // Cinematic Watchtower victory orbit state
  private victoryOrbitActive = false;
  private victoryAngle = 0;
  private readonly victoryCenter = new THREE.Vector3();

  // Photo Mode free-orbit + zoom state
  private photoModeActive = false;
  private photoDistance = 7.8;
  private floorHeightProvider: ((x: number, z: number) => number) | null = null;
  private cameraCollisionProvider:
    | ((target: THREE.Vector3, desiredPos: THREE.Vector3, outPos: THREE.Vector3) => void)
    | null = null;

  public setFloorHeightProvider(fn: ((x: number, z: number) => number) | null): void {
    this.floorHeightProvider = fn;
  }

  public setCameraCollisionProvider(
    fn: ((target: THREE.Vector3, desiredPos: THREE.Vector3, outPos: THREE.Vector3) => void) | null
  ): void {
    this.cameraCollisionProvider = fn;
  }

  public applyLookDelta(dx: number, dy: number): void {
    if (this.victoryOrbitActive || this.titleOrbitActive || this.flyInActive || this.beaconSweepActive) return;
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
   * Triggers a subtle damped vertical landing dip on jumps, drops, and Plunge Slams.
   */
  public triggerLandingDip(strength: number): void {
    const clamped = clamp(strength, 0.12, 0.52);
    if (clamped > -this.landingDip) {
      this.landingDipVel -= clamped * 8.5;
    }
  }

  /**
   * Starts a smooth 4-second 360° panoramic sweep around the Watchtower Summit & Windcrest Island
   * when activating the Windcrest Beacon Pedestal.
   */
  public startBeaconSweep(
    centerX: number,
    centerY: number,
    centerZ: number,
    duration = 4.0,
    onComplete?: () => void
  ): void {
    this.beaconSweepActive = true;
    this.beaconSweepElapsed = 0;
    this.beaconSweepDuration = Math.max(2.5, duration);
    this.beaconCenter.set(centerX, centerY + 2.2, centerZ);
    this.beaconStartYaw = this.yaw;
    this.onBeaconSweepComplete = onComplete;
  }

  public isBeaconSweepActive(): boolean {
    return this.beaconSweepActive;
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
    this.beaconSweepActive = false;
    this.victoryOrbitActive = false;
    this.photoModeActive = false;
    this.titleCenter.set(centerX, centerY + 12.2, centerZ);
    if (snapCamera) {
      const radius = 32.5;
      const camX = this.titleCenter.x + Math.sin(this.titleAngle) * radius;
      const camZ = this.titleCenter.z + Math.cos(this.titleAngle) * radius;
      const camY = this.titleCenter.y + 7.2 + Math.sin(this.titleAngle * 0.65) * 1.4;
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
   * Aligns camera behind a heading yaw (used when launching a Sky-Ring Glide Trial or Wind Elevator).
   */
  public alignBehindYaw(facingYaw: number, pitch = 0.16): void {
    this.titleOrbitActive = false;
    this.flyInActive = false;
    this.beaconSweepActive = false;
    this.victoryOrbitActive = false;
    const behind = facingYaw + Math.PI;
    this.targetYaw = behind;
    this.yaw = behind;
    this.targetPitch = clamp(pitch, this.minPitch, this.maxPitch);
    this.pitch = this.targetPitch;
  }

  /**
   * Immediately snaps camera position and look target behind `facingYaw`, cancelling any active
   * orbit/fly-in and applying terrain + chamber wall collision clamps (zero allocations).
   */
  public snapToTarget(
    playerPos: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    facingYaw?: number,
    pitch = 0.16
  ): void {
    if (facingYaw !== undefined) {
      this.alignBehindYaw(facingYaw, pitch);
    } else {
      this.titleOrbitActive = false;
      this.flyInActive = false;
      this.beaconSweepActive = false;
      this.victoryOrbitActive = false;
    }
    this.smoothedTarget.set(playerPos.x, playerPos.y + 1.55, playerPos.z);
    this.currentDistance = this.baseDistance;
    this.initialized = true;
    this.computeStandardCameraPos(this.smoothedTarget, this.currentDistance, this.desiredPos);
    if (this.cameraCollisionProvider) {
      this.cameraCollisionProvider(this.smoothedTarget, this.desiredPos, this.desiredPos);
    }
    camera.position.copy(this.desiredPos);
    this.lookTarget.set(this.smoothedTarget.x, this.smoothedTarget.y + 0.15, this.smoothedTarget.z);
    this.currentCamLook.copy(this.lookTarget);
    camera.lookAt(this.lookTarget);
    camera.updateMatrixWorld(true);
  }

  /**
   * Smoothly orbits the camera around the Watchtower during the post-boss golden sunrise victory cutscene.
   */
  public startVictoryOrbit(centerX: number, centerY: number, centerZ: number): void {
    this.victoryOrbitActive = true;
    this.victoryCenter.set(centerX, centerY + 12.5, centerZ);
    this.victoryAngle = this.yaw;
  }

  public stopVictoryOrbit(): void {
    this.victoryOrbitActive = false;
  }

  public isVictoryOrbitActive(): boolean {
    return this.victoryOrbitActive;
  }

  /**
   * Adds a brief subtle camera micro-shake damped cleanly over 0.15s
   * for Mid-Air Plunge Slams, Frost Shatters, Boss shockwaves, or taking damage.
   */
  public addShake(amount: number, duration = 0.15): void {
    const clamped = Math.min(0.38, amount);
    const currentAmp =
      this.shakeTimer > 0 && this.shakeDuration > 0
        ? this.shakeAmplitude * (this.shakeTimer / this.shakeDuration)
        : 0;
    if (clamped >= currentAmp) {
      this.shakeAmplitude = clamped;
      this.shakeDuration = Math.max(0.08, duration);
      this.shakeTimer = this.shakeDuration;
    }
  }

  private applyFov(camera: THREE.PerspectiveCamera, targetFov: number, dt: number): void {
    this.currentFov = damp(this.currentFov, targetFov, 6.8, dt);
    if (Math.abs(camera.fov - this.currentFov) > 0.02) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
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

    const groundAtCam = this.floorHeightProvider
      ? this.floorHeightProvider(camX, camZ)
      : Math.max(getTerrainHeight(camX, camZ), WATER_LEVEL);
    const midX = (target.x + camX) * 0.5;
    const midZ = (target.z + camZ) * 0.5;
    const groundAtMid = this.floorHeightProvider
      ? this.floorHeightProvider(midX, midZ)
      : Math.max(getTerrainHeight(midX, midZ), WATER_LEVEL);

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
    dt: number,
    isFastMove = false,
    isPlunging = false,
    isMounted = false,
    isHoverBoosting = false,
    isKineticHighSpeed = false
  ): void {
    if (this.titleOrbitActive) {
      this.applyFov(camera, BASE_FOV, dt);
      this.titleAngle += dt * 0.14;
      const radius = 32.5;
      const camX = this.titleCenter.x + Math.sin(this.titleAngle) * radius;
      const camZ = this.titleCenter.z + Math.cos(this.titleAngle) * radius;
      const camY = this.titleCenter.y + 7.2 + Math.sin(this.titleAngle * 0.65) * 1.4;
      this.desiredPos.set(camX, camY, camZ);
      camera.position.lerp(this.desiredPos, 1 - Math.exp(-2.6 * dt));
      this.currentCamLook.set(this.titleCenter.x, this.titleCenter.y - 0.8, this.titleCenter.z);
      camera.lookAt(this.currentCamLook);
      return;
    }

    if (this.flyInActive) {
      this.applyFov(camera, BASE_FOV, dt);
      this.flyInElapsed += dt;
      const rawT = clamp(this.flyInElapsed / this.flyInDuration, 0, 1);
      const ease = rawT < 0.5
        ? 4 * rawT * rawT * rawT
        : 1 - Math.pow(-2 * rawT + 2, 3) * 0.5;

      this.smoothedTarget.set(playerPos.x, playerPos.y + 1.55, playerPos.z);
      this.computeStandardCameraPos(this.smoothedTarget, this.baseDistance, this.flyInEndPos);
      this.flyInEndLook.set(this.smoothedTarget.x, this.smoothedTarget.y + 0.15, this.smoothedTarget.z);

      camera.position.lerpVectors(this.flyInStartPos, this.flyInEndPos, ease);
      camera.position.y += Math.sin(rawT * Math.PI) * 3.8;
      this.currentCamLook.lerpVectors(this.flyInStartLook, this.flyInEndLook, ease);
      camera.lookAt(this.currentCamLook);

      if (rawT >= 1) {
        this.flyInActive = false;
      }
      return;
    }

    if (this.beaconSweepActive) {
      this.beaconSweepElapsed += dt;
      const rawT = clamp(this.beaconSweepElapsed / this.beaconSweepDuration, 0, 1);
      // Smooth S-curve full 360° panoramic sweep around the Watchtower Summit & island vista
      const ease = rawT < 0.5
        ? 2 * rawT * rawT
        : 1 - Math.pow(-2 * rawT + 2, 2) * 0.5;
      const envelope = Math.sin(rawT * Math.PI); // 0 -> 1 -> 0 smooth zoom-out & return
      const angle = this.beaconStartYaw + ease * Math.PI * 2;
      const radius = 8.2 + envelope * 20.5;
      const camY = this.beaconCenter.y + 2.4 + envelope * 9.5;
      const sweepX = this.beaconCenter.x + Math.sin(angle) * radius;
      const sweepZ = this.beaconCenter.z + Math.cos(angle) * radius;

      this.applyFov(camera, BASE_FOV + envelope * 5.0, dt);

      if (rawT > 0.84) {
        // Blend smoothly back behind the explorer over the final 16%
        const retT = clamp((rawT - 0.84) / 0.16, 0, 1);
        const smoothRet = retT * retT * (3 - 2 * retT);
        this.smoothedTarget.set(playerPos.x, playerPos.y + 1.55, playerPos.z);
        this.computeStandardCameraPos(this.smoothedTarget, this.baseDistance, this.beaconReturnPos);
        this.beaconReturnLook.set(this.smoothedTarget.x, this.smoothedTarget.y + 0.15, this.smoothedTarget.z);
        this.desiredPos.set(sweepX, camY, sweepZ).lerp(this.beaconReturnPos, smoothRet);
        this.lookTarget.set(this.beaconCenter.x, this.beaconCenter.y + 1.8, this.beaconCenter.z).lerp(this.beaconReturnLook, smoothRet);
      } else {
        this.desiredPos.set(sweepX, camY, sweepZ);
        this.lookTarget.set(this.beaconCenter.x, this.beaconCenter.y + 1.8 * envelope, this.beaconCenter.z);
      }

      camera.position.lerp(this.desiredPos, 1 - Math.exp(-8.5 * dt));
      this.currentCamLook.lerp(this.lookTarget, 1 - Math.exp(-8.5 * dt));
      camera.lookAt(this.currentCamLook);

      if (rawT >= 1) {
        this.beaconSweepActive = false;
        const cb = this.onBeaconSweepComplete;
        this.onBeaconSweepComplete = undefined;
        cb?.();
      }
      return;
    }

    if (this.victoryOrbitActive) {
      this.applyFov(camera, BASE_FOV + 2, dt);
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

    // Damped spring recovery for subtle landing camera dip
    const springForce = -this.landingDip * 95 - this.landingDipVel * 14;
    this.landingDipVel += springForce * dt;
    this.landingDip = clamp(this.landingDip + this.landingDipVel * dt, -0.52, 0.14);
    if (Math.abs(this.landingDip) < 0.001 && Math.abs(this.landingDipVel) < 0.001) {
      this.landingDip = 0;
      this.landingDipVel = 0;
    }

    // Dynamic FOV widening (+11° grapple/sky-bridge grind, +10° hover boost, +8° hoverboard, +6° fast/glide)
    const targetFov = this.photoModeActive
      ? BASE_FOV
      : isKineticHighSpeed
        ? BASE_FOV + 11.0
        : isHoverBoosting
          ? BASE_FOV + 10.0
          : isMounted
            ? BASE_FOV + 8.0
            : isPlunging
              ? BASE_FOV + 7.0
              : isGliding || isDashing || isFastMove
                ? BASE_FOV + FAST_FOV_BOOST
                : BASE_FOV;
    this.applyFov(camera, targetFov, dt);

    // Smoothly damp orientation
    this.yaw = damp(this.yaw, this.targetYaw, 14, dt);
    this.pitch = damp(this.pitch, this.targetPitch, 14, dt);

    // Follow player smoothly with subtle landing dip
    const targetX = playerPos.x;
    const targetY = playerPos.y + (isGliding ? 1.85 : isMounted ? 1.72 : 1.55) + this.landingDip;
    const targetZ = playerPos.z;
    this.smoothedTarget.x = damp(this.smoothedTarget.x, targetX, 12, dt);
    this.smoothedTarget.y = damp(this.smoothedTarget.y, targetY, 12, dt);
    this.smoothedTarget.z = damp(this.smoothedTarget.z, targetZ, 12, dt);

    // Pull back when gliding/hoverboarding/grappling/fast-moving, or honor user zoom distance in Photo Mode
    const desiredDist = this.photoModeActive
      ? this.photoDistance
      : isKineticHighSpeed || isHoverBoosting
        ? 9.5
        : isMounted
          ? 8.7
          : isGliding
            ? 9.4
            : isDashing || isFastMove
              ? 8.3
              : this.baseDistance;
    this.currentDistance = damp(this.currentDistance, desiredDist, 7, dt);

    this.computeStandardCameraPos(this.smoothedTarget, this.currentDistance, this.desiredPos);
    if (this.cameraCollisionProvider) {
      this.cameraCollisionProvider(this.smoothedTarget, this.desiredPos, this.desiredPos);
    }
    camera.position.lerp(this.desiredPos, 1 - Math.exp(-18 * dt));

    let shakeX = 0;
    let shakeY = 0;
    if (!this.photoModeActive && this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      const norm = this.shakeDuration > 0 ? this.shakeTimer / this.shakeDuration : 0;
      const dampedAmp = this.shakeAmplitude * norm * norm;
      this.shakePhase += dt * 62;
      shakeX = Math.sin(this.shakePhase) * dampedAmp;
      shakeY = Math.cos(this.shakePhase * 1.43) * dampedAmp * 0.72;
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

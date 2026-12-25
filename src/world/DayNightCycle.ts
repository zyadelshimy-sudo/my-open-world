import * as THREE from 'three';
import { type SkyUniforms } from '../shaders/skyShader';

const CYCLE_DURATION_SECONDS = 240; // ~4 minutes per full day-night cycle

interface TimeKeyframe {
  t: number; // [0..1]: 0=midnight, 0.25=dawn, 0.5=midday, 0.64=golden hour, 0.78=twilight, 1=midnight
  nadir: THREE.Color;
  horizon: THREE.Color;
  midSky: THREE.Color;
  zenith: THREE.Color;
  sunGlow: THREE.Color;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  nightFactor: number;
}

const KEYFRAMES: readonly TimeKeyframe[] = [
  {
    // Midnight (Starry Night)
    t: 0.0,
    nadir: new THREE.Color(0x0b1222),
    horizon: new THREE.Color(0x162440),
    midSky: new THREE.Color(0x0e1930),
    zenith: new THREE.Color(0x060b18),
    sunGlow: new THREE.Color(0x4b74b8),
    sunColor: new THREE.Color(0x90b8f8),
    sunIntensity: 0.78,
    hemiSky: new THREE.Color(0x3a5b94),
    hemiGround: new THREE.Color(0x1d2536),
    hemiIntensity: 0.68,
    nightFactor: 1.0,
  },
  {
    // Dawn (Rose-Gold Morning)
    t: 0.24,
    nadir: new THREE.Color(0x8e7d78),
    horizon: new THREE.Color(0xf4c4a2),
    midSky: new THREE.Color(0x88b4da),
    zenith: new THREE.Color(0x3866a3),
    sunGlow: new THREE.Color(0xffbe8a),
    sunColor: new THREE.Color(0xffd2a1),
    sunIntensity: 1.85,
    hemiSky: new THREE.Color(0x9bc4f0),
    hemiGround: new THREE.Color(0xb08a6c),
    hemiIntensity: 1.25,
    nightFactor: 0.15,
  },
  {
    // Midday (Crisp Azure Sky)
    t: 0.48,
    nadir: new THREE.Color(0xc2cfc6),
    horizon: new THREE.Color(0xdcebf2),
    midSky: new THREE.Color(0x69b8eb),
    zenith: new THREE.Color(0x286ec2),
    sunGlow: new THREE.Color(0xfff1c9),
    sunColor: new THREE.Color(0xfff5de),
    sunIntensity: 2.55,
    hemiSky: new THREE.Color(0x99d2ff),
    hemiGround: new THREE.Color(0xb89c72),
    hemiIntensity: 1.55,
    nightFactor: 0.0,
  },
  {
    // Late Afternoon / Golden Hour (Starting state!)
    t: 0.64,
    nadir: new THREE.Color(0xc9c7b5),
    horizon: new THREE.Color(0xefe1c4),
    midSky: new THREE.Color(0x7ec3e7),
    zenith: new THREE.Color(0x387cc9),
    sunGlow: new THREE.Color(0xffd98f),
    sunColor: new THREE.Color(0xffdfb0),
    sunIntensity: 2.35,
    hemiSky: new THREE.Color(0x90c8f5),
    hemiGround: new THREE.Color(0xc9a072),
    hemiIntensity: 1.48,
    nightFactor: 0.0,
  },
  {
    // Sunset / Twilight (Amber-Violet Horizon)
    t: 0.77,
    nadir: new THREE.Color(0x4f3e52),
    horizon: new THREE.Color(0xe0896b),
    midSky: new THREE.Color(0x635887),
    zenith: new THREE.Color(0x1f2854),
    sunGlow: new THREE.Color(0xff9254),
    sunColor: new THREE.Color(0xffa66e),
    sunIntensity: 1.3,
    hemiSky: new THREE.Color(0x707cb8),
    hemiGround: new THREE.Color(0x523f42),
    hemiIntensity: 0.92,
    nightFactor: 0.55,
  },
  {
    // Wrap back to Midnight
    t: 1.0,
    nadir: new THREE.Color(0x0b1222),
    horizon: new THREE.Color(0x162440),
    midSky: new THREE.Color(0x0e1930),
    zenith: new THREE.Color(0x060b18),
    sunGlow: new THREE.Color(0x4b74b8),
    sunColor: new THREE.Color(0x90b8f8),
    sunIntensity: 0.78,
    hemiSky: new THREE.Color(0x3a5b94),
    hemiGround: new THREE.Color(0x1d2536),
    hemiIntensity: 0.68,
    nightFactor: 1.0,
  },
];

/**
 * Lightweight Day-Night Cycle manager (Dawn -> Midday -> Golden Hour -> Twilight -> Starry Night).
 * Starts in warm late afternoon so players quickly experience sunset and starry night.
 * Zero per-frame object allocations; adds only 1 draw call for the starfield.
 */
export class DayNightCycle {
  public timeOfDay = 0.64; // Start in warm golden hour
  public nightFactor = 0;

  private readonly stars: THREE.Points;
  private readonly starsMat: THREE.PointsMaterial;
  private readonly tmpDir = new THREE.Vector3();

  // Boss twilight storm override (zero PointLights, zero per-frame allocations)
  private stormTarget = 0;
  private stormBlend = 0;
  private flashIntensity = 0;
  private sunriseTargetActive = false;
  private readonly stormNadir = new THREE.Color(0x160f28);
  private readonly stormHorizon = new THREE.Color(0x3a245c);
  private readonly stormMidSky = new THREE.Color(0x231546);
  private readonly stormZenith = new THREE.Color(0x0d0822);
  private readonly stormSunGlow = new THREE.Color(0x9b6eff);
  private readonly stormSunColor = new THREE.Color(0xa694ff);
  private readonly stormHemiSky = new THREE.Color(0x6250a6);
  private readonly stormHemiGround = new THREE.Color(0x281e3a);
  private readonly flashColor = new THREE.Color(0xd2e4ff);

  constructor(scene: THREE.Scene) {
    // Lightweight single-draw-call starfield dome
    const starCount = 260;
    const positions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      // Bias stars gracefully above the horizon
      const phi = Math.acos(0.12 + v * 0.88);
      const r = 245;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }

    const starGeom = new THREE.BufferGeometry();
    starGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.starsMat = new THREE.PointsMaterial({
      color: 0xeef5ff,
      size: 2.1,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      sizeAttenuation: false,
    });

    this.stars = new THREE.Points(starGeom, this.starsMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -9;
    scene.add(this.stars);
  }

  /**
   * Sets target twilight storm atmosphere intensity (0..1) and ambient sky lightning flash (0..1).
   */
  public setStormState(stormTarget: number, flashIntensity: number): void {
    this.stormTarget = Math.max(0, Math.min(1, stormTarget));
    this.flashIntensity = Math.max(0, Math.min(1, flashIntensity));
  }

  /**
   * Smoothly clears the storm into a radiant golden sunrise (Dawn keyframe t=0.25).
   */
  public transitionToSunrise(): void {
    this.stormTarget = 0;
    this.flashIntensity = 0;
    this.sunriseTargetActive = true;
  }

  /**
   * Advances time-of-day smoothly by one scenic phase (e.g. Golden Hour -> Twilight -> Night -> Dawn -> Midday).
   */
  public advancePhase(): void {
    this.sunriseTargetActive = false;
    const stops = [0.24, 0.48, 0.64, 0.77, 0.94];
    for (let i = 0; i < stops.length; i++) {
      if (stops[i] > this.timeOfDay + 0.04) {
        this.timeOfDay = stops[i];
        return;
      }
    }
    this.timeOfDay = stops[0];
  }

  public update(
    dt: number,
    skyUniforms: SkyUniforms,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    sunDirectionOut: THREE.Vector3,
    fog: THREE.FogExp2,
    sceneBg: THREE.Color,
    waterFogColor: THREE.Color,
    cameraPos: THREE.Vector3
  ): void {
    if (this.sunriseTargetActive) {
      const target = 0.255;
      let diff = target - this.timeOfDay;
      if (diff < -0.5) diff += 1.0;
      else if (diff > 0.5) diff -= 1.0;
      const step = diff * (1 - Math.exp(-2.8 * dt));
      this.timeOfDay = (this.timeOfDay + step + 1.0) % 1.0;
      if (Math.abs(diff) < 0.004) {
        this.timeOfDay = target;
        this.sunriseTargetActive = false;
      }
    } else {
      this.timeOfDay = (this.timeOfDay + dt / CYCLE_DURATION_SECONDS) % 1.0;
    }

    // Smoothly ramp storm atmosphere blend
    const stormRate = this.stormTarget > this.stormBlend ? 1.8 : 1.15;
    this.stormBlend += (this.stormTarget - this.stormBlend) * (1 - Math.exp(-stormRate * dt));
    if (Math.abs(this.stormBlend - this.stormTarget) < 0.002) {
      this.stormBlend = this.stormTarget;
    }

    // Locate surrounding keyframes
    let k0 = KEYFRAMES[0];
    let k1 = KEYFRAMES[1];
    for (let i = 0; i < KEYFRAMES.length - 1; i++) {
      if (this.timeOfDay >= KEYFRAMES[i].t && this.timeOfDay <= KEYFRAMES[i + 1].t) {
        k0 = KEYFRAMES[i];
        k1 = KEYFRAMES[i + 1];
        break;
      }
    }
    const span = Math.max(0.0001, k1.t - k0.t);
    const localT = (this.timeOfDay - k0.t) / span;
    const smoothT = localT * localT * (3 - 2 * localT);

    // Interpolate sky dome gradient uniforms in place
    skyUniforms.uNadirColor.value.copy(k0.nadir).lerp(k1.nadir, smoothT);
    skyUniforms.uHorizonColor.value.copy(k0.horizon).lerp(k1.horizon, smoothT);
    skyUniforms.uMidSkyColor.value.copy(k0.midSky).lerp(k1.midSky, smoothT);
    skyUniforms.uZenithColor.value.copy(k0.zenith).lerp(k1.zenith, smoothT);
    skyUniforms.uSunGlowColor.value.copy(k0.sunGlow).lerp(k1.sunGlow, smoothT);

    this.nightFactor = k0.nightFactor + (k1.nightFactor - k0.nightFactor) * smoothT;

    // Update sun/moon directional & hemisphere ambient lights
    sunLight.color.copy(k0.sunColor).lerp(k1.sunColor, smoothT);
    sunLight.intensity = k0.sunIntensity + (k1.sunIntensity - k0.sunIntensity) * smoothT;
    hemiLight.color.copy(k0.hemiSky).lerp(k1.hemiSky, smoothT);
    hemiLight.groundColor.copy(k0.hemiGround).lerp(k1.hemiGround, smoothT);
    hemiLight.intensity = k0.hemiIntensity + (k1.hemiIntensity - k0.hemiIntensity) * smoothT;

    // Apply dramatic twilight storm sky tint + brief ambient sky flashes (zero PointLights)
    const sb = this.stormBlend;
    if (sb > 0.002) {
      skyUniforms.uNadirColor.value.lerp(this.stormNadir, sb);
      skyUniforms.uHorizonColor.value.lerp(this.stormHorizon, sb);
      skyUniforms.uMidSkyColor.value.lerp(this.stormMidSky, sb);
      skyUniforms.uZenithColor.value.lerp(this.stormZenith, sb);
      skyUniforms.uSunGlowColor.value.lerp(this.stormSunGlow, sb);
      sunLight.color.lerp(this.stormSunColor, sb * 0.85);
      sunLight.intensity = sunLight.intensity * (1 - sb * 0.42);
      hemiLight.color.lerp(this.stormHemiSky, sb * 0.9);
      hemiLight.groundColor.lerp(this.stormHemiGround, sb * 0.85);
      hemiLight.intensity = hemiLight.intensity * (1 - sb * 0.22);
      this.nightFactor = Math.max(this.nightFactor, sb * 0.68);
    }

    const fl = this.flashIntensity;
    if (fl > 0.005) {
      skyUniforms.uMidSkyColor.value.lerp(this.flashColor, fl * 0.55);
      skyUniforms.uZenithColor.value.lerp(this.flashColor, fl * 0.45);
      skyUniforms.uHorizonColor.value.lerp(this.flashColor, fl * 0.35);
      hemiLight.intensity += fl * 1.1;
      sunLight.intensity += fl * 0.9;
    }

    skyUniforms.uNightFactor.value = this.nightFactor;

    // Sync scene fog, background, and water horizon fog seamlessly
    fog.color.copy(skyUniforms.uHorizonColor.value);
    sceneBg.copy(skyUniforms.uHorizonColor.value);
    waterFogColor.copy(skyUniforms.uHorizonColor.value);

    // Compute orbital sun direction across sky arc
    const sunAngle = (this.timeOfDay - 0.25) * Math.PI * 2;
    const sunX = Math.cos(sunAngle) * 0.78;
    const sunY = Math.sin(sunAngle) * 0.72;
    const sunZ = -0.62;
    this.tmpDir.set(sunX, sunY, sunZ).normalize();
    skyUniforms.uSunDir.value.copy(this.tmpDir);

    // Use moonlight direction when the sun is below the horizon
    if (this.tmpDir.y < 0.08) {
      sunDirectionOut.set(-this.tmpDir.x, Math.max(0.28, -this.tmpDir.y), -this.tmpDir.z).normalize();
    } else {
      sunDirectionOut.copy(this.tmpDir);
    }

    // Fade starfield in smoothly at twilight/night and lock to camera
    this.stars.position.copy(cameraPos);
    const starOpacity = this.nightFactor > 0.2 ? Math.min(1, (this.nightFactor - 0.2) / 0.65) : 0;
    this.starsMat.opacity = starOpacity * (1 - sb * 0.45) * 0.92;
    this.stars.visible = starOpacity > 0.02;
  }
}

import * as THREE from 'three';
import { type SkyUniforms } from '../shaders/skyShader';
import { type WaterUniforms } from '../shaders/waterShader';
import { FRESNEL_RIM_UNIFORMS } from '../shaders/fresnelRim';

const CYCLE_DURATION_SECONDS = 240; // ~4 minutes per full day-night cycle

export const MIDDAY_EXPOSURE = 0.94;
export const GOLDEN_EXPOSURE = 0.97;
export const TWILIGHT_EXPOSURE = 1.14;
export const NIGHT_EXPOSURE = 1.24;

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
  rimColor: THREE.Color;
  rimStrength: number;
  nightFactor: number;
}

const KEYFRAMES: readonly TimeKeyframe[] = [
  {
    // Midnight (Luminous Moonlit Starry Night — boosted ambient & silver-blue rim so silhouettes pop!)
    t: 0.0,
    nadir: new THREE.Color(0x132038),
    horizon: new THREE.Color(0x213860),
    midSky: new THREE.Color(0x16294c),
    zenith: new THREE.Color(0x091328),
    sunGlow: new THREE.Color(0x6c9ee6),
    sunColor: new THREE.Color(0xa8ceff),
    sunIntensity: 1.05,
    hemiSky: new THREE.Color(0x5b86c9),
    hemiGround: new THREE.Color(0x32425e),
    hemiIntensity: 1.08,
    rimColor: new THREE.Color(0x9ecbff),
    rimStrength: 0.54,
    nightFactor: 1.0,
  },
  {
    // Dawn (Rose-Apricot Morning)
    t: 0.24,
    nadir: new THREE.Color(0x948078),
    horizon: new THREE.Color(0xe6a57a),
    midSky: new THREE.Color(0x5597d0),
    zenith: new THREE.Color(0x1d4b96),
    sunGlow: new THREE.Color(0xf2a45e),
    sunColor: new THREE.Color(0xf8c88c),
    sunIntensity: 1.85,
    hemiSky: new THREE.Color(0x8cbbe8),
    hemiGround: new THREE.Color(0xb08866),
    hemiIntensity: 1.22,
    rimColor: new THREE.Color(0xffe1ba),
    rimStrength: 0.24,
    nightFactor: 0.12,
  },
  {
    // Midday (Vibrant Crisp Azure Sky)
    t: 0.48,
    nadir: new THREE.Color(0x8eadb2),
    horizon: new THREE.Color(0x9bcbe6),
    midSky: new THREE.Color(0x348ad4),
    zenith: new THREE.Color(0x144cb0),
    sunGlow: new THREE.Color(0xf5d694),
    sunColor: new THREE.Color(0xfaf0d6),
    sunIntensity: 2.05,
    hemiSky: new THREE.Color(0x7ebceb),
    hemiGround: new THREE.Color(0xa88a60),
    hemiIntensity: 1.24,
    rimColor: new THREE.Color(0xfff4d8),
    rimStrength: 0.14,
    nightFactor: 0.0,
  },
  {
    // Late Afternoon / Golden Hour (Rich Amber-Gold Horizon & Deep Cerulean Sky)
    t: 0.64,
    nadir: new THREE.Color(0xa47c58),
    horizon: new THREE.Color(0xe4984e),
    midSky: new THREE.Color(0x327ec2),
    zenith: new THREE.Color(0x123e94),
    sunGlow: new THREE.Color(0xf49a34),
    sunColor: new THREE.Color(0xf8c270),
    sunIntensity: 2.20,
    hemiSky: new THREE.Color(0x70ace8),
    hemiGround: new THREE.Color(0xb8824c),
    hemiIntensity: 1.26,
    rimColor: new THREE.Color(0xffd286),
    rimStrength: 0.26,
    nightFactor: 0.0,
  },
  {
    // Sunset / Twilight (Richer Coral-Tangerine Horizon & Deep Violet Sky)
    t: 0.77,
    nadir: new THREE.Color(0x583c5c),
    horizon: new THREE.Color(0xf4845f),
    midSky: new THREE.Color(0x6c4e98),
    zenith: new THREE.Color(0x1d235c),
    sunGlow: new THREE.Color(0xff8446),
    sunColor: new THREE.Color(0xffa468),
    sunIntensity: 1.62,
    hemiSky: new THREE.Color(0x8e92db),
    hemiGround: new THREE.Color(0x754e56),
    hemiIntensity: 1.22,
    rimColor: new THREE.Color(0xffba88),
    rimStrength: 0.48,
    nightFactor: 0.52,
  },
  {
    // Wrap back to Midnight
    t: 1.0,
    nadir: new THREE.Color(0x132038),
    horizon: new THREE.Color(0x213860),
    midSky: new THREE.Color(0x16294c),
    zenith: new THREE.Color(0x091328),
    sunGlow: new THREE.Color(0x6c9ee6),
    sunColor: new THREE.Color(0xa8ceff),
    sunIntensity: 1.05,
    hemiSky: new THREE.Color(0x5b86c9),
    hemiGround: new THREE.Color(0x32425e),
    hemiIntensity: 1.08,
    rimColor: new THREE.Color(0x9ecbff),
    rimStrength: 0.54,
    nightFactor: 1.0,
  },
];

/**
 * Lightweight Day-Night Cycle manager (Dawn -> Midday -> Golden Hour -> Twilight -> Starry Night).
 * Starts in radiant golden hour, boosts moonlight & Fresnel rim fill at twilight/night
 * so silhouettes never turn muddy or pitch-black, and syncs sky/water/rim uniforms in place.
 * Zero per-frame object allocations; adds only 1 draw call for the starfield.
 */
export class DayNightCycle {
  public timeOfDay = 0.64; // Start in warm golden hour
  public nightFactor = 0;

  private readonly stars: THREE.Points;
  private readonly starsMat: THREE.PointsMaterial;
  private readonly tmpDir = new THREE.Vector3();
  private titleScreenLocked = false;

  // Boss twilight storm override (zero PointLights, zero per-frame allocations)
  private stormTarget = 0;
  private stormBlend = 0;
  private flashIntensity = 0;
  private sunriseTargetActive = false;
  private readonly stormNadir = new THREE.Color(0x1a1330);
  private readonly stormHorizon = new THREE.Color(0x462d6e);
  private readonly stormMidSky = new THREE.Color(0x2b1c54);
  private readonly stormZenith = new THREE.Color(0x120c2c);
  private readonly stormSunGlow = new THREE.Color(0xa67cff);
  private readonly stormSunColor = new THREE.Color(0xb8a6ff);
  private readonly stormHemiSky = new THREE.Color(0x7462bd);
  private readonly stormHemiGround = new THREE.Color(0x35294c);
  private readonly stormRimColor = new THREE.Color(0xc9b4ff);
  private readonly flashColor = new THREE.Color(0xd2e4ff);

  constructor(scene: THREE.Scene) {
    // Lightweight single-draw-call starfield dome
    const starCount = 280;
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
      size: 2.2,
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
   * Holds the sky in warm golden hour while the cinematic 3D Title Screen is active.
   */
  public setTitleScreenLock(locked: boolean): void {
    this.titleScreenLocked = locked;
    if (locked) {
      this.timeOfDay = 0.64;
      this.sunriseTargetActive = false;
    }
  }

  /**
   * Sets target twilight storm atmosphere intensity (0..1) and ambient sky lightning flash (0..1).
   */
  public setStormState(stormTarget: number, flashIntensity: number): void {
    this.stormTarget = Math.max(0, Math.min(1, stormTarget));
    this.flashIntensity = Math.max(0, Math.min(1, flashIntensity));
  }

  /**
   * Smoothly clears the storm into a radiant golden sunrise (Dawn keyframe t=0.255).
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

  public getStormBlend(): number {
    return this.stormBlend;
  }

  public getFlashIntensity(): number {
    return this.flashIntensity;
  }

  public getExposure(): number {
    // Explorer-centered exposure gently lifted at twilight/night rather than chasing lamps
    const n = this.nightFactor;
    if (n < 0.08) {
      return GOLDEN_EXPOSURE + (MIDDAY_EXPOSURE - GOLDEN_EXPOSURE) * (1 - n / 0.08) * 0.5;
    }
    if (n < 0.55) {
      return GOLDEN_EXPOSURE + (TWILIGHT_EXPOSURE - GOLDEN_EXPOSURE) * ((n - 0.08) / 0.47);
    }
    return TWILIGHT_EXPOSURE + (NIGHT_EXPOSURE - TWILIGHT_EXPOSURE) * ((n - 0.55) / 0.45);
  }

  public update(
    dt: number,
    skyUniforms: SkyUniforms,
    waterUniforms: WaterUniforms,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    sunDirectionOut: THREE.Vector3,
    fog: THREE.FogExp2,
    sceneBg: THREE.Color,
    cameraPos: THREE.Vector3,
    hemiScale = 1.0
  ): void {
    if (this.titleScreenLocked) {
      this.timeOfDay = 0.64;
    } else if (this.sunriseTargetActive) {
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

    // Update shared Fresnel rim highlight uniforms (cleanly lifts silhouettes at night/twilight)
    FRESNEL_RIM_UNIFORMS.uRimColor.value.copy(k0.rimColor).lerp(k1.rimColor, smoothT);
    FRESNEL_RIM_UNIFORMS.uRimStrength.value =
      k0.rimStrength + (k1.rimStrength - k0.rimStrength) * smoothT;

    // Apply dramatic twilight storm sky tint + brief ambient sky flashes (zero PointLights)
    const sb = this.stormBlend;
    if (sb > 0.002) {
      skyUniforms.uNadirColor.value.lerp(this.stormNadir, sb);
      skyUniforms.uHorizonColor.value.lerp(this.stormHorizon, sb);
      skyUniforms.uMidSkyColor.value.lerp(this.stormMidSky, sb);
      skyUniforms.uZenithColor.value.lerp(this.stormZenith, sb);
      skyUniforms.uSunGlowColor.value.lerp(this.stormSunGlow, sb);
      sunLight.color.lerp(this.stormSunColor, sb * 0.85);
      sunLight.intensity = sunLight.intensity * (1 - sb * 0.36);
      hemiLight.color.lerp(this.stormHemiSky, sb * 0.88);
      hemiLight.groundColor.lerp(this.stormHemiGround, sb * 0.82);
      hemiLight.intensity = hemiLight.intensity * (1 - sb * 0.14);
      FRESNEL_RIM_UNIFORMS.uRimColor.value.lerp(this.stormRimColor, sb * 0.9);
      FRESNEL_RIM_UNIFORMS.uRimStrength.value = Math.max(
        FRESNEL_RIM_UNIFORMS.uRimStrength.value,
        0.58 * sb
      );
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

    hemiLight.intensity *= hemiScale;

    skyUniforms.uNightFactor.value = this.nightFactor;

    // Sync scene fog, background, and stylized water uniforms seamlessly
    fog.color.copy(skyUniforms.uHorizonColor.value);
    sceneBg.copy(skyUniforms.uHorizonColor.value);
    waterUniforms.uFogColor.value.copy(skyUniforms.uHorizonColor.value);
    waterUniforms.uSkyColor.value.copy(skyUniforms.uMidSkyColor.value);
    waterUniforms.uSunColor.value.copy(sunLight.color);
    waterUniforms.uNightFactor.value = this.nightFactor;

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

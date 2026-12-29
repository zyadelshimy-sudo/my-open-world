import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { createSkyDome } from '../shaders/skyShader';
import { createWaterPlane, type WaterUniforms } from '../shaders/waterShader';
import { SkyIBL, PMREM_HEMI_SCALE } from './SkyIBL';
import { ATMOSPHERE_GRADE_UNIFORMS } from '../shaders/atmosphereGrade';

export const FOG_COLOR = new THREE.Color(0xf7dfba);
export const FOG_DENSITY = 0.0052;
export const FOG_DENSITY_PERFORMANCE = 0.0085;
export const SUN_DIRECTION = new THREE.Vector3(0.64, 0.42, -0.64).normalize();

/** Named Cinematic half-resolution HDR bloom constants (only emissives > 1.2 bloom) */
export const BLOOM_THRESHOLD = 1.2;
export const BLOOM_STRENGTH = 0.36;
export const BLOOM_RADIUS = 0.42;

const SETTINGS_STORAGE_KEY = 'windcrest_settings_v1';

export type GraphicsQuality = 'performance' | 'balanced' | 'high' | 'cinematic';

export function loadSavedGraphicsQuality(): GraphicsQuality {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { quality?: unknown };
      if (
        parsed.quality === 'performance' ||
        parsed.quality === 'balanced' ||
        parsed.quality === 'high' ||
        parsed.quality === 'cinematic'
      ) {
        return parsed.quality;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'balanced';
}

function getMaxPixelRatio(quality: GraphicsQuality): number {
  if (quality === 'performance') return 0.95;
  if (quality === 'high' || quality === 'cinematic') return 1.5; // Hard cap from RULES.md
  return 1.15;
}

export class Engine {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fog: THREE.FogExp2;
  public readonly sunDirection = new THREE.Vector3().copy(SUN_DIRECTION);
  public readonly skyIBL: SkyIBL;

  private readonly canvas: HTMLCanvasElement;
  private readonly skyDome: THREE.Mesh;
  public readonly skyUniforms: ReturnType<typeof createSkyDome>['uniforms'];
  private readonly waterMesh: THREE.Mesh;
  private readonly waterStandardMaterial: THREE.ShaderMaterial;
  private readonly waterLightweightMaterial: THREE.ShaderMaterial;
  private readonly waterStandardGeometry: THREE.BufferGeometry;
  private readonly waterLightweightGeometry: THREE.BufferGeometry;
  private readonly waterDepthTexture: THREE.DataTexture;
  public readonly waterUniforms: WaterUniforms;

  // Lazy half-res HDR EffectComposer for Cinematic preset only (Performance/Balanced/High have zero post pass)
  private composer: EffectComposer | null = null;
  private composerRT: THREE.WebGLRenderTarget | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private contextLost = false;
  private onContextRestoredCb: (() => void) | null = null;

  private readonly sunOffset = new THREE.Vector3();
  private rafId = 0;
  private paused = false;
  private activeLoopCount = 0;
  private onFrameCallback: ((dt: number, elapsed: number) => void) | null = null;
  private lastTime = 0;
  private elapsedTime = 0;
  private qualityPreset: GraphicsQuality = 'balanced';
  private baseFogDensity = FOG_DENSITY;
  private currentPixelRatio = 1;
  private fpsSampleFrames = 0;
  private fpsSampleTime = 0;
  private lowFpsTimer = 0;
  public lastRawDt = 0.016;
  private iblStateProvider: (() => { timeOfDay: number; stormBlend: number; flashIntensity: number }) | null = null;
  private iblForceNext = true;
  private chamberFogActive = false;
  private readonly chamberFogColor = new THREE.Color(0xcfe8f8);
  private chamberFogDensity = 0.0045;

  public setOpenWorldWaterVisible(visible: boolean): void {
    this.waterMesh.visible = visible;
  }

  public isChamberAtmosphereActive(): boolean {
    return this.chamberFogActive;
  }

  public setChamberAtmosphere(active: boolean, fogColorHex = 0xcfe8f8, fogDensity = 0.0045): void {
    this.chamberFogActive = active;
    this.waterMesh.visible = !active;
    if (active) {
      this.chamberFogColor.setHex(fogColorHex);
      this.chamberFogDensity = fogDensity;
      this.applyChamberAtmosphereIfActive();
    } else {
      this.fog.density = this.baseFogDensity;
      this.skyIBL.markDirty();
      this.iblForceNext = true;
    }
  }

  public applyChamberAtmosphereIfActive(): void {
    if (!this.chamberFogActive) return;
    this.fog.color.copy(this.chamberFogColor);
    this.fog.density = this.chamberFogDensity;
    (this.scene.background as THREE.Color).copy(this.chamberFogColor);
    ATMOSPHERE_GRADE_UNIFORMS.uLinearFogColor.value.copy(this.chamberFogColor);
  }

  public precompileScene(revealRoot?: THREE.Object3D): void {
    if (this.contextLost) return;
    const restored: Array<{ obj: THREE.Object3D; vis: boolean }> = [];
    if (revealRoot) {
      revealRoot.traverse((obj) => {
        if (!obj.visible) {
          restored.push({ obj, vis: false });
          obj.visible = true;
        }
      });
    }
    this.renderer.compile(this.scene, this.camera);
    for (let i = 0; i < restored.length; i++) {
      restored[i].obj.visible = restored[i].vis;
    }
    if (revealRoot) {
      this.renderFrame(true);
    }
  }

  constructor(canvas: HTMLCanvasElement, initialQuality: GraphicsQuality = loadSavedGraphicsQuality()) {
    this.canvas = canvas;
    this.qualityPreset = initialQuality;
    const isPerformanceInit = initialQuality === 'performance';

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isPerformanceInit,
      powerPreference: isPerformanceInit ? 'default' : 'high-performance',
      alpha: false,
    });

    this.currentPixelRatio = Math.min(window.devicePixelRatio || 1, getMaxPixelRatio(this.qualityPreset));
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.renderer.shadowMap.enabled = !isPerformanceInit;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Count every pass (shadow + main + post) accurately by resetting info once per frame
    this.renderer.info.autoReset = false;

    this.scene = new THREE.Scene();
    this.scene.background = FOG_COLOR.clone();
    this.baseFogDensity = isPerformanceInit ? FOG_DENSITY_PERFORMANCE : FOG_DENSITY;
    this.fog = new THREE.FogExp2(FOG_COLOR.getHex(), this.baseFogDensity);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(
      58,
      window.innerWidth / Math.max(window.innerHeight, 1),
      0.25,
      360
    );

    const isWideShadow = initialQuality === 'high' || initialQuality === 'cinematic';
    // Warm golden-hour directional sunlight with tight texel-snapped player-following shadow frustum
    this.sunLight = new THREE.DirectionalLight(0xffd79a, 2.5);
    this.sunLight.castShadow = !isPerformanceInit;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    const shadowExtent = isWideShadow ? 50 : 34;
    this.sunLight.shadow.camera.left = -shadowExtent;
    this.sunLight.shadow.camera.right = shadowExtent;
    this.sunLight.shadow.camera.top = shadowExtent;
    this.sunLight.shadow.camera.bottom = -shadowExtent;
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = isWideShadow ? 175 : 155;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.sunOffset.copy(SUN_DIRECTION).multiplyScalar(82);

    // Cool sky ambient + warm ochre bounce (scaled down via PMREM_HEMI_SCALE when SkyIBL is active)
    this.hemiLight = new THREE.HemisphereLight(0x8bc9ff, 0xd4a46e, isPerformanceInit ? 1.55 : 1.55 * PMREM_HEMI_SCALE);
    this.scene.add(this.hemiLight);

    // Subtle cool sky back/rim light so character & props pop cleanly against the horizon
    const rimLight = new THREE.DirectionalLight(0xb8dcff, 0.58);
    rimLight.position.set(-45, 28, 52);
    rimLight.updateMatrix();
    rimLight.matrixAutoUpdate = false;
    this.scene.add(rimLight);

    // Stylized gradient sky dome
    const sky = createSkyDome(SUN_DIRECTION);
    this.skyDome = sky.mesh;
    this.skyUniforms = sky.uniforms;
    this.scene.add(this.skyDome);

    // Live cubemap + PMREM sky IBL (disabled in Performance preset)
    this.skyIBL = new SkyIBL(this.renderer, this.skyDome, this.skyUniforms);

    // Stylized translucent water plane with coastal shoreline foam
    const water = createWaterPlane(SUN_DIRECTION, FOG_COLOR, this.baseFogDensity);
    this.waterMesh = water.mesh;
    this.waterUniforms = water.uniforms;
    this.waterStandardMaterial = water.standardMaterial;
    this.waterLightweightMaterial = water.lightweightMaterial;
    this.waterStandardGeometry = water.standardGeometry;
    this.waterLightweightGeometry = water.lightweightGeometry;
    this.waterDepthTexture = water.depthTexture;
    if (isPerformanceInit) {
      this.waterMesh.material = this.waterLightweightMaterial;
      this.waterMesh.geometry = this.waterLightweightGeometry;
    }
    this.waterMesh.receiveShadow = false;
    this.waterMesh.castShadow = false;
    this.waterMesh.position.y = 0;
    this.scene.add(this.waterMesh);

    if (initialQuality === 'cinematic') {
      this.ensureComposer();
    }

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
    window.addEventListener('resize', this.handleResize, { passive: true });
  }

  public setContextRestoredCallback(cb: () => void): void {
    this.onContextRestoredCb = cb;
  }

  public setIblStateProvider(
    provider: () => { timeOfDay: number; stormBlend: number; flashIntensity: number }
  ): void {
    this.iblStateProvider = provider;
  }

  public getQualityPreset(): GraphicsQuality {
    return this.qualityPreset;
  }

  public isPmremActive(): boolean {
    return this.qualityPreset !== 'performance';
  }

  public getBaseFogDensity(): number {
    return this.baseFogDensity;
  }

  private ensureComposer(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    if (this.composer && this.bloomPass && this.composerRT) {
      this.composer.setPixelRatio(this.currentPixelRatio);
      this.composer.setSize(w, h);
      this.bloomPass.resolution.set(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
      return;
    }

    const rtW = Math.max(1, Math.floor(w * this.currentPixelRatio));
    const rtH = Math.max(1, Math.floor(h * this.currentPixelRatio));
    this.composerRT = new THREE.WebGLRenderTarget(rtW, rtH, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });

    this.composer = new EffectComposer(this.renderer, this.composerRT);
    this.composer.setPixelRatio(this.currentPixelRatio);
    this.composer.setSize(w, h);

    const renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(renderPass);

    // Half-resolution HDR bloom strictly for emissives > 1.2 (sunlit snow & sandstone never bloom)
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
      BLOOM_STRENGTH,
      BLOOM_RADIUS,
      BLOOM_THRESHOLD
    );
    this.composer.addPass(this.bloomPass);

    const outputPass = new OutputPass();
    this.composer.addPass(outputPass);
  }

  private disposeComposer(): void {
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    if (this.composerRT) {
      this.composerRT.dispose();
      this.composerRT = null;
    }
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.qualityPreset = quality;
    const targetPr = Math.min(window.devicePixelRatio || 1, getMaxPixelRatio(quality));
    this.currentPixelRatio = targetPr;
    this.renderer.setPixelRatio(targetPr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    const prevShadowsOn = this.renderer.shadowMap.enabled;
    const prevShadowType = this.renderer.shadowMap.type;

    const isPerformance = quality === 'performance';
    const isWideShadow = quality === 'high' || quality === 'cinematic';
    const shadowsOn = !isPerformance;
    const nextShadowType = THREE.PCFShadowMap;
    const shadowExtent = isWideShadow ? 46 : 34;
    const shadowFar = isWideShadow ? 175 : 155;

    this.sunLight.castShadow = shadowsOn;
    this.renderer.shadowMap.enabled = shadowsOn;
    this.renderer.shadowMap.type = nextShadowType;

    this.sunLight.shadow.camera.left = -shadowExtent;
    this.sunLight.shadow.camera.right = shadowExtent;
    this.sunLight.shadow.camera.top = shadowExtent;
    this.sunLight.shadow.camera.bottom = -shadowExtent;
    this.sunLight.shadow.camera.far = shadowFar;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.waterMesh.material = isPerformance
      ? this.waterLightweightMaterial
      : this.waterStandardMaterial;
    this.waterMesh.geometry = isPerformance
      ? this.waterLightweightGeometry
      : this.waterStandardGeometry;
    this.waterMesh.receiveShadow = false;

    if (prevShadowsOn !== shadowsOn || (shadowsOn && prevShadowType !== nextShadowType)) {
      this.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        if (Array.isArray(mesh.material)) {
          for (let i = 0; i < mesh.material.length; i++) {
            mesh.material[i].needsUpdate = true;
          }
        } else {
          mesh.material.needsUpdate = true;
        }
      });
    }

    const fogDensity = isPerformance ? FOG_DENSITY_PERFORMANCE : FOG_DENSITY;
    this.baseFogDensity = fogDensity;
    this.fog.density = fogDensity;
    this.waterUniforms.uFogDensity.value = fogDensity;

    if (quality === 'cinematic') {
      this.ensureComposer();
    } else {
      this.disposeComposer();
    }

    if (isPerformance) {
      this.scene.environment = null;
    } else {
      this.skyIBL.markDirty();
      this.iblForceNext = true;
    }

    this.renderer.shadowMap.needsUpdate = true;
    this.lowFpsTimer = 0;
  }

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    this.cancelLoop();
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.waterDepthTexture.needsUpdate = true;
    this.skyIBL.restoreAfterContextLoss(this.renderer);
    this.iblForceNext = true;
    if (this.qualityPreset === 'cinematic') {
      this.bloomPass = null;
      this.composer = null;
      this.composerRT = null;
      this.ensureComposer();
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.onContextRestoredCb?.();
    if (!this.paused && this.onFrameCallback) {
      this.scheduleLoop();
    }
  };

  private readonly handleResize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.currentPixelRatio = Math.min(
      window.devicePixelRatio || 1,
      getMaxPixelRatio(this.qualityPreset),
      this.currentPixelRatio
    );
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(w, h, false);
    if (this.composer && this.bloomPass) {
      this.composer.setPixelRatio(this.currentPixelRatio);
      this.composer.setSize(w, h);
      this.bloomPass.resolution.set(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
    }
  };

  public followTarget(targetPos: THREE.Vector3): void {
    const texelStep = (this.sunLight.shadow.camera.right * 2) / 1024;
    const snapX = Math.round(targetPos.x / texelStep) * texelStep;
    const snapY = Math.round(targetPos.y / texelStep) * texelStep;
    const snapZ = Math.round(targetPos.z / texelStep) * texelStep;

    this.sunOffset.copy(this.sunDirection).multiplyScalar(82);
    this.sunLight.target.position.set(snapX, snapY, snapZ);
    this.sunLight.position.set(
      snapX + this.sunOffset.x,
      snapY + this.sunOffset.y,
      snapZ + this.sunOffset.z
    );
    this.waterUniforms.uSunDir.value.copy(this.sunDirection);

    this.skyDome.position.copy(this.camera.position);

    this.waterMesh.position.x = Math.floor(targetPos.x / 8) * 8;
    this.waterMesh.position.z = Math.floor(targetPos.z / 8) * 8;
  }

  public renderFrame(resetInfo = true): void {
    if (this.contextLost) return;

    if (this.iblStateProvider) {
      const s = this.iblStateProvider();
      this.skyIBL.updateIfNeeded(
        this.renderer,
        this.scene,
        s.timeOfDay,
        s.stormBlend,
        s.flashIntensity,
        this.qualityPreset !== 'performance',
        this.iblForceNext
      );
      this.iblForceNext = false;
    }

    if (resetInfo) {
      this.renderer.info.reset();
    }

    if (this.qualityPreset === 'cinematic' && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private readonly tick = (now: number): void => {
    this.activeLoopCount = 0;
    this.rafId = 0;
    if (this.paused || this.contextLost || !this.onFrameCallback) {
      this.lastTime = now;
      return;
    }

    this.scheduleLoop();

    const rawDt = (now - this.lastTime) * 0.001;
    this.lastTime = now;
    this.lastRawDt = rawDt;
    const dt = rawDt > 0.05 ? 0.05 : rawDt < 0.0001 ? 0.016 : rawDt;
    this.elapsedTime += dt;

    if (rawDt > 0 && rawDt < 0.25 && this.currentPixelRatio > 0.85) {
      this.fpsSampleFrames++;
      this.fpsSampleTime += rawDt;
      if (this.fpsSampleTime >= 0.5) {
        const avgFps = this.fpsSampleFrames / this.fpsSampleTime;
        this.fpsSampleFrames = 0;
        this.fpsSampleTime = 0;
        if (avgFps < 50) {
          this.lowFpsTimer += 0.5;
          if (this.lowFpsTimer >= 2.0) {
            this.lowFpsTimer = 0;
            this.currentPixelRatio = Math.max(0.85, Math.round((this.currentPixelRatio - 0.15) * 100) / 100);
            this.renderer.setPixelRatio(this.currentPixelRatio);
            this.renderer.setSize(window.innerWidth, window.innerHeight, false);
            if (this.composer && this.bloomPass) {
              this.composer.setPixelRatio(this.currentPixelRatio);
              this.composer.setSize(window.innerWidth, window.innerHeight);
              this.bloomPass.resolution.set(
                Math.max(1, Math.floor(window.innerWidth * 0.5)),
                Math.max(1, Math.floor(window.innerHeight * 0.5))
              );
            }
          }
        } else {
          this.lowFpsTimer = 0;
        }
      }
    }

    this.skyUniforms.uTime.value = this.elapsedTime;
    this.waterUniforms.uTime.value = this.elapsedTime;

    this.onFrameCallback(dt, this.elapsedTime);
    this.renderFrame(true);
  };

  private scheduleLoop(): void {
    if (this.rafId !== 0 || this.paused || this.contextLost || !this.onFrameCallback) return;
    this.activeLoopCount = 1;
    this.rafId = requestAnimationFrame(this.tick);
  }

  private cancelLoop(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.activeLoopCount = 0;
  }

  public start(onFrame: (dt: number, elapsed: number) => void): void {
    this.onFrameCallback = onFrame;
    this.paused = false;
    this.lastTime = performance.now();
    this.fpsSampleFrames = 0;
    this.fpsSampleTime = 0;
    this.lowFpsTimer = 0;
    this.scheduleLoop();
  }

  public pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.cancelLoop();
  }

  public resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.lastTime = performance.now();
    this.lastRawDt = 0.016;
    this.fpsSampleFrames = 0;
    this.fpsSampleTime = 0;
    this.lowFpsTimer = 0;
    if (!this.contextLost && this.onFrameCallback) {
      this.scheduleLoop();
    }
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public getActiveLoopCount(): number {
    return this.activeLoopCount;
  }

  public dispose(): void {
    this.paused = true;
    this.cancelLoop();
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    window.removeEventListener('resize', this.handleResize);
    this.disposeComposer();
    this.skyIBL.dispose();
    this.waterStandardMaterial.dispose();
    this.waterLightweightMaterial.dispose();
    this.waterStandardGeometry.dispose();
    this.waterLightweightGeometry.dispose();
    this.waterDepthTexture.dispose();
    this.renderer.dispose();
  }
}

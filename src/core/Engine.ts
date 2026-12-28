import * as THREE from 'three';
import { createSkyDome } from '../shaders/skyShader';
import { createWaterPlane, type WaterUniforms } from '../shaders/waterShader';

export const FOG_COLOR = new THREE.Color(0xf7dfba);
export const FOG_DENSITY = 0.0052;
export const FOG_DENSITY_PERFORMANCE = 0.0085;
export const SUN_DIRECTION = new THREE.Vector3(0.64, 0.42, -0.64).normalize();

const SETTINGS_STORAGE_KEY = 'windcrest_settings_v1';

export type GraphicsQuality = 'performance' | 'balanced' | 'high';

export function loadSavedGraphicsQuality(): GraphicsQuality {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { quality?: unknown };
      if (
        parsed.quality === 'performance' ||
        parsed.quality === 'balanced' ||
        parsed.quality === 'high'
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
  const isTouch =
    window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  if (quality === 'performance') return 0.95;
  if (quality === 'high') return 1.5; // Hard cap from RULES.md
  return isTouch ? 1.25 : 1.5;
}

export class Engine {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fog: THREE.FogExp2;
  public readonly sunDirection = new THREE.Vector3().copy(SUN_DIRECTION);

  private readonly skyDome: THREE.Mesh;
  public readonly skyUniforms: ReturnType<typeof createSkyDome>['uniforms'];
  private readonly waterMesh: THREE.Mesh;
  private readonly waterStandardMaterial: THREE.ShaderMaterial;
  private readonly waterLightweightMaterial: THREE.ShaderMaterial;
  private readonly waterStandardGeometry: THREE.BufferGeometry;
  private readonly waterLightweightGeometry: THREE.BufferGeometry;
  private readonly waterDepthTexture: THREE.DataTexture;
  public readonly waterUniforms: WaterUniforms;

  private readonly sunOffset = new THREE.Vector3();
  private rafId = 0;
  private lastTime = 0;
  private elapsedTime = 0;
  private qualityPreset: GraphicsQuality = 'balanced';
  private baseFogDensity = FOG_DENSITY;
  private currentPixelRatio = 1;
  private fpsSampleFrames = 0;
  private fpsSampleTime = 0;
  private lowFpsTimer = 0;
  public lastRawDt = 0.016;

  constructor(canvas: HTMLCanvasElement, initialQuality: GraphicsQuality = loadSavedGraphicsQuality()) {
    this.qualityPreset = initialQuality;
    const isPerformanceInit = initialQuality === 'performance';

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isPerformanceInit,
      powerPreference: isPerformanceInit ? 'default' : 'high-performance',
      alpha: false,
    });

    // Cap pixel ratio (0.95 Performance, 1.25 touch Balanced, 1.5 desktop/High)
    this.currentPixelRatio = Math.min(window.devicePixelRatio || 1, getMaxPixelRatio(this.qualityPreset));
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.shadowMap.enabled = !isPerformanceInit;
    // Smooth PCFShadowMap (1024x1024) on Balanced & High for crisp, block-free character shadows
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

    // Warm golden-hour directional sunlight with tight texel-snapped player-following shadow frustum
    this.sunLight = new THREE.DirectionalLight(0xffd79a, 2.5);
    this.sunLight.castShadow = !isPerformanceInit;
    const initShadowMapSize = 1024;
    this.sunLight.shadow.mapSize.set(initShadowMapSize, initShadowMapSize);
    const shadowExtent = initialQuality === 'high' ? 50 : 34;
    this.sunLight.shadow.camera.left = -shadowExtent;
    this.sunLight.shadow.camera.right = shadowExtent;
    this.sunLight.shadow.camera.top = shadowExtent;
    this.sunLight.shadow.camera.bottom = -shadowExtent;
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = initialQuality === 'high' ? 175 : 155;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.sunOffset.copy(SUN_DIRECTION).multiplyScalar(82);

    // Soft cool blue-tinted sky ambient + warm ochre bounce keeps shadows luminous, never black
    this.hemiLight = new THREE.HemisphereLight(0x8bc9ff, 0xd4a46e, 1.55);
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

    // Next-Gen stylized translucent water plane with coastal shoreline foam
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

    window.addEventListener('resize', this.handleResize, { passive: true });
  }

  public getBaseFogDensity(): number {
    return this.baseFogDensity;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.qualityPreset = quality;
    const targetPr = Math.min(window.devicePixelRatio || 1, getMaxPixelRatio(quality));
    this.currentPixelRatio = targetPr;
    this.renderer.setPixelRatio(targetPr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    const prevShadowsOn = this.renderer.shadowMap.enabled;
    const prevShadowType = this.renderer.shadowMap.type;
    const prevMapSize = this.sunLight.shadow.mapSize.x;

    const isPerformance = quality === 'performance';
    const shadowsOn = !isPerformance;
    const nextShadowType = THREE.PCFShadowMap;
    const nextMapSize = 1024;
    const shadowExtent = quality === 'high' ? 50 : 34;
    const shadowFar = quality === 'high' ? 175 : 155;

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

    if (prevMapSize !== nextMapSize) {
      this.sunLight.shadow.mapSize.set(nextMapSize, nextMapSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }

    // Swap water plane between lightweight Lambert sheet and painterly ripple shader
    this.waterMesh.material = isPerformance
      ? this.waterLightweightMaterial
      : this.waterStandardMaterial;
    this.waterMesh.geometry = isPerformance
      ? this.waterLightweightGeometry
      : this.waterStandardGeometry;
    this.waterMesh.receiveShadow = false;

    // Recompile scene materials only if shadow pipeline mode actually changed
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

    this.renderer.shadowMap.needsUpdate = true;
    this.lowFpsTimer = 0;
  }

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
  };

  /**
   * Keeps shadow frustum, sky dome, and water plane centered on the player
   * snapped to texel increments without any per-frame allocations.
   */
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

    // Snap water plane to 8-unit grid so waves remain world-locked
    this.waterMesh.position.x = Math.floor(targetPos.x / 8) * 8;
    this.waterMesh.position.z = Math.floor(targetPos.z / 8) * 8;
  }

  public start(onFrame: (dt: number, elapsed: number) => void): void {
    this.lastTime = performance.now();
    const tick = (now: number): void => {
      this.rafId = requestAnimationFrame(tick);
      const rawDt = (now - this.lastTime) * 0.001;
      this.lastTime = now;
      this.lastRawDt = rawDt;
      // Clamp dt to prevent physics tunneling on tab switch
      const dt = rawDt > 0.05 ? 0.05 : rawDt < 0.0001 ? 0.016 : rawDt;
      this.elapsedTime += dt;

      // Dynamic resolution guard: step pixelRatio down if rolling FPS < 50 for 2s (floor 0.85)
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
            }
          } else {
            this.lowFpsTimer = 0;
          }
        }
      }

      this.skyUniforms.uTime.value = this.elapsedTime;
      this.waterUniforms.uTime.value = this.elapsedTime;

      onFrame(dt, this.elapsedTime);
      this.renderer.info.reset();
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.waterStandardMaterial.dispose();
    this.waterLightweightMaterial.dispose();
    this.waterStandardGeometry.dispose();
    this.waterLightweightGeometry.dispose();
    this.waterDepthTexture.dispose();
    this.renderer.dispose();
  }
}

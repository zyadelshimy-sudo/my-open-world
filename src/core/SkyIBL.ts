import * as THREE from 'three';
import { type SkyUniforms } from '../shaders/skyShader';

/** Named PMREM Sky IBL constants */
export const SKY_IBL_CUBE_SIZE = 32;
export const SKY_IBL_TOD_THRESHOLD = 0.045;
export const SKY_IBL_STORM_THRESHOLD = 0.12;
export const SKY_IBL_FLASH_THRESHOLD = 0.2;
export const SKY_IBL_COOLDOWN_MS = 12000;
export const PMREM_HEMI_SCALE = 0.36;

/**
 * Renders the live dynamic sky dome into a 32px HalfFloat cubemap, filters it
 * with PMREMGenerator, and assigns it to `scene.environment`.
 * Non-forced refreshes are throttled (12s cooldown) and amortized across 7 frames
 * (1 cubemap face per frame + 1 PMREM filter pass) to eliminate Mali-G57 frame hitches.
 */
export class SkyIBL {
  private readonly iblScene: THREE.Scene;
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private cubeRT: THREE.WebGLCubeRenderTarget;
  private cubeCam: THREE.CubeCamera;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;

  private lastToD = -999;
  private lastStorm = -999;
  private lastFlash = -999;
  private lastUpdateMs = -SKY_IBL_COOLDOWN_MS;
  private dirty = true;
  // -1 = idle, 0..5 = rendering cubeCam face stage, 6 = PMREM filter commit
  private pendingStage = -1;
  private pendingToD = 0;
  private pendingStorm = 0;
  private pendingFlash = 0;
  private amortizedFrameSteps = 0;
  private syncBakes = 0;

  constructor(renderer: THREE.WebGLRenderer, sourceSkyMesh: THREE.Mesh, skyUniforms: SkyUniforms) {
    this.iblScene = new THREE.Scene();

    // Clone sky dome geometry/shader referencing live skyUniforms in place
    const srcMat = sourceSkyMesh.material as THREE.ShaderMaterial;
    this.skyMaterial = new THREE.ShaderMaterial({
      uniforms: skyUniforms as unknown as Record<string, THREE.IUniform>,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      toneMapped: false, // Keep linear HDR energy inside PMREM cubemap
      vertexShader: srcMat.vertexShader,
      fragmentShader: srcMat.fragmentShader
        .replace('#include <tonemapping_fragment>', '')
        .replace('#include <colorspace_fragment>', ''),
    });

    this.skyMesh = new THREE.Mesh(sourceSkyMesh.geometry, this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    this.iblScene.add(this.skyMesh);

    this.cubeRT = new THREE.WebGLCubeRenderTarget(SKY_IBL_CUBE_SIZE, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.cubeCam = new THREE.CubeCamera(1, 300, this.cubeRT);
    this.iblScene.add(this.cubeCam);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileCubemapShader();
  }

  public markDirty(): void {
    this.dirty = true;
  }

  public getStats(): {
    cubeSize: number;
    pendingStage: number;
    amortizedFrameSteps: number;
    syncBakes: number;
  } {
    return {
      cubeSize: SKY_IBL_CUBE_SIZE,
      pendingStage: this.pendingStage,
      amortizedFrameSteps: this.amortizedFrameSteps,
      syncBakes: this.syncBakes,
    };
  }

  /**
   * Call BEFORE `renderer.info.reset()` each frame so steady-state draw call counts
   * reflect only the actual gameplay frame.
   */
  public updateIfNeeded(
    renderer: THREE.WebGLRenderer,
    targetScene: THREE.Scene,
    timeOfDay: number,
    stormBlend: number,
    flashIntensity: number,
    enabled: boolean,
    force = false
  ): boolean {
    if (!enabled) {
      if (targetScene.environment !== null) {
        targetScene.environment = null;
      }
      this.pendingStage = -1;
      return false;
    }

    const nowMs = performance.now();

    // Synchronous bake strictly for initial boot / preset switch / context restore
    if (force || targetScene.environment === null) {
      const prevTarget = renderer.getRenderTarget();
      const prevActiveFace = renderer.getActiveCubeFace();
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = true;

      this.cubeCam.update(renderer, this.iblScene);
      const nextEnv = this.pmrem.fromCubemap(this.cubeRT.texture);

      renderer.setRenderTarget(prevTarget, prevActiveFace);
      renderer.autoClear = prevAutoClear;

      if (this.envRT) {
        this.envRT.dispose();
      }
      this.envRT = nextEnv;
      targetScene.environment = nextEnv.texture;

      this.lastToD = timeOfDay;
      this.lastStorm = stormBlend;
      this.lastFlash = flashIntensity;
      this.lastUpdateMs = nowMs;
      this.dirty = false;
      this.pendingStage = -1;
      this.syncBakes++;
      return true;
    }

    // Start an amortized 7-frame bake when threshold/dirty + cooldown elapsed
    if (this.pendingStage === -1) {
      const todDiff = Math.abs(timeOfDay - this.lastToD);
      const wrappedTodDiff = Math.min(todDiff, Math.abs(1 - todDiff));
      const changed =
        this.dirty ||
        wrappedTodDiff >= SKY_IBL_TOD_THRESHOLD ||
        Math.abs(stormBlend - this.lastStorm) >= SKY_IBL_STORM_THRESHOLD ||
        Math.abs(flashIntensity - this.lastFlash) >= SKY_IBL_FLASH_THRESHOLD;
      if (!changed || (!this.dirty && nowMs - this.lastUpdateMs < SKY_IBL_COOLDOWN_MS)) {
        return false;
      }
      this.pendingStage = 0;
      this.pendingToD = timeOfDay;
      this.pendingStorm = stormBlend;
      this.pendingFlash = flashIntensity;
      this.dirty = false;
    }

    const prevTarget = renderer.getRenderTarget();
    const prevActiveFace = renderer.getActiveCubeFace();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;

    if (this.pendingStage < 6) {
      const faceCam = this.cubeCam.children[this.pendingStage] as THREE.PerspectiveCamera;
      this.cubeCam.updateMatrixWorld(true);
      renderer.setRenderTarget(this.cubeRT, this.pendingStage);
      renderer.render(this.iblScene, faceCam);
      renderer.setRenderTarget(prevTarget, prevActiveFace);
      renderer.autoClear = prevAutoClear;
      this.pendingStage++;
      this.amortizedFrameSteps++;
      return true;
    }

    const nextEnv = this.pmrem.fromCubemap(this.cubeRT.texture);
    renderer.setRenderTarget(prevTarget, prevActiveFace);
    renderer.autoClear = prevAutoClear;

    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = nextEnv;
    targetScene.environment = nextEnv.texture;

    this.lastToD = this.pendingToD;
    this.lastStorm = this.pendingStorm;
    this.lastFlash = this.pendingFlash;
    this.lastUpdateMs = nowMs;
    this.pendingStage = -1;
    this.amortizedFrameSteps++;
    return true;
  }

  public restoreAfterContextLoss(renderer: THREE.WebGLRenderer): void {
    // Old GPU objects were already invalidated by the lost context; discard references cleanly
    this.envRT = null;
    this.cubeRT = new THREE.WebGLCubeRenderTarget(SKY_IBL_CUBE_SIZE, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.cubeCam.renderTarget = this.cubeRT;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileCubemapShader();
    this.dirty = true;
  }

  public dispose(): void {
    if (this.envRT) {
      this.envRT.dispose();
      this.envRT = null;
    }
    this.cubeRT.dispose();
    this.pmrem.dispose();
    this.skyMaterial.dispose();
  }
}

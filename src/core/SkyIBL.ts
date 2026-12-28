import * as THREE from 'three';
import { type SkyUniforms } from '../shaders/skyShader';

/** Named PMREM Sky IBL constants */
export const SKY_IBL_CUBE_SIZE = 64;
export const SKY_IBL_TOD_THRESHOLD = 0.018;
export const SKY_IBL_STORM_THRESHOLD = 0.10;
export const SKY_IBL_FLASH_THRESHOLD = 0.15;
export const PMREM_HEMI_SCALE = 0.36;

/**
 * Renders the live dynamic sky dome into a 64px HalfFloat cubemap, filters it
 * with PMREMGenerator, and assigns it to `scene.environment` only when sky state
 * changes noticeably (disposing old filtered targets cleanly).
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
  private dirty = true;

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
      return false;
    }

    const todDiff = Math.abs(timeOfDay - this.lastToD);
    const wrappedTodDiff = Math.min(todDiff, Math.abs(1 - todDiff));
    const shouldRegen =
      force ||
      this.dirty ||
      targetScene.environment === null ||
      wrappedTodDiff >= SKY_IBL_TOD_THRESHOLD ||
      Math.abs(stormBlend - this.lastStorm) >= SKY_IBL_STORM_THRESHOLD ||
      Math.abs(flashIntensity - this.lastFlash) >= SKY_IBL_FLASH_THRESHOLD;

    if (!shouldRegen) return false;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;

    this.cubeCam.update(renderer, this.iblScene);
    const nextEnv = this.pmrem.fromCubemap(this.cubeRT.texture);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;

    if (this.envRT) {
      this.envRT.dispose();
    }
    this.envRT = nextEnv;
    targetScene.environment = nextEnv.texture;

    this.lastToD = timeOfDay;
    this.lastStorm = stormBlend;
    this.lastFlash = flashIntensity;
    this.dirty = false;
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

import * as THREE from 'three';
import { freezeStaticObject } from '../core/GeometryMerge';
import { createSunShaftMaterial, type SunShaftUniforms } from '../shaders/sunShaftShader';
import {
  getTerrainHeight,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
} from './TerrainNoise';
import { WATCHTOWER_STAIR_ANGLE } from './Watchtower';
import { SKY_ISLANDS, SKY_SANCTUARY_INDEX } from './SkyIslands';

interface ShaftPlacement {
  x: number;
  y: number;
  z: number;
  radiusScale: number;
  length: number;
  tiltX: number;
  tiltZ: number;
}

const SHAFT_CULL_DIST_SQ = 135 * 135;

/**
 * Lightweight open-ended additive golden Sun Shaft cones angling softly near:
 * 1. Watchtower Archway (Emerald Coast)
 * 2. Ancient Sunstone Arch (Sunstone Canyon)
 * 3. Skybound Sanctuary Rotunda (Floating Sky Islands)
 *
 * Strictly 1 InstancedMesh draw call during daylight/golden hour when near a landmark,
 * 0 draw calls at night or when far away, zero PointLights, zero per-frame allocations.
 */
export class SunShafts {
  private readonly mesh: THREE.InstancedMesh;
  private readonly uniforms: SunShaftUniforms;
  private readonly placements: ShaftPlacement[];
  private readonly bakedMatrices: THREE.Matrix4[] = [];
  private readonly dayGold = new THREE.Color(0xfff0c4);
  private readonly goldenHourAmber = new THREE.Color(0xffc970);

  constructor(scene: THREE.Object3D) {
    const wtGroundY = getTerrainHeight(LANDMARK_X, LANDMARK_Z);
    const stairFwdX = Math.sin(WATCHTOWER_STAIR_ANGLE);
    const stairFwdZ = Math.cos(WATCHTOWER_STAIR_ANGLE);
    const sunGroundY = getTerrainHeight(SUNSTONE_X, SUNSTONE_Z);
    const sanctuary = SKY_ISLANDS[SKY_SANCTUARY_INDEX];

    // 6 graceful angled shafts across the 3 hero landmarks
    this.placements = [
      // Watchtower glowing front archway & plinth steps
      {
        x: LANDMARK_X + stairFwdX * 5.6 - 1.4,
        y: wtGroundY + 11.2,
        z: LANDMARK_Z + stairFwdZ * 5.6 - 1.2,
        radiusScale: 1.0,
        length: 22.0,
        tiltX: 0.24,
        tiltZ: -0.34,
      },
      {
        x: LANDMARK_X + stairFwdX * 3.8 + 1.8,
        y: wtGroundY + 12.6,
        z: LANDMARK_Z + stairFwdZ * 3.8 + 1.6,
        radiusScale: 0.82,
        length: 20.5,
        tiltX: 0.22,
        tiltZ: -0.32,
      },
      // Sunstone Canyon Ancient Sun Arch & Obelisk plaza
      {
        x: SUNSTONE_X - 1.0,
        y: sunGroundY + 13.5,
        z: SUNSTONE_Z + 0.8,
        radiusScale: 1.45,
        length: 28.0,
        tiltX: 0.26,
        tiltZ: -0.36,
      },
      {
        x: SUNSTONE_X + 3.4,
        y: sunGroundY + 12.2,
        z: SUNSTONE_Z - 2.2,
        radiusScale: 1.15,
        length: 25.0,
        tiltX: 0.24,
        tiltZ: -0.34,
      },
      // Skybound Sanctuary marble rotunda & crown halo
      {
        x: sanctuary.x - 1.2,
        y: sanctuary.topY + 14.0,
        z: sanctuary.z + 1.0,
        radiusScale: 1.55,
        length: 29.0,
        tiltX: 0.22,
        tiltZ: -0.33,
      },
      {
        x: sanctuary.x + 2.8,
        y: sanctuary.topY + 12.8,
        z: sanctuary.z - 2.4,
        radiusScale: 1.18,
        length: 26.0,
        tiltX: 0.20,
        tiltZ: -0.31,
      },
    ];

    // Open-ended tapered cone beam (narrower near sun, wider near ground)
    const coneGeom = new THREE.CylinderGeometry(1.15, 3.65, 1.0, 14, 1, true);
    const shader = createSunShaftMaterial();
    this.uniforms = shader.uniforms;

    this.mesh = new THREE.InstancedMesh(coneGeom, shader.material, this.placements.length);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 4;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < this.placements.length; i++) {
      const p = this.placements[i];
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(p.tiltX, 0, p.tiltZ);
      dummy.scale.set(p.radiusScale, p.length, p.radiusScale);
      dummy.updateMatrix();
      this.bakedMatrices.push(dummy.matrix.clone());
      this.mesh.setMatrixAt(i, dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    freezeStaticObject(this.mesh);
    scene.add(this.mesh);
  }

  /**
   * Updates sun shaft visibility, golden-hour warmth, and low atmospheric opacity (~0.12)
   * with zero per-frame allocations.
   */
  public update(
    focusPos: THREE.Vector3,
    elapsedTime: number,
    nightFactor: number,
    timeOfDay: number,
    stormActive: boolean
  ): void {
    // Fade smoothly to 0 at night or during the Storm Guardian tempest
    const dayFactor = stormActive ? 0 : Math.max(0, Math.min(1, 1 - nightFactor * 1.55));
    if (dayFactor <= 0.02) {
      this.mesh.visible = false;
      return;
    }

    // Distance-cull each landmark's shafts cleanly so distant landmarks draw zero triangles
    let visCount = 0;
    for (let i = 0; i < this.placements.length; i++) {
      const p = this.placements[i];
      const dx = focusPos.x - p.x;
      const dz = focusPos.z - p.z;
      if (dx * dx + dz * dz <= SHAFT_CULL_DIST_SQ) {
        this.mesh.setMatrixAt(visCount++, this.bakedMatrices[i]);
      }
    }

    this.mesh.count = visCount;
    this.mesh.visible = visCount > 0;
    if (visCount === 0) return;

    this.mesh.instanceMatrix.needsUpdate = true;
    this.uniforms.uTime.value = elapsedTime;

    // Emphasize golden hour (dawn ~0.24 & late afternoon ~0.64) while staying subtle (~0.12 max)
    const goldenWarmth = Math.max(
      0,
      1 - Math.min(Math.abs(timeOfDay - 0.64), Math.abs(timeOfDay - 0.26)) / 0.22
    );
    this.uniforms.uColor.value.copy(this.dayGold).lerp(this.goldenHourAmber, goldenWarmth);
    this.uniforms.uOpacity.value = dayFactor * (0.042 + goldenWarmth * 0.025);
  }
}

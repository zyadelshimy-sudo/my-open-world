import * as THREE from 'three';
import { WATER_LEVEL } from './TerrainNoise';

const RING_POOL_SIZE = 16;
const SPLASH_PARTICLES = 32;

interface RippleState {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  active: boolean;
}

/**
 * Pre-allocated object pool of 16 flat expanding water ring ripples
 * plus a single pooled splash particle burst for shallow-water wading and landings.
 * Zero per-frame allocations; depthWrite and castShadow disabled for locked 60 FPS.
 */
export class WaterEffects {
  private readonly ripples: RippleState[] = [];
  private nextRippleIdx = 0;

  private readonly splashPoints: THREE.Points;
  private readonly splashPos: Float32Array;
  private readonly splashVel: Float32Array;
  private readonly splashLife = new Float32Array(SPLASH_PARTICLES);
  private splashActive = false;

  constructor(scene: THREE.Object3D, particleTexture: THREE.Texture) {
    const ringGeom = new THREE.RingGeometry(0.32, 0.44, 18);
    ringGeom.rotateX(-Math.PI / 2);

    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xe6fbfa,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(ringGeom, mat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.visible = false;
      mesh.renderOrder = 3;
      scene.add(mesh);

      this.ripples.push({
        mesh,
        mat,
        age: 0,
        maxAge: 0.95,
        active: false,
      });
    }

    // Pooled splash droplet burst
    this.splashPos = new Float32Array(SPLASH_PARTICLES * 3);
    this.splashVel = new Float32Array(SPLASH_PARTICLES * 3);
    const splashGeom = new THREE.BufferGeometry();
    splashGeom.setAttribute('position', new THREE.BufferAttribute(this.splashPos, 3));
    const splashMat = new THREE.PointsMaterial({
      map: particleTexture,
      color: 0xe6fbff,
      size: 0.34,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.splashPoints = new THREE.Points(splashGeom, splashMat);
    this.splashPoints.visible = false;
    this.splashPoints.frustumCulled = false;
    this.splashPoints.renderOrder = 4;
    scene.add(this.splashPoints);
  }

  public spawnRipple(x: number, z: number, startScale = 0.7, maxAge = 0.95): void {
    const r = this.ripples[this.nextRippleIdx];
    this.nextRippleIdx = (this.nextRippleIdx + 1) % RING_POOL_SIZE;

    r.mesh.position.set(x, WATER_LEVEL + 0.025, z);
    r.mesh.scale.set(startScale, 1, startScale);
    r.mat.opacity = 0.52;
    r.mesh.visible = true;
    r.age = 0;
    r.maxAge = maxAge;
    r.active = true;
  }

  public spawnSplash(x: number, z: number, strength = 1.0): void {
    this.spawnRipple(x, z, 0.9, 1.15);
    const attr = this.splashPoints.geometry.attributes.position as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < SPLASH_PARTICLES; i++) {
      const idx = i * 3;
      const a = (i / SPLASH_PARTICLES) * Math.PI * 2 + Math.random() * 0.45;
      const spd = (1.1 + Math.random() * 2.2) * strength;
      arr[idx] = x + Math.cos(a) * 0.25;
      arr[idx + 1] = WATER_LEVEL + 0.12;
      arr[idx + 2] = z + Math.sin(a) * 0.25;
      this.splashVel[idx] = Math.cos(a) * spd;
      this.splashVel[idx + 1] = (2.1 + Math.random() * 2.5) * strength;
      this.splashVel[idx + 2] = Math.sin(a) * spd;
      this.splashLife[i] = 0.35 + Math.random() * 0.25;
    }
    attr.needsUpdate = true;
    this.splashPoints.visible = true;
    this.splashActive = true;
  }

  public update(dt: number): void {
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const r = this.ripples[i];
      if (!r.active) continue;
      r.age += dt;
      const t = r.age / r.maxAge;
      if (t >= 1) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const scale = 0.65 + t * 2.9;
      r.mesh.scale.set(scale, 1, scale);
      r.mat.opacity = (1 - t) * (1 - t) * 0.52;
    }

    if (this.splashActive) {
      let anyAlive = false;
      const attr = this.splashPoints.geometry.attributes.position as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      for (let i = 0; i < SPLASH_PARTICLES; i++) {
        if (this.splashLife[i] <= 0) continue;
        this.splashLife[i] -= dt;
        if (this.splashLife[i] <= 0) {
          arr[i * 3 + 1] = -999;
          continue;
        }
        anyAlive = true;
        const idx = i * 3;
        arr[idx] += this.splashVel[idx] * dt;
        arr[idx + 1] += this.splashVel[idx + 1] * dt;
        arr[idx + 2] += this.splashVel[idx + 2] * dt;
        this.splashVel[idx + 1] -= 9.5 * dt;
      }
      attr.needsUpdate = true;
      if (!anyAlive) {
        this.splashActive = false;
        this.splashPoints.visible = false;
      }
    }
  }
}

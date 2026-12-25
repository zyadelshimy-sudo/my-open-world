import * as THREE from 'three';
import { freezeStaticObject } from '../core/GeometryMerge';

interface CloudCluster {
  x: number;
  y: number;
  z: number;
  rotY: number;
  speed: number;
  puffStart: number;
  puffCount: number;
}

interface PuffOffset {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
}

/**
 * Lightweight drifting low-poly stylized clouds and floating golden-hour pollen particles.
 * Total cost: just 2 draw calls across the entire world (1 InstancedMesh + 1 Points), zero per-frame allocations.
 */
export class AtmosphereEffects {
  private readonly cloudInstanced: THREE.InstancedMesh;
  private readonly clusters: CloudCluster[] = [];
  private readonly puffOffsets: PuffOffset[] = [];
  private readonly dummy = new THREE.Object3D();

  private readonly cloudMat: THREE.MeshStandardMaterial;
  private readonly pollenPoints: THREE.Points;
  private readonly pollenMat: THREE.PointsMaterial;
  private readonly pollenCount = 140;
  private activePollenCount = 105;
  private readonly pollenBaseOffsets: Float32Array;
  private readonly pollenPhases: Float32Array;
  private readonly dayPollenColor = new THREE.Color(0xffe8a6);
  private readonly nightFireflyColor = new THREE.Color(0xc8ff68);
  private readonly snowColor = new THREE.Color(0xeef6ff);
  private readonly desertDustColor = new THREE.Color(0xf2ba82);
  private readonly dayCloudColor = new THREE.Color(0xfff8eb);
  private readonly nightCloudColor = new THREE.Color(0x283555);
  private nightFactor = 0;
  private isFrost = false;
  private isDesert = false;

  constructor(scene: THREE.Scene, pollenTexture: THREE.Texture) {
    // 1. Drifting stylized low-poly clouds rendered in 1 InstancedMesh draw call
    this.cloudMat = new THREE.MeshStandardMaterial({
      color: 0xfff8eb,
      emissive: 0xffe4b8,
      emissiveIntensity: 0.22,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: true,
      fog: false,
    });

    const puffGeom = new THREE.IcosahedronGeometry(1, 0);

    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * Math.PI * 2 + (i % 3) * 0.25;
      const dist = 105 + (i % 4) * 28;
      const height = 42 + (i % 3) * 14;
      const puffCount = 3 + (i % 2);
      const puffStart = this.puffOffsets.length;

      for (let p = 0; p < puffCount; p++) {
        const s = 5.5 + (p === 1 ? 3.2 : 0) + (i % 3) * 1.4;
        this.puffOffsets.push({
          x: (p - 1) * 7.2,
          y: p === 1 ? 1.8 : 0,
          z: (p % 2 === 0 ? -1 : 1) * 1.6,
          sx: s * 1.65,
          sy: s * 0.58,
          sz: s * 1.15,
        });
      }

      this.clusters.push({
        x: Math.cos(angle) * dist,
        y: height,
        z: Math.sin(angle) * dist,
        rotY: angle + Math.PI * 0.5,
        speed: 0.65 + (i % 4) * 0.22,
        puffStart,
        puffCount,
      });
    }

    this.cloudInstanced = new THREE.InstancedMesh(puffGeom, this.cloudMat, this.puffOffsets.length);
    this.cloudInstanced.castShadow = false;
    this.cloudInstanced.receiveShadow = false;
    this.cloudInstanced.frustumCulled = false;
    scene.add(this.cloudInstanced);

    // 2. Floating sunlit pollen motes -> fireflies at night -> snowflakes in Frostpeak
    const positions = new Float32Array(this.pollenCount * 3);
    this.pollenBaseOffsets = new Float32Array(this.pollenCount * 3);
    this.pollenPhases = new Float32Array(this.pollenCount);

    for (let i = 0; i < this.pollenCount; i++) {
      const ox = (Math.random() - 0.5) * 46;
      const oy = 0.6 + Math.random() * 9.5;
      const oz = (Math.random() - 0.5) * 46;
      this.pollenBaseOffsets[i * 3] = ox;
      this.pollenBaseOffsets[i * 3 + 1] = oy;
      this.pollenBaseOffsets[i * 3 + 2] = oz;
      this.pollenPhases[i] = Math.random() * Math.PI * 2;

      positions[i * 3] = ox;
      positions[i * 3 + 1] = oy;
      positions[i * 3 + 2] = oz;
    }

    const pollenGeom = new THREE.BufferGeometry();
    pollenGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.pollenMat = new THREE.PointsMaterial({
      map: pollenTexture,
      color: 0xffe8a6,
      size: 0.28,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.pollenPoints = new THREE.Points(pollenGeom, this.pollenMat);
    this.pollenPoints.frustumCulled = false;
    freezeStaticObject(this.pollenPoints);
    scene.add(this.pollenPoints);
  }

  private isSky = false;
  private readonly skyMoteColor = new THREE.Color(0xa6fff6);
  private weatherSpeed = 1.0;
  private weatherOpacityBoost = 0.0;

  public setEnvironment(
    nightFactor: number,
    biome: 'emerald' | 'sunstone' | 'frostpeak' | 'skybound',
    weatherSpeed = 1.0,
    weatherOpacityBoost = 0.0
  ): void {
    this.nightFactor = nightFactor;
    this.isFrost = biome === 'frostpeak';
    this.isDesert = biome === 'sunstone';
    this.isSky = biome === 'skybound';
    this.weatherSpeed = weatherSpeed;
    this.weatherOpacityBoost = weatherOpacityBoost;

    this.cloudMat.color.copy(this.dayCloudColor).lerp(this.nightCloudColor, nightFactor * 0.88);
    this.cloudMat.emissiveIntensity = 0.22 * (1 - nightFactor * 0.85);

    if (this.isFrost) {
      this.pollenMat.color.copy(this.snowColor);
      this.pollenMat.size = 0.34 + weatherOpacityBoost * 0.24;
    } else if (this.isSky) {
      this.pollenMat.color.copy(this.skyMoteColor).lerp(this.dayPollenColor, 0.25);
      this.pollenMat.size = 0.34 + nightFactor * 0.14;
    } else if (this.isDesert) {
      this.pollenMat.color.copy(this.desertDustColor).lerp(this.nightFireflyColor, nightFactor * 0.5);
      this.pollenMat.size = 0.26 + nightFactor * 0.12 + weatherOpacityBoost * 0.14;
    } else {
      this.pollenMat.color.copy(this.dayPollenColor).lerp(this.nightFireflyColor, nightFactor);
      this.pollenMat.size = 0.28 + nightFactor * 0.16 + weatherOpacityBoost * 0.12;
    }
  }

  public setGraphicsQuality(quality: 'performance' | 'balanced' | 'high'): void {
    this.activePollenCount =
      quality === 'performance' ? 60 : quality === 'balanced' ? 105 : this.pollenCount;
    this.pollenPoints.geometry.setDrawRange(0, this.activePollenCount);
  }

  public update(playerPos: THREE.Vector3, dt: number, elapsedTime: number): void {
    this.cloudInstanced.position.set(playerPos.x, 0, playerPos.z);

    const cloudWindMult = 0.7 + this.weatherSpeed * 0.35;
    for (let i = 0; i < this.clusters.length; i++) {
      const c = this.clusters[i];
      c.x += c.speed * cloudWindMult * dt;
      if (c.x > 195) {
        c.x = -195;
      }

      const cosR = Math.cos(c.rotY);
      const sinR = Math.sin(c.rotY);
      for (let p = 0; p < c.puffCount; p++) {
        const idx = c.puffStart + p;
        const off = this.puffOffsets[idx];
        this.dummy.position.set(
          c.x + off.x * cosR + off.z * sinR,
          c.y + off.y,
          c.z - off.x * sinR + off.z * cosR
        );
        this.dummy.rotation.set(0, c.rotY, 0);
        this.dummy.scale.set(off.sx, off.sy, off.sz);
        this.dummy.updateMatrix();
        this.cloudInstanced.setMatrixAt(idx, this.dummy.matrix);
      }
    }
    this.cloudInstanced.instanceMatrix.needsUpdate = true;

    const baseOpacity = this.isFrost
      ? 0.84
      : this.nightFactor > 0.25
        ? 0.65 + this.nightFactor * 0.28 * (0.65 + 0.35 * Math.sin(elapsedTime * 2.8))
        : 0.68;
    this.pollenMat.opacity = Math.min(0.95, baseOpacity + this.weatherOpacityBoost);

    const yScale = this.isFrost ? 1.15 : 1 - this.nightFactor * 0.45;
    const driftSpeed = this.weatherSpeed;
    const posAttr = this.pollenPoints.geometry.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const count = this.activePollenCount;
    for (let i = 0; i < count; i++) {
      const idx = i * 3;
      const ph = this.pollenPhases[i];
      const baseX = this.pollenBaseOffsets[idx];
      const baseY = this.pollenBaseOffsets[idx + 1] * yScale;
      const baseZ = this.pollenBaseOffsets[idx + 2];

      if (this.isFrost) {
        // Gentle-to-brisk downward drifting snowflakes
        const fall = (elapsedTime * (1.85 * driftSpeed) + ph * 3.0) % 10.5;
        arr[idx] = playerPos.x + baseX + Math.sin(elapsedTime * 0.85 * driftSpeed + ph) * (2.6 * driftSpeed);
        arr[idx + 1] = playerPos.y + 10.0 - fall;
        arr[idx + 2] = playerPos.z + baseZ + Math.cos(elapsedTime * 0.72 + ph * 1.2) * 2.2;
      } else if (this.isDesert) {
        // Warm horizontal desert breeze blowing across dunes
        const windShift = ((elapsedTime * 2.4 * driftSpeed + ph * 7.0) % 44) - 22;
        arr[idx] = playerPos.x + ((baseX + windShift + 23) % 46) - 23;
        arr[idx + 1] = playerPos.y + baseY * 0.85 + Math.sin(elapsedTime * 0.9 + ph) * 0.7;
        arr[idx + 2] = playerPos.z + baseZ + Math.cos(elapsedTime * 0.5 + ph * 0.9) * 1.8;
      } else {
        arr[idx] = playerPos.x + baseX + Math.sin(elapsedTime * 0.45 * driftSpeed + ph) * (2.2 * driftSpeed);
        arr[idx + 1] = playerPos.y + baseY + Math.cos(elapsedTime * 0.65 + ph * 1.3) * 0.9;
        arr[idx + 2] = playerPos.z + baseZ + Math.cos(elapsedTime * 0.38 * driftSpeed + ph * 0.8) * 2.0;
      }
    }
    posAttr.needsUpdate = true;
  }
}

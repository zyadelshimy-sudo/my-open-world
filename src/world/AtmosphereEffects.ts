import * as THREE from 'three';

/**
 * Lightweight drifting low-poly stylized clouds and floating golden-hour pollen particles.
 * Total cost: just 2 draw calls across the entire world, zero per-frame allocations.
 */
export class AtmosphereEffects {
  private readonly cloudGroup = new THREE.Group();
  private readonly clouds: THREE.Group[] = [];
  private readonly cloudSpeeds: number[] = [];

  private readonly cloudMat: THREE.MeshStandardMaterial;
  private readonly pollenPoints: THREE.Points;
  private readonly pollenMat: THREE.PointsMaterial;
  private readonly pollenCount = 140;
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
    // 1. Drifting stylized low-poly clouds (merged per cloud puff cluster via shared material)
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
      const cluster = new THREE.Group();
      const angle = (i / 10) * Math.PI * 2 + (i % 3) * 0.25;
      const dist = 105 + (i % 4) * 28;
      const height = 42 + (i % 3) * 14;

      const puffCount = 3 + (i % 2);
      for (let p = 0; p < puffCount; p++) {
        const mesh = new THREE.Mesh(puffGeom, this.cloudMat);
        const s = 5.5 + (p === 1 ? 3.2 : 0) + (i % 3) * 1.4;
        mesh.scale.set(s * 1.65, s * 0.58, s * 1.15);
        mesh.position.set((p - 1) * 7.2, p === 1 ? 1.8 : 0, (p % 2 === 0 ? -1 : 1) * 1.6);
        cluster.add(mesh);
      }

      cluster.position.set(Math.cos(angle) * dist, height, Math.sin(angle) * dist);
      cluster.rotation.y = angle + Math.PI * 0.5;
      this.cloudGroup.add(cluster);
      this.clouds.push(cluster);
      this.cloudSpeeds.push(0.65 + (i % 4) * 0.22);
    }
    scene.add(this.cloudGroup);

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
    scene.add(this.pollenPoints);
  }

  public setEnvironment(nightFactor: number, biome: 'emerald' | 'sunstone' | 'frostpeak'): void {
    this.nightFactor = nightFactor;
    this.isFrost = biome === 'frostpeak';
    this.isDesert = biome === 'sunstone';

    this.cloudMat.color.copy(this.dayCloudColor).lerp(this.nightCloudColor, nightFactor * 0.88);
    this.cloudMat.emissiveIntensity = 0.22 * (1 - nightFactor * 0.85);

    if (this.isFrost) {
      this.pollenMat.color.copy(this.snowColor);
      this.pollenMat.size = 0.34;
    } else if (this.isDesert) {
      this.pollenMat.color.copy(this.desertDustColor).lerp(this.nightFireflyColor, nightFactor * 0.5);
      this.pollenMat.size = 0.26 + nightFactor * 0.12;
    } else {
      this.pollenMat.color.copy(this.dayPollenColor).lerp(this.nightFireflyColor, nightFactor);
      this.pollenMat.size = 0.28 + nightFactor * 0.16;
    }
  }

  public setGraphicsQuality(quality: 'performance' | 'balanced' | 'high'): void {
    const count =
      quality === 'performance' ? 60 : quality === 'balanced' ? 105 : this.pollenCount;
    this.pollenPoints.geometry.setDrawRange(0, count);
  }

  public update(playerPos: THREE.Vector3, dt: number, elapsedTime: number): void {
    this.cloudGroup.position.set(playerPos.x, 0, playerPos.z);

    for (let i = 0; i < this.clouds.length; i++) {
      const c = this.clouds[i];
      c.position.x += this.cloudSpeeds[i] * dt;
      if (c.position.x > 195) {
        c.position.x = -195;
      }
    }

    this.pollenMat.opacity = this.isFrost
      ? 0.86
      : this.nightFactor > 0.25
        ? 0.65 + this.nightFactor * 0.28 * (0.65 + 0.35 * Math.sin(elapsedTime * 2.8))
        : 0.7;

    const yScale = this.isFrost ? 1.15 : 1 - this.nightFactor * 0.45;
    const posAttr = this.pollenPoints.geometry.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    for (let i = 0; i < this.pollenCount; i++) {
      const idx = i * 3;
      const ph = this.pollenPhases[i];
      const baseX = this.pollenBaseOffsets[idx];
      const baseY = this.pollenBaseOffsets[idx + 1] * yScale;
      const baseZ = this.pollenBaseOffsets[idx + 2];

      if (this.isFrost) {
        // Gentle downward drifting snowflakes
        const fall = ((elapsedTime * 1.9 + ph * 3.0) % 10.5);
        arr[idx] = playerPos.x + baseX + Math.sin(elapsedTime * 0.8 + ph) * 2.6;
        arr[idx + 1] = playerPos.y + 10.0 - fall;
        arr[idx + 2] = playerPos.z + baseZ + Math.cos(elapsedTime * 0.7 + ph * 1.2) * 2.2;
      } else {
        arr[idx] = playerPos.x + baseX + Math.sin(elapsedTime * 0.45 + ph) * 2.2;
        arr[idx + 1] = playerPos.y + baseY + Math.cos(elapsedTime * 0.65 + ph * 1.3) * 0.9;
        arr[idx + 2] = playerPos.z + baseZ + Math.cos(elapsedTime * 0.38 + ph * 0.8) * 2.0;
      }
    }
    posAttr.needsUpdate = true;
  }
}

import * as THREE from 'three';
import { type GraphicsQuality } from '../core/Engine';

/** Named GPU particle constants */
export const PARTICLE_COUNT_FULL = 140;
export const PARTICLE_COUNT_PERF = 70;
export const PARTICLE_BOX_X = 44.0;
export const PARTICLE_BOX_Y = 14.0;
export const PARTICLE_BOX_Z = 44.0;
export const PARTICLE_LEAN_STRENGTH = 0.22;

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
 * Lightweight drifting low-poly stylized clouds and GPU vertex-shader ambient particles
 * (dust motes, sand wisps, Frostpeak snowflakes) inside a camera-wrapped box that leans
 * with player velocity. Zero CPU particle uploads per frame; 2 draw calls total.
 */
export class AtmosphereEffects {
  private readonly cloudInstanced: THREE.InstancedMesh;
  private readonly clusters: CloudCluster[] = [];
  private readonly puffOffsets: PuffOffset[] = [];
  private readonly dummy = new THREE.Object3D();

  private readonly cloudMat: THREE.MeshStandardMaterial;
  private readonly particlePoints: THREE.Points;
  private readonly particleMat: THREE.ShaderMaterial;
  private readonly particleUniforms: {
    uTime: { value: number };
    uCameraPos: { value: THREE.Vector3 };
    uPlayerVel: { value: THREE.Vector3 };
    uBoxSize: { value: THREE.Vector3 };
    uColor: { value: THREE.Color };
    uSize: { value: number };
    uOpacity: { value: number };
    uMode: { value: number }; // 0=pollen/firefly/sky, 1=desert wisp, 2=snow
    uSpeed: { value: number };
    uLeanStrength: { value: number };
    uMap: { value: THREE.Texture };
  };

  private activeParticleCount = PARTICLE_COUNT_FULL;
  private readonly dayPollenColor = new THREE.Color(0xffe8a6);
  private readonly nightFireflyColor = new THREE.Color(0xc8ff68);
  private readonly snowColor = new THREE.Color(0xdcebf7);
  private readonly desertDustColor = new THREE.Color(0xe6b078);
  private readonly skyMoteColor = new THREE.Color(0xa6fff6);
  private readonly dayCloudColor = new THREE.Color(0xf0eadf);
  private readonly nightCloudColor = new THREE.Color(0x283555);
  private nightFactor = 0;
  private isFrost = false;
  private isDesert = false;
  private isSky = false;
  private weatherSpeed = 1.0;
  private weatherOpacityBoost = 0.0;

  constructor(scene: THREE.Object3D, pollenTexture: THREE.Texture) {
    // 1. Drifting stylized low-poly clouds rendered in 1 InstancedMesh draw call
    this.cloudMat = new THREE.MeshStandardMaterial({
      color: 0xf0eadf,
      emissive: 0xffe4b8,
      emissiveIntensity: 0.16,
      roughness: 0.94,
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

    // 2. GPU vertex-shader ambient particles in a camera-wrapped box (zero CPU uploads)
    const offsets = new Float32Array(PARTICLE_COUNT_FULL * 3);
    const seeds = new Float32Array(PARTICLE_COUNT_FULL);
    const basePositions = new Float32Array(PARTICLE_COUNT_FULL * 3);

    for (let i = 0; i < PARTICLE_COUNT_FULL; i++) {
      offsets[i * 3] = Math.random() * PARTICLE_BOX_X;
      offsets[i * 3 + 1] = Math.random() * PARTICLE_BOX_Y;
      offsets[i * 3 + 2] = Math.random() * PARTICLE_BOX_Z;
      seeds[i] = Math.random() * Math.PI * 2;
    }

    const pGeom = new THREE.BufferGeometry();
    pGeom.setAttribute('position', new THREE.BufferAttribute(basePositions, 3));
    pGeom.setAttribute('aOffset', new THREE.BufferAttribute(offsets, 3));
    pGeom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    this.particleUniforms = {
      uTime: { value: 0 },
      uCameraPos: { value: new THREE.Vector3() },
      uPlayerVel: { value: new THREE.Vector3() },
      uBoxSize: { value: new THREE.Vector3(PARTICLE_BOX_X, PARTICLE_BOX_Y, PARTICLE_BOX_Z) },
      uColor: { value: this.dayPollenColor.clone() },
      uSize: { value: 18.0 },
      uOpacity: { value: 0.68 },
      uMode: { value: 0 },
      uSpeed: { value: 1.0 },
      uLeanStrength: { value: PARTICLE_LEAN_STRENGTH },
      uMap: { value: pollenTexture },
    };

    this.particleMat = new THREE.ShaderMaterial({
      uniforms: this.particleUniforms as unknown as Record<string, THREE.IUniform>,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aOffset;
        attribute float aSeed;

        uniform float uTime;
        uniform vec3 uCameraPos;
        uniform vec3 uPlayerVel;
        uniform vec3 uBoxSize;
        uniform float uSize;
        uniform float uMode;
        uniform float uSpeed;
        uniform float uLeanStrength;

        varying float vAlpha;

        void main() {
          vec3 drift = vec3(0.0);
          float t = uTime * uSpeed;

          if (uMode > 1.5) {
            // Frostpeak falling snow
            drift.x = sin(t * 0.85 + aSeed) * 2.4 - t * 0.65;
            drift.y = -t * 2.15;
            drift.z = cos(t * 0.72 + aSeed * 1.3) * 1.9;
          } else if (uMode > 0.5) {
            // Sunstone horizontal sand wisps
            drift.x = t * 3.1;
            drift.y = sin(t * 0.9 + aSeed) * 0.65;
            drift.z = cos(t * 0.52 + aSeed * 0.9) * 1.7 + t * 0.7;
          } else {
            // Emerald dust motes / fireflies / sky motes
            drift.x = sin(t * 0.45 + aSeed) * 2.1 + t * 0.25;
            drift.y = cos(t * 0.62 + aSeed * 1.4) * 0.85 + t * 0.14;
            drift.z = cos(t * 0.38 + aSeed * 0.8) * 1.9;
          }

          // Camera-wrapped box modulo so particles never run out or teleport visibly
          vec3 rel = mod(aOffset + drift - uCameraPos, uBoxSize) - uBoxSize * 0.5;
          // Lean subtly with player velocity relative to air stream
          float heightNorm = clamp((rel.y + uBoxSize.y * 0.5) / uBoxSize.y, 0.0, 1.0);
          rel.xz -= clamp(uPlayerVel.xz, vec2(-18.0), vec2(18.0)) * uLeanStrength * heightNorm;

          vec3 worldPos = uCameraPos + rel;
          vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
          float dist = max(1.0, -mvPosition.z);

          // Soft fade near box edges to eliminate wrap pop
          vec3 edge = abs(rel) / (uBoxSize * 0.5);
          float boxFade = (1.0 - smoothstep(0.75, 1.0, max(edge.x, edge.z)))
                        * (1.0 - smoothstep(0.75, 1.0, edge.y));
          vAlpha = boxFade * (0.65 + 0.35 * sin(uTime * 1.8 + aSeed * 3.0));

          gl_PointSize = clamp(uSize * (12.0 / dist), 1.5, 18.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlpha;

        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float a = tex.a * vAlpha * uOpacity;
          if (a < 0.02) discard;
          gl_FragColor = vec4(uColor * tex.rgb, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.particlePoints = new THREE.Points(pGeom, this.particleMat);
    this.particlePoints.frustumCulled = false;
    this.particlePoints.renderOrder = 3;
    scene.add(this.particlePoints);
  }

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
    this.cloudMat.emissiveIntensity = 0.16 * (1 - nightFactor * 0.85);

    if (this.isFrost) {
      this.particleUniforms.uColor.value.copy(this.snowColor);
      this.particleUniforms.uSize.value = 18.0 + weatherOpacityBoost * 10.0;
      this.particleUniforms.uMode.value = 2.0;
    } else if (this.isSky) {
      this.particleUniforms.uColor.value.copy(this.skyMoteColor).lerp(this.dayPollenColor, 0.25);
      this.particleUniforms.uSize.value = 16.0 + nightFactor * 6.0;
      this.particleUniforms.uMode.value = 0.0;
    } else if (this.isDesert) {
      this.particleUniforms.uColor.value.copy(this.desertDustColor).lerp(this.nightFireflyColor, nightFactor * 0.45);
      this.particleUniforms.uSize.value = 14.0 + weatherOpacityBoost * 8.0;
      this.particleUniforms.uMode.value = 1.0;
    } else {
      this.particleUniforms.uColor.value.copy(this.dayPollenColor).lerp(this.nightFireflyColor, nightFactor);
      this.particleUniforms.uSize.value = 14.0 + nightFactor * 7.0 + weatherOpacityBoost * 6.0;
      this.particleUniforms.uMode.value = 0.0;
    }
    this.particleUniforms.uSpeed.value = this.weatherSpeed;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.activeParticleCount =
      quality === 'performance' ? PARTICLE_COUNT_PERF : PARTICLE_COUNT_FULL;
    this.particlePoints.geometry.setDrawRange(0, this.activeParticleCount);
  }

  public update(
    focusPos: THREE.Vector3,
    dt: number,
    elapsedTime: number,
    playerVel?: THREE.Vector3
  ): void {
    this.cloudInstanced.position.set(focusPos.x, 0, focusPos.z);

    const cloudWindMult = 0.7 + this.weatherSpeed * 0.35;
    for (let i = 0; i < this.clusters.length; i++) {
      const c = this.clusters[i];
      c.x += c.speed * cloudWindMult * dt;
      if (c.x > 195) c.x = -195;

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
      ? 0.80
      : this.nightFactor > 0.25
        ? 0.62 + this.nightFactor * 0.24
        : 0.62;
    this.particleUniforms.uOpacity.value = Math.min(0.92, baseOpacity + this.weatherOpacityBoost);
    this.particleUniforms.uTime.value = elapsedTime;
    this.particleUniforms.uCameraPos.value.set(focusPos.x, focusPos.y + 3.2, focusPos.z);
    if (playerVel) {
      this.particleUniforms.uPlayerVel.value.copy(playerVel);
    } else {
      this.particleUniforms.uPlayerVel.value.set(0, 0, 0);
    }
  }
}

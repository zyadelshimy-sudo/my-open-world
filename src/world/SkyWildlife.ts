import * as THREE from 'three';
import {
  FROSTPEAK_X,
  FROSTPEAK_Z,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
} from './TerrainNoise';

interface BirdOrbit {
  centerX: number;
  centerZ: number;
  baseY: number;
  radiusX: number;
  radiusZ: number;
  angle: number;
  angularSpeed: number; // positive = CCW, negative = CW
  bobAmp: number;
  bobSpeed: number;
  scale: number;
  phase: number;
}

const BIRD_COUNT = 18;

/**
 * Builds a sleek stylized low-poly soaring bird geometry (~12 triangles)
 * with wings extending along ±X so the vertex shader animates smooth arched wing-flaps.
 */
function createBirdGeometry(): THREE.BufferGeometry {
  // Coordinates: +Z forward (beak), -Z tail, ±X wingtips, +Y dorsal
  const positions = new Float32Array([
    // Fuselage top-left & top-right (2 tris)
    0.0, 0.04, 0.56,   -0.14, 0.02, 0.02,   0.0, 0.07, -0.18,
    0.0, 0.04, 0.56,    0.0, 0.07, -0.18,   0.14, 0.02, 0.02,
    // Tail fan (2 tris)
    0.0, 0.05, -0.14,  -0.22, 0.02, -0.52,  0.0, 0.02, -0.44,
    0.0, 0.05, -0.14,   0.0, 0.02, -0.44,   0.22, 0.02, -0.52,
    // Left inner wing (2 tris)
    -0.11, 0.03, 0.16, -0.62, 0.05, 0.06,  -0.58, 0.02, -0.22,
    -0.11, 0.03, 0.16, -0.58, 0.02, -0.22, -0.11, 0.03, -0.18,
    // Left outer wingtip (1 tri, swept gracefully back)
    -0.62, 0.05, 0.06, -1.24, 0.01, -0.18, -0.58, 0.02, -0.22,
    // Right inner wing (2 tris)
    0.11, 0.03, 0.16,   0.58, 0.02, -0.22,  0.62, 0.05, 0.06,
    0.11, 0.03, 0.16,   0.11, 0.03, -0.18,  0.58, 0.02, -0.22,
    // Right outer wingtip (1 tri)
    0.62, 0.05, 0.06,   0.58, 0.02, -0.22,  1.24, 0.01, -0.18,
  ]);

  // Vertex shading hint: 0 = dark wingtip/tail, 1 = bright body/wing
  const shade = new Float32Array(positions.length / 3);
  for (let i = 0; i < shade.length; i++) {
    const x = Math.abs(positions[i * 3]);
    const z = positions[i * 3 + 2];
    shade[i] = x > 0.95 || z < -0.45 ? 0.62 : 1.0;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Instanced flock of stylized seabirds & alpine hawks circling high above the Watchtower,
 * Emerald Coast, Sunstone Canyon, and Frostpeak Summit.
 * Total cost: 1 draw call via `InstancedMesh` with GPU vertex-shader wing-flap motion
 * and zero per-frame heap allocations.
 */
export class SkyWildlife {
  private readonly mesh: THREE.InstancedMesh;
  private readonly birds: BirdOrbit[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly uniforms: {
    uTime: { value: number };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
    uNightFactor: { value: number };
  };

  constructor(scene: THREE.Object3D, fogColor: THREE.Color, fogDensity: number) {
    const geom = createBirdGeometry();

    const phases = new Float32Array(BIRD_COUNT);
    const flapSpeeds = new Float32Array(BIRD_COUNT);

    // 1. 8 Coastal Seabirds circling high over the Watchtower & Emerald Coast bay
    const gullColors = [0xfcfaf2, 0xf2f4f7, 0xebe6dc];
    for (let i = 0; i < 8; i++) {
      const nearTower = i < 5;
      const cx = nearTower ? LANDMARK_X + (i % 2 === 0 ? -6 : 10) : -28 + i * 11;
      const cz = nearTower ? LANDMARK_Z + (i % 3) * 8 - 8 : -16 + (i % 3) * 26;
      const dir = i % 2 === 0 ? 1 : -1;
      this.birds.push({
        centerX: cx,
        centerZ: cz,
        baseY: nearTower ? 28 + (i % 4) * 4.5 : 22 + (i % 3) * 5.0,
        radiusX: 18 + (i % 4) * 6.5,
        radiusZ: 15 + ((i + 1) % 4) * 6.0,
        angle: (i / 8) * Math.PI * 2,
        angularSpeed: dir * (0.18 + (i % 3) * 0.045),
        bobAmp: 1.1 + (i % 3) * 0.45,
        bobSpeed: 0.7 + (i % 3) * 0.2,
        scale: 0.92 + (i % 3) * 0.14,
        phase: i * 1.73,
      });
      phases[i] = i * 1.73;
      flapSpeeds[i] = 5.4 + (i % 3) * 0.65;
    }

    // 2. 4 Canyon Hawks soaring over Sunstone Canyon
    for (let i = 0; i < 4; i++) {
      const idx = 8 + i;
      const dir = i % 2 === 0 ? 1 : -1;
      this.birds.push({
        centerX: SUNSTONE_X + (i - 1.5) * 18,
        centerZ: SUNSTONE_Z + (i % 2 === 0 ? -12 : 14),
        baseY: 32 + i * 4.2,
        radiusX: 24 + i * 5.5,
        radiusZ: 20 + ((i + 2) % 3) * 6.5,
        angle: i * 1.55,
        angularSpeed: dir * (0.14 + (i % 2) * 0.035),
        bobAmp: 1.4,
        bobSpeed: 0.55,
        scale: 1.25 + (i % 2) * 0.18,
        phase: idx * 2.11,
      });
      phases[idx] = idx * 2.11;
      flapSpeeds[idx] = 4.2 + (i % 2) * 0.45;
    }

    // 3. 6 Alpine Hawks circling high around Frostpeak Summit
    for (let i = 0; i < 6; i++) {
      const idx = 12 + i;
      const dir = i % 2 === 0 ? -1 : 1;
      this.birds.push({
        centerX: FROSTPEAK_X + ((i % 3) - 1) * 18,
        centerZ: FROSTPEAK_Z + (i < 3 ? -10 : 16),
        baseY: 44 + (i % 3) * 5.2,
        radiusX: 22 + (i % 3) * 7.5,
        radiusZ: 24 + ((i + 1) % 3) * 6.0,
        angle: (i / 6) * Math.PI * 2,
        angularSpeed: dir * (0.15 + (i % 3) * 0.032),
        bobAmp: 1.6,
        bobSpeed: 0.62,
        scale: 1.32 + (i % 3) * 0.14,
        phase: idx * 1.94,
      });
      phases[idx] = idx * 1.94;
      flapSpeeds[idx] = 4.0 + (i % 3) * 0.35;
    }

    geom.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    geom.setAttribute('aFlapSpeed', new THREE.InstancedBufferAttribute(flapSpeeds, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uFogColor: { value: fogColor.clone() },
      uFogDensity: { value: fogDensity },
      uNightFactor: { value: 0 },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms as unknown as Record<string, THREE.IUniform>,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float aShade;
        attribute float aPhase;
        attribute float aFlapSpeed;

        uniform float uTime;

        varying vec3 vColor;
        varying float vShade;
        varying float vFogDepth;

        void main() {
          #ifdef USE_INSTANCING_COLOR
            vColor = instanceColor;
          #else
            vColor = vec3(0.96, 0.95, 0.92);
          #endif
          vShade = aShade;

          vec3 pos = position;
          // Alternating graceful flap bursts & thermal soaring glides
          float cycle = sin(uTime * 0.42 + aPhase) * 0.5 + 0.5;
          float flapEnvelope = smoothstep(0.28, 0.72, cycle);
          float beat = sin(uTime * aFlapSpeed + aPhase * 2.7);
          float wingSpan = abs(pos.x);
          // Arch wing smoothly during wingbeat, slight dihedral glide when soaring
          pos.y += wingSpan * wingSpan * (beat * 0.34 * flapEnvelope + 0.07 * (1.0 - flapEnvelope));

          vec4 worldPos = modelMatrix * instanceMatrix * vec4(pos, 1.0);
          vec4 mvPosition = viewMatrix * worldPos;
          vFogDepth = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uNightFactor;

        varying vec3 vColor;
        varying float vShade;
        varying float vFogDepth;

        void main() {
          vec3 dayCol = vColor * vShade;
          vec3 nightCol = mix(dayCol * 0.52, vec3(0.56, 0.70, 0.92) * vShade, 0.45);
          vec3 col = mix(dayCol, nightCol, uNightFactor * 0.8);

          // Slightly softer atmospheric distance fog so high-flying silhouettes stay crisp
          float effDensity = uFogDensity * 0.72;
          float fogFactor = 1.0 - exp(-effDensity * effDensity * vFogDepth * vFogDepth);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 0.92));

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.mesh = new THREE.InstancedMesh(geom, mat, BIRD_COUNT);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;

    const col = new THREE.Color();
    for (let i = 0; i < BIRD_COUNT; i++) {
      if (i < 8) {
        col.setHex(gullColors[i % gullColors.length]);
      } else if (i < 12) {
        col.setHex(i % 2 === 0 ? 0xd9a870 : 0xb87e4c); // Sunstone canyon hawks
      } else {
        col.setHex(i % 2 === 0 ? 0xdbe7f2 : 0x8ea4bc); // Frostpeak alpine hawks
      }
      this.mesh.setColorAt(i, col);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    scene.add(this.mesh);
    this.update(0.016, 0, fogColor, fogDensity, 0);
  }

  public update(
    dt: number,
    elapsedTime: number,
    fogColor: THREE.Color,
    fogDensity: number,
    nightFactor: number
  ): void {
    this.uniforms.uTime.value = elapsedTime;
    this.uniforms.uFogColor.value.copy(fogColor);
    this.uniforms.uFogDensity.value = fogDensity;
    this.uniforms.uNightFactor.value = nightFactor;

    for (let i = 0; i < this.birds.length; i++) {
      const b = this.birds[i];
      b.angle += b.angularSpeed * dt;

      const cosA = Math.cos(b.angle);
      const sinA = Math.sin(b.angle);
      const x = b.centerX + cosA * b.radiusX;
      const z = b.centerZ + sinA * b.radiusZ;
      const y = b.baseY + Math.sin(elapsedTime * b.bobSpeed + b.phase) * b.bobAmp;

      // Tangent direction for smooth forward heading
      const vx = -sinA * b.radiusX * b.angularSpeed;
      const vz = cosA * b.radiusZ * b.angularSpeed;
      const headingYaw = Math.atan2(vx, vz);
      const bankRoll = b.angularSpeed > 0 ? -0.24 : 0.24;
      const climbPitch = -Math.cos(elapsedTime * b.bobSpeed + b.phase) * 0.08;

      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(climbPitch, headingYaw, bankRoll, 'YXZ');
      this.dummy.scale.setScalar(b.scale);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

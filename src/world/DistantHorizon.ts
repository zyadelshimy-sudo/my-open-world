import * as THREE from 'three';

/** Named 3rd depth-layer silhouette ring constants */
export const HORIZON_INNER_RADIUS = 215;
export const HORIZON_OUTER_RADIUS = 295;
const HORIZON_SEGMENTS = 48;

/**
 * 3rd depth layer: distant hazy mountain/island silhouettes encircling the horizon
 * in exactly 1 static merged draw call (hidden in Performance preset).
 */
export class DistantHorizon {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly uniforms: {
    uHorizonColor: { value: THREE.Color };
    uMidSkyColor: { value: THREE.Color };
    uNightFactor: { value: number };
  };

  constructor(scene: THREE.Object3D, fogColor: THREE.Color) {
    this.uniforms = {
      uHorizonColor: { value: fogColor.clone() },
      uMidSkyColor: { value: new THREE.Color(0x6db9eb) },
      uNightFactor: { value: 0 },
    };

    const positions: number[] = [];
    const heights: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= HORIZON_SEGMENTS; i++) {
      const a = (i / HORIZON_SEGMENTS) * Math.PI * 2;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      const waveA = Math.sin(a * 5.0 + 0.6) * 0.5 + 0.5;
      const waveB = Math.cos(a * 11.0 - 1.2) * 0.5 + 0.5;
      const waveC = Math.sin(a * 19.0 + 2.1) * 0.5 + 0.5;

      // Natural uneven distant peaks & archipelagos around the perimeter
      const radius = HORIZON_INNER_RADIUS + (HORIZON_OUTER_RADIUS - HORIZON_INNER_RADIUS) * (0.25 + 0.75 * waveA);
      const peakH = 14 + waveA * 28 + waveB * 18 + waveC * 8;

      // Base ring vertex (submerged well below sea level)
      positions.push(cosA * radius, -16, sinA * radius);
      heights.push(0);

      // Ridge crest vertex
      positions.push(cosA * (radius + 6), peakH, sinA * (radius + 6));
      heights.push(1);
    }

    for (let i = 0; i < HORIZON_SEGMENTS; i++) {
      const v0 = i * 2;
      const v1 = v0 + 1;
      const v2 = v0 + 2;
      const v3 = v0 + 3;
      indices.push(v0, v2, v1, v1, v2, v3);
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.geometry.setAttribute('aCrest', new THREE.Float32BufferAttribute(heights, 1));
    this.geometry.setIndex(indices);
    this.geometry.computeVertexNormals();

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms as unknown as Record<string, THREE.IUniform>,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      transparent: true,
      vertexShader: /* glsl */ `
        attribute float aCrest;
        varying float vCrest;
        void main() {
          vCrest = aCrest;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uHorizonColor;
        uniform vec3 uMidSkyColor;
        uniform float uNightFactor;
        varying float vCrest;
        void main() {
          vec3 ridgeCol = mix(uHorizonColor, uMidSkyColor, mix(0.28, 0.42, uNightFactor));
          ridgeCol = mix(ridgeCol, ridgeCol * 0.72, 0.25 + 0.15 * vCrest);
          vec3 col = mix(uHorizonColor, ridgeCol, smoothstep(0.0, 0.92, vCrest));
          float alpha = smoothstep(0.05, 0.45, vCrest) * 0.62;
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'DistantHorizon';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -8;
    scene.add(this.mesh);
  }

  public sync(cameraPos: THREE.Vector3, horizonColor: THREE.Color, midSkyColor: THREE.Color, nightFactor: number): void {
    this.mesh.position.set(cameraPos.x, 0, cameraPos.z);
    this.uniforms.uHorizonColor.value.copy(horizonColor);
    this.uniforms.uMidSkyColor.value.copy(midSkyColor);
    this.uniforms.uNightFactor.value = nightFactor;
  }

  public setVisible(visible: boolean): void {
    this.mesh.visible = visible;
  }

  public dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}

import * as THREE from 'three';

/**
 * Stylized translucent water plane inspired by Breath of the Wild / Wind Waker:
 * Gentle animated ripples, turquoise-to-cerulean depth tint, sun sparkle, and horizon fog.
 */
export function createWaterPlane(
  sunDirection: THREE.Vector3,
  fogColor: THREE.Color,
  fogDensity: number
): {
  mesh: THREE.Mesh;
  uniforms: {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
  };
  standardMaterial: THREE.ShaderMaterial;
  lightweightMaterial: THREE.MeshLambertMaterial;
  standardGeometry: THREE.BufferGeometry;
  lightweightGeometry: THREE.BufferGeometry;
} {
  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: sunDirection.clone().normalize() },
    uFogColor: { value: fogColor.clone() },
    uFogDensity: { value: fogDensity },
  };

  // Single large water sheet that follows the player snapped to 8-unit steps
  const standardGeometry = new THREE.PlaneGeometry(360, 360, 24, 24);
  standardGeometry.rotateX(-Math.PI / 2);

  // Ultra-lightweight 2-triangle sheet for Performance mode
  const lightweightGeometry = new THREE.PlaneGeometry(360, 360, 1, 1);
  lightweightGeometry.rotateX(-Math.PI / 2);

  // Stylized painterly water without heavy per-pixel specular/Fresnel reflections
  const standardMaterial = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying float vFogDepth;
      varying float vWave;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        float w1 = sin(worldPos.x * 0.22 + uTime * 1.4) * cos(worldPos.z * 0.19 + uTime * 1.1);
        float wave = w1 * 0.10;
        worldPos.y += wave;

        vWorldPos = worldPos.xyz;
        vWave = wave;

        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec3 vWorldPos;
      varying float vFogDepth;
      varying float vWave;

      void main() {
        vec2 p = vWorldPos.xz;

        // Lightweight two-layer painterly ripples
        float r1 = sin(p.x * 0.26 + p.y * 0.17 + uTime * 1.1);
        float r2 = sin(p.x * -0.18 + p.y * 0.29 - uTime * 0.88);
        float ripple = (r1 + r2) * 0.5;

        vec3 deepColor    = vec3(0.16, 0.52, 0.66);
        vec3 shallowColor = vec3(0.28, 0.72, 0.78);
        vec3 foamColor    = vec3(0.94, 0.98, 0.96);

        vec3 col = mix(deepColor, shallowColor, smoothstep(-0.55, 0.55, ripple + vWave * 2.2));

        // Subtle sunlit wave crests
        float crest = smoothstep(0.68, 0.92, ripple);
        col = mix(col, foamColor, crest * 0.24);

        // Exponential fog matching terrain
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float alpha = mix(0.84, 0.96, clamp(fogFactor, 0.0, 1.0));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  // Simple lightweight Lambert material for Performance mode (zero custom fragment shader / reflections)
  const lightweightMaterial = new THREE.MeshLambertMaterial({
    color: 0x3596ad,
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
    fog: true,
  });

  const mesh = new THREE.Mesh(standardGeometry, standardMaterial);
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  return {
    mesh,
    uniforms,
    standardMaterial,
    lightweightMaterial,
    standardGeometry,
    lightweightGeometry,
  };
}

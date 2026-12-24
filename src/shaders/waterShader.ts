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
} {
  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: sunDirection.clone().normalize() },
    uFogColor: { value: fogColor.clone() },
    uFogDensity: { value: fogDensity },
  };

  // Single large water sheet that follows the player snapped to 8-unit steps
  const geometry = new THREE.PlaneGeometry(360, 360, 36, 36);
  geometry.rotateX(-Math.PI / 2);

  const material = new THREE.ShaderMaterial({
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
        float w2 = sin((worldPos.x - worldPos.z) * 0.14 - uTime * 1.7);
        float wave = (w1 * 0.6 + w2 * 0.4) * 0.12;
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
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec3 vWorldPos;
      varying float vFogDepth;
      varying float vWave;

      void main() {
        vec2 p = vWorldPos.xz;

        // Organic multi-angle painterly water ripples (avoids axis-aligned grid artifacts)
        float r1 = sin(p.x * 0.28 + p.y * 0.17 + uTime * 1.15);
        float r2 = sin(p.x * -0.19 + p.y * 0.31 - uTime * 0.92 + r1 * 0.9);
        float r3 = cos(p.x * 0.11 - p.y * 0.23 + uTime * 0.75);
        float ripple = (r1 * 0.45 + r2 * 0.35 + r3 * 0.20);

        vec3 deepColor    = vec3(0.16, 0.52, 0.66);
        vec3 shallowColor = vec3(0.28, 0.72, 0.78);
        vec3 foamColor    = vec3(0.94, 0.98, 0.96);

        vec3 col = mix(deepColor, shallowColor, smoothstep(-0.55, 0.55, ripple + vWave * 2.2));

        // Subtle sunlit wave crests
        float crest = smoothstep(0.68, 0.92, ripple);
        col = mix(col, foamColor, crest * 0.28);

        // Specular sun shimmer
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 normal = normalize(vec3(
          cos(p.x * 0.5 + uTime) * 0.08,
          1.0,
          sin(p.y * 0.5 - uTime * 1.1) * 0.08
        ));
        vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
        float spec = pow(max(dot(normal, halfVec), 0.0), 64.0);
        col += vec3(1.0, 0.96, 0.82) * smoothstep(0.25, 0.65, spec) * 0.55;

        // Fresnel grazing sky reflection
        float fresnel = pow(1.0 - max(dot(viewDir, vec3(0.0, 1.0, 0.0)), 0.0), 3.0);
        col = mix(col, uFogColor, fresnel * 0.35);

        // Exponential fog matching terrain
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float alpha = mix(0.82, 0.96, clamp(fogFactor + fresnel * 0.3, 0.0, 1.0));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

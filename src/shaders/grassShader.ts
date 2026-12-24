import * as THREE from 'three';

/**
 * Lightweight instanced wind-swaying grass material.
 * Uses vertex shader gusts + per-instance color variation + stylized tip brightening
 * and horizon-matched exponential fog.
 */
export function createGrassMaterial(
  sunDirection: THREE.Vector3,
  fogColor: THREE.Color,
  fogDensity: number
): {
  material: THREE.ShaderMaterial;
  uniforms: {
    uTime: { value: number };
    uPlayerPos: { value: THREE.Vector3 };
    uSunDir: { value: THREE.Vector3 };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
  };
} {
  const uniforms = {
    uTime: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3() },
    uSunDir: { value: sunDirection.clone().normalize() },
    uFogColor: { value: fogColor.clone() },
    uFogDensity: { value: fogDensity },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uPlayerPos;

      varying float vHeight;
      varying vec3 vColor;
      varying float vFogDepth;
      varying float vWindWave;

      void main() {
        vHeight = clamp(position.y / 0.85, 0.0, 1.0);

        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #else
          vColor = vec3(0.45, 0.69, 0.30);
        #endif

        vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);

        // Rolling wind waves sweeping across the meadow
        float windPhase = worldPos.x * 0.14 + worldPos.z * 0.11 - uTime * 2.1;
        float gust = sin(windPhase) * 0.5 + 0.5;
        float sway = (sin(windPhase * 1.7 + worldPos.z * 0.25) * 0.14 + gust * 0.18) * vHeight * vHeight;
        vWindWave = gust;

        worldPos.x += sway;
        worldPos.z += sway * 0.55;

        // Gentle bend away from the player's feet
        vec2 toPlayer = worldPos.xz - uPlayerPos.xz;
        float distSq = dot(toPlayer, toPlayer);
        if (distSq < 2.25 && distSq > 0.0001) {
          float push = (1.0 - sqrt(distSq) / 1.5) * 0.45 * vHeight;
          vec2 pushDir = normalize(toPlayer);
          worldPos.x += pushDir.x * push;
          worldPos.z += pushDir.y * push;
          worldPos.y -= push * 0.25;
        }

        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying float vHeight;
      varying vec3 vColor;
      varying float vFogDepth;
      varying float vWindWave;

      void main() {
        // Stylized BotW-style blade shading: deeper grounded roots, sunlit golden-green tips
        vec3 rootTint = vColor * 0.58;
        vec3 tipTint = vColor * vec3(1.18, 1.22, 0.92) + vec3(0.08, 0.09, 0.02) * vWindWave;
        vec3 col = mix(rootTint, tipTint, smoothstep(0.0, 0.95, vHeight));

        // Exponential squared fog matching scene THREE.FogExp2
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  return { material, uniforms };
}

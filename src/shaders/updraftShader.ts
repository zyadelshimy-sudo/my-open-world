import * as THREE from 'three';

export interface UpdraftShaderHandle {
  material: THREE.ShaderMaterial;
  uniforms: {
    uTime: { value: number };
    uNightFactor: { value: number };
  };
}

/**
 * Lightweight vertical-fade wind column shader for open-ended Frostpeak Thermal Updrafts:
 * - 0 opacity at both bottom (vUv.y = 0) and top (vUv.y = 1) so ends never look hard-capped
 * - Peaks around ~0.18 opacity in the middle of the column with soft spiraling wind streaks
 * - Single cheap fragment pass, zero extra lights or per-frame allocations
 */
export function createUpdraftMaterial(): UpdraftShaderHandle {
  const uniforms = {
    uTime: { value: 0 },
    uNightFactor: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vFresnel;

      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vec3 viewNormal = normalize(normalMatrix * normal);
        vec3 viewDir = normalize(-mvPosition.xyz);
        // Gently soften silhouette edges while keeping an airy volumetric rim
        vFresnel = 1.0 - abs(dot(viewNormal, viewDir));
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightFactor;

      varying vec2 vUv;
      varying float vFresnel;

      void main() {
        // Strict 0 opacity at top (1.0) and bottom (0.0), smooth bell peaking at 1.0 in center
        float vFade = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.72, vUv.y);

        // Soft spiraling upward wind ribbons
        float spiralA = sin(vUv.x * 18.84955 + vUv.y * 8.0 - uTime * 3.8) * 0.5 + 0.5;
        float spiralB = sin(vUv.x * 31.4159 - vUv.y * 5.0 - uTime * 2.6) * 0.5 + 0.5;
        float streak = mix(0.45, 1.0, spiralA * 0.65 + spiralB * 0.35);

        // Soft airy opacity (~0.24 peak) that never blows out bright skies or clouds behind it
        float peakAlpha = 0.24 + uNightFactor * 0.04;
        float rimFade = mix(0.55, 1.0, 1.0 - vFresnel * 0.55);
        float alpha = vFade * streak * rimFade * peakAlpha;
        if (alpha < 0.004) discard;

        vec3 baseCol = mix(vec3(0.38, 0.72, 0.80), vec3(0.62, 0.84, 0.88), spiralA * 0.5 + vFresnel * 0.3);
        gl_FragColor = vec4(baseCol, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}

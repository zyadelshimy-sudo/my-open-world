import * as THREE from 'three';

export interface WaterfallUniforms {
  uTime: { value: number };
  uNightFactor: { value: number };
}

export interface WaterfallShaderHandle {
  material: THREE.ShaderMaterial;
  uniforms: WaterfallUniforms;
}

/**
 * Stylized scrolling waterfall ribbon shader for Floating Sky Island cascades:
 * - Downward-scrolling dual-layer animated UV foam streaks
 * - Frothy white crest where water spills over the mossy rim
 * - Soft feathered sides and mist fade at the bottom impact zone
 * - Zero extra draw calls compared to flat MeshBasicMaterial!
 */
export function createWaterfallMaterial(): WaterfallShaderHandle {
  const uniforms: WaterfallUniforms = {
    uTime: { value: 0 },
    uNightFactor: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;

      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightFactor;

      varying vec2 vUv;

      void main() {
        // Soft horizontal edge feathering
        float sideFade = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.84, vUv.x);
        // Gentle mist fade at bottom splash and over-lip curve at top
        float bottomFade = smoothstep(0.0, 0.14, vUv.y);
        float topFade = smoothstep(1.0, 0.94, vUv.y);

        // Dual-layer scrolling vertical foam streaks cascading downward (vUv.y increases upward, so +uTime scrolls down)
        float flow1 = vUv.y * 5.2 + uTime * 2.15;
        float flow2 = vUv.y * 8.6 + uTime * 3.05;

        float streakA = sin(vUv.x * 22.0 + sin(flow1 * 0.7) * 0.9) * 0.5 + 0.5;
        float bandA = smoothstep(0.45, 0.92, streakA * (0.55 + 0.45 * sin(flow1 * 2.4 + vUv.x * 9.0)));

        float streakB = sin(vUv.x * 36.0 - 1.4 + cos(flow2 * 0.5) * 0.7) * 0.5 + 0.5;
        float bandB = smoothstep(0.58, 0.96, streakB * (0.5 + 0.5 * sin(flow2 * 3.1 - vUv.x * 13.0)));

        // Frothy white spillover lip & turbulent impact spray at base
        float topFoam = smoothstep(0.84, 0.97, vUv.y) * 0.82;
        float bottomFoam = (1.0 - smoothstep(0.02, 0.22, vUv.y)) * (0.55 + 0.45 * sin(uTime * 5.0 + vUv.x * 16.0));
        float foam = clamp(bandA * 0.58 + bandB * 0.46 + topFoam + bottomFoam * 0.65, 0.0, 1.0);

        vec3 dayWater = vec3(0.28, 0.68, 0.80);
        vec3 nightWater = vec3(0.20, 0.48, 0.68);
        vec3 baseWater = mix(dayWater, nightWater, uNightFactor * 0.72);
        vec3 foamCol = mix(vec3(0.76, 0.84, 0.88), vec3(0.60, 0.76, 0.86), uNightFactor * 0.55);

        vec3 col = mix(baseWater, foamCol, foam);
        float alpha = sideFade * bottomFade * topFade * (0.40 + foam * 0.36);
        if (alpha < 0.01) discard;

        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}

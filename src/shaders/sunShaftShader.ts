import * as THREE from 'three';

export interface SunShaftUniforms {
  uTime: { value: number };
  uColor: { value: THREE.Color };
  uOpacity: { value: number };
}

export interface SunShaftShaderHandle {
  material: THREE.ShaderMaterial;
  uniforms: SunShaftUniforms;
}

/**
 * Lightweight open-ended additive golden Sun Shaft cone shader:
 * - Soft vertical alpha fade (0 at top & bottom caps, zero harsh seams)
 * - View-angle Fresnel edge feathering so cones read as soft atmospheric light shafts
 * - Low peak opacity (~0.12) during daylight/golden hour, zero PointLights
 */
export function createSunShaftMaterial(): SunShaftShaderHandle {
  const uniforms: SunShaftUniforms = {
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(0xf0ce84) },
    uOpacity: { value: 0.085 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vEdgeFade;

      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        mat3 instNormalMat = mat3(modelViewMatrix * instanceMatrix);
        vec3 viewNormal = normalize(instNormalMat * normal);
        vec3 viewDir = normalize(-mvPosition.xyz);
        // Softly feather silhouette borders so cone walls dissolve into atmosphere
        vEdgeFade = pow(abs(dot(viewNormal, viewDir)), 1.45);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uOpacity;

      varying vec2 vUv;
      varying float vEdgeFade;

      void main() {
        // Strict vertical fade: invisible at both open ends, brightest in upper-mid shaft
        float vFade = smoothstep(0.0, 0.32, vUv.y) * smoothstep(1.0, 0.65, vUv.y);
        // Subtle drifting golden dust rays along shaft circumference
        float rayA = sin(vUv.x * 18.84955 + uTime * 0.28) * 0.5 + 0.5;
        float rayB = sin(vUv.x * 31.4159 - uTime * 0.21 + vUv.y * 2.0) * 0.5 + 0.5;
        float streak = mix(0.68, 1.0, rayA * 0.6 + rayB * 0.4);

        float alpha = vFade * vEdgeFade * streak * uOpacity;
        if (alpha < 0.002) discard;

        gl_FragColor = vec4(uColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}

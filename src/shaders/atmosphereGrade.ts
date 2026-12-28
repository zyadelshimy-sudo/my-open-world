import * as THREE from 'three';

/**
 * Shared global uniforms for Phase 2 horizon-matched height fog and subtle
 * teal-shadow / amber-highlight linear color grading (zero extra post passes).
 */
export const ATMOSPHERE_GRADE_UNIFORMS = {
  uFogBaseY: { value: 2.0 },
  uFogHeightFalloff: { value: 0.042 },
  uHeightFogStrength: { value: 0.55 },
  uLinearFogColor: { value: new THREE.Color(0xf7dfba) },
  uGradeShadowTint: { value: new THREE.Color(0.90, 0.99, 1.05) }, // Subtle cool teal shadow lift
  uGradeHighlightTint: { value: new THREE.Color(1.06, 1.01, 0.92) }, // Subtle warm amber highlights
  uGradeStrength: { value: 0.52 },
  uGroundMossColor: { value: new THREE.Color(0.16, 0.24, 0.11) },
  uGroundDirtColor: { value: new THREE.Color(0.24, 0.18, 0.12) },
};

/**
 * Reusable GLSL linear color grade snippet executed right before `#include <tonemapping_fragment>`.
 */
export const LINEAR_GRADE_FUNC_GLSL = /* glsl */ `
uniform vec3 uGradeShadowTint;
uniform vec3 uGradeHighlightTint;
uniform float uGradeStrength;

vec3 applyWindcrestGrade(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float hi = smoothstep(0.16, 0.85, luma);
  vec3 tint = mix(uGradeShadowTint, uGradeHighlightTint, hi);
  return c * mix(vec3(1.0), tint, uGradeStrength);
}
`;

export interface AtmospherePatchOptions {
  /** Subtle dirt & moss variation near y=0 (in local object space) to hide base seams & tiling. */
  groundMoss?: boolean;
  /** Height span in local meters for ground moss/dirt blend (default 3.2). */
  mossHeight?: number;
  /** Optional custom cache suffix so unique shader variants don't collide. */
  cacheKey?: string;
}

const PATCHED_MATERIALS = new WeakSet<THREE.Material>();

/**
 * Injects horizon-matched height fog + subtle teal/amber color grade (+ optional ground-proximity moss)
 * in LINEAR space right before `#include <tonemapping_fragment>` so both direct rendering and
 * Cinematic EffectComposer (OutputPass) stay 100% consistent with zero horizon seam.
 */
export function applyHeightFogAndGrade(
  material: THREE.MeshStandardMaterial,
  options: AtmospherePatchOptions = {}
): void {
  if (PATCHED_MATERIALS.has(material)) return;
  PATCHED_MATERIALS.add(material);

  const groundMoss = Boolean(options.groundMoss);
  const mossH = (options.mossHeight ?? 3.2).toFixed(2);
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  const keyTag = options.cacheKey ?? (groundMoss ? `moss_${mossH}` : 'base');

  material.customProgramCacheKey = () =>
    `${prevKey ? prevKey() : 'std'}_wc_atm_${keyTag}`;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);

    shader.uniforms.uFogBaseY = ATMOSPHERE_GRADE_UNIFORMS.uFogBaseY;
    shader.uniforms.uFogHeightFalloff = ATMOSPHERE_GRADE_UNIFORMS.uFogHeightFalloff;
    shader.uniforms.uHeightFogStrength = ATMOSPHERE_GRADE_UNIFORMS.uHeightFogStrength;
    shader.uniforms.uLinearFogColor = ATMOSPHERE_GRADE_UNIFORMS.uLinearFogColor;
    shader.uniforms.uGradeShadowTint = ATMOSPHERE_GRADE_UNIFORMS.uGradeShadowTint;
    shader.uniforms.uGradeHighlightTint = ATMOSPHERE_GRADE_UNIFORMS.uGradeHighlightTint;
    shader.uniforms.uGradeStrength = ATMOSPHERE_GRADE_UNIFORMS.uGradeStrength;
    shader.uniforms.uGroundMossColor = ATMOSPHERE_GRADE_UNIFORMS.uGroundMossColor;
    shader.uniforms.uGroundDirtColor = ATMOSPHERE_GRADE_UNIFORMS.uGroundDirtColor;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vAtmWorldPos;
        varying float vAtmLocalY;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vAtmLocalY = position.y;
        #ifdef USE_INSTANCING
          vAtmWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vAtmWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vAtmWorldPos;
        varying float vAtmLocalY;
        uniform float uFogBaseY;
        uniform float uFogHeightFalloff;
        uniform float uHeightFogStrength;
        uniform vec3 uLinearFogColor;
        uniform vec3 uGroundMossColor;
        uniform vec3 uGroundDirtColor;
        ${LINEAR_GRADE_FUNC_GLSL}
        `
      );

    if (groundMoss) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        /* glsl */ `
        #include <map_fragment>
        {
          float _gmMask = 1.0 - smoothstep(0.0, ${mossH}, max(0.0, vAtmLocalY));
          float _gmNoise = sin(vAtmWorldPos.x * 0.43 + vAtmWorldPos.z * 0.37) * 0.5 + 0.5;
          vec3 _gmTint = mix(uGroundDirtColor, uGroundMossColor, _gmNoise);
          diffuseColor.rgb = mix(diffuseColor.rgb, _gmTint, _gmMask * 0.36);
        }
        `
      );
    }

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <tonemapping_fragment>',
        /* glsl */ `
        #ifdef USE_FOG
          #ifdef FOG_EXP2
            float _baseFog = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
          #else
            float _baseFog = smoothstep( fogNear, fogFar, vFogDepth );
          #endif
          float _heightAtten = exp( - max(0.0, vAtmWorldPos.y - uFogBaseY) * uFogHeightFalloff );
          float _heightFog = _baseFog * mix(1.0, _heightAtten, uHeightFogStrength);
          gl_FragColor.rgb = mix( gl_FragColor.rgb, uLinearFogColor, clamp(_heightFog, 0.0, 1.0) );
        #endif
        gl_FragColor.rgb = applyWindcrestGrade(gl_FragColor.rgb);
        #include <tonemapping_fragment>
        `
      )
      .replace(
        '#include <fog_fragment>',
        '// height fog applied in linear space before tonemapping'
      );
  };

  material.needsUpdate = true;
}

import * as THREE from 'three';

/**
 * Shared global uniforms for the lightweight stylized Fresnel rim-light highlight.
 * Updated once per frame by DayNightCycle with zero per-frame allocations and zero extra PointLights.
 */
export const FRESNEL_RIM_UNIFORMS = {
  uRimColor: { value: new THREE.Color(0xfff1d6) },
  uRimStrength: { value: 0.22 },
};

const INJECTED_MATERIALS = new WeakSet<THREE.Material>();

/**
 * Injects a crisp Breath-of-the-Wild / Genshin-style Fresnel rim-light highlight
 * into a MeshStandardMaterial right after `#include <opaque_fragment>` (linear HDR space,
 * before height fog, color grading, and tone-mapping).
 */
export function applyFresnelRim(
  material: THREE.Material | THREE.Material[] | null | undefined,
  rimScale = 1.0
): void {
  if (!material) return;
  if (Array.isArray(material)) {
    for (let i = 0; i < material.length; i++) {
      applyFresnelRim(material[i], rimScale);
    }
    return;
  }
  if (!(material instanceof THREE.MeshStandardMaterial)) return;
  if (INJECTED_MATERIALS.has(material)) return;
  INJECTED_MATERIALS.add(material);

  const scaleLiteral = rimScale.toFixed(2);
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);

  material.customProgramCacheKey = () =>
    `${prevKey ? prevKey() : 'std'}_wc_rim_${scaleLiteral}`;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);

    shader.uniforms.uRimColor = FRESNEL_RIM_UNIFORMS.uRimColor;
    shader.uniforms.uRimStrength = FRESNEL_RIM_UNIFORMS.uRimStrength;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uRimColor;
        uniform float uRimStrength;
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        #include <opaque_fragment>
        {
          vec3 _rimView = normalize(vViewPosition);
          float _rimNdotV = clamp(abs(dot(normalize(normal), _rimView)), 0.0, 1.0);
          float _rimFactor = pow(1.0 - _rimNdotV, 2.75);
          // Bias slightly upward so moonlight / sky rim catches shoulders, crowns, and roof eaves
          float _rimUp = smoothstep(-0.35, 0.75, normal.y) * 0.45 + 0.55;
          gl_FragColor.rgb += uRimColor * (_rimFactor * _rimUp * uRimStrength * ${scaleLiteral});
        }
        `
      );
  };
  material.needsUpdate = true;
}

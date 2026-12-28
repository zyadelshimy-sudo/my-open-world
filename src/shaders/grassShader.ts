import * as THREE from 'three';
import { ATMOSPHERE_GRADE_UNIFORMS, LINEAR_GRADE_FUNC_GLSL } from './atmosphereGrade';

export interface GrassUniforms {
  uTime: { value: number };
  uPlayerPos: { value: THREE.Vector3 };
  uPlayerRadius: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uNightFactor: { value: number };
  uWindStrength: { value: number };
  uFogBaseY: { value: number };
  uFogHeightFalloff: { value: number };
  uHeightFogStrength: { value: number };
  uGradeShadowTint: { value: THREE.Color };
  uGradeHighlightTint: { value: THREE.Color };
  uGradeStrength: { value: number };
}

/**
 * Lush Breath-of-the-Wild style instanced wind-swept grass material.
 * Features smooth traveling hillside wind waves, sun-tipped golden highlights,
 * moonlit night adaptation, responsive uPlayerPos/uPlayerRadius interactive bending
 * (boots, dodge-rolls, and Wind-Hoverboard wake), and horizon-matched height fog.
 */
export function createGrassMaterial(
  sunDirection: THREE.Vector3,
  fogColor: THREE.Color,
  fogDensity: number
): {
  material: THREE.ShaderMaterial;
  uniforms: GrassUniforms;
} {
  const uniforms: GrassUniforms = {
    uTime: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3() },
    uPlayerRadius: { value: 1.65 },
    uSunDir: { value: sunDirection.clone().normalize() },
    uSunColor: { value: new THREE.Color(0xffdfb0) },
    uFogColor: { value: fogColor.clone() },
    uFogDensity: { value: fogDensity },
    uNightFactor: { value: 0 },
    uWindStrength: { value: 1.0 },
    uFogBaseY: ATMOSPHERE_GRADE_UNIFORMS.uFogBaseY,
    uFogHeightFalloff: ATMOSPHERE_GRADE_UNIFORMS.uFogHeightFalloff,
    uHeightFogStrength: ATMOSPHERE_GRADE_UNIFORMS.uHeightFogStrength,
    uGradeShadowTint: ATMOSPHERE_GRADE_UNIFORMS.uGradeShadowTint,
    uGradeHighlightTint: ATMOSPHERE_GRADE_UNIFORMS.uGradeHighlightTint,
    uGradeStrength: ATMOSPHERE_GRADE_UNIFORMS.uGradeStrength,
  };

  const material = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uPlayerPos;
      uniform float uPlayerRadius;
      uniform float uWindStrength;

      varying float vHeight;
      varying vec3 vColor;
      varying float vFogDepth;
      varying float vWindWave;
      varying float vWorldY;

      void main() {
        vHeight = clamp(position.y / 0.92, 0.0, 1.0);

        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #else
          vColor = vec3(0.45, 0.72, 0.28);
        #endif

        vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);

        // Broad sweeping wind waves traveling diagonally across hillsides
        float macroPhase = worldPos.x * 0.075 + worldPos.z * 0.055 - uTime * 1.65;
        float gustWave = sin(macroPhase) * 0.5 + 0.5;
        float gustBand = gustWave * gustWave;

        // Secondary local blade flutter
        float microPhase = worldPos.x * 0.34 - worldPos.z * 0.28 - uTime * 3.1;
        float bendFactor = vHeight * vHeight * uWindStrength;
        float swayX = (gustBand * 0.34 + sin(microPhase) * 0.09) * bendFactor;
        float swayZ = (gustBand * 0.20 + cos(microPhase * 0.85) * 0.06) * bendFactor;

        vWindWave = gustBand;

        worldPos.x += swayX;
        worldPos.z += swayZ;
        worldPos.y -= abs(swayX) * 0.16;

        // Interactive parting & bending around explorer boots, dodge-rolls, and hoverboard cushion
        float radius = max(0.05, uPlayerRadius);
        vec2 toPlayer = worldPos.xz - uPlayerPos.xz;
        float distSq = dot(toPlayer, toPlayer);
        float maxDistSq = radius * radius;
        if (distSq < maxDistSq && distSq > 0.0001) {
          float dy = abs(worldPos.y - uPlayerPos.y);
          float vertMask = 1.0 - smoothstep(0.65, 2.75, dy);
          if (vertMask > 0.001) {
            float dist = sqrt(distSq);
            float falloff = 1.0 - smoothstep(0.0, radius, dist);
            float bendStrength = (0.64 + radius * 0.14) * falloff * (0.45 + 0.55 * falloff);
            float push = bendStrength * vHeight * vertMask;
            vec2 pushDir = toPlayer / dist;
            worldPos.x += pushDir.x * push;
            worldPos.z += pushDir.y * push;
            worldPos.y -= push * 0.38;
          }
        }

        vWorldY = worldPos.y;
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uNightFactor;
      uniform float uFogBaseY;
      uniform float uFogHeightFalloff;
      uniform float uHeightFogStrength;
      ${LINEAR_GRADE_FUNC_GLSL}

      varying float vHeight;
      varying vec3 vColor;
      varying float vFogDepth;
      varying float vWindWave;
      varying float vWorldY;

      void main() {
        float sunLift = clamp(uSunDir.y * 1.15 + 0.35, 0.35, 1.1);
        vec3 rootTint = vColor * mix(vec3(0.42, 0.50, 0.38), vec3(0.16, 0.26, 0.36), uNightFactor * 0.85);
        vec3 sunTipTint = vColor * vec3(1.12, 1.20, 0.80) * mix(vec3(1.0), uSunColor, 0.38) * sunLift;
        sunTipTint += vec3(0.12, 0.13, 0.04) * vWindWave * (1.0 - uNightFactor * 0.78);

        vec3 nightTipTint = vColor * vec3(0.40, 0.62, 0.78) + vec3(0.05, 0.10, 0.18) * vWindWave;
        vec3 tipTint = mix(sunTipTint, nightTipTint, uNightFactor * 0.84);

        vec3 col = mix(rootTint, tipTint, smoothstep(0.0, 0.92, vHeight));

        float baseFog = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        float heightAtten = exp(-max(0.0, vWorldY - uFogBaseY) * uFogHeightFalloff);
        float fogFactor = baseFog * mix(1.0, heightAtten, uHeightFogStrength);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(applyWindcrestGrade(col), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}

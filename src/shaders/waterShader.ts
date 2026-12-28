import * as THREE from 'three';
import { getTerrainHeight, WATER_LEVEL } from '../world/TerrainNoise';
import { ATMOSPHERE_GRADE_UNIFORMS, LINEAR_GRADE_FUNC_GLSL } from './atmosphereGrade';

const DEPTH_MAP_SIZE = 256;
const DEPTH_WORLD_HALF = 280; // Covers [-280..280] across Emerald Coast, Sunstone & Frostpeak coasts

export interface WaterUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uNightFactor: { value: number };
  uDepthMap: { value: THREE.DataTexture };
  uGradeShadowTint: { value: THREE.Color };
  uGradeHighlightTint: { value: THREE.Color };
  uGradeStrength: { value: number };
}

/**
 * Bakes a 256×256 coastal water-depth DataTexture from deterministic terrain height
 * once at startup (~10ms, zero extra render passes) so the water shader renders crisp
 * animated shoreline foam wherever water meets beaches, coves, and islands.
 *
 * Encoding:
 * - h >= +0.55m (dry beach): 0.0
 * - h == 0.0m (waterline): ~0.12
 * - h == -0.8m (shallow surf): ~0.29
 * - h <= -4.1m (deep sea): 1.0
 */
function buildCoastalDepthTexture(): THREE.DataTexture {
  const data = new Uint8Array(DEPTH_MAP_SIZE * DEPTH_MAP_SIZE * 4);
  const span = DEPTH_WORLD_HALF * 2;
  const invSize = 1 / (DEPTH_MAP_SIZE - 1);

  for (let iz = 0; iz < DEPTH_MAP_SIZE; iz++) {
    const wz = -DEPTH_WORLD_HALF + iz * invSize * span;
    for (let ix = 0; ix < DEPTH_MAP_SIZE; ix++) {
      const wx = -DEPTH_WORLD_HALF + ix * invSize * span;
      const h = getTerrainHeight(wx, wz) - WATER_LEVEL;
      const raw = (0.55 - h) / 4.65;
      const clamped = raw < 0 ? 0 : raw > 1 ? 1 : raw;
      const byteVal = Math.round(clamped * 255);
      const idx = (iz * DEPTH_MAP_SIZE + ix) * 4;
      data[idx] = byteVal;
      data[idx + 1] = byteVal;
      data[idx + 2] = byteVal;
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, DEPTH_MAP_SIZE, DEPTH_MAP_SIZE, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Next-Gen stylized water plane inspired by Breath of the Wild / Genshin Impact:
 * - Animated dual-layer wave ripples & gentle vertex swell
 * - Fresnel sky-color reflection at grazing angles
 * - Subtle specular sun/moon sparkle
 * - Crisp animated white shoreline foam where water meets beaches & coves
 * - Zero extra render passes, 1 draw call, zero per-frame allocations
 */
export function createWaterPlane(
  sunDirection: THREE.Vector3,
  fogColor: THREE.Color,
  fogDensity: number
): {
  mesh: THREE.Mesh;
  uniforms: WaterUniforms;
  standardMaterial: THREE.ShaderMaterial;
  lightweightMaterial: THREE.ShaderMaterial;
  standardGeometry: THREE.BufferGeometry;
  lightweightGeometry: THREE.BufferGeometry;
  depthTexture: THREE.DataTexture;
} {
  const depthTexture = buildCoastalDepthTexture();

  const uniforms: WaterUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: sunDirection.clone().normalize() },
    uSunColor: { value: new THREE.Color(0xffdfb0) },
    uSkyColor: { value: new THREE.Color(0x7ec3e7) },
    uFogColor: { value: fogColor.clone() },
    uFogDensity: { value: fogDensity },
    uNightFactor: { value: 0 },
    uDepthMap: { value: depthTexture },
    uGradeShadowTint: ATMOSPHERE_GRADE_UNIFORMS.uGradeShadowTint,
    uGradeHighlightTint: ATMOSPHERE_GRADE_UNIFORMS.uGradeHighlightTint,
    uGradeStrength: ATMOSPHERE_GRADE_UNIFORMS.uGradeStrength,
  };

  // Single large water sheet following the player snapped to 8-unit grid
  const standardGeometry = new THREE.PlaneGeometry(360, 360, 32, 32);
  standardGeometry.rotateX(-Math.PI / 2);

  // Lean geometry for Performance preset (zero vertex overhead)
  const lightweightGeometry = new THREE.PlaneGeometry(360, 360, 8, 8);
  lightweightGeometry.rotateX(-Math.PI / 2);

  const sharedVertexShader = /* glsl */ `
    uniform float uTime;
    varying vec3 vWorldPos;
    varying float vFogDepth;
    varying float vWave;

    void main() {
      vec4 worldPos = modelMatrix * vec4(position, 1.0);
      float w1 = sin(worldPos.x * 0.21 + uTime * 1.45) * cos(worldPos.z * 0.18 + uTime * 1.12);
      float w2 = sin((worldPos.x * 0.13 - worldPos.z * 0.24) + uTime * 1.85);
      float wave = (w1 * 0.085 + w2 * 0.045);
      worldPos.y += wave;

      vWorldPos = worldPos.xyz;
      vWave = wave;

      vec4 mvPosition = viewMatrix * worldPos;
      vFogDepth = -mvPosition.z;
      gl_Position = projectionMatrix * mvPosition;
    }
  `;

  // Full stylized ShaderMaterial for Balanced & High presets
  const standardMaterial = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    transparent: true,
    depthWrite: false,
    vertexShader: sharedVertexShader,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uNightFactor;
      uniform sampler2D uDepthMap;
      ${LINEAR_GRADE_FUNC_GLSL}

      varying vec3 vWorldPos;
      varying float vFogDepth;
      varying float vWave;

      void main() {
        vec2 p = vWorldPos.xz;

        vec2 depthUV = (p + ${DEPTH_WORLD_HALF}.0) / ${DEPTH_WORLD_HALF * 2}.0;
        float insideBounds = step(0.004, depthUV.x) * step(depthUV.x, 0.996)
                           * step(0.004, depthUV.y) * step(depthUV.y, 0.996);
        float sampledDepth = texture2D(uDepthMap, clamp(depthUV, 0.002, 0.998)).r;
        float depth = mix(1.0, sampledDepth, insideBounds);

        vec2 uvA = p * 0.24 + vec2(uTime * 0.38, uTime * 0.26);
        vec2 uvB = p * 0.37 + vec2(-uTime * 0.29, uTime * 0.42);
        float r1 = sin(uvA.x + cos(uvA.y * 1.15));
        float r2 = cos(uvB.y - sin(uvB.x * 1.08));
        float r3 = sin((p.x * 0.58 - p.y * 0.49) + uTime * 1.65) * 0.45;
        float ripple = (r1 + r2) * 0.5;

        vec3 N = normalize(vec3(
          (cos(uvA.x) * 0.095 + sin(uvB.x) * 0.065),
          1.0,
          (sin(uvA.y) * 0.095 + cos(uvB.y) * 0.065)
        ));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        vec3 dayShallow = vec3(0.14, 0.64, 0.68);
        vec3 dayMid     = vec3(0.06, 0.42, 0.58);
        vec3 dayDeep    = vec3(0.03, 0.22, 0.42);

        vec3 nightShallow = vec3(0.07, 0.24, 0.38);
        vec3 nightMid     = vec3(0.04, 0.16, 0.30);
        vec3 nightDeep    = vec3(0.02, 0.09, 0.20);

        vec3 shallowCol = mix(dayShallow, nightShallow, uNightFactor * 0.82);
        vec3 midCol     = mix(dayMid, nightMid, uNightFactor * 0.82);
        vec3 deepCol    = mix(dayDeep, nightDeep, uNightFactor * 0.82);

        float shallowBand = smoothstep(0.08, 0.42, depth);
        float deepBand = smoothstep(0.36, 0.92, depth);
        vec3 waterCol = mix(shallowCol, midCol, shallowBand);
        waterCol = mix(waterCol, deepCol, deepBand);

        float rippleLight = smoothstep(-0.35, 0.85, ripple + r3 * 0.35 + vWave * 2.5);
        waterCol += mix(vec3(0.04, 0.10, 0.10), vec3(0.03, 0.06, 0.10), uNightFactor) * rippleLight;

        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - NdotV, 3.2);
        vec3 skyReflect = mix(uSkyColor, uFogColor, 0.35);
        waterCol = mix(waterCol, skyReflect, clamp(fresnel * 0.72, 0.0, 0.76));

        vec3 H = normalize(L + V);
        float specBase = max(dot(N, H), 0.0);
        float broadSpec = pow(specBase, 38.0) * 0.22;
        float crispSparkle = pow(specBase, 160.0) * (0.65 + 0.45 * smoothstep(0.15, 0.85, ripple + r3));
        vec3 sparkleColor = mix(uSunColor * 1.15, vec3(0.76, 0.88, 1.0), uNightFactor);
        waterCol += sparkleColor * (broadSpec + crispSparkle * 1.05);

        float shoreZone = 1.0 - smoothstep(0.09, 0.34, depth);
        float foamNoise = (r1 * 0.55 + r2 * 0.45) * 0.032;
        float edgeLip = (1.0 - smoothstep(0.08, 0.185 + foamNoise, depth)) * smoothstep(0.01, 0.085, depth);
        float waveWash = sin(depth * 36.0 - uTime * 2.9 + r1 * 1.8) * 0.5 + 0.5;
        float surfRings = smoothstep(0.62, 0.86, waveWash) * shoreZone * smoothstep(0.05, 0.13, depth);
        float openCrest = smoothstep(0.78, 0.96, ripple + r3 * 0.3) * 0.20;

        float totalFoam = clamp(edgeLip * 0.96 + surfRings * 0.68 + openCrest, 0.0, 1.0);
        vec3 foamCol = mix(vec3(0.84, 0.86, 0.84), vec3(0.56, 0.66, 0.82), uNightFactor * 0.72);
        waterCol = mix(waterCol, foamCol, totalFoam);

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        waterCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float shoreFeather = smoothstep(0.025, 0.115, depth);
        float baseAlpha = mix(0.76, 0.91, smoothstep(0.14, 0.65, depth));
        float alpha = max(baseAlpha, totalFoam * 0.95) * shoreFeather;
        alpha = mix(alpha, 0.97, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(applyWindcrestGrade(waterCol), clamp(alpha, 0.0, 1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  // Lean animated shoreline-foam water shader for Performance preset (ultra-low ALU, 55-60 FPS)
  const lightweightMaterial = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying float vFogDepth;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSkyColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uNightFactor;
      uniform sampler2D uDepthMap;
      ${LINEAR_GRADE_FUNC_GLSL}

      varying vec3 vWorldPos;
      varying float vFogDepth;

      void main() {
        vec2 p = vWorldPos.xz;
        vec2 depthUV = (p + ${DEPTH_WORLD_HALF}.0) / ${DEPTH_WORLD_HALF * 2}.0;
        float insideBounds = step(0.004, depthUV.x) * step(depthUV.x, 0.996)
                           * step(0.004, depthUV.y) * step(depthUV.y, 0.996);
        float depth = mix(1.0, texture2D(uDepthMap, clamp(depthUV, 0.002, 0.998)).r, insideBounds);

        float r1 = sin(p.x * 0.25 + p.y * 0.18 + uTime * 1.15);
        float r2 = cos(p.x * -0.17 + p.y * 0.27 - uTime * 0.92);
        float ripple = (r1 + r2) * 0.5;

        vec3 shallowCol = mix(vec3(0.16, 0.62, 0.66), vec3(0.08, 0.24, 0.38), uNightFactor * 0.8);
        vec3 deepCol    = mix(vec3(0.05, 0.30, 0.48), vec3(0.03, 0.12, 0.24), uNightFactor * 0.8);
        vec3 col = mix(shallowCol, deepCol, smoothstep(0.12, 0.75, depth));
        col = mix(col, uSkyColor, 0.14 + ripple * 0.05);

        float shoreFoam = (1.0 - smoothstep(0.08, 0.22 + ripple * 0.025, depth)) * smoothstep(0.02, 0.09, depth);
        vec3 foamCol = mix(vec3(0.84, 0.86, 0.84), vec3(0.56, 0.66, 0.82), uNightFactor * 0.72);
        col = mix(col, foamCol, clamp(shoreFoam * 0.92, 0.0, 1.0));

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float alpha = mix(0.82, 0.96, clamp(fogFactor, 0.0, 1.0)) * smoothstep(0.025, 0.11, depth);
        gl_FragColor = vec4(applyWindcrestGrade(col), alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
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
    depthTexture,
  };
}

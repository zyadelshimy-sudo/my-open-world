import * as THREE from 'three';
import { getTerrainHeight, WATER_LEVEL } from '../world/TerrainNoise';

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

      varying vec3 vWorldPos;
      varying float vFogDepth;
      varying float vWave;

      void main() {
        vec2 p = vWorldPos.xz;

        // Sample baked coastal depth map (smooth fade to deep sea outside [-280..280])
        vec2 depthUV = (p + ${DEPTH_WORLD_HALF}.0) / ${DEPTH_WORLD_HALF * 2}.0;
        float insideBounds = step(0.004, depthUV.x) * step(depthUV.x, 0.996)
                           * step(0.004, depthUV.y) * step(depthUV.y, 0.996);
        float sampledDepth = texture2D(uDepthMap, clamp(depthUV, 0.002, 0.998)).r;
        float depth = mix(1.0, sampledDepth, insideBounds);

        // Dual-layer animated wave ripples + analytic wave normal
        vec2 uvA = p * 0.24 + vec2(uTime * 0.38, uTime * 0.26);
        vec2 uvB = p * 0.37 + vec2(-uTime * 0.29, uTime * 0.42);
        float r1 = sin(uvA.x + cos(uvA.y * 1.15));
        float r2 = cos(uvB.y - sin(uvB.x * 1.08));
        float r3 = sin((p.x * 0.58 - p.y * 0.49) + uTime * 1.65) * 0.45;
        float ripple = (r1 + r2) * 0.5;

        // Approximate perturbed surface normal for Fresnel & sun/moon sparkle
        vec3 N = normalize(vec3(
          (cos(uvA.x) * 0.095 + sin(uvB.x) * 0.065),
          1.0,
          (sin(uvA.y) * 0.095 + cos(uvB.y) * 0.065)
        ));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        // Vibrant BotW / Genshin turquoise shallow-to-deep cerulean gradient (shifts gracefully at night)
        vec3 dayShallow = vec3(0.18, 0.78, 0.80);
        vec3 dayMid     = vec3(0.09, 0.54, 0.72);
        vec3 dayDeep    = vec3(0.05, 0.30, 0.52);

        vec3 nightShallow = vec3(0.09, 0.30, 0.44);
        vec3 nightMid     = vec3(0.06, 0.20, 0.36);
        vec3 nightDeep    = vec3(0.03, 0.11, 0.24);

        vec3 shallowCol = mix(dayShallow, nightShallow, uNightFactor * 0.82);
        vec3 midCol     = mix(dayMid, nightMid, uNightFactor * 0.82);
        vec3 deepCol    = mix(dayDeep, nightDeep, uNightFactor * 0.82);

        float shallowBand = smoothstep(0.08, 0.42, depth);
        float deepBand = smoothstep(0.36, 0.92, depth);
        vec3 waterCol = mix(shallowCol, midCol, shallowBand);
        waterCol = mix(waterCol, deepCol, deepBand);

        // Subtle sunlit caustic ripple shimmer across water surface
        float rippleLight = smoothstep(-0.35, 0.85, ripple + r3 * 0.35 + vWave * 2.5);
        waterCol += mix(vec3(0.05, 0.12, 0.12), vec3(0.03, 0.06, 0.10), uNightFactor) * rippleLight;

        // Fresnel sky-color reflection at grazing angles
        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - NdotV, 3.2);
        vec3 skyReflect = mix(uSkyColor, uFogColor, 0.35);
        waterCol = mix(waterCol, skyReflect, clamp(fresnel * 0.72, 0.0, 0.76));

        // Crisp stylized specular sun / moon sparkle glints
        vec3 H = normalize(L + V);
        float specBase = max(dot(N, H), 0.0);
        float broadSpec = pow(specBase, 38.0) * 0.26;
        float crispSparkle = pow(specBase, 160.0) * (0.75 + 0.55 * smoothstep(0.15, 0.85, ripple + r3));
        vec3 sparkleColor = mix(uSunColor * 1.25, vec3(0.76, 0.88, 1.0), uNightFactor);
        waterCol += sparkleColor * (broadSpec + crispSparkle * 1.15);

        // Crisp animated white shoreline foam where water meets beaches & rocky coves
        float shoreZone = 1.0 - smoothstep(0.09, 0.34, depth);
        float foamNoise = (r1 * 0.55 + r2 * 0.45) * 0.032;
        // Primary white surf lip hugging the wet sand edge
        float edgeLip = (1.0 - smoothstep(0.08, 0.185 + foamNoise, depth)) * smoothstep(0.01, 0.085, depth);
        // Animated receding wave-wash bands rolling toward the beach
        float waveWash = sin(depth * 36.0 - uTime * 2.9 + r1 * 1.8) * 0.5 + 0.5;
        float surfRings = smoothstep(0.62, 0.86, waveWash) * shoreZone * smoothstep(0.05, 0.13, depth);
        // Subtle open-water stylized wave-crest flecks
        float openCrest = smoothstep(0.78, 0.96, ripple + r3 * 0.3) * 0.22;

        float totalFoam = clamp(edgeLip * 0.96 + surfRings * 0.68 + openCrest, 0.0, 1.0);
        vec3 foamCol = mix(vec3(0.98, 0.99, 0.97), vec3(0.68, 0.78, 0.92), uNightFactor * 0.72);
        waterCol = mix(waterCol, foamCol, totalFoam);

        // Horizon-matched exponential fog
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        waterCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

        // Translucent shallows that feather gently at the wet beach lip & solidify at horizon
        float shoreFeather = smoothstep(0.025, 0.115, depth);
        float baseAlpha = mix(0.76, 0.91, smoothstep(0.14, 0.65, depth));
        float alpha = max(baseAlpha, totalFoam * 0.95) * shoreFeather;
        alpha = mix(alpha, 0.97, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(waterCol, clamp(alpha, 0.0, 1.0));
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

        vec3 shallowCol = mix(vec3(0.20, 0.74, 0.78), vec3(0.09, 0.28, 0.42), uNightFactor * 0.8);
        vec3 deepCol    = mix(vec3(0.07, 0.38, 0.58), vec3(0.04, 0.14, 0.28), uNightFactor * 0.8);
        vec3 col = mix(shallowCol, deepCol, smoothstep(0.12, 0.75, depth));
        col = mix(col, uSkyColor, 0.14 + ripple * 0.05);

        float shoreFoam = (1.0 - smoothstep(0.08, 0.22 + ripple * 0.025, depth)) * smoothstep(0.02, 0.09, depth);
        vec3 foamCol = mix(vec3(0.96, 0.98, 0.96), vec3(0.66, 0.76, 0.90), uNightFactor * 0.72);
        col = mix(col, foamCol, clamp(shoreFoam * 0.92, 0.0, 1.0));

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float alpha = mix(0.82, 0.96, clamp(fogFactor, 0.0, 1.0)) * smoothstep(0.025, 0.11, depth);
        gl_FragColor = vec4(col, alpha);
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

import * as THREE from 'three';
import { ATMOSPHERE_GRADE_UNIFORMS, LINEAR_GRADE_FUNC_GLSL } from './atmosphereGrade';

export interface SkyUniforms {
  uSunDir: { value: THREE.Vector3 };
  uTime: { value: number };
  uNadirColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uMidSkyColor: { value: THREE.Color };
  uZenithColor: { value: THREE.Color };
  uSunGlowColor: { value: THREE.Color };
  uNightFactor: { value: number };
  uCloudCover: { value: number };
  uGradeShadowTint: { value: THREE.Color };
  uGradeHighlightTint: { value: THREE.Color };
  uGradeStrength: { value: number };
}

/**
 * Next-Gen stylized dynamic sky dome supporting Dawn -> Midday -> Golden Hour -> Twilight -> Starry Night
 * with multi-layered atmospheric gradient, radiant sun halo, glowing crescent moon aura,
 * and soft painterly multi-layer clouds in 1 draw call.
 */
export function createSkyDome(sunDirection: THREE.Vector3): {
  mesh: THREE.Mesh;
  uniforms: SkyUniforms;
} {
  const uniforms: SkyUniforms = {
    uSunDir: { value: sunDirection.clone().normalize() },
    uTime: { value: 0 },
    uNadirColor: { value: new THREE.Color(0xcabca4) },
    uHorizonColor: { value: new THREE.Color(0xf7dfba) },
    uMidSkyColor: { value: new THREE.Color(0x6db9eb) },
    uZenithColor: { value: new THREE.Color(0x2768c4) },
    uSunGlowColor: { value: new THREE.Color(0xffd27a) },
    uNightFactor: { value: 0 },
    uCloudCover: { value: 0 },
    uGradeShadowTint: ATMOSPHERE_GRADE_UNIFORMS.uGradeShadowTint,
    uGradeHighlightTint: ATMOSPHERE_GRADE_UNIFORMS.uGradeHighlightTint,
    uGradeStrength: ATMOSPHERE_GRADE_UNIFORMS.uGradeStrength,
  };

  const geometry = new THREE.SphereGeometry(260, 28, 18);
  const material = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uNadirColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uMidSkyColor;
      uniform vec3 uZenithColor;
      uniform vec3 uSunGlowColor;
      uniform float uNightFactor;
      uniform float uCloudCover;
      varying vec3 vWorldDir;
      ${LINEAR_GRADE_FUNC_GLSL}

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float cloudFbm(vec2 p) {
        float v = 0.0;
        v += 0.54 * vnoise(p);
        v += 0.30 * vnoise(p * 2.11 + vec2(3.7, 1.9));
        v += 0.16 * vnoise(p * 4.23 + vec2(7.1, 5.3));
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, -0.25, 1.0);

        // Soft 5-band painterly atmospheric gradient (nadir -> horizon -> warm lower belt -> mid -> zenith)
        vec3 lowerBelt = mix(uHorizonColor, uMidSkyColor, 0.42);
        vec3 sky = mix(uHorizonColor, lowerBelt, smoothstep(0.0, 0.14, h));
        sky = mix(sky, uMidSkyColor, smoothstep(0.11, 0.38, h));
        sky = mix(sky, uZenithColor, smoothstep(0.30, 0.88, h));
        sky = mix(uNadirColor, sky, smoothstep(-0.16, 0.015, h));

        // Radiant sun atmospheric scatter & multi-ring halo
        vec3 sunDir = normalize(uSunDir);
        float sunAbove = smoothstep(-0.14, 0.09, sunDir.y);
        float sunDot = max(dot(dir, sunDir), 0.0);
        float horizonGlowBand = (1.0 - smoothstep(0.0, 0.34, abs(h))) * pow(sunDot, 2.2) * (1.0 - uNightFactor * 0.75);
        sky += uSunGlowColor * horizonGlowBand * 0.14;
        // Broad golden Mie halo + soft inner solar corona (kept well below blowout)
        sky += uSunGlowColor * pow(sunDot, 4.2) * 0.14 * (0.28 + 0.72 * sunAbove);
        sky += mix(uSunGlowColor, vec3(0.95, 0.89, 0.76), 0.50) * pow(sunDot, 24.0) * 0.18 * sunAbove;
        sky += vec3(0.96, 0.92, 0.82) * pow(sunDot, 110.0) * 0.26 * sunAbove;

        float sunDisc = smoothstep(0.9964, 0.9986, sunDot) * sunAbove;
        sky = mix(sky, vec3(1.06, 0.99, 0.86), sunDisc);

        // Glowing crescent moon with pearlescent lunar aura & halo ring opposite the sun at night
        vec3 moonDir = -sunDir;
        float moonVis = uNightFactor * smoothstep(-0.06, 0.10, moonDir.y);
        if (moonVis > 0.01) {
          float moonDot = max(dot(dir, moonDir), 0.0);
          sky += vec3(0.42, 0.62, 0.92) * pow(moonDot, 7.5) * 0.20 * moonVis;
          sky += vec3(0.68, 0.82, 0.96) * pow(moonDot, 36.0) * 0.26 * moonVis;
          float disc = smoothstep(0.9956, 0.9969, moonDot);
          vec3 biteDir = normalize(moonDir + vec3(0.034, 0.022, 0.0));
          float bite = smoothstep(0.9960, 0.9971, max(dot(dir, biteDir), 0.0));
          float crescent = clamp(disc - bite, 0.0, 1.0) * moonVis;
          sky += vec3(0.20, 0.30, 0.48) * disc * 0.20 * moonVis;
          sky = mix(sky, vec3(0.90, 0.94, 0.98), crescent);
        }

        // Soft multi-layered stylized high-altitude clouds
        if (dir.y > 0.03) {
          float altFade = smoothstep(0.03, 0.20, dir.y) * (1.0 - smoothstep(0.72, 0.97, dir.y));
          vec2 uv1 = dir.xz / (dir.y + 0.24) * 1.28;
          uv1.x += uTime * 0.011;
          uv1.y -= uTime * 0.004;
          float c1 = cloudFbm(uv1);
          float thresh = mix(0.53, 0.43, clamp(uCloudCover, 0.0, 1.0));
          float mask1 = smoothstep(thresh, thresh + 0.21, c1) * altFade;

          vec2 uv2 = dir.xz / (dir.y + 0.38) * 1.95;
          uv2.x -= uTime * 0.006;
          uv2.y += uTime * 0.007;
          float c2 = cloudFbm(uv2 + vec2(4.2, -2.7));
          float mask2 = smoothstep(0.58, 0.80, c2) * altFade * 0.48;

          vec3 dayCloud = mix(vec3(0.64, 0.62, 0.59), uSunGlowColor * 0.78, pow(sunDot, 2.2) * 0.48);
          vec3 cloudShadow = mix(uMidSkyColor * 0.80, uHorizonColor * 0.84, 0.42);
          vec3 litCloud1 = mix(cloudShadow, dayCloud, smoothstep(thresh, thresh + 0.26, c1));
          vec3 nightCloud = mix(vec3(0.18, 0.26, 0.44), vec3(0.34, 0.46, 0.68), pow(max(dot(dir, moonDir), 0.0), 4.0) * 0.6);
          vec3 finalCloud = mix(litCloud1, nightCloud, uNightFactor * 0.85);

          float combinedMask = clamp(mask1 + mask2 * (1.0 - mask1 * 0.6), 0.0, 1.0);
          sky = mix(sky, finalCloud, combinedMask * mix(0.76, 0.40, uNightFactor));
        }

        // Soft horizon mist lock so exponential fog fuses seamlessly with sky dome
        float fogLock = 1.0 - smoothstep(-0.025, 0.09, dir.y);
        sky = mix(sky, uHorizonColor, fogLock * 0.86);

        gl_FragColor = vec4(applyWindcrestGrade(sky), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, uniforms };
}

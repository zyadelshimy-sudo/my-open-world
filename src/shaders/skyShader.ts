import * as THREE from 'three';

export interface SkyUniforms {
  uSunDir: { value: THREE.Vector3 };
  uTime: { value: number };
  uNadirColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uMidSkyColor: { value: THREE.Color };
  uZenithColor: { value: THREE.Color };
  uSunGlowColor: { value: THREE.Color };
  uNightFactor: { value: number };
}

/**
 * Stylized dynamic sky dome supporting Dawn -> Midday -> Golden Hour -> Twilight -> Starry Night
 * with warm sun scattering, glowing crescent moon, and soft painterly drifting clouds in 1 draw call.
 */
export function createSkyDome(sunDirection: THREE.Vector3): {
  mesh: THREE.Mesh;
  uniforms: SkyUniforms;
} {
  const uniforms: SkyUniforms = {
    uSunDir: { value: sunDirection.clone().normalize() },
    uTime: { value: 0 },
    uNadirColor: { value: new THREE.Color(0xc9c7b5) },
    uHorizonColor: { value: new THREE.Color(0xefe1c4) },
    uMidSkyColor: { value: new THREE.Color(0x7ec3e7) },
    uZenithColor: { value: new THREE.Color(0x387cc9) },
    uSunGlowColor: { value: new THREE.Color(0xffd98f) },
    uNightFactor: { value: 0 },
  };

  const geometry = new THREE.SphereGeometry(260, 24, 16);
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
      varying vec3 vWorldDir;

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
        v += 0.55 * vnoise(p);
        v += 0.30 * vnoise(p * 2.13 + vec2(3.7, 1.9));
        v += 0.15 * vnoise(p * 4.21 + vec2(7.1, 5.3));
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, -0.2, 1.0);

        vec3 sky = mix(uHorizonColor, uMidSkyColor, smoothstep(0.0, 0.30, h));
        sky = mix(sky, uZenithColor, smoothstep(0.24, 0.86, h));
        sky = mix(uNadirColor, sky, smoothstep(-0.15, 0.02, h));

        // Sun glow & crisp disc (fades cleanly as sun dips below horizon)
        vec3 sunDir = normalize(uSunDir);
        float sunAbove = smoothstep(-0.12, 0.08, sunDir.y);
        float sunDot = max(dot(dir, sunDir), 0.0);
        sky += uSunGlowColor * pow(sunDot, 4.5) * 0.30 * (0.25 + 0.75 * sunAbove);
        sky += vec3(1.0, 0.95, 0.82) * pow(sunDot, 44.0) * 0.48 * sunAbove;

        float sunDisc = smoothstep(0.9965, 0.9985, sunDot) * sunAbove;
        sky = mix(sky, vec3(1.0, 0.99, 0.92), sunDisc);

        // Glowing crescent moon opposite the sun at night
        vec3 moonDir = -sunDir;
        float moonVis = uNightFactor * smoothstep(-0.05, 0.12, moonDir.y);
        if (moonVis > 0.01) {
          float moonDot = max(dot(dir, moonDir), 0.0);
          // Soft lunar halo
          sky += vec3(0.55, 0.72, 1.0) * pow(moonDot, 12.0) * 0.22 * moonVis;
          // Crescent mask using shifted secondary dot product
          float disc = smoothstep(0.9962, 0.9972, moonDot);
          vec3 biteDir = normalize(moonDir + vec3(0.032, 0.022, 0.0));
          float bite = smoothstep(0.9965, 0.9974, max(dot(dir, biteDir), 0.0));
          float crescent = clamp(disc - bite, 0.0, 1.0) * moonVis;
          sky = mix(sky, vec3(0.94, 0.97, 1.0), crescent);
        }

        // Soft stylized high-altitude clouds
        if (dir.y > 0.04) {
          vec2 uv = dir.xz / (dir.y + 0.22) * 1.35;
          uv.x += uTime * 0.012;
          uv.y -= uTime * 0.005;
          float c = cloudFbm(uv);
          float cloudMask = smoothstep(0.54, 0.74, c) * smoothstep(0.04, 0.22, dir.y) * (1.0 - smoothstep(0.72, 0.96, dir.y));
          vec3 dayCloud = mix(vec3(0.98, 0.96, 0.92), uSunGlowColor, pow(sunDot, 2.0) * 0.45);
          vec3 nightCloud = vec3(0.16, 0.21, 0.34);
          vec3 cloudLit = mix(dayCloud, nightCloud, uNightFactor * 0.88);
          sky = mix(sky, cloudLit, cloudMask * mix(0.76, 0.34, uNightFactor));
        }

        // Horizon mist lock so exponential fog fuses seamlessly with sky
        float fogLock = 1.0 - smoothstep(-0.02, 0.08, dir.y);
        sky = mix(sky, uHorizonColor, fogLock * 0.85);

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, uniforms };
}

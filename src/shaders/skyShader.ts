import * as THREE from 'three';

/**
 * Stylized gradient sky dome inspired by Breath of the Wild and Sable:
 * Rich azure zenith, sunlit warm cream-apricot horizon, glowing sun disc,
 * and soft painterly drifting clouds in a single draw call.
 */
export function createSkyDome(sunDirection: THREE.Vector3): {
  mesh: THREE.Mesh;
  uniforms: {
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
  };
} {
  const uniforms = {
    uSunDir: { value: sunDirection.clone().normalize() },
    uTime: { value: 0 },
  };

  const geometry = new THREE.SphereGeometry(260, 24, 16);
  const material = new THREE.ShaderMaterial({
    uniforms,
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
      varying vec3 vWorldDir;

      // Fast 2D value noise for soft painterly sky clouds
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

        // Cohesive golden-hour sky gradient matching horizon fog (#efe1c4)
        vec3 nadirColor   = vec3(0.79, 0.78, 0.71);
        vec3 horizonColor = vec3(0.937, 0.882, 0.769); // #efe1c4
        vec3 midSkyColor  = vec3(0.495, 0.765, 0.905); // Breezy sunlit cerulean
        vec3 zenithColor  = vec3(0.220, 0.485, 0.790); // Rich azure

        vec3 sky = mix(horizonColor, midSkyColor, smoothstep(0.0, 0.30, h));
        sky = mix(sky, zenithColor, smoothstep(0.24, 0.86, h));
        sky = mix(nadirColor, sky, smoothstep(-0.15, 0.02, h));

        // Warm golden-hour atmospheric scattering around sun
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        vec3 sunGlowColor = vec3(1.0, 0.85, 0.56);
        sky += sunGlowColor * pow(sunDot, 4.5) * 0.30;
        sky += vec3(1.0, 0.95, 0.82) * pow(sunDot, 44.0) * 0.48;

        // Crisp stylized sun disc
        float sunDisc = smoothstep(0.9965, 0.9985, sunDot);
        sky = mix(sky, vec3(1.0, 0.99, 0.92), sunDisc);

        // Soft stylized high-altitude clouds
        if (dir.y > 0.04) {
          vec2 uv = dir.xz / (dir.y + 0.22) * 1.35;
          uv.x += uTime * 0.012;
          uv.y -= uTime * 0.005;
          float c = cloudFbm(uv);
          float cloudMask = smoothstep(0.54, 0.74, c) * smoothstep(0.04, 0.22, dir.y) * (1.0 - smoothstep(0.72, 0.96, dir.y));
          vec3 cloudLit = mix(vec3(0.98, 0.96, 0.92), vec3(1.0, 0.94, 0.82), pow(sunDot, 2.0));
          sky = mix(sky, cloudLit, cloudMask * 0.78);
        }

        // Subtle horizon mist lock so fog seamlessly fuses with sky
        float fogLock = 1.0 - smoothstep(-0.02, 0.08, dir.y);
        sky = mix(sky, horizonColor, fogLock * 0.85);

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, uniforms };
}

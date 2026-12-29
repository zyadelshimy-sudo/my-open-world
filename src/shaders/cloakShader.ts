import * as THREE from 'three';
import { FRESNEL_RIM_UNIFORMS } from './fresnelRim';

export interface CloakUniforms {
  uTime: { value: number };
  uFlow: { value: number };
  uTrailPitch: { value: number };
  uTurnSway: { value: number };
  uPrimaryColor: { value: THREE.Color };
  uTrimColor: { value: THREE.Color };
  uEmissiveColor: { value: THREE.Color };
  uEmissiveIntensity: { value: number };
  uRimColor: { value: THREE.Color };
  uRimStrength: { value: number };
}

export interface CloakShaderHandle {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  uniforms: CloakUniforms;
}

/**
 * Stylized multi-segment Wind-Cloak / Scarf attached to the explorer's shoulders.
 * Uses a single lightweight GPU vertex wave shader (1 draw call, ~120 triangles, zero allocations)
 * that matches the current Glider Wing color tier and ripples/trails dynamically with
 * speed, gliding, grappling, wall-running, and hoverboard boosts.
 */
export function createWindCloak(): CloakShaderHandle {
  const segX = 6;
  const segY = 10;
  const cols = segX + 1;
  const rows = segY + 1;

  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const normals = new Float32Array(cols * rows * 3);
  const indices: number[] = [];

  for (let iy = 0; iy < rows; iy++) {
    const v = iy / segY; // 0 = shoulder collar, 1 = flowing hem tip
    // Taper gently across shoulders -> mid flare -> stylized swallowtail scarf tip
    const halfW = v < 0.22
      ? 0.25 + v * 0.35
      : v < 0.72
        ? 0.327 + (v - 0.22) * 0.14
        : 0.397 - (v - 0.72) * 0.56;

    // Stylized slight V-notch at the bottom hem center
    const baseLen = 1.04;
    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX; // 0..1 left to right
      const s = u * 2 - 1; // -1..1
      const idx = iy * cols + ix;

      // Wrap collar slightly forward around the shoulders at top (v near 0)
      const collarWrapZ = (1 - Math.min(1, v * 3.5)) * (0.09 - Math.abs(s) * 0.09);
      const notchLift = v > 0.78 ? (1 - Math.abs(s)) * (v - 0.78) * 0.42 : 0;
      const drapeArch = -Math.abs(s) * 0.04 * (1 - v);

      positions[idx * 3] = s * halfW;
      positions[idx * 3 + 1] = -v * baseLen + notchLift + drapeArch;
      positions[idx * 3 + 2] = -0.06 - v * 0.14 + collarWrapZ;

      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;

      normals[idx * 3] = s * 0.18;
      normals[idx * 3 + 1] = 0.12;
      normals[idx * 3 + 2] = -0.97;
    }
  }

  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = (iy + 1) * cols + ix;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const uniforms: CloakUniforms = {
    uTime: { value: 0 },
    uFlow: { value: 0.22 },
    uTrailPitch: { value: 0.18 },
    uTurnSway: { value: 0 },
    uPrimaryColor: { value: new THREE.Color(0x961a18) },
    uTrimColor: { value: new THREE.Color(0xe8d8b8) },
    uEmissiveColor: { value: new THREE.Color(0x000000) },
    uEmissiveIntensity: { value: 0.0 },
    uRimColor: FRESNEL_RIM_UNIFORMS.uRimColor,
    uRimStrength: FRESNEL_RIM_UNIFORMS.uRimStrength,
  };

  const material = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uFlow;
      uniform float uTrailPitch;
      uniform float uTurnSway;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying float vRipple;

      void main() {
        vUv = uv;
        float v = uv.y; // 0 = pinned at shoulders, 1 = free hem
        float flex = v * v;

        vec3 p = position;

        // Smooth angular trailing behind shoulders based on speed, gliding, grappling, boost
        float len = max(0.001, -p.y);
        float pitch = uTrailPitch * smoothstep(0.06, 0.92, v);
        float sinP = sin(pitch);
        float cosP = cos(pitch);
        float baseZ = p.z;
        p.y = -len * cosP;
        p.z = baseZ - len * sinP;

        // Multi-frequency traveling wind cloth ripples flowing collar -> hem
        float waveSpeed = 4.6 + uFlow * 7.2;
        float waveA = sin(v * 7.8 - uTime * waveSpeed + uv.x * 2.4);
        float waveB = cos(v * 13.5 - uTime * (waveSpeed * 1.45) - uv.x * 4.2);
        float amp = (0.032 + uFlow * 0.095) * flex;

        p.z += (waveA * 0.72 + waveB * 0.28) * amp;
        p.y += (waveA * 0.28) * amp * sinP;
        // Side-to-side flutter & turn/wall-run inertia sway
        p.x += (sin(v * 6.2 - uTime * (waveSpeed * 0.85)) * 0.045 * uFlow + uTurnSway * 0.58) * flex;

        vRipple = waveA * 0.5 + 0.5;

        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        vViewPos = -mvPosition.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uPrimaryColor;
      uniform vec3 uTrimColor;
      uniform vec3 uEmissiveColor;
      uniform float uEmissiveIntensity;
      uniform vec3 uRimColor;
      uniform float uRimStrength;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying float vRipple;

      void main() {
        // Stylized woven scarf band & glowing trim border along hem and side edges
        float hemBand = smoothstep(0.80, 0.85, vUv.y);
        float runeStripe = smoothstep(0.67, 0.70, vUv.y) * (1.0 - smoothstep(0.73, 0.76, vUv.y));
        float edgeTrim = smoothstep(0.41, 0.47, abs(vUv.x - 0.5));
        float trimMask = clamp(max(hemBand, max(runeStripe * 0.85, edgeTrim * 0.65)), 0.0, 1.0);

        vec3 baseCol = mix(uPrimaryColor, uTrimColor, trimMask);

        // Soft top-down sky illumination + subtle cloth fold shading
        vec3 n = normalize(gl_FrontFacing ? vNormalView : -vNormalView);
        vec3 vDir = normalize(vViewPos);
        float topShade = 0.76 + 0.24 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
        float foldShade = 0.88 + 0.14 * vRipple;
        float fresnel = pow(1.0 - clamp(abs(dot(n, vDir)), 0.0, 1.0), 2.4);

        vec3 col = baseCol * topShade * foldShade;
        col += uEmissiveColor * (uEmissiveIntensity * (0.28 + trimMask * 0.72));
        col += uRimColor * fresnel * (0.22 + uRimStrength * 0.75);

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { geometry, material, uniforms };
}

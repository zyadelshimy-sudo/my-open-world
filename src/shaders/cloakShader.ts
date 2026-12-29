import * as THREE from 'three';
import { FRESNEL_RIM_UNIFORMS } from './fresnelRim';

export interface CloakUniforms {
  uTime: { value: number };
  uFlow: { value: number };
  uWind: { value: number };
  uVertVel: { value: number };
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
 * Narrower, mid-thigh flowing Wind-Cloak attached to the explorer's upper back (`chestCloakSocket`).
 * Uses a single lightweight GPU vertex wave shader (1 draw call, 192 triangles, zero allocations)
 * that matches the current Glider Wing color tier and sways dynamically with ambient wind,
 * running/gliding/hoverboard speed, vertical velocity, and turn inertia without hiding the body.
 */
export function createWindCloak(): CloakShaderHandle {
  const segX = 8;
  const segY = 12;
  const cols = segX + 1;
  const rows = segY + 1;

  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const normals = new Float32Array(cols * rows * 3);
  const indices: number[] = [];

  // Narrower silhouette & mid-thigh drape (0.62m long from collar y≈1.42 down to hem y≈0.80)
  const baseLen = 0.62;
  for (let iy = 0; iy < rows; iy++) {
    const v = iy / segY; // 0 = upper-back collar pin, 1 = flowing hem tip
    const halfW = v < 0.25
      ? 0.11 + v * 0.16
      : v < 0.72
        ? 0.15 + (v - 0.25) * 0.068
        : 0.182 - (v - 0.72) * 0.17;

    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX; // 0..1 left to right
      const s = u * 2 - 1; // -1..1
      const idx = iy * cols + ix;

      // Subtle rounded drape hugging the pack edges so nothing juts out stiffly
      const curveBack = (1 - s * s) * (0.025 + v * 0.02);
      const notchLift = v > 0.80 ? (1 - Math.abs(s)) * (v - 0.80) * 0.26 : 0;
      const sideLift = -Math.abs(s) * 0.02 * (1 - v);

      positions[idx * 3] = s * halfW;
      positions[idx * 3 + 1] = -v * baseLen + notchLift + sideLift;
      positions[idx * 3 + 2] = -0.015 - v * 0.045 - curveBack;

      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;

      normals[idx * 3] = s * 0.28;
      normals[idx * 3 + 1] = 0.08;
      normals[idx * 3 + 2] = -0.95;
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
    uWind: { value: 1.0 },
    uVertVel: { value: 0.0 },
    uTrailPitch: { value: 0.14 },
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
      uniform float uWind;
      uniform float uVertVel;
      uniform float uTrailPitch;
      uniform float uTurnSway;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying float vRipple;

      void main() {
        vUv = uv;
        float v = uv.y; // 0 = pinned at shoulders/pack, 1 = free hem
        float flex = v * v;
        float windFactor = clamp(uWind, 0.5, 2.5);

        vec3 p = position;

        // Smooth angular trailing behind shoulders based on speed, gliding, grappling, boost & falling lift
        float len = max(0.001, -p.y);
        float fallLift = clamp(-uVertVel * 0.055, -0.18, 0.62);
        float breezeLift = (windFactor - 0.85) * 0.14 + sin(uTime * 1.4) * 0.05 * windFactor;
        float pitch = clamp(uTrailPitch + fallLift + breezeLift, -0.05, 1.42) * smoothstep(0.05, 0.96, v);
        float sinP = sin(pitch);
        float cosP = cos(pitch);
        float baseZ = p.z;
        p.y = -len * cosP;
        p.z = baseZ - len * sinP;

        // Multi-frequency traveling wind cloth ripples flowing collar -> hem
        float waveSpeed = 3.8 + uFlow * 6.8 + windFactor * 1.4;
        float waveA = sin(v * 8.4 - uTime * waveSpeed + uv.x * 3.1);
        float waveB = cos(v * 14.5 - uTime * (waveSpeed * 1.48) - uv.x * 4.8);
        float amp = (0.022 + uFlow * 0.068 + (windFactor - 0.8) * 0.022) * flex;

        p.z += (waveA * 0.72 + waveB * 0.28) * amp;
        p.y += (waveA * 0.26) * amp * sinP;
        // Organic side-to-side breeze flutter & turn/wall-run inertia sway
        float gustSide = sin(uTime * 1.9 + v * 3.6) * 0.028 * windFactor;
        float flutter = sin(v * 6.8 - uTime * (waveSpeed * 0.82)) * (0.026 + 0.032 * uFlow);
        p.x += (gustSide + flutter + uTurnSway * 0.42) * flex;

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
        // Slimmer woven hem band & delicate edge piping
        float hemBand = smoothstep(0.84, 0.89, vUv.y);
        float runeStripe = smoothstep(0.70, 0.73, vUv.y) * (1.0 - smoothstep(0.75, 0.78, vUv.y));
        float edgeTrim = smoothstep(0.43, 0.48, abs(vUv.x - 0.5));
        float trimMask = clamp(max(hemBand, max(runeStripe * 0.75, edgeTrim * 0.55)), 0.0, 1.0);

        vec3 baseCol = mix(uPrimaryColor, uTrimColor, trimMask);

        vec3 n = normalize(gl_FrontFacing ? vNormalView : -vNormalView);
        vec3 vDir = normalize(vViewPos);
        float topShade = 0.76 + 0.24 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
        float foldShade = 0.86 + 0.16 * vRipple;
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

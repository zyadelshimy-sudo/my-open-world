import * as THREE from 'three';

/**
 * Named PBR texture generation constants (Phase 2).
 * All linear albedos are clamped <= MAX_LINEAR_ALBEDO (snow <= MAX_SNOW_LINEAR_ALBEDO)
 * so sunlit snow and sandstone stay strictly below the 1.2 HDR bloom threshold.
 */
export const GROUND_ARRAY_SIZE = 256;
export const HERO_PBR_SIZE = 512;
export const SECONDARY_PBR_SIZE = 256;
export const MAX_TERRAIN_ANISOTROPY = 4;
export const MAX_LINEAR_ALBEDO = 0.80;
export const MAX_SNOW_LINEAR_ALBEDO = 0.78;

export interface PbrMaterialMaps {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  aoRoughMap: THREE.DataTexture;
}

export interface ProceduralTextureSet {
  // Legacy-compatible aliases pointing to upgraded single-height-field PBR maps
  stoneMap: THREE.DataTexture;
  stoneBump: THREE.DataTexture; // Alias for stoneNormal (kept only if referenced)
  stoneNormal: THREE.DataTexture;
  stoneRoughness: THREE.DataTexture; // Alias for stoneAoRough (packed R=AO, G=Roughness)
  stoneAoRough: THREE.DataTexture;

  sunstoneMap: THREE.DataTexture;
  sunstoneNormal: THREE.DataTexture;
  sunstoneAoRough: THREE.DataTexture;

  cliffMap: THREE.DataTexture;
  cliffNormal: THREE.DataTexture;
  cliffAoRough: THREE.DataTexture;

  roofMap: THREE.DataTexture;
  roofBump: THREE.DataTexture;
  roofNormal: THREE.DataTexture;
  roofAoRough: THREE.DataTexture;

  woodMap: THREE.DataTexture;
  woodBump: THREE.DataTexture;
  woodNormal: THREE.DataTexture;
  woodAoRough: THREE.DataTexture;

  // 5-layer ground DataArrayTextures: [0=grass, 1=dirt, 2=sand, 3=cliffRock, 4=snow]
  groundAlbedoArray: THREE.DataArrayTexture;
  groundNormalArray: THREE.DataArrayTexture;
  groundAoRoughArray: THREE.DataArrayTexture;

  // Lightweight fallback map for Performance Lambert terrain
  terrainDetailMap: THREE.DataTexture;
  terrainBump: THREE.DataTexture;

  contactShadowMap: THREE.CanvasTexture;
  pollenMap: THREE.CanvasTexture;

  loadTimeMs: number;
  setMaxAnisotropy: (rendererMax: number) => void;
  restoreAfterContextLoss: () => void;
  dispose: () => void;
}

// ---------- Fast deterministic periodic value noise & fBM ----------

function hash2Periodic(ix: number, iy: number, period: number, seed: number): number {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  let h = (Math.imul(px, 374761393) + Math.imul(py, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function periodicNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = x | 0;
  const iy = y | 0;
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const p = period;
  const x0 = ((ix % p) + p) % p;
  const y0 = ((iy % p) + p) % p;
  const x1 = x0 + 1 === p ? 0 : x0 + 1;
  const y1 = y0 + 1 === p ? 0 : y0 + 1;
  const sSeed = Math.imul(seed, 1442695041);
  const mx0 = Math.imul(x0, 374761393);
  const mx1 = Math.imul(x1, 374761393);
  const my0 = Math.imul(y0, 668265263);
  const my1 = Math.imul(y1, 668265263);

  let h = (mx0 + my0 + sSeed) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); const n00 = ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
  h = (mx1 + my0 + sSeed) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); const n10 = ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
  h = (mx0 + my1 + sSeed) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); const n01 = ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
  h = (mx1 + my1 + sSeed) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); const n11 = ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function periodicFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += periodicNoise(u, v, p, seed + o * 97) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

const SRGB_LUT_SIZE = 2048;
const LINEAR_TO_SRGB_LUT = new Uint8Array(SRGB_LUT_SIZE + 1);
for (let i = 0; i <= SRGB_LUT_SIZE; i++) {
  const c = i / SRGB_LUT_SIZE;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  const b = Math.round(s * 255);
  LINEAR_TO_SRGB_LUT[i] = b < 0 ? 0 : b > 255 ? 255 : b;
}

function linearToSrgbByte(lin: number, maxLin = MAX_LINEAR_ALBEDO): number {
  const c = lin < 0 ? 0 : lin > maxLin ? maxLin : lin;
  return LINEAR_TO_SRGB_LUT[(c * SRGB_LUT_SIZE + 0.5) | 0];
}

function byteClamp(v: number): number {
  const b = Math.round(v * 255);
  return b < 0 ? 0 : b > 255 ? 255 : b;
}

function smoothstepJS(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(0.00001, e1 - e0)));
  return t * t * (3 - 2 * t);
}

interface RawPbrLayer {
  size: number;
  albedo: Uint8Array;
  normal: Uint8Array;
  aoRough: Uint8Array;
}

/**
 * Computes a seamless toroidal 3x3 Sobel normal map directly from the shared height field
 * so crevices, mortar grooves, cracks, and grain always align pixel-for-pixel.
 */
function buildNormalFromHeight(height: Float32Array, size: number, strength: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const sample = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      const nx = -dx * invLen;
      const ny = dy * invLen;
      const nz = dz * invLen;
      const idx = (y * size + x) * 4;
      out[idx] = byteClamp(nx * 0.5 + 0.5);
      out[idx + 1] = byteClamp(ny * 0.5 + 0.5);
      out[idx + 2] = byteClamp(nz * 0.5 + 0.5);
      out[idx + 3] = 255;
    }
  }
  return out;
}

function downsampleLayer(src: RawPbrLayer, targetSize: number): RawPbrLayer {
  if (src.size === targetSize) return src;
  const step = src.size / targetSize;
  const albedo = new Uint8Array(targetSize * targetSize * 4);
  const normal = new Uint8Array(targetSize * targetSize * 4);
  const aoRough = new Uint8Array(targetSize * targetSize * 4);
  const samples = step * step;

  for (let y = 0; y < targetSize; y++) {
    for (let x = 0; x < targetSize; x++) {
      let ar = 0, ag = 0, ab = 0;
      let nx = 0, ny = 0, nz = 0;
      let ao = 0, rg = 0;
      for (let sy = 0; sy < step; sy++) {
        for (let sx = 0; sx < step; sx++) {
          const si = (((y * step + sy) * src.size) + (x * step + sx)) * 4;
          ar += src.albedo[si];
          ag += src.albedo[si + 1];
          ab += src.albedo[si + 2];
          nx += src.normal[si] - 127.5;
          ny += src.normal[si + 1] - 127.5;
          nz += src.normal[si + 2] - 127.5;
          ao += src.aoRough[si];
          rg += src.aoRough[si + 1];
        }
      }
      const di = (y * targetSize + x) * 4;
      albedo[di] = Math.round(ar / samples);
      albedo[di + 1] = Math.round(ag / samples);
      albedo[di + 2] = Math.round(ab / samples);
      albedo[di + 3] = 255;

      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      normal[di] = byteClamp((nx / nl) * 0.5 + 0.5);
      normal[di + 1] = byteClamp((ny / nl) * 0.5 + 0.5);
      normal[di + 2] = byteClamp((nz / nl) * 0.5 + 0.5);
      normal[di + 3] = 255;

      aoRough[di] = Math.round(ao / samples);
      aoRough[di + 1] = Math.round(rg / samples);
      aoRough[di + 2] = 0;
      aoRough[di + 3] = 255;
    }
  }
  return { size: targetSize, albedo, normal, aoRough };
}

function makeDataTex(
  data: Uint8Array,
  size: number,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = MAX_TERRAIN_ANISOTROPY;
  tex.needsUpdate = true;
  return tex;
}

function layerToMaps(layer: RawPbrLayer, repeatX = 1, repeatY = 1): PbrMaterialMaps {
  return {
    map: makeDataTex(layer.albedo, layer.size, true, repeatX, repeatY),
    normalMap: makeDataTex(layer.normal, layer.size, false, repeatX, repeatY),
    aoRoughMap: makeDataTex(layer.aoRough, layer.size, false, repeatX, repeatY),
  };
}

/** 1. Seamless Grass Turf (256x256) */
function buildGrassLayer(): RawPbrLayer {
  const size = GROUND_ARRAY_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm(u, v, 4, 3, 101);
      const clump = periodicFbm(u, v, 10, 2, 202);
      const blade = periodicNoise(u * 1.0 + v * 0.25, v * 2.0, 26, 303);
      const fine = periodicNoise(u, v, 48, 404);
      const hv = Math.max(0, Math.min(1, 0.25 + macro * 0.22 + clump * 0.24 + blade * 0.20 + fine * 0.09));
      const i = y * size + x;
      h[i] = hv;

      // Rich emerald-olive meadow turf (linear RGB <= 0.42 so sunlit grass looks natural under ACES)
      const dryMix = smoothstepJS(0.56, 0.86, macro);
      const r = (0.09 + hv * 0.08 + dryMix * 0.055);
      const g = (0.20 + hv * 0.17 + dryMix * 0.02);
      const b = (0.055 + hv * 0.035 + dryMix * 0.01);

      const p = i * 4;
      albedo[p] = linearToSrgbByte(r);
      albedo[p + 1] = linearToSrgbByte(g);
      albedo[p + 2] = linearToSrgbByte(b);
      albedo[p + 3] = 255;

      const ao = 0.62 + 0.38 * smoothstepJS(0.28, 0.82, hv);
      const rough = 0.86 - blade * 0.10 + (1 - ao) * 0.08;
      aoRough[p] = byteClamp(ao);
      aoRough[p + 1] = byteClamp(Math.max(0.68, Math.min(0.96, rough)));
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 2.3), aoRough };
}

/** 2. Seamless Packed Dirt & Pebbles (256x256) */
function buildDirtLayer(): RawPbrLayer {
  const size = GROUND_ARRAY_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const base = periodicFbm(u, v, 4, 3, 511);
      const clod = periodicFbm(u, v, 10, 2, 613);
      const gravelRaw = periodicNoise(u, v, 28, 719);
      const gravel = Math.pow(Math.max(0, gravelRaw * 1.1 - 0.1), 2.0);
      const grit = periodicNoise(u, v, 56, 823);
      const hv = Math.max(0, Math.min(1, base * 0.44 + clod * 0.28 + gravel * 0.18 + grit * 0.10));
      const i = y * size + x;
      h[i] = hv;

      const r = 0.23 + base * 0.14 + clod * 0.06 + gravel * 0.06 + (grit - 0.5) * 0.035;
      const g = 0.155 + base * 0.10 + clod * 0.04 + gravel * 0.045 + (grit - 0.5) * 0.025;
      const b = 0.095 + base * 0.055 + clod * 0.025 + gravel * 0.035;

      const p = i * 4;
      albedo[p] = linearToSrgbByte(r);
      albedo[p + 1] = linearToSrgbByte(g);
      albedo[p + 2] = linearToSrgbByte(b);
      albedo[p + 3] = 255;

      const ao = 0.68 + 0.32 * smoothstepJS(0.18, 0.85, hv);
      const rough = 0.94 - gravel * 0.12;
      aoRough[p] = byteClamp(ao);
      aoRough[p + 1] = byteClamp(Math.max(0.76, Math.min(0.98, rough)));
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 1.65), aoRough };
}

/** 3. Seamless Wind-Rippled Sand (256x256) */
function buildSandLayer(): RawPbrLayer {
  const size = GROUND_ARRAY_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const warp = periodicFbm(u, v, 3, 2, 811) * 0.85;
      const ripple = 0.5 + 0.5 * Math.sin((u * 3 + v * 2 + warp) * Math.PI * 2);
      const dune = periodicFbm(u, v, 4, 3, 907);
      const grain = periodicNoise(u, v, 48, 991);
      const sparkle = periodicNoise(u, v, 64, 997);
      const hv = Math.max(0, Math.min(1, dune * 0.62 + ripple * 0.16 + grain * 0.14 + sparkle * 0.08));
      const i = y * size + x;
      h[i] = hv;

      const r = 0.44 + hv * 0.16;
      const g = 0.35 + hv * 0.13;
      const b = 0.21 + hv * 0.09;
      const p = i * 4;
      albedo[p] = linearToSrgbByte(r);
      albedo[p + 1] = linearToSrgbByte(g);
      albedo[p + 2] = linearToSrgbByte(b);
      albedo[p + 3] = 255;

      const ao = 0.84 + 0.16 * smoothstepJS(0.18, 0.85, dune);
      const rough = sparkle > 0.93 ? 0.62 : 0.90 - ripple * 0.04;
      aoRough[p] = byteClamp(ao);
      aoRough[p + 1] = byteClamp(rough);
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 1.05), aoRough };
}

/** 4. Seamless Stratified Cliff Rock (512x512, downsampled to 256x256 for terrain array) */
function buildCliffRockLayer(): RawPbrLayer {
  const size = HERO_PBR_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const strataWarp = periodicFbm(u, v, 3, 2, 1201) * 0.24;
      const strata = 0.5 + 0.5 * Math.sin((v * 5.0 + strataWarp) * Math.PI * 2);
      const subStrata = 0.5 + 0.5 * Math.sin((v * 11.0 - strataWarp * 1.4) * Math.PI * 2);
      const body = periodicFbm(u, v, 6, 3, 1303);
      const fine = periodicFbm(u, v, 14, 2, 1409);
      const grain = periodicNoise(u, v, 48, 1511);

      const seam = Math.pow(1.0 - strata, 3.0) * 0.20;
      const hv = Math.max(0, Math.min(1, 0.22 + strata * 0.24 + subStrata * 0.09 + body * 0.26 + fine * 0.12 + grain * 0.07 - seam));
      const i = y * size + x;
      h[i] = hv;

      const shade = 0.17 + hv * 0.25 - seam * 0.12;
      const warm = strata * 0.032 + subStrata * 0.012;
      const p = i * 4;
      albedo[p] = linearToSrgbByte(shade + warm);
      albedo[p + 1] = linearToSrgbByte(shade + warm * 0.55);
      albedo[p + 2] = linearToSrgbByte(shade * 0.96);
      albedo[p + 3] = 255;

      const ao = (0.66 + 0.34 * smoothstepJS(0.15, 0.85, hv)) * (1.0 - seam * 0.45);
      const rough = 0.90 - strata * 0.08 + seam * 0.12 + (grain - 0.5) * 0.05;
      aoRough[p] = byteClamp(Math.max(0.42, ao));
      aoRough[p + 1] = byteClamp(Math.max(0.72, Math.min(0.98, rough)));
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 1.85), aoRough };
}

/** 5. Seamless Alpine Snow (256x256, strictly clamped <= MAX_SNOW_LINEAR_ALBEDO so it never blooms!) */
function buildSnowLayer(): RawPbrLayer {
  const size = GROUND_ARRAY_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const drift = periodicFbm(u, v, 3, 2, 1601);
      const crust = 0.5 + 0.5 * Math.sin((u * 2.0 + v * 2.0 + drift * 1.1) * Math.PI * 2);
      const micro = periodicNoise(u, v, 48, 1709);
      const glint = periodicNoise(u, v, 64, 1811);
      const hv = Math.max(0, Math.min(1, drift * 0.70 + crust * 0.14 + micro * 0.16));
      const i = y * size + x;
      h[i] = hv;

      // Subtle cool shadow trough -> soft off-white crest (never > 0.78 linear)
      const r = 0.50 + hv * 0.22;
      const g = 0.58 + hv * 0.18;
      const b = 0.66 + hv * 0.12;
      const p = i * 4;
      albedo[p] = linearToSrgbByte(r, MAX_SNOW_LINEAR_ALBEDO);
      albedo[p + 1] = linearToSrgbByte(g, MAX_SNOW_LINEAR_ALBEDO);
      albedo[p + 2] = linearToSrgbByte(b, MAX_SNOW_LINEAR_ALBEDO);
      albedo[p + 3] = 255;

      const ao = 0.84 + 0.16 * smoothstepJS(0.15, 0.85, hv);
      const rough = glint > 0.94 ? 0.36 : 0.78 - hv * 0.10;
      aoRough[p] = byteClamp(ao);
      aoRough[p + 1] = byteClamp(rough);
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 0.9), aoRough };
}

/** 6. Seamless Watchtower Ashlar Brick Masonry (512x512, single shared height field!) */
function buildWatchtowerBrickLayer(): RawPbrLayer {
  const size = HERO_PBR_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);
  const rows = 8;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const rv = rowF - rowIdx;
    const cols = rowIdx % 2 === 0 ? 4 : 5;
    const rowShift = rowIdx % 2 === 0 ? 0.0 : 0.37;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = (u + rowShift) * cols;
      const colIdx = Math.floor(colF);
      const cu = colF - colIdx;

      // Chiseled edge bevel & natural warm sandy mortar width
      const jitter = (periodicNoise(u, v, 16, 2111) - 0.5) * 0.024;
      const distX = Math.min(cu, 1.0 - cu);
      const distY = Math.min(rv, 1.0 - rv);
      const bevelX = smoothstepJS(0.016, 0.072, distX + jitter);
      const bevelY = smoothstepJS(0.026, 0.112, distY + jitter);
      const blockMask = bevelX * bevelY;

      const blockRand = hash2Periodic(colIdx, rowIdx, cols * rows, 2221);
      const stoneVar = (blockRand - 0.5) * 0.15;
      const grain = periodicFbm(u, v, 12, 2, 2333);
      const pit = smoothstepJS(0.70, 0.90, periodicNoise(u, v, 38, 2441));
      const crackRaw = Math.abs(periodicFbm(u, v, 9, 2, 2551) * 2.0 - 1.0);
      const crack = blockMask * (1.0 - smoothstepJS(0.010, 0.044, crackRaw)) * (blockRand > 0.62 ? 1.0 : 0.0);

      const hv = Math.max(
        0,
        Math.min(1, 0.24 + blockMask * (0.46 + stoneVar * 0.40 + grain * 0.20 - pit * 0.08) - crack * 0.20)
      );
      const i = y * size + x;
      h[i] = hv;

      // Subtle moss tucked strictly into lower mortar recesses
      const mortarFactor = 1.0 - blockMask;
      const mossPatch = mortarFactor * smoothstepJS(0.58, 0.82, periodicFbm(u, v, 7, 2, 2663)) * (1.0 - smoothstepJS(0.0, 0.42, rv));

      // Warm sandy limestone mortar + sunlit ashlar blocks (realistic, never ink-outlined)
      let r = 0.24 * (1 - blockMask) + (0.46 + stoneVar + (grain - 0.5) * 0.13 - pit * 0.07) * blockMask;
      let g = 0.21 * (1 - blockMask) + (0.40 + stoneVar * 0.9 + (grain - 0.5) * 0.11 - pit * 0.06) * blockMask;
      let b = 0.17 * (1 - blockMask) + (0.32 + stoneVar * 0.75 + (grain - 0.5) * 0.09 - pit * 0.05) * blockMask;

      r = r * (1 - mossPatch * 0.58) + 0.12 * mossPatch * 0.58;
      g = g * (1 - mossPatch * 0.58) + 0.23 * mossPatch * 0.58;
      b = b * (1 - mossPatch * 0.58) + 0.08 * mossPatch * 0.58;

      r *= 1.0 - crack * 0.24;
      g *= 1.0 - crack * 0.24;
      b *= 1.0 - crack * 0.24;

      const p = i * 4;
      albedo[p] = linearToSrgbByte(r);
      albedo[p + 1] = linearToSrgbByte(g);
      albedo[p + 2] = linearToSrgbByte(b);
      albedo[p + 3] = 255;

      const ao = (0.56 + 0.44 * blockMask) * (1.0 - crack * 0.28) * (1.0 - pit * 0.12);
      const rough = 0.78 + mortarFactor * 0.18 + mossPatch * 0.08 + (grain - 0.5) * 0.10;
      aoRough[p] = byteClamp(Math.max(0.42, ao));
      aoRough[p + 1] = byteClamp(Math.max(0.64, Math.min(0.98, rough)));
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 2.65), aoRough };
}

/** 7. Seamless Carved Sunstone Ruins Masonry (512x512, single shared height field!) */
function buildSunstoneRuinsLayer(): RawPbrLayer {
  const size = HERO_PBR_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);
  const rows = 6;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const rv = rowF - rowIdx;
    const cols = 3;
    const shift = (rowIdx % 2) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = (u + shift) * cols;
      const colIdx = Math.floor(colF);
      const cu = colF - colIdx;

      const windWarp = (periodicFbm(u, v, 8, 2, 3109) - 0.5) * 0.025;
      const distX = Math.min(cu, 1.0 - cu);
      const distY = Math.min(rv, 1.0 - rv);
      const blockMask = smoothstepJS(0.018, 0.068, distX + windWarp) * smoothstepJS(0.028, 0.10, distY + windWarp);

      const blockRand = hash2Periodic(colIdx, rowIdx, cols * rows, 3217);
      // Wind-eroded horizontal sandstone banding + subtle recessed carved band in alternate rows
      const band = 0.5 + 0.5 * Math.sin((v * 18.0 + periodicFbm(u, v, 4, 2, 3323) * 1.4) * Math.PI * 2);
      const groove = (rowIdx === 2 || rowIdx === 5)
        ? 1.0 - smoothstepJS(0.06, 0.11, Math.abs(rv - 0.5)) * 0.85
        : 1.0;
      const grain = periodicNoise(u, v, 42, 3433);
      const hv = Math.max(0, Math.min(1, 0.12 + blockMask * (0.58 + band * 0.16 + grain * 0.08 + (blockRand - 0.5) * 0.12) * groove));

      const i = y * size + x;
      h[i] = hv;

      // Golden ochre sandstone capped well below bloom (linear <= 0.68)
      const baseMix = 0.42 + (blockRand - 0.5) * 0.12 + (band - 0.5) * 0.10;
      const r = (0.16 * (1 - blockMask) + (baseMix * 1.24) * blockMask) * (0.65 + 0.35 * groove);
      const g = (0.095 * (1 - blockMask) + (baseMix * 0.80) * blockMask) * (0.65 + 0.35 * groove);
      const b = (0.055 * (1 - blockMask) + (baseMix * 0.44) * blockMask) * (0.65 + 0.35 * groove);

      const p = i * 4;
      albedo[p] = linearToSrgbByte(r, 0.72);
      albedo[p + 1] = linearToSrgbByte(g, 0.72);
      albedo[p + 2] = linearToSrgbByte(b, 0.72);
      albedo[p + 3] = 255;

      const ao = (0.36 + 0.64 * blockMask) * (0.55 + 0.45 * groove);
      const rough = 0.80 + (1 - blockMask) * 0.16 + (grain - 0.5) * 0.08;
      aoRough[p] = byteClamp(Math.max(0.24, ao));
      aoRough[p + 1] = byteClamp(Math.max(0.68, Math.min(0.98, rough)));
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 3.9), aoRough };
}

/** 8. Seamless Weathered Timber Planks (256x256, single shared height field!) */
function buildWoodLayer(): RawPbrLayer {
  const size = SECONDARY_PBR_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);
  const planks = 6;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const plankF = v * planks;
    const plankIdx = Math.floor(plankF);
    const pv = plankF - plankIdx;
    const pRand = hash2Periodic(plankIdx, 0, planks, 4111);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const seam = smoothstepJS(0.025, 0.095, Math.min(pv, 1.0 - pv));
      const grainPhase = pv * 7.0 + periodicFbm(u, v, 3, 2, 4217 + plankIdx) * 1.65;
      const grain = 0.5 + 0.5 * Math.sin(grainPhase * Math.PI * 2);
      const fiber = periodicNoise(u, v * 4.0, 22, 4327);
      const hv = Math.max(0, Math.min(1, 0.12 + seam * (0.58 + grain * 0.20 + fiber * 0.10 + (pRand - 0.5) * 0.08)));
      const i = y * size + x;
      h[i] = hv;

      const tone = 0.85 + (pRand - 0.5) * 0.28 + (grain - 0.5) * 0.22;
      const r = (0.04 * (1 - seam) + 0.24 * tone * seam);
      const g = (0.028 * (1 - seam) + 0.14 * tone * seam);
      const b = (0.018 * (1 - seam) + 0.072 * tone * seam);

      const p = i * 4;
      albedo[p] = linearToSrgbByte(r);
      albedo[p + 1] = linearToSrgbByte(g);
      albedo[p + 2] = linearToSrgbByte(b);
      albedo[p + 3] = 255;

      const ao = 0.34 + 0.66 * seam;
      const rough = 0.84 - grain * 0.12 + (1 - seam) * 0.12;
      aoRough[p] = byteClamp(ao);
      aoRough[p + 1] = byteClamp(Math.max(0.60, Math.min(0.96, rough)));
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 3.0), aoRough };
}

/** Scalloped Terracotta Roof Shingles (256x256, single shared height field!) */
function buildRoofLayer(): RawPbrLayer {
  const size = SECONDARY_PBR_SIZE;
  const h = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const aoRough = new Uint8Array(size * size * 4);
  const rows = 8;
  const cols = 8;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const rv = rowF - rowIdx;
    const shift = (rowIdx % 2) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = (u + shift) * cols;
      const colIdx = Math.floor(colF);
      const cu = colF - colIdx;

      const tRand = hash2Periodic(colIdx, rowIdx, rows * cols, 5113);
      const dx = Math.abs(cu - 0.5) * 2.0;
      const tileEdge = smoothstepJS(0.94, 0.72, dx);
      // Curved overlap lip creating rhythmic horizontal roof shadow ridges
      const slope = 0.25 + (1.0 - rv) * 0.62;
      const lip = smoothstepJS(0.0, 0.16, rv);
      const grain = periodicNoise(u, v, 36, 5227);
      const hv = Math.max(0, Math.min(1, tileEdge * lip * slope + grain * 0.06));
      const i = y * size + x;
      h[i] = hv;

      const tint = 0.85 + (tRand - 0.5) * 0.28 + (grain - 0.5) * 0.08;
      const shade = 0.36 + 0.64 * tileEdge * lip;
      const r = 0.38 * tint * shade;
      const g = 0.115 * tint * shade;
      const b = 0.068 * tint * shade;

      const p = i * 4;
      albedo[p] = linearToSrgbByte(r);
      albedo[p + 1] = linearToSrgbByte(g);
      albedo[p + 2] = linearToSrgbByte(b);
      albedo[p + 3] = 255;

      const ao = 0.40 + 0.60 * tileEdge * lip;
      const rough = 0.76 + (grain - 0.5) * 0.14;
      aoRough[p] = byteClamp(ao);
      aoRough[p + 1] = byteClamp(Math.max(0.58, Math.min(0.94, rough)));
      aoRough[p + 2] = 0;
      aoRough[p + 3] = 255;
    }
  }
  return { size, albedo, normal: buildNormalFromHeight(h, size, 3.4), aoRough };
}

function packDataArrayTexture(
  layers: ReadonlyArray<Uint8Array>,
  size: number,
  isColor: boolean
): THREE.DataArrayTexture {
  const depth = layers.length;
  const sliceLen = size * size * 4;
  const packed = new Uint8Array(sliceLen * depth);
  for (let i = 0; i < depth; i++) {
    packed.set(layers[i], i * sliceLen);
  }
  const tex = new THREE.DataArrayTexture(packed, size, size, depth);
  tex.format = THREE.RGBAFormat;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = MAX_TERRAIN_ANISOTROPY;
  tex.needsUpdate = true;
  return tex;
}

function buildContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.48);
  grad.addColorStop(0, 'rgba(14, 24, 38, 0.62)');
  grad.addColorStop(0.52, 'rgba(14, 24, 38, 0.30)');
  grad.addColorStop(1, 'rgba(14, 24, 38, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildPollenTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size * 0.48);
  grad.addColorStop(0, 'rgba(255, 248, 210, 1)');
  grad.addColorStop(0.45, 'rgba(255, 232, 168, 0.65)');
  grad.addColorStop(1, 'rgba(255, 224, 150, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextures(): ProceduralTextureSet {
  const t0 = performance.now();

  const grassRaw = buildGrassLayer();
  const dirtRaw = buildDirtLayer();
  const sandRaw = buildSandLayer();
  const cliffRaw512 = buildCliffRockLayer();
  const cliffRaw256 = downsampleLayer(cliffRaw512, GROUND_ARRAY_SIZE);
  const snowRaw = buildSnowLayer();

  const watchtowerRaw = buildWatchtowerBrickLayer();
  const sunstoneRaw = buildSunstoneRuinsLayer();
  const woodRaw = buildWoodLayer();
  const roofRaw = buildRoofLayer();

  const stone = layerToMaps(watchtowerRaw, 3, 3);
  const sunstone = layerToMaps(sunstoneRaw, 2, 2);
  const cliff = layerToMaps(cliffRaw512, 1, 1);
  const wood = layerToMaps(woodRaw, 2, 1);
  const roof = layerToMaps(roofRaw, 4, 2);

  // Neutral painterly grain fallback for Performance Lambert terrain
  const detailSize = 128;
  const detailData = new Uint8Array(detailSize * detailSize * 4);
  for (let y = 0; y < detailSize; y++) {
    for (let x = 0; x < detailSize; x++) {
      const n = periodicFbm(x / detailSize, y / detailSize, 8, 2, 6001);
      const b = linearToSrgbByte(0.62 + n * 0.16, MAX_LINEAR_ALBEDO);
      const i = (y * detailSize + x) * 4;
      detailData[i] = b;
      detailData[i + 1] = b;
      detailData[i + 2] = b;
      detailData[i + 3] = 255;
    }
  }
  const terrainDetailMap = makeDataTex(detailData, detailSize, true, 6, 6);

  const groundLayers = [grassRaw, dirtRaw, sandRaw, cliffRaw256, snowRaw];
  const groundAlbedoArray = packDataArrayTexture(
    groundLayers.map((l) => l.albedo),
    GROUND_ARRAY_SIZE,
    true
  );
  const groundNormalArray = packDataArrayTexture(
    groundLayers.map((l) => l.normal),
    GROUND_ARRAY_SIZE,
    false
  );
  const groundAoRoughArray = packDataArrayTexture(
    groundLayers.map((l) => l.aoRough),
    GROUND_ARRAY_SIZE,
    false
  );

  const contactShadowMap = buildContactShadowTexture();
  const pollenMap = buildPollenTexture();

  const loadTimeMs = Math.round((performance.now() - t0) * 10) / 10;

  const allTextures: THREE.Texture[] = [
    stone.map,
    stone.normalMap,
    stone.aoRoughMap,
    sunstone.map,
    sunstone.normalMap,
    sunstone.aoRoughMap,
    cliff.map,
    cliff.normalMap,
    cliff.aoRoughMap,
    wood.map,
    wood.normalMap,
    wood.aoRoughMap,
    roof.map,
    roof.normalMap,
    roof.aoRoughMap,
    terrainDetailMap,
    groundAlbedoArray,
    groundNormalArray,
    groundAoRoughArray,
    contactShadowMap,
    pollenMap,
  ];

  const setMaxAnisotropy = (rendererMax: number): void => {
    const target = Math.max(1, Math.min(MAX_TERRAIN_ANISOTROPY, rendererMax));
    for (let i = 0; i < allTextures.length; i++) {
      const tex = allTextures[i];
      if (tex === contactShadowMap || tex === pollenMap) continue;
      if (tex.anisotropy !== target) {
        tex.anisotropy = target;
        tex.needsUpdate = true;
      }
    }
  };

  const restoreAfterContextLoss = (): void => {
    for (let i = 0; i < allTextures.length; i++) {
      allTextures[i].needsUpdate = true;
    }
  };

  return {
    stoneMap: stone.map,
    stoneBump: stone.normalMap,
    stoneNormal: stone.normalMap,
    stoneRoughness: stone.aoRoughMap,
    stoneAoRough: stone.aoRoughMap,

    sunstoneMap: sunstone.map,
    sunstoneNormal: sunstone.normalMap,
    sunstoneAoRough: sunstone.aoRoughMap,

    cliffMap: cliff.map,
    cliffNormal: cliff.normalMap,
    cliffAoRough: cliff.aoRoughMap,

    roofMap: roof.map,
    roofBump: roof.normalMap,
    roofNormal: roof.normalMap,
    roofAoRough: roof.aoRoughMap,

    woodMap: wood.map,
    woodBump: wood.normalMap,
    woodNormal: wood.normalMap,
    woodAoRough: wood.aoRoughMap,

    groundAlbedoArray,
    groundNormalArray,
    groundAoRoughArray,

    terrainDetailMap,
    terrainBump: cliff.normalMap,

    contactShadowMap,
    pollenMap,
    loadTimeMs,
    setMaxAnisotropy,
    restoreAfterContextLoss,
    dispose: () => {
      for (let i = 0; i < allTextures.length; i++) {
        allTextures[i].dispose();
      }
    },
  };
}

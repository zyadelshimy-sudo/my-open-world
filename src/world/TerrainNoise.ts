import * as THREE from 'three';
import { clamp, fbm2D, lerp, noise2D, ridged2D, smoothstep } from '../core/MathUtils';

export const WATER_LEVEL = 0.0;
export const LANDMARK_X = 32;
export const LANDMARK_Z = -68;
export const SPAWN_X = 0;
export const SPAWN_Z = 0;

// New biome hero landmark coordinates (well outside Emerald Coast's ~140m radius)
export const SUNSTONE_X = 148;
export const SUNSTONE_Z = 148;
export const FROSTPEAK_X = -112;
export const FROSTPEAK_Z = -188;

export type BiomeId = 'emerald' | 'sunstone' | 'frostpeak' | 'skybound';

export interface BiomeWeights {
  emerald: number;
  sunstone: number;
  frostpeak: number;
}

/**
 * Computes continuous, seam-free biome blend weights summing to 1.0 (zero allocations).
 * Preserves Emerald Coast intact within ~125m around (0, 0) so the Watchtower,
 * Warden Elowen, Scout Rowan, and all 12 Wind Shards remain unchanged and grounded.
 */
export function getBiomeWeights(x: number, z: number, out: BiomeWeights): BiomeWeights {
  const dist = Math.hypot(x, z);
  const edgeNoise = noise2D(x * 0.0085 + 3.1, z * 0.0085 - 7.4) * 28;
  const effDist = dist + edgeNoise;

  // Keep spawn, Watchtower, NPC camps, and Wind Shards purely in Emerald Coast
  const emeraldFactor = 1 - smoothstep(115, 178, effDist);

  // Direction split outside Emerald Coast:
  // South / Southeast (positive x + z) -> Sunstone Canyon
  // North / Northwest (negative x + z) -> Frostpeak Summit
  const dirMetric = (z * 0.78 + x * 0.62) + noise2D(x * 0.006 - 5.2, z * 0.006 + 9.8) * 42;
  const sunRatio = smoothstep(-36, 48, dirMetric);
  const frostRatio = 1 - sunRatio;

  const outer = 1 - emeraldFactor;
  out.emerald = emeraldFactor;
  out.sunstone = outer * sunRatio;
  out.frostpeak = outer * frostRatio;
  return out;
}

const _tmpWeights: BiomeWeights = { emerald: 1, sunstone: 0, frostpeak: 0 };

export function getBiomeAt(x: number, z: number): BiomeId {
  getBiomeWeights(x, z, _tmpWeights);
  if (_tmpWeights.sunstone >= _tmpWeights.frostpeak && _tmpWeights.sunstone > 0.42) return 'sunstone';
  if (_tmpWeights.frostpeak > _tmpWeights.sunstone && _tmpWeights.frostpeak > 0.42) return 'frostpeak';
  return 'emerald';
}

/**
 * Returns a trail mask in [0, 1] where 1 means center of a winding ochre dirt path.
 */
export function getTrailFactor(x: number, z: number): number {
  const warpX = fbm2D(x * 0.008 + 11.3, z * 0.008 - 4.7, 2) * 26;
  const warpZ = fbm2D(x * 0.008 - 7.1, z * 0.008 + 19.2, 2) * 26;
  const pathWave = Math.abs(noise2D((x + warpX) * 0.0095, (z + warpZ) * 0.0095));
  let trail = 1 - smoothstep(0.025, 0.075, pathWave);

  if (z <= 10 && z >= LANDMARK_Z - 14 && x >= -16 && x <= LANDMARK_X + 20) {
    // Direct legible trail: (0,0) -> Elowen camp (25.5, -53.5) -> Watchtower (32, -68)
    let minD = 999;
    const ax = 0, az = 0, bx = 25.5, bz = -53.5;
    const abx = bx - ax, abz = bz - az;
    const abLenSq = abx * abx + abz * abz;
    const t1 = clamp(((x - ax) * abx + (z - az) * abz) / abLenSq, 0, 1);
    const d1 = Math.hypot(x - (ax + abx * t1), z - (az + abz * t1));
    if (d1 < minD) minD = d1;

    const cx = LANDMARK_X, cz = LANDMARK_Z;
    const bcx = cx - bx, bcz = cz - bz;
    const bcLenSq = bcx * bcx + bcz * bcz;
    const t2 = clamp(((x - bx) * bcx + (z - bz) * bcz) / bcLenSq, 0, 1);
    const d2 = Math.hypot(x - (bx + bcx * t2), z - (bz + bcz * t2));
    if (d2 < minD) minD = d2;

    const endFade = smoothstep(-6, 4, -z) * (1 - smoothstep(66, 78, -z));
    const scenicTrail = (1 - smoothstep(2.2, 4.8, minD)) * endFade;
    if (scenicTrail > trail) trail = scenicTrail;
  }

  return trail;
}

/**
 * Shared deterministic terrain height function blending Emerald Coast, Sunstone Canyon,
 * and Frostpeak Summit smoothly without chunk seams.
 */
export function getTerrainHeight(x: number, z: number): number {
  getBiomeWeights(x, z, _tmpWeights);

  // --- Base Emerald Coast height ---
  const continent = fbm2D(x * 0.0042, z * 0.0042, 3);
  const hills = fbm2D(x * 0.014 + 31.7, z * 0.014 - 18.4, 4);
  const ridge = ridged2D(x * 0.0085 - 12.1, z * 0.0085 + 23.6, 3);
  const cliffMask = smoothstep(0.56, 0.78, ridge) * smoothstep(-0.05, 0.35, continent);
  const detail = noise2D(x * 0.055, z * 0.055) * 0.55;

  let hEmerald = continent * 15.5 + hills * 7.2 + cliffMask * 16.5 + detail + 3.2;
  if (hEmerald > 9.0) {
    const excess = hEmerald - 9.0;
    const stepped = Math.floor(excess / 5.5) * 5.5 + smoothstep(0.15, 0.85, (excess % 5.5) / 5.5) * 5.5;
    hEmerald = 9.0 + lerp(excess, stepped, 0.28);
  }

  let h = hEmerald;

  // --- Blend Sunstone Canyon (terraced warm mesas, dunes, and carved walls) ---
  if (_tmpWeights.sunstone > 0.005) {
    const dunes = fbm2D(x * 0.012 + 7.4, z * 0.012 - 3.2, 3) * 5.8 + Math.sin(x * 0.045 + z * 0.03) * 1.1;
    const mesaRaw = ridged2D(x * 0.0068 + 19.3, z * 0.0068 - 11.7, 3);
    const mesaLift = smoothstep(0.38, 0.72, mesaRaw) * 20.0;
    // Crisp flat-topped sandstone mesa terracing
    const mesaCombined = Math.max(0, mesaLift + dunes * 0.55);
    const terraceStep = 5.0;
    const terraceY =
      Math.floor(mesaCombined / terraceStep) * terraceStep +
      smoothstep(0.18, 0.78, (mesaCombined % terraceStep) / terraceStep) * terraceStep;
    const hSunstone = 5.4 + lerp(mesaCombined, terraceY, 0.62) + detail * 0.7;
    h = lerp(h, hSunstone, _tmpWeights.sunstone);
  }

  // --- Blend Frostpeak Summit (soaring alpine slopes & crisp snowy peaks) ---
  if (_tmpWeights.frostpeak > 0.005) {
    const distFrost = Math.hypot(x - FROSTPEAK_X, z - FROSTPEAK_Z);
    const peakEnvelope = Math.max(0, 1 - smoothstep(10, 128, distFrost));
    const alpineRidge = ridged2D(x * 0.01 - 24.5, z * 0.01 + 14.2, 4);
    const slopeNoise = fbm2D(x * 0.018 - 8.1, z * 0.018 + 6.3, 3) * 6.0;
    const hFrost = 6.2 + peakEnvelope * 26.5 + alpineRidge * 14.5 + slopeNoise + detail;
    h = lerp(h, hFrost, _tmpWeights.frostpeak);
  }

  // Smoothly flatten trails in Emerald Coast
  if (_tmpWeights.emerald > 0.35) {
    const trail = getTrailFactor(x, z);
    if (trail > 0.01 && h > 1.2) {
      h -= trail * 0.45 * _tmpWeights.emerald;
    }
  }

  // Guaranteed welcoming spawn plateau at (0, 0)
  const spawnDistSq = (x - SPAWN_X) * (x - SPAWN_X) + (z - SPAWN_Z) * (z - SPAWN_Z);
  if (spawnDistSq < 625) {
    const spawnBlend = 1 - smoothstep(10, 25, Math.sqrt(spawnDistSq));
    h = lerp(h, 5.2, spawnBlend * 0.88);
  }

  // Graded approach ramp directly from spawn (0, 0) to Elowen camp (25.5, -53.5) so straight walk never stalls
  if (z <= 8 && z >= -60 && x >= -10 && x <= 35) {
    const rx = 25.5;
    const rz = -53.5;
    const rLenSq = rx * rx + rz * rz;
    const tRaw = (x * rx + z * rz) / rLenSq;
    if (tRaw >= 0.0 && tRaw <= 1.05) {
      const t = clamp(tRaw, 0, 1);
      const px = rx * t;
      const pz = rz * t;
      const perpDist = Math.hypot(x - px, z - pz);
      if (perpDist < 10.5) {
        const rampProgress = smoothstep(0.08, 0.94, t);
        const rampY = lerp(5.2, 11.4, rampProgress);
        const sideBlend = 1 - smoothstep(4.2, 9.5, perpDist);
        const endMask = smoothstep(0.0, 0.08, tRaw) * (1 - smoothstep(0.96, 1.05, tRaw));
        h = lerp(h, rampY, sideBlend * endMask * 0.96);
      }
    }
  }

  // Watchtower hilltop plateau
  const dx = x - LANDMARK_X;
  const dz = z - LANDMARK_Z;
  const landmarkDistSq = dx * dx + dz * dz;
  if (landmarkDistSq < 1225) {
    const dist = Math.sqrt(landmarkDistSq);
    const plateauBlend = 1 - smoothstep(7.5, 34, dist);
    const flatTop = 1 - smoothstep(4.5, 11, dist);
    h = lerp(h, 13.8, plateauBlend * 0.72 + flatTop * 0.28);
  }

  // Flat scenic Watchtower Base Camp terrace so Elowen, Forge, Campfire, and Tent sit level with zero overlap
  const campDx = x - 25.5;
  const campDz = z - -53.5;
  const campDistSq = campDx * campDx + campDz * campDz;
  if (campDistSq < 144) {
    const campBlend = 1 - smoothstep(5.8, 11.8, Math.sqrt(campDistSq));
    h = lerp(h, 11.4, campBlend * 0.85);
  }

  // Ancient Sun Arch & Ruined Obelisk mesa plateau
  const sx = x - SUNSTONE_X;
  const sz = z - SUNSTONE_Z;
  const sunDistSq = sx * sx + sz * sz;
  if (sunDistSq < 1600) {
    const dist = Math.sqrt(sunDistSq);
    const blend = 1 - smoothstep(11, 38, dist);
    h = lerp(h, 15.2, blend * 0.92);
  }

  // Frostpeak Shrine summit plateau
  const fx = x - FROSTPEAK_X;
  const fz = z - FROSTPEAK_Z;
  const frostDistSq = fx * fx + fz * fz;
  if (frostDistSq < 1225) {
    const dist = Math.sqrt(frostDistSq);
    const blend = 1 - smoothstep(8.5, 34, dist);
    h = lerp(h, 31.5, blend * 0.9);
  }

  return h;
}

export function getTerrainSlope(x: number, z: number): number {
  const eps = 1.2;
  const hL = getTerrainHeight(x - eps, z);
  const hR = getTerrainHeight(x + eps, z);
  const hD = getTerrainHeight(x, z - eps);
  const hU = getTerrainHeight(x, z + eps);
  const dx = (hR - hL) / (2 * eps);
  const dz = (hU - hD) / (2 * eps);
  return clamp(Math.sqrt(dx * dx + dz * dz) / 1.35, 0, 1);
}

// Pre-allocated biome palettes (zero allocations during chunk building — tuned for ACESFilmic 1.15)
const COL_SEABED = new THREE.Color(0x236a7d);
const COL_WET_SAND = new THREE.Color(0xd1a86d);
const COL_DRY_SAND = new THREE.Color(0xdec28d);
const COL_MEADOW_A = new THREE.Color(0x62c24a);
const COL_MEADOW_B = new THREE.Color(0xa2d454);
const COL_HIGHLAND = new THREE.Color(0x7aa654);
const COL_TRAIL = new THREE.Color(0xe2bc84);
const COL_CLIFF_A = new THREE.Color(0xae8f76);
const COL_CLIFF_B = new THREE.Color(0x887062);
const COL_PEAK_STONE = new THREE.Color(0xcabaa4);

// Sunstone Canyon palette (vibrant warm sandstone & terracotta mesas)
const COL_SUN_DUNE = new THREE.Color(0xe8c98e);
const COL_SUN_OCHRE = new THREE.Color(0xdca064);
const COL_SUN_CLIFF = new THREE.Color(0xbe5a34);
const _sunColor = new THREE.Color();

// Frostpeak Summit palette (crisp luminous snow, glacial blue-grey slopes, slate cliffs)
const COL_FROST_SNOW = new THREE.Color(0xd4e2ee);
const COL_FROST_SLOPE = new THREE.Color(0x92aec6);
const COL_FROST_ROCK = new THREE.Color(0x6e7e90);
const _frostColor = new THREE.Color();

export function sampleTerrainColor(
  x: number,
  z: number,
  height: number,
  slope: number,
  outColor: THREE.Color
): void {
  getBiomeWeights(x, z, _tmpWeights);
  const macroPatch = noise2D(x * 0.018 + 5.2, z * 0.018 - 8.9) * 0.5 + 0.5;
  const microTint = noise2D(x * 0.07, z * 0.07) * 0.04;

  // --- Emerald Coast color ---
  outColor.copy(COL_MEADOW_A).lerp(COL_MEADOW_B, smoothstep(0.25, 0.78, macroPatch));
  if (height > 11) outColor.lerp(COL_HIGHLAND, smoothstep(11, 20, height) * 0.65);
  if (height > 19) outColor.lerp(COL_PEAK_STONE, smoothstep(19, 28, height) * 0.7);
  if (height < 2.6) outColor.lerp(COL_DRY_SAND, 1 - smoothstep(0.8, 2.6, height));
  if (height < 0.8) outColor.lerp(COL_WET_SAND, 1 - smoothstep(-0.4, 0.8, height));
  if (height < -0.5) outColor.lerp(COL_SEABED, 1 - smoothstep(-4.0, -0.5, height));

  if (_tmpWeights.emerald > 0.35 && height > 1.0 && slope < 0.42) {
    const trail = getTrailFactor(x, z);
    if (trail > 0.02) outColor.lerp(COL_TRAIL, trail * 0.86);
  }
  if (slope > 0.24) {
    const cliffBlend = smoothstep(0.24, 0.54, slope);
    const cliffShade = macroPatch * 0.6;
    outColor.r = lerp(outColor.r, lerp(COL_CLIFF_A.r, COL_CLIFF_B.r, cliffShade), cliffBlend);
    outColor.g = lerp(outColor.g, lerp(COL_CLIFF_A.g, COL_CLIFF_B.g, cliffShade), cliffBlend);
    outColor.b = lerp(outColor.b, lerp(COL_CLIFF_A.b, COL_CLIFF_B.b, cliffShade), cliffBlend);
  }

  // --- Blend Sunstone Canyon terracotta/ochre/red-sand ---
  if (_tmpWeights.sunstone > 0.01) {
    _sunColor.copy(COL_SUN_DUNE).lerp(COL_SUN_OCHRE, smoothstep(0.25, 0.75, macroPatch));
    if (height > 10.5) {
      _sunColor.lerp(COL_SUN_OCHRE, smoothstep(10.5, 16.5, height) * 0.75);
    }
    if (slope > 0.22) {
      _sunColor.lerp(COL_SUN_CLIFF, smoothstep(0.22, 0.52, slope) * 0.92);
    }
    outColor.lerp(_sunColor, _tmpWeights.sunstone);
  }

  // --- Blend Frostpeak Summit snow/slate/timberline ---
  if (_tmpWeights.frostpeak > 0.01) {
    _frostColor.copy(COL_FROST_SLOPE).lerp(COL_FROST_SNOW, smoothstep(11, 23, height));
    if (slope > 0.28) {
      _frostColor.lerp(COL_FROST_ROCK, smoothstep(0.28, 0.58, slope) * 0.9);
    } else if (height > 15) {
      _frostColor.lerp(COL_FROST_SNOW, 0.65);
    }
    outColor.lerp(_frostColor, _tmpWeights.frostpeak);
  }

  outColor.r = clamp(outColor.r + microTint, 0, 1);
  outColor.g = clamp(outColor.g + microTint, 0, 1);
  outColor.b = clamp(outColor.b + microTint * 0.7, 0, 1);
}

import * as THREE from 'three';
import { clamp, fbm2D, lerp, noise2D, ridged2D, smoothstep } from '../core/MathUtils';

export const WATER_LEVEL = 0.0;
export const LANDMARK_X = 32;
export const LANDMARK_Z = -68;
export const SPAWN_X = 0;
export const SPAWN_Z = 0;

/**
 * Returns a trail mask in [0, 1] where 1 means center of a winding ochre dirt path.
 * Combines a procedural network of paths with a scenic path leading from spawn to the Watchtower.
 */
export function getTrailFactor(x: number, z: number): number {
  // Procedural winding path network using domain-warped zero-crossings
  const warpX = fbm2D(x * 0.008 + 11.3, z * 0.008 - 4.7, 2) * 26;
  const warpZ = fbm2D(x * 0.008 - 7.1, z * 0.008 + 19.2, 2) * 26;
  const pathWave = Math.abs(noise2D((x + warpX) * 0.0095, (z + warpZ) * 0.0095));
  let trail = 1 - smoothstep(0.025, 0.075, pathWave);

  // Scenic trail curving gently from spawn (0, 0) toward Watchtower (32, -68)
  if (z <= 12 && z >= LANDMARK_Z - 14 && x >= -24 && x <= LANDMARK_X + 24) {
    const t = clamp(-z / -LANDMARK_Z, 0, 1);
    const curveX = LANDMARK_X * t + Math.sin(t * Math.PI) * 9.5;
    const distToPath = Math.abs(x - curveX);
    const endFade = smoothstep(-8, 4, -z) * (1 - smoothstep(64, 78, -z));
    const scenicTrail = (1 - smoothstep(2.0, 4.6, distToPath)) * endFade;
    if (scenicTrail > trail) trail = scenicTrail;
  }

  return trail;
}

/**
 * Shared deterministic terrain height function used by terrain chunks,
 * prop scattering, player grounding, and camera collision avoidance.
 */
export function getTerrainHeight(x: number, z: number): number {
  // Broad continental undulation (creates coastlines, bays, and rolling valleys)
  const continent = fbm2D(x * 0.0042, z * 0.0042, 3);

  // Rolling meadow hills
  const hills = fbm2D(x * 0.014 + 31.7, z * 0.014 - 18.4, 4);

  // Stylized terraced cliff ridges (Sable / BotW escarpments)
  const ridge = ridged2D(x * 0.0085 - 12.1, z * 0.0085 + 23.6, 3);
  const cliffMask = smoothstep(0.56, 0.78, ridge) * smoothstep(-0.05, 0.35, continent);
  const cliffHeight = cliffMask * 16.5;

  // Fine surface micro-variation
  const detail = noise2D(x * 0.055, z * 0.055) * 0.55;

  // Combine layers
  let h = continent * 15.5 + hills * 7.2 + cliffHeight + detail + 3.2;

  // Gently terrace elevated cliffs for a sculpted stylized silhouette
  if (h > 9.0) {
    const excess = h - 9.0;
    const stepped = Math.floor(excess / 5.5) * 5.5 + smoothstep(0.15, 0.85, (excess % 5.5) / 5.5) * 5.5;
    h = 9.0 + lerp(excess, stepped, 0.28);
  }

  // Smoothly flatten trails slightly so they feel walkable and natural
  const trail = getTrailFactor(x, z);
  if (trail > 0.01 && h > 1.2) {
    h -= trail * 0.45;
  }

  // Guarantee a welcoming sunlit meadow plateau at spawn (0, 0)
  const spawnDistSq = (x - SPAWN_X) * (x - SPAWN_X) + (z - SPAWN_Z) * (z - SPAWN_Z);
  if (spawnDistSq < 625) {
    const spawnBlend = 1 - smoothstep(10, 25, Math.sqrt(spawnDistSq));
    h = lerp(h, 5.2, spawnBlend * 0.88);
  }

  // Sculpt a dramatic hill plateau beneath the Watchtower landmark so it commands the horizon
  const dx = x - LANDMARK_X;
  const dz = z - LANDMARK_Z;
  const landmarkDistSq = dx * dx + dz * dz;
  if (landmarkDistSq < 1225) {
    const dist = Math.sqrt(landmarkDistSq);
    const plateauBlend = 1 - smoothstep(7.5, 34, dist);
    const flatTop = 1 - smoothstep(4.5, 11, dist);
    const targetElevation = 13.8;
    h = lerp(h, targetElevation, plateauBlend * 0.72 + flatTop * 0.28);
  }

  return h;
}

/**
 * Estimates terrain steepness (0 = flat, 1 = vertical cliff) via central differences.
 */
export function getTerrainSlope(x: number, z: number): number {
  const eps = 1.2;
  const hL = getTerrainHeight(x - eps, z);
  const hR = getTerrainHeight(x + eps, z);
  const hD = getTerrainHeight(x, z - eps);
  const hU = getTerrainHeight(x, z + eps);
  const dx = (hR - hL) / (2 * eps);
  const dz = (hU - hD) / (2 * eps);
  const grad = Math.sqrt(dx * dx + dz * dz);
  return clamp(grad / 1.35, 0, 1);
}

// Pre-allocated biome palette colors (zero allocations during chunk building)
const COL_SEABED = new THREE.Color(0x2b6978);
const COL_WET_SAND = new THREE.Color(0xcfa872);
const COL_DRY_SAND = new THREE.Color(0xe8cfa0);
const COL_MEADOW_A = new THREE.Color(0x69a44b);
const COL_MEADOW_B = new THREE.Color(0x93b64d);
const COL_HIGHLAND = new THREE.Color(0x7fa05b);
const COL_TRAIL = new THREE.Color(0xcfa674);
const COL_CLIFF_A = new THREE.Color(0xa68973);
const COL_CLIFF_B = new THREE.Color(0x826d61);
const COL_PEAK_STONE = new THREE.Color(0xc4b59f);

/**
 * Writes smooth painterly vertex-color biome blend into `outColor` (zero allocations).
 */
export function sampleTerrainColor(
  x: number,
  z: number,
  height: number,
  slope: number,
  outColor: THREE.Color
): void {
  const macroPatch = noise2D(x * 0.018 + 5.2, z * 0.018 - 8.9) * 0.5 + 0.5;
  const microTint = noise2D(x * 0.07, z * 0.07) * 0.04;

  // Base meadow blend (sunlit chartreuse-green to rich BotW sage)
  outColor.copy(COL_MEADOW_A).lerp(COL_MEADOW_B, smoothstep(0.25, 0.78, macroPatch));

  // Highland shift at higher elevations
  if (height > 11) {
    outColor.lerp(COL_HIGHLAND, smoothstep(11, 20, height) * 0.65);
  }
  if (height > 19) {
    outColor.lerp(COL_PEAK_STONE, smoothstep(19, 28, height) * 0.7);
  }

  // Sandy shoreline and shallow seabed
  if (height < 2.6) {
    const sandFactor = 1 - smoothstep(0.8, 2.6, height);
    outColor.lerp(COL_DRY_SAND, sandFactor);
  }
  if (height < 0.8) {
    const wetFactor = 1 - smoothstep(-0.4, 0.8, height);
    outColor.lerp(COL_WET_SAND, wetFactor);
  }
  if (height < -0.5) {
    const deepFactor = 1 - smoothstep(-4.0, -0.5, height);
    outColor.lerp(COL_SEABED, deepFactor);
  }

  // Winding ochre trails on walkable ground above water
  if (height > 1.0 && slope < 0.42) {
    const trail = getTrailFactor(x, z);
    if (trail > 0.02) {
      outColor.lerp(COL_TRAIL, trail * 0.86);
    }
  }

  // Warm sandstone cliffs on steep slopes
  if (slope > 0.24) {
    const cliffBlend = smoothstep(0.24, 0.54, slope);
    const cliffShade = macroPatch * 0.6;
    const r = lerp(COL_CLIFF_A.r, COL_CLIFF_B.r, cliffShade);
    const g = lerp(COL_CLIFF_A.g, COL_CLIFF_B.g, cliffShade);
    const b = lerp(COL_CLIFF_A.b, COL_CLIFF_B.b, cliffShade);
    outColor.r = lerp(outColor.r, r, cliffBlend);
    outColor.g = lerp(outColor.g, g, cliffBlend);
    outColor.b = lerp(outColor.b, b, cliffBlend);
  }

  outColor.r = clamp(outColor.r + microTint, 0, 1);
  outColor.g = clamp(outColor.g + microTint, 0, 1);
  outColor.b = clamp(outColor.b + microTint * 0.7, 0, 1);
}

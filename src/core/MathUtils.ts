/**
 * Deterministic math, PRNG, and 2D gradient noise utilities.
 * Zero heap allocations inside hot paths.
 */

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function lerpAngle(current: number, target: number, t: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * t;
}

/**
 * Fast deterministic 32-bit hash for integer grid coordinates.
 */
export function hash2D(ix: number, iz: number, seed = 1337): number {
  let h = (ix * 374761393 + iz * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Mulberry32 deterministic PRNG for chunk prop placement.
 */
export function createSeededRng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Precomputed permutation table for fast allocation-free 2D value/gradient noise
const PERM = new Uint8Array(512);
const GRAD_X = new Float32Array(256);
const GRAD_Z = new Float32Array(256);

(function initNoiseTables() {
  const rng = createSeededRng(42071);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    p[i] = i;
    const angle = rng() * Math.PI * 2;
    GRAD_X[i] = Math.cos(angle);
    GRAD_Z[i] = Math.sin(angle);
  }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  for (let i = 0; i < 512; i++) {
    PERM[i] = p[i & 255];
  }
})();

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Deterministic 2D Perlin-style gradient noise in range [-1, 1].
 */
export function noise2D(x: number, z: number): number {
  const X = Math.floor(x) & 255;
  const Z = Math.floor(z) & 255;

  const xf = x - Math.floor(x);
  const zf = z - Math.floor(z);

  const u = fade(xf);
  const v = fade(zf);

  const aa = PERM[PERM[X] + Z];
  const ab = PERM[PERM[X] + Z + 1];
  const ba = PERM[PERM[X + 1] + Z];
  const bb = PERM[PERM[X + 1] + Z + 1];

  const gAA = GRAD_X[aa] * xf + GRAD_Z[aa] * zf;
  const gBA = GRAD_X[ba] * (xf - 1) + GRAD_Z[ba] * zf;
  const gAB = GRAD_X[ab] * xf + GRAD_Z[ab] * (zf - 1);
  const gBB = GRAD_X[bb] * (xf - 1) + GRAD_Z[bb] * (zf - 1);

  const x1 = gAA + u * (gBA - gAA);
  const x2 = gAB + u * (gBB - gAB);
  return x1 + v * (x2 - x1);
}

/**
 * Multi-octave fractional Brownian motion in approximate range [-1, 1].
 */
export function fbm2D(
  x: number,
  z: number,
  octaves = 4,
  lacunarity = 2.04,
  gain = 0.5
): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise2D(x * freq, z * freq) * amp;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

/**
 * Ridged multi-octave noise in range [0, 1] for trails, ridges, and escarpments.
 */
export function ridged2D(x: number, z: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2D(x * freq, z * freq));
    sum += n * n * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum / norm;
}

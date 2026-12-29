/**
 * Pure optical math and wall occlusion helpers for Shrine 2 — Refracted Light (Sunstone Canyon).
 * Shared directly between RefractedLightShrine.ts and scripts/test-shrines.mjs (via mirrored check).
 */

export interface BoxWall {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface BeamSegment {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
}

export interface OpticsEvaluation {
  segments: BeamSegment[];
  relayLit: boolean;
  sanctumLit: boolean;
  hitMirrors: number[];
}

export const REFRACTED_LIGHT_FLOOR_Y = 20.0;
export const REFRACTED_LIGHT_HALF_SIZE = 16.0;
export const REFRACTED_LIGHT_BEAM_Y = 22.4;

export const REFRACTED_LIGHT_EMITTER = { x: -14.0, y: 22.4, z: -6.0, dirX: 1, dirZ: 0 } as const;
export const REFRACTED_LIGHT_MIRRORS = [
  { id: 'm1', x: -6.0, z: -6.0 },
  { id: 'm2', x: -6.0, z: 8.0 },
  { id: 'm3', x: 8.0, z: 8.0 },
] as const;
export const REFRACTED_LIGHT_RELAY = { x: 0.0, y: 22.4, z: 8.0, radius: 1.05 } as const;
export const REFRACTED_LIGHT_SANCTUM = { x: 8.0, y: 22.4, z: -6.0, radius: 1.15 } as const;
export const REFRACTED_LIGHT_SWITCHES = [
  { id: 'sw_a', x: -10.0, y: 25.8, z: -13.0, radius: 1.15 },
  { id: 'sw_b', x: 10.0, y: 25.8, z: -13.0, radius: 1.15 },
] as const;

export const REFRACTED_LIGHT_ALTAR = { x: 0.0, y: 20.0, z: -12.5 } as const;
export const REFRACTED_LIGHT_EXIT = { x: 11.0, y: 20.0, z: 14.5 } as const;

export const REFRACTED_LIGHT_START_ANGLES: readonly [number, number, number] = [0, 2, 6];
export const REFRACTED_LIGHT_SOLUTION_ANGLES: readonly [number, number, number] = [3, 7, 5];

/** Central sandstone divider wall blocking cross-chamber Sun Bow shots + 4 perimeter walls */
export const REFRACTED_LIGHT_WALLS: readonly BoxWall[] = [
  { minX: -1.0, maxX: 1.0, minY: 20.0, maxY: 27.0, minZ: -10.0, maxZ: 2.0 },
  { minX: -16.8, maxX: -15.8, minY: 20.0, maxY: 28.0, minZ: -16.8, maxZ: 16.8 },
  { minX: 15.8, maxX: 16.8, minY: 20.0, maxY: 28.0, minZ: -16.8, maxZ: 16.8 },
  { minX: -16.8, maxX: 16.8, minY: 20.0, maxY: 28.0, minZ: -16.8, maxZ: -15.8 },
  { minX: -16.8, maxX: 16.8, minY: 20.0, maxY: 28.0, minZ: 15.8, maxZ: 16.8 },
];

/** Exact slab test: returns true if segment A->B intersects any AABB wall */
export function isSegmentBlockedByWalls(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  walls: readonly BoxWall[]
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;

  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    let tMin = 0.0;
    let tMax = 1.0;

    if (Math.abs(dx) < 1e-6) {
      if (ax < w.minX || ax > w.maxX) continue;
    } else {
      const inv = 1 / dx;
      let t1 = (w.minX - ax) * inv;
      let t2 = (w.maxX - ax) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }

    if (Math.abs(dy) < 1e-6) {
      if (ay < w.minY || ay > w.maxY) continue;
    } else {
      const inv = 1 / dy;
      let t1 = (w.minY - ay) * inv;
      let t2 = (w.maxY - ay) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }

    if (Math.abs(dz) < 1e-6) {
      if (az < w.minZ || az > w.maxZ) continue;
    } else {
      const inv = 1 / dz;
      let t1 = (w.minZ - az) * inv;
      let t2 = (w.maxZ - az) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }

    if (tMax >= 0.0 && tMin <= 1.0) return true;
  }
  return false;
}

/** Distance from a ray (ox,oz)+t*(dx,dz) (t>0.1) to a circle target, returning hit t or Infinity */
function rayCircleT(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  cx: number,
  cz: number,
  radius: number
): number {
  const fx = cx - ox;
  const fz = cz - oz;
  const proj = fx * dx + fz * dz;
  if (proj <= 0.1) return Infinity;
  const perpSq = fx * fx + fz * fz - proj * proj;
  if (perpSq > radius * radius) return Infinity;
  const thc = Math.sqrt(Math.max(0, radius * radius - perpSq));
  const hitT = proj - thc;
  return hitT > 0.1 ? hitT : proj;
}

/** Distance from 2D ray to AABB box walls at BEAM_Y */
function rayWallsT(ox: number, oz: number, dx: number, dz: number): number {
  let best = 48.0;
  for (let i = 0; i < REFRACTED_LIGHT_WALLS.length; i++) {
    const w = REFRACTED_LIGHT_WALLS[i];
    if (REFRACTED_LIGHT_BEAM_Y < w.minY || REFRACTED_LIGHT_BEAM_Y > w.maxY) continue;
    let tMin = 0.0;
    let tMax = best;
    if (Math.abs(dx) < 1e-6) {
      if (ox < w.minX || ox > w.maxX) continue;
    } else {
      const inv = 1 / dx;
      let t1 = (w.minX - ox) * inv;
      let t2 = (w.maxX - ox) * inv;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }
    if (Math.abs(dz) < 1e-6) {
      if (oz < w.minZ || oz > w.maxZ) continue;
    } else {
      const inv = 1 / dz;
      let t1 = (w.minZ - oz) * inv;
      let t2 = (w.maxZ - oz) * inv;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }
    if (tMin > 0.1 && tMin < best) best = tMin;
  }
  return best;
}

/**
 * Traces the solar beam across 3 rotatable mirror pedestals (each 0..7 = k * 45°).
 * Mirror normal n = (cos(theta), sin(theta)) in XZ. Front-face reflection only: dot(d, n) < -0.15.
 * Note: angle index k=0 -> +X (East), k=2 -> +Z (South), k=3 -> SW (-0.707, +0.707):
 *   d=(1,0) reflecting off n=(-0.707,0.707): dot=-0.707 -> r=(1,0)-2*(-0.707)*(-0.707,0.707)=(0,1) South!
 *   k=7 -> NE (0.707,-0.707): d=(0,1) -> r=(1,0) East!
 *   k=5 -> NW (-0.707,-0.707): d=(1,0) -> r=(0,-1) North!
 */
export function evaluateRefractedLightOptics(angles: readonly [number, number, number]): OpticsEvaluation {
  const segments: BeamSegment[] = [];
  let relayLit = false;
  let sanctumLit = false;
  const hitMirrors: number[] = [];

  let ox: number = REFRACTED_LIGHT_EMITTER.x;
  let oz: number = REFRACTED_LIGHT_EMITTER.z;
  let dx: number = REFRACTED_LIGHT_EMITTER.dirX;
  let dz: number = REFRACTED_LIGHT_EMITTER.dirZ;
  let lastMirrorIdx = -1;

  for (let bounce = 0; bounce < 5; bounce++) {
    const wallT = rayWallsT(ox, oz, dx, dz);
    const relayT = rayCircleT(ox, oz, dx, dz, REFRACTED_LIGHT_RELAY.x, REFRACTED_LIGHT_RELAY.z, REFRACTED_LIGHT_RELAY.radius);
    const sanctumT = rayCircleT(ox, oz, dx, dz, REFRACTED_LIGHT_SANCTUM.x, REFRACTED_LIGHT_SANCTUM.z, REFRACTED_LIGHT_SANCTUM.radius);

    let mirrorT = Infinity;
    let mirrorIdx = -1;
    for (let i = 0; i < REFRACTED_LIGHT_MIRRORS.length; i++) {
      if (i === lastMirrorIdx) continue;
      const m = REFRACTED_LIGHT_MIRRORS[i];
      const mt = rayCircleT(ox, oz, dx, dz, m.x, m.z, 0.85);
      if (mt < mirrorT) {
        mirrorT = mt;
        mirrorIdx = i;
      }
    }

    // Relay is pass-through (beam lights it and continues to M3!)
    if (relayT < Math.min(wallT, mirrorT, sanctumT)) {
      relayLit = true;
    }

    if (sanctumT < Math.min(wallT, mirrorT)) {
      const endX = ox + dx * sanctumT;
      const endZ = oz + dz * sanctumT;
      segments.push({ ax: ox, ay: REFRACTED_LIGHT_BEAM_Y, az: oz, bx: endX, by: REFRACTED_LIGHT_BEAM_Y, bz: endZ });
      sanctumLit = true;
      break;
    }

    if (mirrorIdx >= 0 && mirrorT < wallT) {
      const m = REFRACTED_LIGHT_MIRRORS[mirrorIdx];
      segments.push({ ax: ox, ay: REFRACTED_LIGHT_BEAM_Y, az: oz, bx: m.x, by: REFRACTED_LIGHT_BEAM_Y, bz: m.z });
      hitMirrors.push(mirrorIdx);

      const theta = ((angles[mirrorIdx] % 8) + 8) % 8 * (Math.PI / 4);
      const nx = Math.cos(theta);
      const nz = Math.sin(theta);
      const dot = dx * nx + dz * nz;
      if (dot >= -0.15) {
        // Back face or grazing — absorbs solar beam
        break;
      }
      const rx = dx - 2 * dot * nx;
      const rz = dz - 2 * dot * nz;
      const rLen = Math.hypot(rx, rz) || 1;
      ox = m.x;
      oz = m.z;
      dx = rx / rLen;
      dz = rz / rLen;
      lastMirrorIdx = mirrorIdx;
    } else {
      segments.push({
        ax: ox,
        ay: REFRACTED_LIGHT_BEAM_Y,
        az: oz,
        bx: ox + dx * wallT,
        by: REFRACTED_LIGHT_BEAM_Y,
        bz: oz + dz * wallT,
      });
      break;
    }
  }

  return { segments, relayLit, sanctumLit, hitMirrors };
}

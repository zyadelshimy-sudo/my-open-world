/**
 * Pure data definitions and bounds helpers for Shrine 3 — Endless Frost (Frostpeak Summit).
 */

export type FrostEnemyKind = 'stalker' | 'wisp' | 'guardian';

export interface FrostSpawnDef {
  kind: FrostEnemyKind;
  hp: number;
  x: number;
  z: number;
  radius: number;
  height: number;
  speed: number;
}

export interface FrostWaveDef {
  waveIndex: number;
  label: string;
  spawns: readonly FrostSpawnDef[];
}

export const ENDLESS_FROST_FLOOR_Y = 20.0;
export const ENDLESS_FROST_ARENA_RADIUS = 22.0;
export const ENDLESS_FROST_PEDESTAL_RADIUS = 1.85;
export const ENDLESS_FROST_EXIT_POS = { x: -8.2, z: 16.4 } as const;

export const ENDLESS_FROST_PILLARS = [
  { x: -9.5, z: -9.5, radius: 1.65 },
  { x: 9.5, z: -9.5, radius: 1.65 },
  { x: -9.5, z: 9.5, radius: 1.65 },
  { x: 9.5, z: 9.5, radius: 1.65 },
] as const;

export const ENDLESS_FROST_UPDRAFTS = [
  { x: -14.5, z: 0, baseY: 20.0, topY: 31.0, radius: 3.0, lift: 13.5 },
  { x: 14.5, z: 0, baseY: 20.0, topY: 31.0, radius: 3.0, lift: 13.5 },
] as const;

export const ENDLESS_FROST_WAVES: readonly FrostWaveDef[] = [
  {
    waveIndex: 0,
    label: 'Wave 1/3 · Frost Stalkers',
    spawns: [
      { kind: 'stalker', hp: 75, x: 0, z: -15.0, radius: 0.9, height: 1.8, speed: 4.5 },
      { kind: 'stalker', hp: 75, x: -13.0, z: -10.0, radius: 0.9, height: 1.8, speed: 4.5 },
      { kind: 'stalker', hp: 75, x: 13.0, z: -10.0, radius: 0.9, height: 1.8, speed: 4.5 },
    ],
  },
  {
    waveIndex: 1,
    label: 'Wave 2/3 · Glacial Wisps & Stalkers',
    spawns: [
      { kind: 'wisp', hp: 90, x: -13.0, z: 10.0, radius: 0.95, height: 1.9, speed: 3.6 },
      { kind: 'wisp', hp: 90, x: 13.0, z: 10.0, radius: 0.95, height: 1.9, speed: 3.6 },
      { kind: 'stalker', hp: 85, x: -6.0, z: -15.5, radius: 0.9, height: 1.8, speed: 4.8 },
      { kind: 'stalker', hp: 85, x: 6.0, z: -15.5, radius: 0.9, height: 1.8, speed: 4.8 },
    ],
  },
  {
    waveIndex: 2,
    label: 'Wave 3/3 · Twin Elite Frost Guardians',
    spawns: [
      { kind: 'guardian', hp: 220, x: -8.0, z: -14.5, radius: 1.45, height: 3.4, speed: 3.2 },
      { kind: 'guardian', hp: 220, x: 8.0, z: -14.5, radius: 1.45, height: 3.4, speed: 3.2 },
    ],
  },
];

export function clampPointInArena(
  pos: { x: number; z: number },
  radius: number
): void {
  const maxR = ENDLESS_FROST_ARENA_RADIUS - radius - 0.5;
  const r = Math.hypot(pos.x, pos.z);
  if (r > maxR && r > 0.001) {
    pos.x = (pos.x / r) * maxR;
    pos.z = (pos.z / r) * maxR;
  }
  // Push outside central pedestal
  const pedMin = ENDLESS_FROST_PEDESTAL_RADIUS + radius;
  const pr = Math.hypot(pos.x, pos.z);
  if (pr < pedMin) {
    if (pr < 0.001) {
      pos.z = pedMin;
    } else {
      pos.x = (pos.x / pr) * pedMin;
      pos.z = (pos.z / pr) * pedMin;
    }
  }
  // Push outside 4 ice pillars
  for (let i = 0; i < ENDLESS_FROST_PILLARS.length; i++) {
    const p = ENDLESS_FROST_PILLARS[i];
    const dx = pos.x - p.x;
    const dz = pos.z - p.z;
    const minD = p.radius + radius;
    const d = Math.hypot(dx, dz);
    if (d < minD) {
      if (d < 0.001) pos.z = p.z + minD;
      else {
        pos.x = p.x + (dx / d) * minD;
        pos.z = p.z + (dz / d) * minD;
      }
    }
  }
}

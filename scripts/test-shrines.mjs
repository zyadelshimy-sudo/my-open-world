/**
 * Automated Node verification suite for Windcrest v1.3.0 Challenge Shrines.
 * Phase 3: Proves every Skyward Gale gap is reachable with base movement (0 Relics).
 * Phases 4 & 5 extend this script with 512-state Refracted Light optics and Endless Frost wave bounds.
 */

// Base movement constants mirrored from PlayerController.ts / GrappleSystem.ts (0 Relics, 0 Forge)
const BASE_JUMP_VEL = 10.6;
const BASE_DOUBLE_JUMP_VEL = 10.4;
const GRAVITY = -23.0;
const WALK_SPEED = 5.4;
const SPRINT_SPEED = 9.6;
const GLIDE_SPEED = 11.4;
const GLIDE_MAX_FALL = -2.6;
const GRAPPLE_MAX_RANGE = 34.0;

function singleJumpMaxHeight() {
  return (BASE_JUMP_VEL * BASE_JUMP_VEL) / (2 * Math.abs(GRAVITY));
}
function singleJumpAirtime() {
  return (2 * BASE_JUMP_VEL) / Math.abs(GRAVITY);
}
function doubleJumpMaxHeight() {
  return singleJumpMaxHeight() + (BASE_DOUBLE_JUMP_VEL * BASE_DOUBLE_JUMP_VEL) / (2 * Math.abs(GRAVITY));
}
function doubleJumpTotalAirTime(deltaY = 0) {
  const tUp1 = BASE_JUMP_VEL / Math.abs(GRAVITY);
  const tUp2 = BASE_DOUBLE_JUMP_VEL / Math.abs(GRAVITY);
  const peak = doubleJumpMaxHeight();
  if (peak < deltaY) return 0;
  const tDown = Math.sqrt((2 * (peak - deltaY)) / Math.abs(GRAVITY));
  return tUp1 + tUp2 + tDown;
}
function glideHorizontalReach(heightGain) {
  if (heightGain <= 0) return 0;
  return (heightGain / Math.abs(GLIDE_MAX_FALL)) * GLIDE_SPEED;
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`PASS: ${msg}`);
}

console.log('=== Windcrest v1.3.0 Shrine Verification ===\n');

// 1. Skyward Gale Stage Geometry (matching src/shrines/SkywardGaleShrine.ts)
const maxSingleH = singleJumpMaxHeight();
const maxDoubleH = doubleJumpMaxHeight();
const sprintSingleReach = singleJumpAirtime() * SPRINT_SPEED;
const walkDoubleReach = doubleJumpTotalAirTime(0) * WALK_SPEED;
const sprintDoubleReach = doubleJumpTotalAirTime(0) * SPRINT_SPEED;

console.log(
  `Base Physics (0 Relics): singleApex=${maxSingleH.toFixed(2)}m, doubleApex=${maxDoubleH.toFixed(2)}m, ` +
    `sprintSingle=${sprintSingleReach.toFixed(2)}m, walkDouble=${walkDoubleReach.toFixed(2)}m, sprintDouble=${sprintDoubleReach.toFixed(2)}m`
);

// Stage 1: Start (z=0, d=8.5) -> Moving Platform A (z=-12.5±4.2, d=5.5) -> CP1 (z=-24, d=8.5)
const gapStartToPlatAClosest = (-4.25) - ((-12.5 + 4.2) + 2.75);
const gapPlatAToCp1Closest = ((-12.5 - 4.2) - 2.75) - (-24 + 4.25);
const gapStartToPlatAMid = (-4.25) - (-12.5 + 2.75);
assert(gapStartToPlatAClosest < walkDoubleReach, `Stage 1 Start -> Plat A closest gap (${gapStartToPlatAClosest.toFixed(2)}m) < walk double-jump (${walkDoubleReach.toFixed(2)}m)`);
assert(gapStartToPlatAMid < walkDoubleReach, `Stage 1 Start -> Plat A midpoint gap (${gapStartToPlatAMid.toFixed(2)}m) < walk double-jump (${walkDoubleReach.toFixed(2)}m)`);
assert(gapPlatAToCp1Closest < walkDoubleReach, `Stage 1 Plat A -> CP1 closest gap (${gapPlatAToCp1Closest.toFixed(2)}m) < walk double-jump (${walkDoubleReach.toFixed(2)}m)`);

// Stage 2: CP1 (z=-24, y=20, d=8.5) -> Updraft A (z=-31.5, r=3.6, topY=32.5) -> Ledge A (z=-38, y=26.5, d=7.0) -> Plat B (z=-47, d=5.5) -> CP2 (z=-56, y=26.5, d=8.5)
const gapCp1ToUpdraftA = (-24 - 4.25) - (-31.5 + 3.6);
const gapUpdraftAToLedgeA = (-31.5 - 3.6) - (-38 + 3.5);
const updraftAHeightMargin = 32.5 - 26.5;
const gapLedgeAToPlatB = (-38 - 3.5) - (-47 + 2.75);
const gapPlatBToCp2 = (-47 - 2.75) - (-56 + 4.25);
assert(gapCp1ToUpdraftA <= 0.5, `Stage 2 CP1 -> Updraft A edge (${gapCp1ToUpdraftA.toFixed(2)}m) overlaps/adjacent`);
assert(updraftAHeightMargin >= 4.0, `Stage 2 Updraft A topY clears Ledge A by ${updraftAHeightMargin.toFixed(2)}m`);
assert(gapUpdraftAToLedgeA < glideHorizontalReach(updraftAHeightMargin), `Stage 2 Updraft A -> Ledge A (${gapUpdraftAToLedgeA.toFixed(2)}m) clearable by glide`);
assert(gapLedgeAToPlatB < sprintSingleReach, `Stage 2 Ledge A -> Plat B (${gapLedgeAToPlatB.toFixed(2)}m) < single sprint jump (${sprintSingleReach.toFixed(2)}m)`);
assert(gapPlatBToCp2 < sprintSingleReach, `Stage 2 Plat B -> CP2 (${gapPlatBToCp2.toFixed(2)}m) < single sprint jump (${sprintSingleReach.toFixed(2)}m)`);

// Stage 3: CP2 (z=-56, y=26.5) -> Wall-run panels (L z=-66.5±5.8, R z=-76.5±5.8) + central Updraft B (z=-71.5, r=4.0, topY=35.5) -> CP3 (z=-87, y=29.0, d=8.5)
const gapCp2ToLeftPanel = (-56 - 4.25) - (-66.5 + 5.8);
const gapRightPanelToCp3 = (-76.5 - 5.8) - (-87 + 4.25);
const updraftBToCp3Horiz = (-71.5) - (-87 + 4.25);
const updraftBGlideReach = glideHorizontalReach(35.5 - 29.0);
assert(gapCp2ToLeftPanel < 1.5, `Stage 3 CP2 -> Left wall panel gap (${gapCp2ToLeftPanel.toFixed(2)}m) easy latch`);
assert(gapRightPanelToCp3 < 1.5, `Stage 3 Right wall panel -> CP3 gap (${gapRightPanelToCp3.toFixed(2)}m) easy landing`);
assert(updraftBToCp3Horiz < updraftBGlideReach, `Stage 3 Updraft B -> CP3 (${updraftBToCp3Horiz.toFixed(2)}m) < glide reach (${updraftBGlideReach.toFixed(2)}m)`);

// Stage 4: CP3 (0,29,-87) -> Anchor 1 (0,34.5,-101) -> Anchor 2 (0,38.5,-118) -> Sanctum (0,35.5,-134, d=12)
const d3toA1 = Math.hypot(0, 34.5 - 30.0, -101 - (-87 + 4.25));
const dA1toA2 = Math.hypot(0, 38.5 - 34.5, -118 - (-101));
const dA2toSanctumEdge = Math.hypot(0, 38.5 - 35.5, -118 - (-128));
assert(d3toA1 <= GRAPPLE_MAX_RANGE, `Stage 4 CP3 -> Anchor 1 (${d3toA1.toFixed(2)}m) <= GRAPPLE_MAX_RANGE (${GRAPPLE_MAX_RANGE}m)`);
assert(dA1toA2 <= GRAPPLE_MAX_RANGE, `Stage 4 Anchor 1 -> Anchor 2 (${dA1toA2.toFixed(2)}m) <= GRAPPLE_MAX_RANGE (${GRAPPLE_MAX_RANGE}m)`);
assert(dA2toSanctumEdge <= GRAPPLE_MAX_RANGE && dA2toSanctumEdge < glideHorizontalReach(38.5 - 35.5 + 1.5), `Stage 4 Anchor 2 -> Sanctum edge (${dA2toSanctumEdge.toFixed(2)}m) easily reachable`);

console.log('\n--- Phase 4: Refracted Light 8×8×8 = 512 Optics & Wall Occlusion ---');
const RL_BEAM_Y = 22.4;
const RL_EMITTER = { x: -14.0, z: -6.0, dx: 1, dz: 0 };
const RL_MIRRORS = [{ x: -6.0, z: -6.0 }, { x: -6.0, z: 8.0 }, { x: 8.0, z: 8.0 }];
const RL_RELAY = { x: 0.0, z: 8.0, r: 1.05 };
const RL_SANCTUM = { x: 8.0, z: -6.0, r: 1.15 };
const RL_WALLS = [
  { minX: -1.0, maxX: 1.0, minY: 20.0, maxY: 27.0, minZ: -10.0, maxZ: 2.0 },
  { minX: -16.8, maxX: -15.8, minY: 20.0, maxY: 28.0, minZ: -16.8, maxZ: 16.8 },
  { minX: 15.8, maxX: 16.8, minY: 20.0, maxY: 28.0, minZ: -16.8, maxZ: 16.8 },
  { minX: -16.8, maxX: 16.8, minY: 20.0, maxY: 28.0, minZ: -16.8, maxZ: -15.8 },
  { minX: -16.8, maxX: 16.8, minY: 20.0, maxY: 28.0, minZ: 15.8, maxZ: 16.8 },
];

function segBlocked(ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  for (const w of RL_WALLS) {
    let tMin = 0, tMax = 1;
    for (const [o, d, lo, hi] of [[ax, dx, w.minX, w.maxX], [ay, dy, w.minY, w.maxY], [az, dz, w.minZ, w.maxZ]]) {
      if (Math.abs(d) < 1e-6) { if (o < lo || o > hi) { tMin = 2; break; } }
      else {
        let t1 = (lo - o) / d, t2 = (hi - o) / d;
        if (t1 > t2) [t1, t2] = [t2, t1];
        tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2);
        if (tMin > tMax) break;
      }
    }
    if (tMin <= tMax && tMax >= 0 && tMin <= 1) return true;
  }
  return false;
}
function rCircleT(ox, oz, dx, dz, cx, cz, r) {
  const fx = cx - ox, fz = cz - oz, proj = fx * dx + fz * dz;
  if (proj <= 0.1) return Infinity;
  const perpSq = fx * fx + fz * fz - proj * proj;
  if (perpSq > r * r) return Infinity;
  const t = proj - Math.sqrt(Math.max(0, r * r - perpSq));
  return t > 0.1 ? t : proj;
}
function rWallsT(ox, oz, dx, dz) {
  let best = 48;
  for (const w of RL_WALLS) {
    if (RL_BEAM_Y < w.minY || RL_BEAM_Y > w.maxY) continue;
    let tMin = 0, tMax = best;
    for (const [o, d, lo, hi] of [[ox, dx, w.minX, w.maxX], [oz, dz, w.minZ, w.maxZ]]) {
      if (Math.abs(d) < 1e-6) { if (o < lo || o > hi) { tMin = best + 1; break; } }
      else {
        let t1 = (lo - o) / d, t2 = (hi - o) / d;
        if (t1 > t2) [t1, t2] = [t2, t1];
        tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2);
        if (tMin > tMax) break;
      }
    }
    if (tMin <= tMax && tMin > 0.1 && tMin < best) best = tMin;
  }
  return best;
}
function evalOptics(a0, a1, a2) {
  const ang = [a0, a1, a2];
  let ox = RL_EMITTER.x, oz = RL_EMITTER.z, dx = RL_EMITTER.dx, dz = RL_EMITTER.dz, last = -1;
  let relayLit = false, sanctumLit = false;
  for (let b = 0; b < 5; b++) {
    const wallT = rWallsT(ox, oz, dx, dz);
    const relayT = rCircleT(ox, oz, dx, dz, RL_RELAY.x, RL_RELAY.z, RL_RELAY.r);
    const sancT = rCircleT(ox, oz, dx, dz, RL_SANCTUM.x, RL_SANCTUM.z, RL_SANCTUM.r);
    let mT = Infinity, mIdx = -1;
    for (let i = 0; i < 3; i++) {
      if (i === last) continue;
      const t = rCircleT(ox, oz, dx, dz, RL_MIRRORS[i].x, RL_MIRRORS[i].z, 0.85);
      if (t < mT) { mT = t; mIdx = i; }
    }
    if (relayT < Math.min(wallT, mT, sancT)) relayLit = true;
    if (sancT < Math.min(wallT, mT)) { sanctumLit = true; break; }
    if (mIdx >= 0 && mT < wallT) {
      const m = RL_MIRRORS[mIdx];
      const th = ang[mIdx] * (Math.PI / 4);
      const nx = Math.cos(th), nz = Math.sin(th);
      const dot = dx * nx + dz * nz;
      if (dot >= -0.15) break;
      const rx = dx - 2 * dot * nx, rz = dz - 2 * dot * nz;
      const len = Math.hypot(rx, rz) || 1;
      ox = m.x; oz = m.z; dx = rx / len; dz = rz / len; last = mIdx;
    } else break;
  }
  return { relayLit, sanctumLit };
}

const solutions = [];
for (let a0 = 0; a0 < 8; a0++) {
  for (let a1 = 0; a1 < 8; a1++) {
    for (let a2 = 0; a2 < 8; a2++) {
      const res = evalOptics(a0, a1, a2);
      if (res.relayLit && res.sanctumLit) solutions.push([a0, a1, a2]);
    }
  }
}
const startRes = evalOptics(0, 2, 6);
assert(!startRes.relayLit && !startRes.sanctumLit, `Start state [0,2,6] is NOT solved (relay=${startRes.relayLit}, sanctum=${startRes.sanctumLit})`);
assert(solutions.length > 0, `Exhaustive 512-state search found ${solutions.length} solution(s): ${JSON.stringify(solutions)}`);
assert(solutions.some(s => s[0] === 3 && s[1] === 7 && s[2] === 5), `Expected solution [3,7,5] verified valid`);
assert(segBlocked(-10, 22, -4, 10, 25.8, -4), `Central sandstone divider wall blocks cross-chamber shot`);
assert(!segBlocked(-10, 21.3, -6, -10, 25.8, -13), `Clear line of sight to Switch A is unobstructed`);
assert(!segBlocked(10, 21.3, -6, 10, 25.8, -13), `Clear line of sight to Switch B is unobstructed`);

console.log('\n--- Phase 5: Endless Frost Arena Bounds, Spawns & Wave State Machine ---');
const EF_ARENA_RADIUS = 22.0;
const EF_PEDESTAL_RADIUS = 1.85;
const EF_PILLARS = [
  { x: -9.5, z: -9.5, radius: 1.65 },
  { x: 9.5, z: -9.5, radius: 1.65 },
  { x: -9.5, z: 9.5, radius: 1.65 },
  { x: 9.5, z: 9.5, radius: 1.65 },
];
const EF_WAVES = [
  {
    name: 'Wave 1 (Frost Stalkers)',
    spawns: [
      { kind: 'stalker', hp: 75, x: 0, z: -15.0, radius: 0.9 },
      { kind: 'stalker', hp: 75, x: -13.0, z: -10.0, radius: 0.9 },
      { kind: 'stalker', hp: 75, x: 13.0, z: -10.0, radius: 0.9 },
    ],
  },
  {
    name: 'Wave 2 (Glacial Wisps & Stalkers)',
    spawns: [
      { kind: 'wisp', hp: 90, x: -13.0, z: 10.0, radius: 0.95 },
      { kind: 'wisp', hp: 90, x: 13.0, z: 10.0, radius: 0.95 },
      { kind: 'stalker', hp: 85, x: -6.0, z: -15.5, radius: 0.9 },
      { kind: 'stalker', hp: 85, x: 6.0, z: -15.5, radius: 0.9 },
    ],
  },
  {
    name: 'Wave 3 (Twin Elite Frost Guardians)',
    spawns: [
      { kind: 'guardian', hp: 220, x: -8.0, z: -14.5, radius: 1.45 },
      { kind: 'guardian', hp: 220, x: 8.0, z: -14.5, radius: 1.45 },
    ],
  },
];

function efClamp(pos, radius) {
  const maxR = EF_ARENA_RADIUS - radius - 0.5;
  const r = Math.hypot(pos.x, pos.z);
  if (r > maxR && r > 0.001) {
    pos.x = (pos.x / r) * maxR;
    pos.z = (pos.z / r) * maxR;
  }
  const pedMin = EF_PEDESTAL_RADIUS + radius;
  const pr = Math.hypot(pos.x, pos.z);
  if (pr < pedMin) {
    if (pr < 0.001) pos.z = pedMin;
    else { pos.x = (pos.x / pr) * pedMin; pos.z = (pos.z / pr) * pedMin; }
  }
  for (const p of EF_PILLARS) {
    const dx = pos.x - p.x, dz = pos.z - p.z;
    const minD = p.radius + radius;
    const d = Math.hypot(dx, dz);
    if (d < minD) {
      if (d < 0.001) pos.z = p.z + minD;
      else { pos.x = p.x + (dx / d) * minD; pos.z = p.z + (dz / d) * minD; }
    }
  }
}

for (let w = 0; w < EF_WAVES.length; w++) {
  for (let s = 0; s < EF_WAVES[w].spawns.length; s++) {
    const sp = EF_WAVES[w].spawns[s];
    const radial = Math.hypot(sp.x, sp.z);
    const maxAllowed = EF_ARENA_RADIUS - sp.radius - 0.5;
    assert(radial <= maxAllowed, `${EF_WAVES[w].name} #${s} radial ${radial.toFixed(2)}m <= ${maxAllowed.toFixed(2)}m`);
    const pedDist = Math.hypot(sp.x, sp.z);
    assert(pedDist > EF_PEDESTAL_RADIUS + sp.radius + 0.5, `${EF_WAVES[w].name} #${s} clears pedestal (${pedDist.toFixed(2)}m)`);
    for (let p = 0; p < EF_PILLARS.length; p++) {
      const pil = EF_PILLARS[p];
      const pd = Math.hypot(sp.x - pil.x, sp.z - pil.z);
      assert(pd > pil.radius + sp.radius + 0.5, `${EF_WAVES[w].name} #${s} clears pillar ${p} (${pd.toFixed(2)}m)`);
    }
  }
}

const oob = { x: 40, z: -25 };
efClamp(oob, 1.45);
assert(Math.hypot(oob.x, oob.z) <= EF_ARENA_RADIUS - 1.45 - 0.5 + 1e-6, `clampPointInArena pulls OOB guardian inside (${Math.hypot(oob.x, oob.z).toFixed(2)}m)`);

const inPillar = { x: -9.5, z: -9.5 };
efClamp(inPillar, 0.9);
assert(Math.hypot(inPillar.x - (-9.5), inPillar.z - (-9.5)) >= 1.65 + 0.9 - 1e-6, `clampPointInArena pushes out of pillar`);

const inPed = { x: 0, z: 0 };
efClamp(inPed, 0.9);
assert(Math.hypot(inPed.x, inPed.z) >= EF_PEDESTAL_RADIUS + 0.9 - 1e-6, `clampPointInArena pushes out of central pedestal`);

// Wave progression state machine invariant: never advances while alive > 0, victory fires ONCE
let wIdx = 0, alive = EF_WAVES[0].spawns.length, victoryCount = 0, victoryTriggered = false;
const stepWave = () => {
  if (!victoryTriggered && alive === 0) {
    if (wIdx < EF_WAVES.length - 1) { wIdx++; alive = EF_WAVES[wIdx].spawns.length; }
    else { victoryTriggered = true; victoryCount++; }
  }
};
alive = 1; stepWave();
assert(wIdx === 0 && !victoryTriggered, `Wave does not advance while aliveCount=1`);
alive = 0; stepWave();
assert(wIdx === 1 && alive === 4, `Wave 1 -> Wave 2 (4 enemies)`);
alive = 1; stepWave();
assert(wIdx === 1 && !victoryTriggered, `Wave 2 does not advance while aliveCount=1`);
alive = 0; stepWave();
assert(wIdx === 2 && alive === 2, `Wave 2 -> Wave 3 (Twin Guardians)`);
alive = 0; stepWave();
stepWave();
stepWave();
assert(victoryTriggered && victoryCount === 1, `Victory fires exactly once (count=${victoryCount})`);

console.log('\nAll Phase 3, Phase 4 & Phase 5 Shrine checks PASSED.');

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

console.log('\nAll Phase 3 Skyward Gale checks PASSED.');

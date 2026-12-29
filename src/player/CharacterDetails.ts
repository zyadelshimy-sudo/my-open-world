import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { normalizeBoneName } from './ProceduralPoses';
import type { NpcId } from '../world/CampNPCs';

/**
 * A single solid-color detail part authored in Y-up adventurer meters (before targetHeight scaling)
 * and bound rigidly to one sanitized bone of `adventurer.glb`.
 */
export interface SkinnedDetailPart {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  boneName: string;
  colorHex: number;
}

const _dummy = new THREE.Object3D();
const _yUpToMeshLocal = new THREE.Matrix4()
  .makeRotationX(Math.PI / 2)
  .premultiply(new THREE.Matrix4().makeScale(0.01, 0.01, 0.01));
// Wait: we want M_mesh * p_yUp = (x/100, -z/100, y/100).
// Let's verify: rotateX(+90°) maps (x, y, z) -> (x, -z, y); scale(0.01) maps to (x/100, -z/100, y/100)! Exact!

function bakePart(
  geometry: THREE.BufferGeometry,
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
  sx: number,
  sy: number,
  sz: number,
  boneName: string,
  colorHex: number
): SkinnedDetailPart {
  _dummy.position.set(px, py, pz);
  _dummy.rotation.set(rx, ry, rz);
  _dummy.scale.set(sx, sy, sz);
  _dummy.updateMatrix();
  return {
    geometry,
    matrix: _dummy.matrix.clone(),
    boneName,
    colorHex,
  };
}

/**
 * Shared crisp face features (eyes with sclera/iris/catchlight, nose bridge, warm lips)
 * sitting cleanly flush on `Adventurer_Head` front skin (measured X=±0.042, Y≈1.658, Z≈0.155..0.178).
 */
function appendFaceParts(
  parts: SkinnedDetailPart[],
  irisColor: number,
  browColor: number,
  lipColor: number,
  skinShadeColor: number
): void {
  const scleraG = new THREE.SphereGeometry(0.0185, 8, 6);
  const irisG = new THREE.SphereGeometry(0.012, 8, 6);
  const pupilG = new THREE.SphereGeometry(0.007, 6, 5);
  const catchG = new THREE.SphereGeometry(0.0036, 5, 4);
  const browG = new THREE.BoxGeometry(0.036, 0.0085, 0.012);
  const noseG = new THREE.ConeGeometry(0.011, 0.028, 5);
  const mouthG = new THREE.BoxGeometry(0.034, 0.0068, 0.009);
  const lashG = new THREE.BoxGeometry(0.034, 0.0048, 0.011);

  for (const side of [-1, 1]) {
    const ex = side * 0.042;
    const ey = 1.656;
    const ez = 0.148;
    // Slight outward wrap angle to hug curved cheeks cleanly
    const yaw = side * 0.24;
    parts.push(bakePart(scleraG, ex, ey, ez, 0, yaw, 0, 1.05, 0.85, 0.40, 'Head', 0xf6f7f5));
    parts.push(bakePart(irisG, ex, ey - 0.001, ez + 0.0050, 0, yaw, 0, 0.90, 0.94, 0.35, 'Head', irisColor));
    parts.push(bakePart(pupilG, ex, ey - 0.001, ez + 0.0080, 0, yaw, 0, 0.88, 0.88, 0.34, 'Head', 0x161c22));
    parts.push(bakePart(catchG, ex + 0.004, ey + 0.004, ez + 0.010, 0, yaw, 0, 1, 1, 0.44, 'Head', 0xffffff));
    parts.push(bakePart(lashG, ex, ey + 0.013, ez + 0.0032, 0, yaw, side * -0.04, 1, 1, 0.78, 'Head', 0x2a1c14));
    parts.push(bakePart(browG, ex, ey + 0.025, ez + 0.0035, 0, yaw, side * -0.05, 0.95, 0.85, 0.92, 'Head', browColor));
  }
  // Subtle sculpted nose bridge & gentle smile accent
  parts.push(bakePart(noseG, 0, 1.635, 0.166, 0.42, 0, 0, 0.82, 0.96, 0.75, 'Head', skinShadeColor));
  parts.push(bakePart(mouthG, 0, 1.602, 0.152, -0.15, 0, 0, 0.94, 0.92, 0.65, 'Head', lipColor));
}

/**
 * Builds rich stylized hair, face, collar, baldric, belt/satchel, wrist bracers, and boot cuff details
 * for the player explorer. Rendered as a single merged vertex-colored SkinnedMesh (1 draw call).
 */
export function buildPlayerDetailParts(): SkinnedDetailPart[] {
  const parts: SkinnedDetailPart[] = [];
  const hairDark = 0x3b261b;
  const hairMid = 0x5c3924;
  const hairLit = 0x7d4e2d;
  const leatherDark = 0x4b2f1d;
  const leatherWarm = 0x744729;
  const brassGold = 0xd6a84a;
  const mantleTeal = 0x1d5b68;
  const trimCream = 0xe8d9bc;
  const skinShade = 0xd1956b;

  // --- Face (Head) ---
  appendFaceParts(parts, 0x248c8a, hairDark, 0xb86252, skinShade);

  // --- Layered Windswept Adventurer Hair (Head) ---
  const lockG = new THREE.ConeGeometry(0.032, 0.11, 5);
  const tuftG = new THREE.DodecahedronGeometry(0.048, 0);
  const bandG = new THREE.TorusGeometry(0.024, 0.008, 5, 10);
  // Swept forehead bangs framing brows cleanly fused into hairline
  parts.push(bakePart(lockG, -0.048, 1.714, 0.144, 0.42, -0.18, 0.56, 1.05, 1.02, 0.58, 'Head', hairMid));
  parts.push(bakePart(lockG, 0.012, 1.720, 0.148, 0.48, 0.10, -0.44, 1.12, 0.96, 0.56, 'Head', hairLit));
  parts.push(bakePart(lockG, 0.060, 1.710, 0.132, 0.36, 0.28, -0.62, 0.96, 1.02, 0.56, 'Head', hairDark));
  // Slim cheek-framing side locks tucked snugly downward (no outward flare!)
  parts.push(bakePart(lockG, 0.088, 1.638, 0.082, 0.08, 0.12, 3.06, 0.48, 1.12, 0.48, 'Head', hairDark));
  parts.push(bakePart(lockG, -0.088, 1.638, 0.082, 0.08, -0.12, -3.06, 0.48, 1.12, 0.48, 'Head', hairDark));
  // Layered crown silhouette tufts
  parts.push(bakePart(tuftG, 0.0, 1.800, 0.035, -0.2, 0.3, 0.1, 1.38, 0.72, 1.48, 'Head', hairMid));
  parts.push(bakePart(tuftG, 0.045, 1.782, -0.005, -0.35, 0.4, -0.2, 1.12, 0.74, 1.28, 'Head', hairLit));
  parts.push(bakePart(tuftG, -0.052, 1.774, 0.008, -0.3, -0.4, 0.25, 1.08, 0.72, 1.22, 'Head', hairDark));
  // Dynamic angled traveler ponytail at back of head with crimson hair tie
  parts.push(bakePart(bandG, 0.0, 1.675, -0.068, 0.42, 0, 0, 1, 1, 1, 'Head', 0x961a18));
  parts.push(bakePart(lockG, 0.0, 1.615, -0.115, -0.85, 0.05, 3.14, 1.1, 1.85, 0.92, 'Head', hairMid));
  parts.push(bakePart(lockG, 0.012, 1.565, -0.155, -0.62, 0.15, 3.0, 0.78, 1.35, 0.72, 'Head', hairLit));

  // --- Collar, Windcrest Brooch Clasp & Mantle Trim (Chest) ---
  const collarG = new THREE.TorusGeometry(0.106, 0.024, 6, 14);
  const broochG = new THREE.OctahedronGeometry(0.026, 0);
  const pauldronG = new THREE.SphereGeometry(0.070, 7, 5, 0, Math.PI * 2, 0, Math.PI * 0.58);
  const strapG = new THREE.BoxGeometry(0.036, 0.28, 0.018);
  const chestPlateG = new THREE.BoxGeometry(0.175, 0.048, 0.022);
  parts.push(bakePart(collarG, 0, 1.490, 0.036, Math.PI * 0.48, 0, 0, 1.12, 0.96, 0.88, 'Chest', mantleTeal));
  parts.push(bakePart(collarG, 0, 1.478, 0.038, Math.PI * 0.48, 0, 0, 1.16, 1.00, 0.42, 'Chest', trimCream));
  parts.push(bakePart(broochG, 0, 1.452, 0.146, 0, 0.25, 0, 0.88, 1.18, 0.50, 'Chest', brassGold));
  // Subtle shoulder guard on left shoulder (UpperArmL)
  parts.push(bakePart(pauldronG, 0.162, 1.460, 0.058, 0.05, 0, -0.45, 1.14, 0.72, 1.02, 'UpperArmL', leatherWarm));
  parts.push(bakePart(pauldronG, 0.168, 1.472, 0.058, 0.05, 0, -0.45, 0.82, 0.52, 0.78, 'UpperArmL', brassGold));
  // Flush diagonal leather baldric strap across Chest
  parts.push(bakePart(strapG, 0.008, 1.352, 0.156, 0.14, 0, -0.60, 1, 1.0, 1, 'Chest', leatherDark));
  parts.push(bakePart(strapG, -0.008, 1.352, -0.162, -0.08, 0, 0.60, 1, 1.02, 1, 'Chest', leatherDark));
  parts.push(bakePart(chestPlateG, 0, 1.404, 0.146, 0.12, 0, 0, 1, 0.78, 0.82, 'Chest', brassGold));

  // --- Layered Utility Belt, Brass Buckle & Side Satchel (Abdomen / Hips) ---
  const beltG = new THREE.CylinderGeometry(0.162, 0.172, 0.064, 12);
  const buckleG = new THREE.BoxGeometry(0.062, 0.058, 0.028);
  const pouchG = new THREE.BoxGeometry(0.072, 0.110, 0.110);
  const pouchFlapG = new THREE.BoxGeometry(0.076, 0.048, 0.114);
  const beltCharmG = new THREE.OctahedronGeometry(0.024, 0);
  parts.push(bakePart(beltG, 0, 1.125, 0.055, 0.04, 0, 0, 1.16, 1.0, 0.94, 'Abdomen', leatherDark));
  parts.push(bakePart(buckleG, 0, 1.125, 0.194, 0.04, 0, 0, 1, 1, 1, 'Abdomen', brassGold));
  // Hip satchel on right flank (-X) and glowing Windcrest vial charm on left (+X)
  parts.push(bakePart(pouchG, -0.188, 1.06, 0.06, 0.08, 0, 0.16, 1, 1, 1, 'Hips', leatherWarm));
  parts.push(bakePart(pouchFlapG, -0.190, 1.102, 0.062, 0.08, 0, 0.16, 1, 1, 1, 'Hips', leatherDark));
  parts.push(bakePart(beltCharmG, 0.182, 1.075, 0.085, 0, 0, 0.2, 0.85, 1.32, 0.85, 'Hips', 0x56f0ea));

  // --- Leather Wrist Bracers on LowerArms (T-pose arm axis is ±X around Y=1.438, Z=0.072) ---
  const bracerG = new THREE.CylinderGeometry(0.045, 0.052, 0.125, 8);
  const cuffTrimG = new THREE.TorusGeometry(0.047, 0.008, 5, 10);
  parts.push(bakePart(bracerG, 0.49, 1.438, 0.074, 0, 0, Math.PI / 2, 1, 1, 0.95, 'LowerArmL', leatherWarm));
  parts.push(bakePart(cuffTrimG, 0.435, 1.438, 0.074, 0, Math.PI / 2, 0, 1, 1, 1, 'LowerArmL', brassGold));
  parts.push(bakePart(bracerG, -0.49, 1.438, 0.074, 0, 0, -Math.PI / 2, 1, 1, 0.95, 'LowerArmR', leatherWarm));
  parts.push(bakePart(cuffTrimG, -0.435, 1.438, 0.074, 0, Math.PI / 2, 0, 1, 1, 1, 'LowerArmR', brassGold));

  // --- Rolled Boot Cuffs & Slim Flush Knee Guards on LowerLegs ---
  const bootCuffG = new THREE.TorusGeometry(0.068, 0.016, 5, 10);
  const kneePadG = new THREE.SphereGeometry(0.036, 7, 5);
  for (const [side, bone] of [[1, 'LowerLegL'], [-1, 'LowerLegR']] as const) {
    parts.push(bakePart(bootCuffG, side * 0.097, 0.415, 0.055, Math.PI / 2, 0, 0, 1.0, 1.15, 1.0, bone, leatherDark));
    parts.push(bakePart(kneePadG, side * 0.097, 0.564, 0.114, 0, 0, 0, 1.05, 0.92, 0.44, bone, leatherWarm));
  }

  return parts;
}

/**
 * Distinct sculpted headpieces, accessories, faces, and stowed back gear for Elowen, Rowan, and Sol.
 * Merged directly into each NPC's single `SkinnedMesh` (+0 extra draw calls!).
 */
export function buildNpcDetailParts(id: NpcId): SkinnedDetailPart[] {
  const parts: SkinnedDetailPart[] = [];
  const brassGold = 0xe2b752;
  const leatherDark = 0x4b2f1d;
  const leatherWarm = 0x7a4e2c;

  if (id === 'elowen') {
    // Warden Elowen: silver-blonde braided bun, golden Warden circlet, teal/gold shoulder pauldrons,
    // forge apron sash, runic charm, and Warden forge-hammer stowed on back.
    const hairSilver = 0xdfd3be;
    const hairShade = 0xbda98d;
    appendFaceParts(parts, 0x2f8a92, 0x8f7a60, 0xb86a5c, 0xc78f6c);

    const bunG = new THREE.SphereGeometry(0.058, 8, 6);
    const circletG = new THREE.TorusGeometry(0.098, 0.011, 5, 14);
    const gemG = new THREE.OctahedronGeometry(0.02, 0);
    const sideLockG = new THREE.ConeGeometry(0.024, 0.11, 5);
    const pauldronG = new THREE.SphereGeometry(0.080, 7, 5, 0, Math.PI * 2, 0, Math.PI * 0.58);
    const collarG = new THREE.TorusGeometry(0.110, 0.026, 6, 12);
    const shaftG = new THREE.CylinderGeometry(0.022, 0.022, 0.90, 6);
    const hammerHeadG = new THREE.BoxGeometry(0.22, 0.095, 0.095);
    const sashG = new THREE.BoxGeometry(0.155, 0.34, 0.024);

    // Hair bun + circlet
    parts.push(bakePart(bunG, 0, 1.775, -0.068, 0, 0, 0, 1.0, 0.95, 1.05, 'Head', hairSilver));
    parts.push(bakePart(bunG, 0, 1.73, -0.045, 0, 0, 0, 1.15, 0.5, 0.8, 'Head', hairShade));
    parts.push(bakePart(sideLockG, 0.090, 1.638, 0.078, 0.08, 0, 3.06, 0.55, 1.12, 0.48, 'Head', hairSilver));
    parts.push(bakePart(sideLockG, -0.090, 1.638, 0.078, 0.08, 0, -3.06, 0.55, 1.12, 0.48, 'Head', hairSilver));
    parts.push(bakePart(circletG, 0, 1.725, 0.062, Math.PI * 0.48, 0, 0, 1.02, 1.08, 0.85, 'Head', brassGold));
    parts.push(bakePart(gemG, 0, 1.724, 0.162, 0, 0, 0, 0.85, 1.15, 0.55, 'Head', 0x52f2ea));
    // Flush Warden collar & twin armored shoulder pauldrons
    parts.push(bakePart(collarG, 0, 1.494, 0.036, Math.PI * 0.48, 0, 0, 1.16, 0.98, 0.92, 'Chest', 0x165a62));
    parts.push(bakePart(pauldronG, 0.166, 1.466, 0.056, 0, 0, -0.42, 1.16, 0.76, 1.05, 'UpperArmL', 0x1b6d75));
    parts.push(bakePart(pauldronG, 0.172, 1.480, 0.056, 0, 0, -0.42, 0.88, 0.56, 0.82, 'UpperArmL', brassGold));
    parts.push(bakePart(pauldronG, -0.166, 1.466, 0.056, 0, 0, 0.42, 1.16, 0.76, 1.05, 'UpperArmR', 0x1b6d75));
    parts.push(bakePart(pauldronG, -0.172, 1.480, 0.056, 0, 0, 0.42, 0.88, 0.56, 0.82, 'UpperArmR', brassGold));
    // Front teal & gold forge tabard sash
    parts.push(bakePart(sashG, 0, 0.97, 0.164, -0.06, 0, 0, 1.0, 1.0, 1.0, 'Hips', 0x1b6d75));
    parts.push(bakePart(gemG, 0, 1.04, 0.184, 0, 0, 0, 1.1, 1.1, 0.5, 'Hips', brassGold));
    // Warden forge hammer stowed diagonally on back
    parts.push(bakePart(shaftG, 0.01, 1.38, -0.22, 0.06, 0, -0.52, 1, 1, 1, 'Chest', leatherDark));
    parts.push(bakePart(hammerHeadG, 0.21, 1.72, -0.22, 0.06, 0, -0.52, 1, 1, 1, 'Chest', 0x6c7a89));
    parts.push(bakePart(gemG, 0.21, 1.72, -0.275, 0.06, 0, -0.52, 1.1, 1.1, 0.5, 'Chest', 0xff9a3e));
    return parts;
  }

  if (id === 'rowan') {
    // Scout Rowan: tousled warm-brown hair, snug feathered forest-green ranger cap, rust neck scarf,
    // waist pouch, wooden arrow quiver + compact scout bow stowed neatly on back.
    const forestGreen = 0x2c5c36;
    const rustRed = 0xc44f2f;
    const featherGold = 0xf2c85b;
    appendFaceParts(parts, 0x4b7b3e, 0x3b261b, 0xa85948, 0xc78f6c);

    const capDomeG = new THREE.ConeGeometry(0.112, 0.16, 8);
    const capBrimG = new THREE.TorusGeometry(0.104, 0.020, 6, 14);
    const featherG = new THREE.BoxGeometry(0.016, 0.13, 0.046);
    const scarfG = new THREE.TorusGeometry(0.108, 0.028, 6, 12);
    const scarfTailG = new THREE.BoxGeometry(0.072, 0.28, 0.020);
    const quiverG = new THREE.CylinderGeometry(0.046, 0.040, 0.44, 6);
    const fletchG = new THREE.ConeGeometry(0.020, 0.072, 4);
    const bowArcG = new THREE.TorusGeometry(0.24, 0.016, 5, 10, Math.PI * 1.05);
    const pouchG = new THREE.BoxGeometry(0.082, 0.105, 0.095);

    // Snug ranger cap with rolled brim & golden side feather
    parts.push(bakePart(capBrimG, 0, 1.728, 0.050, Math.PI * 0.47, 0, 0.04, 1.04, 1.12, 0.85, 'Head', forestGreen));
    parts.push(bakePart(capDomeG, 0.008, 1.798, 0.024, -0.26, 0, 0.10, 1.02, 1.0, 1.12, 'Head', forestGreen));
    parts.push(bakePart(featherG, 0.102, 1.80, 0.030, -0.28, 0.15, -0.26, 1, 1, 1, 'Head', featherGold));
    // Thick wrapped rust-red scout neck scarf & neat back tail (no floating front block)
    parts.push(bakePart(scarfG, 0, 1.498, 0.036, Math.PI * 0.48, 0, 0, 1.12, 0.96, 0.94, 'Chest', rustRed));
    parts.push(bakePart(scarfTailG, -0.082, 1.34, -0.172, 0.20, 0.08, 0.22, 1, 1, 1, 'Chest', rustRed));
    // Scout leather belt pouch
    parts.push(bakePart(pouchG, 0.190, 1.06, 0.065, 0.05, 0, -0.15, 1, 1, 1, 'Hips', leatherWarm));
    // Quiver with feathered arrow tips + compact scout bow tucked cleanly on back
    parts.push(bakePart(quiverG, -0.06, 1.36, -0.210, 0.06, 0, -0.42, 1, 1, 1, 'Chest', leatherDark));
    parts.push(bakePart(fletchG, -0.15, 1.59, -0.206, 0.06, 0, -0.42, 1, 1, 1, 'Chest', 0xf4ece0));
    parts.push(bakePart(fletchG, -0.11, 1.61, -0.224, 0.06, 0, -0.32, 1, 1, 1, 'Chest', rustRed));
    parts.push(bakePart(bowArcG, 0.01, 1.36, -0.215, 0.04, 0, 0.72, 1, 1, 1, 'Chest', leatherWarm));
    return parts;
  }

  // Archivist Sol: indigo-and-gold desert scholar turban with sun-crest brow emblem & draped scarf tail,
  // neat brass scholar spectacles, flush sandstone sash, and rolled ancient scroll case on back!
  const indigo = 0x26356b;
  const sandstone = 0xe8c88c;
  appendFaceParts(parts, 0xc87d2e, 0x3b261b, 0xa86452, 0xb87f5a);

  const turbanG = new THREE.TorusGeometry(0.112, 0.044, 7, 14);
  const turbanTopG = new THREE.SphereGeometry(0.106, 8, 6);
  const tailG = new THREE.BoxGeometry(0.105, 0.34, 0.022);
  const emblemG = new THREE.OctahedronGeometry(0.024, 0);
  const specRingG = new THREE.TorusGeometry(0.020, 0.0038, 5, 10);
  const sashG = new THREE.BoxGeometry(0.068, 0.32, 0.020);
  const scrollG = new THREE.CylinderGeometry(0.045, 0.045, 0.44, 7);
  const capG = new THREE.CylinderGeometry(0.052, 0.052, 0.045, 7);
  const satchelG = new THREE.BoxGeometry(0.1, 0.14, 0.13);

  // Layered desert scholar turban + gold sun-crest emblem + trailing cloth tail
  parts.push(bakePart(turbanG, 0, 1.735, 0.055, Math.PI * 0.46, 0, 0, 1.08, 1.14, 0.90, 'Head', indigo));
  parts.push(bakePart(turbanG, 0, 1.766, 0.042, Math.PI * 0.48, 0, 0.12, 1.02, 1.08, 0.84, 'Head', sandstone));
  parts.push(bakePart(turbanTopG, 0, 1.774, 0.045, 0, 0, 0, 0.98, 0.78, 1.04, 'Head', indigo));
  parts.push(bakePart(emblemG, 0, 1.744, 0.168, 0, 0, 0, 0.88, 1.22, 0.46, 'Head', brassGold));
  parts.push(bakePart(tailG, 0.08, 1.56, -0.095, -0.25, 0.2, 0.18, 1, 1, 1, 'Head', sandstone));
  // Slim brass scholar spectacles hugging eyes
  parts.push(bakePart(specRingG, 0.042, 1.656, 0.160, 0, 0.22, 0, 1, 1, 1, 'Head', brassGold));
  parts.push(bakePart(specRingG, -0.042, 1.656, 0.160, 0, -0.22, 0, 1, 1, 1, 'Head', brassGold));
  // Flush desert sash & rolled ancient scroll case on back + satchel
  parts.push(bakePart(sashG, 0.008, 1.345, 0.158, 0.12, 0, 0.56, 1, 1, 1, 'Chest', sandstone));
  parts.push(bakePart(sashG, -0.008, 1.345, -0.168, -0.08, 0, -0.56, 1, 1, 1, 'Chest', sandstone));
  parts.push(bakePart(scrollG, 0.0, 1.36, -0.225, 0.05, 0, 0.85, 1, 1, 1, 'Chest', 0xf2dfc0));
  parts.push(bakePart(capG, 0.165, 1.505, -0.220, 0.05, 0, 0.85, 1, 1, 1, 'Chest', brassGold));
  parts.push(bakePart(capG, -0.165, 1.215, -0.230, 0.05, 0, 0.85, 1, 1, 1, 'Chest', brassGold));
  parts.push(bakePart(satchelG, -0.195, 1.05, 0.055, 0.06, 0, 0.14, 1, 1, 1, 'Hips', leatherWarm));
  return parts;
}

/**
 * Converts Y-up `SkinnedDetailPart[]` into normalized non-indexed vertex-colored geometries
 * bound to exact bone indices of the provided `skeleton` (in `Adventurer_Merged` mesh-local space).
 */
export function buildDetailGeometryForSkeleton(
  parts: SkinnedDetailPart[],
  skeleton: THREE.Skeleton,
  disposePartGeoms = true
): THREE.BufferGeometry | null {
  if (parts.length === 0) return null;

  const boneIndexMap = new Map<string, number>();
  for (let i = 0; i < skeleton.bones.length; i++) {
    boneIndexMap.set(normalizeBoneName(skeleton.bones[i].name), i);
  }
  const fallbackBoneIdx = boneIndexMap.get('Chest') ?? 0;

  const prepared: THREE.BufferGeometry[] = [];
  const tmpColor = new THREE.Color();
  const meshMat = new THREE.Matrix4();
  const uniqueGeoms = new Set<THREE.BufferGeometry>();

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    uniqueGeoms.add(p.geometry);
    const bIdx = boneIndexMap.get(normalizeBoneName(p.boneName)) ?? fallbackBoneIdx;

    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    meshMat.multiplyMatrices(_yUpToMeshLocal, p.matrix);
    g.applyMatrix4(meshMat);
    if (!g.attributes.normal) g.computeVertexNormals();

    const posAttr = g.attributes.position;
    const normAttr = g.attributes.normal;
    const vertCount = posAttr.count;

    const posArr = new Float32Array(vertCount * 3);
    const normArr = new Float32Array(vertCount * 3);
    const colArr = new Float32Array(vertCount * 3);
    const idxArr = new Uint16Array(vertCount * 4);
    const wtArr = new Float32Array(vertCount * 4);

    tmpColor.setHex(p.colorHex);
    for (let v = 0; v < vertCount; v++) {
      const p3 = v * 3;
      posArr[p3] = posAttr.getX(v);
      posArr[p3 + 1] = posAttr.getY(v);
      posArr[p3 + 2] = posAttr.getZ(v);

      normArr[p3] = normAttr.getX(v);
      normArr[p3 + 1] = normAttr.getY(v);
      normArr[p3 + 2] = normAttr.getZ(v);

      colArr[p3] = tmpColor.r;
      colArr[p3 + 1] = tmpColor.g;
      colArr[p3 + 2] = tmpColor.b;

      const p4 = v * 4;
      idxArr[p4] = bIdx;
      wtArr[p4] = 1.0;
    }

    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    out.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    out.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idxArr, 4));
    out.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wtArr, 4));
    prepared.push(out);
    g.dispose();
  }

  if (disposePartGeoms) {
    for (const g of uniqueGeoms) g.dispose();
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
  if (!merged) return null;
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Creates Skinned Draw Call #2 for the player explorer containing face, layered hair,
 * collar/brooch, baldric, belt/satchel, wrist bracers, and boot cuffs bound to `mergedBody.skeleton`.
 */
export function buildPlayerDetailSkinnedMesh(mergedBody: THREE.SkinnedMesh): THREE.SkinnedMesh | null {
  const parts = buildPlayerDetailParts();
  const detailGeom = buildDetailGeometryForSkeleton(parts, mergedBody.skeleton, true);
  if (!detailGeom) return null;

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.08,
    envMapIntensity: 0.55,
  });
  applyFresnelRim(mat, 0.85);
  mat.needsUpdate = true;

  const detailMesh = new THREE.SkinnedMesh(detailGeom, mat);
  detailMesh.name = 'Adventurer_Detail';
  detailMesh.position.copy(mergedBody.position);
  detailMesh.quaternion.copy(mergedBody.quaternion);
  detailMesh.scale.copy(mergedBody.scale);
  detailMesh.castShadow = false;
  detailMesh.receiveShadow = true;
  detailMesh.frustumCulled = false;
  detailMesh.bind(mergedBody.skeleton, mergedBody.bindMatrix.clone());

  if (mergedBody.parent) {
    mergedBody.parent.add(detailMesh);
  }
  return detailMesh;
}

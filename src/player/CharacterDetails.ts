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

/** Palette for body-prim recoloring (sleeves, legwear, boots, shorts) shared by player and NPCs. */
export interface BodyPalette {
  skin: number;
  sleeve: number;
  legwear: number;
  sock: number;
  boot: number;
  shorts: number;
}

export const PLAYER_BODY_PALETTE: BodyPalette = {
  skin: 0xd9955e, // warm sun-kissed tan (was chalky 0xf0bc90)
  sleeve: 0x9c4a35, // rust-red long sleeves: strong contrast against teal tunic and tan hands
  legwear: 0x2f3a52, // slate-indigo leggings: contrast against tan boots + steel knee guards
  sock: 0xe4d6b4,
  boot: 0x3c2515,
  shorts: 0x7a5232,
};

/**
 * Bone-aware recolor of the Quaternius adventurer prims:
 * `white` on arm bones = sleeves, `white` on leg bones = sock cuffs, bare-`skin` legs become legwear.
 */
export function recolorBodyVertex(matName: string, bone: string, color: THREE.Color, pal: BodyPalette): void {
  const isArm = bone.startsWith('LowerArm') || bone.startsWith('UpperArm');
  const isLeg = bone.startsWith('LowerLeg') || bone.startsWith('UpperLeg');
  if (matName.includes('white')) {
    if (isArm) color.setHex(pal.sleeve);
    else if (isLeg) color.setHex(pal.sock);
  } else if (matName.includes('skin') && isLeg) {
    color.setHex(pal.legwear);
  }
}

/** Parametric face so every character gets its own eyes, brows, nose, mouth and markings. */
export interface FaceStyle {
  iris: number;
  brow: number;
  lip: number;
  skinShade: number;
  eyeW: number; // sclera X scale
  eyeH: number; // sclera Y scale (lid openness)
  eyeGap: number; // half distance between eyes
  eyeY: number;
  browTilt: number; // + = outer end raised (friendly), - = outer end lowered (stern)
  browThick: number;
  browLift: number;
  noseS: number;
  noseLen: number;
  lipW: number;
  smile: number; // mouth-corner lift in radians
  lashes: boolean;
  freckles?: number;
  scar?: number;
}

export const PLAYER_FACE: FaceStyle = {
  iris: 0x248c8a, brow: 0x3b261b, lip: 0xb86252, skinShade: 0xc27c50,
  eyeW: 1.0, eyeH: 1.0, eyeGap: 0.042, eyeY: 1.656, browTilt: 0.06, browThick: 1.0, browLift: 0.025,
  noseS: 1.0, noseLen: 1.0, lipW: 1.0, smile: 0.22, lashes: true,
};

/**
 * Face features sitting flush on `Adventurer_Head` front skin (X=±0.042, Y≈1.658, Z≈0.155..0.178).
 */
function appendFaceParts(parts: SkinnedDetailPart[], f: FaceStyle): void {
  const scleraG = new THREE.SphereGeometry(0.0185, 8, 6);
  const irisG = new THREE.SphereGeometry(0.012, 8, 6);
  const pupilG = new THREE.SphereGeometry(0.007, 6, 5);
  const catchG = new THREE.SphereGeometry(0.0036, 5, 4);
  const browG = new THREE.BoxGeometry(0.036, 0.0085, 0.012);
  const noseG = new THREE.ConeGeometry(0.011, 0.028, 5);
  const mouthG = new THREE.BoxGeometry(0.022, 0.0068, 0.009);
  const cornerG = new THREE.BoxGeometry(0.012, 0.0062, 0.009);
  const lashG = new THREE.BoxGeometry(0.034, 0.0048, 0.011);
  const dotG = new THREE.SphereGeometry(0.0046, 4, 3);
  const scarG = new THREE.BoxGeometry(0.05, 0.0042, 0.006);

  for (const side of [-1, 1]) {
    const ex = side * f.eyeGap;
    const ey = f.eyeY;
    const ez = 0.148;
    const yaw = side * 0.24;
    parts.push(bakePart(scleraG, ex, ey, ez, 0, yaw, 0, 1.05 * f.eyeW, 0.85 * f.eyeH, 0.40, 'Head', 0xf6f7f5));
    parts.push(bakePart(irisG, ex, ey - 0.001, ez + 0.0050, 0, yaw, 0, 0.90, 0.94 * Math.min(1, f.eyeH + 0.1), 0.35, 'Head', f.iris));
    parts.push(bakePart(pupilG, ex, ey - 0.001, ez + 0.0080, 0, yaw, 0, 0.88, 0.88, 0.34, 'Head', 0x161c22));
    parts.push(bakePart(catchG, ex + 0.004, ey + 0.004, ez + 0.010, 0, yaw, 0, 1, 1, 0.44, 'Head', 0xffffff));
    if (f.lashes) {
      parts.push(bakePart(lashG, ex, ey + 0.013 * f.eyeH, ez + 0.0032, 0, yaw, side * -0.04, 1, 1, 0.78, 'Head', 0x2a1c14));
    }
    parts.push(bakePart(browG, ex, ey + f.browLift, ez + 0.0035, 0, yaw, side * -f.browTilt, 0.95, 0.85 * f.browThick, 0.92, 'Head', f.brow));
  }
  parts.push(bakePart(noseG, 0, 1.635, 0.166, 0.42, 0, 0, 0.82 * f.noseS, 0.96 * f.noseLen, 0.75 * f.noseS, 'Head', f.skinShade));
  // Mouth: center bar + two corner bars lifted by `smile`
  parts.push(bakePart(mouthG, 0, 1.602, 0.153, -0.15, 0, 0, f.lipW, 0.92, 0.65, 'Head', f.lip));
  for (const side of [-1, 1]) {
    parts.push(bakePart(cornerG, side * 0.0155 * f.lipW, 1.602 + Math.sin(f.smile) * 0.006, 0.150, -0.15, side * 0.3, side * f.smile, 1, 0.9, 0.65, 'Head', f.lip));
  }
  if (f.freckles !== undefined) {
    const pts: Array<[number, number, number]> = [
      [0.026, 1.634, 0.158], [0.040, 1.628, 0.152], [0.014, 1.628, 0.163],
      [-0.026, 1.634, 0.158], [-0.040, 1.628, 0.152], [-0.014, 1.628, 0.163],
    ];
    for (const [x, y, z] of pts) parts.push(bakePart(dotG, x, y, z, 0, 0, 0, 1, 1, 0.6, 'Head', f.freckles));
  }
  if (f.scar !== undefined) {
    parts.push(bakePart(scarG, 0.062, 1.628, 0.132, 0, 0.9, -0.7, 1, 1, 1, 'Head', f.scar));
  }
}

/** Reads as steel plate: three overlapping lames + brass rim + rivets over the arm axis (T-pose X axis). */
function appendPauldron(parts: SkinnedDetailPart[], bone: 'UpperArmL' | 'UpperArmR', side: 1 | -1, plate: number[], rim: number): void {
  const domeG = new THREE.SphereGeometry(0.078, 9, 5, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const rimG = new THREE.TorusGeometry(0.0775, 0.0064, 4, 12);
  const rivetG = new THREE.SphereGeometry(0.0085, 5, 4);
  const lames: Array<[number, number, number, number]> = [
    // [x along arm, y, radius scale, x-stretch]
    [0.200, 1.452, 1.00, 1.15],
    [0.246, 1.440, 0.86, 1.05],
    [0.288, 1.430, 0.72, 0.95],
  ];
  for (let i = 0; i < lames.length; i++) {
    const [x, y, rs, xs] = lames[i];
    parts.push(bakePart(domeG, side * x, y, 0.06, 0, 0, 0, xs * rs, 0.62 * rs, 1.0 * rs, bone, plate[i]));
    parts.push(bakePart(rimG, side * x, y, 0.06, Math.PI / 2, 0, 0, xs * rs, 1.0 * rs, 0.9 * rs, bone, rim));
  }
  parts.push(bakePart(rivetG, side * 0.195, 1.497, 0.062, 0, 0, 0, 1, 1, 1, bone, rim));
  parts.push(bakePart(rivetG, side * 0.248, 1.479, 0.062, 0, 0, 0, 0.9, 0.9, 0.9, bone, rim));
}

/** A strap running diagonally over the torso: short boxes that follow the chest curvature (no floating slabs). */
function appendCurvedStrap(
  parts: SkinnedDetailPart[],
  x0: number, y0: number, x1: number, y1: number,
  back: boolean, color: number, width: number, bone: string
): void {
  const N = 6;
  const cz = -0.027;
  const R = 0.176;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const segLen = Math.hypot(dx, dy) / N;
  const roll = Math.atan2(dy, dx) - Math.PI / 2; // box long axis (Y) -> strap direction
  const strapG = new THREE.BoxGeometry(width, segLen * 1.18, 0.014);
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) / N;
    const x = x0 + dx * t;
    const y = y0 + dy * t;
    const zz = Math.sqrt(Math.max(0.0004, R * R - x * x));
    const z = back ? cz - zz - 0.002 : cz + zz + 0.002;
    const yaw = Math.asin(Math.max(-0.95, Math.min(0.95, x / R))) * (back ? -1 : 1);
    parts.push(bakePart(strapG, x, y, z, 0, yaw, roll, 1, 1, 1, bone, color));
  }
}

/**
 * Builds rich stylized hair, face, collar, straps, pauldron, belt/satchel, bracers, knee guards and boot cuffs
 * for the player explorer. Rendered as a single merged vertex-colored SkinnedMesh (1 draw call).
 */
export function buildPlayerDetailParts(): SkinnedDetailPart[] {
  const parts: SkinnedDetailPart[] = [];
  const hairDark = 0x3b261b;
  const hairMid = 0x5c3924;
  const hairLit = 0x7d4e2d;
  const leatherDark = 0x3d2314;
  const leatherWarm = 0x8a5630;
  const brassGold = 0xe2b24c;
  const mantleTeal = 0x1d5b68;
  const trimCream = 0xe8d9bc;
  const steel = [0xb4c6ca, 0x9bb0b6, 0x839aa1];

  // --- Face (Head) ---
  appendFaceParts(parts, PLAYER_FACE);

  // --- Layered Windswept Adventurer Hair (Head) ---
  const lockG = new THREE.ConeGeometry(0.032, 0.11, 5);
  const tuftG = new THREE.DodecahedronGeometry(0.048, 0);
  const bandG = new THREE.TorusGeometry(0.024, 0.008, 5, 10);
  parts.push(bakePart(lockG, -0.048, 1.714, 0.144, 0.42, -0.18, 0.56, 1.05, 1.02, 0.58, 'Head', hairMid));
  parts.push(bakePart(lockG, 0.012, 1.720, 0.148, 0.48, 0.10, -0.44, 1.12, 0.96, 0.56, 'Head', hairLit));
  parts.push(bakePart(lockG, 0.060, 1.710, 0.132, 0.36, 0.28, -0.62, 0.96, 1.02, 0.56, 'Head', hairDark));
  parts.push(bakePart(lockG, 0.088, 1.638, 0.082, 0.08, 0.12, 3.06, 0.48, 1.12, 0.48, 'Head', hairDark));
  parts.push(bakePart(lockG, -0.088, 1.638, 0.082, 0.08, -0.12, -3.06, 0.48, 1.12, 0.48, 'Head', hairDark));
  parts.push(bakePart(tuftG, 0.0, 1.800, 0.035, -0.2, 0.3, 0.1, 1.38, 0.72, 1.48, 'Head', hairMid));
  parts.push(bakePart(tuftG, 0.045, 1.782, -0.005, -0.35, 0.4, -0.2, 1.12, 0.74, 1.28, 'Head', hairLit));
  parts.push(bakePart(tuftG, -0.052, 1.774, 0.008, -0.3, -0.4, 0.25, 1.08, 0.72, 1.22, 'Head', hairDark));
  parts.push(bakePart(bandG, 0.0, 1.675, -0.068, 0.42, 0, 0, 1, 1, 1, 'Head', 0x961a18));
  parts.push(bakePart(lockG, 0.0, 1.615, -0.115, -0.85, 0.05, 3.14, 1.1, 1.85, 0.92, 'Head', hairMid));
  parts.push(bakePart(lockG, 0.012, 1.565, -0.155, -0.62, 0.15, 3.0, 0.78, 1.35, 0.72, 'Head', hairLit));

  // --- Collar & brooch ---
  const collarG = new THREE.TorusGeometry(0.106, 0.024, 6, 14);
  const broochG = new THREE.OctahedronGeometry(0.026, 0);
  parts.push(bakePart(collarG, 0, 1.490, 0.036, Math.PI * 0.48, 0, 0, 1.12, 0.96, 0.88, 'Chest', mantleTeal));
  parts.push(bakePart(collarG, 0, 1.478, 0.038, Math.PI * 0.48, 0, 0, 1.16, 1.00, 0.42, 'Chest', trimCream));
  parts.push(bakePart(broochG, 0.052, 1.352, 0.158, 0, 0.25, 0, 0.88, 1.18, 0.50, 'Chest', brassGold));

  // --- Steel pauldron (left shoulder) with brass rim, rivets & strap anchor on the right shoulder ---
  appendPauldron(parts, 'UpperArmL', 1, steel, brassGold);
  const shoulderStrapG = new THREE.BoxGeometry(0.052, 0.014, 0.12);
  parts.push(bakePart(shoulderStrapG, -0.108, 1.508, 0.02, 0, 0, -0.18, 1, 1, 1, 'Chest', leatherDark));

  // --- Chest baldric (front, right shoulder -> left hip) + matching back strap + weapon harness arcs ---
  appendCurvedStrap(parts, -0.105, 1.50, 0.100, 1.19, false, leatherDark, 0.040, 'Chest');
  appendCurvedStrap(parts, 0.105, 1.50, -0.100, 1.19, true, leatherDark, 0.040, 'Chest');
  const buckleG = new THREE.BoxGeometry(0.044, 0.044, 0.012);
  const buckleHoleG = new THREE.BoxGeometry(0.026, 0.026, 0.016);
  parts.push(bakePart(buckleG, -0.012, 1.382, 0.170, 0, 0.0, 0.58, 1, 1, 1, 'Chest', brassGold));
  parts.push(bakePart(buckleHoleG, -0.012, 1.382, 0.171, 0, 0.0, 0.58, 1, 1, 1, 'Chest', leatherDark));
  const rivetG = new THREE.SphereGeometry(0.0075, 5, 4);
  parts.push(bakePart(rivetG, -0.074, 1.452, 0.158, 0, 0, 0, 1, 1, 1, 'Chest', brassGold));
  parts.push(bakePart(rivetG, 0.056, 1.250, 0.160, 0, 0, 0, 1, 1, 1, 'Chest', brassGold));
  // Back harness arcs the stowed weapons rest on (arc spans the back half of the ring)
  const harnessG = new THREE.TorusGeometry(0.215, 0.011, 4, 16, Math.PI);
  parts.push(bakePart(harnessG, 0, 1.43, -0.020, -Math.PI / 2, 0, 0, 0.96, 1.08, 1, 'Chest', leatherDark));
  parts.push(bakePart(harnessG, 0, 1.17, -0.020, -Math.PI / 2, 0, 0, 0.96, 1.08, 1, 'Chest', leatherDark));
  const harnessBuckleG = new THREE.BoxGeometry(0.03, 0.034, 0.014);
  parts.push(bakePart(harnessBuckleG, 0, 1.43, -0.262, 0, 0, 0, 1, 1, 1, 'Chest', brassGold));
  parts.push(bakePart(harnessBuckleG, 0, 1.17, -0.262, 0, 0, 0, 1, 1, 1, 'Chest', brassGold));

  // --- Layered Utility Belt, Brass Buckle & Side Satchel (Abdomen / Hips) ---
  const beltG = new THREE.CylinderGeometry(0.162, 0.172, 0.064, 12);
  const beltBuckleG = new THREE.BoxGeometry(0.062, 0.058, 0.028);
  const pouchG = new THREE.BoxGeometry(0.072, 0.110, 0.110);
  const pouchFlapG = new THREE.BoxGeometry(0.076, 0.048, 0.114);
  const beltCharmG = new THREE.OctahedronGeometry(0.024, 0);
  parts.push(bakePart(beltG, 0, 1.125, 0.055, 0.04, 0, 0, 1.16, 1.0, 0.94, 'Abdomen', leatherDark));
  parts.push(bakePart(beltBuckleG, 0, 1.125, 0.194, 0.04, 0, 0, 1, 1, 1, 'Abdomen', brassGold));
  parts.push(bakePart(pouchG, -0.188, 1.06, 0.06, 0.08, 0, 0.16, 1, 1, 1, 'Hips', leatherWarm));
  parts.push(bakePart(pouchFlapG, -0.190, 1.102, 0.062, 0.08, 0, 0.16, 1, 1, 1, 'Hips', leatherDark));
  parts.push(bakePart(beltCharmG, 0.182, 1.075, 0.085, 0, 0, 0.2, 0.85, 1.32, 0.85, 'Hips', 0x56f0ea));

  // --- Dark leather bracers + brass cuff rings over the rust sleeves (T-pose arm axis is ±X, Y=1.438, Z=0.072) ---
  const bracerG = new THREE.CylinderGeometry(0.045, 0.052, 0.125, 8);
  const cuffTrimG = new THREE.TorusGeometry(0.047, 0.008, 5, 10);
  parts.push(bakePart(bracerG, 0.49, 1.438, 0.074, 0, 0, Math.PI / 2, 1, 1, 0.95, 'LowerArmL', leatherDark));
  parts.push(bakePart(cuffTrimG, 0.435, 1.438, 0.074, 0, Math.PI / 2, 0, 1, 1, 1, 'LowerArmL', brassGold));
  parts.push(bakePart(bracerG, -0.49, 1.438, 0.074, 0, 0, -Math.PI / 2, 1, 1, 0.95, 'LowerArmR', leatherDark));
  parts.push(bakePart(cuffTrimG, -0.435, 1.438, 0.074, 0, Math.PI / 2, 0, 1, 1, 1, 'LowerArmR', brassGold));

  // --- Boot cuffs + real knee guards: steel cap, brass rim, two leather straps wrapping the leg ---
  const bootCuffG = new THREE.TorusGeometry(0.068, 0.016, 5, 10);
  const kneeCapG = new THREE.SphereGeometry(0.056, 9, 5, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const kneeRimG = new THREE.TorusGeometry(0.056, 0.0075, 4, 12);
  const kneeStrapG = new THREE.TorusGeometry(0.070, 0.0085, 4, 12);
  for (const [side, bone] of [[1, 'LowerLegL'], [-1, 'LowerLegR']] as const) {
    const lx = side * 0.097;
    parts.push(bakePart(bootCuffG, lx, 0.415, 0.055, Math.PI / 2, 0, 0, 1.0, 1.15, 1.0, bone, 0x5a3a22));
    parts.push(bakePart(kneeCapG, lx, 0.566, 0.112, Math.PI / 2, 0, 0, 1.0, 1.0, 0.62, bone, steel[0]));
    parts.push(bakePart(kneeRimG, lx, 0.566, 0.112, 0, 0, 0, 1, 1, 0.8, bone, brassGold));
    parts.push(bakePart(kneeStrapG, lx, 0.616, 0.055, Math.PI / 2, 0, 0, 1, 1, 1, bone, leatherDark));
    parts.push(bakePart(kneeStrapG, lx, 0.516, 0.055, Math.PI / 2, 0, 0, 0.98, 1, 0.98, bone, leatherDark));
  }

  return parts;
}

/**
 * Distinct faces, hair, accessories and stowed back gear for Elowen, Rowan, and Sol.
 * Merged directly into each NPC's single `SkinnedMesh` (+0 extra draw calls!).
 */
export function buildNpcDetailParts(id: NpcId): SkinnedDetailPart[] {
  const parts: SkinnedDetailPart[] = [];
  const brassGold = 0xe2b752;
  const leatherDark = 0x3d2314;
  const leatherWarm = 0x8a5630;
  const lockG = new THREE.ConeGeometry(0.032, 0.11, 5);
  const gemG = new THREE.OctahedronGeometry(0.02, 0);

  if (id === 'elowen') {
    // Warden Elowen: stern high-browed face with a forge scar, silver braided bun + long braid, golden circlet,
    // twin steel/teal pauldrons, and a forge hammer on the back. Sturdy build (see CampNPCs scale).
    const hairSilver = 0xe6dcc8;
    const hairShade = 0xbda98d;
    appendFaceParts(parts, {
      iris: 0x2f8a92, brow: 0x8f7a60, lip: 0xa8584c, skinShade: 0xb97a58,
      eyeW: 0.9, eyeH: 0.72, eyeGap: 0.040, eyeY: 1.656, browTilt: -0.20, browThick: 1.2, browLift: 0.022,
      noseS: 0.9, noseLen: 1.1, lipW: 0.85, smile: -0.04, lashes: false, scar: 0xe8c0a4,
    });
    const bunG = new THREE.SphereGeometry(0.058, 8, 6);
    const braidG = new THREE.SphereGeometry(0.030, 6, 5);
    const circletG = new THREE.TorusGeometry(0.098, 0.011, 5, 14);
    const sideLockG = new THREE.ConeGeometry(0.024, 0.11, 5);
    const collarG = new THREE.TorusGeometry(0.110, 0.026, 6, 12);
    const shaftG = new THREE.CylinderGeometry(0.022, 0.022, 0.90, 6);
    const hammerHeadG = new THREE.BoxGeometry(0.22, 0.095, 0.095);
    const sashG = new THREE.BoxGeometry(0.155, 0.34, 0.024);

    parts.push(bakePart(bunG, 0, 1.775, -0.068, 0, 0, 0, 1.0, 0.95, 1.05, 'Head', hairSilver));
    parts.push(bakePart(bunG, 0, 1.73, -0.045, 0, 0, 0, 1.15, 0.5, 0.8, 'Head', hairShade));
    parts.push(bakePart(lockG, 0.020, 1.738, 0.138, 0.5, 0, -0.5, 1.0, 0.95, 0.5, 'Head', hairSilver));
    parts.push(bakePart(lockG, -0.040, 1.736, 0.134, 0.5, 0, 0.5, 1.0, 0.95, 0.5, 'Head', hairSilver));
    parts.push(bakePart(sideLockG, 0.090, 1.638, 0.078, 0.08, 0, 3.06, 0.55, 1.12, 0.48, 'Head', hairSilver));
    parts.push(bakePart(sideLockG, -0.090, 1.638, 0.078, 0.08, 0, -3.06, 0.55, 1.12, 0.48, 'Head', hairSilver));
    // Long braid down the back (5 beads)
    for (let i = 0; i < 5; i++) {
      parts.push(bakePart(braidG, 0.0, 1.64 - i * 0.085, -0.108 - i * 0.012, 0, 0, 0, 1.0 - i * 0.08, 1.15, 0.9, i < 4 ? 'Head' : 'Neck', i % 2 ? hairShade : hairSilver));
    }
    parts.push(bakePart(circletG, 0, 1.725, 0.062, Math.PI * 0.48, 0, 0, 1.02, 1.08, 0.85, 'Head', brassGold));
    parts.push(bakePart(gemG, 0, 1.724, 0.162, 0, 0, 0, 0.85, 1.15, 0.55, 'Head', 0x52f2ea));
    parts.push(bakePart(collarG, 0, 1.494, 0.036, Math.PI * 0.48, 0, 0, 1.16, 0.98, 0.92, 'Chest', 0x165a62));
    appendPauldron(parts, 'UpperArmL', 1, [0x2a8a93, 0x237a83, 0x1d6a72], brassGold);
    appendPauldron(parts, 'UpperArmR', -1, [0x2a8a93, 0x237a83, 0x1d6a72], brassGold);
    appendCurvedStrap(parts, -0.105, 1.50, 0.100, 1.19, false, leatherDark, 0.040, 'Chest');
    parts.push(bakePart(sashG, 0, 0.97, 0.164, -0.06, 0, 0, 1.0, 1.0, 1.0, 'Hips', 0x1b6d75));
    parts.push(bakePart(gemG, 0, 1.04, 0.184, 0, 0, 0, 1.1, 1.1, 0.5, 'Hips', brassGold));
    parts.push(bakePart(shaftG, 0.01, 1.38, -0.22, 0.06, 0, -0.52, 1, 1, 1, 'Chest', leatherDark));
    parts.push(bakePart(hammerHeadG, 0.21, 1.72, -0.22, 0.06, 0, -0.52, 1, 1, 1, 'Chest', 0x6c7a89));
    parts.push(bakePart(gemG, 0.21, 1.72, -0.275, 0.06, 0, -0.52, 1.1, 1.1, 0.5, 'Chest', 0xff9a3e));
    return parts;
  }

  if (id === 'rowan') {
    // Scout Rowan: cheerful wide-eyed freckled face, tousled auburn hair under a feathered ranger cap,
    // rust scarf, quiver + compact bow. Lean, tall build.
    const forestGreen = 0x2c5c36;
    const rustRed = 0xc44f2f;
    const featherGold = 0xf2c85b;
    const auburn = 0x7a4426;
    appendFaceParts(parts, {
      iris: 0x4b9b3e, brow: 0x5a301c, lip: 0xb2564a, skinShade: 0xb8825a,
      eyeW: 1.15, eyeH: 1.18, eyeGap: 0.045, eyeY: 1.657, browTilt: 0.16, browThick: 0.85, browLift: 0.030,
      noseS: 0.8, noseLen: 0.8, lipW: 1.25, smile: 0.42, lashes: false, freckles: 0xa9683f,
    });
    const capDomeG = new THREE.ConeGeometry(0.112, 0.16, 8);
    const capBrimG = new THREE.TorusGeometry(0.104, 0.020, 6, 14);
    const featherG = new THREE.BoxGeometry(0.016, 0.13, 0.046);
    const scarfG = new THREE.TorusGeometry(0.108, 0.028, 6, 12);
    const scarfTailG = new THREE.BoxGeometry(0.072, 0.28, 0.020);
    const quiverG = new THREE.CylinderGeometry(0.046, 0.040, 0.44, 6);
    const fletchG = new THREE.ConeGeometry(0.020, 0.072, 4);
    const bowArcG = new THREE.TorusGeometry(0.24, 0.016, 5, 10, Math.PI * 1.05);
    const pouchG = new THREE.BoxGeometry(0.082, 0.105, 0.095);

    // Tousled fringe + side tufts peeking out of the cap
    parts.push(bakePart(lockG, 0.060, 1.700, 0.130, 0.3, 0.2, -0.8, 0.9, 0.9, 0.5, 'Head', auburn));
    parts.push(bakePart(lockG, -0.050, 1.704, 0.132, 0.3, -0.2, 0.7, 0.9, 0.8, 0.5, 'Head', auburn));
    parts.push(bakePart(lockG, 0.096, 1.650, 0.040, 0.1, 0.2, 2.8, 0.7, 1.0, 0.6, 'Head', auburn));
    parts.push(bakePart(lockG, -0.096, 1.652, 0.040, 0.1, -0.2, -2.8, 0.7, 1.0, 0.6, 'Head', auburn));
    parts.push(bakePart(lockG, 0.0, 1.640, -0.100, -0.6, 0, 3.14, 1.2, 0.8, 0.8, 'Head', auburn));
    parts.push(bakePart(capBrimG, 0, 1.728, 0.050, Math.PI * 0.47, 0, 0.04, 1.04, 1.12, 0.85, 'Head', forestGreen));
    parts.push(bakePart(capDomeG, 0.008, 1.798, 0.024, -0.26, 0, 0.10, 1.02, 1.0, 1.12, 'Head', forestGreen));
    parts.push(bakePart(featherG, 0.102, 1.80, 0.030, -0.28, 0.15, -0.26, 1, 1, 1, 'Head', featherGold));
    parts.push(bakePart(scarfG, 0, 1.498, 0.036, Math.PI * 0.48, 0, 0, 1.12, 0.96, 0.94, 'Chest', rustRed));
    parts.push(bakePart(scarfTailG, -0.082, 1.34, -0.172, 0.20, 0.08, 0.22, 1, 1, 1, 'Chest', rustRed));
    parts.push(bakePart(pouchG, 0.190, 1.06, 0.065, 0.05, 0, -0.15, 1, 1, 1, 'Hips', leatherWarm));
    parts.push(bakePart(quiverG, -0.06, 1.36, -0.210, 0.06, 0, -0.42, 1, 1, 1, 'Chest', leatherDark));
    parts.push(bakePart(fletchG, -0.15, 1.59, -0.206, 0.06, 0, -0.42, 1, 1, 1, 'Chest', 0xf4ece0));
    parts.push(bakePart(fletchG, -0.11, 1.61, -0.224, 0.06, 0, -0.32, 1, 1, 1, 'Chest', rustRed));
    parts.push(bakePart(bowArcG, 0.01, 1.36, -0.215, 0.04, 0, 0.72, 1, 1, 1, 'Chest', leatherWarm));
    return parts;
  }

  // Archivist Sol: round bespectacled scholar with heavy-lidded eyes, strong nose, moustache + short beard,
  // indigo-and-gold turban, brass spectacles, sash and scroll case. Shorter, rounder build.
  const indigo = 0x26356b;
  const sandstone = 0xe8c88c;
  appendFaceParts(parts, {
    iris: 0x6a4a22, brow: 0x2a1d17, lip: 0x8a4c40, skinShade: 0x9c6a44,
    eyeW: 1.05, eyeH: 0.68, eyeGap: 0.043, eyeY: 1.656, browTilt: 0.0, browThick: 1.5, browLift: 0.027,
    noseS: 1.2, noseLen: 1.35, lipW: 0.8, smile: 0.12, lashes: false,
  });
  const turbanG = new THREE.TorusGeometry(0.112, 0.044, 7, 14);
  const turbanTopG = new THREE.SphereGeometry(0.106, 8, 6);
  const tailG = new THREE.BoxGeometry(0.105, 0.34, 0.022);
  const emblemG = new THREE.OctahedronGeometry(0.024, 0);
  const specRingG = new THREE.TorusGeometry(0.020, 0.0038, 5, 10);
  const sashG = new THREE.BoxGeometry(0.068, 0.32, 0.020);
  const scrollG = new THREE.CylinderGeometry(0.045, 0.045, 0.44, 7);
  const capG = new THREE.CylinderGeometry(0.052, 0.052, 0.045, 7);
  const satchelG = new THREE.BoxGeometry(0.1, 0.14, 0.13);
  const beardG = new THREE.SphereGeometry(0.05, 7, 5);
  const stacheG = new THREE.BoxGeometry(0.03, 0.009, 0.012);
  const curlG = new THREE.DodecahedronGeometry(0.03, 0);
  const beardCol = 0x2a1d17;

  parts.push(bakePart(beardG, 0, 1.578, 0.108, 0.25, 0, 0, 1.0, 0.85, 0.62, 'Head', beardCol));
  parts.push(bakePart(stacheG, 0.018, 1.616, 0.158, -0.2, 0.3, -0.18, 1, 1, 1, 'Head', beardCol));
  parts.push(bakePart(stacheG, -0.018, 1.616, 0.158, -0.2, -0.3, 0.18, 1, 1, 1, 'Head', beardCol));
  // Dark curls at temples under the turban
  parts.push(bakePart(curlG, 0.090, 1.680, 0.030, 0, 0, 0, 1, 1.2, 1, 'Head', beardCol));
  parts.push(bakePart(curlG, -0.090, 1.680, 0.030, 0, 0, 0, 1, 1.2, 1, 'Head', beardCol));
  parts.push(bakePart(curlG, 0.082, 1.650, -0.050, 0, 0, 0, 1, 1.1, 1, 'Head', beardCol));
  parts.push(bakePart(curlG, -0.082, 1.650, -0.050, 0, 0, 0, 1, 1.1, 1, 'Head', beardCol));

  parts.push(bakePart(turbanG, 0, 1.735, 0.055, Math.PI * 0.46, 0, 0, 1.08, 1.14, 0.90, 'Head', indigo));
  parts.push(bakePart(turbanG, 0, 1.766, 0.042, Math.PI * 0.48, 0, 0.12, 1.02, 1.08, 0.84, 'Head', sandstone));
  parts.push(bakePart(turbanTopG, 0, 1.774, 0.045, 0, 0, 0, 0.98, 0.78, 1.04, 'Head', indigo));
  parts.push(bakePart(emblemG, 0, 1.744, 0.168, 0, 0, 0, 0.88, 1.22, 0.46, 'Head', brassGold));
  parts.push(bakePart(tailG, 0.08, 1.56, -0.095, -0.25, 0.2, 0.18, 1, 1, 1, 'Head', sandstone));
  parts.push(bakePart(specRingG, 0.043, 1.656, 0.160, 0, 0.22, 0, 1.15, 1.15, 1, 'Head', brassGold));
  parts.push(bakePart(specRingG, -0.043, 1.656, 0.160, 0, -0.22, 0, 1.15, 1.15, 1, 'Head', brassGold));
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

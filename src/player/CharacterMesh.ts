import * as THREE from 'three';
import { mergeStaticGeometries, type StaticGeomPart } from '../core/GeometryMerge';
import { mergeUntexturedSkinnedMeshes } from '../core/AssetLoader';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { createWindCloak, type CloakUniforms } from '../shaders/cloakShader';
import { buildPlayerDetailSkinnedMesh } from './CharacterDetails';
import {
  bindRigBones,
  captureRestPose,
  copyRigPose,
  createEmptyRigBones,
  ProceduralPoseSolver,
  restoreRestPose,
  type RigBones,
  type RigRestPose,
} from './ProceduralPoses';
import {
  type AnimatorActionSet,
  type AnimatorTimers,
  type CharacterAnimInput,
  type PlayerAnimState,
  resolvePlayerAnimState,
} from './PlayerAnimator';

export type GliderTrailStyle = 'wind' | 'golden' | 'solar';
export type WeaponId = 'blade' | 'bow' | 'staff';

export interface CharacterAuditInfo {
  bonesFound: number;
  missingBones: string[];
  skinnedDrawCalls: number;
  playerSkinnedTriangles: number;
  playerTotalTriangles: number;
  activeAnimState: PlayerAnimState;
  visibleWeapons: string[];
  weaponParents: Record<string, string>;
  hasExtraUalClips: boolean;
}

/**
 * Helper to merge colored weapon sub-parts into one single draw call using vertex colors.
 */
function buildVertexColoredWeapon(
  parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; colorHex: number }>
): THREE.BufferGeometry {
  const prepared: StaticGeomPart[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    const vCount = g.attributes.position.count;
    const colArr = new Float32Array(vCount * 3);
    const col = new THREE.Color(p.colorHex);
    for (let v = 0; v < vCount; v++) {
      colArr[v * 3] = col.r;
      colArr[v * 3 + 1] = col.g;
      colArr[v * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    // Delete UVs so mergeStaticGeometries sees uniform attributes
    if (g.attributes.uv) g.deleteAttribute('uv');
    prepared.push({ geometry: g, matrix: new THREE.Matrix4() });
  }
  const merged = mergeStaticGeometries(prepared);
  for (let i = 0; i < prepared.length; i++) prepared[i].geometry.dispose();
  return merged;
}

function createSlashArcGeometry(): THREE.BufferGeometry {
  const segs = 16;
  const innerR = 0.85;
  const outerR = 2.35;
  const arcSpan = Math.PI * 0.82;
  const positions = new Float32Array((segs + 1) * 2 * 3);
  const colors = new Float32Array((segs + 1) * 2 * 3);
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const angle = -arcSpan * 0.5 + t * arcSpan;
    const tipFade = Math.sin(t * Math.PI);
    const widthFactor = 0.25 + 0.75 * tipFade;
    const rIn = innerR + (1 - widthFactor) * 0.45;
    const rOut = innerR + (outerR - innerR) * widthFactor;

    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);
    const vIdx = i * 2;

    positions[vIdx * 3] = sinA * rIn;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = cosA * rIn;
    const inLum = tipFade * 0.35;
    colors[vIdx * 3] = 0.25 * inLum;
    colors[vIdx * 3 + 1] = 0.9 * inLum;
    colors[vIdx * 3 + 2] = 1.0 * inLum;

    positions[(vIdx + 1) * 3] = sinA * rOut;
    positions[(vIdx + 1) * 3 + 1] = 0;
    positions[(vIdx + 1) * 3 + 2] = cosA * rOut;
    const outLum = 0.35 + tipFade * 0.65;
    colors[(vIdx + 1) * 3] = 0.52 * outLum;
    colors[(vIdx + 1) * 3 + 1] = 0.98 * outLum;
    colors[(vIdx + 1) * 3 + 2] = 1.0 * outLum;

    if (i < segs) {
      const a = vIdx;
      const b = vIdx + 1;
      const c = vIdx + 2;
      const d = vIdx + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

/**
 * Rigged stylized explorer character powered by CC0 Quaternius `adventurer.glb`
 * with sanitized bone lookups, normalized 1:1m bone sockets, 2-draw-call skinned detail mesh,
 * weapons gripped in hand or stowed on the back, overhead hand-gripped hang glider,
 * bent-knee hoverboard stance, narrower wind-reactive mid-thigh cape, and clean state-machine
 * animations with post-mixer IK/procedural posing & IK foot snapping.
 */
export class CharacterMesh {
  public readonly root = new THREE.Group();
  public readonly modelContainer = new THREE.Group();
  public readonly fallbackPivot = new THREE.Group();
  public readonly gliderGroup = new THREE.Group();
  public readonly contactShadow: THREE.Mesh;

  private readonly gliderFrameMesh: THREE.Mesh;
  private readonly wingFabricMat: THREE.MeshStandardMaterial;
  private readonly trimMat: THREE.MeshStandardMaterial;
  private readonly sparMat: THREE.MeshStandardMaterial;
  private readonly leftWingPivot = new THREE.Group();
  private readonly rightWingPivot = new THREE.Group();
  private readonly leftTrailMat: THREE.MeshBasicMaterial;
  private readonly rightTrailMat: THREE.MeshBasicMaterial;
  private readonly leftTrail: THREE.Mesh;
  private readonly rightTrail: THREE.Mesh;

  // Narrower, mid-thigh GPU-animated Wind-Cloak attached to Chest socket
  private readonly cloakMesh: THREE.Mesh;
  private readonly cloakUniforms: CloakUniforms;
  private cloakFlow = 0.22;
  private cloakPitch = 0.14;
  private cloakSway = 0;

  // 3 Elemental Weapons (grip origin baked at (0,0,0) for clean hand & back stowing)
  private activeWeapon: WeaponId = 'blade';
  private readonly windBladeMesh: THREE.Mesh;
  private readonly windBladeMat: THREE.MeshStandardMaterial;
  private readonly sunBowMesh: THREE.Mesh;
  private readonly sunBowMat: THREE.MeshStandardMaterial;
  private readonly bowChargeOrb: THREE.Mesh;
  private readonly frostStaffMesh: THREE.Mesh;
  private readonly frostStaffMat: THREE.MeshStandardMaterial;
  private readonly frostWaveMesh: THREE.Mesh;
  private readonly frostWaveMat: THREE.MeshBasicMaterial;
  private frostWaveTimer = 0;
  private readonly slashPivot = new THREE.Group();
  private readonly slashMesh: THREE.Mesh;
  private readonly slashMat: THREE.MeshBasicMaterial;
  private readonly windVaultRing: THREE.Mesh;
  private readonly windVaultMat: THREE.MeshBasicMaterial;
  private windVaultTimer = 0;

  // Stylized Rideable Wind-Hoverboard
  private readonly hoverboardGroup = new THREE.Group();
  private readonly hoverGlowMat: THREE.MeshBasicMaterial;
  private readonly hoverTrailMat: THREE.MeshBasicMaterial;
  private readonly hoverTrails: THREE.Mesh;
  private hoverBlend = 0;

  private readonly plungeAura: THREE.Mesh;
  private readonly plungeAuraMat: THREE.MeshBasicMaterial;
  public readonly plungeShockwave: THREE.Mesh;
  private readonly plungeShockwaveMat: THREE.MeshBasicMaterial;
  private plungeShockwaveTimer = 0;
  private slashVfxTimer = 0;
  private slashDuration = 0.2;
  private slashComboStep = 0;
  private slashIsDive = false;
  private weaponDrawTimer = 0;
  private bladeUpgradeTier = 0;
  private wingUpgradeTier = 0;
  private readonly slashColorCyan = new THREE.Color(0x5ef8ff);
  private readonly slashColorFinisher = new THREE.Color(0xa6ffea);
  private readonly slashColorTier1 = new THREE.Color(0x78ffe8);
  private readonly slashColorTier2 = new THREE.Color(0xc8ff8c);
  private readonly slashColorTier3 = new THREE.Color(0xffe074);

  private trailStyle: GliderTrailStyle = 'wind';
  private frostWingEnabled = false;
  private stormCrownEnabled = false;
  private readonly solarColorA = new THREE.Color(0xff6b24);
  private readonly solarColorB = new THREE.Color(0xffd24d);
  private readonly stormColorA = new THREE.Color(0x9b6eff);
  private readonly stormColorB = new THREE.Color(0xffe46b);

  // Skeleton, normalized 1:1m sockets, animations, and state machine
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions: AnimatorActionSet = {};
  private currentAction: THREE.AnimationAction | null = null;
  private currentState: PlayerAnimState = 'idle';
  private readonly animTimers: AnimatorTimers = {
    takeoffTimer: 0,
    landTimer: 0,
    hurtTimer: 0,
    slashTimer: 0,
    bowReleaseTimer: 0,
    staffCastTimer: 0,
    deathPlaying: false,
  };
  private hurtVariant = false;
  private hasExtraUalClips = false;

  // Toggle for visual retargeting verification: set false on any clip that distorts rig
  private useRetargetedJump = true;
  private useRetargetedSpell = true;
  private useRetargetedSlide = true;
  private useRetargetedClimbUp = true;

  public isLoaded = false;
  private sceneScale = 1.0;
  private readonly bones: RigBones = createEmptyRigBones();
  private boneAudit = { found: 0, missing: [] as string[] };
  private readonly bodyRestLocalPos = new THREE.Vector3();
  private savedMixerPose: RigRestPose | null = null;
  private hasSavedMixerPose = false;
  private readonly wristRSocket = new THREE.Group();
  private readonly wristLSocket = new THREE.Group();
  private readonly chestBackSocket = new THREE.Group();
  private readonly chestCloakSocket = new THREE.Group();
  private readonly poseSolver = new ProceduralPoseSolver();

  // Squash & stretch spring (landing squash & jump stretch, zero input delay)
  private squashY = 1.0;
  private squashVel = 0.0;

  private gliderBlend = 0;
  private detailSkinnedMesh: THREE.SkinnedMesh | null = null;
  private skinnedDrawCalls = 0;
  private playerSkinnedTriangles = 0;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly tmpScale = new THREE.Vector3();

  // Fallback limb refs
  private readonly fbLeftArm = new THREE.Group();
  private readonly fbRightArm = new THREE.Group();
  private readonly fbLeftLeg = new THREE.Group();
  private readonly fbRightLeg = new THREE.Group();

  // Exact overhead glider crossbar grip targets in `modelContainer` local meters
  // Scaled arm reach from shoulder (0.120, 1.484, 0.062) is 0.466m; head top is 1.880m.
  private static readonly GLIDER_Y = 2.12;
  private static readonly GLIDER_Z = 0.14;
  private static readonly GRIP_X = 0.25;
  private static readonly GRIP_Y = 1.875; // wrists sit 0.441m from shoulders, palms wrap bar at y=1.92, z=0.24
  private static readonly GRIP_Z = 0.22;

  constructor(contactShadowTexture: THREE.Texture) {
    this.root.add(this.modelContainer);
    this.buildFallback();
    this.modelContainer.add(this.fallbackPivot);

    // Overhead Hang Glider with wooden V-frame, keel & crossbar (bar at y=1.92, z=0.24 -> 4cm above head!)
    this.sparMat = new THREE.MeshStandardMaterial({ color: 0xa67446, roughness: 0.80, flatShading: true });
    this.wingFabricMat = new THREE.MeshStandardMaterial({
      color: 0xf7ecd4,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.7,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    this.trimMat = new THREE.MeshStandardMaterial({
      color: 0x961a18,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.78,
      side: THREE.DoubleSide,
      flatShading: true,
    });

    this.gliderGroup.position.set(0, CharacterMesh.GLIDER_Y, CharacterMesh.GLIDER_Z);

    // Merged wooden keel + V-struts + horizontal grip crossbar + leather wraps (1 draw call)
    const dummy = new THREE.Object3D();
    const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    };

    const keelG = new THREE.CylinderGeometry(0.024, 0.02, 0.96, 6);
    const barG = new THREE.CylinderGeometry(0.022, 0.022, 0.72, 6);
    const gripG = new THREE.CylinderGeometry(0.030, 0.030, 0.14, 6);
    const strutG = new THREE.CylinderGeometry(0.017, 0.017, 0.36, 5);
    const hubG = new THREE.BoxGeometry(0.22, 0.06, 0.18);
    const frameGeom = buildVertexColoredWeapon([
      { geometry: keelG, matrix: bake(0, 0.04, -0.10, Math.PI / 2, 0, 0), colorHex: 0xa67446 },
      { geometry: hubG, matrix: bake(0, 0.05, 0.0), colorHex: 0x7d5533 },
      // Horizontal crossbar right where the hands grip! (y=-0.20, z=+0.10 -> model y=1.92, z=0.24)
      { geometry: barG, matrix: bake(0, -0.20, 0.10, 0, 0, Math.PI / 2), colorHex: 0xa67446 },
      // Leather hand wraps at x = ±0.25
      { geometry: gripG, matrix: bake(0.25, -0.20, 0.10, 0, 0, Math.PI / 2), colorHex: 0x4a2f1f },
      { geometry: gripG, matrix: bake(-0.25, -0.20, 0.10, 0, 0, Math.PI / 2), colorHex: 0x4a2f1f },
      // Angled V-struts connecting crossbar (±0.25, -0.20, 0.10) up to keel spine (0, 0.04, 0.0)
      { geometry: strutG, matrix: bake(0.125, -0.08, 0.05, -0.396, 0, 0.768), colorHex: 0x7d5533 },
      { geometry: strutG, matrix: bake(-0.125, -0.08, 0.05, -0.396, 0, -0.768), colorHex: 0x7d5533 },
    ]);
    keelG.dispose(); barG.dispose(); gripG.dispose(); strutG.dispose(); hubG.dispose();
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.80,
      flatShading: true,
    });
    this.gliderFrameMesh = new THREE.Mesh(frameGeom, frameMat);
    this.gliderGroup.add(this.gliderFrameMesh);

    // Swept-back wing panels arching cleanly overhead
    // Note: rotateX(+PI/2) maps shape (x, y) -> (x, 0, +y), so leading edge runs (0, 0, +0.24) -> (1.56, 0, -0.26)
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0.24);
    wingShape.lineTo(1.56, -0.26);
    wingShape.lineTo(1.26, -0.82);
    wingShape.lineTo(0.68, -0.60);
    wingShape.lineTo(0.26, -0.72);
    wingShape.lineTo(0, -0.26);
    wingShape.closePath();

    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);

    const sparGeom = new THREE.CylinderGeometry(0.022, 0.015, 1.62, 5);
    sparGeom.rotateZ(Math.PI / 2);
    const stripeGeom = new THREE.BoxGeometry(1.06, 0.018, 0.14);

    this.rightWingPivot.position.set(0.04, 0.06, -0.04);
    const rWing = new THREE.Mesh(wingGeom, this.wingFabricMat);
    rWing.castShadow = true;
    const rSpar = new THREE.Mesh(sparGeom, this.sparMat);
    rSpar.position.set(0.76, 0.006, -0.006);
    rSpar.rotation.y = 0.31;
    const rStripe = new THREE.Mesh(stripeGeom, this.trimMat);
    rStripe.position.set(0.66, 0.012, -0.10);
    rStripe.rotation.y = 0.31;
    this.rightWingPivot.add(rWing, rSpar, rStripe);

    this.leftWingPivot.position.set(-0.04, 0.06, -0.04);
    const lWing = new THREE.Mesh(wingGeom, this.wingFabricMat);
    lWing.scale.x = -1;
    lWing.castShadow = true;
    const lSpar = new THREE.Mesh(sparGeom, this.sparMat);
    lSpar.position.set(-0.76, 0.006, -0.006);
    lSpar.rotation.y = -0.31;
    const lStripe = new THREE.Mesh(stripeGeom, this.trimMat);
    lStripe.position.set(-0.66, 0.012, -0.10);
    lStripe.rotation.y = -0.31;
    this.leftWingPivot.add(lWing, lSpar, lStripe);

    const trailGeom = new THREE.PlaneGeometry(0.14, 2.1);
    trailGeom.rotateX(Math.PI / 2);
    trailGeom.translate(0, 0, -1.05);

    this.leftTrailMat = new THREE.MeshBasicMaterial({
      color: 0x6ef7ec,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.rightTrailMat = this.leftTrailMat.clone();

    this.leftTrail = new THREE.Mesh(trailGeom, this.leftTrailMat);
    this.leftTrail.position.set(-1.38, 0.0, -0.50);
    this.leftTrail.renderOrder = 3;
    this.leftWingPivot.add(this.leftTrail);

    this.rightTrail = new THREE.Mesh(trailGeom, this.rightTrailMat);
    this.rightTrail.position.set(1.38, 0.0, -0.50);
    this.rightTrail.renderOrder = 3;
    this.rightWingPivot.add(this.rightTrail);

    this.leftWingPivot.scale.set(0.08, 0.4, 0.45);
    this.rightWingPivot.scale.set(0.08, 0.4, 0.45);
    this.leftWingPivot.rotation.z = -1.25;
    this.rightWingPivot.rotation.z = 1.25;
    this.gliderGroup.add(this.leftWingPivot, this.rightWingPivot);
    this.gliderGroup.visible = false;
    // Parent directly inside modelContainer so overhead glider pitches/turns seamlessly with explorer
    this.modelContainer.add(this.gliderGroup);

    // Contact shadow
    const shadowGeom = new THREE.PlaneGeometry(1.55, 1.55);
    shadowGeom.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTexture,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(shadowGeom, shadowMat);
    this.contactShadow.renderOrder = 1;

    // --- 1. Wind Blade (grip center baked at (0,0,0), blade points along +Y, length ~1.04m) ---
    const bladeTipG = new THREE.OctahedronGeometry(0.11, 0);
    bladeTipG.scale(0.36, 4.9, 1.05);
    const guardG = new THREE.BoxGeometry(0.30, 0.058, 0.085);
    const guardTrimG = new THREE.OctahedronGeometry(0.048, 0);
    const hiltG = new THREE.CylinderGeometry(0.028, 0.024, 0.24, 6);
    const pommelG = new THREE.OctahedronGeometry(0.04, 0);
    const mergedBlade = buildVertexColoredWeapon([
      { geometry: bladeTipG, matrix: bake(0, 0.56, 0), colorHex: 0xaefeff },
      { geometry: guardG, matrix: bake(0, 0.11, 0), colorHex: 0xdca845 },
      { geometry: guardTrimG, matrix: bake(0, 0.11, 0.048, 0, 0, 0, 0.9, 1.2, 0.5), colorHex: 0x45f8eb },
      { geometry: hiltG, matrix: bake(0, -0.02, 0), colorHex: 0x4e3220 },
      { geometry: pommelG, matrix: bake(0, -0.15, 0), colorHex: 0xdca845 },
    ]);
    bladeTipG.dispose(); guardG.dispose(); guardTrimG.dispose(); hiltG.dispose(); pommelG.dispose();

    this.windBladeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      emissive: 0x24c6be,
      emissiveIntensity: 0.72,
      roughness: 0.22,
      metalness: 0.75,
      flatShading: true,
    });
    this.windBladeMesh = new THREE.Mesh(mergedBlade, this.windBladeMat);
    this.windBladeMesh.castShadow = false;
    this.windBladeMesh.receiveShadow = false;
    this.fbRightArm.add(this.windBladeMesh);

    // --- 2. Sun Bow (grip center baked at (0,0,0), limbs vertical along ±Y, front faces +Z, string at -Z) ---
    const bowArcG = new THREE.TorusGeometry(0.50, 0.036, 5, 16, Math.PI * 1.12);
    const bowTipG = new THREE.ConeGeometry(0.035, 0.14, 5);
    const bowGripG = new THREE.CylinderGeometry(0.04, 0.04, 0.20, 6);
    const bowStringG = new THREE.CylinderGeometry(0.009, 0.009, 0.96, 4);
    const mergedBow = buildVertexColoredWeapon([
      // Arc centered at (0,0,-0.46) sweeping toward +Z front, grip sits at (0,0,+0.04) -> shifted so grip=(0,0,0)!
      { geometry: bowArcG, matrix: bake(0, 0, -0.45, 0, -Math.PI * 0.5, -Math.PI * 0.56), colorHex: 0xf4c454 },
      { geometry: bowTipG, matrix: bake(0, 0.50, -0.36, -0.9, 0, 0), colorHex: 0xdca03a },
      { geometry: bowTipG, matrix: bake(0, -0.50, -0.36, 0.9, 0, 3.14), colorHex: 0xdca03a },
      { geometry: bowGripG, matrix: bake(0, 0, 0.04), colorHex: 0x56341f },
      { geometry: bowStringG, matrix: bake(0, 0, -0.34), colorHex: 0xfff5cb },
    ]);
    bowArcG.dispose(); bowTipG.dispose(); bowGripG.dispose(); bowStringG.dispose();

    this.sunBowMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      emissive: 0xd8881a,
      emissiveIntensity: 0.65,
      roughness: 0.28,
      metalness: 0.55,
      flatShading: true,
    });
    this.sunBowMesh = new THREE.Mesh(mergedBow, this.sunBowMat);
    this.fbLeftArm.add(this.sunBowMesh);

    const chargeOrbG = new THREE.OctahedronGeometry(0.068, 0);
    const chargeOrbMat = new THREE.MeshBasicMaterial({
      color: 0xfff1a6,
      transparent: true,
      opacity: 0.90,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.bowChargeOrb = new THREE.Mesh(chargeOrbG, chargeOrbMat);
    this.bowChargeOrb.position.set(0, 0.02, -0.34);
    this.bowChargeOrb.visible = false;
    this.sunBowMesh.add(this.bowChargeOrb);

    // --- 3. Frost Staff (grip center baked at (0,0,0), crystal crown at +Y=0.88, shaft spans -0.56..+0.78) ---
    const staffShaftG = new THREE.CylinderGeometry(0.03, 0.026, 1.32, 6);
    const staffBandG = new THREE.TorusGeometry(0.036, 0.01, 5, 10);
    const staffCrownG = new THREE.TorusGeometry(0.14, 0.024, 5, 12, Math.PI * 1.45);
    const staffCrystalG = new THREE.OctahedronGeometry(0.125, 0);
    staffCrystalG.scale(0.72, 1.45, 0.72);
    const mergedStaff = buildVertexColoredWeapon([
      { geometry: staffShaftG, matrix: bake(0, 0.12, 0), colorHex: 0x3b4d63 },
      { geometry: staffBandG, matrix: bake(0, 0.02, 0, Math.PI / 2, 0, 0), colorHex: 0x9cd8ef },
      { geometry: staffBandG, matrix: bake(0, 0.56, 0, Math.PI / 2, 0, 0), colorHex: 0x9cd8ef },
      { geometry: staffCrownG, matrix: bake(0, 0.80, 0, 0, 0, Math.PI * 0.78), colorHex: 0xbfe8ff },
      { geometry: staffCrystalG, matrix: bake(0, 0.86, 0), colorHex: 0x7ef2ff },
    ]);
    staffShaftG.dispose(); staffBandG.dispose(); staffCrownG.dispose(); staffCrystalG.dispose();

    this.frostStaffMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      emissive: 0x269de0,
      emissiveIntensity: 0.78,
      roughness: 0.22,
      metalness: 0.3,
      flatShading: true,
    });
    this.frostStaffMesh = new THREE.Mesh(mergedStaff, this.frostStaffMat);
    this.fbRightArm.add(this.frostStaffMesh);

    // Narrower Mid-Thigh Flowing Wind-Cloak
    const cloak = createWindCloak();
    this.cloakUniforms = cloak.uniforms;
    this.cloakMesh = new THREE.Mesh(cloak.geometry, cloak.material);
    this.cloakMesh.position.set(0, 1.38, -0.20);
    this.cloakMesh.castShadow = false;
    this.cloakMesh.receiveShadow = false;
    this.cloakMesh.frustumCulled = false;
    this.modelContainer.add(this.cloakMesh);

    // Sweeping Frost Wave fan VFX
    const frostWaveG = new THREE.RingGeometry(0.55, 1.0, 22, 1, -Math.PI * 0.38, Math.PI * 0.76);
    frostWaveG.rotateX(-Math.PI / 2);
    frostWaveG.rotateY(Math.PI / 2);
    this.frostWaveMat = new THREE.MeshBasicMaterial({
      color: 0x7ef2ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.frostWaveMesh = new THREE.Mesh(frostWaveG, this.frostWaveMat);
    this.frostWaveMesh.position.set(0, 0.85, 0.35);
    this.frostWaveMesh.renderOrder = 5;
    this.frostWaveMesh.visible = false;
    this.root.add(this.frostWaveMesh);

    // Arc slash VFX
    const slashGeom = createSlashArcGeometry();
    this.slashMat = new THREE.MeshBasicMaterial({
      color: 0x5ef8ff,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.slashMesh = new THREE.Mesh(slashGeom, this.slashMat);
    this.slashMesh.renderOrder = 5;
    this.slashPivot.position.set(0, 1.12, 0.22);
    this.slashPivot.add(this.slashMesh);
    this.slashPivot.visible = false;
    this.root.add(this.slashPivot);

    // Wind Vault boot ring VFX
    const vaultOuterG = new THREE.TorusGeometry(0.62, 0.065, 5, 20);
    vaultOuterG.rotateX(Math.PI / 2);
    const vaultDiscG = new THREE.RingGeometry(0.24, 0.56, 20);
    vaultDiscG.rotateX(-Math.PI / 2);
    const idMat = new THREE.Matrix4();
    const vaultGeom = mergeStaticGeometries([
      { geometry: vaultOuterG, matrix: idMat },
      { geometry: vaultDiscG, matrix: idMat },
    ]);
    vaultOuterG.dispose();
    vaultDiscG.dispose();
    this.windVaultMat = new THREE.MeshBasicMaterial({
      color: 0x62faff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.windVaultRing = new THREE.Mesh(vaultGeom, this.windVaultMat);
    this.windVaultRing.position.set(0, 0.14, 0);
    this.windVaultRing.renderOrder = 5;
    this.windVaultRing.visible = false;
    this.root.add(this.windVaultRing);

    // Plunge Slam downward aura sheath
    const auraG = new THREE.CylinderGeometry(0.95, 0.18, 2.2, 12, 1, true);
    auraG.translate(0, 1.05, 0);
    this.plungeAuraMat = new THREE.MeshBasicMaterial({
      color: 0x4ef6ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.plungeAura = new THREE.Mesh(auraG, this.plungeAuraMat);
    this.plungeAura.renderOrder = 5;
    this.plungeAura.visible = false;
    this.root.add(this.plungeAura);

    // World-space Plunge Slam shockwave ring
    const shockOuterG = new THREE.TorusGeometry(1.0, 0.085, 5, 24);
    shockOuterG.rotateX(Math.PI / 2);
    const shockInnerG = new THREE.RingGeometry(0.55, 0.96, 24);
    shockInnerG.rotateX(-Math.PI / 2);
    const shockGeom = mergeStaticGeometries([
      { geometry: shockOuterG, matrix: idMat },
      { geometry: shockInnerG, matrix: idMat },
    ]);
    shockOuterG.dispose();
    shockInnerG.dispose();
    this.plungeShockwaveMat = new THREE.MeshBasicMaterial({
      color: 0x5efaff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.plungeShockwave = new THREE.Mesh(shockGeom, this.plungeShockwaveMat);
    this.plungeShockwave.renderOrder = 5;
    this.plungeShockwave.visible = false;

    // Wind-Hoverboard deck + thruster ring + trails
    const hbDeckG = new THREE.BoxGeometry(0.56, 0.08, 1.48);
    const hbNoseG = new THREE.ConeGeometry(0.32, 0.56, 4);
    hbNoseG.rotateX(Math.PI / 2);
    hbNoseG.rotateZ(Math.PI / 4);
    const hbTailG = new THREE.BoxGeometry(0.42, 0.07, 0.34);
    const hbFinG = new THREE.BoxGeometry(0.32, 0.05, 0.52);

    const mergedBoardGeom = mergeStaticGeometries([
      { geometry: hbDeckG, matrix: bake(0, 0, 0) },
      { geometry: hbNoseG, matrix: bake(0, 0.01, 0.92, -0.06, 0, 0) },
      { geometry: hbTailG, matrix: bake(0, 0.03, -0.82, 0.16, 0, 0) },
      { geometry: hbFinG, matrix: bake(-0.36, 0.02, -0.34, 0, 0.28, -0.18) },
      { geometry: hbFinG, matrix: bake(0.36, 0.02, -0.34, 0, -0.28, 0.18) },
    ]);
    hbDeckG.dispose(); hbNoseG.dispose(); hbTailG.dispose(); hbFinG.dispose();

    const hbDeckMat = new THREE.MeshStandardMaterial({
      color: 0xe8f4f5,
      emissive: 0x165e6b,
      emissiveIntensity: 0.32,
      roughness: 0.34,
      metalness: 0.0,
      flatShading: true,
    });
    applyFresnelRim(hbDeckMat, 1.0);
    const hbDeckMesh = new THREE.Mesh(mergedBoardGeom, hbDeckMat);
    hbDeckMesh.castShadow = true;
    hbDeckMesh.receiveShadow = false;

    const hbStripG = new THREE.BoxGeometry(0.11, 0.095, 1.32);
    const hbRingG = new THREE.TorusGeometry(0.38, 0.04, 5, 18);
    hbRingG.rotateX(Math.PI / 2);
    const hbSideGlowG = new THREE.BoxGeometry(0.06, 0.06, 0.48);
    const mergedGlowGeom = mergeStaticGeometries([
      { geometry: hbStripG, matrix: bake(0, 0.005, 0.06) },
      { geometry: hbRingG, matrix: bake(0, -0.08, -0.05) },
      { geometry: hbSideGlowG, matrix: bake(-0.48, 0.03, -0.36, 0, 0.28, 0) },
      { geometry: hbSideGlowG, matrix: bake(0.48, 0.03, -0.36, 0, -0.28, 0) },
    ]);
    hbStripG.dispose(); hbRingG.dispose(); hbSideGlowG.dispose();

    this.hoverGlowMat = new THREE.MeshBasicMaterial({
      color: 0x5efcff,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
    });
    const hbGlowMesh = new THREE.Mesh(mergedGlowGeom, this.hoverGlowMat);

    const hbTrailHalf = new THREE.PlaneGeometry(0.22, 2.8);
    hbTrailHalf.rotateX(Math.PI / 2);
    hbTrailHalf.translate(0, 0, -1.4);
    const mergedTrailGeom = mergeStaticGeometries([
      { geometry: hbTrailHalf, matrix: bake(-0.46, 0.03, -0.58) },
      { geometry: hbTrailHalf, matrix: bake(0.46, 0.03, -0.58) },
    ]);
    hbTrailHalf.dispose();

    this.hoverTrailMat = new THREE.MeshBasicMaterial({
      color: 0x62fbff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.hoverTrails = new THREE.Mesh(mergedTrailGeom, this.hoverTrailMat);
    this.hoverTrails.renderOrder = 4;
    this.hoverTrails.visible = false;

    this.hoverboardGroup.position.set(0, 0.06, 0);
    this.hoverboardGroup.add(hbDeckMesh, hbGlowMesh, this.hoverTrails);
    this.hoverboardGroup.visible = false;
    this.root.add(this.hoverboardGroup);
  }

  private buildFallback(): void {
    const tunicMat = new THREE.MeshStandardMaterial({ color: 0x2f7ca1, roughness: 0.75, flatShading: true });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf2caa4, roughness: 0.75 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x69452e, roughness: 0.88, flatShading: true });
    applyFresnelRim(tunicMat, 1.0);
    applyFresnelRim(skinMat, 0.85);
    applyFresnelRim(bootMat, 0.8);

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.75, 7), tunicMat);
    torso.position.y = 1.08;
    torso.castShadow = true;
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 1), skinMat);
    head.position.y = 1.68;
    head.castShadow = true;

    const armG = new THREE.CylinderGeometry(0.06, 0.055, 0.5, 6);
    this.fbLeftArm.position.set(0.27, 1.32, 0);
    const la = new THREE.Mesh(armG, tunicMat);
    la.position.y = -0.24;
    this.fbLeftArm.add(la);
    this.fbRightArm.position.set(-0.27, 1.32, 0);
    const ra = new THREE.Mesh(armG, tunicMat);
    ra.position.y = -0.24;
    this.fbRightArm.add(ra);

    const legG = new THREE.CylinderGeometry(0.08, 0.07, 0.65, 6);
    this.fbLeftLeg.position.set(0.13, 0.72, 0);
    const ll = new THREE.Mesh(legG, bootMat);
    ll.position.y = -0.32;
    this.fbLeftLeg.add(ll);
    this.fbRightLeg.position.set(-0.13, 0.72, 0);
    const rl = new THREE.Mesh(legG, bootMat);
    rl.position.y = -0.32;
    this.fbRightLeg.add(rl);

    this.fallbackPivot.add(torso, head, this.fbLeftArm, this.fbRightArm, this.fbLeftLeg, this.fbRightLeg);
  }

  public applyLoadedModel(
    scene: THREE.Object3D,
    animations: THREE.AnimationClip[],
    extraClips: THREE.AnimationClip[] = []
  ): void {
    scene.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(scene);
    const size = new THREE.Vector3();
    bbox.getSize(size);
    const targetHeight = 1.88;
    const scale = size.y > 0.01 ? targetHeight / size.y : 1;
    this.sceneScale = scale;
    scene.scale.setScalar(scale);

    scene.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(scene);
    scene.position.y -= scaledBox.min.y;

    // Merge 17 base primitives -> Skinned Draw Call #1 (6,808 tris) with hero color polish
    const mergedAdventurer = mergeUntexturedSkinnedMeshes(scene, {
      castShadow: true,
      receiveShadow: true,
      frustumCulled: false,
      rimStrength: 0.85,
      tintColor: (name, color) => {
        if (name.includes('lightgreen')) color.setHex(0x286b66); // deep emerald-teal explorer tunic
        else if (name.includes('green')) color.setHex(0x1f4f4c);
        else if (name.includes('hair')) color.setHex(0x472d1e);
        else if (name.includes('skin')) color.setHex(0xf0bc90);
        else if (name === 'brown') color.setHex(0xf0bc90); // erase baked double eyes/brows prim on Head
        else if (name.includes('brown2') || name.includes('brown_02')) color.setHex(0x5b3b24);
        else if (name.includes('gold')) color.setHex(0xdcb050);
        else if (name.includes('white')) color.setHex(0xefe6d5);
      },
    });

    if (mergedAdventurer) {
      // Skinned Draw Call #2: expressive face, layered hair + ponytail, collar, baldric, belt/satchel, bracers, kneepads
      this.detailSkinnedMesh = buildPlayerDetailSkinnedMesh(mergedAdventurer);
      this.skinnedDrawCalls = this.detailSkinnedMesh ? 2 : 1;
      const bodyTris = Math.round((mergedAdventurer.geometry.attributes.position?.count ?? 0) / 3);
      const detTris = this.detailSkinnedMesh
        ? Math.round((this.detailSkinnedMesh.geometry.attributes.position?.count ?? 0) / 3)
        : 0;
      this.playerSkinnedTriangles = bodyTris + detTris;
    } else {
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.frustumCulled = false;
          this.skinnedDrawCalls++;
        }
      });
    }

    // Fixed sanitized bone lookups (GLTFLoader strips dots: "Wrist.R" -> "WristR", etc.)
    this.boneAudit = bindRigBones(scene, this.bones);

    this.fallbackPivot.visible = false;
    this.modelContainer.add(scene);

    // Setup animation mixer with built-in clips first
    this.mixer = new THREE.AnimationMixer(scene);
    const findClip = (list: THREE.AnimationClip[], ...candidates: string[]): THREE.AnimationClip | undefined => {
      for (const name of candidates) {
        const exact = list.find((c) => c.name === name);
        if (exact) return exact;
      }
      for (const name of candidates) {
        const partial = list.find((c) => c.name.toLowerCase().includes(name.toLowerCase()));
        if (partial) return partial;
      }
      return undefined;
    };

    const bindOneShot = (clip?: THREE.AnimationClip): THREE.AnimationAction | undefined => {
      if (!clip || !this.mixer) return undefined;
      const a = this.mixer.clipAction(clip);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      return a;
    };

    const idleClip = findClip(animations, 'CharacterArmature|Idle', 'Idle');
    const idleNeutralClip = findClip(animations, 'CharacterArmature|Idle_Neutral', 'Idle_Neutral');
    const walkClip = findClip(animations, 'CharacterArmature|Walk', 'Walk');
    const runClip = findClip(animations, 'CharacterArmature|Run', 'Run');
    const rollClip = findClip(animations, 'CharacterArmature|Roll', 'Roll');
    const slashClip = findClip(animations, 'CharacterArmature|Sword_Slash', 'Sword_Slash');
    const punchClip = findClip(animations, 'CharacterArmature|Punch_Right', 'Punch_Right');
    const hitClip = findClip(animations, 'CharacterArmature|HitRecieve', 'HitRecieve');
    const hit2Clip = findClip(animations, 'CharacterArmature|HitRecieve_2', 'HitRecieve_2');
    const deathClip = findClip(animations, 'CharacterArmature|Death', 'Death');
    const interactClip = findClip(animations, 'CharacterArmature|Interact', 'Interact');
    const bowShootClip = findClip(animations, 'CharacterArmature|Idle_Gun_Shoot', 'Gun_Shoot');

    if (idleClip) this.actions.idle = this.mixer.clipAction(idleClip);
    if (idleNeutralClip) this.actions.idleNeutral = this.mixer.clipAction(idleNeutralClip);
    if (walkClip) this.actions.walk = this.mixer.clipAction(walkClip);
    if (runClip) this.actions.run = this.mixer.clipAction(runClip);
    if (rollClip) {
      this.actions.roll = this.mixer.clipAction(rollClip);
      this.actions.roll.setLoop(THREE.LoopRepeat, Infinity);
    }
    this.actions.slash = bindOneShot(slashClip);
    this.actions.punch = bindOneShot(punchClip);
    this.actions.hit = bindOneShot(hitClip);
    this.actions.hit2 = bindOneShot(hit2Clip);
    this.actions.death = bindOneShot(deathClip);
    this.actions.interact = bindOneShot(interactClip);
    this.actions.bowShoot = bindOneShot(bowShootClip);

    // Optional retargeted CC0 Quaternius UAL 1 & 2 clips
    if (extraClips.length > 0) {
      const jumpStartC = findClip(extraClips, 'Jump_Start');
      const jumpLoopC = findClip(extraClips, 'Jump_Loop');
      const jumpLandC = findClip(extraClips, 'Jump_Land');
      const spellC = findClip(extraClips, 'Spell_Simple_Shoot');
      const slideC = findClip(extraClips, 'Slide_Loop');
      const climbUpC = findClip(extraClips, 'ClimbUp_1m');
      if (jumpStartC) this.actions.jumpStart = bindOneShot(jumpStartC);
      if (jumpLoopC) this.actions.jumpLoop = this.mixer.clipAction(jumpLoopC);
      if (jumpLandC) this.actions.jumpLand = bindOneShot(jumpLandC);
      if (spellC) this.actions.spellShoot = bindOneShot(spellC);
      if (slideC) this.actions.slideLoop = this.mixer.clipAction(slideC);
      if (climbUpC) this.actions.climbUp = bindOneShot(climbUpC);
      this.hasExtraUalClips = Boolean(jumpStartC || jumpLoopC || spellC);
    }

    // Sample Idle_Neutral once so we capture the true neutral rest pose & build 1:1m bone sockets!
    if (this.actions.idleNeutral) {
      this.actions.idleNeutral.play();
      this.mixer.update(0);
      if (this.bones.body) {
        this.bodyRestLocalPos.copy(this.bones.body.position);
      }
      this.savedMixerPose = captureRestPose(this.bones);
      this.hasSavedMixerPose = false;
      this.actions.idleNeutral.stop();
    } else {
      if (this.bones.body) {
        this.bodyRestLocalPos.copy(this.bones.body.position);
      }
      this.savedMixerPose = captureRestPose(this.bones);
      this.hasSavedMixerPose = false;
    }

    if (this.actions.idle) {
      this.currentAction = this.actions.idle;
      this.currentAction.play();
      this.mixer.update(0);
    }

    // Attach normalized 1:1 meter sockets to sanitized bones (cancelling CharacterArmature 100x scale!)
    this.root.updateMatrixWorld(true);
    const attachNormalizedSocket = (bone: THREE.Object3D | null, socket: THREE.Group): void => {
      if (!bone) return;
      bone.getWorldScale(this.tmpScale);
      const sx = Math.abs(this.tmpScale.x) > 1e-4 ? 1 / this.tmpScale.x : 1;
      const sy = Math.abs(this.tmpScale.y) > 1e-4 ? 1 / this.tmpScale.y : 1;
      const sz = Math.abs(this.tmpScale.z) > 1e-4 ? 1 / this.tmpScale.z : 1;
      socket.scale.set(sx, sy, sz);
      socket.position.set(0, 0, 0);
      socket.rotation.set(0, 0, 0);
      bone.add(socket);
    };

    attachNormalizedSocket(this.bones.wristR, this.wristRSocket);
    attachNormalizedSocket(this.bones.wristL, this.wristLSocket);
    attachNormalizedSocket(this.bones.chest, this.chestBackSocket);
    attachNormalizedSocket(this.bones.chest, this.chestCloakSocket);

    // Pin narrower mid-thigh cape straight onto Chest upper-back socket so it moves with rolls/climbs/death
    if (this.bones.chest) {
      // Chest bone sits around model (0, 1.37, 0.04); back pack surface is around z = -0.20 (-0.24 offset from chest center)
      this.cloakMesh.position.set(0, 0.06, -0.245);
      this.cloakMesh.rotation.set(0, 0, 0);
      this.chestCloakSocket.add(this.cloakMesh);
    }

    this.isLoaded = true;
    this.syncWeaponPlacement(false);
  }

  /**
   * Disables specific retargeted UAL clips if visual verification detects rig distortion.
   */
  public configureRetargetedClips(opts: {
    jump?: boolean;
    spell?: boolean;
    slide?: boolean;
    climbUp?: boolean;
  }): void {
    if (opts.jump !== undefined) this.useRetargetedJump = opts.jump;
    if (opts.spell !== undefined) this.useRetargetedSpell = opts.spell;
    if (opts.slide !== undefined) this.useRetargetedSlide = opts.slide;
    if (opts.climbUp !== undefined) this.useRetargetedClimbUp = opts.climbUp;
  }

  /**
   * Returns exact world position of the explorer's right hand (for Grapple tether origin!).
   */
  public getGrappleHandWorldPos(out: THREE.Vector3): THREE.Vector3 {
    if (this.bones.wristR) {
      this.bones.wristR.getWorldPosition(out);
      return out;
    }
    return out.set(this.root.position.x, this.root.position.y + 1.35, this.root.position.z);
  }

  public setActiveWeapon(weapon: WeaponId, showBriefly = true): void {
    this.activeWeapon = weapon;
    if (showBriefly) {
      this.weaponDrawTimer = 3.5;
    }
    this.syncWeaponPlacement(false);
  }

  /**
   * Places active weapon in hand (drawn/combat) or stowed cleanly across upper back (`chestBackSocket`).
   * Inactive weapons stay visibly stowed on the back except while gliding (prevents clipping the overhead wing frame).
   */
  private syncWeaponPlacement(isGliding: boolean): void {
    const drawInHand =
      this.weaponDrawTimer > 0 ||
      this.animTimers.slashTimer > 0 ||
      this.animTimers.bowReleaseTimer > 0 ||
      this.animTimers.staffCastTimer > 0 ||
      this.currentState === 'bow_draw' ||
      this.currentState === 'melee_dive';

    const showBack = !isGliding && this.currentState !== 'glide';

    if (this.isLoaded && this.bones.wristR && this.bones.wristL && this.bones.chest) {
      // Wind Blade: drawn in right palm (blade points out thumb/forward edge = -X of WristR -> rotZ +PI/2)
      if (drawInHand && this.activeWeapon === 'blade') {
        if (this.windBladeMesh.parent !== this.wristRSocket) this.wristRSocket.add(this.windBladeMesh);
        this.windBladeMesh.position.set(-0.02, 0.06, -0.02);
        this.windBladeMesh.rotation.set(0.08, 0.0, Math.PI * 0.5);
        this.windBladeMesh.scale.setScalar(1.0);
        this.windBladeMesh.visible = true;
      } else {
        if (this.windBladeMesh.parent !== this.chestBackSocket) this.chestBackSocket.add(this.windBladeMesh);
        this.windBladeMesh.position.set(0.06, -0.04, -0.235);
        this.windBladeMesh.rotation.set(0.08, 0.0, 0.78);
        this.windBladeMesh.scale.setScalar(0.84);
        this.windBladeMesh.visible = showBack;
      }

      // Sun Bow: drawn upright in LEFT hand (rotX=-PI/2, rotZ=-PI/2 maps bow +Y->WristL +X up, bow +Z->WristL +Y forward)
      if (drawInHand && this.activeWeapon === 'bow') {
        if (this.sunBowMesh.parent !== this.wristLSocket) this.wristLSocket.add(this.sunBowMesh);
        this.sunBowMesh.position.set(0.0, 0.06, 0.0);
        this.sunBowMesh.rotation.set(-Math.PI * 0.5, 0.0, -Math.PI * 0.5);
        this.sunBowMesh.scale.setScalar(0.78);
        this.sunBowMesh.visible = true;
      } else {
        if (this.sunBowMesh.parent !== this.chestBackSocket) this.chestBackSocket.add(this.sunBowMesh);
        this.sunBowMesh.position.set(-0.08, -0.02, -0.255);
        this.sunBowMesh.rotation.set(0.0, Math.PI * 0.5, 0.55);
        this.sunBowMesh.scale.setScalar(0.62);
        this.sunBowMesh.visible = showBack;
      }

      // Frost Staff: drawn in right palm (rotZ=+PI/2 maps staff +Y onto WristR -X thumb edge)
      if (drawInHand && this.activeWeapon === 'staff') {
        if (this.frostStaffMesh.parent !== this.wristRSocket) this.wristRSocket.add(this.frostStaffMesh);
        this.frostStaffMesh.position.set(0.0, 0.06, 0.0);
        this.frostStaffMesh.rotation.set(0.0, 0.0, Math.PI * 0.5);
        this.frostStaffMesh.scale.setScalar(0.92);
        this.frostStaffMesh.visible = true;
      } else {
        if (this.frostStaffMesh.parent !== this.chestBackSocket) this.chestBackSocket.add(this.frostStaffMesh);
        this.frostStaffMesh.position.set(0.12, -0.08, -0.255);
        this.frostStaffMesh.rotation.set(0.06, 0.0, -0.52);
        this.frostStaffMesh.scale.setScalar(0.80);
        this.frostStaffMesh.visible = showBack && this.activeWeapon === 'staff';
      }
    } else {
      // Fallback
      this.windBladeMesh.visible = drawInHand && this.activeWeapon === 'blade';
      this.sunBowMesh.visible = drawInHand && this.activeWeapon === 'bow';
      this.frostStaffMesh.visible = drawInHand && this.activeWeapon === 'staff';
    }

    if (!drawInHand || this.activeWeapon !== 'bow') {
      this.bowChargeOrb.visible = false;
    }
  }

  public setBowChargeProgress(ratio: number): void {
    if (ratio > 0.02 && this.activeWeapon === 'bow') {
      this.weaponDrawTimer = Math.max(this.weaponDrawTimer, 3.0);
      this.bowChargeOrb.visible = true;
      this.bowChargeOrb.scale.setScalar(0.45 + ratio * 0.72);
      this.syncWeaponPlacement(false);
    } else {
      this.bowChargeOrb.visible = false;
    }
  }

  public triggerJumpTakeoff(isDoubleJump = false): void {
    this.animTimers.takeoffTimer = isDoubleJump ? 0.16 : 0.14;
    this.squashY = isDoubleJump ? 1.16 : 1.12;
    this.squashVel = 0;
  }

  public triggerLandingSquash(impactStrength: number): void {
    const s = Math.max(0.25, Math.min(1.0, impactStrength));
    this.animTimers.landTimer = 0.18 + s * 0.10;
    this.squashY = Math.max(0.76, 1.0 - s * 0.22);
    this.squashVel = 0;
  }

  public triggerBowShot(charged: boolean): void {
    this.activeWeapon = 'bow';
    this.weaponDrawTimer = 3.5;
    this.animTimers.bowReleaseTimer = charged ? 0.28 : 0.22;
    this.bowChargeOrb.visible = false;
    this.syncWeaponPlacement(false);
  }

  public triggerFrostWaveEffect(): void {
    this.activeWeapon = 'staff';
    this.weaponDrawTimer = 3.5;
    this.animTimers.staffCastTimer = 0.42;
    this.frostWaveTimer = 0.38;
    this.frostWaveMesh.visible = true;
    this.frostWaveMesh.scale.set(1.0, 1.0, 1.0);
    this.frostWaveMat.opacity = 0.92;
    this.syncWeaponPlacement(false);
  }

  public setBladeUpgradeTier(tier: number): void {
    this.bladeUpgradeTier = Math.max(0, Math.min(3, tier));
    this.sunBowMat.emissiveIntensity = 0.65 + this.bladeUpgradeTier * 0.28;
    this.frostStaffMat.emissiveIntensity = 0.78 + this.bladeUpgradeTier * 0.28;
    if (this.bladeUpgradeTier === 0) {
      this.windBladeMat.emissive.setHex(0x24c6be);
      this.windBladeMat.emissiveIntensity = 0.72;
    } else if (this.bladeUpgradeTier === 1) {
      this.windBladeMat.emissive.setHex(0x3cf0b4);
      this.windBladeMat.emissiveIntensity = 1.0;
    } else if (this.bladeUpgradeTier === 2) {
      this.windBladeMat.emissive.setHex(0x98ea44);
      this.windBladeMat.emissiveIntensity = 1.25;
    } else {
      this.windBladeMat.emissive.setHex(0xffc940);
      this.windBladeMat.emissiveIntensity = 1.55;
    }
  }

  public triggerSlashEffect(comboStep: number, isDive = false): void {
    this.slashComboStep = comboStep;
    this.slashIsDive = isDive;
    this.slashDuration = isDive ? 0.28 : comboStep === 2 ? 0.26 : 0.22;
    this.slashVfxTimer = this.slashDuration;
    this.animTimers.slashTimer = this.slashDuration + 0.08;
    this.weaponDrawTimer = 3.5;
    this.slashPivot.visible = true;
    this.syncWeaponPlacement(false);

    if (this.bladeUpgradeTier === 3) this.slashMat.color.copy(this.slashColorTier3);
    else if (this.bladeUpgradeTier === 2) this.slashMat.color.copy(this.slashColorTier2);
    else if (this.bladeUpgradeTier === 1) this.slashMat.color.copy(this.slashColorTier1);
    else this.slashMat.color.copy(comboStep === 2 || isDive ? this.slashColorFinisher : this.slashColorCyan);

    if (this.isLoaded && this.mixer) {
      const clip = comboStep === 1 && this.actions.punch ? this.actions.punch : this.actions.slash;
      if (clip) {
        this.playAction(clip, 0.05, comboStep === 2 ? 1.55 : 1.85, true);
      }
    }
  }

  public triggerHurtAnim(): void {
    this.animTimers.hurtTimer = 0.28;
    this.hurtVariant = !this.hurtVariant;
    if (this.isLoaded && this.mixer) {
      const clip = (this.hurtVariant && this.actions.hit2) ? this.actions.hit2 : this.actions.hit;
      if (clip) this.playAction(clip, 0.05, 1.45, true);
    }
  }

  public triggerDeathAnim(): void {
    this.animTimers.deathPlaying = true;
    this.animTimers.hurtTimer = 0;
    this.modelContainer.visible = true;
    if (this.isLoaded && this.mixer && this.actions.death) {
      this.playAction(this.actions.death, 0.08, 1.05, true);
    }
  }

  public resetDeathState(): void {
    this.animTimers.deathPlaying = false;
    this.animTimers.hurtTimer = 0;
    this.animTimers.slashTimer = 0;
    this.animTimers.bowReleaseTimer = 0;
    this.animTimers.staffCastTimer = 0;
    this.modelContainer.visible = true;
    this.squashY = 1.0;
    this.squashVel = 0;
    this.modelContainer.scale.set(1, 1, 1);
    if (this.isLoaded && this.actions.idle) {
      this.playAction(this.actions.idle, 0.12, 1.0, false);
    }
  }

  private playAction(
    next: THREE.AnimationAction | undefined,
    fadeDuration = 0.18,
    timeScale = 1.0,
    forceRestart = false
  ): void {
    if (!next) return;
    if (next === this.currentAction && !forceRestart) {
      next.setEffectiveTimeScale(timeScale);
      return;
    }
    next.reset().setEffectiveWeight(1).setEffectiveTimeScale(timeScale).fadeIn(fadeDuration).play();
    if (this.currentAction && this.currentAction !== next) {
      this.currentAction.fadeOut(fadeDuration);
    }
    this.currentAction = next;
  }

  public setTrailStyle(style: GliderTrailStyle): void {
    this.trailStyle = style;
    const hex = style === 'solar' ? 0xff8a30 : style === 'golden' ? 0xffd15c : 0x6ef7ec;
    this.leftTrailMat.color.setHex(hex);
    this.rightTrailMat.color.setHex(hex);
  }

  public setGoldenTrail(enabled: boolean): void {
    if (this.trailStyle === 'solar') return;
    this.setTrailStyle(enabled ? 'golden' : 'wind');
  }

  public setGliderWingTier(tier: number): void {
    this.wingUpgradeTier = Math.max(0, Math.min(3, tier));
    this.applyWingAppearance();
  }

  public setFrostWingAccent(enabled: boolean): void {
    this.frostWingEnabled = enabled;
    this.applyWingAppearance();
  }

  public setStormCrownGlider(enabled: boolean): void {
    this.stormCrownEnabled = enabled;
    this.applyWingAppearance();
  }

  private applyWingAppearance(): void {
    if (this.stormCrownEnabled) {
      this.wingFabricMat.color.setHex(0x4b2eb8);
      this.wingFabricMat.emissive.setHex(0x3a1c96);
      this.wingFabricMat.emissiveIntensity = 0.55;
      this.trimMat.color.setHex(0xffe066);
      this.trimMat.emissive.setHex(0xffb82e);
      this.trimMat.emissiveIntensity = 1.25;
      this.sparMat.color.setHex(0xd9b04c);
      this.cloakUniforms.uPrimaryColor.value.setHex(0x4b2eb8);
      this.cloakUniforms.uTrimColor.value.setHex(0xffe066);
      this.cloakUniforms.uEmissiveColor.value.setHex(0xffb82e);
      this.cloakUniforms.uEmissiveIntensity.value = 0.72;
      return;
    }
    if (this.frostWingEnabled && this.wingUpgradeTier === 0) {
      this.wingFabricMat.color.setHex(0xdaf4ff);
      this.wingFabricMat.emissive.setHex(0x2898c8);
      this.wingFabricMat.emissiveIntensity = 0.22;
      this.trimMat.color.setHex(0x64e6ff);
      this.trimMat.emissive.setHex(0x2ec8f0);
      this.trimMat.emissiveIntensity = 0.72;
      this.sparMat.color.setHex(0x9fc2d9);
      this.cloakUniforms.uPrimaryColor.value.setHex(0xbfefff);
      this.cloakUniforms.uTrimColor.value.setHex(0x52e2ff);
      this.cloakUniforms.uEmissiveColor.value.setHex(0x2ec8f0);
      this.cloakUniforms.uEmissiveIntensity.value = 0.45;
      return;
    }
    if (this.wingUpgradeTier === 1) {
      this.wingFabricMat.color.setHex(0x3dc488);
      this.wingFabricMat.emissive.setHex(0x166e48);
      this.wingFabricMat.emissiveIntensity = 0.22;
      this.trimMat.color.setHex(this.frostWingEnabled ? 0x7ef2ff : 0x8effd0);
      this.trimMat.emissive.setHex(this.frostWingEnabled ? 0x3ec8f0 : 0x26d99a);
      this.trimMat.emissiveIntensity = 0.65;
      this.sparMat.color.setHex(0x6e8c68);
      this.cloakUniforms.uPrimaryColor.value.setHex(0x2fa876);
      this.cloakUniforms.uTrimColor.value.setHex(this.frostWingEnabled ? 0x7ef2ff : 0x9effd6);
      this.cloakUniforms.uEmissiveColor.value.setHex(this.frostWingEnabled ? 0x3ec8f0 : 0x26d99a);
      this.cloakUniforms.uEmissiveIntensity.value = 0.42;
    } else if (this.wingUpgradeTier === 2) {
      this.wingFabricMat.color.setHex(0xf4c24f);
      this.wingFabricMat.emissive.setHex(0xc96e14);
      this.wingFabricMat.emissiveIntensity = 0.28;
      this.trimMat.color.setHex(this.frostWingEnabled ? 0x9cf6ff : 0xfff09a);
      this.trimMat.emissive.setHex(this.frostWingEnabled ? 0x38d2f4 : 0xffaa2b);
      this.trimMat.emissiveIntensity = 0.78;
      this.sparMat.color.setHex(0xa86f32);
      this.cloakUniforms.uPrimaryColor.value.setHex(0xe8a838);
      this.cloakUniforms.uTrimColor.value.setHex(this.frostWingEnabled ? 0x9cf6ff : 0xfff09a);
      this.cloakUniforms.uEmissiveColor.value.setHex(this.frostWingEnabled ? 0x38d2f4 : 0xffaa2b);
      this.cloakUniforms.uEmissiveIntensity.value = 0.52;
    } else if (this.wingUpgradeTier === 3) {
      this.wingFabricMat.color.setHex(0x7c54e8);
      this.wingFabricMat.emissive.setHex(0x4620a8);
      this.wingFabricMat.emissiveIntensity = 0.36;
      this.trimMat.color.setHex(this.frostWingEnabled ? 0x9ef8ff : 0xd9a8ff);
      this.trimMat.emissive.setHex(this.frostWingEnabled ? 0x52e0ff : 0xb05cff);
      this.trimMat.emissiveIntensity = 0.92;
      this.sparMat.color.setHex(0x524578);
      this.cloakUniforms.uPrimaryColor.value.setHex(0x6c42db);
      this.cloakUniforms.uTrimColor.value.setHex(this.frostWingEnabled ? 0x9ef8ff : 0xe0b4ff);
      this.cloakUniforms.uEmissiveColor.value.setHex(this.frostWingEnabled ? 0x52e0ff : 0xb05cff);
      this.cloakUniforms.uEmissiveIntensity.value = 0.62;
    } else {
      this.wingFabricMat.color.setHex(0xf7ecd4);
      this.wingFabricMat.emissive.setHex(0x000000);
      this.wingFabricMat.emissiveIntensity = 0;
      this.trimMat.color.setHex(0x961a18);
      this.trimMat.emissive.setHex(0x000000);
      this.trimMat.emissiveIntensity = 0;
      this.sparMat.color.setHex(0x8f5f38);
      this.cloakUniforms.uPrimaryColor.value.setHex(0x961a18);
      this.cloakUniforms.uTrimColor.value.setHex(0xe8d8b8);
      this.cloakUniforms.uEmissiveColor.value.setHex(0x000000);
      this.cloakUniforms.uEmissiveIntensity.value = 0;
    }
  }

  public triggerWindVaultEffect(): void {
    this.windVaultMat.color.setHex(0x62faff);
    this.windVaultTimer = 0.38;
    this.windVaultRing.visible = true;
    this.windVaultRing.scale.set(0.55, 1, 0.55);
    this.windVaultRing.position.y = 0.14;
    this.windVaultMat.opacity = 0.92;
  }

  public triggerTrickLandRing(): void {
    this.windVaultMat.color.setHex(0xffe066);
    this.windVaultTimer = 0.44;
    this.windVaultRing.visible = true;
    this.windVaultRing.scale.set(0.75, 1, 0.75);
    this.windVaultRing.position.y = 0.16;
    this.windVaultMat.opacity = 0.98;
  }

  public triggerPlungeShockwave(worldPos: THREE.Vector3): void {
    this.plungeShockwaveTimer = 0.42;
    this.plungeShockwave.position.set(worldPos.x, worldPos.y + 0.16, worldPos.z);
    this.plungeShockwave.scale.set(0.85, 1, 0.85);
    this.plungeShockwaveMat.opacity = 0.95;
    this.plungeShockwave.visible = true;
  }

  public getCharacterAudit(): CharacterAuditInfo {
    const visibleWeapons: string[] = [];
    const weaponParents: Record<string, string> = {};
    for (const [label, mesh] of [
      ['blade', this.windBladeMesh],
      ['bow', this.sunBowMesh],
      ['staff', this.frostStaffMesh],
    ] as const) {
      if (mesh.visible) visibleWeapons.push(label);
      const pName =
        mesh.parent === this.wristRSocket
          ? 'WristR'
          : mesh.parent === this.wristLSocket
            ? 'WristL'
            : mesh.parent === this.chestBackSocket
              ? 'ChestBack'
              : 'fallback';
      weaponParents[label] = pName;
    }
    const weaponTris =
      (this.windBladeMesh.visible ? Math.round((this.windBladeMesh.geometry.attributes.position?.count ?? 0) / 3) : 0) +
      (this.sunBowMesh.visible ? Math.round((this.sunBowMesh.geometry.attributes.position?.count ?? 0) / 3) : 0) +
      (this.frostStaffMesh.visible ? Math.round((this.frostStaffMesh.geometry.attributes.position?.count ?? 0) / 3) : 0);
    const cloakTris = Math.round((this.cloakMesh.geometry.index?.count ?? 0) / 3);
    return {
      bonesFound: this.boneAudit.found,
      missingBones: this.boneAudit.missing,
      skinnedDrawCalls: this.skinnedDrawCalls,
      playerSkinnedTriangles: this.playerSkinnedTriangles,
      playerTotalTriangles: this.playerSkinnedTriangles + cloakTris + weaponTris,
      activeAnimState: this.currentState,
      visibleWeapons,
      weaponParents,
      hasExtraUalClips: this.hasExtraUalClips,
    };
  }

  public getActiveAnimState(): PlayerAnimState {
    return this.currentState;
  }

  /**
   * Forces a crisp deterministic pose preview for screenshot verification (bypassed in live gameplay).
   */
  public applyShowcaseOverride(
    state: PlayerAnimState,
    weapon: WeaponId,
    dt: number,
    elapsedTime: number,
    bowCharge = 0.85,
    turnBank = 0,
    deathTime = 1.05,
    forceWeaponDrawn?: boolean
  ): void {
    this.activeWeapon = weapon;
    const drawDefault = !['walk', 'run', 'glide', 'climb', 'wall_run', 'grapple', 'hoverboard', 'slide', 'death', 'hurt', 'takeoff', 'rise', 'fall', 'land'].includes(state);
    const drawNow = forceWeaponDrawn !== undefined ? forceWeaponDrawn : drawDefault;
    this.weaponDrawTimer = drawNow ? 4.0 : 0;
    this.animTimers.takeoffTimer = state === 'takeoff' ? 0.12 : 0;
    this.animTimers.landTimer = state === 'land' ? 0.16 : 0;
    this.animTimers.hurtTimer = state === 'hurt' ? 0.2 : 0;
    this.animTimers.slashTimer = state === 'melee_slash' || state === 'melee_dive' ? 0.22 : 0;
    this.animTimers.bowReleaseTimer = state === 'bow_release' ? 0.18 : 0;
    this.animTimers.staffCastTimer = state === 'staff_cast' ? 0.3 : 0;
    this.animTimers.deathPlaying = state === 'death';

    if (state === 'melee_slash' && this.actions.slash) {
      this.playAction(this.actions.slash, 0.0, 1.0, false);
      this.actions.slash.time = 0.38;
    } else if (state === 'death' && this.actions.death) {
      this.playAction(this.actions.death, 0.0, 1.0, false);
      this.actions.death.time = deathTime;
    } else if (state === 'hurt' && this.actions.hit) {
      this.playAction(this.actions.hit, 0.0, 1.0, false);
      this.actions.hit.time = 0.22;
    } else if (state === 'land') {
      this.squashY = 0.84;
    } else if (state === 'takeoff') {
      this.squashY = 1.12;
    } else {
      this.squashY = 1.0;
    }

    if (state === 'glide') this.gliderBlend = 1.0;
    else this.gliderBlend = 0.0;
    if (state === 'hoverboard') this.hoverBlend = 1.0;
    else this.hoverBlend = 0.0;

    this.bowChargeOrb.visible = state === 'bow_draw';
    this.bowChargeOrb.scale.setScalar(0.45 + bowCharge * 0.72);

    this.updateAnimation(
      {
        horizSpeed: state === 'run' || state === 'wall_run' ? 9.6 : state === 'walk' ? 4.8 : state === 'hoverboard' ? 14.0 : 0,
        velY: state === 'rise' || state === 'takeoff' ? 6.5 : state === 'fall' ? -6.5 : 0,
        isGrounded: ['idle', 'walk', 'run', 'land', 'melee_slash', 'bow_draw', 'bow_release', 'staff_cast', 'hurt', 'death', 'hoverboard', 'slide', 'roll'].includes(state),
        isGliding: state === 'glide',
        isDashing: state === 'roll',
        isSliding: state === 'slide',
        isClimbing: state === 'climb',
        isMantling: state === 'mantle',
        climbPhase: 0.75,
        isMounted: state === 'hoverboard',
        isHoverBoosting: false,
        isBridgeGrinding: false,
        boardPitch: 0,
        airSpinProgress: 0,
        isGrappling: state === 'grapple',
        wallRunSide: state === 'wall_run' ? 1 : 0,
        isAttacking: state === 'melee_slash' || state === 'bow_draw' || state === 'bow_release' || state === 'staff_cast',
        isDiveAttacking: state === 'melee_dive',
        isBowDrawing: state === 'bow_draw',
        bowChargeRatio: bowCharge,
        isHurtIframe: false, // keep visible during hurt/death showcase
        isDead: state === 'death',
        turnBank,
        windStrength: 1.2,
        elapsedTime,
      },
      dt
    );
  }

  public updateAnimation(input: CharacterAnimInput, dt: number): void {
    const elapsedTime = input.elapsedTime;
    const isAttacking = input.isAttacking;

    // Tick state machine timers
    if (this.animTimers.takeoffTimer > 0) this.animTimers.takeoffTimer = Math.max(0, this.animTimers.takeoffTimer - dt);
    if (this.animTimers.landTimer > 0) this.animTimers.landTimer = Math.max(0, this.animTimers.landTimer - dt);
    if (this.animTimers.hurtTimer > 0) this.animTimers.hurtTimer = Math.max(0, this.animTimers.hurtTimer - dt);
    if (this.animTimers.slashTimer > 0) this.animTimers.slashTimer = Math.max(0, this.animTimers.slashTimer - dt);
    if (this.animTimers.bowReleaseTimer > 0) this.animTimers.bowReleaseTimer = Math.max(0, this.animTimers.bowReleaseTimer - dt);
    if (this.animTimers.staffCastTimer > 0) this.animTimers.staffCastTimer = Math.max(0, this.animTimers.staffCastTimer - dt);

    if (this.weaponDrawTimer > 0) {
      this.weaponDrawTimer = Math.max(0, this.weaponDrawTimer - dt);
    }

    const nextState = resolvePlayerAnimState(input, this.animTimers);
    this.currentState = nextState;

    // Spring-damped landing squash & jump stretch (never blocks input)
    const springK = 220;
    const springD = 19;
    this.squashVel += (springK * (1.0 - this.squashY) - springD * this.squashVel) * dt;
    this.squashY += this.squashVel * dt;
    const clampedSY = Math.max(0.74, Math.min(1.20, this.squashY));
    const xzScale = 1.0 / Math.sqrt(clampedSY);
    this.modelContainer.scale.set(xzScale, clampedSY, xzScale);

    // Sync weapon hand/back placement (hidden on back during glide)
    this.syncWeaponPlacement(input.isGliding || nextState === 'glide');

    // Animate GPU Wind-Cloak (speed + ambient wind + vertical velocity + turn inertia)
    const targetFlow =
      nextState === 'grapple' || input.isBridgeGrinding || input.isHoverBoosting
        ? 1.75
        : nextState === 'glide' || input.wallRunSide !== 0 || nextState === 'roll' || nextState === 'slide'
          ? 1.32
          : nextState === 'hoverboard'
            ? 0.55 + Math.min(1.0, input.horizSpeed / 15.0) * 0.85
            : 0.22 + Math.min(1.0, input.horizSpeed / 9.5) * 0.85;

    const targetPitch =
      nextState === 'death'
        ? 0.05
        : nextState === 'grapple'
          ? 1.24
          : nextState === 'melee_dive'
            ? 1.32
            : nextState === 'glide'
              ? 1.08
              : input.isBridgeGrinding || input.isHoverBoosting
                ? 1.08
                : nextState === 'hoverboard'
                  ? 0.34 + Math.min(1.0, input.horizSpeed / 16.0) * 0.62
                  : input.wallRunSide !== 0
                    ? 0.88
                    : 0.14 + Math.min(1.0, input.horizSpeed / 10.0) * 0.68;

    const targetSway = input.wallRunSide !== 0 ? -input.wallRunSide * 0.45 : input.turnBank * 1.45;
    const cloakDamp = 1 - Math.exp(-9.5 * dt);
    this.cloakFlow += (targetFlow - this.cloakFlow) * cloakDamp;
    this.cloakPitch += (targetPitch - this.cloakPitch) * cloakDamp;
    this.cloakSway += (targetSway - this.cloakSway) * cloakDamp;
    this.cloakUniforms.uTime.value = elapsedTime;
    this.cloakUniforms.uFlow.value = this.cloakFlow;
    this.cloakUniforms.uWind.value = input.windStrength;
    this.cloakUniforms.uVertVel.value = input.velY;
    this.cloakUniforms.uTrailPitch.value = this.cloakPitch;
    this.cloakUniforms.uTurnSway.value = this.cloakSway;

    // Wind Vault ring VFX
    if (this.windVaultTimer > 0) {
      this.windVaultTimer = Math.max(0, this.windVaultTimer - dt);
      const p = Math.max(0, Math.min(1, 1 - this.windVaultTimer / 0.42));
      const scale = 0.55 + p * 1.85;
      this.windVaultRing.scale.set(scale, 1, scale);
      this.windVaultRing.rotation.y += dt * 11.5;
      this.windVaultRing.position.y = 0.14 - p * 0.18;
      this.windVaultMat.opacity = (1 - p) * (1 - p) * 0.95;
      if (this.windVaultTimer <= 0) this.windVaultRing.visible = false;
    }

    // Frost Wave fan VFX
    if (this.frostWaveTimer > 0) {
      this.frostWaveTimer = Math.max(0, this.frostWaveTimer - dt);
      const p = 1 - this.frostWaveTimer / 0.38;
      const easeOut = 1 - (1 - p) * (1 - p);
      const radius = 1.0 + easeOut * 6.4;
      this.frostWaveMesh.scale.set(radius, 1, radius);
      this.frostWaveMat.opacity = (1 - p) * (1 - p * 0.4) * 0.88;
      if (this.frostWaveTimer <= 0) this.frostWaveMesh.visible = false;
    }

    // Wind-Hoverboard VFX & lean
    const targetHover = input.isMounted ? 1 : 0;
    this.hoverBlend = THREE.MathUtils.lerp(this.hoverBlend, targetHover, 1 - Math.exp(-15 * dt));
    const hbVis = this.hoverBlend > 0.02;
    this.hoverboardGroup.visible = hbVis;
    const ap = input.airSpinProgress;
    const spinEase = ap > 0 ? (ap < 0.5 ? 2 * ap * ap : 1 - Math.pow(-2 * ap + 2, 2) * 0.5) : 0;
    const spinAngle = spinEase * Math.PI * 2;
    const highEnergyHover = input.isHoverBoosting || input.isBridgeGrinding;

    if (hbVis) {
      const s = 0.4 + this.hoverBlend * 0.6;
      const bob = Math.sin(elapsedTime * (input.isBridgeGrinding ? 11.5 : 5.6)) * (input.isBridgeGrinding ? 0.025 : 0.042);
      this.hoverboardGroup.scale.set(s, s, s);
      this.hoverboardGroup.position.y = 0.07 + bob;
      this.hoverboardGroup.rotation.y = spinAngle;
      this.hoverboardGroup.rotation.x = THREE.MathUtils.lerp(
        this.hoverboardGroup.rotation.x,
        input.boardPitch + (highEnergyHover ? -0.1 : 0),
        1 - Math.exp(-10 * dt)
      );
      this.hoverboardGroup.rotation.z = THREE.MathUtils.lerp(
        this.hoverboardGroup.rotation.z,
        input.turnBank * 0.25,
        1 - Math.exp(-12 * dt)
      );
      this.hoverGlowMat.color.setHex(
        input.isBridgeGrinding ? 0xffe97a : input.isHoverBoosting ? 0xb8ffff : 0x5efcff
      );
      this.hoverGlowMat.opacity = highEnergyHover ? 0.98 : 0.78 + Math.sin(elapsedTime * 7.5) * 0.14;
      const speedRatio = Math.min(1, input.horizSpeed / 15.0);
      const trailAlpha = highEnergyHover
        ? 0.92 * (0.85 + 0.15 * Math.sin(elapsedTime * 24))
        : speedRatio > 0.25 ? (speedRatio - 0.25) * 0.52 : 0;
      this.hoverTrails.visible = trailAlpha > 0.02;
      if (this.hoverTrails.visible) {
        this.hoverTrailMat.opacity = trailAlpha * this.hoverBlend;
        this.hoverTrailMat.color.setHex(
          input.isBridgeGrinding ? 0xffe478 : input.isHoverBoosting ? 0xa6ffff : 0x58f4ee
        );
        const lenScale = highEnergyHover ? 1.72 : 0.65 + speedRatio * 0.55;
        this.hoverTrails.scale.set(highEnergyHover ? 1.42 : 1.0, 1, lenScale);
      }
    }

    // Plunge aura & shockwave
    if (input.isDiveAttacking) {
      this.plungeAura.visible = true;
      this.plungeAura.rotation.y = elapsedTime * 14.0;
      const pulse = 0.92 + Math.sin(elapsedTime * 28.0) * 0.1;
      this.plungeAura.scale.set(pulse, 1.05, pulse);
      this.plungeAuraMat.opacity = 0.62;
    } else if (this.plungeAura.visible) {
      this.plungeAura.visible = false;
    }
    if (this.plungeShockwaveTimer > 0) {
      this.plungeShockwaveTimer = Math.max(0, this.plungeShockwaveTimer - dt);
      const p = 1 - this.plungeShockwaveTimer / 0.42;
      const easeOut = 1 - (1 - p) * (1 - p);
      const r = 0.85 + easeOut * 4.95;
      this.plungeShockwave.scale.set(r, 1, r);
      this.plungeShockwave.rotation.y += dt * 5.2;
      this.plungeShockwaveMat.opacity = (1 - p) * 0.92;
      if (this.plungeShockwaveTimer <= 0) this.plungeShockwave.visible = false;
    }

    // Slash arc VFX
    if (this.slashVfxTimer > 0) {
      this.slashVfxTimer = Math.max(0, this.slashVfxTimer - dt);
      const p = 1 - this.slashVfxTimer / Math.max(0.001, this.slashDuration);
      const alpha = p < 0.25 ? p / 0.25 : 1 - (p - 0.25) / 0.75;
      const tierBoost = 1 + this.bladeUpgradeTier * 0.16;
      const alphaBoost = Math.min(1, (this.slashComboStep === 2 || this.slashIsDive ? 0.92 : 0.78) + this.bladeUpgradeTier * 0.06);
      this.slashMat.opacity = Math.max(0, Math.min(1, alpha)) * alphaBoost;

      if (this.slashIsDive) {
        this.slashPivot.position.set(0, 0.85, 0.15);
        this.slashPivot.rotation.set(0.55, p * Math.PI * 2.2, 0.35);
        const s = (0.85 + p * 0.55) * tierBoost;
        this.slashPivot.scale.set(s, s, s);
      } else if (this.slashComboStep === 0) {
        this.slashPivot.position.set(0, 1.12, 0.22);
        this.slashPivot.rotation.set(0.08, 0.95 - p * 2.1, -0.2);
        const s = (0.92 + p * 0.25) * tierBoost;
        this.slashPivot.scale.set(s, 1, s);
      } else if (this.slashComboStep === 1) {
        this.slashPivot.position.set(0, 1.16, 0.26);
        this.slashPivot.rotation.set(-0.08, -0.95 + p * 2.1, 0.34);
        const s = (0.98 + p * 0.28) * tierBoost;
        this.slashPivot.scale.set(-s, 1, s);
      } else {
        this.slashPivot.position.set(0, 1.08, 0.32);
        this.slashPivot.rotation.set(0.12, 1.25 - p * 2.7, 0.06);
        const s = (1.15 + p * 0.38) * tierBoost;
        this.slashPivot.scale.set(s, 1.1, s);
      }
      this.slashPivot.visible = this.slashVfxTimer > 0;
    } else if (this.slashPivot.visible) {
      this.slashPivot.visible = false;
    }

    // Hurt blink (never hide explorer during Death clip!)
    this.modelContainer.visible =
      nextState === 'death' || !input.isHurtIframe || Math.floor(elapsedTime * 18) % 2 === 0;

    // Overhead Glider unfold animation
    const targetGlide = input.isGliding ? 1 : 0;
    this.gliderBlend = THREE.MathUtils.lerp(this.gliderBlend, targetGlide, 1 - Math.exp(-12 * dt));
    const b = this.gliderBlend;
    this.gliderGroup.visible = b > 0.03;
    if (this.gliderGroup.visible) {
      const flutter = input.isGliding ? Math.sin(elapsedTime * 5.2) * 0.035 : 0;
      const frameScale = Math.min(1, b * 1.9);
      this.gliderFrameMesh.scale.setScalar(frameScale);
      this.leftWingPivot.scale.set(0.08 + b * 0.92, 0.4 + b * 0.6, 0.45 + b * 0.55);
      this.rightWingPivot.scale.set(0.08 + b * 0.92, 0.4 + b * 0.6, 0.45 + b * 0.55);
      this.leftWingPivot.rotation.z = THREE.MathUtils.lerp(-1.25, 0.06 + flutter, b);
      this.rightWingPivot.rotation.z = THREE.MathUtils.lerp(1.25, -0.06 - flutter, b);
      this.gliderGroup.rotation.x = THREE.MathUtils.lerp(
        this.gliderGroup.rotation.x,
        input.isGliding ? 0.08 + Math.sin(elapsedTime * 2.8) * 0.025 : 0,
        1 - Math.exp(-9 * dt)
      );

      const isSolar = this.trailStyle === 'solar';
      const trailPeak = this.stormCrownEnabled ? 0.78 : isSolar ? 0.68 : 0.48;
      const pulseSpeed = this.stormCrownEnabled ? 16.0 : isSolar ? 14.0 : 9.0;
      const trailAlpha = b > 0.15 ? (b - 0.15) * trailPeak * (0.82 + 0.18 * Math.sin(elapsedTime * pulseSpeed)) : 0;
      if (this.stormCrownEnabled && trailAlpha > 0.01) {
        const flicker = 0.5 + 0.5 * Math.sin(elapsedTime * 14.5);
        this.leftTrailMat.color.copy(this.stormColorA).lerp(this.stormColorB, flicker);
        this.rightTrailMat.color.copy(this.stormColorA).lerp(this.stormColorB, 1 - flicker * 0.7);
        this.trimMat.emissiveIntensity = 1.15 + 0.35 * Math.sin(elapsedTime * 6.5);
      } else if (isSolar && trailAlpha > 0.01) {
        const flicker = 0.5 + 0.5 * Math.sin(elapsedTime * 11.5);
        this.leftTrailMat.color.copy(this.solarColorA).lerp(this.solarColorB, flicker);
        this.rightTrailMat.color.copy(this.solarColorA).lerp(this.solarColorB, 1 - flicker * 0.6);
      } else if (this.frostWingEnabled) {
        this.trimMat.emissiveIntensity = 0.68 + 0.22 * Math.sin(elapsedTime * 4.5);
      }
      this.leftTrailMat.opacity = trailAlpha;
      this.rightTrailMat.opacity = trailAlpha;
      this.leftTrail.visible = trailAlpha > 0.01;
      this.rightTrail.visible = trailAlpha > 0.01;
    }

    // Whole-root lean into turns / wall-run / hoverboard carving
    const bankAngle =
      input.wallRunSide !== 0
        ? -input.wallRunSide * 0.36
        : nextState === 'hoverboard'
          ? input.turnBank * 0.65
          : nextState === 'glide'
            ? input.turnBank * 1.05
            : nextState === 'climb' || nextState === 'mantle' || nextState === 'grapple' || nextState === 'death'
              ? 0
              : input.turnBank;
    this.root.rotation.z = THREE.MathUtils.lerp(this.root.rotation.z, bankAngle, 1 - Math.exp(-12 * dt));

    // Vertical offset & sideways stance yaw
    const targetModelY =
      nextState === 'hoverboard'
        ? 0.08 + Math.sin(elapsedTime * 5.6) * 0.042
        : nextState === 'slide'
          ? -0.22
          : 0;
    this.modelContainer.position.y = THREE.MathUtils.lerp(
      this.modelContainer.position.y,
      targetModelY,
      1 - Math.exp(-14 * dt)
    );
    const targetSurferYaw =
      nextState === 'hoverboard' && !isAttacking
        ? 0.78
        : nextState === 'bow_draw' || nextState === 'bow_release'
          ? -0.42
          : 0;
    if (ap > 0 && input.isMounted) {
      this.modelContainer.rotation.y = targetSurferYaw + spinAngle;
    } else {
      this.modelContainer.rotation.y = THREE.MathUtils.lerp(
        this.modelContainer.rotation.y,
        targetSurferYaw,
        1 - Math.exp(-12 * dt)
      );
    }

    // --- Skeletal Animation State Machine + Post-Mixer Procedural/IK Poses ---
    if (this.isLoaded && this.mixer) {
      const neutral = this.actions.idleNeutral ?? this.actions.idle;
      let targetPitch = 0;

      switch (nextState) {
        case 'death':
          this.playAction(this.actions.death, 0.08, 1.05, false);
          targetPitch = 0;
          break;
        case 'hurt':
          targetPitch = -0.14;
          break;
        case 'grapple':
          this.playAction(neutral, 0.10, 1.0);
          targetPitch = 0.36;
          break;
        case 'wall_run':
          this.playAction(this.actions.run, 0.09, 1.45);
          targetPitch = 0.18;
          break;
        case 'mantle':
          this.playAction(this.useRetargetedClimbUp && this.actions.climbUp ? this.actions.climbUp : this.actions.run, 0.09, 1.25);
          targetPitch = 0.28;
          break;
        case 'climb':
          this.playAction(neutral, 0.12, 1.0);
          targetPitch = 0.12;
          break;
        case 'bow_draw':
          this.playAction(neutral, 0.10, 1.0);
          targetPitch = 0.04;
          break;
        case 'bow_release':
          this.playAction(this.actions.bowShoot ?? neutral, 0.06, 1.8);
          targetPitch = -0.04;
          break;
        case 'staff_cast':
          this.playAction(
            this.useRetargetedSpell && this.actions.spellShoot
              ? this.actions.spellShoot
              : this.actions.interact ?? neutral,
            0.07,
            1.65
          );
          targetPitch = 0.08;
          break;
        case 'melee_dive':
          targetPitch = 0.56;
          break;
        case 'melee_slash':
          targetPitch = 0.14;
          break;
        case 'roll':
          this.playAction(this.actions.roll, 0.07, 1.78);
          targetPitch = 0.20;
          break;
        case 'slide':
          this.playAction(this.useRetargetedSlide && this.actions.slideLoop ? this.actions.slideLoop : neutral, 0.10, 1.0);
          targetPitch = this.useRetargetedSlide && this.actions.slideLoop ? 0.0 : -0.34;
          break;
        case 'hoverboard':
          this.playAction(neutral, 0.12, 1.0);
          targetPitch = highEnergyHover ? 0.22 : input.horizSpeed > 3 ? 0.12 : 0.04;
          break;
        case 'glide':
          this.playAction(neutral, 0.14, 1.0);
          targetPitch = 0.28;
          break;
        case 'takeoff':
          this.playAction(this.useRetargetedJump && this.actions.jumpStart ? this.actions.jumpStart : neutral, 0.08, 1.45);
          targetPitch = 0.12;
          break;
        case 'rise':
          this.playAction(this.useRetargetedJump && this.actions.jumpLoop ? this.actions.jumpLoop : neutral, 0.14, 0.9);
          targetPitch = 0.10;
          break;
        case 'fall':
          this.playAction(this.useRetargetedJump && this.actions.jumpLoop ? this.actions.jumpLoop : neutral, 0.16, 1.05);
          targetPitch = -0.06;
          break;
        case 'land':
          this.playAction(this.useRetargetedJump && this.actions.jumpLand ? this.actions.jumpLand : neutral, 0.06, 1.5);
          targetPitch = 0.14;
          break;
        case 'run':
          this.playAction(this.actions.run, 0.16, Math.max(0.85, Math.min(1.4, input.horizSpeed / 8.5)));
          targetPitch = 0.08;
          break;
        case 'walk':
          this.playAction(this.actions.walk, 0.16, Math.max(0.75, Math.min(1.35, input.horizSpeed / 4.8)));
          targetPitch = 0.02;
          break;
        default:
          this.playAction(this.actions.idle, 0.20, 1.0);
          targetPitch = 0;
          break;
      }

      this.modelContainer.rotation.x = THREE.MathUtils.lerp(
        this.modelContainer.rotation.x,
        targetPitch,
        1 - Math.exp(-12 * dt)
      );

      if (this.hasSavedMixerPose) {
        restoreRestPose(this.bones, this.savedMixerPose);
      }
      this.mixer.update(dt);
      if (this.savedMixerPose) {
        copyRigPose(this.bones, this.savedMixerPose);
        this.hasSavedMixerPose = true;
      }

      // Apply procedural poses & 2-bone IK AFTER mixer.update(dt) with sibling foot snapping!
      this.applyProceduralOverlays(nextState, input);
      return;
    }

    // Minimal fallback rig animation
    this.updateFallbackPose(nextState, input);
  }

  private applyProceduralOverlays(state: PlayerAnimState, input: CharacterAnimInput): void {
    const mc = this.modelContainer;
    const b = this.bones;
    const ps = this.poseSolver;
    const t = input.elapsedTime;

    if (state === 'death' || state === 'roll' || state === 'melee_slash') {
      return;
    }

    if (state === 'hurt') {
      // HitRecieve has no FootL/FootR tracks; keep boots locked to ankles cleanly
      ps.syncIkFeetToAnkles(b, mc, 0, 0, 1, 0, 0, 1, 0, -1, 0, 0, -1, 0);
      return;
    }

    if (state === 'glide') {
      // Exact 2-bone arm IK holding the overhead crossbar (wrists at y=1.875, z=0.22; palms wrap bar at y=1.92, z=0.24)
      const w = Math.max(0.35, this.gliderBlend);
      ps.solveTwoBoneIK(
        b.upperArmL, b.lowerArmL, b.wristL, mc,
        CharacterMesh.GRIP_X, CharacterMesh.GRIP_Y, CharacterMesh.GRIP_Z,
        0.46, 1.66, 0.32, w
      );
      ps.solveTwoBoneIK(
        b.upperArmR, b.lowerArmR, b.wristR, mc,
        -CharacterMesh.GRIP_X, CharacterMesh.GRIP_Y, CharacterMesh.GRIP_Z,
        -0.46, 1.66, 0.32, w
      );
      // Graceful trailing legs with gentle knee bend & breeze sway
      const sway = Math.sin(t * 3.8) * 0.08;
      ps.aimBone(b.upperLegL, mc, 0.14, -0.82, -0.52 + sway, w * 0.9);
      ps.aimBone(b.lowerLegL, mc, 0.10, -0.70, -0.72 + sway, w * 0.9);
      ps.aimBone(b.upperLegR, mc, -0.14, -0.85, -0.44 - sway, w * 0.9);
      ps.aimBone(b.lowerLegR, mc, -0.10, -0.68, -0.74 - sway, w * 0.9);
      ps.syncIkFeetToAnkles(b, mc, 0, -0.55, 0.84, 0, -0.55, 0.84, 0, -0.84, -0.55, 0, -0.84, -0.55);
      return;
    }

    if (state === 'hoverboard') {
      // Confident athletic bent-knee carving stance: knees bent forward, upright chest, eyes ahead
      const turn = input.turnBank;
      const boostCrouch = input.isHoverBoosting || input.isBridgeGrinding ? -0.04 : 0;
      const bodyDrop = -0.16 + boostCrouch - Math.abs(turn) * 0.04;
      ps.offsetBodyY(b, this.bodyRestLocalPos, bodyDrop, 0, this.sceneScale);
      ps.rotateBoneInModelSpace(b.torso, mc, 0.06, -0.10, turn * 0.42, 0.85);
      ps.rotateBoneInModelSpace(b.chest, mc, 0.04, -0.12, turn * 0.24, 0.85);
      // Counter-turn head upright toward board nose (+Z in root)
      ps.rotateBoneInModelSpace(b.head, mc, -0.04, -0.68, -turn * 0.42, 0.9);

      // Front foot (R = -X) toward board nose (-0.21, 0.11, +0.25); Rear foot (L = +X) toward tail (+0.21, 0.11, -0.22)
      ps.solveTwoBoneIK(
        b.upperLegR, b.lowerLegR, b.lowerLegREnd, mc,
        -0.21, 0.11, 0.25,
        -0.28, 0.58, 0.54, 0.96
      );
      ps.solveTwoBoneIK(
        b.upperLegL, b.lowerLegL, b.lowerLegLEnd, mc,
        0.21, 0.11, -0.22,
        0.30, 0.58, 0.16, 0.96
      );
      ps.syncIkFeetToAnkles(b, mc, -0.58, 0, 0.81, -0.68, 0, 0.73, 0, -1, 0, 0, -1, 0);

      // Athletic surf balance arms (shifted dynamically when leaning into turns)
      const armWave = Math.sin(t * 4.2) * 0.06;
      ps.aimBone(b.upperArmL, mc, 0.86, -0.06 + armWave + turn * 0.22, -0.28, 0.86);
      ps.aimBone(b.lowerArmL, mc, 0.74, 0.18 + armWave, -0.10, 0.80);
      ps.aimBone(b.upperArmR, mc, -0.84, -0.08 - armWave - turn * 0.22, 0.30, 0.86);
      ps.aimBone(b.lowerArmR, mc, -0.72, 0.18 - armWave, 0.44, 0.80);
      return;
    }

    if (state === 'grapple') {
      // Right arm (WristR) extended up-forward gripping the glowing cyan tether beam!
      ps.aimBone(b.upperArmR, mc, -0.18, 0.68, 0.72, 0.96);
      ps.aimBone(b.lowerArmR, mc, -0.12, 0.72, 0.68, 0.96);
      ps.aimBone(b.upperArmL, mc, 0.62, -0.22, -0.72, 0.85);
      ps.aimBone(b.lowerArmL, mc, 0.52, -0.05, -0.82, 0.80);
      ps.aimBone(b.upperLegL, mc, 0.14, -0.65, -0.68, 0.82);
      ps.aimBone(b.lowerLegL, mc, 0.10, -0.82, -0.56, 0.82);
      ps.aimBone(b.upperLegR, mc, -0.12, -0.45, -0.86, 0.82);
      ps.aimBone(b.lowerLegR, mc, -0.10, -0.72, -0.68, 0.82);
      ps.syncIkFeetToAnkles(b, mc, 0, -0.52, 0.85, 0, -0.52, 0.85, 0, -0.85, -0.52, 0, -0.85, -0.52);
      return;
    }

    if (state === 'climb') {
      // Alternating arm reach & knee step against the wall (+Z = facing wall)
      const reach = Math.sin(input.climbPhase);
      ps.solveTwoBoneIK(
        b.upperArmL, b.lowerArmL, b.wristL, mc,
        0.22, 1.54 + reach * 0.20, 0.30,
        0.46, 1.38 + reach * 0.1, 0.26, 0.94
      );
      ps.solveTwoBoneIK(
        b.upperArmR, b.lowerArmR, b.wristR, mc,
        -0.22, 1.54 - reach * 0.20, 0.30,
        -0.46, 1.38 - reach * 0.1, 0.26, 0.94
      );
      ps.solveTwoBoneIK(
        b.upperLegL, b.lowerLegL, b.lowerLegLEnd, mc,
        0.16, 0.36 - reach * 0.18, 0.22,
        0.24, 0.72 - reach * 0.12, 0.50, 0.90
      );
      ps.solveTwoBoneIK(
        b.upperLegR, b.lowerLegR, b.lowerLegREnd, mc,
        -0.16, 0.36 + reach * 0.18, 0.22,
        -0.24, 0.72 + reach * 0.12, 0.50, 0.90
      );
      ps.syncIkFeetToAnkles(b, mc, 0, 0.65, 0.76, 0, 0.65, 0.76, 0, -0.76, 0.65, 0, -0.76, 0.65);
      return;
    }

    if (state === 'wall_run') {
      // Raise wall-side arm slightly for parkour balance
      const sideSign = input.wallRunSide >= 0 ? -1 : 1; // +1 right wall (-X), -1 left wall (+X)
      const arm = sideSign < 0 ? b.upperArmR : b.upperArmL;
      ps.aimBone(arm, mc, sideSign * 0.76, 0.45, 0.28, 0.78);
      return;
    }

    if (state === 'bow_draw') {
      // modelContainer.rotation.y = -0.42 turns LEFT shoulder (+X) forward toward aim line (root +Z)
      const draw = Math.max(0.15, Math.min(1.0, input.bowChargeRatio));
      ps.rotateBoneInModelSpace(b.torso, mc, 0.04, -0.10, 0, 0.80);
      ps.rotateBoneInModelSpace(b.chest, mc, 0.04, -0.12, 0, 0.85);
      ps.rotateBoneInModelSpace(b.head, mc, 0, 0.42, 0, 0.92);
      // Left arm (bow hand) extended straight down aim line (dist 0.438m < 0.466m)
      ps.solveTwoBoneIK(
        b.upperArmL, b.lowerArmL, b.wristL, mc,
        0.30, 1.48, 0.46,
        0.44, 1.42, 0.22, 0.96
      );
      // Orient WristL so +X thumb points straight UP and +Y fingers point down aim line (+0.41, 0, +0.91)
      ps.orientBoneBasis(b.wristL, mc, 0, 1, 0, 0.41, 0, 0.91, 0.98);
      // Right hand pulls back near jaw/cheek proportional to bowChargeRatio
      ps.solveTwoBoneIK(
        b.upperArmR, b.lowerArmR, b.wristR, mc,
        -0.06, 1.50, 0.16 - draw * 0.12,
        -0.44, 1.50, -0.18, 0.96
      );
      return;
    }

    if (state === 'bow_release') {
      // Crisp bent-elbow follow-through: left arm holds bow steady, right elbow snapped back
      ps.rotateBoneInModelSpace(b.chest, mc, -0.04, -0.10, 0, 0.85);
      ps.rotateBoneInModelSpace(b.head, mc, 0, 0.42, 0, 0.92);
      ps.solveTwoBoneIK(
        b.upperArmL, b.lowerArmL, b.wristL, mc,
        0.30, 1.48, 0.46,
        0.44, 1.42, 0.22, 0.94
      );
      ps.orientBoneBasis(b.wristL, mc, 0, 1, 0, 0.41, 0, 0.91, 0.98);
      ps.solveTwoBoneIK(
        b.upperArmR, b.lowerArmR, b.wristR, mc,
        -0.26, 1.48, -0.10,
        -0.48, 1.48, -0.24, 0.94
      );
      return;
    }

    if (state === 'staff_cast') {
      // Distinct Frost Staff casting stance (high raised right arm projecting frost wave, left sweeping out)
      ps.rotateBoneInModelSpace(b.chest, mc, 0.06, -0.22, 0, 0.72);
      ps.aimBone(b.upperArmR, mc, -0.24, 0.34, 0.90, 0.92);
      ps.aimBone(b.lowerArmR, mc, -0.14, 0.56, 0.80, 0.92);
      // Staff +Y maps to WristR -X: setting +X=(0.06,-0.82,0.56) puts staff upright-forward firmly in right palm!
      ps.orientBoneBasis(b.wristR, mc, 0.06, -0.82, 0.56, -0.14, 0.56, 0.80, 0.96);
      ps.aimBone(b.upperArmL, mc, 0.72, 0.16, 0.65, 0.82);
      ps.aimBone(b.lowerArmL, mc, 0.62, 0.28, 0.72, 0.78);
      return;
    }

    if (state === 'melee_dive') {
      ps.aimBone(b.upperArmR, mc, -0.28, 0.62, 0.72, 0.9);
      ps.aimBone(b.upperArmL, mc, 0.62, 0.18, -0.68, 0.8);
      ps.aimBone(b.upperLegL, mc, 0.12, -0.65, 0.72, 0.8);
      ps.aimBone(b.lowerLegL, mc, 0.08, -0.92, -0.35, 0.8);
      ps.aimBone(b.upperLegR, mc, -0.12, -0.82, -0.52, 0.8);
      ps.syncIkFeetToAnkles(b, mc, 0, -0.4, 0.9, 0, -0.4, 0.9, 0, -0.9, -0.4, 0, -0.9, -0.4);
      return;
    }

    if (this.useRetargetedJump && this.actions.jumpLoop) {
      // Subtle rise vs fall silhouette flare layered cleanly over the retargeted UAL Jump_Loop clip
      if (state === 'rise') {
        ps.rotateBoneInModelSpace(b.chest, mc, -0.10, 0, 0, 0.65);
        ps.aimBone(b.upperArmL, mc, 0.58, 0.22, 0.76, 0.65);
        ps.aimBone(b.upperArmR, mc, -0.62, -0.12, -0.74, 0.65);
      } else if (state === 'fall') {
        ps.rotateBoneInModelSpace(b.chest, mc, 0.12, 0, 0, 0.65);
        ps.aimBone(b.upperArmL, mc, 0.78, 0.52, 0.22, 0.75);
        ps.aimBone(b.upperArmR, mc, -0.78, 0.52, 0.22, 0.75);
      }
    } else {
      // Crisp procedural mid-air states (takeoff / rise / fall / land) so Jump NEVER plays Run!
      if (state === 'takeoff') {
        ps.aimBone(b.upperArmL, mc, 0.55, 0.25, 0.78, 0.85);
        ps.aimBone(b.upperArmR, mc, -0.55, 0.25, 0.78, 0.85);
        ps.aimBone(b.upperLegL, mc, 0.10, -0.52, 0.84, 0.85);
        ps.aimBone(b.lowerLegL, mc, 0.08, -0.95, -0.28, 0.85);
        ps.aimBone(b.upperLegR, mc, -0.10, -0.86, -0.48, 0.85);
        ps.syncIkFeetToAnkles(b, mc, 0, -0.35, 0.94, 0, -0.55, 0.83, 0, -0.94, -0.35, 0, -0.83, -0.55);
      } else if (state === 'rise') {
        ps.aimBone(b.upperArmL, mc, 0.68, 0.18, 0.42, 0.85);
        ps.aimBone(b.upperArmR, mc, -0.68, 0.08, -0.32, 0.85);
        ps.aimBone(b.upperLegL, mc, 0.10, -0.48, 0.86, 0.85);
        ps.aimBone(b.lowerLegL, mc, 0.08, -0.92, -0.36, 0.85);
        ps.aimBone(b.upperLegR, mc, -0.10, -0.82, -0.54, 0.85);
        ps.aimBone(b.lowerLegR, mc, -0.06, -0.78, -0.62, 0.85);
        ps.syncIkFeetToAnkles(b, mc, 0, -0.45, 0.89, 0, -0.6, 0.8, 0, -0.89, -0.45, 0, -0.8, -0.6);
      } else if (state === 'fall') {
        ps.aimBone(b.upperArmL, mc, 0.80, 0.42, 0.18, 0.88);
        ps.aimBone(b.lowerArmL, mc, 0.65, 0.68, 0.25, 0.80);
        ps.aimBone(b.upperArmR, mc, -0.80, 0.42, 0.18, 0.88);
        ps.aimBone(b.lowerArmR, mc, -0.65, 0.68, 0.25, 0.80);
        ps.aimBone(b.upperLegL, mc, 0.14, -0.68, 0.68, 0.82);
        ps.aimBone(b.lowerLegL, mc, 0.10, -0.90, -0.40, 0.82);
        ps.aimBone(b.upperLegR, mc, -0.14, -0.82, 0.45, 0.82);
        ps.aimBone(b.lowerLegR, mc, -0.10, -0.82, -0.54, 0.82);
        ps.syncIkFeetToAnkles(b, mc, 0, -0.35, 0.94, 0, -0.35, 0.94, 0, -0.94, -0.35, 0, -0.94, -0.35);
      }
    }

    if (state === 'land' && (!this.useRetargetedJump || !this.actions.jumpLand)) {
      ps.offsetBodyY(b, this.bodyRestLocalPos, -0.14, 0, this.sceneScale);
      ps.solveTwoBoneIK(b.upperLegL, b.lowerLegL, b.lowerLegLEnd, mc, 0.13, 0.04, 0.12, 0.16, 0.48, 0.48, 0.9);
      ps.solveTwoBoneIK(b.upperLegR, b.lowerLegR, b.lowerLegREnd, mc, -0.13, 0.04, 0.12, -0.16, 0.48, 0.48, 0.9);
      ps.syncIkFeetToAnkles(b, mc, 0, 0, 1, 0, 0, 1, 0, -1, 0, 0, -1, 0);
    }

    if (state === 'slide' && (!this.useRetargetedSlide || !this.actions.slideLoop)) {
      ps.offsetBodyY(b, this.bodyRestLocalPos, -0.22, 0, this.sceneScale);
      ps.aimBone(b.upperLegL, mc, 0.14, -0.25, 0.95, 0.9);
      ps.aimBone(b.lowerLegL, mc, 0.10, -0.35, 0.92, 0.9);
      ps.aimBone(b.upperLegR, mc, -0.14, -0.45, 0.88, 0.9);
      ps.aimBone(b.lowerLegR, mc, -0.10, -0.88, -0.46, 0.9);
      ps.syncIkFeetToAnkles(b, mc, 0, 0.35, 0.94, 0, 0, 1, 0, -0.94, 0.35, 0, -1, 0);
    }
  }

  private updateFallbackPose(state: PlayerAnimState, input: CharacterAnimInput): void {
    const t = input.elapsedTime;
    if (state === 'grapple') {
      this.fbRightArm.rotation.x = -2.4;
      this.fbLeftArm.rotation.x = 0.55;
      this.fbLeftLeg.rotation.x = 0.42;
      this.fbRightLeg.rotation.x = 0.22;
      return;
    }
    if (state === 'climb') {
      const reach = Math.sin(input.climbPhase) * 0.55;
      this.fbLeftArm.rotation.x = -2.2 + reach;
      this.fbRightArm.rotation.x = -2.2 - reach;
      this.fbLeftLeg.rotation.x = -0.35 - reach * 0.6;
      this.fbRightLeg.rotation.x = -0.35 + reach * 0.6;
      return;
    }
    if (state === 'hoverboard') {
      this.fbLeftArm.rotation.z = 0.68;
      this.fbRightArm.rotation.z = -0.68;
      this.fbLeftLeg.rotation.x = 0.24;
      this.fbRightLeg.rotation.x = -0.24;
      return;
    }
    if (state === 'glide') {
      this.fbLeftArm.rotation.x = -2.6;
      this.fbRightArm.rotation.x = -2.6;
      this.fbLeftLeg.rotation.x = 0.3 + Math.sin(t * 3.8) * 0.08;
      this.fbRightLeg.rotation.x = 0.22 - Math.sin(t * 3.8) * 0.08;
      return;
    }
    const swing = input.horizSpeed > 0.2 ? Math.sin(t * 8.5) * 0.65 : 0;
    this.fbLeftLeg.rotation.x = swing;
    this.fbRightLeg.rotation.x = -swing;
    this.fbLeftArm.rotation.x = -swing * 0.8;
    this.fbRightArm.rotation.x = input.isAttacking ? -1.45 : swing * 0.8;
  }
}

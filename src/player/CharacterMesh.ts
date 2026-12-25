import * as THREE from 'three';
import { mergeStaticGeometries } from '../core/GeometryMerge';
import { mergeUntexturedSkinnedMeshes } from '../core/AssetLoader';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { createWindCloak, type CloakUniforms } from '../shaders/cloakShader';

export type GliderTrailStyle = 'wind' | 'golden' | 'solar';
export type WeaponId = 'blade' | 'bow' | 'staff';

/**
 * Builds a sleek crescent-shaped ribbon geometry for the pooled Wind Blade arc slash VFX.
 * Single BufferGeometry with per-vertex alpha/brightness falloff baked into vertex colors.
 */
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
    // Taper outer edge nicely at both tips for a razor crescent silhouette
    const tipFade = Math.sin(t * Math.PI);
    const widthFactor = 0.25 + 0.75 * tipFade;
    const rIn = innerR + (1 - widthFactor) * 0.45;
    const rOut = innerR + (outerR - innerR) * widthFactor;

    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);
    const vIdx = i * 2;

    // Inner vertex
    positions[vIdx * 3] = sinA * rIn;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = cosA * rIn;
    // Subtle inner glow
    const inLum = tipFade * 0.35;
    colors[vIdx * 3] = 0.25 * inLum;
    colors[vIdx * 3 + 1] = 0.9 * inLum;
    colors[vIdx * 3 + 2] = 1.0 * inLum;

    // Outer razor edge vertex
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
 * with GLTFLoader + THREE.AnimationMixer smooth crossfaded skeletal animations,
 * a backpack-mounted wing glider with customizable trails, a glowing Wind Blade sword,
 * and a pooled additive cyan arc slash mesh (zero per-frame allocations).
 */
export class CharacterMesh {
  public readonly root = new THREE.Group();
  public readonly modelContainer = new THREE.Group();
  public readonly fallbackPivot = new THREE.Group();
  public readonly gliderGroup = new THREE.Group();
  public readonly contactShadow: THREE.Mesh;

  private readonly packMount: THREE.Mesh;
  private readonly wingFabricMat: THREE.MeshStandardMaterial;
  private readonly trimMat: THREE.MeshStandardMaterial;
  private readonly sparMat: THREE.MeshStandardMaterial;
  private readonly leftWingPivot = new THREE.Group();
  private readonly rightWingPivot = new THREE.Group();
  private readonly leftTrailMat: THREE.MeshBasicMaterial;
  private readonly rightTrailMat: THREE.MeshBasicMaterial;
  private readonly leftTrail: THREE.Mesh;
  private readonly rightTrail: THREE.Mesh;

  // Flowing GPU-animated Wind-Cloak / Scarf matching Glider Wing color tier (1 draw call)
  private readonly cloakMesh: THREE.Mesh;
  private readonly cloakUniforms: CloakUniforms;
  private cloakFlow = 0.22;
  private cloakPitch = 0.18;
  private cloakSway = 0;

  // Combat & Movement VFX: Wind Blade, Sun Bow, Frost Staff, slash arc, frost wave, Wind Vault/Trick ring, Plunge Slam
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

  // Stylized Rideable Wind-Hoverboard (0 draw calls when unmounted, 2–3 draw calls when riding!)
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
  private slashTimer = 0;
  private slashDuration = 0.2;
  private slashComboStep = 0;
  private slashIsDive = false;
  private bladeVisibleTimer = 0;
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

  private mixer: THREE.AnimationMixer | null = null;
  private actions: {
    idle?: THREE.AnimationAction;
    walk?: THREE.AnimationAction;
    run?: THREE.AnimationAction;
    roll?: THREE.AnimationAction;
    slash?: THREE.AnimationAction;
    punch?: THREE.AnimationAction;
    hit?: THREE.AnimationAction;
  } = {};
  private currentAction: THREE.AnimationAction | null = null;
  public isLoaded = false;

  // Rigged bone refs for graceful soaring arms, trailing leg sway, and Wind Blade attachment
  private upperArmL: THREE.Object3D | null = null;
  private upperArmR: THREE.Object3D | null = null;
  private upperLegL: THREE.Object3D | null = null;
  private upperLegR: THREE.Object3D | null = null;
  private wristR: THREE.Object3D | null = null;
  private gliderBlend = 0;
  private hurtAnimTimer = 0;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpTargetDir = new THREE.Vector3();
  private readonly tmpParentQuat = new THREE.Quaternion();
  private readonly tmpWorldQuat = new THREE.Quaternion();
  private readonly tmpDeltaQuat = new THREE.Quaternion();
  private readonly tmpBoneAxis = new THREE.Vector3(0, 1, 0);

  // Fallback limb refs (used only if GLB fails or while streaming in)
  private readonly fbLeftArm = new THREE.Group();
  private readonly fbRightArm = new THREE.Group();
  private readonly fbLeftLeg = new THREE.Group();
  private readonly fbRightLeg = new THREE.Group();

  constructor(contactShadowTexture: THREE.Texture) {
    this.root.add(this.modelContainer);
    this.buildFallback();
    this.modelContainer.add(this.fallbackPivot);

    // Sleek Backpack-Mounted Wing Glider (hidden while grounded so nothing floats detached)
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x5c3c28, roughness: 0.86, flatShading: true });
    this.sparMat = new THREE.MeshStandardMaterial({ color: 0x8f5f38, roughness: 0.82, flatShading: true });
    this.wingFabricMat = new THREE.MeshStandardMaterial({
      color: 0xf7ecd4,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.7,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    this.trimMat = new THREE.MeshStandardMaterial({
      color: 0xd95a38,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.78,
      side: THREE.DoubleSide,
      flatShading: true,
    });

    this.gliderGroup.position.set(0, 1.30, -0.14);

    // Compact brass/leather wing-pack hinge housing (only visible while gliding/unfolding)
    this.packMount = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.30, 0.12), leatherMat);
    this.gliderGroup.add(this.packMount);

    // Swept-back wing panel shape (right wing; mirrored for left wing)
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0.14);
    wingShape.lineTo(1.52, -0.28);
    wingShape.lineTo(1.24, -0.78);
    wingShape.lineTo(0.68, -0.58);
    wingShape.lineTo(0.28, -0.68);
    wingShape.lineTo(0, -0.24);
    wingShape.closePath();

    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);

    const sparGeom = new THREE.CylinderGeometry(0.024, 0.016, 1.56, 5);
    sparGeom.rotateZ(Math.PI / 2);

    const stripeGeom = new THREE.BoxGeometry(0.95, 0.02, 0.12);

    // Right Wing Pivot
    this.rightWingPivot.position.set(0.12, 0.06, -0.04);
    const rWing = new THREE.Mesh(wingGeom, this.wingFabricMat);
    rWing.castShadow = true;
    const rSpar = new THREE.Mesh(sparGeom, this.sparMat);
    rSpar.position.set(0.75, 0.02, 0.06);
    rSpar.rotation.y = -0.27;
    const rStripe = new THREE.Mesh(stripeGeom, this.trimMat);
    rStripe.position.set(0.66, 0.025, 0.22);
    rStripe.rotation.y = -0.27;
    this.rightWingPivot.add(rWing, rSpar, rStripe);

    // Left Wing Pivot (mirrored horizontally)
    this.leftWingPivot.position.set(-0.12, 0.06, -0.04);
    const lWing = new THREE.Mesh(wingGeom, this.wingFabricMat);
    lWing.scale.x = -1;
    lWing.castShadow = true;
    const lSpar = new THREE.Mesh(sparGeom, this.sparMat);
    lSpar.position.set(-0.75, 0.02, 0.06);
    lSpar.rotation.y = 0.27;
    const lStripe = new THREE.Mesh(stripeGeom, this.trimMat);
    lStripe.position.set(-0.66, 0.025, 0.22);
    lStripe.rotation.y = 0.27;
    this.leftWingPivot.add(lWing, lSpar, lStripe);

    // Translucent wind-ribbon trails streaming off each wingtip
    const trailGeom = new THREE.PlaneGeometry(0.16, 2.2);
    trailGeom.rotateX(Math.PI / 2);
    trailGeom.translate(0, 0, -1.1);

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
    this.leftTrail.position.set(-1.46, 0.0, 0.26);
    this.leftTrail.renderOrder = 3;
    this.leftWingPivot.add(this.leftTrail);

    this.rightTrail = new THREE.Mesh(trailGeom, this.rightTrailMat);
    this.rightTrail.position.set(1.46, 0.0, 0.26);
    this.rightTrail.renderOrder = 3;
    this.rightWingPivot.add(this.rightTrail);

    // Start completely hidden while grounded so nothing floats detached behind the explorer
    this.leftWingPivot.scale.set(0.08, 0.4, 0.45);
    this.rightWingPivot.scale.set(0.08, 0.4, 0.45);
    this.leftWingPivot.rotation.z = -1.25;
    this.rightWingPivot.rotation.z = 1.25;
    this.gliderGroup.add(this.leftWingPivot, this.rightWingPivot);
    this.gliderGroup.visible = false;
    this.root.add(this.gliderGroup);

    // Soft dark contact shadow blob placed directly on the terrain beneath the explorer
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

    // Glowing Wind Blade sword (1 merged draw call, attached to Wrist.R when GLB loads)
    const dummy = new THREE.Object3D();
    const bladeGeom = new THREE.OctahedronGeometry(0.11, 0);
    bladeGeom.scale(0.45, 4.8, 1.0);
    dummy.position.set(0, 0.54, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    const bladeM = dummy.matrix.clone();

    const guardGeom = new THREE.BoxGeometry(0.28, 0.055, 0.075);
    dummy.position.set(0, 0.08, 0);
    dummy.updateMatrix();
    const guardM = dummy.matrix.clone();

    const hiltGeom = new THREE.CylinderGeometry(0.028, 0.024, 0.22, 6);
    dummy.position.set(0, -0.05, 0);
    dummy.updateMatrix();
    const hiltM = dummy.matrix.clone();

    const mergedBlade = mergeStaticGeometries([
      { geometry: bladeGeom, matrix: bladeM },
      { geometry: guardGeom, matrix: guardM },
      { geometry: hiltGeom, matrix: hiltM },
    ]);
    bladeGeom.dispose();
    guardGeom.dispose();
    hiltGeom.dispose();

    this.windBladeMat = new THREE.MeshStandardMaterial({
      color: 0x9cfcff,
      emissive: 0x38e8df,
      emissiveIntensity: 1.55,
      roughness: 0.18,
      metalness: 0.35,
      flatShading: true,
    });
    this.windBladeMesh = new THREE.Mesh(mergedBlade, this.windBladeMat);
    this.windBladeMesh.castShadow = false;
    this.windBladeMesh.receiveShadow = false;
    this.windBladeMesh.visible = false;
    // Attach to fallback right arm until GLB loads
    this.windBladeMesh.position.set(0, -0.45, 0.14);
    this.windBladeMesh.rotation.set(Math.PI * 0.42, 0, 0);
    this.fbRightArm.add(this.windBladeMesh);

    // Stylized Flowing Wind-Cloak / Scarf attached to explorer's shoulders (1 GPU shader draw call)
    const cloak = createWindCloak();
    this.cloakUniforms = cloak.uniforms;
    this.cloakMesh = new THREE.Mesh(cloak.geometry, cloak.material);
    this.cloakMesh.position.set(0, 1.38, -0.14);
    this.cloakMesh.castShadow = false;
    this.cloakMesh.receiveShadow = false;
    this.cloakMesh.frustumCulled = false;
    this.modelContainer.add(this.cloakMesh);

    // Glowing Golden Sun Bow (1 merged draw call when visible, 0 when hidden)
    const bowArcG = new THREE.TorusGeometry(0.46, 0.036, 5, 14, Math.PI * 1.15);
    const bowGripG = new THREE.CylinderGeometry(0.038, 0.038, 0.18, 6);
    const bowStringG = new THREE.CylinderGeometry(0.01, 0.01, 0.86, 4);
    dummy.position.set(0, 0.1, 0);
    dummy.rotation.set(0, 0, -Math.PI * 0.575);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    const bowArcM = dummy.matrix.clone();
    dummy.position.set(0.45, 0.1, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    const bowGripM = dummy.matrix.clone();
    dummy.position.set(-0.08, 0.1, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    const bowStringM = dummy.matrix.clone();
    const mergedBow = mergeStaticGeometries([
      { geometry: bowArcG, matrix: bowArcM },
      { geometry: bowGripG, matrix: bowGripM },
      { geometry: bowStringG, matrix: bowStringM },
    ]);
    bowArcG.dispose();
    bowGripG.dispose();
    bowStringG.dispose();

    this.sunBowMat = new THREE.MeshStandardMaterial({
      color: 0xffe27a,
      emissive: 0xffa629,
      emissiveIntensity: 1.55,
      roughness: 0.22,
      metalness: 0.42,
      flatShading: true,
    });
    this.sunBowMesh = new THREE.Mesh(mergedBow, this.sunBowMat);
    this.sunBowMesh.visible = false;
    this.sunBowMesh.position.set(0, -0.42, 0.18);
    this.sunBowMesh.rotation.set(0, Math.PI * 0.5, 0);
    this.fbRightArm.add(this.sunBowMesh);

    const chargeOrbG = new THREE.OctahedronGeometry(0.11, 0);
    const chargeOrbMat = new THREE.MeshBasicMaterial({
      color: 0xfff1a6,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.bowChargeOrb = new THREE.Mesh(chargeOrbG, chargeOrbMat);
    this.bowChargeOrb.position.set(0.46, 0.1, 0);
    this.bowChargeOrb.visible = false;
    this.sunBowMesh.add(this.bowChargeOrb);

    // Glowing Ice-Blue Frost Staff (1 merged draw call when visible, 0 when hidden)
    const staffShaftG = new THREE.CylinderGeometry(0.032, 0.028, 1.38, 6);
    const staffCrownG = new THREE.TorusGeometry(0.14, 0.025, 5, 10);
    const staffCrystalG = new THREE.OctahedronGeometry(0.14, 0);
    staffCrystalG.scale(0.72, 1.38, 0.72);
    dummy.position.set(0, 0.34, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    const shaftM = dummy.matrix.clone();
    dummy.position.set(0, 1.06, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    const crownM = dummy.matrix.clone();
    dummy.position.set(0, 1.12, 0);
    dummy.updateMatrix();
    const crystalM = dummy.matrix.clone();
    const mergedStaff = mergeStaticGeometries([
      { geometry: staffShaftG, matrix: shaftM },
      { geometry: staffCrownG, matrix: crownM },
      { geometry: staffCrystalG, matrix: crystalM },
    ]);
    staffShaftG.dispose();
    staffCrownG.dispose();
    staffCrystalG.dispose();

    this.frostStaffMat = new THREE.MeshStandardMaterial({
      color: 0xc2f5ff,
      emissive: 0x42c8ff,
      emissiveIntensity: 1.7,
      roughness: 0.16,
      metalness: 0.32,
      flatShading: true,
    });
    this.frostStaffMesh = new THREE.Mesh(mergedStaff, this.frostStaffMat);
    this.frostStaffMesh.visible = false;
    this.frostStaffMesh.position.set(0, -0.45, 0.14);
    this.frostStaffMesh.rotation.set(Math.PI * 0.35, 0, 0);
    this.fbRightArm.add(this.frostStaffMesh);

    // Pooled Ice-Blue Sweeping Frost Wave fan mesh (0 draw calls when inactive)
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

    // Pooled glowing cyan-gold arc slash mesh (1 draw call, hidden when not slashing)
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

    // Pooled swirling cyan Wind Vault ring under boots (0 draw calls when inactive)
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

    // Pooled glowing cyan Plunge Slam downward aura sheath (0 draw calls when inactive)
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

    // Pooled world-space expanding cyan AoE Plunge Slam shockwave ring (0 draw calls when inactive)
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

    // Stylized Rideable Wind-Hoverboard beneath boots (0 draw calls when hidden, 2-3 when mounted)
    const hbDeckG = new THREE.BoxGeometry(0.56, 0.08, 1.48);
    const hbNoseG = new THREE.ConeGeometry(0.32, 0.56, 4);
    hbNoseG.rotateX(Math.PI / 2);
    hbNoseG.rotateZ(Math.PI / 4);
    const hbTailG = new THREE.BoxGeometry(0.42, 0.07, 0.34);
    const hbFinG = new THREE.BoxGeometry(0.32, 0.05, 0.52);

    const bakeHb = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0): THREE.Matrix4 => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    };

    const mergedBoardGeom = mergeStaticGeometries([
      { geometry: hbDeckG, matrix: bakeHb(0, 0, 0) },
      { geometry: hbNoseG, matrix: bakeHb(0, 0.01, 0.92, -0.06, 0, 0) },
      { geometry: hbTailG, matrix: bakeHb(0, 0.03, -0.82, 0.16, 0, 0) },
      { geometry: hbFinG, matrix: bakeHb(-0.36, 0.02, -0.34, 0, 0.28, -0.18) },
      { geometry: hbFinG, matrix: bakeHb(0.36, 0.02, -0.34, 0, -0.28, 0.18) },
    ]);
    hbDeckG.dispose();
    hbNoseG.dispose();
    hbTailG.dispose();
    hbFinG.dispose();

    const hbDeckMat = new THREE.MeshStandardMaterial({
      color: 0xe8f4f5,
      emissive: 0x165e6b,
      emissiveIntensity: 0.32,
      roughness: 0.34,
      metalness: 0.28,
      flatShading: true,
    });
    applyFresnelRim(hbDeckMat, 1.0);
    const hbDeckMesh = new THREE.Mesh(mergedBoardGeom, hbDeckMat);
    hbDeckMesh.castShadow = true;
    hbDeckMesh.receiveShadow = false;

    // Glowing cyan energy core strips + underside hover thruster ring (1 merged draw call)
    const hbStripG = new THREE.BoxGeometry(0.11, 0.095, 1.32);
    const hbRingG = new THREE.TorusGeometry(0.38, 0.04, 5, 18);
    hbRingG.rotateX(Math.PI / 2);
    const hbSideGlowG = new THREE.BoxGeometry(0.06, 0.06, 0.48);
    const mergedGlowGeom = mergeStaticGeometries([
      { geometry: hbStripG, matrix: bakeHb(0, 0.005, 0.06) },
      { geometry: hbRingG, matrix: bakeHb(0, -0.08, -0.05) },
      { geometry: hbSideGlowG, matrix: bakeHb(-0.48, 0.03, -0.36, 0, 0.28, 0) },
      { geometry: hbSideGlowG, matrix: bakeHb(0.48, 0.03, -0.36, 0, -0.28, 0) },
    ]);
    hbStripG.dispose();
    hbRingG.dispose();
    hbSideGlowG.dispose();

    this.hoverGlowMat = new THREE.MeshBasicMaterial({
      color: 0x5efcff,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
    });
    const hbGlowMesh = new THREE.Mesh(mergedGlowGeom, this.hoverGlowMat);

    // Twin glowing additive wing-trails streaming off the rear fin tips (1 merged draw call!)
    const hbTrailHalf = new THREE.PlaneGeometry(0.22, 2.8);
    hbTrailHalf.rotateX(Math.PI / 2);
    hbTrailHalf.translate(0, 0, -1.4);
    const mergedTrailGeom = mergeStaticGeometries([
      { geometry: hbTrailHalf, matrix: bakeHb(-0.46, 0.03, -0.58) },
      { geometry: hbTrailHalf, matrix: bakeHb(0.46, 0.03, -0.58) },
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
    this.fbLeftArm.position.set(-0.27, 1.32, 0);
    const la = new THREE.Mesh(armG, tunicMat);
    la.position.y = -0.24;
    this.fbLeftArm.add(la);
    this.fbRightArm.position.set(0.27, 1.32, 0);
    const ra = new THREE.Mesh(armG, tunicMat);
    ra.position.y = -0.24;
    this.fbRightArm.add(ra);

    const legG = new THREE.CylinderGeometry(0.08, 0.07, 0.65, 6);
    this.fbLeftLeg.position.set(-0.13, 0.72, 0);
    const ll = new THREE.Mesh(legG, bootMat);
    ll.position.y = -0.32;
    this.fbLeftLeg.add(ll);
    this.fbRightLeg.position.set(0.13, 0.72, 0);
    const rl = new THREE.Mesh(legG, bootMat);
    rl.position.y = -0.32;
    this.fbRightLeg.add(rl);

    this.fallbackPivot.add(torso, head, this.fbLeftArm, this.fbRightArm, this.fbLeftLeg, this.fbRightLeg);
  }

  public applyLoadedModel(
    scene: THREE.Object3D,
    animations: THREE.AnimationClip[]
  ): void {
    scene.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(scene);
    const size = new THREE.Vector3();
    bbox.getSize(size);
    const targetHeight = 1.88;
    const scale = size.y > 0.01 ? targetHeight / size.y : 1;
    scene.scale.setScalar(scale);

    scene.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(scene);
    scene.position.y -= scaledBox.min.y;

    const mergedAdventurer = mergeUntexturedSkinnedMeshes(scene, {
      castShadow: true,
      receiveShadow: true,
      frustumCulled: false,
      rimStrength: 0.85,
    });

    scene.traverse((obj) => {
      if (!mergedAdventurer && (obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;

        const applyMattePbr = (m: THREE.Material): void => {
          if (m instanceof THREE.MeshStandardMaterial) {
            m.roughness = 0.78;
            m.metalness = 0.05;
            m.envMapIntensity = 0.45;
            applyFresnelRim(m, 0.85);
            m.needsUpdate = true;
          }
        };

        if (Array.isArray(mesh.material)) {
          for (let i = 0; i < mesh.material.length; i++) {
            applyMattePbr(mesh.material[i]);
          }
        } else if (mesh.material) {
          applyMattePbr(mesh.material);
        }
      }
      if (obj.name === 'UpperArm.L') this.upperArmL = obj;
      else if (obj.name === 'UpperArm.R') this.upperArmR = obj;
      else if (obj.name === 'UpperLeg.L') this.upperLegL = obj;
      else if (obj.name === 'UpperLeg.R') this.upperLegR = obj;
      else if (obj.name === 'Wrist.R') this.wristR = obj;
    });

    this.fallbackPivot.visible = false;
    this.modelContainer.add(scene);

    // Re-parent all 3 elemental weapons cleanly into the adventurer's right hand bone
    if (this.wristR) {
      const invScale = scale > 0.01 ? 1 / scale : 1;
      this.windBladeMesh.scale.setScalar(invScale);
      this.windBladeMesh.position.set(0, 0.08 * invScale, 0.04 * invScale);
      this.windBladeMesh.rotation.set(Math.PI * 0.45, 0, -0.15);
      this.wristR.add(this.windBladeMesh);

      this.sunBowMesh.scale.setScalar(invScale);
      this.sunBowMesh.position.set(0, 0.08 * invScale, 0.08 * invScale);
      this.sunBowMesh.rotation.set(0, Math.PI * 0.5, 0);
      this.wristR.add(this.sunBowMesh);

      this.frostStaffMesh.scale.setScalar(invScale);
      this.frostStaffMesh.position.set(0, 0.06 * invScale, 0.04 * invScale);
      this.frostStaffMesh.rotation.set(Math.PI * 0.35, 0, -0.1);
      this.wristR.add(this.frostStaffMesh);
    }

    this.mixer = new THREE.AnimationMixer(scene);
    const findClip = (...candidates: string[]): THREE.AnimationClip | undefined => {
      for (const name of candidates) {
        const exact = animations.find((c) => c.name === name);
        if (exact) return exact;
      }
      for (const name of candidates) {
        const partial = animations.find((c) => c.name.toLowerCase().includes(name.toLowerCase()));
        if (partial) return partial;
      }
      return undefined;
    };

    const idleClip = findClip('CharacterArmature|Idle', 'Idle_Neutral', 'Idle');
    const walkClip = findClip('CharacterArmature|Walk', 'Walk');
    const runClip = findClip('CharacterArmature|Run', 'Run');
    const rollClip = findClip('CharacterArmature|Roll', 'Roll');
    const slashClip = findClip('CharacterArmature|Sword_Slash', 'Sword_Slash');
    const punchClip = findClip('CharacterArmature|Punch_Right', 'Punch_Right');
    const hitClip = findClip('CharacterArmature|HitRecieve', 'HitRecieve');

    if (idleClip) this.actions.idle = this.mixer.clipAction(idleClip);
    if (walkClip) this.actions.walk = this.mixer.clipAction(walkClip);
    if (runClip) this.actions.run = this.mixer.clipAction(runClip);
    if (rollClip) {
      this.actions.roll = this.mixer.clipAction(rollClip);
      this.actions.roll.setLoop(THREE.LoopRepeat, Infinity);
    }
    if (slashClip) {
      this.actions.slash = this.mixer.clipAction(slashClip);
      this.actions.slash.setLoop(THREE.LoopOnce, 1);
      this.actions.slash.clampWhenFinished = true;
    }
    if (punchClip) {
      this.actions.punch = this.mixer.clipAction(punchClip);
      this.actions.punch.setLoop(THREE.LoopOnce, 1);
      this.actions.punch.clampWhenFinished = true;
    }
    if (hitClip) {
      this.actions.hit = this.mixer.clipAction(hitClip);
      this.actions.hit.setLoop(THREE.LoopOnce, 1);
      this.actions.hit.clampWhenFinished = true;
    }

    if (this.actions.idle) {
      this.currentAction = this.actions.idle;
      this.currentAction.play();
    }

    this.isLoaded = true;
  }

  /**
   * Switches the active 3D handheld weapon model and displays it briefly for clear swap feedback.
   */
  public setActiveWeapon(weapon: WeaponId, showBriefly = true): void {
    this.activeWeapon = weapon;
    if (showBriefly) {
      this.bladeVisibleTimer = 3.2;
    }
    this.syncWeaponVisibility();
  }

  private syncWeaponVisibility(): void {
    const show = this.bladeVisibleTimer > 0;
    this.windBladeMesh.visible = show && this.activeWeapon === 'blade';
    this.sunBowMesh.visible = show && this.activeWeapon === 'bow';
    this.frostStaffMesh.visible = show && this.activeWeapon === 'staff';
    if (!this.sunBowMesh.visible) {
      this.bowChargeOrb.visible = false;
    }
  }

  /**
   * Displays glowing golden charge orb on the Sun Bow while holding Attack.
   */
  public setBowChargeProgress(ratio: number): void {
    if (ratio > 0.02 && this.activeWeapon === 'bow') {
      this.bladeVisibleTimer = Math.max(this.bladeVisibleTimer, 2.5);
      this.syncWeaponVisibility();
      this.bowChargeOrb.visible = true;
      const s = 0.55 + ratio * 1.35;
      this.bowChargeOrb.scale.setScalar(s);
    } else {
      this.bowChargeOrb.visible = false;
    }
  }

  /**
   * Plays snappy Sun Bow release pose & keeps the golden bow drawn briefly.
   */
  public triggerBowShot(charged: boolean): void {
    this.activeWeapon = 'bow';
    this.bladeVisibleTimer = 3.2;
    this.bowChargeOrb.visible = false;
    this.syncWeaponVisibility();
    if (this.isLoaded && this.mixer && this.actions.punch) {
      if (this.currentAction && this.currentAction !== this.actions.punch) {
        this.currentAction.fadeOut(0.05);
      }
      this.actions.punch
        .reset()
        .setEffectiveWeight(1)
        .setEffectiveTimeScale(charged ? 1.5 : 2.1)
        .fadeIn(0.04)
        .play();
      this.currentAction = this.actions.punch;
    }
  }

  /**
   * Fires the sweeping ice-blue Frost Staff wave VFX and cast animation.
   */
  public triggerFrostWaveEffect(): void {
    this.activeWeapon = 'staff';
    this.bladeVisibleTimer = 3.2;
    this.syncWeaponVisibility();
    this.frostWaveTimer = 0.38;
    this.frostWaveMesh.visible = true;
    this.frostWaveMesh.scale.set(1.0, 1.0, 1.0);
    this.frostWaveMat.opacity = 0.92;
    if (this.isLoaded && this.mixer && this.actions.slash) {
      if (this.currentAction && this.currentAction !== this.actions.slash) {
        this.currentAction.fadeOut(0.06);
      }
      this.actions.slash.reset().setEffectiveWeight(1).setEffectiveTimeScale(1.65).fadeIn(0.05).play();
      this.currentAction = this.actions.slash;
    }
  }

  /**
   * Upgrades Wind Blade, Sun Bow, and Frost Staff emissive glow per Elowen's Forge Blade tier.
   */
  public setBladeUpgradeTier(tier: number): void {
    this.bladeUpgradeTier = Math.max(0, Math.min(3, tier));
    this.sunBowMat.emissiveIntensity = 1.55 + this.bladeUpgradeTier * 0.34;
    this.frostStaffMat.emissiveIntensity = 1.65 + this.bladeUpgradeTier * 0.34;
    if (this.bladeUpgradeTier === 0) {
      this.windBladeMat.color.setHex(0x9cfcff);
      this.windBladeMat.emissive.setHex(0x38e8df);
      this.windBladeMat.emissiveIntensity = 1.55;
    } else if (this.bladeUpgradeTier === 1) {
      this.windBladeMat.color.setHex(0xa8ffea);
      this.windBladeMat.emissive.setHex(0x4cf8c8);
      this.windBladeMat.emissiveIntensity = 1.85;
    } else if (this.bladeUpgradeTier === 2) {
      this.windBladeMat.color.setHex(0xdcff94);
      this.windBladeMat.emissive.setHex(0xa6f25c);
      this.windBladeMat.emissiveIntensity = 2.15;
    } else {
      this.windBladeMat.color.setHex(0xfff099);
      this.windBladeMat.emissive.setHex(0xffc940);
      this.windBladeMat.emissiveIntensity = 2.55;
    }
  }

  /**
   * Fires the pooled Wind Blade cyan-gold arc slash VFX and triggers the corresponding sword animation.
   */
  public triggerSlashEffect(comboStep: number, isDive = false): void {
    this.slashComboStep = comboStep;
    this.slashIsDive = isDive;
    this.slashDuration = isDive ? 0.28 : comboStep === 2 ? 0.26 : 0.2;
    this.slashTimer = this.slashDuration;
    this.bladeVisibleTimer = 3.2;
    this.syncWeaponVisibility();
    this.slashPivot.visible = true;

    if (this.bladeUpgradeTier === 3) {
      this.slashMat.color.copy(this.slashColorTier3);
    } else if (this.bladeUpgradeTier === 2) {
      this.slashMat.color.copy(this.slashColorTier2);
    } else if (this.bladeUpgradeTier === 1) {
      this.slashMat.color.copy(this.slashColorTier1);
    } else {
      this.slashMat.color.copy(comboStep === 2 || isDive ? this.slashColorFinisher : this.slashColorCyan);
    }

    // Kick skeletal Sword_Slash clip immediately for responsive combat feedback
    if (this.isLoaded && this.mixer) {
      const clip = comboStep === 1 && this.actions.punch ? this.actions.punch : this.actions.slash;
      if (clip) {
        if (this.currentAction && this.currentAction !== clip) {
          this.currentAction.fadeOut(0.06);
        }
        clip.reset().setEffectiveWeight(1).setEffectiveTimeScale(comboStep === 2 ? 1.55 : 1.85).fadeIn(0.05).play();
        this.currentAction = clip;
      }
    }
  }

  public triggerHurtAnim(): void {
    this.hurtAnimTimer = 0.24;
    if (this.isLoaded && this.mixer && this.actions.hit) {
      if (this.currentAction && this.currentAction !== this.actions.hit) {
        this.currentAction.fadeOut(0.06);
      }
      this.actions.hit.reset().setEffectiveWeight(1).setEffectiveTimeScale(1.4).fadeIn(0.05).play();
      this.currentAction = this.actions.hit;
    }
  }

  private aimBoneInRootSpace(
    bone: THREE.Object3D,
    rx: number,
    ry: number,
    rz: number,
    weight: number
  ): void {
    const parent = bone.parent;
    if (!parent) return;

    this.root.updateMatrixWorld(true);
    parent.getWorldQuaternion(this.tmpParentQuat);
    bone.getWorldQuaternion(this.tmpWorldQuat);

    this.tmpDir.copy(this.tmpBoneAxis).applyQuaternion(this.tmpWorldQuat).normalize();
    this.tmpTargetDir.set(rx, ry, rz).normalize();
    this.root.getWorldQuaternion(this.tmpDeltaQuat);
    this.tmpTargetDir.applyQuaternion(this.tmpDeltaQuat).normalize();

    this.tmpDeltaQuat.setFromUnitVectors(this.tmpDir, this.tmpTargetDir);
    this.tmpWorldQuat.premultiply(this.tmpDeltaQuat);

    this.tmpParentQuat.invert();
    this.tmpWorldQuat.premultiply(this.tmpParentQuat);
    bone.quaternion.slerp(this.tmpWorldQuat, weight);
  }

  private transitionTo(state: 'idle' | 'walk' | 'run' | 'roll', fadeDuration = 0.22): void {
    const next = this.actions[state] ?? this.actions.idle;
    if (!next || next === this.currentAction) return;
    next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).fadeIn(fadeDuration).play();
    if (this.currentAction) {
      this.currentAction.fadeOut(fadeDuration);
    }
    this.currentAction = next;
  }

  /**
   * Selects the active wingtip ribbon trail style (default Wind Cyan, Elowen's Golden, or Sunstone Solar Flare).
   */
  public setTrailStyle(style: GliderTrailStyle): void {
    this.trailStyle = style;
    const hex = style === 'solar' ? 0xff8a30 : style === 'golden' ? 0xffd15c : 0x6ef7ec;
    this.leftTrailMat.color.setHex(hex);
    this.rightTrailMat.color.setHex(hex);
  }

  /**
   * Legacy helper preserved for Warden Elowen's reward callback.
   */
  public setGoldenTrail(enabled: boolean): void {
    if (this.trailStyle === 'solar') return;
    this.setTrailStyle(enabled ? 'golden' : 'wind');
  }

  /**
   * Applies visible upgraded Glider Wing colors from the Forge:
   * Tier 0 Classic -> Tier 1 Emerald -> Tier 2 Solar Gold -> Tier 3 Storm Violet.
   */
  public setGliderWingTier(tier: number): void {
    this.wingUpgradeTier = Math.max(0, Math.min(3, tier));
    this.applyWingAppearance();
  }

  /**
   * Unlocks Frostpeak Summit's crystalline Frost-Wing Glider visual accent.
   */
  public setFrostWingAccent(enabled: boolean): void {
    this.frostWingEnabled = enabled;
    this.applyWingAppearance();
  }

  /**
   * Equips the legendary Storm-Crown Glider earned by defeating the Ancient Storm Guardian.
   */
  public setStormCrownGlider(enabled: boolean): void {
    this.stormCrownEnabled = enabled;
    this.applyWingAppearance();
  }

  private applyWingAppearance(): void {
    if (this.stormCrownEnabled) {
      // Legendary Storm-Crown Glider: royal tempest indigo fabric + radiant crown-gold filigree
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
      // Emerald Gale Wings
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
      // Solar Gold Wings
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
      // Storm Violet Wings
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
      // Base Classic Parchment & Crimson-Terracotta Explorer Cloak
      this.wingFabricMat.color.setHex(0xf7ecd4);
      this.wingFabricMat.emissive.setHex(0x000000);
      this.wingFabricMat.emissiveIntensity = 0;
      this.trimMat.color.setHex(0xd95a38);
      this.trimMat.emissive.setHex(0x000000);
      this.trimMat.emissiveIntensity = 0;
      this.sparMat.color.setHex(0x8f5f38);

      this.cloakUniforms.uPrimaryColor.value.setHex(0xd95a38);
      this.cloakUniforms.uTrimColor.value.setHex(0xf7ecd4);
      this.cloakUniforms.uEmissiveColor.value.setHex(0x000000);
      this.cloakUniforms.uEmissiveIntensity.value = 0;
    }
  }

  /**
   * Fires the swirling cyan Wind Vault boot ring effect on mid-air Double Jump or Wall-Jump.
   */
  public triggerWindVaultEffect(): void {
    this.windVaultMat.color.setHex(0x62faff);
    this.windVaultTimer = 0.38;
    this.windVaultRing.visible = true;
    this.windVaultRing.scale.set(0.55, 1, 0.55);
    this.windVaultRing.position.y = 0.14;
    this.windVaultMat.opacity = 0.92;
  }

  /**
   * Fires a radiant golden spark ring on clean 360° Hoverboard Air Spin landing!
   */
  public triggerTrickLandRing(): void {
    this.windVaultMat.color.setHex(0xffe066);
    this.windVaultTimer = 0.44;
    this.windVaultRing.visible = true;
    this.windVaultRing.scale.set(0.75, 1, 0.75);
    this.windVaultRing.position.y = 0.16;
    this.windVaultMat.opacity = 0.98;
  }

  /**
   * Fires the world-space expanding glowing cyan AoE shockwave ring on Plunge Slam impact.
   */
  public triggerPlungeShockwave(worldPos: THREE.Vector3): void {
    this.plungeShockwaveTimer = 0.42;
    this.plungeShockwave.position.set(worldPos.x, worldPos.y + 0.16, worldPos.z);
    this.plungeShockwave.scale.set(0.85, 1, 0.85);
    this.plungeShockwaveMat.opacity = 0.95;
    this.plungeShockwave.visible = true;
  }

  public updateAnimation(
    horizSpeed: number,
    isGrounded: boolean,
    isGliding: boolean,
    isDashing: boolean,
    turnBank: number,
    dt: number,
    animPhase: number,
    elapsedTime: number,
    isAttacking = false,
    isHurtIframe = false,
    isDiveAttacking = false,
    isSliding = false,
    isClimbing = false,
    isMantling = false,
    climbPhase = 0,
    isMounted = false,
    isHoverBoosting = false,
    boardPitch = 0,
    isGrappling = false,
    wallRunSide = 0,
    airSpinProgress = 0,
    isBridgeGrinding = false
  ): void {
    // Animate GPU Wind-Cloak / Scarf wave shader dynamically based on speed, gliding, grappling, boost & grinding
    const targetFlow = isGrappling || isBridgeGrinding || isHoverBoosting
      ? 1.78
      : isGliding || wallRunSide !== 0 || isDashing || isSliding
        ? 1.32
        : isMounted
          ? 0.6 + Math.min(1.0, horizSpeed / 15.0) * 0.85
          : 0.18 + Math.min(1.0, horizSpeed / 9.5) * 0.82;

    const targetPitch = isGrappling
      ? 1.24
      : isDiveAttacking
        ? 1.38
        : isGliding
          ? 1.05
          : isBridgeGrinding || isHoverBoosting
            ? 1.12
            : isMounted
              ? 0.28 + Math.min(1.0, horizSpeed / 16.0) * 0.68
              : wallRunSide !== 0
                ? 0.92
                : 0.12 + Math.min(1.0, horizSpeed / 10.0) * 0.68;

    const targetSway = wallRunSide !== 0 ? -wallRunSide * 0.45 : turnBank * 1.45;
    const cloakDamp = 1 - Math.exp(-9.5 * dt);
    this.cloakFlow += (targetFlow - this.cloakFlow) * cloakDamp;
    this.cloakPitch += (targetPitch - this.cloakPitch) * cloakDamp;
    this.cloakSway += (targetSway - this.cloakSway) * cloakDamp;
    this.cloakUniforms.uTime.value = elapsedTime;
    this.cloakUniforms.uFlow.value = this.cloakFlow;
    this.cloakUniforms.uTrailPitch.value = this.cloakPitch;
    this.cloakUniforms.uTurnSway.value = this.cloakSway;

    // Animate pooled Wind Vault / Golden Trick Landing ring
    if (this.windVaultTimer > 0) {
      this.windVaultTimer = Math.max(0, this.windVaultTimer - dt);
      const p = 1 - this.windVaultTimer / 0.42;
      const clampedP = Math.max(0, Math.min(1, p));
      const scale = 0.55 + clampedP * 1.85;
      this.windVaultRing.scale.set(scale, 1, scale);
      this.windVaultRing.rotation.y += dt * 11.5;
      this.windVaultRing.position.y = 0.14 - clampedP * 0.18;
      this.windVaultMat.opacity = (1 - clampedP) * (1 - clampedP) * 0.95;
      if (this.windVaultTimer <= 0) {
        this.windVaultRing.visible = false;
      }
    }

    // Animate pooled Ice-Blue Sweeping Frost Wave fan
    if (this.frostWaveTimer > 0) {
      this.frostWaveTimer = Math.max(0, this.frostWaveTimer - dt);
      const p = 1 - this.frostWaveTimer / 0.38;
      const easeOut = 1 - (1 - p) * (1 - p);
      const radius = 1.0 + easeOut * 6.4;
      this.frostWaveMesh.scale.set(radius, 1, radius);
      this.frostWaveMat.opacity = (1 - p) * (1 - p * 0.4) * 0.88;
      if (this.frostWaveTimer <= 0) {
        this.frostWaveMesh.visible = false;
      }
    }

    // Animate Wind-Hoverboard summon scale, glow pulse, 360° air spin, Sky-Bridge grind & twin boost wing-trails
    const targetHover = isMounted ? 1 : 0;
    this.hoverBlend = THREE.MathUtils.lerp(this.hoverBlend, targetHover, 1 - Math.exp(-15 * dt));
    const hbVis = this.hoverBlend > 0.02;
    this.hoverboardGroup.visible = hbVis;
    const spinEase =
      airSpinProgress > 0
        ? airSpinProgress < 0.5
          ? 2 * airSpinProgress * airSpinProgress
          : 1 - Math.pow(-2 * airSpinProgress + 2, 2) * 0.5
        : 0;
    const spinAngle = spinEase * Math.PI * 2;
    const highEnergyHover = isHoverBoosting || isBridgeGrinding;

    if (hbVis) {
      const s = 0.4 + this.hoverBlend * 0.6;
      const bob = Math.sin(elapsedTime * (isBridgeGrinding ? 11.5 : 5.6)) * (isBridgeGrinding ? 0.025 : 0.045);
      this.hoverboardGroup.scale.set(s, s, s);
      this.hoverboardGroup.position.y = 0.06 + bob;
      this.hoverboardGroup.rotation.y = spinAngle;
      this.hoverboardGroup.rotation.x = THREE.MathUtils.lerp(
        this.hoverboardGroup.rotation.x,
        boardPitch + (highEnergyHover ? -0.1 : 0),
        1 - Math.exp(-10 * dt)
      );
      this.hoverGlowMat.color.setHex(
        isBridgeGrinding ? 0xffe97a : isHoverBoosting ? 0xb8ffff : 0x5efcff
      );
      this.hoverGlowMat.opacity = highEnergyHover
        ? 0.98
        : 0.78 + Math.sin(elapsedTime * 7.5) * 0.14;

      const speedRatio = Math.min(1, horizSpeed / 15.0);
      const trailAlpha = highEnergyHover
        ? 0.92 * (0.85 + 0.15 * Math.sin(elapsedTime * 24))
        : speedRatio > 0.25
          ? (speedRatio - 0.25) * 0.52
          : 0;
      this.hoverTrails.visible = trailAlpha > 0.02;
      if (this.hoverTrails.visible) {
        this.hoverTrailMat.opacity = trailAlpha * this.hoverBlend;
        this.hoverTrailMat.color.setHex(
          isBridgeGrinding ? 0xffe478 : isHoverBoosting ? 0xa6ffff : 0x58f4ee
        );
        const lenScale = highEnergyHover ? 1.72 : 0.65 + speedRatio * 0.55;
        this.hoverTrails.scale.set(highEnergyHover ? 1.42 : 1.0, 1, lenScale);
      }
    }

    // Animate pooled glowing cyan Plunge Slam downward aura sheath
    if (isDiveAttacking) {
      this.plungeAura.visible = true;
      this.plungeAura.rotation.y = elapsedTime * 14.0;
      const pulse = 0.92 + Math.sin(elapsedTime * 28.0) * 0.1;
      this.plungeAura.scale.set(pulse, 1.05, pulse);
      this.plungeAuraMat.opacity = 0.62;
    } else if (this.plungeAura.visible) {
      this.plungeAura.visible = false;
    }

    // Animate pooled expanding cyan Plunge Slam AoE shockwave ring
    if (this.plungeShockwaveTimer > 0) {
      this.plungeShockwaveTimer = Math.max(0, this.plungeShockwaveTimer - dt);
      const p = 1 - this.plungeShockwaveTimer / 0.42;
      const easeOut = 1 - (1 - p) * (1 - p);
      const r = 0.85 + easeOut * 4.95;
      this.plungeShockwave.scale.set(r, 1, r);
      this.plungeShockwave.rotation.y += dt * 5.2;
      this.plungeShockwaveMat.opacity = (1 - p) * 0.92;
      if (this.plungeShockwaveTimer <= 0) {
        this.plungeShockwave.visible = false;
      }
    }

    // Update held weapon visibility & pooled Wind Blade arc slash VFX (zero allocations)
    if (this.bladeVisibleTimer > 0) {
      this.bladeVisibleTimer -= dt;
      if (this.bladeVisibleTimer <= 0 && !isAttacking && !isDiveAttacking) {
        this.bladeVisibleTimer = 0;
        this.syncWeaponVisibility();
      }
    }
    if (this.slashTimer > 0) {
      this.slashTimer = Math.max(0, this.slashTimer - dt);
      const p = 1 - this.slashTimer / Math.max(0.001, this.slashDuration);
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
      this.slashPivot.visible = this.slashTimer > 0;
    } else if (this.slashPivot.visible) {
      this.slashPivot.visible = false;
    }

    if (this.hurtAnimTimer > 0) {
      this.hurtAnimTimer = Math.max(0, this.hurtAnimTimer - dt);
    }

    // Crisp i-frame visual blink during post-damage invulnerability (0.8s)
    this.modelContainer.visible = !isHurtIframe || Math.floor(elapsedTime * 18) % 2 === 0;

    const targetGlide = isGliding ? 1 : 0;
    this.gliderBlend = THREE.MathUtils.lerp(this.gliderBlend, targetGlide, 1 - Math.exp(-11 * dt));

    const b = this.gliderBlend;
    const gliderVis = b > 0.03;
    this.gliderGroup.visible = gliderVis;

    if (gliderVis) {
      const flutter = isGliding ? Math.sin(elapsedTime * 5.2) * 0.04 : 0;
      const mountScale = Math.min(1, b * 2.2);
      this.packMount.scale.setScalar(mountScale);
      this.leftWingPivot.scale.set(0.08 + b * 0.92, 0.4 + b * 0.6, 0.45 + b * 0.55);
      this.rightWingPivot.scale.set(0.08 + b * 0.92, 0.4 + b * 0.6, 0.45 + b * 0.55);
      this.leftWingPivot.rotation.z = THREE.MathUtils.lerp(-1.25, 0.08 + flutter, b);
      this.rightWingPivot.rotation.z = THREE.MathUtils.lerp(1.25, -0.08 - flutter, b);
      this.leftWingPivot.visible = true;
      this.rightWingPivot.visible = true;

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

    // Smooth lean-into-turns & dynamic Wall-Run lean away from the wall!
    const bankAngle = wallRunSide !== 0
      ? -wallRunSide * 0.36
      : isMounted
        ? turnBank * 1.25
        : isGliding
          ? turnBank * 1.15
          : isClimbing || isMantling || isGrappling
            ? 0
            : turnBank;
    this.root.rotation.z = THREE.MathUtils.lerp(this.root.rotation.z, bankAngle, 1 - Math.exp(-12 * dt));
    this.gliderGroup.rotation.x = THREE.MathUtils.lerp(
      this.gliderGroup.rotation.x,
      isGliding ? 0.2 + Math.sin(elapsedTime * 2.8) * 0.03 : 0,
      1 - Math.exp(-8 * dt)
    );

    // Lift explorer onto hoverboard deck with cool sideways surfer stance + 360° air spin; crouch during Slope Slide
    const targetModelY = isMounted
      ? 0.1 + Math.sin(elapsedTime * 5.6) * 0.045
      : isSliding
        ? -0.26
        : 0;
    this.modelContainer.position.y = THREE.MathUtils.lerp(
      this.modelContainer.position.y,
      targetModelY,
      1 - Math.exp(-14 * dt)
    );
    const baseSurferYaw = isMounted && !isAttacking ? 0.46 : 0;
    if (airSpinProgress > 0 && isMounted) {
      this.modelContainer.rotation.y = baseSurferYaw + spinAngle;
    } else {
      this.modelContainer.rotation.y = THREE.MathUtils.lerp(
        this.modelContainer.rotation.y,
        baseSurferYaw,
        1 - Math.exp(-12 * dt)
      );
    }

    if (this.isLoaded && this.mixer) {
      if (this.hurtAnimTimer > 0) {
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, -0.14, 1 - Math.exp(-16 * dt));
      } else if (isGrappling) {
        this.transitionTo('idle', 0.1);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.44, 1 - Math.exp(-15 * dt));
      } else if (wallRunSide !== 0) {
        this.transitionTo('run', 0.1);
        if (this.actions.run) this.actions.run.setEffectiveTimeScale(1.42);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.18, 1 - Math.exp(-14 * dt));
      } else if (isMantling) {
        this.transitionTo('run', 0.1);
        if (this.actions.run) this.actions.run.setEffectiveTimeScale(1.3);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.36, 1 - Math.exp(-16 * dt));
      } else if (isClimbing) {
        this.transitionTo('idle', 0.14);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.14, 1 - Math.exp(-12 * dt));
      } else if (isMounted) {
        this.transitionTo('idle', 0.14);
        const riderTilt = highEnergyHover ? 0.25 : horizSpeed > 3 ? 0.14 : 0.04;
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, riderTilt, 1 - Math.exp(-12 * dt));
      } else if (isSliding) {
        this.transitionTo('idle', 0.12);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, -0.34, 1 - Math.exp(-14 * dt));
      } else if (isDashing && this.actions.roll) {
        this.transitionTo('roll', 0.08);
        this.actions.roll.setEffectiveTimeScale(1.75);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.22, 1 - Math.exp(-14 * dt));
      } else if (isDiveAttacking) {
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.56, 1 - Math.exp(-14 * dt));
      } else if (isAttacking) {
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.14, 1 - Math.exp(-16 * dt));
      } else if (isGliding) {
        this.transitionTo('idle', 0.2);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.34, 1 - Math.exp(-8 * dt));
      } else if (!isGrounded) {
        this.transitionTo('run', 0.18);
        if (this.actions.run) this.actions.run.setEffectiveTimeScale(0.45);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.1, 1 - Math.exp(-8 * dt));
      } else if (horizSpeed > 6.2) {
        this.transitionTo('run', 0.2);
        if (this.actions.run) {
          this.actions.run.setEffectiveTimeScale(Math.max(0.85, Math.min(1.4, horizSpeed / 8.5)));
        }
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.08, 1 - Math.exp(-10 * dt));
      } else if (horizSpeed > 0.35) {
        this.transitionTo('walk', 0.2);
        if (this.actions.walk) {
          this.actions.walk.setEffectiveTimeScale(Math.max(0.75, Math.min(1.35, horizSpeed / 4.8)));
        }
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0, 1 - Math.exp(-10 * dt));
      } else {
        this.transitionTo('idle', 0.24);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0, 1 - Math.exp(-10 * dt));
      }

      this.mixer.update(dt);

      // Procedural grapple / climbing / hoverboard balance / soaring pose over the skeletal rig
      if (isGrappling) {
        if (this.upperArmR) {
          this.aimBoneInRootSpace(this.upperArmR, 0.15, 0.55, 0.85, 0.92);
        }
        if (this.upperArmL) {
          this.aimBoneInRootSpace(this.upperArmL, -0.58, -0.25, -0.62, 0.75);
        }
        if (this.upperLegL) {
          this.aimBoneInRootSpace(this.upperLegL, -0.1, -0.78, -0.52, 0.72);
        }
        if (this.upperLegR) {
          this.aimBoneInRootSpace(this.upperLegR, 0.1, -0.68, -0.35, 0.65);
        }
      } else if (isClimbing) {
        const reach = Math.sin(climbPhase);
        if (this.upperArmL) {
          this.aimBoneInRootSpace(this.upperArmL, -0.32, 0.72 + reach * 0.28, 0.58, 0.85);
        }
        if (this.upperArmR) {
          this.aimBoneInRootSpace(this.upperArmR, 0.32, 0.72 - reach * 0.28, 0.58, 0.85);
        }
        if (this.upperLegL) {
          this.aimBoneInRootSpace(this.upperLegL, -0.14, -0.58 - reach * 0.25, 0.45, 0.72);
        }
        if (this.upperLegR) {
          this.aimBoneInRootSpace(this.upperLegR, 0.14, -0.58 + reach * 0.25, 0.45, 0.72);
        }
      } else if (this.hoverBlend > 0.08 && !isAttacking) {
        // Athletic hover-surf balance arms
        const hw = this.hoverBlend * 0.72;
        const armSway = Math.sin(elapsedTime * 4.2) * 0.08;
        if (this.upperArmL) {
          this.aimBoneInRootSpace(this.upperArmL, -0.74, -0.22 + armSway, -0.25, hw);
        }
        if (this.upperArmR) {
          this.aimBoneInRootSpace(this.upperArmR, 0.74, -0.22 - armSway, 0.2, hw);
        }
      } else if (this.gliderBlend > 0.02) {
        // Graceful soaring pose for backpack wings: arms swept slightly outward & back, legs trailing
        const w = this.gliderBlend;
        if (this.upperArmL) {
          this.aimBoneInRootSpace(this.upperArmL, -0.78, -0.32, -0.52, w * 0.85);
        }
        if (this.upperArmR) {
          this.aimBoneInRootSpace(this.upperArmR, 0.78, -0.32, -0.52, w * 0.85);
        }
        const sway = Math.sin(elapsedTime * 3.8) * 0.09;
        if (this.upperLegL) {
          this.aimBoneInRootSpace(this.upperLegL, -0.06, -0.88, -0.45 + sway, w * 0.78);
        }
        if (this.upperLegR) {
          this.aimBoneInRootSpace(this.upperLegR, 0.06, -0.88, -0.38 - sway, w * 0.78);
        }
      }
      return;
    }

    if (isGrappling) {
      this.fbRightArm.rotation.x = -2.4;
      this.fbLeftArm.rotation.x = 0.55;
      this.fbLeftLeg.rotation.x = 0.42;
      this.fbRightLeg.rotation.x = 0.22;
      return;
    }
    if (isClimbing) {
      const reach = Math.sin(climbPhase) * 0.55;
      this.fbLeftArm.rotation.x = -2.2 + reach;
      this.fbRightArm.rotation.x = -2.2 - reach;
      this.fbLeftLeg.rotation.x = -0.35 - reach * 0.6;
      this.fbRightLeg.rotation.x = -0.35 + reach * 0.6;
      return;
    }
    if (isMounted) {
      this.fbLeftArm.rotation.z = -0.68;
      this.fbRightArm.rotation.z = 0.68;
      this.fbLeftLeg.rotation.x = 0.14;
      this.fbRightLeg.rotation.x = -0.14;
      return;
    }
    if (isGliding) {
      this.fbLeftArm.rotation.z = -0.85;
      this.fbRightArm.rotation.z = 0.85;
      this.fbLeftLeg.rotation.x = 0.3 + Math.sin(elapsedTime * 3.8) * 0.08;
      this.fbRightLeg.rotation.x = 0.22 - Math.sin(elapsedTime * 3.8) * 0.08;
      return;
    }
    const swing = horizSpeed > 0.2 ? Math.sin(animPhase) * 0.65 : 0;
    this.fbLeftLeg.rotation.x = swing;
    this.fbRightLeg.rotation.x = -swing;
    this.fbLeftArm.rotation.x = -swing * 0.8;
    this.fbRightArm.rotation.x = isAttacking ? -1.45 : swing * 0.8;
  }
}

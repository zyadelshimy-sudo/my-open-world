import * as THREE from 'three';

export type GliderTrailStyle = 'wind' | 'golden' | 'solar';

/**
 * Rigged stylized explorer character powered by CC0 Quaternius `adventurer.glb`
 * with GLTFLoader + THREE.AnimationMixer smooth crossfaded skeletal animations,
 * plus a sleek **backpack-mounted wing glider** that hides cleanly while on the ground
 * and unfolds twin swept-back fabric/wood wings with customizable trails & Frost-Wing accent.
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

  private trailStyle: GliderTrailStyle = 'wind';
  private frostWingEnabled = false;
  private readonly solarColorA = new THREE.Color(0xff6b24);
  private readonly solarColorB = new THREE.Color(0xffd24d);

  private mixer: THREE.AnimationMixer | null = null;
  private actions: {
    idle?: THREE.AnimationAction;
    walk?: THREE.AnimationAction;
    run?: THREE.AnimationAction;
    roll?: THREE.AnimationAction;
  } = {};
  private currentAction: THREE.AnimationAction | null = null;
  public isLoaded = false;

  // Rigged bone refs for graceful soaring arms & trailing leg sway while gliding
  private upperArmL: THREE.Object3D | null = null;
  private upperArmR: THREE.Object3D | null = null;
  private upperLegL: THREE.Object3D | null = null;
  private upperLegR: THREE.Object3D | null = null;
  private gliderBlend = 0;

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
  }

  private buildFallback(): void {
    const tunicMat = new THREE.MeshStandardMaterial({ color: 0x2f7ca1, roughness: 0.75, flatShading: true });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf2caa4, roughness: 0.75 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x69452e, roughness: 0.88, flatShading: true });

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

    scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
      }
      if (obj.name === 'UpperArm.L') this.upperArmL = obj;
      else if (obj.name === 'UpperArm.R') this.upperArmR = obj;
      else if (obj.name === 'UpperLeg.L') this.upperLegL = obj;
      else if (obj.name === 'UpperLeg.R') this.upperLegR = obj;
    });

    this.fallbackPivot.visible = false;
    this.modelContainer.add(scene);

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

    if (idleClip) this.actions.idle = this.mixer.clipAction(idleClip);
    if (walkClip) this.actions.walk = this.mixer.clipAction(walkClip);
    if (runClip) this.actions.run = this.mixer.clipAction(runClip);
    if (rollClip) {
      this.actions.roll = this.mixer.clipAction(rollClip);
      this.actions.roll.setLoop(THREE.LoopRepeat, Infinity);
    }

    if (this.actions.idle) {
      this.currentAction = this.actions.idle;
      this.currentAction.play();
    }

    this.isLoaded = true;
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
   * Unlocks Frostpeak Summit's crystalline Frost-Wing Glider visual accent.
   */
  public setFrostWingAccent(enabled: boolean): void {
    this.frostWingEnabled = enabled;
    if (enabled) {
      this.wingFabricMat.color.setHex(0xdaf4ff);
      this.wingFabricMat.emissive.setHex(0x2898c8);
      this.wingFabricMat.emissiveIntensity = 0.22;
      this.trimMat.color.setHex(0x64e6ff);
      this.trimMat.emissive.setHex(0x2ec8f0);
      this.trimMat.emissiveIntensity = 0.72;
      this.sparMat.color.setHex(0x9fc2d9);
    } else {
      this.wingFabricMat.color.setHex(0xf7ecd4);
      this.wingFabricMat.emissive.setHex(0x000000);
      this.wingFabricMat.emissiveIntensity = 0;
      this.trimMat.color.setHex(0xd95a38);
      this.trimMat.emissive.setHex(0x000000);
      this.trimMat.emissiveIntensity = 0;
      this.sparMat.color.setHex(0x8f5f38);
    }
  }

  public updateAnimation(
    horizSpeed: number,
    isGrounded: boolean,
    isGliding: boolean,
    isDashing: boolean,
    turnBank: number,
    dt: number,
    animPhase: number,
    elapsedTime: number
  ): void {
    const targetGlide = isGliding ? 1 : 0;
    this.gliderBlend = THREE.MathUtils.lerp(this.gliderBlend, targetGlide, 1 - Math.exp(-11 * dt));

    // Completely hide folded glider pack & wings while on the ground so nothing floats detached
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

      // Subtle translucent wingtip wind ribbons (with dynamic Solar Flare pulse when equipped)
      const isSolar = this.trailStyle === 'solar';
      const trailPeak = isSolar ? 0.68 : 0.48;
      const pulseSpeed = isSolar ? 14.0 : 9.0;
      const trailAlpha = b > 0.15 ? (b - 0.15) * trailPeak * (0.82 + 0.18 * Math.sin(elapsedTime * pulseSpeed)) : 0;
      if (isSolar && trailAlpha > 0.01) {
        const flicker = 0.5 + 0.5 * Math.sin(elapsedTime * 11.5);
        this.leftTrailMat.color.copy(this.solarColorA).lerp(this.solarColorB, flicker);
        this.rightTrailMat.color.copy(this.solarColorA).lerp(this.solarColorB, 1 - flicker * 0.6);
      }
      if (this.frostWingEnabled) {
        this.trimMat.emissiveIntensity = 0.68 + 0.22 * Math.sin(elapsedTime * 4.5);
      }
      this.leftTrailMat.opacity = trailAlpha;
      this.rightTrailMat.opacity = trailAlpha;
      this.leftTrail.visible = trailAlpha > 0.01;
      this.rightTrail.visible = trailAlpha > 0.01;
    }

    // Gentle banking roll into left/right turns while soaring
    const bankAngle = isGliding ? turnBank * 1.15 : 0;
    this.root.rotation.z = THREE.MathUtils.lerp(this.root.rotation.z, bankAngle, 1 - Math.exp(-10 * dt));
    this.gliderGroup.rotation.x = THREE.MathUtils.lerp(
      this.gliderGroup.rotation.x,
      isGliding ? 0.2 + Math.sin(elapsedTime * 2.8) * 0.03 : 0,
      1 - Math.exp(-8 * dt)
    );

    if (this.isLoaded && this.mixer) {
      if (isDashing && this.actions.roll) {
        this.transitionTo('roll', 0.12);
        this.actions.roll.setEffectiveTimeScale(1.45);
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
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.06, 1 - Math.exp(-10 * dt));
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

      // Graceful soaring pose for backpack wings: arms swept slightly outward & back, legs trailing
      if (this.gliderBlend > 0.02) {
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
    this.fbRightArm.rotation.x = swing * 0.8;
  }
}

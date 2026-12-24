import * as THREE from 'three';

/**
 * Rigged stylized explorer character powered by CC0 Quaternius `adventurer.glb`
 * with GLTFLoader + THREE.AnimationMixer smooth crossfaded skeletal animations
 * (Idle, Walk, Run, Roll/Dash, Jump/Glide lean), plus a sleek procedural fallback
 * that stays hidden once the `.glb` finishes loading.
 */
export class CharacterMesh {
  public readonly root = new THREE.Group();
  public readonly modelContainer = new THREE.Group();
  public readonly fallbackPivot = new THREE.Group();
  public readonly gliderGroup = new THREE.Group();
  public readonly contactShadow: THREE.Mesh;

  private mixer: THREE.AnimationMixer | null = null;
  private actions: {
    idle?: THREE.AnimationAction;
    walk?: THREE.AnimationAction;
    run?: THREE.AnimationAction;
    roll?: THREE.AnimationAction;
  } = {};
  private currentAction: THREE.AnimationAction | null = null;
  private currentState = '';
  public isLoaded = false;

  // Rigged bone refs for procedural glider grip & leg trail overlay
  private shoulderL: THREE.Object3D | null = null;
  private shoulderR: THREE.Object3D | null = null;
  private upperArmL: THREE.Object3D | null = null;
  private upperArmR: THREE.Object3D | null = null;
  private lowerArmL: THREE.Object3D | null = null;
  private lowerArmR: THREE.Object3D | null = null;
  private upperLegL: THREE.Object3D | null = null;
  private upperLegR: THREE.Object3D | null = null;
  private gliderBlend = 0;

  // Pre-allocated scratch math objects for zero-allocation bone alignment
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

    // Deployable Stylized Paraglider (crossbar positioned right at raised hand height)
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x69452e, roughness: 0.88, flatShading: true });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x8f5f38, roughness: 0.84, flatShading: true });
    const scarfMat = new THREE.MeshStandardMaterial({ color: 0xd95a38, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });
    const gliderClothMat = new THREE.MeshStandardMaterial({
      color: 0xf7ecd4,
      roughness: 0.7,
      side: THREE.DoubleSide,
      flatShading: true,
    });

    this.gliderGroup.position.set(0, 2.26, 0.14);

    // Main wing spar
    const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.5, 6), woodMat);
    crossbar.rotation.z = Math.PI / 2;
    this.gliderGroup.add(crossbar);

    // Angled support struts dropping down to the hand grip bar
    const strutGeom = new THREE.CylinderGeometry(0.022, 0.022, 0.42, 5);
    const leftStrut = new THREE.Mesh(strutGeom, woodMat);
    leftStrut.position.set(-0.34, -0.18, 0.0);
    leftStrut.rotation.z = 0.22;
    const rightStrut = new THREE.Mesh(strutGeom, woodMat);
    rightStrut.position.set(0.34, -0.18, 0.0);
    rightStrut.rotation.z = -0.22;
    this.gliderGroup.add(leftStrut, rightStrut);

    // Wooden/leather crossbar handle aligned right to the raised hands (world y ~ 1.92)
    const handleBar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.9, 6), woodMat);
    handleBar.rotation.z = Math.PI / 2;
    handleBar.position.set(0, -0.34, 0.0);
    this.gliderGroup.add(handleBar);

    const gripGeom = new THREE.CylinderGeometry(0.042, 0.042, 0.18, 6);
    const leftGrip = new THREE.Mesh(gripGeom, leatherMat);
    leftGrip.rotation.z = Math.PI / 2;
    leftGrip.position.set(-0.28, -0.34, 0.0);
    const rightGrip = new THREE.Mesh(gripGeom, leatherMat);
    rightGrip.rotation.z = Math.PI / 2;
    rightGrip.position.set(0.28, -0.34, 0.0);
    this.gliderGroup.add(leftGrip, rightGrip);

    const wingShape = new THREE.Shape();
    wingShape.moveTo(-1.45, -0.25);
    wingShape.lineTo(0, 0.65);
    wingShape.lineTo(1.45, -0.25);
    wingShape.lineTo(1.0, -0.72);
    wingShape.lineTo(0, -0.34);
    wingShape.lineTo(-1.0, -0.72);
    wingShape.closePath();

    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);
    const wingMesh = new THREE.Mesh(wingGeom, gliderClothMat);
    wingMesh.position.y = 0.08;
    wingMesh.castShadow = true;
    this.gliderGroup.add(wingMesh);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.9), scarfMat);
    stripe.position.set(0, 0.1, 0.07);
    this.gliderGroup.add(stripe);

    this.gliderGroup.visible = false;
    this.gliderGroup.scale.set(0.01, 0.01, 0.01);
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

  /**
   * Attaches the loaded Quaternius `adventurer.glb` rig, normalizes feet to y = 0,
   * sets shadow flags, and configures crossfading skeletal animations.
   */
  public applyLoadedModel(
    scene: THREE.Object3D,
    animations: THREE.AnimationClip[]
  ): void {
    // Normalize height to ~1.88 units and ground feet accurately at y = 0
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
      if (obj.name === 'Shoulder.L') this.shoulderL = obj;
      else if (obj.name === 'Shoulder.R') this.shoulderR = obj;
      else if (obj.name === 'UpperArm.L') this.upperArmL = obj;
      else if (obj.name === 'UpperArm.R') this.upperArmR = obj;
      else if (obj.name === 'LowerArm.L') this.lowerArmL = obj;
      else if (obj.name === 'LowerArm.R') this.lowerArmR = obj;
      else if (obj.name === 'UpperLeg.L') this.upperLegL = obj;
      else if (obj.name === 'UpperLeg.R') this.upperLegR = obj;
    });

    this.fallbackPivot.visible = false;
    this.modelContainer.add(scene);

    // Setup skeletal AnimationMixer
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
      this.currentState = 'idle';
      this.currentAction.play();
    }

    this.isLoaded = true;
  }

  /**
   * Smoothly aims a bone's local +Y axis along a direction defined in `root`'s local frame
   * (zero allocations). Ensures accurate overhead grip regardless of Blender rest-pose offsets.
   */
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

    // Current bone +Y axis in world space
    this.tmpDir.copy(this.tmpBoneAxis).applyQuaternion(this.tmpWorldQuat).normalize();

    // Target direction transformed from character root local space into world space
    this.tmpTargetDir.set(rx, ry, rz).normalize();
    this.root.getWorldQuaternion(this.tmpDeltaQuat);
    this.tmpTargetDir.applyQuaternion(this.tmpDeltaQuat).normalize();

    // Shortest-arc delta quaternion from current direction to target direction
    this.tmpDeltaQuat.setFromUnitVectors(this.tmpDir, this.tmpTargetDir);
    this.tmpWorldQuat.premultiply(this.tmpDeltaQuat);

    // Convert desired world rotation back into bone local space and slerp by blend weight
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
    this.currentState = state;
  }

  /**
   * Advances skeletal AnimationMixer with smooth state crossfades and overlays
   * exact world-space overhead glider grip + turn banking + trailing leg sway when gliding.
   */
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
    this.gliderBlend = THREE.MathUtils.lerp(this.gliderBlend, targetGlide, 1 - Math.exp(-12 * dt));

    // Gentle banking roll into left/right turns while gliding
    const bankAngle = isGliding ? turnBank : 0;
    this.root.rotation.z = THREE.MathUtils.lerp(this.root.rotation.z, bankAngle, 1 - Math.exp(-10 * dt));
    this.gliderGroup.rotation.z = this.root.rotation.z * 0.45;
    this.gliderGroup.rotation.x = THREE.MathUtils.lerp(
      this.gliderGroup.rotation.x,
      isGliding ? -0.08 + Math.sin(elapsedTime * 3.0) * 0.03 : 0,
      1 - Math.exp(-8 * dt)
    );

    if (this.isLoaded && this.mixer) {
      if (isDashing && this.actions.roll) {
        this.transitionTo('roll', 0.12);
        this.actions.roll.setEffectiveTimeScale(1.45);
      } else if (isGliding) {
        this.transitionTo('idle', 0.2);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.22, 1 - Math.exp(-8 * dt));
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

      if (this.currentState === 'idle' || this.currentState === 'walk') {
        void this.currentState;
      }
      this.mixer.update(dt);

      // Post-mixer override using exact world-space bone alignment so hands truly reach the glider handle
      if (this.gliderBlend > 0.02) {
        const w = this.gliderBlend;
        void this.shoulderL;
        void this.shoulderR;
        if (this.upperArmL) {
          this.aimBoneInRootSpace(this.upperArmL, -0.22, 0.94, 0.25, w);
        }
        if (this.lowerArmL) {
          this.aimBoneInRootSpace(this.lowerArmL, -0.04, 0.98, 0.14, w);
        }
        if (this.upperArmR) {
          this.aimBoneInRootSpace(this.upperArmR, 0.22, 0.94, 0.25, w);
        }
        if (this.lowerArmR) {
          this.aimBoneInRootSpace(this.lowerArmR, 0.04, 0.98, 0.14, w);
        }
        // Subtle wind-swept leg trail sway while gliding
        const sway = Math.sin(elapsedTime * 3.8) * 0.09;
        if (this.upperLegL) {
          this.aimBoneInRootSpace(this.upperLegL, -0.06, -0.92, -0.36 + sway, w * 0.75);
        }
        if (this.upperLegR) {
          this.aimBoneInRootSpace(this.upperLegR, 0.06, -0.92, -0.28 - sway, w * 0.75);
        }
      }
      return;
    }

    // Minimal procedural fallback while `.glb` is loading
    if (isGliding) {
      this.fbLeftArm.rotation.x = -2.6;
      this.fbRightArm.rotation.x = -2.6;
      this.fbLeftLeg.rotation.x = 0.25 + Math.sin(elapsedTime * 3.8) * 0.08;
      this.fbRightLeg.rotation.x = 0.18 - Math.sin(elapsedTime * 3.8) * 0.08;
      return;
    }
    const swing = horizSpeed > 0.2 ? Math.sin(animPhase) * 0.65 : 0;
    this.fbLeftLeg.rotation.x = swing;
    this.fbRightLeg.rotation.x = -swing;
    this.fbLeftArm.rotation.x = -swing * 0.8;
    this.fbRightArm.rotation.x = swing * 0.8;
  }
}

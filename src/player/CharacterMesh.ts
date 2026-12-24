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

  // Fallback limb refs (used only if GLB fails or while streaming in)
  private readonly fbLeftArm = new THREE.Group();
  private readonly fbRightArm = new THREE.Group();
  private readonly fbLeftLeg = new THREE.Group();
  private readonly fbRightLeg = new THREE.Group();

  constructor(contactShadowTexture: THREE.Texture) {
    this.root.add(this.modelContainer);
    this.buildFallback();
    this.modelContainer.add(this.fallbackPivot);

    // Deployable Stylized Paraglider (mounted above explorer's head)
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x69452e, roughness: 0.88, flatShading: true });
    const scarfMat = new THREE.MeshStandardMaterial({ color: 0xd95a38, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });
    const gliderClothMat = new THREE.MeshStandardMaterial({
      color: 0xf7ecd4,
      roughness: 0.7,
      side: THREE.DoubleSide,
      flatShading: true,
    });

    this.gliderGroup.position.set(0, 2.08, 0.02);
    const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.4, 6), leatherMat);
    crossbar.rotation.z = Math.PI / 2;
    this.gliderGroup.add(crossbar);

    const wingShape = new THREE.Shape();
    wingShape.moveTo(-1.4, -0.25);
    wingShape.lineTo(0, 0.62);
    wingShape.lineTo(1.4, -0.25);
    wingShape.lineTo(0.98, -0.7);
    wingShape.lineTo(0, -0.32);
    wingShape.lineTo(-0.98, -0.7);
    wingShape.closePath();

    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);
    const wingMesh = new THREE.Mesh(wingGeom, gliderClothMat);
    wingMesh.position.y = 0.08;
    wingMesh.castShadow = true;
    this.gliderGroup.add(wingMesh);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.88), scarfMat);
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
        // Disable frustum culling on skinned mesh to prevent pop-out during animation
        mesh.frustumCulled = false;
      }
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
   * Advances skeletal AnimationMixer with smooth state crossfades (or fallback swing while loading).
   */
  public updateAnimation(
    horizSpeed: number,
    isGrounded: boolean,
    isGliding: boolean,
    isDashing: boolean,
    dt: number,
    animPhase: number
  ): void {
    if (this.isLoaded && this.mixer) {
      if (isDashing && this.actions.roll) {
        this.transitionTo('roll', 0.12);
        this.actions.roll.setEffectiveTimeScale(1.45);
      } else if (isGliding) {
        this.transitionTo('idle', 0.2);
        this.modelContainer.rotation.x = THREE.MathUtils.lerp(this.modelContainer.rotation.x, 0.28, 1 - Math.exp(-8 * dt));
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
      return;
    }

    // Minimal procedural fallback while `.glb` is loading
    const swing = horizSpeed > 0.2 ? Math.sin(animPhase) * 0.65 : 0;
    this.fbLeftLeg.rotation.x = swing;
    this.fbRightLeg.rotation.x = -swing;
    this.fbLeftArm.rotation.x = -swing * 0.8;
    this.fbRightArm.rotation.x = swing * 0.8;
  }
}

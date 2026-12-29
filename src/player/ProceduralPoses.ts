import * as THREE from 'three';

/**
 * Sanitized bone references matching Three.js GLTFLoader node names (dots stripped).
 */
export interface RigBones {
  root: THREE.Object3D | null;
  body: THREE.Object3D | null;
  hips: THREE.Object3D | null;
  abdomen: THREE.Object3D | null;
  torso: THREE.Object3D | null;
  chest: THREE.Object3D | null;
  neck: THREE.Object3D | null;
  head: THREE.Object3D | null;
  shoulderL: THREE.Object3D | null;
  upperArmL: THREE.Object3D | null;
  lowerArmL: THREE.Object3D | null;
  wristL: THREE.Object3D | null;
  shoulderR: THREE.Object3D | null;
  upperArmR: THREE.Object3D | null;
  lowerArmR: THREE.Object3D | null;
  wristR: THREE.Object3D | null;
  upperLegL: THREE.Object3D | null;
  lowerLegL: THREE.Object3D | null;
  lowerLegLEnd: THREE.Object3D | null;
  footL: THREE.Object3D | null;
  upperLegR: THREE.Object3D | null;
  lowerLegR: THREE.Object3D | null;
  lowerLegREnd: THREE.Object3D | null;
  footR: THREE.Object3D | null;
}

export const REQUIRED_BONE_KEYS: ReadonlyArray<keyof RigBones> = [
  'root',
  'body',
  'hips',
  'abdomen',
  'torso',
  'chest',
  'neck',
  'head',
  'shoulderL',
  'upperArmL',
  'lowerArmL',
  'wristL',
  'shoulderR',
  'upperArmR',
  'lowerArmR',
  'wristR',
  'upperLegL',
  'lowerLegL',
  'lowerLegLEnd',
  'footL',
  'upperLegR',
  'lowerLegR',
  'lowerLegREnd',
  'footR',
];

export function createEmptyRigBones(): RigBones {
  return {
    root: null,
    body: null,
    hips: null,
    abdomen: null,
    torso: null,
    chest: null,
    neck: null,
    head: null,
    shoulderL: null,
    upperArmL: null,
    lowerArmL: null,
    wristL: null,
    shoulderR: null,
    upperArmR: null,
    lowerArmR: null,
    wristR: null,
    upperLegL: null,
    lowerLegL: null,
    lowerLegLEnd: null,
    footL: null,
    upperLegR: null,
    lowerLegR: null,
    lowerLegREnd: null,
    footR: null,
  };
}

/**
 * Normalizes a GLTF node name by stripping dots (matching Three.js PropertyBinding.sanitizeNodeName).
 */
export function normalizeBoneName(name: string): string {
  return name.replace(/\./g, '');
}

export function bindRigBones(scene: THREE.Object3D, out: RigBones): { found: number; missing: string[] } {
  const map: Record<string, keyof RigBones> = {
    Root: 'root',
    Body: 'body',
    Hips: 'hips',
    Abdomen: 'abdomen',
    Torso: 'torso',
    Chest: 'chest',
    Neck: 'neck',
    Head: 'head',
    ShoulderL: 'shoulderL',
    UpperArmL: 'upperArmL',
    LowerArmL: 'lowerArmL',
    WristL: 'wristL',
    ShoulderR: 'shoulderR',
    UpperArmR: 'upperArmR',
    LowerArmR: 'lowerArmR',
    WristR: 'wristR',
    UpperLegL: 'upperLegL',
    LowerLegL: 'lowerLegL',
    LowerLegL_end: 'lowerLegLEnd',
    FootL: 'footL',
    UpperLegR: 'upperLegR',
    LowerLegR: 'lowerLegR',
    LowerLegR_end: 'lowerLegREnd',
    FootR: 'footR',
  };

  scene.traverse((obj) => {
    const clean = normalizeBoneName(obj.name);
    const key = map[clean];
    if (key && !out[key]) {
      out[key] = obj;
    }
  });

  let found = 0;
  const missing: string[] = [];
  for (let i = 0; i < REQUIRED_BONE_KEYS.length; i++) {
    const k = REQUIRED_BONE_KEYS[i];
    if (out[k]) found++;
    else missing.push(k);
  }
  return { found, missing };
}

export interface RigRestPose {
  positions: THREE.Vector3[];
  quaternions: THREE.Quaternion[];
}

export function captureRestPose(bones: RigBones): RigRestPose {
  const positions: THREE.Vector3[] = [];
  const quaternions: THREE.Quaternion[] = [];
  for (let i = 0; i < REQUIRED_BONE_KEYS.length; i++) {
    const b = bones[REQUIRED_BONE_KEYS[i]];
    positions.push(b ? b.position.clone() : new THREE.Vector3());
    quaternions.push(b ? b.quaternion.clone() : new THREE.Quaternion());
  }
  return { positions, quaternions };
}

export function restoreRestPose(bones: RigBones, rest: RigRestPose | null): void {
  if (!rest) return;
  for (let i = 0; i < REQUIRED_BONE_KEYS.length; i++) {
    const b = bones[REQUIRED_BONE_KEYS[i]];
    if (!b) continue;
    b.position.copy(rest.positions[i]);
    b.quaternion.copy(rest.quaternions[i]);
  }
}

export function copyRigPose(bones: RigBones, out: RigRestPose): void {
  for (let i = 0; i < REQUIRED_BONE_KEYS.length; i++) {
    const b = bones[REQUIRED_BONE_KEYS[i]];
    if (!b) continue;
    out.positions[i].copy(b.position);
    out.quaternions[i].copy(b.quaternion);
  }
}

/**
 * Zero-allocation procedural bone-aiming, 2-bone analytic IK, and sibling-foot snapping helper.
 * Character-local conventions inside `modelContainer`:
 *   +Z = forward, +Y = up, +X = character LEFT, -X = character RIGHT.
 * Every bone's local +Y axis points down the bone toward its child joint.
 */
export class ProceduralPoseSolver {
  private readonly tmpBoneAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpTargetDir = new THREE.Vector3();
  private readonly tmpParentQ = new THREE.Quaternion();
  private readonly tmpWorldQ = new THREE.Quaternion();
  private readonly tmpModelQ = new THREE.Quaternion();
  private readonly tmpDeltaQ = new THREE.Quaternion();
  private readonly tmpTargetQ = new THREE.Quaternion();

  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly tmpTargetW = new THREE.Vector3();
  private readonly tmpPoleW = new THREE.Vector3();
  private readonly tmpAB = new THREE.Vector3();
  private readonly tmpPlaneN = new THREE.Vector3();
  private readonly tmpPerp = new THREE.Vector3();
  private readonly tmpMidW = new THREE.Vector3();
  private readonly tmpUpperDir = new THREE.Vector3();
  private readonly tmpLowerDir = new THREE.Vector3();

  private readonly tmpFootX = new THREE.Vector3();
  private readonly tmpFootY = new THREE.Vector3();
  private readonly tmpFootZ = new THREE.Vector3();
  private readonly tmpFootMat = new THREE.Matrix4();
  private readonly tmpRootInvMat = new THREE.Matrix4();
  private readonly tmpLocalPos = new THREE.Vector3();

  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpEulerQ = new THREE.Quaternion();

  /**
   * Aims a bone's local +Y axis toward (mx, my, mz) in `modelContainer` space.
   */
  public aimBone(
    bone: THREE.Object3D | null,
    modelContainer: THREE.Object3D,
    mx: number,
    my: number,
    mz: number,
    weight = 1.0
  ): void {
    if (!bone || !bone.parent || weight <= 0.001) return;
    modelContainer.updateMatrixWorld(true);
    bone.parent.getWorldQuaternion(this.tmpParentQ);
    bone.getWorldQuaternion(this.tmpWorldQ);
    modelContainer.getWorldQuaternion(this.tmpModelQ);

    this.tmpDir.copy(this.tmpBoneAxis).applyQuaternion(this.tmpWorldQ).normalize();
    this.tmpTargetDir.set(mx, my, mz).normalize().applyQuaternion(this.tmpModelQ).normalize();

    this.tmpDeltaQ.setFromUnitVectors(this.tmpDir, this.tmpTargetDir);
    this.tmpWorldQ.premultiply(this.tmpDeltaQ);

    this.tmpParentQ.invert();
    this.tmpWorldQ.premultiply(this.tmpParentQ);
    bone.quaternion.slerp(this.tmpWorldQ, Math.min(1, weight));
    bone.updateMatrixWorld(true);
  }

  /**
   * Applies an additive Euler rotation in `modelContainer` space around a bone (great for torso lean/twist/head counter-yaw).
   */
  public rotateBoneInModelSpace(
    bone: THREE.Object3D | null,
    modelContainer: THREE.Object3D,
    rx: number,
    ry: number,
    rz: number,
    weight = 1.0
  ): void {
    if (!bone || !bone.parent || weight <= 0.001) return;
    modelContainer.updateMatrixWorld(true);
    bone.parent.getWorldQuaternion(this.tmpParentQ);
    bone.getWorldQuaternion(this.tmpWorldQ);
    modelContainer.getWorldQuaternion(this.tmpModelQ);

    this.tmpEuler.set(rx, ry, rz, 'YXZ');
    this.tmpEulerQ.setFromEuler(this.tmpEuler);
    // delta in world space = modelQ * eulerQ * inv(modelQ)
    this.tmpDeltaQ.copy(this.tmpModelQ).multiply(this.tmpEulerQ);
    this.tmpEulerQ.copy(this.tmpModelQ).invert();
    this.tmpDeltaQ.multiply(this.tmpEulerQ);

    this.tmpTargetQ.copy(this.tmpDeltaQ).multiply(this.tmpWorldQ);
    this.tmpParentQ.invert();
    this.tmpTargetQ.premultiply(this.tmpParentQ);
    bone.quaternion.slerp(this.tmpTargetQ, Math.min(1, weight));
    bone.updateMatrixWorld(true);
  }

  /**
   * Analytic 2-bone IK solver operating directly in `modelContainer` local space.
   * Aligns `upperBone -> lowerBone -> endBone` so `endBone` lands cleanly at `targetModelPos`
   * with the elbow/knee bending toward `poleModelPos`.
   */
  public solveTwoBoneIK(
    upperBone: THREE.Object3D | null,
    lowerBone: THREE.Object3D | null,
    endBone: THREE.Object3D | null,
    modelContainer: THREE.Object3D,
    tx: number,
    ty: number,
    tz: number,
    px: number,
    py: number,
    pz: number,
    weight = 1.0
  ): void {
    if (!upperBone || !lowerBone || !endBone || !upperBone.parent || !lowerBone.parent || weight <= 0.001) return;

    modelContainer.updateMatrixWorld(true);
    upperBone.getWorldPosition(this.tmpA);
    lowerBone.getWorldPosition(this.tmpB);
    endBone.getWorldPosition(this.tmpC);

    const len1 = Math.max(0.05, this.tmpA.distanceTo(this.tmpB));
    const len2 = Math.max(0.05, this.tmpB.distanceTo(this.tmpC));

    this.tmpTargetW.set(tx, ty, tz).applyMatrix4(modelContainer.matrixWorld);
    this.tmpPoleW.set(px, py, pz).applyMatrix4(modelContainer.matrixWorld);

    this.tmpAB.subVectors(this.tmpTargetW, this.tmpA);
    const rawDist = this.tmpAB.length();
    if (rawDist < 0.001) return;
    const minDist = Math.abs(len1 - len2) + 0.01;
    const maxDist = (len1 + len2) * 0.996;
    const d = Math.max(minDist, Math.min(maxDist, rawDist));
    this.tmpAB.multiplyScalar(1 / rawDist);

    // Law of cosines for upper-bone angle away from target axis
    const cosA = Math.max(-1, Math.min(1, (len1 * len1 + d * d - len2 * len2) / (2 * len1 * d)));
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    // Bend direction in the plane defined by (target - upper) and (pole - upper)
    this.tmpPerp.subVectors(this.tmpPoleW, this.tmpA);
    this.tmpPlaneN.crossVectors(this.tmpAB, this.tmpPerp);
    if (this.tmpPlaneN.lengthSq() < 1e-6) {
      // Fallback orthogonal axis
      this.tmpPlaneN.set(0, 0, 1).cross(this.tmpAB);
      if (this.tmpPlaneN.lengthSq() < 1e-6) this.tmpPlaneN.set(1, 0, 0).cross(this.tmpAB);
    }
    this.tmpPlaneN.normalize();
    this.tmpPerp.crossVectors(this.tmpPlaneN, this.tmpAB).normalize();

    this.tmpUpperDir.copy(this.tmpAB).multiplyScalar(cosA).addScaledVector(this.tmpPerp, sinA).normalize();
    this.tmpMidW.copy(this.tmpA).addScaledVector(this.tmpUpperDir, len1);
    this.tmpLowerDir.subVectors(this.tmpTargetW, this.tmpMidW);
    if (this.tmpLowerDir.lengthSq() < 1e-6) {
      this.tmpLowerDir.copy(this.tmpAB);
    } else {
      this.tmpLowerDir.normalize();
    }

    // Apply upper bone rotation
    upperBone.parent.getWorldQuaternion(this.tmpParentQ);
    upperBone.getWorldQuaternion(this.tmpWorldQ);
    this.tmpDir.copy(this.tmpBoneAxis).applyQuaternion(this.tmpWorldQ).normalize();
    this.tmpDeltaQ.setFromUnitVectors(this.tmpDir, this.tmpUpperDir);
    this.tmpWorldQ.premultiply(this.tmpDeltaQ);
    this.tmpParentQ.invert();
    this.tmpWorldQ.premultiply(this.tmpParentQ);
    upperBone.quaternion.slerp(this.tmpWorldQ, Math.min(1, weight));
    upperBone.updateMatrixWorld(true);

    // Apply lower bone rotation
    lowerBone.parent.getWorldQuaternion(this.tmpParentQ);
    lowerBone.getWorldQuaternion(this.tmpWorldQ);
    this.tmpDir.copy(this.tmpBoneAxis).applyQuaternion(this.tmpWorldQ).normalize();
    this.tmpDeltaQ.setFromUnitVectors(this.tmpDir, this.tmpLowerDir);
    this.tmpWorldQ.premultiply(this.tmpDeltaQ);
    this.tmpParentQ.invert();
    this.tmpWorldQ.premultiply(this.tmpParentQ);
    lowerBone.quaternion.slerp(this.tmpWorldQ, Math.min(1, weight));
    lowerBone.updateMatrixWorld(true);
  }

  /**
   * Drops/raises the `Body` bone vertically in `modelContainer` meters relative to rest pose.
   * Respects the 100x CharacterArmature scale automatically.
   */
  public offsetBodyY(
    bones: RigBones,
    restBodyLocalPos: THREE.Vector3,
    deltaMetersY: number,
    deltaMetersZ = 0,
    sceneScale = 1.0
  ): void {
    const body = bones.body;
    if (!body) return;
    // CharacterArmature applies scale = 100 inside scene (which itself scales by sceneScale)
    const invArmatureScale = 1 / Math.max(0.001, 100 * sceneScale);
    body.position.set(
      restBodyLocalPos.x,
      restBodyLocalPos.y + deltaMetersY * invArmatureScale,
      restBodyLocalPos.z + deltaMetersZ * invArmatureScale
    );
    body.updateMatrixWorld(true);
  }

  /**
   * Snaps sibling `FootL` / `FootR` bones directly to `LowerLegL_end` / `LowerLegR_end`
   * so boots NEVER detach or stretch during procedural posing, hoverboard crouching, or IK.
   * `toeModelDir` = desired direction toes (+Y of Foot bone) point in `modelContainer` space.
   */
  public syncIkFeetToAnkles(
    bones: RigBones,
    modelContainer: THREE.Object3D,
    toeLX = 0,
    toeLY = 0,
    toeLZ = 1,
    toeRX = 0,
    toeRY = 0,
    toeRZ = 1,
    soleDownLX = 0,
    soleDownLY = -1,
    soleDownLZ = 0,
    soleDownRX = 0,
    soleDownRY = -1,
    soleDownRZ = 0
  ): void {
    const root = bones.root;
    if (!root) return;
    modelContainer.updateMatrixWorld(true);
    this.tmpRootInvMat.copy(root.matrixWorld).invert();
    modelContainer.getWorldQuaternion(this.tmpModelQ);
    root.getWorldQuaternion(this.tmpParentQ).invert();

    const syncOne = (
      ankleEnd: THREE.Object3D | null,
      foot: THREE.Object3D | null,
      tx: number,
      ty: number,
      tz: number,
      dx: number,
      dy: number,
      dz: number
    ): void => {
      if (!ankleEnd || !foot) return;
      ankleEnd.getWorldPosition(this.tmpA);
      this.tmpLocalPos.copy(this.tmpA).applyMatrix4(this.tmpRootInvMat);
      foot.position.copy(this.tmpLocalPos);

      // Build right-handed basis matching adventurer.glb Foot bone: +Y = toe forward, +Z = sole downward, +X = Y × Z
      this.tmpFootY.set(tx, ty, tz).normalize();
      this.tmpFootZ.set(dx, dy, dz).normalize();
      this.tmpFootX.crossVectors(this.tmpFootY, this.tmpFootZ);
      if (this.tmpFootX.lengthSq() < 1e-5) {
        this.tmpFootX.set(1, 0, 0);
      } else {
        this.tmpFootX.normalize();
      }
      this.tmpFootZ.crossVectors(this.tmpFootX, this.tmpFootY).normalize();

      this.tmpFootMat.makeBasis(this.tmpFootX, this.tmpFootY, this.tmpFootZ);
      this.tmpTargetQ.setFromRotationMatrix(this.tmpFootMat);
      // Transform from modelContainer space -> world -> Root local space
      this.tmpTargetQ.premultiply(this.tmpModelQ);
      this.tmpTargetQ.premultiply(this.tmpParentQ);
      foot.quaternion.copy(this.tmpTargetQ);
      foot.updateMatrixWorld(true);
    };

    syncOne(bones.lowerLegLEnd, bones.footL, toeLX, toeLY, toeLZ, soleDownLX, soleDownLY, soleDownLZ);
    syncOne(bones.lowerLegREnd, bones.footR, toeRX, toeRY, toeRZ, soleDownRX, soleDownRY, soleDownRZ);
  }

  /**
   * Aligns a bone's local right-handed basis (+X, +Y, +Z = X × Y) in `modelContainer` space.
   * Used to lock WristL/WristR grips cleanly without per-frame allocations.
   */
  public orientBoneBasis(
    bone: THREE.Object3D | null,
    modelContainer: THREE.Object3D,
    xDirX: number,
    xDirY: number,
    xDirZ: number,
    yDirX: number,
    yDirY: number,
    yDirZ: number,
    weight = 1.0
  ): void {
    if (!bone || !bone.parent || weight <= 0.001) return;
    modelContainer.updateMatrixWorld(true);
    bone.parent.getWorldQuaternion(this.tmpParentQ).invert();
    modelContainer.getWorldQuaternion(this.tmpModelQ);

    this.tmpFootX.set(xDirX, xDirY, xDirZ).normalize();
    this.tmpFootY.set(yDirX, yDirY, yDirZ).normalize();
    this.tmpFootZ.crossVectors(this.tmpFootX, this.tmpFootY);
    if (this.tmpFootZ.lengthSq() < 1e-5) {
      this.tmpFootZ.set(0, 0, 1);
    } else {
      this.tmpFootZ.normalize();
    }
    this.tmpFootX.crossVectors(this.tmpFootY, this.tmpFootZ).normalize();

    this.tmpFootMat.makeBasis(this.tmpFootX, this.tmpFootY, this.tmpFootZ);
    this.tmpTargetQ.setFromRotationMatrix(this.tmpFootMat);
    this.tmpTargetQ.premultiply(this.tmpModelQ);
    this.tmpTargetQ.premultiply(this.tmpParentQ);
    bone.quaternion.slerp(this.tmpTargetQ, Math.min(1, weight));
    bone.updateMatrixWorld(true);
  }
}

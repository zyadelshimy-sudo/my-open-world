import * as THREE from 'three';
import { mergeStaticGeometries, freezeStaticObject } from '../core/GeometryMerge';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { clamp, damp, lerpAngle } from '../core/MathUtils';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { WindShards } from './WindShards';
import { TreasureChests } from './TreasureChests';
import { EnemyManager } from './EnemyManager';

type OwlMode = 'orbit' | 'treasure_guide' | 'combat_swoop' | 'combat_return';

const TRAIL_COUNT = 18;
const TREASURE_SENSE_RADIUS = 28.0;
const TREASURE_RECHIME_COOLDOWN = 9.0;
const COMBAT_ASSIST_COOLDOWN = 10.0;
const COMBAT_ASSIST_RANGE = 20.0;
const COMBAT_ASSIST_DAMAGE = 18;
const COMBAT_ASSIST_STUN = 1.5;

/**
 * Unlockable Spirit Owl Companion (Elowen's Runic Forge, 80 Aether Essence):
 * - Stylized low-poly glowing owl with gently flapping wings & soft cyan trail (0 draw calls when locked!)
 * - Smoothly orbits near the explorer's shoulder
 * - Treasure Sense: detects uncollected Wind Shards & unopened Chests within 28m, flies a short
 *   distance toward them, and chimes softly via AudioManager
 * - Combat Assist: every 10s in combat, swoops at the nearest enemy dealing light damage + 1.5s cyan stun
 * Zero extra PointLights, zero per-frame heap allocations.
 */
export class SpiritOwl {
  private readonly root = new THREE.Group();
  private readonly leftWingPivot = new THREE.Group();
  private readonly rightWingPivot = new THREE.Group();
  private readonly trailPoints: THREE.Points;
  private readonly trailPos = new Float32Array(TRAIL_COUNT * 3);
  private readonly trailLife = new Float32Array(TRAIL_COUNT);
  private trailCursor = 0;
  private trailEmitTimer = 0;

  private unlocked = false;
  private initializedPos = false;
  private mode: OwlMode = 'orbit';
  private modeTimer = 0;
  private yaw = 0;

  // Gameplay perk timers
  private senseScanTimer = 0.5;
  private senseChimeCooldown = 0;
  private lastAlertedKey = -1;
  private combatCooldown = 2.0;
  private combatTargetId = -1;

  // Pre-allocated scratch vectors (zero per-frame allocations)
  private readonly pos = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly guideTargetPos = new THREE.Vector3();
  private readonly swoopStartPos = new THREE.Vector3();
  private readonly swoopTargetPos = new THREE.Vector3();
  private readonly tmpShardPos = new THREE.Vector3();
  private readonly tmpChestPos = new THREE.Vector3();

  constructor(scene: THREE.Object3D, particleTexture: THREE.Texture) {
    const dummy = new THREE.Object3D();
    const bake = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    };

    // --- 1. Stylized Low-Poly Glowing Spirit Owl Body (1 merged draw call) ---
    const torsoG = new THREE.IcosahedronGeometry(0.24, 0);
    const headG = new THREE.IcosahedronGeometry(0.19, 0);
    const earG = new THREE.ConeGeometry(0.06, 0.16, 4);
    const tailG = new THREE.ConeGeometry(0.12, 0.34, 4);
    const beakG = new THREE.ConeGeometry(0.045, 0.1, 4);

    const bodyGeom = mergeStaticGeometries([
      { geometry: torsoG, matrix: bake(0, 0, 0, 0.25, 0, 0, 0.92, 1.12, 1.05) },
      { geometry: headG, matrix: bake(0, 0.24, 0.08, 0, 0, 0, 1.0, 0.92, 0.96) },
      { geometry: earG, matrix: bake(-0.11, 0.38, 0.06, -0.15, 0, 0.38) },
      { geometry: earG, matrix: bake(0.11, 0.38, 0.06, -0.15, 0, -0.38) },
      { geometry: tailG, matrix: bake(0, -0.16, -0.24, -Math.PI * 0.62, 0, 0, 1.15, 1.0, 0.5) },
      { geometry: beakG, matrix: bake(0, 0.22, 0.26, Math.PI * 0.55, 0, 0) },
    ]);
    torsoG.dispose();
    headG.dispose();
    earG.dispose();
    tailG.dispose();
    beakG.dispose();

    const owlMat = new THREE.MeshStandardMaterial({
      color: 0xdffeff,
      emissive: 0x3ce8f5,
      emissiveIntensity: 1.05,
      roughness: 0.28,
      metalness: 0.0,
      flatShading: true,
    });
    applyFresnelRim(owlMat, 1.25);

    const bodyMesh = new THREE.Mesh(bodyGeom, owlMat);
    bodyMesh.castShadow = false;
    bodyMesh.receiveShadow = false;

    // --- 2. Articulated Flapping Left & Right Spirit Wings ---
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0.1);
    wingShape.lineTo(0.58, 0.02);
    wingShape.lineTo(0.48, -0.16);
    wingShape.lineTo(0.24, -0.14);
    wingShape.lineTo(0, -0.1);
    wingShape.closePath();

    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);

    const wingMat = new THREE.MeshStandardMaterial({
      color: 0xb8fcff,
      emissive: 0x52f2ff,
      emissiveIntensity: 1.25,
      roughness: 0.25,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      flatShading: true,
    });

    const rightWingMesh = new THREE.Mesh(wingGeom, wingMat);
    this.rightWingPivot.position.set(0.15, 0.08, 0.02);
    this.rightWingPivot.add(rightWingMesh);

    const leftWingMesh = new THREE.Mesh(wingGeom, wingMat);
    leftWingMesh.scale.x = -1;
    this.leftWingPivot.position.set(-0.15, 0.08, 0.02);
    this.leftWingPivot.add(leftWingMesh);

    this.root.add(bodyMesh, this.leftWingPivot, this.rightWingPivot);
    this.root.visible = false;
    scene.add(this.root);

    // --- 3. Soft Pooled Cyan Trail Points (1 draw call when unlocked) ---
    for (let i = 0; i < TRAIL_COUNT; i++) {
      this.trailPos[i * 3 + 1] = -999;
    }
    const trailGeom = new THREE.BufferGeometry();
    trailGeom.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    const trailMat = new THREE.PointsMaterial({
      map: particleTexture,
      color: 0x7efeff,
      size: 0.32,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.trailPoints = new THREE.Points(trailGeom, trailMat);
    this.trailPoints.visible = false;
    this.trailPoints.frustumCulled = false;
    this.trailPoints.renderOrder = 5;
    freezeStaticObject(this.trailPoints);
    scene.add(this.trailPoints);
  }

  public setUnlocked(enabled: boolean): void {
    this.unlocked = enabled;
    this.root.visible = enabled;
    this.trailPoints.visible = enabled;
    if (!enabled) {
      this.initializedPos = false;
      this.mode = 'orbit';
    }
  }

  public isUnlocked(): boolean {
    return this.unlocked;
  }

  private emitTrailMote(x: number, y: number, z: number): void {
    const idx = this.trailCursor;
    this.trailCursor = (this.trailCursor + 1) % TRAIL_COUNT;
    const p3 = idx * 3;
    this.trailPos[p3] = x;
    this.trailPos[p3 + 1] = y;
    this.trailPos[p3 + 2] = z;
    this.trailLife[idx] = 0.55;
  }

  public update(
    playerPos: THREE.Vector3,
    playerFacingYaw: number,
    windShards: WindShards,
    treasureChests: TreasureChests,
    enemyManager: EnemyManager,
    audio: AudioManager,
    dt: number,
    elapsedTime: number,
    paused: boolean
  ): void {
    if (!this.unlocked) return;

    // Anchor near explorer's right-rear shoulder
    const rightX = Math.cos(playerFacingYaw);
    const rightZ = -Math.sin(playerFacingYaw);
    const fwdX = Math.sin(playerFacingYaw);
    const fwdZ = Math.cos(playerFacingYaw);

    const orbitAngle = elapsedTime * 1.15;
    const shoulderX = playerPos.x + rightX * (1.15 + Math.sin(orbitAngle) * 0.24) - fwdX * (0.42 + Math.cos(orbitAngle) * 0.22);
    const shoulderY = playerPos.y + 2.25 + Math.sin(elapsedTime * 2.6) * 0.16;
    const shoulderZ = playerPos.z + rightZ * (1.15 + Math.sin(orbitAngle) * 0.24) - fwdZ * (0.42 + Math.cos(orbitAngle) * 0.22);

    if (!this.initializedPos) {
      this.pos.set(shoulderX, shoulderY, shoulderZ);
      this.yaw = playerFacingYaw;
      this.initializedPos = true;
    }

    if (!paused) {
      if (this.senseChimeCooldown > 0) this.senseChimeCooldown = Math.max(0, this.senseChimeCooldown - dt);
      if (this.combatCooldown > 0) this.combatCooldown = Math.max(0, this.combatCooldown - dt);

      // --- Priority 1: Combat Assist (every 10s swoop -> light damage + 1.5s cyan stun) ---
      if (this.mode !== 'combat_swoop' && this.mode !== 'combat_return' && this.combatCooldown <= 0) {
        const enemyId = enemyManager.findNearestCombatEnemy(
          playerPos,
          COMBAT_ASSIST_RANGE,
          this.swoopTargetPos
        );
        if (enemyId >= 0) {
          this.combatTargetId = enemyId;
          this.swoopStartPos.copy(this.pos);
          this.mode = 'combat_swoop';
          this.modeTimer = 0;
          this.combatCooldown = COMBAT_ASSIST_COOLDOWN;
          audio.playOwlSwoop();
        }
      }

      // --- Priority 2: Treasure Sense (Shard or Chest within 28m) ---
      if (this.mode === 'orbit') {
        this.senseScanTimer -= dt;
        if (this.senseScanTimer <= 0) {
          this.senseScanTimer = 0.45;
          const shardId = windShards.getNearestUncollectedWithin(
            playerPos,
            TREASURE_SENSE_RADIUS,
            this.tmpShardPos
          );
          const chestId = treasureChests.getNearestUnopenedWithin(
            playerPos,
            TREASURE_SENSE_RADIUS,
            this.tmpChestPos
          );

          let chosenKey = -1;
          if (shardId >= 0 && chestId >= 0) {
            const dShardSq = playerPos.distanceToSquared(this.tmpShardPos);
            const dChestSq = playerPos.distanceToSquared(this.tmpChestPos);
            if (dShardSq <= dChestSq) {
              chosenKey = shardId;
              this.guideTargetPos.copy(this.tmpShardPos);
            } else {
              chosenKey = 1000 + chestId;
              this.guideTargetPos.copy(this.tmpChestPos);
            }
          } else if (shardId >= 0) {
            chosenKey = shardId;
            this.guideTargetPos.copy(this.tmpShardPos);
          } else if (chestId >= 0) {
            chosenKey = 1000 + chestId;
            this.guideTargetPos.copy(this.tmpChestPos);
          }

          if (chosenKey >= 0 && (chosenKey !== this.lastAlertedKey || this.senseChimeCooldown <= 0)) {
            this.lastAlertedKey = chosenKey;
            this.senseChimeCooldown = TREASURE_RECHIME_COOLDOWN;
            this.mode = 'treasure_guide';
            this.modeTimer = 2.5;
            audio.playOwlChime();
            nativeBridge.hapticLight();
          }
        }
      }

      // --- State Motion ---
      if (this.mode === 'combat_swoop') {
        this.modeTimer += dt;
        const swoopDuration = 0.42;
        const t = clamp(this.modeTimer / swoopDuration, 0, 1);
        const ease = t * t * (3 - 2 * t);
        this.pos.lerpVectors(this.swoopStartPos, this.swoopTargetPos, ease);
        // Dramatic downward dive arc
        this.pos.y += Math.sin(t * Math.PI) * 1.45;

        const dx = this.swoopTargetPos.x - this.swoopStartPos.x;
        const dz = this.swoopTargetPos.z - this.swoopStartPos.z;
        if (dx * dx + dz * dz > 0.01) {
          this.yaw = lerpAngle(this.yaw, Math.atan2(dx, dz), 1 - Math.exp(-18 * dt));
        }

        if (t >= 1) {
          if (this.combatTargetId >= 0) {
            const hit = enemyManager.applyOwlAssistStrike(
              this.combatTargetId,
              playerPos,
              COMBAT_ASSIST_DAMAGE,
              COMBAT_ASSIST_STUN
            );
            if (hit) {
              nativeBridge.hapticLight();
            }
          }
          this.combatTargetId = -1;
          this.mode = 'combat_return';
          this.modeTimer = 0.55;
        }
      } else if (this.mode === 'combat_return') {
        this.modeTimer -= dt;
        this.desiredPos.set(shoulderX, shoulderY + 0.5, shoulderZ);
        this.pos.x = damp(this.pos.x, this.desiredPos.x, 7.5, dt);
        this.pos.y = damp(this.pos.y, this.desiredPos.y, 7.5, dt);
        this.pos.z = damp(this.pos.z, this.desiredPos.z, 7.5, dt);
        const dx = this.desiredPos.x - this.pos.x;
        const dz = this.desiredPos.z - this.pos.z;
        if (dx * dx + dz * dz > 0.04) {
          this.yaw = lerpAngle(this.yaw, Math.atan2(dx, dz), 1 - Math.exp(-10 * dt));
        }
        if (this.modeTimer <= 0) {
          this.mode = 'orbit';
        }
      } else if (this.mode === 'treasure_guide') {
        this.modeTimer -= dt;
        // Fly a short distance (~4.8m) toward the nearby Wind Shard or Treasure Chest
        const tx = this.guideTargetPos.x - playerPos.x;
        const ty = this.guideTargetPos.y - (playerPos.y + 1.5);
        const tz = this.guideTargetPos.z - playerPos.z;
        const dist = Math.max(0.1, Math.hypot(tx, ty, tz));
        const leadDist = Math.min(5.2, Math.max(2.2, dist * 0.45));
        this.desiredPos.set(
          playerPos.x + (tx / dist) * leadDist + Math.cos(elapsedTime * 3.8) * 0.45,
          playerPos.y + 2.4 + (ty / dist) * Math.min(2.5, leadDist * 0.5) + Math.sin(elapsedTime * 5.2) * 0.25,
          playerPos.z + (tz / dist) * leadDist + Math.sin(elapsedTime * 3.8) * 0.45
        );
        this.pos.x = damp(this.pos.x, this.desiredPos.x, 5.2, dt);
        this.pos.y = damp(this.pos.y, this.desiredPos.y, 5.2, dt);
        this.pos.z = damp(this.pos.z, this.desiredPos.z, 5.2, dt);
        this.yaw = lerpAngle(this.yaw, Math.atan2(tx, tz), 1 - Math.exp(-9 * dt));

        if (this.modeTimer <= 0 || dist < 3.2) {
          this.mode = 'orbit';
        }
      } else {
        // Gentle shoulder orbit
        this.desiredPos.set(shoulderX, shoulderY, shoulderZ);
        // Teleport gracefully if player fast-traveled far away
        if (this.pos.distanceToSquared(this.desiredPos) > 40 * 40) {
          this.pos.copy(this.desiredPos);
        } else {
          this.pos.x = damp(this.pos.x, this.desiredPos.x, 5.8, dt);
          this.pos.y = damp(this.pos.y, this.desiredPos.y, 6.2, dt);
          this.pos.z = damp(this.pos.z, this.desiredPos.z, 5.8, dt);
        }
        const vx = this.desiredPos.x - this.pos.x;
        const vz = this.desiredPos.z - this.pos.z;
        const targetYaw = vx * vx + vz * vz > 0.09 ? Math.atan2(vx, vz) : playerFacingYaw;
        this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-7 * dt));
      }

      // Emit soft cyan trail motes
      this.trailEmitTimer += dt;
      const emitStep = this.mode === 'combat_swoop' ? 0.025 : 0.075;
      if (this.trailEmitTimer >= emitStep) {
        this.trailEmitTimer = 0;
        this.emitTrailMote(this.pos.x, this.pos.y, this.pos.z);
      }

      // Decay pooled trail points
      const posAttr = this.trailPoints.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < TRAIL_COUNT; i++) {
        if (this.trailLife[i] <= 0) continue;
        this.trailLife[i] -= dt;
        if (this.trailLife[i] <= 0) {
          this.trailPos[i * 3 + 1] = -999;
        } else {
          this.trailPos[i * 3 + 1] += 0.35 * dt;
        }
      }
      posAttr.needsUpdate = true;
    }

    // Apply transform & gentle flapping wing animation
    this.root.position.copy(this.pos);
    this.root.rotation.set(
      this.mode === 'combat_swoop' ? 0.45 : 0.08,
      this.yaw,
      0
    );

    const flapSpeed = this.mode === 'combat_swoop' ? 22.0 : this.mode === 'treasure_guide' ? 14.0 : 9.2;
    const flapAmp = this.mode === 'combat_swoop' ? 0.72 : 0.48;
    const flap = Math.sin(elapsedTime * flapSpeed) * flapAmp;
    this.leftWingPivot.rotation.z = -flap;
    this.rightWingPivot.rotation.z = flap;
  }
}

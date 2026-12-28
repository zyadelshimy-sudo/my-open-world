import * as THREE from 'three';

export const FREEZE_SHARDS_PER_TARGET = 5;
export const FREEZE_SHARD_SIDES = 5;
export const FREEZE_BURST_DURATION = 0.2;
export const FREEZE_THAW_FADE_DURATION = 0.35;

/**
 * Reusable pooled InstancedMesh rendering 5 angled translucent ice crystal shards
 * bursting up from the base of any frozen target (shared between open-world enemies
 * and Phase 5 Endless Frost Shrine enemies). Zero per-frame heap allocations;
 * 0 draw calls when no target is frozen.
 */
export class FreezeShardPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.ConeGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly maxInstances: number;
  private writeCount = 0;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(parent: THREE.Object3D, maxTargets = 24) {
    this.maxInstances = maxTargets * FREEZE_SHARDS_PER_TARGET;

    // 5-sided sharp crystal spire with pivot anchored cleanly at its base (y = 0)
    this.geometry = new THREE.ConeGeometry(0.24, 1.32, FREEZE_SHARD_SIDES);
    this.geometry.translate(0, 0.66, 0);

    this.material = new THREE.MeshStandardMaterial({
      color: 0x8be8ff,
      emissive: 0x2ae6ff,
      emissiveIntensity: 1.45,
      roughness: 0.16,
      metalness: 0.0,
      flatShading: true,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.maxInstances);
    this.mesh.name = 'FreezeShardPool';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.renderOrder = 4;

    for (let i = 0; i < this.maxInstances; i++) {
      this.mesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    parent.add(this.mesh);
  }

  public beginFrame(): void {
    this.writeCount = 0;
  }

  /**
   * Emits 5 angled crystal shards erupting around a frozen target's base.
   */
  public emitTarget(
    x: number,
    baseY: number,
    z: number,
    radius: number,
    height: number,
    seedId: number,
    freezeElapsed: number,
    frozenRemaining: number
  ): void {
    if (this.writeCount + FREEZE_SHARDS_PER_TARGET > this.maxInstances) return;

    const rawBurst = freezeElapsed / FREEZE_BURST_DURATION;
    const clampedBurst = rawBurst < 0 ? 0 : rawBurst > 1 ? 1 : rawBurst;
    // Fast crisp easeOutCubic upward burst
    const inv = 1 - clampedBurst;
    const burstScale = 1 - inv * inv * inv;

    const thawScale =
      frozenRemaining < FREEZE_THAW_FADE_DURATION
        ? Math.max(0.05, frozenRemaining / FREEZE_THAW_FADE_DURATION)
        : 1.0;

    const heightScaleBase = Math.max(0.7, Math.min(2.1, height / 1.45));
    const ringRadius = Math.max(0.32, radius * 0.78);
    const seedAngle = (seedId * 1.17) % (Math.PI * 2);

    for (let s = 0; s < FREEZE_SHARDS_PER_TARGET; s++) {
      const t = s / FREEZE_SHARDS_PER_TARGET;
      const yaw = seedAngle + t * Math.PI * 2 + (s % 2 === 0 ? 0.12 : -0.14);
      const radialJit = ringRadius * (0.72 + ((s * 3 + seedId) % 3) * 0.14);
      const px = x + Math.sin(yaw) * radialJit;
      const pz = z + Math.cos(yaw) * radialJit;
      const py = baseY - 0.08 + (1 - burstScale) * -0.35;

      // Tilt shards outward away from enemy center like erupting glacier spikes
      const tilt = 0.24 + ((s * 5 + seedId) % 4) * 0.065;
      const hMul = (0.78 + ((s * 7 + seedId) % 5) * 0.115) * heightScaleBase;
      const wMul = (0.85 + ((s * 3 + seedId) % 3) * 0.18) * Math.max(0.85, radius * 0.9);

      this.dummy.position.set(px, py, pz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.rotateX(tilt);
      this.dummy.scale.set(
        wMul * thawScale,
        hMul * burstScale * thawScale,
        wMul * 0.88 * thawScale
      );
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(this.writeCount++, this.dummy.matrix);
    }
  }

  public commit(): void {
    this.mesh.count = this.writeCount;
    this.mesh.visible = this.writeCount > 0;
    if (this.writeCount > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public clearAll(): void {
    this.writeCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
    for (let i = 0; i < this.maxInstances; i++) {
      this.mesh.setMatrixAt(i, this.zeroMatrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}

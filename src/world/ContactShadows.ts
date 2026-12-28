import * as THREE from 'three';

export const CONTACT_SHADOW_CAPACITY = 64;

/**
 * Unified soft grounded contact shadows under explorer, NPCs, chests, and enemies
 * rendered in exactly 1 InstancedMesh draw call with zero per-frame allocations.
 */
export class ContactShadows {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly dummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();
  private writeCount = 0;

  constructor(scene: THREE.Scene, shadowTexture: THREE.Texture) {
    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.geometry.rotateX(-Math.PI / 2);

    this.material = new THREE.MeshBasicMaterial({
      map: shadowTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, CONTACT_SHADOW_CAPACITY);
    this.mesh.name = 'UnifiedContactShadows';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.mesh.visible = false;

    for (let i = 0; i < CONTACT_SHADOW_CAPACITY; i++) {
      this.mesh.setColorAt(i, this.scratchColor.setRGB(1, 1, 1));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    scene.add(this.mesh);
  }

  public beginFrame(): void {
    this.writeCount = 0;
  }

  public emit(x: number, surfaceY: number, z: number, diameter: number, strength = 1.0): void {
    if (this.writeCount >= CONTACT_SHADOW_CAPACITY || strength <= 0.02 || diameter <= 0.05) {
      return;
    }
    const i = this.writeCount++;
    this.dummy.position.set(x, surfaceY + 0.055, z);
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.scale.set(diameter, 1, diameter);
    this.dummy.updateMatrix();
    this.mesh.setMatrixAt(i, this.dummy.matrix);
    // Modulate darkness softly via RGB multiply while keeping transparent texture alpha
    const c = Math.max(0.25, Math.min(1.0, strength));
    this.scratchColor.setRGB(c, c, c);
    this.mesh.setColorAt(i, this.scratchColor);
  }

  public commit(): void {
    this.mesh.count = this.writeCount;
    this.mesh.visible = this.writeCount > 0;
    if (this.writeCount > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}

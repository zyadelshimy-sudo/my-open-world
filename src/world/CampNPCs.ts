import * as THREE from 'three';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z, WATER_LEVEL } from './TerrainNoise';

export type NpcId = 'elowen' | 'rowan';
export type MarkerState = 'available' | 'active' | 'ready' | 'done';

export interface CampNpcInfo {
  id: NpcId;
  name: string;
  role: string;
  position: THREE.Vector3;
  colliderRadius: number;
}

const SPARK_COUNT = 26;

function createMarkerTexture(symbol: string, bg: string, fg: string): THREE.CanvasTexture {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 34, 0, Math.PI * 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(255,250,238,0.9)';
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.font = 'bold 46px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(symbol, size / 2, size / 2 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function buildStylizedNpc(cloakColor: number, tunicColor: number, hairColor: number): THREE.Group {
  const g = new THREE.Group();
  const cloakMat = new THREE.MeshStandardMaterial({ color: cloakColor, roughness: 0.82, flatShading: true });
  const tunicMat = new THREE.MeshStandardMaterial({ color: tunicColor, roughness: 0.8, flatShading: true });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xf0c7a0, roughness: 0.76 });
  const hairMat = new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.88, flatShading: true });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x563925, roughness: 0.9, flatShading: true });

  // Grounded boots & skirt/tunic
  const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.68, 7), bootMat);
  legs.position.y = 0.34;
  legs.castShadow = true;
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.31, 0.72, 7), tunicMat);
  torso.position.y = 0.98;
  torso.castShadow = true;
  const cloak = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.42, 0.65, 7, 1, false, Math.PI * 0.15, Math.PI * 1.7), cloakMat);
  cloak.position.y = 1.02;
  cloak.castShadow = true;

  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.21, 1), skinMat);
  head.position.y = 1.56;
  head.castShadow = true;

  const hair = new THREE.Mesh(new THREE.IcosahedronGeometry(0.23, 0), hairMat);
  hair.scale.set(1.02, 0.88, 1.05);
  hair.position.set(0, 1.63, -0.02);

  g.add(legs, torso, cloak, head, hair);
  return g;
}

/**
 * Places two friendly camp NPCs with lightweight props:
 * - Warden Elowen beside the Watchtower base stairs with a stone campfire (emissive embers + pooled sparks, no PointLight) & signpost.
 * - Scout Rowan at a coastal bluff overlooking the bay with a canvas A-frame tent & supply crates.
 */
export class CampNPCs {
  public readonly npcs: CampNpcInfo[] = [];
  private readonly meshes: Record<NpcId, THREE.Group>;
  private readonly markers: Record<NpcId, THREE.Sprite>;
  private readonly markerTextures: Record<'available' | 'active' | 'ready', THREE.CanvasTexture>;
  private readonly baseY: Record<NpcId, number>;

  // Campfire rising sparks (single draw call, zero PointLights)
  private readonly sparks: THREE.Points;
  private readonly sparkPos: Float32Array;
  private readonly sparkPhase = new Float32Array(SPARK_COUNT);
  private readonly fireOrigin = new THREE.Vector3();
  private readonly embersMat: THREE.MeshStandardMaterial;

  constructor(scene: THREE.Scene, particleTexture: THREE.Texture) {
    this.markerTextures = {
      available: createMarkerTexture('!', '#f2b84b', '#1a222b'),
      active: createMarkerTexture('?', '#58d9f0', '#10212b'),
      ready: createMarkerTexture('✓', '#5df0b4', '#0f2920'),
    };

    // --- 1. Warden Elowen (Watchtower Base Camp) ---
    const elowenX = LANDMARK_X - 5.8;
    const elowenZ = LANDMARK_Z + 10.6;
    const elowenY = Math.max(getTerrainHeight(elowenX, elowenZ), WATER_LEVEL + 1.2);
    const elowenPos = new THREE.Vector3(elowenX, elowenY, elowenZ);
    const elowenMesh = buildStylizedNpc(0x6d8f58, 0x3b4d3f, 0xd8c3a5);
    elowenMesh.position.copy(elowenPos);
    elowenMesh.rotation.y = 0.55;
    scene.add(elowenMesh);

    // Stone campfire ring next to Elowen (no PointLight per RULES.md)
    const fireX = elowenX + 2.3;
    const fireZ = elowenZ + 1.0;
    const fireY = getTerrainHeight(fireX, fireZ);
    this.fireOrigin.set(fireX, fireY, fireZ);

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9b9082, roughness: 0.92, flatShading: true });
    const ringRockGeom = new THREE.DodecahedronGeometry(0.24, 0);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const r = new THREE.Mesh(ringRockGeom, stoneMat);
      r.position.set(fireX + Math.cos(a) * 0.72, fireY + 0.08, fireZ + Math.sin(a) * 0.72);
      r.scale.set(1.1, 0.7, 1.0);
      scene.add(r);
    }

    this.embersMat = new THREE.MeshStandardMaterial({
      color: 0xff7b33,
      emissive: 0xff6a1a,
      emissiveIntensity: 2.2,
      roughness: 0.4,
    });
    const embers = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.56, 0.16, 7), this.embersMat);
    embers.position.set(fireX, fireY + 0.06, fireZ);
    scene.add(embers);

    // Wooden signpost near the tower path
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7d5536, roughness: 0.88, flatShading: true });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.2, 5), woodMat);
    post.position.set(elowenX - 1.7, elowenY + 1.05, elowenZ + 1.8);
    post.castShadow = true;
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.34, 0.08), woodMat);
    board.position.set(elowenX - 1.35, elowenY + 1.85, elowenZ + 1.8);
    board.rotation.y = 0.4;
    scene.add(post, board);

    // Pooled campfire rising sparks
    this.sparkPos = new Float32Array(SPARK_COUNT * 3);
    for (let i = 0; i < SPARK_COUNT; i++) {
      this.sparkPhase[i] = Math.random();
    }
    const sparkGeom = new THREE.BufferGeometry();
    sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    const sparkMat = new THREE.PointsMaterial({
      map: particleTexture,
      color: 0xffc668,
      size: 0.32,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sparks = new THREE.Points(sparkGeom, sparkMat);
    this.sparks.frustumCulled = false;
    scene.add(this.sparks);

    // --- 2. Scout Rowan (Coastal Overlook Camp) ---
    const rowanX = -25;
    const rowanZ = -18;
    const rowanY = Math.max(getTerrainHeight(rowanX, rowanZ), WATER_LEVEL + 1.5);
    const rowanPos = new THREE.Vector3(rowanX, rowanY, rowanZ);
    const rowanMesh = buildStylizedNpc(0x2c8399, 0xd4a46a, 0x4f3524);
    rowanMesh.position.copy(rowanPos);
    rowanMesh.rotation.y = 0.95;
    scene.add(rowanMesh);

    // Small stylized A-frame canvas tent next to Rowan
    const tentX = rowanX - 2.6;
    const tentZ = rowanZ + 1.5;
    const tentY = getTerrainHeight(tentX, tentZ);
    const tentMat = new THREE.MeshStandardMaterial({ color: 0xf0e4ca, roughness: 0.85, flatShading: true });
    const tent = new THREE.Mesh(new THREE.ConeGeometry(1.75, 2.05, 4), tentMat);
    tent.position.set(tentX, tentY + 0.95, tentZ);
    tent.rotation.y = 0.45;
    tent.scale.set(1.1, 1.0, 1.35);
    tent.castShadow = true;
    tent.receiveShadow = true;
    scene.add(tent);

    // Wooden supply crates
    const crateGeom = new THREE.BoxGeometry(0.75, 0.72, 0.75);
    const crate1 = new THREE.Mesh(crateGeom, woodMat);
    crate1.position.set(rowanX - 1.4, rowanY + 0.34, rowanZ - 1.2);
    crate1.rotation.y = 0.25;
    crate1.castShadow = true;
    const crate2 = new THREE.Mesh(crateGeom, woodMat);
    crate2.position.set(rowanX - 1.85, rowanY + 0.28, rowanZ - 0.55);
    crate2.scale.setScalar(0.75);
    crate2.rotation.y = -0.3;
    scene.add(crate1, crate2);

    // Floating quest markers above NPCs
    const elowenMarker = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.markerTextures.available, transparent: true, depthWrite: false })
    );
    elowenMarker.position.set(elowenPos.x, elowenPos.y + 2.45, elowenPos.z);
    elowenMarker.scale.set(0.68, 0.68, 1);
    scene.add(elowenMarker);

    const rowanMarker = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.markerTextures.available, transparent: true, depthWrite: false })
    );
    rowanMarker.position.set(rowanPos.x, rowanPos.y + 2.45, rowanPos.z);
    rowanMarker.scale.set(0.68, 0.68, 1);
    scene.add(rowanMarker);

    this.npcs.push(
      { id: 'elowen', name: 'Warden Elowen', role: 'Watchtower Keeper', position: elowenPos, colliderRadius: 0.62 },
      { id: 'rowan', name: 'Scout Rowan', role: 'Coastal Wayfinder', position: rowanPos, colliderRadius: 0.62 }
    );

    this.meshes = { elowen: elowenMesh, rowan: rowanMesh };
    this.markers = { elowen: elowenMarker, rowan: rowanMarker };
    this.baseY = { elowen: elowenY, rowan: rowanY };
  }

  public setMarkerState(id: NpcId, state: MarkerState): void {
    const sprite = this.markers[id];
    if (state === 'done') {
      sprite.visible = false;
      return;
    }
    sprite.visible = true;
    const mat = sprite.material as THREE.SpriteMaterial;
    const nextTex = this.markerTextures[state];
    if (mat.map !== nextTex) {
      mat.map = nextTex;
      mat.needsUpdate = true;
    }
  }

  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      const dx = position.x - npc.position.x;
      const dz = position.z - npc.position.z;
      const minDist = npc.colliderRadius + playerRadius;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist && distSq > 0.0001) {
        const dist = Math.sqrt(distSq);
        const push = (minDist - dist) / dist;
        position.x += dx * push;
        position.z += dz * push;
      }
    }
  }

  public getNearbyNpc(playerPos: THREE.Vector3, maxDist = 4.5): CampNpcInfo | null {
    const maxDistSq = maxDist * maxDist;
    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      const dx = playerPos.x - npc.position.x;
      const dz = playerPos.z - npc.position.z;
      if (dx * dx + dz * dz <= maxDistSq) {
        return npc;
      }
    }
    return null;
  }

  public update(dt: number, elapsedTime: number, nightFactor: number): void {
    // Subtle idle breathing & marker bob
    this.meshes.elowen.scale.y = 1 + Math.sin(elapsedTime * 2.1) * 0.018;
    this.meshes.rowan.scale.y = 1 + Math.sin(elapsedTime * 2.3 + 1.4) * 0.018;

    this.markers.elowen.position.y = this.baseY.elowen + 2.48 + Math.sin(elapsedTime * 2.8) * 0.1;
    this.markers.rowan.position.y = this.baseY.rowan + 2.48 + Math.sin(elapsedTime * 2.8 + 1.1) * 0.1;

    // Campfire embers pulse brighter at night (still zero PointLights)
    this.embersMat.emissiveIntensity = 1.9 + nightFactor * 1.8 + Math.sin(elapsedTime * 7.5) * 0.35;

    // Rising pooled campfire sparks
    const attr = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < SPARK_COUNT; i++) {
      this.sparkPhase[i] = (this.sparkPhase[i] + dt * (0.42 + (i % 5) * 0.08)) % 1.0;
      const life = this.sparkPhase[i];
      const idx = i * 3;
      const angle = i * 2.3 + elapsedTime * 1.4;
      const swirl = 0.25 + life * 0.38;
      arr[idx] = this.fireOrigin.x + Math.cos(angle) * swirl;
      arr[idx + 1] = this.fireOrigin.y + 0.18 + life * 2.35;
      arr[idx + 2] = this.fireOrigin.z + Math.sin(angle) * swirl;
    }
    attr.needsUpdate = true;
  }
}

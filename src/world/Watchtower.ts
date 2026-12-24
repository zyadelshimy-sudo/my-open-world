import * as THREE from 'three';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z } from './TerrainNoise';

/**
 * Tall stylized stone watchtower landmark visible from spawn.
 * Features warm sandstone tiers, cantilevered lookout crown,
 * glowing turquoise wind-crystal beacon, and a swaying terracotta pennant.
 */
export class Watchtower {
  public readonly group = new THREE.Group();
  public readonly worldPosition = new THREE.Vector3();

  private readonly crystal: THREE.Mesh;
  private readonly pennant: THREE.Mesh;
  private readonly beaconBaseY = 23.8;

  constructor(scene: THREE.Scene) {
    const groundY = getTerrainHeight(LANDMARK_X, LANDMARK_Z);
    this.worldPosition.set(LANDMARK_X, groundY, LANDMARK_Z);
    this.group.position.copy(this.worldPosition);

    const stoneMainMat = new THREE.MeshStandardMaterial({
      color: 0xd9cbb3,
      roughness: 0.9,
      metalness: 0.02,
      flatShading: true,
    });
    const stoneTrimMat = new THREE.MeshStandardMaterial({
      color: 0xa68f78,
      roughness: 0.92,
      metalness: 0.02,
      flatShading: true,
    });
    const darkArchMat = new THREE.MeshStandardMaterial({
      color: 0x3b3532,
      roughness: 0.95,
    });
    const bannerMat = new THREE.MeshStandardMaterial({
      color: 0xc95238, // Warm Sable terracotta pennant
      roughness: 0.8,
      side: THREE.DoubleSide,
    });
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x4ef2e0,
      emissive: 0x1bb8b0,
      emissiveIntensity: 1.35,
      roughness: 0.2,
      metalness: 0.1,
      flatShading: true,
    });

    // Stepped foundation embedded deep into hilltop
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 5.8, 3.6, 8), stoneTrimMat);
    plinth.position.y = 0.6;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    this.group.add(plinth);

    // Tall tapered octagonal sandstone shaft
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.8, 17.0, 8), stoneMainMat);
    shaft.position.y = 10.6;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    this.group.add(shaft);

    // Mid-height decorative stone ring
    const midRing = new THREE.Mesh(new THREE.CylinderGeometry(3.45, 3.55, 0.95, 8), stoneTrimMat);
    midRing.position.y = 10.2;
    midRing.castShadow = true;
    midRing.receiveShadow = true;
    this.group.add(midRing);

    // Cantilevered lookout deck & crown
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 2.8, 2.2, 8), stoneTrimMat);
    deck.position.y = 19.6;
    deck.castShadow = true;
    deck.receiveShadow = true;
    this.group.add(deck);

    // 4 Corner stone spires/pillars around the lookout
    const pillarGeom = new THREE.BoxGeometry(0.75, 3.0, 0.75);
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const pillar = new THREE.Mesh(pillarGeom, stoneMainMat);
      pillar.position.set(Math.cos(a) * 3.1, 21.9, Math.sin(a) * 3.1);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      this.group.add(pillar);
    }

    // Recessed doorway facing spawn
    const doorway = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.8, 0.7), darkArchMat);
    doorway.position.set(-1.3, 3.2, 3.25);
    doorway.rotation.y = -0.38;
    this.group.add(doorway);

    // Floating turquoise beacon crystal above the lookout
    this.crystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.05, 0), crystalMat);
    this.crystal.scale.set(0.85, 1.55, 0.85);
    this.crystal.position.y = this.beaconBaseY;
    this.group.add(this.crystal);

    // Tall flagpole + swaying terracotta pennant
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 5.2, 5), stoneTrimMat);
    pole.position.set(2.8, 23.0, -1.8);
    this.group.add(pole);

    const pennantGeom = new THREE.PlaneGeometry(3.4, 1.05, 1, 1);
    pennantGeom.translate(1.7, 0, 0);
    this.pennant = new THREE.Mesh(pennantGeom, bannerMat);
    this.pennant.position.set(2.8, 24.9, -1.8);
    this.group.add(this.pennant);

    scene.add(this.group);
  }

  public update(elapsedTime: number): void {
    this.crystal.rotation.y = elapsedTime * 0.9;
    this.crystal.position.y = this.beaconBaseY + Math.sin(elapsedTime * 1.8) * 0.35;
    this.pennant.rotation.y = -0.5 + Math.sin(elapsedTime * 2.6) * 0.24;
  }
}

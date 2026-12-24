import * as THREE from 'three';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import {
  FROSTPEAK_X,
  FROSTPEAK_Z,
  getTerrainHeight,
  SUNSTONE_X,
  SUNSTONE_Z,
} from './TerrainNoise';

interface UpdraftColumn {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  mesh: THREE.Mesh;
}

interface PillarCollider {
  x: number;
  z: number;
  radius: number;
}

/**
 * Hero landmarks for the 2 expanded biomes (zero extra PointLights, lightweight meshes):
 * - Sunstone Canyon: Ancient Sun Arch & Ruined Obelisk with glowing sun-stone beacon.
 * - Frostpeak Summit: Frostpeak Shrine overlooking the island + 3 swirling cyan Thermal Updraft Columns.
 */
export class BiomeLandmarks {
  public readonly sunBeaconPos = new THREE.Vector3();
  public readonly frostShrinePos = new THREE.Vector3();

  private readonly sunCrystal: THREE.Mesh;
  private readonly frostCrystal: THREE.Mesh;
  private readonly updrafts: UpdraftColumn[] = [];
  private readonly colliders: PillarCollider[] = [];

  constructor(scene: THREE.Scene, textures: ProceduralTextureSet) {
    // --- 1. Sunstone Canyon: Ancient Sun Arch & Ruined Obelisk ---
    const sunY = getTerrainHeight(SUNSTONE_X, SUNSTONE_Z);
    this.sunBeaconPos.set(SUNSTONE_X, sunY, SUNSTONE_Z);

    const sandstoneMat = new THREE.MeshStandardMaterial({
      color: 0xd48a54,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.14,
      roughness: 0.92,
      flatShading: true,
    });
    const darkSandstoneMat = new THREE.MeshStandardMaterial({
      color: 0xb35a38,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.16,
      roughness: 0.94,
      flatShading: true,
    });
    const sunStoneMat = new THREE.MeshStandardMaterial({
      color: 0xffcf6e,
      emissive: 0xff9426,
      emissiveIntensity: 1.9,
      roughness: 0.25,
      flatShading: true,
    });

    const sunGroup = new THREE.Group();
    sunGroup.position.set(SUNSTONE_X, sunY, SUNSTONE_Z);
    sunGroup.rotation.y = -0.6;

    // Stepped sandstone dais
    const dais = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 8.6, 2.2, 8), darkSandstoneMat);
    dais.position.y = -0.5;
    dais.receiveShadow = true;
    dais.castShadow = true;
    sunGroup.add(dais);

    // Grand Ancient Sun Arch
    const archPierGeom = new THREE.BoxGeometry(1.9, 9.2, 2.1);
    const leftPier = new THREE.Mesh(archPierGeom, sandstoneMat);
    leftPier.position.set(-4.3, 4.4, 0);
    leftPier.castShadow = true;
    leftPier.receiveShadow = true;

    const rightPier = new THREE.Mesh(archPierGeom, sandstoneMat);
    rightPier.position.set(4.3, 4.4, 0);
    rightPier.castShadow = true;
    rightPier.receiveShadow = true;

    const archSpan = new THREE.Mesh(new THREE.TorusGeometry(4.3, 1.05, 6, 14, Math.PI), darkSandstoneMat);
    archSpan.position.set(0, 8.6, 0);
    archSpan.castShadow = true;
    sunGroup.add(leftPier, rightPier, archSpan);

    // Ruined Obelisk beside the arch
    const obelisk = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 1.35, 12.2, 4), sandstoneMat);
    obelisk.position.set(6.2, 5.4, -3.6);
    obelisk.rotation.set(0.06, 0.35, -0.05);
    obelisk.castShadow = true;
    sunGroup.add(obelisk);

    // Floating glowing Sun-Stone beacon inside the arch
    this.sunCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.25, 0), sunStoneMat);
    this.sunCrystal.position.set(0, 5.4, 0);
    sunGroup.add(this.sunCrystal);

    scene.add(sunGroup);

    // Solid colliders for arch piers & obelisk
    this.colliders.push(
      { x: SUNSTONE_X - 3.6, z: SUNSTONE_Z + 2.4, radius: 1.45 },
      { x: SUNSTONE_X + 3.6, z: SUNSTONE_Z - 2.4, radius: 1.45 },
      { x: SUNSTONE_X + 7.2, z: SUNSTONE_Z + 0.5, radius: 1.45 }
    );

    // --- 2. Frostpeak Summit: Alpine Shrine ---
    const frostY = getTerrainHeight(FROSTPEAK_X, FROSTPEAK_Z);
    this.frostShrinePos.set(FROSTPEAK_X, frostY, FROSTPEAK_Z);

    const frostStoneMat = new THREE.MeshStandardMaterial({
      color: 0xc2d2e0,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.12,
      roughness: 0.88,
      flatShading: true,
    });
    const iceBeaconMat = new THREE.MeshStandardMaterial({
      color: 0x8ef5ff,
      emissive: 0x2ec8f0,
      emissiveIntensity: 2.0,
      roughness: 0.18,
      flatShading: true,
    });

    const frostGroup = new THREE.Group();
    frostGroup.position.set(FROSTPEAK_X, frostY, FROSTPEAK_Z);

    const shrineBase = new THREE.Mesh(new THREE.CylinderGeometry(5.8, 7.2, 2.8, 6), frostStoneMat);
    shrineBase.position.y = -0.8;
    shrineBase.receiveShadow = true;
    shrineBase.castShadow = true;
    frostGroup.add(shrineBase);

    const pillarGeom = new THREE.BoxGeometry(1.15, 6.4, 1.15);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const p = new THREE.Mesh(pillarGeom, frostStoneMat);
      p.position.set(Math.cos(a) * 3.8, 3.4, Math.sin(a) * 3.8);
      p.castShadow = true;
      frostGroup.add(p);
      this.colliders.push({
        x: FROSTPEAK_X + Math.cos(a) * 3.8,
        z: FROSTPEAK_Z + Math.sin(a) * 3.8,
        radius: 0.9,
      });
    }

    const capRing = new THREE.Mesh(new THREE.TorusGeometry(3.8, 0.48, 6, 12), frostStoneMat);
    capRing.rotation.x = Math.PI / 2;
    capRing.position.y = 6.7;
    frostGroup.add(capRing);

    this.frostCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.25, 0), iceBeaconMat);
    this.frostCrystal.scale.set(0.78, 1.75, 0.78);
    this.frostCrystal.position.y = 5.2;
    frostGroup.add(this.frostCrystal);

    scene.add(frostGroup);

    // --- 3. Three Swirling Cyan Thermal Updraft Columns ascending Frostpeak ---
    const updraftCoords: Array<[number, number, number]> = [
      [FROSTPEAK_X + 44, FROSTPEAK_Z + 52, 22],
      [FROSTPEAK_X + 26, FROSTPEAK_Z + 32, 24],
      [FROSTPEAK_X + 12, FROSTPEAK_Z + 14, 24],
    ];

    const updraftGeom = new THREE.CylinderGeometry(2.6, 3.4, 1, 10, 1, true);
    updraftGeom.translate(0, 0.5, 0);
    const updraftMat = new THREE.MeshBasicMaterial({
      color: 0x8efaf5,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    for (const [ux, uz, uh] of updraftCoords) {
      const uy = getTerrainHeight(ux, uz);
      const mesh = new THREE.Mesh(updraftGeom, updraftMat);
      mesh.position.set(ux, uy - 0.5, uz);
      mesh.scale.set(1, uh, 1);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 3;
      scene.add(mesh);

      this.updrafts.push({ x: ux, y: uy, z: uz, radius: 3.6, height: uh, mesh });
    }
  }

  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const dx = position.x - c.x;
      const dz = position.z - c.z;
      const minDist = c.radius + playerRadius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const push = (minDist - d) / d;
        position.x += dx * push;
        position.z += dz * push;
      }
    }
  }

  /**
   * Returns upward thermal lift velocity if the player is inside one of the 3 Frostpeak updrafts.
   */
  public getUpdraftLift(playerPos: THREE.Vector3): number {
    for (let i = 0; i < this.updrafts.length; i++) {
      const u = this.updrafts[i];
      if (playerPos.y < u.y - 1 || playerPos.y > u.y + u.height) continue;
      const dx = playerPos.x - u.x;
      const dz = playerPos.z - u.z;
      if (dx * dx + dz * dz <= u.radius * u.radius) {
        return 10.5;
      }
    }
    return 0;
  }

  public update(playerPos: THREE.Vector3, elapsedTime: number, nightFactor: number): void {
    this.sunCrystal.rotation.y = elapsedTime * 0.8;
    this.sunCrystal.position.y = 5.4 + Math.sin(elapsedTime * 1.9) * 0.4;
    (this.sunCrystal.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.9 + nightFactor * 1.6;

    this.frostCrystal.rotation.y = -elapsedTime * 0.9;
    this.frostCrystal.position.y = 5.2 + Math.sin(elapsedTime * 2.1 + 1.0) * 0.38;
    (this.frostCrystal.material as THREE.MeshStandardMaterial).emissiveIntensity = 2.0 + nightFactor * 1.6;

    // Spin & distance-cull updraft columns for smooth mobile FPS
    for (let i = 0; i < this.updrafts.length; i++) {
      const u = this.updrafts[i];
      const distSq = (playerPos.x - u.x) ** 2 + (playerPos.z - u.z) ** 2;
      const vis = distSq < 180 * 180;
      u.mesh.visible = vis;
      if (vis) {
        u.mesh.rotation.y = elapsedTime * (1.8 + i * 0.3);
      }
    }
  }
}

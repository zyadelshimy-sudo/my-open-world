import * as THREE from 'three';
import { freezeStaticObject, mergeStaticGeometries, type StaticGeomPart } from '../core/GeometryMerge';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { createUpdraftMaterial } from '../shaders/updraftShader';
import { applyHeightFogAndGrade } from '../shaders/atmosphereGrade';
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

const RINGS_PER_UPDRAFT = 3;
const EFFECT_CULL_DIST_SQ = 110 * 110;
const LANDMARK_CULL_DIST_SQ = 165 * 165;

/**
 * Hero landmarks for the 2 expanded biomes (zero extra PointLights, merged static meshes):
 * - Sunstone Canyon: Ancient Sun Arch & Ruined Obelisk with glowing sun-stone beacon.
 * - Frostpeak Summit: Frostpeak Shrine overlooking the island + 3 swirling cyan Thermal Updraft Columns
 *   using a vertical-fade shader (0 opacity at top/bottom, ~0.18 peak center) and 3 rising wind rings each.
 */
export class BiomeLandmarks {
  public readonly sunBeaconPos = new THREE.Vector3();
  public readonly obeliskTopPos = new THREE.Vector3();
  public readonly frostShrinePos = new THREE.Vector3();

  private readonly sunGroup: THREE.Group;
  private readonly frostGroup: THREE.Group;
  private readonly sunCrystal: THREE.Mesh;
  private readonly frostCrystal: THREE.Mesh;
  private readonly updrafts: UpdraftColumn[] = [];
  private readonly updraftUniforms: { uTime: { value: number }; uNightFactor: { value: number } };
  private readonly windRings: THREE.InstancedMesh;
  private readonly colliders: PillarCollider[] = [];

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly ringDummy = new THREE.Object3D();
  private readonly ringColor = new THREE.Color();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(scene: THREE.Object3D, textures: ProceduralTextureSet) {
    const dummy = new THREE.Object3D();
    const bakeMatrix = (px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0): THREE.Matrix4 => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    };

    // --- 1. Sunstone Canyon: Ancient Sun Arch & Ruined Obelisk (merged by material) ---
    const sunY = getTerrainHeight(SUNSTONE_X, SUNSTONE_Z);
    this.sunBeaconPos.set(SUNSTONE_X, sunY, SUNSTONE_Z);

    const sandstoneMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.sunstoneMap,
      normalMap: textures.sunstoneNormal,
      aoMap: textures.sunstoneAoRough,
      aoMapIntensity: 0.82,
      roughnessMap: textures.sunstoneAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    const darkSandstoneMat = new THREE.MeshStandardMaterial({
      color: 0xd8a888,
      map: textures.sunstoneMap,
      normalMap: textures.sunstoneNormal,
      aoMap: textures.sunstoneAoRough,
      aoMapIntensity: 0.85,
      roughnessMap: textures.sunstoneAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    applyHeightFogAndGrade(sandstoneMat, { groundMoss: true, mossHeight: 2.2 });
    applyHeightFogAndGrade(darkSandstoneMat, { groundMoss: true, mossHeight: 2.0 });
    const sunStoneMat = new THREE.MeshStandardMaterial({
      color: 0xffcf6e,
      emissive: 0xff9426,
      emissiveIntensity: 1.55,
      roughness: 0.25,
      metalness: 0.0,
      flatShading: true,
    });

    this.sunGroup = new THREE.Group();
    const sunGroup = this.sunGroup;
    sunGroup.position.set(SUNSTONE_X, sunY, SUNSTONE_Z);
    sunGroup.rotation.y = -0.6;

    const daisGeom = new THREE.CylinderGeometry(7.2, 8.6, 2.2, 8);
    const archSpanGeom = new THREE.TorusGeometry(4.3, 1.05, 6, 14, Math.PI);
    const darkSunMesh = new THREE.Mesh(
      mergeStaticGeometries([
        { geometry: daisGeom, matrix: bakeMatrix(0, -0.5, 0) },
        { geometry: archSpanGeom, matrix: bakeMatrix(0, 8.6, 0) },
      ]),
      darkSandstoneMat
    );
    darkSunMesh.castShadow = false;
    darkSunMesh.receiveShadow = true;
    freezeStaticObject(darkSunMesh);
    daisGeom.dispose();
    archSpanGeom.dispose();

    const archPierGeom = new THREE.BoxGeometry(1.9, 9.2, 2.1);
    const obeliskGeom = new THREE.CylinderGeometry(0.55, 1.35, 12.2, 4);
    const lightSunMesh = new THREE.Mesh(
      mergeStaticGeometries([
        { geometry: archPierGeom, matrix: bakeMatrix(-4.3, 4.4, 0) },
        { geometry: archPierGeom, matrix: bakeMatrix(4.3, 4.4, 0) },
        { geometry: obeliskGeom, matrix: bakeMatrix(6.2, 5.4, -3.6, 0.06, 0.35, -0.05) },
      ]),
      sandstoneMat
    );
    lightSunMesh.castShadow = false;
    lightSunMesh.receiveShadow = true;
    freezeStaticObject(lightSunMesh);
    archPierGeom.dispose();
    obeliskGeom.dispose();

    sunGroup.add(darkSunMesh, lightSunMesh);

    // Compute exact world position of the obelisk summit for the Solar Crown Shard puzzle
    sunGroup.updateMatrixWorld(true);
    this.obeliskTopPos.set(6.2, 11.7, -3.6).applyMatrix4(sunGroup.matrixWorld);

    // Floating glowing Sun-Stone beacon inside the arch
    this.sunCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.25, 0), sunStoneMat);
    this.sunCrystal.position.set(0, 5.4, 0);
    sunGroup.add(this.sunCrystal);

    freezeStaticObject(sunGroup);
    sunGroup.updateMatrixWorld(true);
    scene.add(sunGroup);

    // Solid colliders for arch piers & obelisk
    this.colliders.push(
      { x: SUNSTONE_X - 3.6, z: SUNSTONE_Z + 2.4, radius: 1.45 },
      { x: SUNSTONE_X + 3.6, z: SUNSTONE_Z - 2.4, radius: 1.45 },
      { x: SUNSTONE_X + 7.2, z: SUNSTONE_Z + 0.5, radius: 1.45 }
    );

    // --- 2. Frostpeak Summit: Alpine Shrine (merged into 1 static stone draw call) ---
    const frostY = getTerrainHeight(FROSTPEAK_X, FROSTPEAK_Z);
    this.frostShrinePos.set(FROSTPEAK_X, frostY, FROSTPEAK_Z);

    const frostStoneMat = new THREE.MeshStandardMaterial({
      color: 0xb0c2d2,
      map: textures.cliffMap,
      normalMap: textures.cliffNormal,
      aoMap: textures.cliffAoRough,
      aoMapIntensity: 0.85,
      roughnessMap: textures.cliffAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    applyHeightFogAndGrade(frostStoneMat, { groundMoss: false });
    const iceBeaconMat = new THREE.MeshStandardMaterial({
      color: 0x8ef5ff,
      emissive: 0x2ec8f0,
      emissiveIntensity: 1.65,
      roughness: 0.18,
      metalness: 0.0,
      flatShading: true,
    });

    this.frostGroup = new THREE.Group();
    const frostGroup = this.frostGroup;
    frostGroup.position.set(FROSTPEAK_X, frostY, FROSTPEAK_Z);

    const shrineBaseGeom = new THREE.CylinderGeometry(5.8, 7.2, 2.8, 6);
    const pillarGeom = new THREE.BoxGeometry(1.15, 6.4, 1.15);
    const capRingGeom = new THREE.TorusGeometry(3.8, 0.48, 6, 12);

    const frostStoneParts: StaticGeomPart[] = [
      { geometry: shrineBaseGeom, matrix: bakeMatrix(0, -0.8, 0) },
      { geometry: capRingGeom, matrix: bakeMatrix(0, 6.7, 0, Math.PI / 2, 0, 0) },
    ];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      frostStoneParts.push({
        geometry: pillarGeom,
        matrix: bakeMatrix(Math.cos(a) * 3.8, 3.4, Math.sin(a) * 3.8),
      });
      this.colliders.push({
        x: FROSTPEAK_X + Math.cos(a) * 3.8,
        z: FROSTPEAK_Z + Math.sin(a) * 3.8,
        radius: 0.9,
      });
    }

    const frostShrineMesh = new THREE.Mesh(mergeStaticGeometries(frostStoneParts), frostStoneMat);
    frostShrineMesh.castShadow = false;
    frostShrineMesh.receiveShadow = true;
    freezeStaticObject(frostShrineMesh);
    shrineBaseGeom.dispose();
    pillarGeom.dispose();
    capRingGeom.dispose();
    frostGroup.add(frostShrineMesh);

    this.frostCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.25, 0), iceBeaconMat);
    this.frostCrystal.scale.set(0.78, 1.75, 0.78);
    this.frostCrystal.position.y = 5.2;
    frostGroup.add(this.frostCrystal);

    freezeStaticObject(frostGroup);
    frostGroup.updateMatrixWorld(true);
    scene.add(frostGroup);

    // --- 3. Three Open-Ended Vertical-Fade Thermal Updraft Columns + Rising Wind Rings ---
    const updraftCoords: Array<[number, number, number]> = [
      [FROSTPEAK_X + 44, FROSTPEAK_Z + 52, 22],
      [FROSTPEAK_X + 26, FROSTPEAK_Z + 32, 24],
      [FROSTPEAK_X + 12, FROSTPEAK_Z + 14, 24],
    ];

    const updraftGeom = new THREE.CylinderGeometry(2.6, 3.4, 1, 14, 1, true);
    updraftGeom.translate(0, 0.5, 0);
    const updraftShader = createUpdraftMaterial();
    this.updraftUniforms = updraftShader.uniforms;

    for (const [ux, uz, uh] of updraftCoords) {
      const uy = getTerrainHeight(ux, uz);
      const mesh = new THREE.Mesh(updraftGeom, updraftShader.material);
      mesh.position.set(ux, uy - 0.5, uz);
      mesh.scale.set(1, uh, 1);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 3;
      mesh.visible = false;
      scene.add(mesh);

      this.updrafts.push({ x: ux, y: uy, z: uz, radius: 3.6, height: uh, mesh });
    }

    // 3 thin animated rising wind rings per updraft column rendered in 1 InstancedMesh draw call
    const ringGeom = new THREE.TorusGeometry(2.15, 0.055, 5, 20);
    ringGeom.rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const totalRings = this.updrafts.length * RINGS_PER_UPDRAFT;
    this.windRings = new THREE.InstancedMesh(ringGeom, ringMat, totalRings);
    this.windRings.frustumCulled = false;
    this.windRings.renderOrder = 4;
    this.windRings.visible = false;
    for (let i = 0; i < totalRings; i++) {
      this.windRings.setMatrixAt(i, this.zeroMatrix);
      this.windRings.setColorAt(i, this.ringColor.setRGB(0, 0, 0));
    }
    this.windRings.instanceMatrix.needsUpdate = true;
    if (this.windRings.instanceColor) this.windRings.instanceColor.needsUpdate = true;
    freezeStaticObject(this.windRings);
    scene.add(this.windRings);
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
    // Distance-cull distant biome landmarks beyond fog horizon (165m) and animate crystals within 110m
    const sdx = playerPos.x - SUNSTONE_X;
    const sdz = playerPos.z - SUNSTONE_Z;
    const sunDistSq = sdx * sdx + sdz * sdz;
    this.sunGroup.visible = sunDistSq <= LANDMARK_CULL_DIST_SQ;
    if (sunDistSq <= EFFECT_CULL_DIST_SQ) {
      this.sunCrystal.rotation.y = elapsedTime * 0.8;
      this.sunCrystal.position.y = 5.4 + Math.sin(elapsedTime * 1.9) * 0.4;
      (this.sunCrystal.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.9 + nightFactor * 1.6;
    }

    const fdx = playerPos.x - FROSTPEAK_X;
    const fdz = playerPos.z - FROSTPEAK_Z;
    const frostDistSq = fdx * fdx + fdz * fdz;
    this.frostGroup.visible = frostDistSq <= LANDMARK_CULL_DIST_SQ;
    if (frostDistSq <= EFFECT_CULL_DIST_SQ) {
      this.frostCrystal.rotation.y = -elapsedTime * 0.9;
      this.frostCrystal.position.y = 5.2 + Math.sin(elapsedTime * 2.1 + 1.0) * 0.38;
      (this.frostCrystal.material as THREE.MeshStandardMaterial).emissiveIntensity = 2.0 + nightFactor * 1.6;
    }

    // Distance-cull thermal updraft columns & wind rings beyond 110m
    let anyVisible = false;
    for (let i = 0; i < this.updrafts.length; i++) {
      const u = this.updrafts[i];
      const dx = playerPos.x - u.x;
      const dz = playerPos.z - u.z;
      const distSq = dx * dx + dz * dz;
      const vis = distSq <= EFFECT_CULL_DIST_SQ;
      u.mesh.visible = vis;

      if (vis) {
        anyVisible = true;
        u.mesh.rotation.y = elapsedTime * (0.45 + i * 0.08);
        for (let r = 0; r < RINGS_PER_UPDRAFT; r++) {
          const idx = i * RINGS_PER_UPDRAFT + r;
          const phase = ((elapsedTime * 0.36 + r / RINGS_PER_UPDRAFT + i * 0.19) % 1 + 1) % 1;
          const yPos = u.y + phase * u.height;
          // Gently taper radius inward as the ring rises, with subtle elliptical spiral wobble
          const radiusScale = 1.18 - phase * 0.34;
          const spinAngle = elapsedTime * 2.6 + r * 2.1 + phase * 6.283;
          const wobbleX = Math.cos(spinAngle) * 0.22;
          const wobbleZ = Math.sin(spinAngle) * 0.22;

          this.ringDummy.position.set(u.x + wobbleX, yPos, u.z + wobbleZ);
          this.ringDummy.rotation.set(
            Math.sin(spinAngle) * 0.14,
            spinAngle,
            Math.cos(spinAngle) * 0.14
          );
          this.ringDummy.scale.set(radiusScale, 1, radiusScale);
          this.ringDummy.updateMatrix();
          this.windRings.setMatrixAt(idx, this.ringDummy.matrix);

          // Smooth fade in at bottom & fade out at top via additive RGB brightness
          const fade = Math.sin(phase * Math.PI);
          const lum = fade * fade * (0.78 + nightFactor * 0.25);
          this.ringColor.setRGB(0.55 * lum, 0.96 * lum, 1.0 * lum);
          this.windRings.setColorAt(idx, this.ringColor);
        }
      } else {
        for (let r = 0; r < RINGS_PER_UPDRAFT; r++) {
          const idx = i * RINGS_PER_UPDRAFT + r;
          this.windRings.setMatrixAt(idx, this.zeroMatrix);
        }
      }
    }

    this.windRings.visible = anyVisible;
    if (anyVisible) {
      this.updraftUniforms.uTime.value = elapsedTime;
      this.updraftUniforms.uNightFactor.value = nightFactor;
      this.windRings.instanceMatrix.needsUpdate = true;
      if (this.windRings.instanceColor) this.windRings.instanceColor.needsUpdate = true;
    }
  }
}

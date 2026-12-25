import * as THREE from 'three';
import { freezeStaticObject, mergeStaticGeometries, type StaticGeomPart } from '../core/GeometryMerge';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z } from './TerrainNoise';

const PLINTH_RADIUS = 5.4;
const PLINTH_TOP_OFFSET = 2.05;
const SHAFT_COLLISION_RADIUS = 3.55;
const STAIR_DIR_ANGLE = Math.atan2(-1.4, 3.6); // Front stairs facing spawn (~south-southwest)
const STAIR_RUN = 3.6;
const STAIR_HALF_WIDTH = 1.65;
const FOUNDATION_BOTTOM_Y = -4.8; // Extends deeply below hilltop slope so base & stairs never float
const BRICK_TILE_METERS = 3.0; // Uniform world-space meters per brick texture tile
const TOWER_ANIM_CULL_DIST_SQ = 110 * 110;

/**
 * Scales box/stair/buttress UVs by real world-space dimensions so masonry bricks
 * match the exact proportions of the main tower walls without stretching.
 * Divides by textureRepeat (3) because stoneMap uses RepeatWrapping (3, 3).
 */
function normalizeBoxBrickUVs(
  geom: THREE.BufferGeometry,
  width: number,
  height: number,
  depth: number,
  texRepeat = 3
): THREE.BufferGeometry {
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  const scale = 1 / (BRICK_TILE_METERS * texRepeat);
  // BoxGeometry face order: +x, -x, +y, -y, +z, -z (4 verts each)
  const faceDims: [number, number][] = [
    [depth, height],
    [depth, height],
    [width, depth],
    [width, depth],
    [width, height],
    [width, height],
  ];
  for (let f = 0; f < 6; f++) {
    const [fw, fh] = faceDims[f];
    const base = f * 4;
    for (let v = 0; v < 4; v++) {
      const i = base + v;
      uv.setXY(i, uv.getX(i) * fw * scale, uv.getY(i) * fh * scale);
    }
  }
  uv.needsUpdate = true;
  return geom;
}

/**
 * Scales cylinder side/cap UVs by real world-space circumference & height so bricks
 * match the main tower walls proportionally across plinth, mid-band, and shafts.
 */
function normalizeCylinderBrickUVs(
  geom: THREE.BufferGeometry,
  avgRadius: number,
  height: number,
  texRepeat = 3
): THREE.BufferGeometry {
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  const norm = geom.attributes.normal as THREE.BufferAttribute;
  const scale = 1 / (BRICK_TILE_METERS * texRepeat);
  const circumference = Math.PI * 2 * avgRadius;
  for (let i = 0; i < uv.count; i++) {
    if (Math.abs(norm.getY(i)) > 0.7) {
      // Top/bottom caps use radial diameter scaling
      uv.setXY(i, uv.getX(i) * avgRadius * 2 * scale, uv.getY(i) * avgRadius * 2 * scale);
    } else {
      uv.setXY(i, uv.getX(i) * circumference * scale, uv.getY(i) * height * scale);
    }
  }
  uv.needsUpdate = true;
  return geom;
}

/**
 * Redesigned stylized stone watchtower landmark with procedural masonry,
 * buttresses, wooden balcony & railing, scalloped terracotta roof,
 * arched doorway with warm glowing lantern interior, and solid player collisions.
 * Static sub-parts are merged by material (5 merged static meshes + 2 animated meshes = 7 draw calls).
 */
export class Watchtower {
  public readonly group = new THREE.Group();
  public readonly worldPosition = new THREE.Vector3();

  private readonly groundY: number;
  private readonly crystal: THREE.Mesh;
  private readonly pennant: THREE.Mesh;
  private readonly lanternGlowMat: THREE.MeshStandardMaterial;
  private readonly shadowCastMeshes: THREE.Mesh[] = [];
  private readonly beaconBaseY = 23.6;

  // Act III Reward: Storm Citadel Seal at Watchtower Summit (zero extra PointLights)
  private readonly stormSealGroup = new THREE.Group();
  private readonly stormSealOuterRing: THREE.Mesh;
  private readonly stormSealInnerRing: THREE.Mesh;
  private readonly stormSealPillar: THREE.Mesh;
  private stormSealAwakened = false;

  // Precomputed stair basis (facing direction pointing outward toward spawn)
  private readonly stairFwdX = Math.sin(STAIR_DIR_ANGLE);
  private readonly stairFwdZ = Math.cos(STAIR_DIR_ANGLE);
  private readonly stairRightX = Math.cos(STAIR_DIR_ANGLE);
  private readonly stairRightZ = -Math.sin(STAIR_DIR_ANGLE);

  constructor(scene: THREE.Scene, textures: ProceduralTextureSet) {
    this.groundY = getTerrainHeight(LANDMARK_X, LANDMARK_Z);
    this.worldPosition.set(LANDMARK_X, this.groundY, LANDMARK_Z);
    this.group.position.copy(this.worldPosition);

    const stoneMainMat = new THREE.MeshStandardMaterial({
      color: 0xe6dac5,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.14,
      roughnessMap: textures.stoneRoughness,
      roughness: 0.9,
      metalness: 0.02,
    });

    const stoneTrimMat = new THREE.MeshStandardMaterial({
      color: 0xb9a38b,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.16,
      roughness: 0.94,
      metalness: 0.02,
    });

    const woodMat = new THREE.MeshStandardMaterial({
      color: 0x9b6d49,
      map: textures.woodMap,
      bumpMap: textures.woodBump,
      bumpScale: 0.06,
      roughness: 0.88,
      metalness: 0.02,
    });

    const roofMat = new THREE.MeshStandardMaterial({
      color: 0xc95e3d,
      map: textures.roofMap,
      bumpMap: textures.roofBump,
      bumpScale: 0.12,
      roughness: 0.82,
      metalness: 0.04,
      flatShading: true,
    });

    // Subtle moonlight / sunlit Fresnel rim highlight so Watchtower architecture pops at night
    applyFresnelRim(stoneMainMat, 0.72);
    applyFresnelRim(stoneTrimMat, 0.65);
    applyFresnelRim(woodMat, 0.55);
    applyFresnelRim(roofMat, 0.82);

    const bannerMat = new THREE.MeshStandardMaterial({
      color: 0xd45638,
      roughness: 0.78,
      side: THREE.DoubleSide,
    });

    this.lanternGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffd27a,
      emissive: 0xffa63d,
      emissiveIntensity: 1.9,
      roughness: 0.3,
    });

    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x5ef7e6,
      emissive: 0x1fc4bc,
      emissiveIntensity: 1.4,
      roughness: 0.2,
      metalness: 0.1,
      flatShading: true,
    });

    const stoneMainParts: StaticGeomPart[] = [];
    const stoneTrimParts: StaticGeomPart[] = [];
    const woodParts: StaticGeomPart[] = [];
    const glowParts: StaticGeomPart[] = [];
    const disposableGeoms: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();

    const pushPart = (
      bucket: StaticGeomPart[],
      geom: THREE.BufferGeometry,
      px: number,
      py: number,
      pz: number,
      rx = 0,
      ry = 0,
      rz = 0,
      parentMat?: THREE.Matrix4
    ): void => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      const mat = dummy.matrix.clone();
      if (parentMat) mat.premultiply(parentMat);
      bucket.push({ geometry: geom, matrix: mat });
    };

    // 1. Broad stepped stone foundation embedded deeply below the hilltop slope
    const plinthLowerTop = PLINTH_TOP_OFFSET - 0.65;
    const plinthLowerH = plinthLowerTop - FOUNDATION_BOTTOM_Y;
    const plinthLowerGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(PLINTH_RADIUS + 0.35, PLINTH_RADIUS + 1.45, plinthLowerH, 8),
      PLINTH_RADIUS + 0.9,
      plinthLowerH
    );
    disposableGeoms.push(plinthLowerGeom);
    pushPart(stoneTrimParts, plinthLowerGeom, 0, FOUNDATION_BOTTOM_Y + plinthLowerH * 0.5, 0);

    const plinthDeckH = 0.85;
    const plinthDeckGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(PLINTH_RADIUS, PLINTH_RADIUS + 0.22, plinthDeckH, 8),
      PLINTH_RADIUS + 0.1,
      plinthDeckH
    );
    disposableGeoms.push(plinthDeckGeom);
    pushPart(stoneMainParts, plinthDeckGeom, 0, PLINTH_TOP_OFFSET - plinthDeckH * 0.5, 0);

    // 2. Front stone staircase anchored deeply into the hillside slope (never floats!)
    const stairSteps = 7;
    const stepWidth = STAIR_HALF_WIDTH * 2;
    const stepDepth = STAIR_RUN / stairSteps + 0.26;
    for (let s = 0; s < stairSteps; s++) {
      const t = s / (stairSteps - 1);
      const stepDist = PLINTH_RADIUS + STAIR_RUN - 0.25 - t * (STAIR_RUN - 0.45);
      const stepTopY = (0.14 + t * 0.86) * PLINTH_TOP_OFFSET;
      const stepH = stepTopY - FOUNDATION_BOTTOM_Y;
      const stepGeom = normalizeBoxBrickUVs(
        new THREE.BoxGeometry(stepWidth, stepH, stepDepth),
        stepWidth,
        stepH,
        stepDepth
      );
      disposableGeoms.push(stepGeom);
      pushPart(
        stoneTrimParts,
        stepGeom,
        this.stairFwdX * stepDist,
        FOUNDATION_BOTTOM_Y + stepH * 0.5,
        this.stairFwdZ * stepDist,
        0,
        STAIR_DIR_ANGLE,
        0
      );
    }

    // 3. Tiered octagonal stone shaft (lower wider tier + upper slightly narrower tier)
    const lowerShaftH = 8.2;
    const lowerShaftGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(2.9, 3.55, lowerShaftH, 8),
      3.22,
      lowerShaftH
    );
    disposableGeoms.push(lowerShaftGeom);
    pushPart(stoneMainParts, lowerShaftGeom, 0, PLINTH_TOP_OFFSET + 4.1, 0);

    const midBandH = 0.85;
    const midBandGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(3.25, 3.35, midBandH, 8),
      3.3,
      midBandH
    );
    disposableGeoms.push(midBandGeom);
    pushPart(stoneTrimParts, midBandGeom, 0, PLINTH_TOP_OFFSET + 8.3, 0);

    const upperShaftH = 6.2;
    const upperShaftGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(2.55, 2.9, upperShaftH, 8),
      2.72,
      upperShaftH
    );
    disposableGeoms.push(upperShaftGeom);
    pushPart(stoneMainParts, upperShaftGeom, 0, PLINTH_TOP_OFFSET + 11.7, 0);

    // 4. Tapered architectural stone buttresses with normalized brick UVs
    const buttressW = 0.9;
    const buttressH = 6.8;
    const buttressD = 1.35;
    const buttressGeom = normalizeBoxBrickUVs(
      new THREE.BoxGeometry(buttressW, buttressH, buttressD),
      buttressW,
      buttressH,
      buttressD
    );
    disposableGeoms.push(buttressGeom);
    for (let i = 0; i < 4; i++) {
      const a = STAIR_DIR_ANGLE + Math.PI * 0.32 + (i * Math.PI) / 2;
      pushPart(
        stoneTrimParts,
        buttressGeom,
        Math.sin(a) * 3.25,
        PLINTH_TOP_OFFSET + 2.9,
        Math.cos(a) * 3.25,
        0.12,
        a,
        0
      );
    }

    // 5. Arched doorway with stone surround and warm glowing interior lantern
    dummy.position.set(this.stairFwdX * 3.28, PLINTH_TOP_OFFSET, this.stairFwdZ * 3.28);
    dummy.rotation.set(0, STAIR_DIR_ANGLE, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    const doorMat4 = dummy.matrix.clone();

    const pierGeom = normalizeBoxBrickUVs(new THREE.BoxGeometry(0.46, 2.45, 0.85), 0.46, 2.45, 0.85);
    disposableGeoms.push(pierGeom);
    pushPart(stoneTrimParts, pierGeom, -0.92, 1.22, 0.08, 0, 0, 0, doorMat4);
    pushPart(stoneTrimParts, pierGeom, 0.92, 1.22, 0.08, 0, 0, 0, doorMat4);

    const archCrownGeom = new THREE.TorusGeometry(0.92, 0.28, 6, 12, Math.PI);
    disposableGeoms.push(archCrownGeom);
    pushPart(stoneTrimParts, archCrownGeom, 0, 2.38, 0.16, 0, 0, 0, doorMat4);

    const interiorBackGeom = new THREE.BoxGeometry(1.5, 2.35, 0.35);
    disposableGeoms.push(interiorBackGeom);
    pushPart(glowParts, interiorBackGeom, 0, 1.18, -0.08, 0, 0, 0, doorMat4);

    const interiorArchTopGeom = new THREE.CylinderGeometry(0.75, 0.75, 0.35, 10, 1, false, 0, Math.PI);
    disposableGeoms.push(interiorArchTopGeom);
    pushPart(glowParts, interiorArchTopGeom, 0, 2.32, -0.08, Math.PI / 2, 0, Math.PI / 2, doorMat4);

    const lanternFrameGeom = new THREE.BoxGeometry(0.32, 0.42, 0.32);
    disposableGeoms.push(lanternFrameGeom);
    pushPart(woodParts, lanternFrameGeom, 0, 2.9, 0.62, 0, 0, 0, doorMat4);

    const lanternBulbGeom = new THREE.OctahedronGeometry(0.16, 0);
    disposableGeoms.push(lanternBulbGeom);
    pushPart(glowParts, lanternBulbGeom, 0, 2.75, 0.62, 0, 0, 0, doorMat4);

    // Warm point light softly illuminating the front steps (lightweight, no shadows)
    const doorLight = new THREE.PointLight(0xffb454, 14, 12, 1.8);
    doorLight.position.set(this.stairFwdX * 4.4, PLINTH_TOP_OFFSET + 2.4, this.stairFwdZ * 4.4);
    freezeStaticObject(doorLight);
    this.group.add(doorLight);

    // 6. Cantilevered wooden lookout balcony + timber railing + corner posts
    const balconyY = PLINTH_TOP_OFFSET + 14.8;
    const balconyFloorGeom = new THREE.CylinderGeometry(4.05, 3.65, 0.65, 8);
    disposableGeoms.push(balconyFloorGeom);
    pushPart(woodParts, balconyFloorGeom, 0, balconyY, 0);

    const railRingGeom = new THREE.TorusGeometry(3.85, 0.1, 6, 16);
    disposableGeoms.push(railRingGeom);
    pushPart(woodParts, railRingGeom, 0, balconyY + 1.05, 0, Math.PI / 2, 0, 0);

    const postGeom = new THREE.BoxGeometry(0.24, 3.6, 0.24);
    disposableGeoms.push(postGeom);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      pushPart(woodParts, postGeom, Math.sin(a) * 3.65, balconyY + 1.9, Math.cos(a) * 3.65);
    }

    // Flagpole merged into wood mesh
    const poleGeom = new THREE.CylinderGeometry(0.06, 0.09, 4.6, 5);
    disposableGeoms.push(poleGeom);
    pushPart(woodParts, poleGeom, 3.2, balconyY + 2.5, -1.9);

    // Roof finial merged into stone trim mesh
    const finialGeom = new THREE.CylinderGeometry(0.1, 0.22, 1.5, 6);
    disposableGeoms.push(finialGeom);
    pushPart(stoneTrimParts, finialGeom, 0, balconyY + 7.7, 0);

    // Build merged static meshes (1 draw call per material)
    const stoneMainMesh = new THREE.Mesh(mergeStaticGeometries(stoneMainParts), stoneMainMat);
    stoneMainMesh.castShadow = false;
    stoneMainMesh.receiveShadow = true;
    freezeStaticObject(stoneMainMesh);

    const stoneTrimMesh = new THREE.Mesh(mergeStaticGeometries(stoneTrimParts), stoneTrimMat);
    stoneTrimMesh.castShadow = false;
    stoneTrimMesh.receiveShadow = true;
    freezeStaticObject(stoneTrimMesh);

    const woodMesh = new THREE.Mesh(mergeStaticGeometries(woodParts), woodMat);
    woodMesh.castShadow = false;
    woodMesh.receiveShadow = true;
    freezeStaticObject(woodMesh);

    const glowMesh = new THREE.Mesh(mergeStaticGeometries(glowParts), this.lanternGlowMat);
    glowMesh.castShadow = false;
    glowMesh.receiveShadow = false;
    freezeStaticObject(glowMesh);

    // 7. Scalloped terracotta conical roof
    const roof = new THREE.Mesh(new THREE.ConeGeometry(4.65, 4.4, 8), roofMat);
    roof.position.y = balconyY + 5.1;
    roof.castShadow = false;
    roof.receiveShadow = true;
    freezeStaticObject(roof);

    for (let i = 0; i < disposableGeoms.length; i++) {
      disposableGeoms[i].dispose();
    }

    this.shadowCastMeshes.push(stoneMainMesh, stoneTrimMesh, woodMesh, roof);
    this.group.add(stoneMainMesh, stoneTrimMesh, woodMesh, glowMesh, roof);

    // 8. Floating turquoise wind-crystal beacon above roof (animated)
    this.crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.88, 0), crystalMat);
    this.crystal.scale.set(0.85, 1.5, 0.85);
    this.crystal.position.y = this.beaconBaseY + 2.8;
    this.group.add(this.crystal);

    // 9. Swaying terracotta pennant on lookout balcony (animated)
    const pennantGeom = new THREE.PlaneGeometry(3.2, 0.95, 1, 1);
    pennantGeom.translate(1.6, 0, 0);
    this.pennant = new THREE.Mesh(pennantGeom, bannerMat);
    this.pennant.position.set(3.2, balconyY + 4.3, -1.9);
    this.group.add(this.pennant);

    // 10. Storm Citadel Seal atop Watchtower Summit (awakens upon Act III completion, zero PointLights)
    const sealOuterMat = new THREE.MeshBasicMaterial({
      color: 0xb978ff,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const sealInnerMat = new THREE.MeshBasicMaterial({
      color: 0x64f4ff,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const sealPillarMat = new THREE.MeshBasicMaterial({
      color: 0xa26eff,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    const outerRingG = new THREE.RingGeometry(4.1, 4.65, 24);
    outerRingG.rotateX(-Math.PI / 2);
    this.stormSealOuterRing = new THREE.Mesh(outerRingG, sealOuterMat);
    this.stormSealOuterRing.position.y = PLINTH_TOP_OFFSET + 0.14;
    this.stormSealOuterRing.renderOrder = 4;

    const innerRingG = new THREE.TorusGeometry(3.6, 0.08, 5, 16);
    innerRingG.rotateX(Math.PI / 2);
    this.stormSealInnerRing = new THREE.Mesh(innerRingG, sealInnerMat);
    this.stormSealInnerRing.position.y = PLINTH_TOP_OFFSET + 0.55;
    this.stormSealInnerRing.renderOrder = 4;

    const pillarG = new THREE.CylinderGeometry(1.1, 3.8, 34, 12, 1, true);
    pillarG.translate(0, 17, 0);
    this.stormSealPillar = new THREE.Mesh(pillarG, sealPillarMat);
    this.stormSealPillar.position.y = PLINTH_TOP_OFFSET + 0.1;
    this.stormSealPillar.renderOrder = 3;

    this.stormSealGroup.add(this.stormSealOuterRing, this.stormSealInnerRing, this.stormSealPillar);
    this.stormSealGroup.visible = false;
    this.group.add(this.stormSealGroup);

    freezeStaticObject(this.group);
    this.group.updateMatrixWorld(true);
    scene.add(this.group);
  }

  public setStormSealAwakened(awakened: boolean): void {
    this.stormSealAwakened = awakened;
    this.stormSealGroup.visible = awakened;
  }

  public setCastShadow(enabled: boolean): void {
    for (let i = 0; i < this.shadowCastMeshes.length; i++) {
      this.shadowCastMeshes[i].castShadow = enabled;
    }
  }

  /**
   * Returns the solid walkable height of the watchtower stone base & front staircase
   * at world (x, z), or -Infinity if outside the foundation footprint.
   */
  public getFloorHeight(x: number, z: number): number {
    const dx = x - LANDMARK_X;
    const dz = z - LANDMARK_Z;
    const dist = Math.hypot(dx, dz);

    // Solid circular stone plinth deck
    if (dist <= PLINTH_RADIUS + 0.15) {
      return this.groundY + PLINTH_TOP_OFFSET;
    }

    // Smooth front staircase ramp aligned with the 7 anchored stone steps
    const along = dx * this.stairFwdX + dz * this.stairFwdZ;
    const across = Math.abs(dx * this.stairRightX + dz * this.stairRightZ);
    const stairStart = PLINTH_RADIUS - 0.15;
    const stairEnd = PLINTH_RADIUS + STAIR_RUN + 0.25;
    if (across <= STAIR_HALF_WIDTH + 0.15 && along >= stairStart && along <= stairEnd) {
      const t = 1 - (along - stairStart) / (stairEnd - stairStart);
      return this.groundY + Math.max(0, Math.min(1, t)) * PLINTH_TOP_OFFSET;
    }

    return -Infinity;
  }

  /**
   * Pushes player horizontally outside the watchtower stone shaft and plinth side wall
   * so they can never clip into the foundation or tower stonework.
   */
  public resolveHorizontalCollision(position: THREE.Vector3, playerRadius = 0.45): void {
    const dx = position.x - LANDMARK_X;
    const dz = position.z - LANDMARK_Z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.0001) return;

    const relY = position.y - this.groundY;

    // Collision against the tall stone shaft (always active above deck height)
    const shaftMinDist = SHAFT_COLLISION_RADIUS + playerRadius;
    if (dist < shaftMinDist && relY < 20.0) {
      const push = shaftMinDist / dist;
      position.x = LANDMARK_X + dx * push;
      position.z = LANDMARK_Z + dz * push;
      return;
    }

    // Collision against the lower plinth side wall if not walking up the front stairs
    const across = Math.abs(dx * this.stairRightX + dz * this.stairRightZ);
    const along = dx * this.stairFwdX + dz * this.stairFwdZ;
    const onStairCorridor = across <= 1.65 && along > 0;

    if (!onStairCorridor && relY < PLINTH_TOP_OFFSET - 0.55) {
      const plinthMinDist = PLINTH_RADIUS + playerRadius;
      if (dist < plinthMinDist) {
        const push = plinthMinDist / dist;
        position.x = LANDMARK_X + dx * push;
        position.z = LANDMARK_Z + dz * push;
      }
    }
  }

  public update(playerPos: THREE.Vector3, elapsedTime: number, nightFactor = 0): void {
    const dx = playerPos.x - LANDMARK_X;
    const dz = playerPos.z - LANDMARK_Z;
    const inRange = dx * dx + dz * dz <= TOWER_ANIM_CULL_DIST_SQ;
    this.stormSealGroup.visible = this.stormSealAwakened && inRange;
    if (!inRange) return;

    this.crystal.rotation.y = elapsedTime * 0.9;
    this.crystal.position.y = this.beaconBaseY + 2.8 + Math.sin(elapsedTime * 1.8) * 0.35;
    this.pennant.rotation.y = -0.5 + Math.sin(elapsedTime * 2.6) * 0.24;
    this.lanternGlowMat.emissiveIntensity =
      1.75 + nightFactor * 1.85 + Math.sin(elapsedTime * 4.2) * 0.22;
    const cMat = this.crystal.material as THREE.MeshStandardMaterial;
    cMat.emissiveIntensity = 1.4 + nightFactor * 1.75;

    if (this.stormSealAwakened) {
      this.stormSealOuterRing.rotation.z = elapsedTime * 0.55;
      this.stormSealInnerRing.rotation.y = -elapsedTime * 1.15;
      this.stormSealInnerRing.position.y = PLINTH_TOP_OFFSET + 0.58 + Math.sin(elapsedTime * 2.4) * 0.14;
      this.stormSealPillar.rotation.y = elapsedTime * 0.42;
      (this.stormSealPillar.material as THREE.MeshBasicMaterial).opacity =
        0.16 + nightFactor * 0.1 + Math.sin(elapsedTime * 3.1) * 0.04;
    }
  }
}

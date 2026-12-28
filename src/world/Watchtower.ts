import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { freezeStaticObject, mergeStaticGeometries, type StaticGeomPart } from '../core/GeometryMerge';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { applyHeightFogAndGrade } from '../shaders/atmosphereGrade';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z } from './TerrainNoise';

const PLINTH_RADIUS = 5.4;
const PLINTH_TOP_OFFSET = 2.05;
const SHAFT_COLLISION_RADIUS = 3.55;
export const WATCHTOWER_BALCONY_RADIUS = 6.0;
const BALCONY_Y = PLINTH_TOP_OFFSET + 14.8; // 16.85
export const WATCHTOWER_BALCONY_TOP_OFFSET = BALCONY_Y + 0.35; // 17.20 above hilltop groundY

export const WATCHTOWER_STAIR_ANGLE = Math.atan2(-1.4, 3.6); // Front stairs facing spawn (~south-southwest)
const STAIR_RUN = 3.6;
const STAIR_HALF_WIDTH = 1.65;
const FOUNDATION_BOTTOM_Y = -4.8; // Extends deeply below hilltop slope so base & stairs never float
const BRICK_TILE_METERS = 3.0; // Uniform world-space meters per brick texture tile
const TOWER_ANIM_CULL_DIST_SQ = 130 * 130;

// Clean non-overlapping summit balcony landmark offsets (relative to LANDMARK_X, LANDMARK_Z)
export const SUMMIT_PLUNGE_OFFSET_X = -3.35;
export const SUMMIT_PLUNGE_OFFSET_Z = 3.35;
export const SUMMIT_SEAL_OFFSET_X = 2.85;
export const SUMMIT_SEAL_OFFSET_Z = -2.45;
export const BEACON_STORAGE_KEY = 'windcrest_watchtower_beacon_v1';

/**
 * Scales box/stair/buttress UVs by real world-space dimensions so masonry bricks
 * match the exact proportions of the main tower walls without stretching.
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
      uv.setXY(i, uv.getX(i) * avgRadius * 2 * scale, uv.getY(i) * avgRadius * 2 * scale);
    } else {
      uv.setXY(i, uv.getX(i) * circumference * scale, uv.getY(i) * height * scale);
    }
  }
  uv.needsUpdate = true;
  return geom;
}

/**
 * Interactive stylized stone Watchtower landmark with:
 * - Glowing front archway housing a swirling cyan Wind Elevator up to the Summit Balcony
 * - Spacious walkable Watchtower Summit Balcony (r = 6.0m) with timber railing & open SW glide launch
 * - Central Windcrest Beacon Pedestal + glowing orb + permanent Golden Sky Beam upon activation
 * - Act III Storm Guardian Seal cleanly situated on the NE summit balcony
 * - Zero extra PointLights, merged static geometry for minimal draw calls.
 */
export class Watchtower {
  public readonly group = new THREE.Group();
  public readonly worldPosition = new THREE.Vector3();

  private readonly groundY: number;
  private readonly crystal: THREE.Mesh;
  private readonly pennant: THREE.Mesh;
  private readonly lanternGlowMat: THREE.MeshStandardMaterial;
  private readonly shadowCastMeshes: THREE.Mesh[] = [];
  private readonly beaconSpireBaseY = BALCONY_Y + 9.9;

  // Interactive Wind Elevator inside the glowing archway (1 lightweight additive mesh, zero PointLights)
  private readonly elevatorSpiral: THREE.Mesh;
  private readonly elevatorSpiralMat: THREE.MeshBasicMaterial;
  private elevatorHighlight = 0;

  // Interactive Summit Beacon Pedestal orb + permanent Golden Sky Beam (zero PointLights)
  private readonly beaconOrb: THREE.Mesh;
  private readonly beaconOrbMat: THREE.MeshStandardMaterial;
  private readonly beaconSkyBeam: THREE.Mesh;
  private readonly beaconSkyBeamMat: THREE.MeshBasicMaterial;
  private beaconActivated = false;

  // Act III Reward: Storm Citadel Seal cleanly on NE Watchtower Summit Balcony (zero extra PointLights)
  private readonly stormSealGroup = new THREE.Group();
  private readonly stormSealOuterRing: THREE.Mesh;
  private readonly stormSealInnerRing: THREE.Mesh;
  private readonly stormSealPillar: THREE.Mesh;
  private stormSealAwakened = false;

  // Precomputed stair basis (facing direction pointing outward toward spawn)
  private readonly stairFwdX = Math.sin(WATCHTOWER_STAIR_ANGLE);
  private readonly stairFwdZ = Math.cos(WATCHTOWER_STAIR_ANGLE);
  private readonly stairRightX = Math.cos(WATCHTOWER_STAIR_ANGLE);
  private readonly stairRightZ = -Math.sin(WATCHTOWER_STAIR_ANGLE);

  constructor(scene: THREE.Object3D, textures: ProceduralTextureSet) {
    this.groundY = getTerrainHeight(LANDMARK_X, LANDMARK_Z);
    this.worldPosition.set(LANDMARK_X, this.groundY, LANDMARK_Z);
    this.group.position.copy(this.worldPosition);
    this.beaconActivated = this.loadBeaconState();

    const stoneMainMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: textures.stoneMap,
      normalMap: textures.stoneNormal,
      normalScale: new THREE.Vector2(0.76, 0.76),
      aoMap: textures.stoneAoRough,
      aoMapIntensity: 0.68,
      roughnessMap: textures.stoneAoRough,
      roughness: 1.0,
      metalness: 0.0,
    });

    const woodMat = new THREE.MeshStandardMaterial({
      color: 0x9b6d49,
      map: textures.woodMap,
      normalMap: textures.woodNormal,
      aoMap: textures.woodAoRough,
      aoMapIntensity: 0.78,
      roughnessMap: textures.woodAoRough,
      roughness: 1.0,
      metalness: 0.0,
    });

    const roofMat = new THREE.MeshStandardMaterial({
      color: 0xd97452,
      map: textures.roofMap,
      normalMap: textures.roofNormal,
      aoMap: textures.roofAoRough,
      aoMapIntensity: 0.82,
      roughnessMap: textures.roofAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });

    applyFresnelRim(stoneMainMat, 0.55);
    applyFresnelRim(woodMat, 0.45);
    applyFresnelRim(roofMat, 0.65);
    applyHeightFogAndGrade(stoneMainMat, { groundMoss: true, mossHeight: 3.6 });
    applyHeightFogAndGrade(woodMat, { groundMoss: false });
    applyHeightFogAndGrade(roofMat, { groundMoss: false });

    const bannerMat = new THREE.MeshStandardMaterial({
      color: 0xc94a30,
      roughness: 0.82,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    applyHeightFogAndGrade(bannerMat, { groundMoss: false });

    this.lanternGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffd27a,
      emissive: 0xffa63d,
      emissiveIntensity: 1.45,
      roughness: 0.3,
      metalness: 0.0,
    });

    const crystalMat = new THREE.MeshStandardMaterial({
      color: this.beaconActivated ? 0xffe478 : 0x5ef7e6,
      emissive: this.beaconActivated ? 0xffb830 : 0x1fc4bc,
      emissiveIntensity: this.beaconActivated ? 1.85 : 1.38,
      roughness: 0.2,
      metalness: 0.0,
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

    // 2. Front stone staircase anchored deeply into the hillside slope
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
        WATCHTOWER_STAIR_ANGLE,
        0
      );
    }

    // 3. Tiered octagonal stone shaft terminating cleanly beneath the Summit Balcony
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
      new THREE.CylinderGeometry(2.85, 2.95, upperShaftH, 8),
      2.9,
      upperShaftH
    );
    disposableGeoms.push(upperShaftGeom);
    pushPart(stoneMainParts, upperShaftGeom, 0, PLINTH_TOP_OFFSET + 11.7, 0);

    // 4. Tapered architectural stone buttresses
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
      const a = WATCHTOWER_STAIR_ANGLE + Math.PI * 0.32 + (i * Math.PI) / 2;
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

    // 5. Arched doorway with stone surround, warm lantern, and Wind Elevator chamber
    dummy.position.set(this.stairFwdX * 3.28, PLINTH_TOP_OFFSET, this.stairFwdZ * 3.28);
    dummy.rotation.set(0, WATCHTOWER_STAIR_ANGLE, 0);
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

    // Warm point light softly illuminating the front steps (existing single light, zero extra PointLights)
    const doorLight = new THREE.PointLight(0xffb454, 14, 12, 1.8);
    doorLight.position.set(this.stairFwdX * 4.4, PLINTH_TOP_OFFSET + 2.4, this.stairFwdZ * 4.4);
    freezeStaticObject(doorLight);
    this.group.add(doorLight);

    // 6. Spacious Walkable Watchtower Summit Balcony (r = 6.0m) + stone corbels + open-SW timber railing
    const balconyFloorGeom = new THREE.CylinderGeometry(
      WATCHTOWER_BALCONY_RADIUS,
      WATCHTOWER_BALCONY_RADIUS - 0.55,
      0.7,
      12
    );
    disposableGeoms.push(balconyFloorGeom);
    pushPart(woodParts, balconyFloorGeom, 0, BALCONY_Y, 0);

    // Stone trim skirt under the cantilevered balcony
    const corbelRingGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(WATCHTOWER_BALCONY_RADIUS - 0.4, 3.0, 1.45, 8),
      4.2,
      1.45
    );
    disposableGeoms.push(corbelRingGeom);
    pushPart(stoneTrimParts, corbelRingGeom, 0, BALCONY_Y - 1.05, 0);

    // Low perimeter railing posts & rail segments (leaving SW glide-launch opening clear!)
    const railPostGeom = new THREE.BoxGeometry(0.18, 1.12, 0.18);
    const railBarGeom = new THREE.BoxGeometry(2.85, 0.14, 0.16);
    disposableGeoms.push(railPostGeom, railBarGeom);
    const launchAngle = Math.atan2(SUMMIT_PLUNGE_OFFSET_X, SUMMIT_PLUNGE_OFFSET_Z);
    const segCount = 12;
    for (let i = 0; i < segCount; i++) {
      const a = (i / segCount) * Math.PI * 2;
      const midA = ((i + 0.5) / segCount) * Math.PI * 2;
      let diff = ((midA - launchAngle + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (diff < -Math.PI) diff += Math.PI * 2;
      // Leave wide open SW launch gap for Watchtower Plunge glide gate
      const isLaunchGap = Math.abs(diff) < 0.52;
      pushPart(
        woodParts,
        railPostGeom,
        Math.sin(a) * (WATCHTOWER_BALCONY_RADIUS - 0.24),
        WATCHTOWER_BALCONY_TOP_OFFSET + 0.52,
        Math.cos(a) * (WATCHTOWER_BALCONY_RADIUS - 0.24),
        0,
        a,
        0
      );
      if (!isLaunchGap) {
        pushPart(
          woodParts,
          railBarGeom,
          Math.sin(midA) * (WATCHTOWER_BALCONY_RADIUS - 0.24),
          WATCHTOWER_BALCONY_TOP_OFFSET + 0.96,
          Math.cos(midA) * (WATCHTOWER_BALCONY_RADIUS - 0.24),
          0,
          midA,
          0
        );
      }
    }

    // 6 tall perimeter pavilion columns supporting the elevated terracotta roof cleanly overhead
    const roofPillarGeom = new THREE.CylinderGeometry(0.17, 0.21, 5.4, 6);
    disposableGeoms.push(roofPillarGeom);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.26;
      pushPart(
        woodParts,
        roofPillarGeom,
        Math.sin(a) * 4.55,
        WATCHTOWER_BALCONY_TOP_OFFSET + 2.7,
        Math.cos(a) * 4.55
      );
    }

    // Central Windcrest Beacon Pedestal on the Summit Balcony (merged into stoneTrimParts — 0 extra draw calls!)
    const pedBaseGeom = new THREE.CylinderGeometry(1.02, 1.24, 0.36, 8);
    const pedShaftGeom = new THREE.CylinderGeometry(0.64, 0.84, 0.92, 8);
    const pedCapGeom = new THREE.CylinderGeometry(0.86, 0.7, 0.22, 8);
    disposableGeoms.push(pedBaseGeom, pedShaftGeom, pedCapGeom);
    pushPart(stoneTrimParts, pedBaseGeom, 0, WATCHTOWER_BALCONY_TOP_OFFSET + 0.18, 0);
    pushPart(stoneMainParts, pedShaftGeom, 0, WATCHTOWER_BALCONY_TOP_OFFSET + 0.78, 0);
    pushPart(stoneTrimParts, pedCapGeom, 0, WATCHTOWER_BALCONY_TOP_OFFSET + 1.32, 0);

    // Flagpole on east edge of summit balcony
    const poleGeom = new THREE.CylinderGeometry(0.06, 0.09, 5.2, 5);
    disposableGeoms.push(poleGeom);
    pushPart(woodParts, poleGeom, 4.9, WATCHTOWER_BALCONY_TOP_OFFSET + 2.6, 1.4);

    // Roof finial merged into stone trim mesh
    const finialGeom = new THREE.CylinderGeometry(0.12, 0.26, 1.6, 6);
    disposableGeoms.push(finialGeom);
    pushPart(stoneTrimParts, finialGeom, 0, BALCONY_Y + 9.4, 0);

    // Build merged static meshes (1 draw call per material; stoneMain + stoneTrim unified via vertex colors)
    const tintGeom = (geom: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
      const c = new THREE.Color(hex);
      const count = geom.attributes.position.count;
      const arr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        arr[i * 3] = c.r;
        arr[i * 3 + 1] = c.g;
        arr[i * 3 + 2] = c.b;
      }
      geom.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geom;
    };
    const stoneMainGeom = tintGeom(mergeStaticGeometries(stoneMainParts), 0xe6dac5);
    const stoneTrimGeom = tintGeom(mergeStaticGeometries(stoneTrimParts), 0xb9a38b);
    const unifiedStoneGeom = mergeGeometries([stoneMainGeom, stoneTrimGeom], false) ?? stoneMainGeom;
    if (unifiedStoneGeom !== stoneMainGeom) {
      stoneMainGeom.dispose();
    }
    stoneTrimGeom.dispose();
    unifiedStoneGeom.computeBoundingSphere();

    const stoneMainMesh = new THREE.Mesh(unifiedStoneGeom, stoneMainMat);
    stoneMainMesh.castShadow = false;
    stoneMainMesh.receiveShadow = true;
    freezeStaticObject(stoneMainMesh);

    const woodMesh = new THREE.Mesh(mergeStaticGeometries(woodParts), woodMat);
    woodMesh.castShadow = false;
    woodMesh.receiveShadow = true;
    freezeStaticObject(woodMesh);

    const glowMesh = new THREE.Mesh(mergeStaticGeometries(glowParts), this.lanternGlowMat);
    glowMesh.castShadow = false;
    glowMesh.receiveShadow = false;
    freezeStaticObject(glowMesh);

    // 7. Elevated scalloped terracotta conical roof
    const roof = new THREE.Mesh(new THREE.ConeGeometry(5.55, 4.3, 8), roofMat);
    roof.position.y = BALCONY_Y + 7.25;
    roof.castShadow = false;
    roof.receiveShadow = true;
    freezeStaticObject(roof);

    for (let i = 0; i < disposableGeoms.length; i++) {
      disposableGeoms[i].dispose();
    }

    this.shadowCastMeshes.push(stoneMainMesh, woodMesh, roof);
    this.group.add(stoneMainMesh, woodMesh, glowMesh, roof);

    // 8. Swirling Cyan Wind Elevator Spiral inside the glowing archway (1 draw call, culled when far)
    const spiralOuterG = new THREE.CylinderGeometry(0.68, 0.92, 2.35, 14, 1, true);
    spiralOuterG.translate(0, 1.18, 0);
    const spiralRingA = new THREE.TorusGeometry(0.72, 0.05, 5, 16);
    spiralRingA.rotateX(Math.PI / 2);
    spiralRingA.translate(0, 0.45, 0);
    const spiralRingB = new THREE.TorusGeometry(0.56, 0.045, 5, 16);
    spiralRingB.rotateX(Math.PI / 2);
    spiralRingB.translate(0, 1.25, 0);
    const spiralRingC = new THREE.TorusGeometry(0.42, 0.04, 5, 16);
    spiralRingC.rotateX(Math.PI / 2);
    spiralRingC.translate(0, 1.98, 0);
    const idMat = new THREE.Matrix4();
    const mergedSpiralG = mergeStaticGeometries([
      { geometry: spiralOuterG, matrix: idMat },
      { geometry: spiralRingA, matrix: idMat },
      { geometry: spiralRingB, matrix: idMat },
      { geometry: spiralRingC, matrix: idMat },
    ]);
    spiralOuterG.dispose();
    spiralRingA.dispose();
    spiralRingB.dispose();
    spiralRingC.dispose();

    this.elevatorSpiralMat = new THREE.MeshBasicMaterial({
      color: 0x3ecbe0,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.elevatorSpiral = new THREE.Mesh(mergedSpiralG, this.elevatorSpiralMat);
    this.elevatorSpiral.position.set(this.stairFwdX * 3.85, PLINTH_TOP_OFFSET + 0.05, this.stairFwdZ * 3.85);
    this.elevatorSpiral.renderOrder = 4;
    this.group.add(this.elevatorSpiral);

    // 9. Interactive Beacon Pedestal Glowing Orb (summit center) + Permanent Golden Sky Beam
    this.beaconOrbMat = new THREE.MeshStandardMaterial({
      color: this.beaconActivated ? 0xffe885 : 0x72fff4,
      emissive: this.beaconActivated ? 0xffb830 : 0x26ded2,
      emissiveIntensity: this.beaconActivated ? 1.85 : 1.45,
      roughness: 0.2,
      metalness: 0.0,
      flatShading: true,
    });
    this.beaconOrb = new THREE.Mesh(new THREE.OctahedronGeometry(0.44, 0), this.beaconOrbMat);
    this.beaconOrb.position.set(0, WATCHTOWER_BALCONY_TOP_OFFSET + 1.95, 0);
    this.group.add(this.beaconOrb);

    const beamG = new THREE.CylinderGeometry(0.42, 1.18, 145, 12, 1, true);
    beamG.translate(0, 72.5, 0);
    this.beaconSkyBeamMat = new THREE.MeshBasicMaterial({
      color: 0xffd866,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.beaconSkyBeam = new THREE.Mesh(beamG, this.beaconSkyBeamMat);
    this.beaconSkyBeam.position.set(0, WATCHTOWER_BALCONY_TOP_OFFSET + 1.6, 0);
    this.beaconSkyBeam.renderOrder = 4;
    this.beaconSkyBeam.visible = this.beaconActivated;
    this.group.add(this.beaconSkyBeam);

    // 10. Floating wind-crystal spire above roof (animated)
    this.crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.94, 0), crystalMat);
    this.crystal.scale.set(0.85, 1.5, 0.85);
    this.crystal.position.y = this.beaconSpireBaseY + 1.2;
    this.group.add(this.crystal);

    // 11. Swaying terracotta pennant on summit balcony (animated)
    const pennantGeom = new THREE.PlaneGeometry(3.2, 0.95, 1, 1);
    pennantGeom.translate(1.6, 0, 0);
    this.pennant = new THREE.Mesh(pennantGeom, bannerMat);
    this.pennant.position.set(4.9, WATCHTOWER_BALCONY_TOP_OFFSET + 4.7, 1.4);
    this.group.add(this.pennant);

    // 12. Storm Citadel Seal cleanly on NE Summit Balcony (awakens upon Act III completion, zero PointLights)
    const sealOuterMat = new THREE.MeshBasicMaterial({
      color: 0xb978ff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const sealInnerMat = new THREE.MeshBasicMaterial({
      color: 0x64f4ff,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const sealPillarMat = new THREE.MeshBasicMaterial({
      color: 0xa26eff,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    const outerRingG = new THREE.RingGeometry(1.15, 1.52, 24);
    outerRingG.rotateX(-Math.PI / 2);
    this.stormSealOuterRing = new THREE.Mesh(outerRingG, sealOuterMat);
    this.stormSealOuterRing.position.set(SUMMIT_SEAL_OFFSET_X, WATCHTOWER_BALCONY_TOP_OFFSET + 0.08, SUMMIT_SEAL_OFFSET_Z);
    this.stormSealOuterRing.renderOrder = 4;

    const innerRingG = new THREE.TorusGeometry(0.95, 0.06, 5, 16);
    innerRingG.rotateX(Math.PI / 2);
    this.stormSealInnerRing = new THREE.Mesh(innerRingG, sealInnerMat);
    this.stormSealInnerRing.position.set(SUMMIT_SEAL_OFFSET_X, WATCHTOWER_BALCONY_TOP_OFFSET + 0.45, SUMMIT_SEAL_OFFSET_Z);
    this.stormSealInnerRing.renderOrder = 4;

    const pillarG = new THREE.CylinderGeometry(0.42, 1.28, 22, 10, 1, true);
    pillarG.translate(0, 11, 0);
    this.stormSealPillar = new THREE.Mesh(pillarG, sealPillarMat);
    this.stormSealPillar.position.set(SUMMIT_SEAL_OFFSET_X, WATCHTOWER_BALCONY_TOP_OFFSET + 0.06, SUMMIT_SEAL_OFFSET_Z);
    this.stormSealPillar.renderOrder = 3;

    this.stormSealGroup.add(this.stormSealOuterRing, this.stormSealInnerRing, this.stormSealPillar);
    this.stormSealGroup.visible = false;
    this.group.add(this.stormSealGroup);

    freezeStaticObject(this.group);
    this.group.updateMatrixWorld(true);
    scene.add(this.group);
  }

  public getPlinthFloorY(): number {
    return this.groundY + PLINTH_TOP_OFFSET;
  }

  public getSummitFloorY(): number {
    return this.groundY + WATCHTOWER_BALCONY_TOP_OFFSET;
  }

  /**
   * World position of the stone landing directly in front of the glowing archway Wind Elevator.
   */
  public getElevatorEntryPos(out: THREE.Vector3): THREE.Vector3 {
    return out.set(
      LANDMARK_X + this.stairFwdX * 4.35,
      this.groundY + PLINTH_TOP_OFFSET,
      LANDMARK_Z + this.stairFwdZ * 4.35
    );
  }

  /**
   * Clear walkable arrival spot on the Watchtower Summit Balcony (south-southeast side, facing the Beacon Pedestal).
   */
  public getSummitLandingPos(out: THREE.Vector3): THREE.Vector3 {
    return out.set(
      LANDMARK_X + this.stairFwdX * 3.15,
      this.groundY + WATCHTOWER_BALCONY_TOP_OFFSET,
      LANDMARK_Z + this.stairFwdZ * 3.15
    );
  }

  /**
   * Center of the Summit Beacon Pedestal.
   */
  public getBeaconPedestalPos(out: THREE.Vector3): THREE.Vector3 {
    return out.set(LANDMARK_X, this.groundY + WATCHTOWER_BALCONY_TOP_OFFSET, LANDMARK_Z);
  }

  public isBeaconActivated(): boolean {
    return this.beaconActivated;
  }

  /**
   * Permanently activates the Watchtower Summit Beacon, shooting a golden sky beam from the spire.
   */
  public activateBeacon(): boolean {
    if (this.beaconActivated) return false;
    this.beaconActivated = true;
    this.saveBeaconState();
    this.beaconSkyBeam.visible = true;
    this.beaconOrbMat.color.setHex(0xffe885);
    this.beaconOrbMat.emissive.setHex(0xffb830);
    this.beaconOrbMat.emissiveIntensity = 2.4;
    const cMat = this.crystal.material as THREE.MeshStandardMaterial;
    cMat.color.setHex(0xffe478);
    cMat.emissive.setHex(0xffb830);
    return true;
  }

  /**
   * True when the explorer is standing on the stone landing in front of the glowing Watchtower archway.
   */
  public isPlayerAtElevator(playerPos: THREE.Vector3): boolean {
    const entryX = LANDMARK_X + this.stairFwdX * 4.25;
    const entryZ = LANDMARK_Z + this.stairFwdZ * 4.25;
    const dx = playerPos.x - entryX;
    const dz = playerPos.z - entryZ;
    const relY = playerPos.y - this.groundY;
    return dx * dx + dz * dz <= 4.35 * 4.35 && relY >= 0.9 && relY <= 5.5;
  }

  /**
   * True when the explorer is standing on the Summit Balcony near the Windcrest Beacon Pedestal.
   */
  public isPlayerNearBeacon(playerPos: THREE.Vector3): boolean {
    const dx = playerPos.x - LANDMARK_X;
    const dz = playerPos.z - LANDMARK_Z;
    const relY = playerPos.y - this.groundY;
    return (
      dx * dx + dz * dz <= 4.25 * 4.25 &&
      relY >= WATCHTOWER_BALCONY_TOP_OFFSET - 1.5 &&
      relY <= WATCHTOWER_BALCONY_TOP_OFFSET + 4.5
    );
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
   * Returns the solid walkable height of either the Watchtower Summit Balcony
   * (when player is near/above balcony height) or the stone plinth & front staircase.
   */
  public getFloorHeight(x: number, z: number, currentY = -Infinity): number {
    const dx = x - LANDMARK_X;
    const dz = z - LANDMARK_Z;
    const dist = Math.hypot(dx, dz);

    // 1. Walkable Watchtower Summit Balcony deck
    const summitY = this.groundY + WATCHTOWER_BALCONY_TOP_OFFSET;
    if (dist <= WATCHTOWER_BALCONY_RADIUS + 0.15 && currentY >= summitY - 1.8) {
      return summitY;
    }

    // 2. Solid circular stone plinth deck at tower base
    if (dist <= PLINTH_RADIUS + 0.15) {
      return this.groundY + PLINTH_TOP_OFFSET;
    }

    // 3. Smooth front staircase ramp aligned with the 7 anchored stone steps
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
   * Pushes player horizontally outside the stone shaft, lower plinth side walls,
   * and the central Summit Beacon Pedestal on the upper balcony.
   */
  public resolveHorizontalCollision(position: THREE.Vector3, playerRadius = 0.45): void {
    const dx = position.x - LANDMARK_X;
    const dz = position.z - LANDMARK_Z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.0001) return;

    const relY = position.y - this.groundY;

    // On the Watchtower Summit Balcony: collide cleanly with central Beacon Pedestal only
    if (relY >= WATCHTOWER_BALCONY_TOP_OFFSET - 1.2 && relY < WATCHTOWER_BALCONY_TOP_OFFSET + 5.2) {
      const pedMinDist = 1.08 + playerRadius;
      if (dist < pedMinDist) {
        const push = pedMinDist / dist;
        position.x = LANDMARK_X + dx * push;
        position.z = LANDMARK_Z + dz * push;
      }
      return;
    }

    // Collision against the tall stone shaft below the balcony
    const shaftMinDist = SHAFT_COLLISION_RADIUS + playerRadius;
    if (dist < shaftMinDist && relY < WATCHTOWER_BALCONY_TOP_OFFSET - 1.2) {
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

  public update(playerPos: THREE.Vector3, elapsedTime: number, nightFactor = 0, atElevator = false): void {
    const dx = playerPos.x - LANDMARK_X;
    const dz = playerPos.z - LANDMARK_Z;
    const distSq = dx * dx + dz * dz;

    // Keep permanent golden sky beam visible across the whole island once activated!
    this.beaconSkyBeam.visible = this.beaconActivated;
    if (this.beaconActivated) {
      this.beaconSkyBeam.rotation.y = elapsedTime * 0.32;
      this.beaconSkyBeamMat.opacity = 0.22 + nightFactor * 0.16 + Math.sin(elapsedTime * 2.5) * 0.04;
    }

    const inRange = distSq <= TOWER_ANIM_CULL_DIST_SQ;
    this.stormSealGroup.visible = this.stormSealAwakened && inRange;
    this.elevatorSpiral.visible = distSq <= 68 * 68;
    if (!inRange) return;

    this.crystal.rotation.y = elapsedTime * (this.beaconActivated ? 1.45 : 0.9);
    this.crystal.position.y = this.beaconSpireBaseY + 1.2 + Math.sin(elapsedTime * 1.8) * 0.35;
    this.pennant.rotation.y = -0.5 + Math.sin(elapsedTime * 2.6) * 0.24;
    this.lanternGlowMat.emissiveIntensity =
      1.42 + nightFactor * 0.92 + Math.sin(elapsedTime * 4.2) * 0.16;
    const cMat = this.crystal.material as THREE.MeshStandardMaterial;
    cMat.emissiveIntensity = (this.beaconActivated ? 1.85 : 1.38) + nightFactor * 0.85;

    if (this.elevatorSpiral.visible) {
      const targetHl = atElevator ? 1 : 0;
      this.elevatorHighlight += (targetHl - this.elevatorHighlight) * 0.14;
      this.elevatorSpiral.rotation.y = elapsedTime * (2.2 + this.elevatorHighlight * 2.4);
      const pulse = 1 + Math.sin(elapsedTime * 4.6) * 0.05 + this.elevatorHighlight * 0.12;
      this.elevatorSpiral.scale.set(pulse, 1 + this.elevatorHighlight * 0.14, pulse);
      this.elevatorSpiralMat.opacity =
        0.22 + this.elevatorHighlight * 0.24 + nightFactor * 0.08 + Math.sin(elapsedTime * 5.2) * 0.04;
    }

    const showBeaconOrb = distSq <= 44 * 44 || playerPos.y >= this.groundY + 11.0;
    this.beaconOrb.visible = showBeaconOrb;
    if (showBeaconOrb) {
      this.beaconOrb.rotation.y = elapsedTime * (this.beaconActivated ? 1.8 : 1.0);
      this.beaconOrb.rotation.x = Math.sin(elapsedTime * 1.4) * 0.22;
      this.beaconOrb.position.y = WATCHTOWER_BALCONY_TOP_OFFSET + 1.96 + Math.sin(elapsedTime * 2.6) * 0.12;
      this.beaconOrbMat.emissiveIntensity =
        (this.beaconActivated ? 1.85 : 1.45) + nightFactor * 0.75 + Math.sin(elapsedTime * 3.8) * 0.18;
    }

    if (this.stormSealAwakened) {
      this.stormSealOuterRing.rotation.z = elapsedTime * 0.65;
      this.stormSealInnerRing.rotation.y = -elapsedTime * 1.25;
      this.stormSealInnerRing.position.y =
        WATCHTOWER_BALCONY_TOP_OFFSET + 0.45 + Math.sin(elapsedTime * 2.4) * 0.12;
      this.stormSealPillar.rotation.y = elapsedTime * 0.45;
      (this.stormSealPillar.material as THREE.MeshBasicMaterial).opacity =
        0.18 + nightFactor * 0.12 + Math.sin(elapsedTime * 3.1) * 0.04;
    }
  }

  private loadBeaconState(): boolean {
    try {
      return localStorage.getItem(BEACON_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  private saveBeaconState(): void {
    try {
      localStorage.setItem(BEACON_STORAGE_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  }
}

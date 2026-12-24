import * as THREE from 'three';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z } from './TerrainNoise';

const PLINTH_RADIUS = 5.4;
const PLINTH_TOP_OFFSET = 2.05;
const SHAFT_COLLISION_RADIUS = 3.55;
const STAIR_DIR_ANGLE = Math.atan2(-1.4, 3.6); // Front stairs facing spawn (~south-southwest)
const STAIR_RUN = 3.6;
const STAIR_HALF_WIDTH = 1.65;
const FOUNDATION_BOTTOM_Y = -4.8; // Extends deeply below hilltop slope so base & stairs never float
const BRICK_TILE_METERS = 3.0; // Uniform world-space meters per brick texture tile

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
 */
export class Watchtower {
  public readonly group = new THREE.Group();
  public readonly worldPosition = new THREE.Vector3();

  private readonly groundY: number;
  private readonly crystal: THREE.Mesh;
  private readonly pennant: THREE.Mesh;
  private readonly lanternGlowMat: THREE.MeshStandardMaterial;
  private readonly beaconBaseY = 23.6;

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

    // 1. Broad stepped stone foundation embedded deeply below the hilltop slope
    const plinthLowerTop = PLINTH_TOP_OFFSET - 0.65;
    const plinthLowerH = plinthLowerTop - FOUNDATION_BOTTOM_Y;
    const plinthLowerGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(PLINTH_RADIUS + 0.35, PLINTH_RADIUS + 1.45, plinthLowerH, 8),
      PLINTH_RADIUS + 0.9,
      plinthLowerH
    );
    const plinthLower = new THREE.Mesh(plinthLowerGeom, stoneTrimMat);
    plinthLower.position.y = FOUNDATION_BOTTOM_Y + plinthLowerH * 0.5;
    plinthLower.castShadow = true;
    plinthLower.receiveShadow = true;
    this.group.add(plinthLower);

    const plinthDeckH = 0.85;
    const plinthDeckGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(PLINTH_RADIUS, PLINTH_RADIUS + 0.22, plinthDeckH, 8),
      PLINTH_RADIUS + 0.1,
      plinthDeckH
    );
    const plinthDeck = new THREE.Mesh(plinthDeckGeom, stoneMainMat);
    plinthDeck.position.y = PLINTH_TOP_OFFSET - plinthDeckH * 0.5;
    plinthDeck.castShadow = true;
    plinthDeck.receiveShadow = true;
    this.group.add(plinthDeck);

    // 2. Front stone staircase anchored deeply into the hillside slope (never floats!)
    const stairSteps = 7;
    const stepWidth = STAIR_HALF_WIDTH * 2;
    const stepDepth = (STAIR_RUN / stairSteps) + 0.26;
    for (let s = 0; s < stairSteps; s++) {
      // s = 0 is bottom/front step, s = stairSteps-1 meets the plinth deck seamlessly
      const t = s / (stairSteps - 1);
      const stepDist = (PLINTH_RADIUS + STAIR_RUN - 0.25) - t * (STAIR_RUN - 0.45);
      const stepTopY = (0.14 + t * 0.86) * PLINTH_TOP_OFFSET;
      const stepH = stepTopY - FOUNDATION_BOTTOM_Y;
      const stepGeom = normalizeBoxBrickUVs(
        new THREE.BoxGeometry(stepWidth, stepH, stepDepth),
        stepWidth,
        stepH,
        stepDepth
      );
      const step = new THREE.Mesh(stepGeom, stoneTrimMat);
      step.position.set(
        this.stairFwdX * stepDist,
        FOUNDATION_BOTTOM_Y + stepH * 0.5,
        this.stairFwdZ * stepDist
      );
      step.rotation.y = STAIR_DIR_ANGLE;
      step.castShadow = true;
      step.receiveShadow = true;
      this.group.add(step);
    }

    // 3. Tiered octagonal stone shaft (lower wider tier + upper slightly narrower tier)
    const lowerShaftH = 8.2;
    const lowerShaftGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(2.9, 3.55, lowerShaftH, 8),
      3.22,
      lowerShaftH
    );
    const lowerShaft = new THREE.Mesh(lowerShaftGeom, stoneMainMat);
    lowerShaft.position.y = PLINTH_TOP_OFFSET + 4.1;
    lowerShaft.castShadow = true;
    lowerShaft.receiveShadow = true;
    this.group.add(lowerShaft);

    const midBandH = 0.85;
    const midBandGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(3.25, 3.35, midBandH, 8),
      3.3,
      midBandH
    );
    const midBand = new THREE.Mesh(midBandGeom, stoneTrimMat);
    midBand.position.y = PLINTH_TOP_OFFSET + 8.3;
    midBand.castShadow = true;
    midBand.receiveShadow = true;
    this.group.add(midBand);

    const upperShaftH = 6.2;
    const upperShaftGeom = normalizeCylinderBrickUVs(
      new THREE.CylinderGeometry(2.55, 2.9, upperShaftH, 8),
      2.72,
      upperShaftH
    );
    const upperShaft = new THREE.Mesh(upperShaftGeom, stoneMainMat);
    upperShaft.position.y = PLINTH_TOP_OFFSET + 11.7;
    upperShaft.castShadow = true;
    upperShaft.receiveShadow = true;
    this.group.add(upperShaft);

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
    for (let i = 0; i < 4; i++) {
      // Place buttresses cleanly away from the doorway
      const a = STAIR_DIR_ANGLE + Math.PI * 0.32 + (i * Math.PI) / 2;
      const buttress = new THREE.Mesh(buttressGeom, stoneTrimMat);
      buttress.position.set(
        Math.sin(a) * 3.25,
        PLINTH_TOP_OFFSET + 2.9,
        Math.cos(a) * 3.25
      );
      buttress.rotation.y = a;
      buttress.rotation.x = 0.12;
      buttress.castShadow = true;
      buttress.receiveShadow = true;
      this.group.add(buttress);
    }

    // 5. Arched doorway with stone surround and warm glowing interior lantern
    const doorGroup = new THREE.Group();
    doorGroup.position.set(
      this.stairFwdX * 3.28,
      PLINTH_TOP_OFFSET,
      this.stairFwdZ * 3.28
    );
    doorGroup.rotation.y = STAIR_DIR_ANGLE;

    // Outer stone archway piers with normalized brick UVs
    const pierGeom = normalizeBoxBrickUVs(
      new THREE.BoxGeometry(0.46, 2.45, 0.85),
      0.46,
      2.45,
      0.85
    );
    const leftPier = new THREE.Mesh(pierGeom, stoneTrimMat);
    leftPier.position.set(-0.92, 1.22, 0.08);
    leftPier.castShadow = true;
    const rightPier = new THREE.Mesh(pierGeom, stoneTrimMat);
    rightPier.position.set(0.92, 1.22, 0.08);
    rightPier.castShadow = true;

    // Curved stone arch crown
    const archCrown = new THREE.Mesh(
      new THREE.TorusGeometry(0.92, 0.28, 6, 12, Math.PI),
      stoneTrimMat
    );
    archCrown.position.set(0, 2.38, 0.16);
    archCrown.castShadow = true;

    // Warm sunlit/lantern-lit recessed doorway interior (never pure black)
    const interiorBack = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 2.35, 0.35),
      this.lanternGlowMat
    );
    interiorBack.position.set(0, 1.18, -0.08);

    const interiorArchTop = new THREE.Mesh(
      new THREE.CylinderGeometry(0.75, 0.75, 0.35, 10, 1, false, 0, Math.PI),
      this.lanternGlowMat
    );
    interiorArchTop.rotation.x = Math.PI / 2;
    interiorArchTop.rotation.z = Math.PI / 2;
    interiorArchTop.position.set(0, 2.32, -0.08);

    // Small timber lintel & wrought-iron hanging lantern above the arch
    const lanternFrame = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.42, 0.32), woodMat);
    lanternFrame.position.set(0, 2.9, 0.62);
    const lanternBulb = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), this.lanternGlowMat);
    lanternBulb.position.set(0, 2.75, 0.62);

    doorGroup.add(leftPier, rightPier, archCrown, interiorBack, interiorArchTop, lanternFrame, lanternBulb);
    this.group.add(doorGroup);

    // Warm point light softly illuminating the front steps (lightweight, no shadows)
    const doorLight = new THREE.PointLight(0xffb454, 14, 12, 1.8);
    doorLight.position.set(
      this.stairFwdX * 4.4,
      PLINTH_TOP_OFFSET + 2.4,
      this.stairFwdZ * 4.4
    );
    this.group.add(doorLight);

    // 6. Cantilevered wooden lookout balcony + timber railing + corner posts
    const balconyY = PLINTH_TOP_OFFSET + 14.8;
    const balconyFloor = new THREE.Mesh(new THREE.CylinderGeometry(4.05, 3.65, 0.65, 8), woodMat);
    balconyFloor.position.y = balconyY;
    balconyFloor.castShadow = true;
    balconyFloor.receiveShadow = true;
    this.group.add(balconyFloor);

    // Wooden railing ring
    const railRing = new THREE.Mesh(new THREE.TorusGeometry(3.85, 0.1, 6, 16), woodMat);
    railRing.rotation.x = Math.PI / 2;
    railRing.position.y = balconyY + 1.05;
    this.group.add(railRing);

    const postGeom = new THREE.BoxGeometry(0.24, 3.6, 0.24);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const post = new THREE.Mesh(postGeom, woodMat);
      post.position.set(Math.sin(a) * 3.65, balconyY + 1.9, Math.cos(a) * 3.65);
      post.castShadow = true;
      this.group.add(post);
    }

    // 7. Scalloped terracotta conical roof
    const roof = new THREE.Mesh(new THREE.ConeGeometry(4.65, 4.4, 8), roofMat);
    roof.position.y = balconyY + 5.1;
    roof.castShadow = true;
    roof.receiveShadow = true;
    this.group.add(roof);

    const finial = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.22, 1.5, 6), stoneTrimMat);
    finial.position.y = balconyY + 7.7;
    this.group.add(finial);

    // 8. Floating turquoise wind-crystal beacon above roof
    this.crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.88, 0), crystalMat);
    this.crystal.scale.set(0.85, 1.5, 0.85);
    this.crystal.position.y = this.beaconBaseY + 2.8;
    this.group.add(this.crystal);

    // 9. Swaying terracotta pennant on lookout balcony
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 4.6, 5), woodMat);
    pole.position.set(3.2, balconyY + 2.5, -1.9);
    this.group.add(pole);

    const pennantGeom = new THREE.PlaneGeometry(3.2, 0.95, 1, 1);
    pennantGeom.translate(1.6, 0, 0);
    this.pennant = new THREE.Mesh(pennantGeom, bannerMat);
    this.pennant.position.set(3.2, balconyY + 4.3, -1.9);
    this.group.add(this.pennant);

    scene.add(this.group);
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

  public update(elapsedTime: number, nightFactor = 0): void {
    this.crystal.rotation.y = elapsedTime * 0.9;
    this.crystal.position.y = this.beaconBaseY + 2.8 + Math.sin(elapsedTime * 1.8) * 0.35;
    this.pennant.rotation.y = -0.5 + Math.sin(elapsedTime * 2.6) * 0.24;
    this.lanternGlowMat.emissiveIntensity =
      1.75 + nightFactor * 1.85 + Math.sin(elapsedTime * 4.2) * 0.22;
    const cMat = this.crystal.material as THREE.MeshStandardMaterial;
    cMat.emissiveIntensity = 1.4 + nightFactor * 1.75;
  }
}

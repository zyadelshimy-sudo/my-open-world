import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { freezeStaticObject, mergeStaticGeometries, type StaticGeomPart } from '../core/GeometryMerge';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { applyFresnelRim } from '../shaders/fresnelRim';
import { createUpdraftMaterial } from '../shaders/updraftShader';
import { createWaterfallMaterial, type WaterfallUniforms } from '../shaders/waterfallShader';
import { clamp, lerp } from '../core/MathUtils';
import { getTerrainHeight, WATER_LEVEL } from './TerrainNoise';

export interface SkyIslandDef {
  id: string;
  name: string;
  x: number;
  topY: number;
  z: number;
  radius: number;
  spireDepth: number;
  isSanctuary?: boolean;
  waterfallAngle?: number;
  waterfallLength?: number;
  archAngle?: number;
}

export interface SkyBridgeDef {
  fromIdx: number;
  toIdx: number;
  halfWidth: number;
  archLift: number;
}

export interface SkyUpdraftDef {
  x: number;
  baseY: number;
  z: number;
  radius: number;
  height: number;
  lift: number;
}

export interface WindBridgeGrindInfo {
  centerX: number;
  centerY: number;
  centerZ: number;
  dirX: number;
  dirZ: number;
}

interface WaterfallImpact {
  x: number;
  y: number;
  z: number;
}

interface PillarCollider3D {
  x: number;
  baseY: number;
  z: number;
  radius: number;
  height: number;
}

interface BridgeCollider {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  dx: number;
  dz: number;
  len: number;
  lenSq: number;
  halfWidth: number;
  archLift: number;
}

/**
 * 6 sculpted, multi-tiered Floating Sky Islands ("Skybound Archipelago") suspended
 * between 48m and 84m above the bay and coastline — clearly visible from the ground
 * and reachable by chaining thermal updrafts from both Watchtower Summit and Frostpeak!
 */
export const SKY_ISLANDS: readonly SkyIslandDef[] = [
  {
    id: 'gale_steps',
    name: 'Gale Steps Isle',
    x: -6,
    topY: 48,
    z: -94,
    radius: 13.0,
    spireDepth: 22.0,
    waterfallAngle: 0.65,
    waterfallLength: 32,
    archAngle: -0.45,
  },
  {
    id: 'mossveil',
    name: 'Mossveil Atoll',
    x: -36,
    topY: 54,
    z: -84,
    radius: 11.5,
    spireDepth: 19.5,
    archAngle: 0.8,
  },
  {
    id: 'zephyr_terrace',
    name: 'Zephyr Terrace',
    x: -62,
    topY: 62,
    z: -108,
    radius: 12.0,
    spireDepth: 21.5,
    waterfallAngle: 2.4,
    waterfallLength: 36,
    archAngle: 1.9,
  },
  {
    id: 'aether_arch',
    name: 'Aether Arch Isle',
    x: -44,
    topY: 70,
    z: -138,
    radius: 12.5,
    spireDepth: 23.0,
    waterfallAngle: -2.2,
    waterfallLength: 38,
    archAngle: 0.25,
  },
  {
    id: 'skybound_sanctuary',
    name: 'Skybound Sanctuary',
    x: -8,
    topY: 78,
    z: -134,
    radius: 16.0,
    spireDepth: 29.0,
    isSanctuary: true,
    waterfallAngle: 1.25,
    waterfallLength: 44,
    archAngle: 0.0,
  },
  {
    id: 'starspire_crown',
    name: 'Starspire Crown',
    x: 32,
    topY: 84,
    z: -124,
    radius: 11.0,
    spireDepth: 22.5,
    waterfallAngle: 0.4,
    waterfallLength: 40,
    archAngle: -1.1,
  },
];

export const SKY_SANCTUARY_INDEX = 4;

export const SKY_BRIDGES: readonly SkyBridgeDef[] = [
  { fromIdx: 0, toIdx: 1, halfWidth: 1.75, archLift: 1.6 },
  { fromIdx: 1, toIdx: 2, halfWidth: 1.75, archLift: 1.9 },
  { fromIdx: 2, toIdx: 3, halfWidth: 1.75, archLift: 1.9 },
  { fromIdx: 3, toIdx: 4, halfWidth: 1.9, archLift: 2.0 },
  { fromIdx: 4, toIdx: 5, halfWidth: 1.75, archLift: 1.8 },
];

export const SKY_UPDRAFT_DEFS: readonly SkyUpdraftDef[] = [
  // Watchtower Summit (32, 31, -68) -> Gale Steps Isle (-6, 48, -94)
  { x: 16, baseY: 22, z: -80, radius: 4.6, height: 35, lift: 12.5 },
  // Direct ascent updraft from Gale Steps up toward Skybound Sanctuary
  { x: -7, baseY: 46, z: -113, radius: 4.2, height: 38, lift: 12.2 },
  // Frostpeak Summit (-112, 31.5, -188) -> Aether Arch Isle (-44, 70, -138) chain
  { x: -90, baseY: 27, z: -166, radius: 4.8, height: 39, lift: 12.8 },
  { x: -67, baseY: 46, z: -149, radius: 4.8, height: 34, lift: 12.5 },
  // Inter-island boost ring between Mossveil & Zephyr Terrace
  { x: -49, baseY: 51, z: -96, radius: 4.0, height: 22, lift: 11.5 },
  // Inter-island boost ring between Sanctuary & Starspire Crown
  { x: 12, baseY: 75, z: -129, radius: 4.0, height: 18, lift: 11.5 },
];

const RINGS_PER_UPDRAFT = 3;
const MIST_RINGS_PER_WATERFALL = 3;
const MIST_COUNT = 64;
const RING_CULL_DIST_SQ = 104 * 104;

/**
 * Merges vertex-colored static geometries into 1 single draw call with baked transforms.
 */
function mergeColoredStatic(
  parts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: number }>
): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  const col = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry.clone();
    g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal') {
        g.deleteAttribute(key);
      }
    }
    const vertCount = g.attributes.position.count;
    const colorArr = new Float32Array(vertCount * 3);
    col.setHex(p.color);
    for (let v = 0; v < vertCount; v++) {
      // Subtle vertical warmth/depth shading per vertex
      const yShade = 0.92 + 0.08 * Math.sin(g.attributes.position.getY(v) * 0.35);
      colorArr[v * 3] = clamp(col.r * yShade, 0, 1);
      colorArr[v * 3 + 1] = clamp(col.g * yShade, 0, 1);
      colorArr[v * 3 + 2] = clamp(col.b * yShade, 0, 1);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
    prepared.push(g);
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) {
    prepared[i].dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge colored SkyIslands geometry');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Computes the exact walkable deck height at `(x, z)` on a given floating island
 * (flat center plateau with a subtle mossy terrace bevel near the rim).
 */
export function getSkyIslandDeckY(island: SkyIslandDef, x: number, z: number): number {
  const dx = x - island.x;
  const dz = z - island.z;
  const dist = Math.hypot(dx, dz);
  const ratio = clamp(dist / island.radius, 0, 1);
  // Flat central plaza (inner 68%) with a gentle 0.55m organic rim slope
  const rimDrop = ratio > 0.68 ? ((ratio - 0.68) / 0.32) * 0.55 : 0;
  return island.topY - rimDrop;
}

/**
 * 4th Biome: Floating Sky Islands ("Skybound Archipelago")
 * Ultra-budget draw calls (only 6–7 draw calls total for all 6 multi-tiered islands,
 * marble ruin arches, translucent walkable Wind Bridges, cascading waterfalls,
 * thermal updraft chains, and mist particles), zero extra PointLights, zero per-frame allocations!
 */
export class SkyIslands {
  public readonly sanctuaryPos = new THREE.Vector3();

  private readonly rockMesh: THREE.Mesh;
  private readonly bridgeMesh: THREE.Mesh;
  private readonly bridgeMat: THREE.MeshBasicMaterial;
  private readonly waterfallMesh: THREE.Mesh;
  private readonly waterfallUniforms: WaterfallUniforms;
  private readonly waterfallImpacts: WaterfallImpact[] = [];
  private readonly updraftMesh: THREE.Mesh;
  private readonly updraftUniforms: { uTime: { value: number }; uNightFactor: { value: number } };
  private readonly skyRings: THREE.InstancedMesh;
  private readonly mistPoints: THREE.Points;
  private readonly mistBasePos = new Float32Array(MIST_COUNT * 3);
  private readonly mistPos = new Float32Array(MIST_COUNT * 3);
  private readonly mistPhase = new Float32Array(MIST_COUNT);

  private readonly bridgeColliders: BridgeCollider[] = [];
  private readonly pillarColliders: PillarCollider3D[] = [];

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly ringDummy = new THREE.Object3D();
  private readonly ringColor = new THREE.Color();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(scene: THREE.Object3D, textures: ProceduralTextureSet) {
    const sanctuary = SKY_ISLANDS[SKY_SANCTUARY_INDEX];
    this.sanctuaryPos.set(sanctuary.x, sanctuary.topY, sanctuary.z);

    const rockParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: number }> = [];
    const mossParts: Array<{ geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: number }> = [];
    const marbleParts: StaticGeomPart[] = [];
    const bridgeParts: StaticGeomPart[] = [];
    const waterfallParts: StaticGeomPart[] = [];
    const updraftParts: StaticGeomPart[] = [];

    const dummy = new THREE.Object3D();
    const bake = (
      px: number,
      py: number,
      pz: number,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1
    ): THREE.Matrix4 => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    };

    // Reusable primitive templates (disposed right after baking)
    const unitCone = new THREE.ConeGeometry(1, 1, 7);
    const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 9);
    const unitIco = new THREE.IcosahedronGeometry(1, 0);
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const unitArch = new THREE.TorusGeometry(1, 0.2, 5, 12, Math.PI);
    const unitRing = new THREE.TorusGeometry(1, 0.12, 5, 18);

    // --- 1. Build 6 Multi-Tiered Floating Sky Islands ---
    for (let i = 0; i < SKY_ISLANDS.length; i++) {
      const isl = SKY_ISLANDS[i];
      const r = isl.radius;
      const d = isl.spireDepth;

      // Primary inverted crag spire (rotated 180 deg on X so tip points straight down)
      rockParts.push({
        geometry: unitCone,
        matrix: bake(isl.x, isl.topY - d * 0.5 - 0.6, isl.z, Math.PI, i * 0.7, 0, r * 0.96, d, r * 0.96),
        color: 0x7c8491,
      });

      // Secondary stepped underside rock ledges & satellite crags for dramatic multi-tiered silhouette
      for (let s = 0; s < 3; s++) {
        const a = i * 1.3 + (s / 3) * Math.PI * 2;
        const ox = Math.cos(a) * r * 0.58;
        const oz = Math.sin(a) * r * 0.58;
        const subR = r * (0.36 + (s % 2) * 0.08);
        const subD = d * (0.48 + s * 0.1);
        rockParts.push({
          geometry: unitCone,
          matrix: bake(isl.x + ox, isl.topY - subD * 0.5 - 1.1, isl.z + oz, Math.PI, a, 0.06, subR, subD, subR),
          color: s === 1 ? 0x677282 : 0x8a919c,
        });
      }

      // Floating mini satellite rocks orbiting beneath the island rim
      for (let f = 0; f < 2; f++) {
        const fa = i * 2.1 + f * 2.7 + 0.5;
        const fDist = r + 3.8 + f * 2.4;
        const fx = isl.x + Math.cos(fa) * fDist;
        const fz = isl.z + Math.sin(fa) * fDist;
        const fy = isl.topY - 4.5 - f * 5.2;
        rockParts.push({
          geometry: unitIco,
          matrix: bake(fx, fy, fz, fa, f, 0.3, 1.8 - f * 0.35, 2.3 - f * 0.4, 1.6 - f * 0.3),
          color: 0x758090,
        });
        mossParts.push({
          geometry: unitCyl,
          matrix: bake(fx, fy + 1.55 - f * 0.25, fz, 0, fa, 0, 1.4 - f * 0.25, 0.55, 1.3 - f * 0.25),
          color: 0x4bc490,
        });
      }

      // Lush multi-tiered mossy cap on top of each island
      mossParts.push({
        geometry: unitCyl,
        matrix: bake(isl.x, isl.topY - 0.55, isl.z, 0, i * 0.5, 0, r * 1.02, 1.1, r * 1.02),
        color: 0x46b87a,
      });
      // Elevated soft grassy inner rim bevel matching getSkyIslandDeckY
      mossParts.push({
        geometry: unitCyl,
        matrix: bake(isl.x, isl.topY - 0.14, isl.z, 0, i * 0.5 + 0.3, 0, r * 0.76, 0.32, r * 0.76),
        color: 0x67cf88,
      });

      // Ancient white-marble ruin arches & sanctuary architecture
      if (isl.isSanctuary) {
        // Grand Skybound Sanctuary circular rotunda + glowing dais
        marbleParts.push({
          geometry: unitCyl,
          matrix: bake(isl.x, isl.topY + 0.22, isl.z, 0, 0, 0, 8.8, 0.46, 8.8),
        });
        marbleParts.push({
          geometry: unitCyl,
          matrix: bake(isl.x, isl.topY + 0.55, isl.z, 0, 0, 0, 4.4, 0.28, 4.4),
        });
        // Crown halo ring perched atop 6 tall marble columns
        marbleParts.push({
          geometry: unitRing,
          matrix: bake(isl.x, isl.topY + 8.35, isl.z, Math.PI / 2, 0, 0, 7.6, 7.6, 4.2),
        });
        for (let p = 0; p < 6; p++) {
          const pa = (p / 6) * Math.PI * 2 + Math.PI / 6;
          const px = isl.x + Math.cos(pa) * 7.6;
          const pz = isl.z + Math.sin(pa) * 7.6;
          marbleParts.push({
            geometry: unitCyl,
            matrix: bake(px, isl.topY + 4.1, pz, 0, 0, 0, 0.55, 8.2, 0.55),
          });
          marbleParts.push({
            geometry: unitBox,
            matrix: bake(px, isl.topY + 0.55, pz, 0, pa, 0, 1.45, 0.7, 1.45),
          });
          this.pillarColliders.push({ x: px, baseY: isl.topY, z: pz, radius: 0.85, height: 8.4 });
        }
        // Twin flanking ruin arches
        for (let a = 0; a < 2; a++) {
          const ang = a === 0 ? -0.35 : Math.PI - 0.35;
          const ax = isl.x + Math.cos(ang) * 11.4;
          const az = isl.z + Math.sin(ang) * 11.4;
          const tx = -Math.sin(ang);
          const tz = Math.cos(ang);
          const span = 2.6;
          marbleParts.push({
            geometry: unitBox,
            matrix: bake(ax - tx * span, isl.topY + 3.1, az - tz * span, 0, ang, 0, 0.9, 6.2, 0.9),
          });
          marbleParts.push({
            geometry: unitBox,
            matrix: bake(ax + tx * span, isl.topY + 3.1, az + tz * span, 0, ang, 0, 0.9, 6.2, 0.9),
          });
          marbleParts.push({
            geometry: unitArch,
            matrix: bake(ax, isl.topY + 6.0, az, 0, Math.atan2(tx, tz) + Math.PI / 2, 0, span, span, span),
          });
          this.pillarColliders.push(
            { x: ax - tx * span, baseY: isl.topY, z: az - tz * span, radius: 0.72, height: 6.4 },
            { x: ax + tx * span, baseY: isl.topY, z: az + tz * span, radius: 0.72, height: 6.4 }
          );
        }
      } else {
        // Sculpted ancient marble ruin arch & flanking broken pillar on each outer island
        const ang = isl.archAngle ?? 0;
        const ax = isl.x + Math.cos(ang) * (r * 0.44);
        const az = isl.z + Math.sin(ang) * (r * 0.44);
        const tx = -Math.sin(ang);
        const tz = Math.cos(ang);
        const span = 2.4;
        marbleParts.push({
          geometry: unitBox,
          matrix: bake(ax - tx * span, isl.topY + 2.75, az - tz * span, 0, ang, 0, 0.85, 5.5, 0.85),
        });
        marbleParts.push({
          geometry: unitBox,
          matrix: bake(ax + tx * span, isl.topY + 2.75, az + tz * span, 0, ang, 0, 0.85, 5.5, 0.85),
        });
        marbleParts.push({
          geometry: unitArch,
          matrix: bake(ax, isl.topY + 5.3, az, 0, Math.atan2(tx, tz) + Math.PI / 2, 0, span, span, span),
        });
        // Broken accent column on opposite side
        const bx = isl.x - Math.cos(ang) * (r * 0.5);
        const bz = isl.z - Math.sin(ang) * (r * 0.5);
        marbleParts.push({
          geometry: unitCyl,
          matrix: bake(bx, isl.topY + 1.65, bz, 0.08, ang, -0.06, 0.52, 3.3, 0.52),
        });

        this.pillarColliders.push(
          { x: ax - tx * span, baseY: isl.topY, z: az - tz * span, radius: 0.68, height: 5.8 },
          { x: ax + tx * span, baseY: isl.topY, z: az + tz * span, radius: 0.68, height: 5.8 },
          { x: bx, baseY: isl.topY, z: bz, radius: 0.65, height: 3.4 }
        );
      }

      // Cascading scrolling-UV waterfall pouring off island rim down to water/ground impact zone
      if (isl.waterfallAngle !== undefined && isl.waterfallLength !== undefined) {
        const wa = isl.waterfallAngle;
        const wx = isl.x + Math.cos(wa) * (r * 0.94);
        const wz = isl.z + Math.sin(wa) * (r * 0.94);
        const impactY = Math.max(getTerrainHeight(wx, wz), WATER_LEVEL);
        const wLen = Math.max(isl.waterfallLength, isl.topY - impactY + 0.45);
        this.waterfallImpacts.push({ x: wx, y: impactY + 0.16, z: wz });

        const fallRibbon = new THREE.PlaneGeometry(3.4, wLen, 1, 8);
        // Curve top lip gracefully inward over the mossy rim
        const pos = fallRibbon.attributes.position as THREE.BufferAttribute;
        for (let v = 0; v < pos.count; v++) {
          const vy = pos.getY(v);
          const normT = (vy + wLen * 0.5) / wLen; // 0 bottom -> 1 top
          const bendZ = normT > 0.88 ? -Math.pow((normT - 0.88) / 0.12, 2) * 1.65 : 0;
          pos.setZ(v, bendZ);
        }
        fallRibbon.computeVertexNormals();
        waterfallParts.push({
          geometry: fallRibbon,
          matrix: bake(wx, isl.topY - wLen * 0.5 - 0.15, wz, 0, Math.atan2(Math.cos(wa), Math.sin(wa)), 0),
        });
        fallRibbon.dispose();
      }
    }

    // --- 2. Build Translucent Glowing Wind Bridges (Walkable Solid Colliders) ---
    for (let i = 0; i < SKY_BRIDGES.length; i++) {
      const b = SKY_BRIDGES[i];
      const from = SKY_ISLANDS[b.fromIdx];
      const to = SKY_ISLANDS[b.toIdx];
      const fullDx = to.x - from.x;
      const fullDz = to.z - from.z;
      const fullLen = Math.hypot(fullDx, fullDz);
      const dirX = fullDx / fullLen;
      const dirZ = fullDz / fullLen;

      // Anchor bridge 1.6m inside each island rim so transitions are completely seamless
      const ax = from.x + dirX * (from.radius - 1.6);
      const az = from.z + dirZ * (from.radius - 1.6);
      const ay = getSkyIslandDeckY(from, ax, az) + 0.08;

      const bx = to.x - dirX * (to.radius - 1.6);
      const bz = to.z - dirZ * (to.radius - 1.6);
      const by = getSkyIslandDeckY(to, bx, bz) + 0.08;

      const bdx = bx - ax;
      const bdz = bz - az;
      const bLen = Math.hypot(bdx, bdz);

      this.bridgeColliders.push({
        ax,
        ay,
        az,
        bx,
        by,
        bz,
        dx: bdx,
        dz: bdz,
        len: bLen,
        lenSq: bdx * bdx + bdz * bdz,
        halfWidth: b.halfWidth,
        archLift: b.archLift,
      });

      // Build curved ribbon mesh matching exact collider math
      const segs = 12;
      const bridgeGeom = new THREE.BoxGeometry(b.halfWidth * 2, 0.24, bLen, 1, 1, segs);
      const pos = bridgeGeom.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < pos.count; v++) {
        const vz = pos.getZ(v); // -bLen/2 .. +bLen/2
        const t = clamp(vz / bLen + 0.5, 0, 1);
        const yCurve = lerp(ay, by, t) + Math.sin(t * Math.PI) * b.archLift;
        pos.setY(v, pos.getY(v) + yCurve - 0.12);
      }
      bridgeGeom.computeVertexNormals();

      const midX = (ax + bx) * 0.5;
      const midZ = (az + bz) * 0.5;
      const yaw = Math.atan2(bdx, bdz);
      bridgeParts.push({
        geometry: bridgeGeom,
        matrix: bake(midX, 0, midZ, 0, yaw, 0),
      });

      // Glowing side rail ribbons along bridge edges
      const railGeom = new THREE.BoxGeometry(0.14, 0.18, bLen, 1, 1, segs);
      const rPos = railGeom.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < rPos.count; v++) {
        const vz = rPos.getZ(v);
        const t = clamp(vz / bLen + 0.5, 0, 1);
        const yCurve = lerp(ay, by, t) + Math.sin(t * Math.PI) * b.archLift;
        rPos.setY(v, rPos.getY(v) + yCurve + 0.22);
      }
      railGeom.computeVertexNormals();

      const perpX = bdz / bLen;
      const perpZ = -bdx / bLen;
      bridgeParts.push(
        {
          geometry: railGeom,
          matrix: bake(midX + perpX * (b.halfWidth - 0.1), 0, midZ + perpZ * (b.halfWidth - 0.1), 0, yaw, 0),
        },
        {
          geometry: railGeom,
          matrix: bake(midX - perpX * (b.halfWidth - 0.1), 0, midZ - perpZ * (b.halfWidth - 0.1), 0, yaw, 0),
        }
      );

      bridgeGeom.dispose();
      railGeom.dispose();
    }

    // --- 3. Merge Static Meshes (all 6 islands + mossy terraces + ivory marble ruins in 1 draw call!) ---
    const idMat = new THREE.Matrix4();
    const coloredMarble = marbleParts.map((p) => ({
      geometry: p.geometry,
      matrix: p.matrix ?? idMat,
      color: 0xf0e9dc,
    }));
    const terrainParts = rockParts.concat(mossParts, coloredMarble);
    const terrainMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.0,
      flatShading: true,
    });
    applyFresnelRim(terrainMat, 0.72);
    this.rockMesh = new THREE.Mesh(mergeColoredStatic(terrainParts), terrainMat);
    this.rockMesh.castShadow = false;
    this.rockMesh.receiveShadow = true;
    freezeStaticObject(this.rockMesh);

    this.bridgeMat = new THREE.MeshBasicMaterial({
      color: 0x6af8ee,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.bridgeMesh = new THREE.Mesh(mergeStaticGeometries(bridgeParts), this.bridgeMat);
    this.bridgeMesh.renderOrder = 3;
    freezeStaticObject(this.bridgeMesh);

    const waterfallShader = createWaterfallMaterial();
    this.waterfallUniforms = waterfallShader.uniforms;
    this.waterfallMesh = new THREE.Mesh(mergeStaticGeometries(waterfallParts), waterfallShader.material);
    this.waterfallMesh.renderOrder = 3;
    freezeStaticObject(this.waterfallMesh);

    // --- 4. Thermal Updraft Columns (merged into 1 draw call!) ---
    const colTemplate = new THREE.CylinderGeometry(3.0, 3.8, 1, 12, 1, true);
    colTemplate.translate(0, 0.5, 0);
    for (let i = 0; i < SKY_UPDRAFT_DEFS.length; i++) {
      const u = SKY_UPDRAFT_DEFS[i];
      const radScale = u.radius / 3.6;
      updraftParts.push({
        geometry: colTemplate,
        matrix: bake(u.x, u.baseY - 0.5, u.z, 0, i * 0.7, 0, radScale, u.height, radScale),
      });
    }
    colTemplate.dispose();

    const updraftShader = createUpdraftMaterial();
    this.updraftUniforms = updraftShader.uniforms;
    this.updraftMesh = new THREE.Mesh(mergeStaticGeometries(updraftParts), updraftShader.material);
    this.updraftMesh.renderOrder = 3;
    freezeStaticObject(this.updraftMesh);

    // Unified additive InstancedMesh for rising updraft rings + waterfall impact mist rings (1 draw call!)
    const sharedRingGeom = new THREE.RingGeometry(0.68, 1.0, 18);
    sharedRingGeom.rotateX(-Math.PI / 2);
    const sharedRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const totalSkyRings =
      SKY_UPDRAFT_DEFS.length * RINGS_PER_UPDRAFT +
      Math.max(1, this.waterfallImpacts.length) * MIST_RINGS_PER_WATERFALL;
    this.skyRings = new THREE.InstancedMesh(sharedRingGeom, sharedRingMat, totalSkyRings);
    this.skyRings.frustumCulled = false;
    this.skyRings.renderOrder = 4;
    this.skyRings.count = 0;
    this.skyRings.visible = false;
    for (let i = 0; i < totalSkyRings; i++) {
      this.skyRings.setMatrixAt(i, this.zeroMatrix);
      this.skyRings.setColorAt(i, this.ringColor.setRGB(0, 0, 0));
    }
    this.skyRings.instanceMatrix.needsUpdate = true;
    if (this.skyRings.instanceColor) this.skyRings.instanceColor.needsUpdate = true;
    freezeStaticObject(this.skyRings);

    // --- 5. Floating Mist & Waterfall Spray Particles (1 Points draw call) ---
    for (let i = 0; i < MIST_COUNT; i++) {
      const isl = SKY_ISLANDS[i % SKY_ISLANDS.length];
      const a = (i / MIST_COUNT) * Math.PI * 2 + (i % 7) * 0.4;
      const dist = isl.radius * (0.4 + (i % 5) * 0.16);
      const bx = isl.x + Math.cos(a) * dist;
      const by = isl.topY - 2.0 + (i % 4) * 2.2;
      const bz = isl.z + Math.sin(a) * dist;
      this.mistBasePos[i * 3] = bx;
      this.mistBasePos[i * 3 + 1] = by;
      this.mistBasePos[i * 3 + 2] = bz;
      this.mistPos[i * 3] = bx;
      this.mistPos[i * 3 + 1] = by;
      this.mistPos[i * 3 + 2] = bz;
      this.mistPhase[i] = i * 0.73;
    }
    const mistGeom = new THREE.BufferGeometry();
    mistGeom.setAttribute('position', new THREE.BufferAttribute(this.mistPos, 3));
    const mistMat = new THREE.PointsMaterial({
      map: textures.pollenMap,
      color: 0xc2ffff,
      size: 1.45,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.mistPoints = new THREE.Points(mistGeom, mistMat);
    this.mistPoints.frustumCulled = false;
    this.mistPoints.renderOrder = 4;
    freezeStaticObject(this.mistPoints);

    // Dispose reusable unit primitives
    unitCone.dispose();
    unitCyl.dispose();
    unitIco.dispose();
    unitBox.dispose();
    unitArch.dispose();
    unitRing.dispose();

    scene.add(
      this.rockMesh,
      this.bridgeMesh,
      this.waterfallMesh,
      this.updraftMesh,
      this.skyRings,
      this.mistPoints
    );
  }

  /**
   * Returns true when the explorer is aloft within the Floating Sky Islands archipelago.
   */
  public isInSkyBiome(playerPos: THREE.Vector3): boolean {
    if (playerPos.y < 41.0) return false;
    // Broad bounding check around the 6 islands
    return (
      playerPos.x >= -84 &&
      playerPos.x <= 54 &&
      playerPos.z >= -160 &&
      playerPos.z <= -64
    );
  }

  /**
   * Zero-allocation probe for Hoverboard Sky-Bridge Grinding on any of the 5 glowing Wind Bridges.
   * Returns true and populates bridge centerline & tangent axis when the hoverboard is riding a bridge.
   */
  public getWindBridgeGrindInfo(
    x: number,
    y: number,
    z: number,
    outInfo: WindBridgeGrindInfo
  ): boolean {
    if (y < 43.0) return false;
    for (let i = 0; i < this.bridgeColliders.length; i++) {
      const b = this.bridgeColliders[i];
      const px = x - b.ax;
      const pz = z - b.az;
      const t = (px * b.dx + pz * b.dz) / b.lenSq;
      if (t < 0.02 || t > 0.98) continue;
      const nearX = b.ax + b.dx * t;
      const nearZ = b.az + b.dz * t;
      const distSq = (x - nearX) * (x - nearX) + (z - nearZ) * (z - nearZ);
      const effHalf = b.halfWidth + 0.45;
      if (distSq <= effHalf * effHalf) {
        const bridgeY = lerp(b.ay, b.by, t) + Math.sin(t * Math.PI) * b.archLift;
        if (y >= bridgeY - 0.65 && y <= bridgeY + 1.55) {
          outInfo.centerX = nearX;
          outInfo.centerY = bridgeY;
          outInfo.centerZ = nearZ;
          outInfo.dirX = b.dx / b.len;
          outInfo.dirZ = b.dz / b.len;
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Returns solid walkable floor height for all 6 Floating Sky Islands and 5 translucent Wind Bridges,
   * or `-9999` if the player is not above a sky surface (allows gliding freely underneath!).
   */
  public getFloorHeight(x: number, z: number, currentY: number): number {
    let bestY = -9999;

    // 1. Check 6 floating island decks
    for (let i = 0; i < SKY_ISLANDS.length; i++) {
      const isl = SKY_ISLANDS[i];
      const dx = x - isl.x;
      const dz = z - isl.z;
      const maxR = isl.radius + 0.35;
      if (dx * dx + dz * dz <= maxR * maxR) {
        const deckY = getSkyIslandDeckY(isl, x, z);
        if (currentY >= deckY - 2.4 && deckY > bestY) {
          bestY = deckY;
        }
      }
    }

    // 2. Check 5 translucent glowing Wind Bridges (solid walkable ribbons)
    for (let i = 0; i < this.bridgeColliders.length; i++) {
      const b = this.bridgeColliders[i];
      const px = x - b.ax;
      const pz = z - b.az;
      const t = (px * b.dx + pz * b.dz) / b.lenSq;
      if (t < -0.04 || t > 1.04) continue;
      const ct = clamp(t, 0, 1);
      const nearX = b.ax + b.dx * ct;
      const nearZ = b.az + b.dz * ct;
      const distSq = (x - nearX) * (x - nearX) + (z - nearZ) * (z - nearZ);
      const effHalf = b.halfWidth + 0.32;
      if (distSq <= effHalf * effHalf) {
        const bridgeY = lerp(b.ay, b.by, ct) + Math.sin(ct * Math.PI) * b.archLift;
        if (currentY >= bridgeY - 2.2 && bridgeY > bestY) {
          bestY = bridgeY;
        }
      }
    }

    return bestY;
  }

  /**
   * Resolves horizontal circle collisions against marble ruin pillars (altitude-filtered).
   */
  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    if (position.y < 42) return;
    for (let i = 0; i < this.pillarColliders.length; i++) {
      const c = this.pillarColliders[i];
      if (position.y < c.baseY - 0.5 || position.y > c.baseY + c.height) continue;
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
   * Returns upward thermal lift velocity when inside any Skybound Archipelago updraft column.
   */
  public getUpdraftLift(playerPos: THREE.Vector3): number {
    for (let i = 0; i < SKY_UPDRAFT_DEFS.length; i++) {
      const u = SKY_UPDRAFT_DEFS[i];
      if (playerPos.y < u.baseY - 1.5 || playerPos.y > u.baseY + u.height) continue;
      const dx = playerPos.x - u.x;
      const dz = playerPos.z - u.z;
      if (dx * dx + dz * dz <= u.radius * u.radius) {
        return u.lift;
      }
    }
    return 0;
  }

  /**
   * Animates Wind Bridges, scrolling UV waterfalls, pooled impact mist rings,
   * updraft rings, and sky mist with zero per-frame allocations.
   */
  public update(focusPos: THREE.Vector3, elapsedTime: number, nightFactor: number): void {
    this.updraftUniforms.uTime.value = elapsedTime;
    this.updraftUniforms.uNightFactor.value = nightFactor;
    this.waterfallUniforms.uTime.value = elapsedTime;
    this.waterfallUniforms.uNightFactor.value = nightFactor;

    // Gentle luminous pulse on translucent Wind Bridges
    this.bridgeMat.opacity = 0.48 + nightFactor * 0.14 + Math.sin(elapsedTime * 2.4) * 0.06;

    // Unified distance-culled rising updraft rings + waterfall impact mist rings (1 draw call!)
    let ringIdx = 0;
    for (let uIdx = 0; uIdx < SKY_UPDRAFT_DEFS.length; uIdx++) {
      const u = SKY_UPDRAFT_DEFS[uIdx];
      const dx = focusPos.x - u.x;
      const dz = focusPos.z - u.z;
      if (dx * dx + dz * dz > RING_CULL_DIST_SQ) {
        continue;
      }

      const radScale = (u.radius / 3.6) * 2.5;
      for (let r = 0; r < RINGS_PER_UPDRAFT; r++) {
        const phase = (elapsedTime * 0.42 + r / RINGS_PER_UPDRAFT + uIdx * 0.21) % 1;
        const fade = Math.sin(phase * Math.PI);
        const y = u.baseY + phase * u.height;
        const scale = (0.78 + phase * 0.38) * radScale;

        this.ringDummy.position.set(u.x, y, u.z);
        this.ringDummy.rotation.set(0, elapsedTime * 2.2 + r * 2.1, 0);
        this.ringDummy.scale.set(scale, 1, scale);
        this.ringDummy.updateMatrix();
        this.skyRings.setMatrixAt(ringIdx, this.ringDummy.matrix);

        const lum = fade * (0.85 + nightFactor * 0.3);
        this.ringColor.setRGB(0.54 * lum, 0.96 * lum, 1.0 * lum);
        this.skyRings.setColorAt(ringIdx, this.ringColor);
        ringIdx++;
      }
    }

    for (let w = 0; w < this.waterfallImpacts.length; w++) {
      const imp = this.waterfallImpacts[w];
      const dx = focusPos.x - imp.x;
      const dz = focusPos.z - imp.z;
      if (dx * dx + dz * dz > RING_CULL_DIST_SQ) {
        continue;
      }

      for (let r = 0; r < MIST_RINGS_PER_WATERFALL; r++) {
        const phase = (elapsedTime * 0.56 + r / MIST_RINGS_PER_WATERFALL + w * 0.17) % 1;
        const radius = 1.65 + phase * 5.2;
        const fade = Math.sin(phase * Math.PI) * (1 - phase * 0.45);

        this.ringDummy.position.set(imp.x, imp.y + phase * 0.65, imp.z);
        this.ringDummy.rotation.set(0, elapsedTime * 0.65 + r * 2.1, 0);
        this.ringDummy.scale.set(radius, 1, radius);
        this.ringDummy.updateMatrix();
        this.skyRings.setMatrixAt(ringIdx, this.ringDummy.matrix);

        const lum = fade * (0.86 - nightFactor * 0.2);
        this.ringColor.setRGB(0.74 * lum, 0.96 * lum, 1.0 * lum);
        this.skyRings.setColorAt(ringIdx, this.ringColor);
        ringIdx++;
      }
    }

    this.skyRings.count = ringIdx;
    this.skyRings.visible = ringIdx > 0;
    if (ringIdx > 0) {
      this.skyRings.instanceMatrix.needsUpdate = true;
      if (this.skyRings.instanceColor) this.skyRings.instanceColor.needsUpdate = true;
    }

    // Mist particles only update & render when reasonably near the Sky Islands
    const mdx = focusPos.x - this.sanctuaryPos.x;
    const mdz = focusPos.z - this.sanctuaryPos.z;
    const showMist = mdx * mdx + mdz * mdz < 108 * 108;
    this.mistPoints.visible = showMist;
    if (showMist) {
      const attr = this.mistPoints.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < MIST_COUNT; i++) {
        const p3 = i * 3;
        const ph = this.mistPhase[i];
        this.mistPos[p3] = this.mistBasePos[p3] + Math.sin(elapsedTime * 0.65 + ph) * 2.4;
        this.mistPos[p3 + 1] = this.mistBasePos[p3 + 1] + ((elapsedTime * 1.15 + ph * 2.0) % 6.5) - 2.0;
        this.mistPos[p3 + 2] = this.mistBasePos[p3 + 2] + Math.cos(elapsedTime * 0.55 + ph) * 2.4;
      }
      attr.needsUpdate = true;
    }
  }
}

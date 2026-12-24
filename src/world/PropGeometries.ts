import * as THREE from 'three';

/**
 * Merges multiple non-indexed BufferGeometries with position, normal, and optional color attributes
 * into a single lightweight BufferGeometry for instanced rendering.
 */
function mergeSimpleGeometries(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = geometries.map((g) => (g.index ? g.toNonIndexed() : g));

  let totalVerts = 0;
  let hasColor = false;
  for (const g of nonIndexed) {
    totalVerts += g.attributes.position.count;
    if (g.attributes.color) hasColor = true;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = hasColor ? new Float32Array(totalVerts * 3) : null;

  let offset = 0;
  for (const g of nonIndexed) {
    const pos = g.attributes.position;
    if (!g.attributes.normal) g.computeVertexNormals();
    const norm = g.attributes.normal;
    const col = g.attributes.color;

    for (let i = 0; i < pos.count; i++) {
      const idx = (offset + i) * 3;
      positions[idx] = pos.getX(i);
      positions[idx + 1] = pos.getY(i);
      positions[idx + 2] = pos.getZ(i);

      normals[idx] = norm.getX(i);
      normals[idx + 1] = norm.getY(i);
      normals[idx + 2] = norm.getZ(i);

      if (colors) {
        if (col) {
          colors[idx] = col.getX(i);
          colors[idx + 1] = col.getY(i);
          colors[idx + 2] = col.getZ(i);
        } else {
          colors[idx] = 1;
          colors[idx + 1] = 1;
          colors[idx + 2] = 1;
        }
      }
    }
    offset += pos.count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (colors) {
    merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  for (const g of nonIndexed) g.dispose();
  return merged;
}

function paintVerticalGradient(
  geom: THREE.BufferGeometry,
  bottomColor: THREE.Color,
  topColor: THREE.Color,
  minY: number,
  maxY: number
): THREE.BufferGeometry {
  const pos = geom.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  const range = Math.max(maxY - minY, 0.001);
  for (let i = 0; i < pos.count; i++) {
    const t = Math.min(1, Math.max(0, (pos.getY(i) - minY) / range));
    tmp.copy(bottomColor).lerp(topColor, t);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geom;
}

/**
 * Stylized tapered tree trunk with subtle root flare (~18 triangles).
 */
export function createTreeTrunkGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.16, 0.34, 3.2, 6, 1, false);
  trunk.translate(0, 1.55, 0);

  const branch = new THREE.CylinderGeometry(0.08, 0.14, 1.25, 5, 1, false);
  branch.rotateZ(0.58);
  branch.translate(0.45, 2.55, 0.1);

  const merged = mergeSimpleGeometries([trunk, branch]);
  paintVerticalGradient(merged, new THREE.Color(0x5b4030), new THREE.Color(0x886248), 0, 3.2);
  trunk.dispose();
  branch.dispose();
  return merged;
}

/**
 * Layered stylized BotW-inspired canopy made of three faceted puffs (~60 triangles).
 */
export function createTreeCanopyGeometry(): THREE.BufferGeometry {
  const p1 = new THREE.IcosahedronGeometry(1.65, 0);
  p1.scale(1.15, 0.82, 1.05);
  p1.translate(0, 3.85, 0);

  const p2 = new THREE.IcosahedronGeometry(1.18, 0);
  p2.scale(1.05, 0.85, 1.05);
  p2.translate(0.95, 3.35, 0.45);

  const p3 = new THREE.IcosahedronGeometry(1.05, 0);
  p3.scale(1.0, 0.8, 1.1);
  p3.translate(-0.85, 3.4, -0.45);

  const merged = mergeSimpleGeometries([p1, p2, p3]);
  paintVerticalGradient(merged, new THREE.Color(0x5e7c44), new THREE.Color(0xf4f8d8), 2.3, 5.2);
  p1.dispose();
  p2.dispose();
  p3.dispose();
  return merged;
}

/**
 * Faceted sandstone/limestone boulder (~20 triangles).
 */
export function createBoulderGeometry(): THREE.BufferGeometry {
  const geom = new THREE.DodecahedronGeometry(1.0, 0);
  const pos = geom.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Flatten underside and subtly chisel silhouette
    const ny = y < 0 ? y * 0.55 : y * 0.85;
    const wobble = 1 + Math.sin(x * 3.1 + z * 2.4) * 0.12;
    pos.setXYZ(i, x * wobble, ny + 0.35, z * wobble);
  }
  geom.computeVertexNormals();
  paintVerticalGradient(geom, new THREE.Color(0x7c6c5f), new THREE.Color(0xdccdb8), 0, 1.3);
  return geom;
}

/**
 * Stylized low-poly meadow bush (~24 triangles).
 */
export function createBushGeometry(): THREE.BufferGeometry {
  const a = new THREE.IcosahedronGeometry(0.65, 0);
  a.scale(1.15, 0.78, 1.05);
  a.translate(0, 0.42, 0);

  const b = new THREE.IcosahedronGeometry(0.45, 0);
  b.scale(1.1, 0.8, 1.0);
  b.translate(0.48, 0.3, 0.25);

  const merged = mergeSimpleGeometries([a, b]);
  paintVerticalGradient(merged, new THREE.Color(0x4f783b), new THREE.Color(0xcde088), 0, 0.95);
  a.dispose();
  b.dispose();
  return merged;
}

/**
 * Weathered ancient sandstone monolith / broken ruin column (~36 triangles).
 */
export function createRuinGeometry(): THREE.BufferGeometry {
  const base = new THREE.BoxGeometry(1.45, 0.55, 1.45);
  base.translate(0, 0.25, 0);

  const shaft = new THREE.CylinderGeometry(0.42, 0.5, 3.1, 6, 1);
  shaft.translate(0, 1.95, 0);

  const cap = new THREE.BoxGeometry(1.15, 0.35, 1.15);
  cap.rotateY(0.35);
  cap.rotateZ(0.08);
  cap.translate(0.05, 3.55, 0);

  const merged = mergeSimpleGeometries([base, shaft, cap]);
  paintVerticalGradient(merged, new THREE.Color(0x7c7462), new THREE.Color(0xe6dcc8), 0, 3.8);
  base.dispose();
  shaft.dispose();
  cap.dispose();
  return merged;
}

/**
 * Stylized 3-blade fanned grass tuft (6 triangles total) for vertex-shader wind sway.
 */
export function createGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];

  const bladeAngles = [0, 2.094, 4.188]; // 0°, 120°, 240°
  const bladeHeights = [0.78, 0.66, 0.85];
  const bladeWidths = [0.16, 0.14, 0.15];

  for (let b = 0; b < 3; b++) {
    const a = bladeAngles[b];
    const h = bladeHeights[b];
    const w = bladeWidths[b];
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const offsetX = cos * 0.12;
    const offsetZ = sin * 0.12;
    const tiltX = cos * 0.16;
    const tiltZ = sin * 0.16;

    // Perpendicular tangent for blade width
    const tx = -sin * w;
    const tz = cos * w;

    // Lower quad (2 triangles? No, tapered 2-triangle diamond/blade: base -> mid -> tip = 3 tris,
    // or ultra-light 2-triangle curved blade!)
    // Base left, base right, mid-tip
    const bx0 = offsetX - tx;
    const bz0 = offsetZ - tz;
    const bx1 = offsetX + tx;
    const bz1 = offsetZ + tz;

    const mx0 = offsetX + tiltX * 0.45 - tx * 0.55;
    const mz0 = offsetZ + tiltZ * 0.45 - tz * 0.55;
    const mx1 = offsetX + tiltX * 0.45 + tx * 0.55;
    const mz1 = offsetZ + tiltZ * 0.45 + tz * 0.55;
    const my = h * 0.52;

    const tipX = offsetX + tiltX;
    const tipZ = offsetZ + tiltZ;

    // Triangle 1: base-left, base-right, mid-right
    positions.push(bx0, 0, bz0, bx1, 0, bz1, mx1, my, mz1);
    // Triangle 2: base-left, mid-right, tip
    positions.push(bx0, 0, bz0, mx1, my, mz1, tipX, h, tipZ);
    // Use mx0 subtly via blade lean on triangle 2
    void mx0;
    void mz0;

    for (let k = 0; k < 6; k++) {
      normals.push(0, 1, 0);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geom;
}

/**
 * Stylized low-poly wildflower cluster (tiny stems + 3 blossom cups, ~18 triangles).
 */
export function createWildflowerGeometry(): THREE.BufferGeometry {
  const f1 = new THREE.OctahedronGeometry(0.11, 0);
  f1.scale(1.2, 0.65, 1.2);
  f1.translate(0.0, 0.36, 0.0);

  const f2 = new THREE.OctahedronGeometry(0.085, 0);
  f2.scale(1.15, 0.65, 1.15);
  f2.translate(0.24, 0.29, 0.14);

  const f3 = new THREE.OctahedronGeometry(0.09, 0);
  f3.scale(1.15, 0.65, 1.15);
  f3.translate(-0.2, 0.31, -0.18);

  const merged = mergeSimpleGeometries([f1, f2, f3]);
  f1.dispose();
  f2.dispose();
  f3.dispose();
  return merged;
}

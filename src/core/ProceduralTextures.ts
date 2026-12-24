import * as THREE from 'three';

function createRng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ProceduralTextureSet {
  stoneMap: THREE.CanvasTexture;
  stoneBump: THREE.CanvasTexture;
  stoneRoughness: THREE.CanvasTexture;
  roofMap: THREE.CanvasTexture;
  roofBump: THREE.CanvasTexture;
  woodMap: THREE.CanvasTexture;
  woodBump: THREE.CanvasTexture;
  terrainDetailMap: THREE.CanvasTexture;
  terrainBump: THREE.CanvasTexture;
  contactShadowMap: THREE.CanvasTexture;
  pollenMap: THREE.CanvasTexture;
  dispose: () => void;
}

function configureTiling(tex: THREE.CanvasTexture, repeatX: number, repeatY: number, isColor: boolean): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Weathered limestone/sandstone masonry bricks with subtle moss accents near seams.
 */
function buildStoneTextures(): {
  map: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 256;
  const rng = createRng(90210);

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  // Mortar base
  cCtx.fillStyle = '#736556';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#2a2a2a';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#ededed';
  rCtx.fillRect(0, 0, size, size);

  const rows = 8;
  const rowH = size / rows;

  for (let r = 0; r < rows; r++) {
    const cols = 4 + (r % 2 === 0 ? 0 : 1);
    const colW = size / cols;
    const offset = (r % 2) * (colW * 0.48);

    for (let c = -1; c <= cols; c++) {
      const bx = c * colW + offset;
      const by = r * rowH;
      const gap = 3;
      const bw = colW - gap;
      const bh = rowH - gap;

      // Warm weathered sandstone variation
      const baseR = 202 + Math.floor((rng() - 0.5) * 34);
      const baseG = 186 + Math.floor((rng() - 0.5) * 30);
      const baseB = 158 + Math.floor((rng() - 0.5) * 28);

      cCtx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
      cCtx.beginPath();
      cCtx.roundRect(bx + gap * 0.5, by + gap * 0.5, bw, bh, 4);
      cCtx.fill();

      // Subtle top sunlit bevel on each stone
      cCtx.fillStyle = 'rgba(255, 246, 224, 0.2)';
      cCtx.fillRect(bx + gap, by + gap * 0.6, bw - gap, 4);

      // Subtle lower ambient shade
      cCtx.fillStyle = 'rgba(68, 56, 48, 0.16)';
      cCtx.fillRect(bx + gap, by + bh - 4, bw - gap, 4);

      // Bump height
      const bv = 175 + Math.floor((rng() - 0.5) * 55);
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.beginPath();
      bCtx.roundRect(bx + gap * 0.5, by + gap * 0.5, bw, bh, 4);
      bCtx.fill();

      // Roughness variation
      const rv = 205 + Math.floor((rng() - 0.5) * 35);
      rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rCtx.beginPath();
      rCtx.roundRect(bx + gap * 0.5, by + gap * 0.5, bw, bh, 4);
      rCtx.fill();

      // Subtle weathered speckles
      for (let s = 0; s < 5; s++) {
        const sx = bx + gap + rng() * (bw - gap);
        const sy = by + gap + rng() * (bh - gap);
        const sr = 1.5 + rng() * 3.5;
        cCtx.fillStyle = rng() > 0.5 ? 'rgba(92,82,70,0.16)' : 'rgba(246,236,214,0.14)';
        cCtx.beginPath();
        cCtx.arc(sx, sy, sr, 0, Math.PI * 2);
        cCtx.fill();
      }

      // Moss accents tucked along mortar seams
      if (rng() > 0.58) {
        const mx = bx + rng() * bw;
        const my = by + bh - 1 + (rng() - 0.5) * 4;
        cCtx.fillStyle = 'rgba(96, 128, 62, 0.48)';
        cCtx.beginPath();
        cCtx.ellipse(mx, my, 5 + rng() * 10, 2.5 + rng() * 4, 0, 0, Math.PI * 2);
        cCtx.fill();
        rCtx.fillStyle = 'rgba(245,245,245,0.6)';
        rCtx.beginPath();
        rCtx.ellipse(mx, my, 6 + rng() * 8, 3, 0, 0, Math.PI * 2);
        rCtx.fill();
      }
    }
  }

  return {
    map: configureTiling(new THREE.CanvasTexture(colorCanvas), 3, 3, true),
    bump: configureTiling(new THREE.CanvasTexture(bumpCanvas), 3, 3, false),
    roughness: configureTiling(new THREE.CanvasTexture(roughCanvas), 3, 3, false),
  };
}

/**
 * Terracotta / slate scalloped roof tiles for the watchtower crown.
 */
function buildRoofTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const rng = createRng(44117);

  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  cCtx.fillStyle = '#6f3224';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#303030';
  bCtx.fillRect(0, 0, size, size);

  const rows = 10;
  const cols = 8;
  const rh = size / rows;
  const cw = size / cols;

  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * cw + off;
      const y = r * rh;

      const rr = 178 + Math.floor((rng() - 0.5) * 34);
      const gg = 78 + Math.floor((rng() - 0.5) * 24);
      const bb = 54 + Math.floor((rng() - 0.5) * 18);

      cCtx.fillStyle = `rgb(${rr},${gg},${bb})`;
      cCtx.beginPath();
      cCtx.roundRect(x + 1, y + 1, cw - 2, rh + 3, [2, 2, 10, 10]);
      cCtx.fill();

      cCtx.fillStyle = 'rgba(255, 224, 196, 0.16)';
      cCtx.fillRect(x + 3, y + 2, cw - 6, 3);

      const bv = 170 + Math.floor((rng() - 0.5) * 45);
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.beginPath();
      bCtx.roundRect(x + 1, y + 1, cw - 2, rh + 3, [2, 2, 10, 10]);
      bCtx.fill();
    }
  }

  return {
    map: configureTiling(new THREE.CanvasTexture(cCanvas), 4, 2, true),
    bump: configureTiling(new THREE.CanvasTexture(bCanvas), 4, 2, false),
  };
}

/**
 * Warm weathered timber planks for the watchtower balcony & railings.
 */
function buildWoodTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 128;
  const rng = createRng(77312);

  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  cCtx.fillStyle = '#6f4c34';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#707070';
  bCtx.fillRect(0, 0, size, size);

  const planks = 6;
  const ph = size / planks;
  for (let p = 0; p < planks; p++) {
    const y = p * ph;
    const tone = Math.floor((rng() - 0.5) * 24);
    cCtx.fillStyle = `rgb(${124 + tone},${86 + Math.floor(tone * 0.7)},${58 + Math.floor(tone * 0.5)})`;
    cCtx.fillRect(0, y + 1, size, ph - 2);

    // Grain streaks
    for (let g = 0; g < 6; g++) {
      cCtx.fillStyle = rng() > 0.5 ? 'rgba(65,42,26,0.18)' : 'rgba(195,152,110,0.12)';
      cCtx.fillRect(0, y + 2 + rng() * (ph - 4), size, 1.5);
    }

    bCtx.fillStyle = `rgb(${165 + tone},${165 + tone},${165 + tone})`;
    bCtx.fillRect(0, y + 1, size, ph - 2);
  }

  return {
    map: configureTiling(new THREE.CanvasTexture(cCanvas), 2, 1, true),
    bump: configureTiling(new THREE.CanvasTexture(bCanvas), 2, 1, false),
  };
}

/**
 * Neutral painterly surface detail map multiplied over terrain vertex colors
 * so grass, dirt, and cliffs gain organic brushstroke grain without flat untextured shading.
 */
function buildTerrainDetailTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const rng = createRng(15937);

  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  // Centered near white (0.94) so vertex colors remain vibrant and accurate
  cCtx.fillStyle = '#efefef';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Soft painterly patches
  for (let i = 0; i < 420; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 6 + rng() * 20;
    const ry = 4 + rng() * 14;
    const bright = rng() > 0.48;
    cCtx.fillStyle = bright ? 'rgba(255,253,242,0.16)' : 'rgba(130,126,118,0.12)';
    cCtx.beginPath();
    cCtx.ellipse(x, y, rx, ry, rng() * Math.PI, 0, Math.PI * 2);
    cCtx.fill();

    bCtx.fillStyle = bright ? 'rgba(210,210,210,0.18)' : 'rgba(65,65,65,0.18)';
    bCtx.beginPath();
    bCtx.ellipse(x, y, rx * 0.85, ry * 0.85, rng() * Math.PI, 0, Math.PI * 2);
    bCtx.fill();
  }

  // Subtle diagonal grass/rock striation strokes
  for (let i = 0; i < 520; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 5 + rng() * 11;
    const bright = rng() > 0.5;
    cCtx.strokeStyle = bright ? 'rgba(255,255,244,0.15)' : 'rgba(108,104,96,0.13)';
    cCtx.lineWidth = 1.2 + rng() * 1.4;
    cCtx.beginPath();
    cCtx.moveTo(x, y);
    cCtx.lineTo(x + (rng() - 0.5) * 4, y - len);
    cCtx.stroke();

    bCtx.strokeStyle = bright ? 'rgba(220,220,220,0.22)' : 'rgba(55,55,55,0.22)';
    bCtx.lineWidth = 1.2;
    bCtx.beginPath();
    bCtx.moveTo(x, y);
    bCtx.lineTo(x + (rng() - 0.5) * 4, y - len);
    bCtx.stroke();
  }

  return {
    map: configureTiling(new THREE.CanvasTexture(cCanvas), 6, 6, true),
    bump: configureTiling(new THREE.CanvasTexture(bCanvas), 6, 6, false),
  };
}

/**
 * Soft radial contact shadow decal placed directly under the explorer's feet.
 */
function buildContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.48);
  grad.addColorStop(0, 'rgba(18, 28, 42, 0.58)');
  grad.addColorStop(0.55, 'rgba(18, 28, 42, 0.28)');
  grad.addColorStop(1, 'rgba(18, 28, 42, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Soft glowing sunlit pollen sprite texture.
 */
function buildPollenTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size * 0.48);
  grad.addColorStop(0, 'rgba(255, 248, 210, 1)');
  grad.addColorStop(0.45, 'rgba(255, 232, 168, 0.65)');
  grad.addColorStop(1, 'rgba(255, 224, 150, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextures(): ProceduralTextureSet {
  const stone = buildStoneTextures();
  const roof = buildRoofTextures();
  const wood = buildWoodTextures();
  const terrain = buildTerrainDetailTextures();
  const contactShadowMap = buildContactShadowTexture();
  const pollenMap = buildPollenTexture();

  return {
    stoneMap: stone.map,
    stoneBump: stone.bump,
    stoneRoughness: stone.roughness,
    roofMap: roof.map,
    roofBump: roof.bump,
    woodMap: wood.map,
    woodBump: wood.bump,
    terrainDetailMap: terrain.map,
    terrainBump: terrain.bump,
    contactShadowMap,
    pollenMap,
    dispose: () => {
      stone.map.dispose();
      stone.bump.dispose();
      stone.roughness.dispose();
      roof.map.dispose();
      roof.bump.dispose();
      wood.map.dispose();
      wood.bump.dispose();
      terrain.map.dispose();
      terrain.bump.dispose();
      contactShadowMap.dispose();
      pollenMap.dispose();
    },
  };
}

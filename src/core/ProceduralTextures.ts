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
 * Crisp 512×512 weathered limestone/sandstone masonry bricks with chiseled bevels,
 * hairline stone cracks, and moss accents tucked along mortar seams.
 */
function buildStoneTextures(): {
  map: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 512;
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

  // Deep recessed mortar base
  cCtx.fillStyle = '#6c5f50';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#242424';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#f0f0f0';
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
      const gap = 5;
      const bw = colW - gap;
      const bh = rowH - gap;

      // Warm weathered sandstone variation
      const baseR = 204 + Math.floor((rng() - 0.5) * 34);
      const baseG = 188 + Math.floor((rng() - 0.5) * 30);
      const baseB = 160 + Math.floor((rng() - 0.5) * 28);

      cCtx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
      cCtx.beginPath();
      cCtx.roundRect(bx + gap * 0.5, by + gap * 0.5, bw, bh, 7);
      cCtx.fill();

      // Crisp top sunlit bevel on each stone block
      cCtx.fillStyle = 'rgba(255, 248, 228, 0.24)';
      cCtx.fillRect(bx + gap, by + gap * 0.7, bw - gap, 6);

      // Subtle left edge highlight
      cCtx.fillStyle = 'rgba(255, 244, 220, 0.12)';
      cCtx.fillRect(bx + gap * 0.8, by + gap, 4, bh - gap * 1.5);

      // Subtle lower ambient shade
      cCtx.fillStyle = 'rgba(62, 50, 42, 0.2)';
      cCtx.fillRect(bx + gap, by + bh - 6, bw - gap, 6);

      // Bump height with beveled rim
      const bv = 178 + Math.floor((rng() - 0.5) * 52);
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.beginPath();
      bCtx.roundRect(bx + gap * 0.5, by + gap * 0.5, bw, bh, 7);
      bCtx.fill();
      bCtx.fillStyle = 'rgba(255,255,255,0.16)';
      bCtx.fillRect(bx + gap, by + gap * 0.8, bw - gap, 5);

      // Roughness variation
      const rv = 202 + Math.floor((rng() - 0.5) * 38);
      rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rCtx.beginPath();
      rCtx.roundRect(bx + gap * 0.5, by + gap * 0.5, bw, bh, 7);
      rCtx.fill();

      // Weathered stone speckles & pitting
      for (let s = 0; s < 10; s++) {
        const sx = bx + gap + rng() * (bw - gap);
        const sy = by + gap + rng() * (bh - gap);
        const sr = 2 + rng() * 5.5;
        cCtx.fillStyle = rng() > 0.5 ? 'rgba(86,76,64,0.16)' : 'rgba(248,238,218,0.14)';
        cCtx.beginPath();
        cCtx.arc(sx, sy, sr, 0, Math.PI * 2);
        cCtx.fill();
      }

      // Occasional crisp hairline weathering crack
      if (rng() > 0.66) {
        const cx1 = bx + gap + rng() * (bw * 0.6);
        const cy1 = by + gap + rng() * (bh * 0.4);
        const cx2 = cx1 + (rng() - 0.3) * 28;
        const cy2 = cy1 + 10 + rng() * 20;
        cCtx.strokeStyle = 'rgba(72, 60, 48, 0.26)';
        cCtx.lineWidth = 1.4;
        cCtx.beginPath();
        cCtx.moveTo(cx1, cy1);
        cCtx.lineTo((cx1 + cx2) * 0.5 + (rng() - 0.5) * 6, (cy1 + cy2) * 0.5);
        cCtx.lineTo(cx2, cy2);
        cCtx.stroke();

        bCtx.strokeStyle = 'rgba(55, 55, 55, 0.45)';
        bCtx.lineWidth = 1.6;
        bCtx.beginPath();
        bCtx.moveTo(cx1, cy1);
        bCtx.lineTo(cx2, cy2);
        bCtx.stroke();
      }

      // Moss accents tucked along mortar seams
      if (rng() > 0.56) {
        const mx = bx + rng() * bw;
        const my = by + bh - 2 + (rng() - 0.5) * 6;
        cCtx.fillStyle = 'rgba(92, 126, 58, 0.5)';
        cCtx.beginPath();
        cCtx.ellipse(mx, my, 9 + rng() * 18, 4 + rng() * 7, 0, 0, Math.PI * 2);
        cCtx.fill();
        rCtx.fillStyle = 'rgba(248,248,248,0.65)';
        rCtx.beginPath();
        rCtx.ellipse(mx, my, 10 + rng() * 16, 5, 0, 0, Math.PI * 2);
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
 * Crisp 512×512 terracotta / slate scalloped roof tiles for the watchtower crown.
 */
function buildRoofTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 512;
  const rng = createRng(44117);

  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  cCtx.fillStyle = '#6b2f22';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#2c2c2c';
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

      const rr = 180 + Math.floor((rng() - 0.5) * 34);
      const gg = 78 + Math.floor((rng() - 0.5) * 24);
      const bb = 54 + Math.floor((rng() - 0.5) * 18);

      cCtx.fillStyle = `rgb(${rr},${gg},${bb})`;
      cCtx.beginPath();
      cCtx.roundRect(x + 2, y + 2, cw - 4, rh + 6, [4, 4, 18, 18]);
      cCtx.fill();

      cCtx.fillStyle = 'rgba(255, 228, 198, 0.18)';
      cCtx.fillRect(x + 5, y + 4, cw - 10, 5);

      const bv = 172 + Math.floor((rng() - 0.5) * 44);
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.beginPath();
      bCtx.roundRect(x + 2, y + 2, cw - 4, rh + 6, [4, 4, 18, 18]);
      bCtx.fill();
    }
  }

  return {
    map: configureTiling(new THREE.CanvasTexture(cCanvas), 4, 2, true),
    bump: configureTiling(new THREE.CanvasTexture(bCanvas), 4, 2, false),
  };
}

/**
 * Crisp 256×256 warm weathered timber planks for the watchtower balcony & railings.
 */
function buildWoodTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const rng = createRng(77312);

  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  cCtx.fillStyle = '#64442e';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#686868';
  bCtx.fillRect(0, 0, size, size);

  const planks = 6;
  const ph = size / planks;
  for (let p = 0; p < planks; p++) {
    const y = p * ph;
    const tone = Math.floor((rng() - 0.5) * 24);
    cCtx.fillStyle = `rgb(${126 + tone},${88 + Math.floor(tone * 0.7)},${58 + Math.floor(tone * 0.5)})`;
    cCtx.fillRect(0, y + 2, size, ph - 4);

    // Rich wood grain streaks
    for (let g = 0; g < 12; g++) {
      cCtx.fillStyle = rng() > 0.5 ? 'rgba(62,40,24,0.2)' : 'rgba(202,158,116,0.14)';
      cCtx.fillRect(0, y + 3 + rng() * (ph - 6), size, 2.2);
    }

    bCtx.fillStyle = `rgb(${168 + tone},${168 + tone},${168 + tone})`;
    bCtx.fillRect(0, y + 2, size, ph - 4);
  }

  return {
    map: configureTiling(new THREE.CanvasTexture(cCanvas), 2, 1, true),
    bump: configureTiling(new THREE.CanvasTexture(bCanvas), 2, 1, false),
  };
}

/**
 * Crisp 512×512 seamless painterly terrain surface detail map multiplied over vertex colors
 * so meadows, terracotta cliffs, and alpine snowfields gain organic brushstroke grain.
 */
function buildTerrainDetailTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 512;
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

  // Seamless wrapping helper so 512x512 tiles have zero visible grid seams
  const drawWrappedEllipse = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    rx: number,
    ry: number,
    rot: number
  ): void => {
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = x + ox * size;
        const py = y + oy * size;
        if (px + rx < 0 || px - rx > size || py + ry < 0 || py - ry > size) continue;
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, rot, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  // Soft painterly organic patches
  for (let i = 0; i < 620; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 10 + rng() * 32;
    const ry = 7 + rng() * 22;
    const rot = rng() * Math.PI;
    const bright = rng() > 0.48;
    cCtx.fillStyle = bright ? 'rgba(255,253,242,0.16)' : 'rgba(126,122,114,0.12)';
    drawWrappedEllipse(cCtx, x, y, rx, ry, rot);

    bCtx.fillStyle = bright ? 'rgba(214,214,214,0.18)' : 'rgba(62,62,62,0.18)';
    drawWrappedEllipse(bCtx, x, y, rx * 0.85, ry * 0.85, rot);
  }

  // Crisp diagonal grass/rock striation brushstrokes
  for (let i = 0; i < 950; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 8 + rng() * 18;
    const dx = (rng() - 0.5) * 6;
    const bright = rng() > 0.5;
    cCtx.strokeStyle = bright ? 'rgba(255,255,244,0.16)' : 'rgba(104,100,92,0.14)';
    cCtx.lineWidth = 1.4 + rng() * 1.8;
    cCtx.beginPath();
    cCtx.moveTo(x, y);
    cCtx.lineTo(x + dx, y - len);
    cCtx.stroke();

    bCtx.strokeStyle = bright ? 'rgba(224,224,224,0.22)' : 'rgba(52,52,52,0.22)';
    bCtx.lineWidth = 1.4;
    bCtx.beginPath();
    bCtx.moveTo(x, y);
    bCtx.lineTo(x + dx, y - len);
    bCtx.stroke();
  }

  // Fine mineral/pebble micro-grain for crisp close-up ground readability
  for (let i = 0; i < 540; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 1.1 + rng() * 2.4;
    const bright = rng() > 0.5;
    cCtx.fillStyle = bright ? 'rgba(255,252,240,0.18)' : 'rgba(92,86,78,0.16)';
    cCtx.beginPath();
    cCtx.arc(x, y, r, 0, Math.PI * 2);
    cCtx.fill();

    bCtx.fillStyle = bright ? 'rgba(230,230,230,0.24)' : 'rgba(46,46,46,0.24)';
    bCtx.beginPath();
    bCtx.arc(x, y, r, 0, Math.PI * 2);
    bCtx.fill();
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

import * as THREE from 'three';
import { getTerrainHeight, LANDMARK_X, LANDMARK_Z, WATER_LEVEL } from '../world/TerrainNoise';
import { WindShards } from '../world/WindShards';
import { CampNPCs } from '../world/CampNPCs';
import { AudioManager } from '../audio/AudioManager';

interface MapLandmark {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
}

const MAP_WORLD_MIN_X = -105;
const MAP_WORLD_MAX_X = 115;
const MAP_WORLD_MIN_Z = -125;
const MAP_WORLD_MAX_Z = 75;
const MAP_SIZE = 280;

/**
 * Toggleable stylized World Map modal with Fast Travel.
 * Renders the terrain onto a 2D canvas **once** at startup so normal gameplay pays 0 FPS cost.
 */
export class WorldMap {
  private readonly modalEl: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly terrainImg: HTMLCanvasElement;
  private readonly selectedLabelEl: HTMLElement;
  private readonly travelBtn: HTMLButtonElement;
  private readonly fadeEl: HTMLElement;

  private readonly windShards: WindShards;
  private readonly audio: AudioManager;
  private readonly onTeleport: (x: number, y: number, z: number) => void;

  private readonly landmarks: MapLandmark[];
  private selectedLandmark: MapLandmark | null = null;
  private open = false;

  constructor(
    windShards: WindShards,
    campNpcs: CampNPCs,
    audio: AudioManager,
    onTeleport: (x: number, y: number, z: number) => void
  ) {
    this.windShards = windShards;
    this.audio = audio;
    this.onTeleport = onTeleport;

    this.modalEl = document.getElementById('world-map-modal')!;
    this.toggleBtn = document.getElementById('map-toggle') as HTMLButtonElement;
    this.closeBtn = document.getElementById('map-close') as HTMLButtonElement;
    this.canvas = document.getElementById('world-map-canvas') as HTMLCanvasElement;
    this.canvas.width = MAP_SIZE;
    this.canvas.height = MAP_SIZE;
    this.ctx = this.canvas.getContext('2d')!;
    this.selectedLabelEl = document.getElementById('map-selected-label')!;
    this.travelBtn = document.getElementById('map-fast-travel') as HTMLButtonElement;
    this.fadeEl = document.getElementById('fade-overlay')!;

    const towerGroundY = getTerrainHeight(LANDMARK_X, LANDMARK_Z);
    const elowenPos = campNpcs.getNpcPosition('elowen');
    const rowanPos = campNpcs.getNpcPosition('rowan');
    const towerBaseX = elowenPos.x + 2.2;
    const towerBaseZ = elowenPos.z + 2.2;
    const coastalX = rowanPos.x + 2.0;
    const coastalZ = rowanPos.z + 1.8;

    this.landmarks = [
      {
        id: 'tower-base',
        label: 'Watchtower Base',
        x: towerBaseX,
        y: getTerrainHeight(towerBaseX, towerBaseZ),
        z: towerBaseZ,
      },
      {
        id: 'tower-summit',
        label: 'Watchtower Summit',
        x: LANDMARK_X - 1.5,
        y: towerGroundY + 2.05,
        z: LANDMARK_Z + 4.3,
      },
      {
        id: 'coastal-camp',
        label: 'Coastal Camp',
        x: coastalX,
        y: getTerrainHeight(coastalX, coastalZ),
        z: coastalZ,
      },
    ];

    // Pre-bake stylized terrain map once
    this.terrainImg = this.bakeTerrainCanvas();

    this.toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setOpen(!this.open);
    });
    this.closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setOpen(false);
    });
    this.travelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.performFastTravel();
    });
    this.canvas.addEventListener('click', (e) => {
      this.handleCanvasTap(e);
    });
  }

  public isOpen(): boolean {
    return this.open;
  }

  public setOpen(next: boolean): void {
    this.open = next;
    this.modalEl.hidden = !next;
    this.audio.ensureUnlocked();
    this.audio.playDialogueBlip(next);
    if (!next) {
      this.selectedLandmark = null;
      this.selectedLabelEl.textContent = 'Tap a landmark pin to Fast Travel';
      this.travelBtn.hidden = true;
    }
  }

  private bakeTerrainCanvas(): HTMLCanvasElement {
    const off = document.createElement('canvas');
    off.width = MAP_SIZE;
    off.height = MAP_SIZE;
    const octx = off.getContext('2d')!;
    const img = octx.createImageData(MAP_SIZE, MAP_SIZE);
    const data = img.data;

    for (let py = 0; py < MAP_SIZE; py++) {
      const tz = py / (MAP_SIZE - 1);
      const wz = MAP_WORLD_MIN_Z + tz * (MAP_WORLD_MAX_Z - MAP_WORLD_MIN_Z);
      for (let px = 0; px < MAP_SIZE; px++) {
        const tx = px / (MAP_SIZE - 1);
        const wx = MAP_WORLD_MIN_X + tx * (MAP_WORLD_MAX_X - MAP_WORLD_MIN_X);
        const h = getTerrainHeight(wx, wz);

        let r = 64, g = 148, b = 172; // Deep water
        if (h < WATER_LEVEL - 1.5) {
          r = 46; g = 118; b = 146;
        } else if (h < WATER_LEVEL + 0.15) {
          r = 68; g = 174; b = 188; // Shallow turquoise
        } else if (h < WATER_LEVEL + 2.2) {
          r = 226; g = 202; b = 152; // Sandy shore
        } else if (h < 10.5) {
          r = 112; g = 166; b = 82; // Sunlit meadow
        } else if (h < 16.5) {
          r = 92; g = 138; b = 74; // Highland ridge
        } else {
          r = 156; g = 142; b = 128; // Rocky peaks
        }

        // Subtle topographic contour rings
        if (h > WATER_LEVEL + 0.5 && Math.abs((h % 4) - 0.1) < 0.18) {
          r = Math.max(0, r - 18);
          g = Math.max(0, g - 16);
          b = Math.max(0, b - 14);
        }

        const idx = (py * MAP_SIZE + px) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    return off;
  }

  private worldToMap(wx: number, wz: number): [number, number] {
    const px = ((wx - MAP_WORLD_MIN_X) / (MAP_WORLD_MAX_X - MAP_WORLD_MIN_X)) * MAP_SIZE;
    const py = ((wz - MAP_WORLD_MIN_Z) / (MAP_WORLD_MAX_Z - MAP_WORLD_MIN_Z)) * MAP_SIZE;
    return [px, py];
  }

  private handleCanvasTap(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = MAP_SIZE / rect.width;
    const scaleY = MAP_SIZE / rect.height;
    const cx = (e.clientX - rect.left) * scaleX;
    const cy = (e.clientY - rect.top) * scaleY;

    let best: MapLandmark | null = null;
    let bestDist = 26;
    for (const lm of this.landmarks) {
      const [lx, ly] = this.worldToMap(lm.x, lm.z);
      const d = Math.hypot(cx - lx, cy - ly);
      if (d < bestDist) {
        bestDist = d;
        best = lm;
      }
    }

    this.selectedLandmark = best;
    if (best) {
      this.selectedLabelEl.textContent = best.label;
      this.travelBtn.hidden = false;
      this.audio.playDialogueBlip(false);
    } else {
      this.selectedLabelEl.textContent = 'Tap a landmark pin to Fast Travel';
      this.travelBtn.hidden = true;
    }
  }

  private performFastTravel(): void {
    if (!this.selectedLandmark) return;
    const target = this.selectedLandmark;
    this.audio.playFastTravel();
    this.setOpen(false);

    this.fadeEl.classList.add('is-active');
    window.setTimeout(() => {
      this.onTeleport(target.x, target.y, target.z);
      window.setTimeout(() => {
        this.fadeEl.classList.remove('is-active');
      }, 180);
    }, 240);
  }

  public renderIfOpen(playerPos: THREE.Vector3, cameraYaw: number): void {
    if (!this.open) return;
    const ctx = this.ctx;
    ctx.drawImage(this.terrainImg, 0, 0);

    // Draw Wind Shard pins (dimmed once collected)
    const spots = this.windShards.getSpots();
    for (let i = 0; i < spots.length; i++) {
      const [sx, sy] = this.worldToMap(spots[i].x, spots[i].z);
      const done = this.windShards.isCollected(i);
      ctx.beginPath();
      ctx.arc(sx, sy, done ? 2.6 : 4.2, 0, Math.PI * 2);
      ctx.fillStyle = done ? 'rgba(200,220,220,0.42)' : '#6efcf0';
      ctx.fill();
      if (!done) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    // Draw landmark pins
    for (const lm of this.landmarks) {
      const [lx, ly] = this.worldToMap(lm.x, lm.z);
      const isSelected = this.selectedLandmark?.id === lm.id;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(Math.PI / 4);
      const sz = isSelected ? 10 : 7.5;
      ctx.fillStyle = lm.id === 'coastal-camp' ? '#f2b84b' : '#e46a46';
      ctx.strokeStyle = isSelected ? '#ffffff' : 'rgba(255,250,238,0.9)';
      ctx.lineWidth = isSelected ? 2.5 : 1.5;
      ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
      ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }

    // Draw live Player heading arrow
    const [px, py] = this.worldToMap(playerPos.x, playerPos.z);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-cameraYaw);
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.5, 6);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#1e2c38';
    ctx.lineWidth = 1.6;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

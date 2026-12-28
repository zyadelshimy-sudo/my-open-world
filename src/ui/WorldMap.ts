import * as THREE from 'three';
import {
  FROSTPEAK_X,
  FROSTPEAK_Z,
  getBiomeWeights,
  getTerrainHeight,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
  type BiomeId,
} from '../world/TerrainNoise';
import { WindShards } from '../world/WindShards';
import { CampNPCs } from '../world/CampNPCs';
import { TreasureChests } from '../world/TreasureChests';
import { Watchtower } from '../world/Watchtower';
import { SKY_BRIDGES, SKY_ISLANDS, SKY_SANCTUARY_INDEX } from '../world/SkyIslands';
import { AudioManager } from '../audio/AudioManager';

export interface ShrineMapSummary {
  id: string;
  name: string;
  biome: BiomeId;
  x: number;
  y: number;
  z: number;
  discovered: boolean;
  cleared: boolean;
}

interface MapLandmark {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  biomeRequired?: BiomeId;
  requiresBeacon?: boolean;
  isShrine?: boolean;
  shrineDiscovered?: boolean;
  shrineCleared?: boolean;
  color: string;
}

const MAP_WORLD_MIN_X = -195;
const MAP_WORLD_MAX_X = 215;
const MAP_WORLD_MIN_Z = -245;
const MAP_WORLD_MAX_Z = 215;
const MAP_SIZE = 280;

/**
 * Toggleable stylized World Map modal showing all 3 biomes color-coded
 * (Emerald Coast, Sunstone Canyon, Frostpeak Summit) with discoverable Fast Travel pins,
 * Wind Shards, 15 Treasure Chest pins, and 3 Ancient Challenge Shrine pins.
 * Renders terrain onto an offscreen 2D canvas **once** at startup (0 FPS impact in gameplay).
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
  private readonly treasureChests: TreasureChests;
  private readonly watchtower: Watchtower;
  private readonly audio: AudioManager;
  private readonly isDiscovered: (b: BiomeId) => boolean;
  private readonly onTeleport: (x: number, y: number, z: number) => void;

  private readonly landmarks: MapLandmark[];
  private shrineProvider: (() => ShrineMapSummary[]) | null = null;
  private fastTravelDisabled = false;
  private selectedLandmark: MapLandmark | null = null;
  private open = false;

  public setShrineProvider(provider: () => ShrineMapSummary[]): void {
    this.shrineProvider = provider;
  }

  public setFastTravelDisabled(disabled: boolean): void {
    this.fastTravelDisabled = disabled;
    if (disabled && this.travelBtn) {
      this.travelBtn.hidden = true;
    }
  }

  constructor(
    windShards: WindShards,
    campNpcs: CampNPCs,
    treasureChests: TreasureChests,
    watchtower: Watchtower,
    audio: AudioManager,
    isDiscovered: (b: BiomeId) => boolean,
    onTeleport: (x: number, y: number, z: number) => void
  ) {
    this.windShards = windShards;
    this.treasureChests = treasureChests;
    this.watchtower = watchtower;
    this.audio = audio;
    this.isDiscovered = isDiscovered;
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

    const summitLand = watchtower.getSummitLandingPos(new THREE.Vector3());
    const elowenPos = campNpcs.getNpcPosition('elowen');
    const rowanPos = campNpcs.getNpcPosition('rowan');
    const towerBaseX = elowenPos.x + 2.2;
    const towerBaseZ = elowenPos.z + 2.6;
    const coastalX = rowanPos.x + 2.0;
    const coastalZ = rowanPos.z + 1.8;

    this.landmarks = [
      {
        id: 'tower-base',
        label: 'Watchtower Base',
        x: towerBaseX,
        y: getTerrainHeight(towerBaseX, towerBaseZ),
        z: towerBaseZ,
        color: '#e46a46',
      },
      {
        id: 'tower-summit',
        label: 'Watchtower Summit',
        x: summitLand.x,
        y: summitLand.y,
        z: summitLand.z,
        requiresBeacon: true,
        color: '#ffd95c',
      },
      {
        id: 'coastal-camp',
        label: 'Coastal Camp',
        x: coastalX,
        y: getTerrainHeight(coastalX, coastalZ),
        z: coastalZ,
        color: '#f2b84b',
      },
      {
        id: 'sunstone-ruins',
        label: 'Sunstone Ruins',
        x: SUNSTONE_X - 2.0,
        y: getTerrainHeight(SUNSTONE_X - 2.0, SUNSTONE_Z + 8.5),
        z: SUNSTONE_Z + 8.5,
        biomeRequired: 'sunstone',
        color: '#ff9d42',
      },
      {
        id: 'frostpeak-summit',
        label: 'Frostpeak Summit',
        x: FROSTPEAK_X + 2.5,
        y: getTerrainHeight(FROSTPEAK_X + 2.5, FROSTPEAK_Z + 7.2),
        z: FROSTPEAK_Z + 7.2,
        biomeRequired: 'frostpeak',
        color: '#88e8ff',
      },
      {
        id: 'skybound-sanctuary',
        label: 'Skybound Sanctuary',
        x: SKY_ISLANDS[SKY_SANCTUARY_INDEX].x,
        y: SKY_ISLANDS[SKY_SANCTUARY_INDEX].topY + 0.65,
        z: SKY_ISLANDS[SKY_SANCTUARY_INDEX].z + 5.2,
        biomeRequired: 'skybound',
        color: '#7efcf0',
      },
    ];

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
    const w = { emerald: 1, sunstone: 0, frostpeak: 0 };

    for (let py = 0; py < MAP_SIZE; py++) {
      const tz = py / (MAP_SIZE - 1);
      const wz = MAP_WORLD_MIN_Z + tz * (MAP_WORLD_MAX_Z - MAP_WORLD_MIN_Z);
      for (let px = 0; px < MAP_SIZE; px++) {
        const tx = px / (MAP_SIZE - 1);
        const wx = MAP_WORLD_MIN_X + tx * (MAP_WORLD_MAX_X - MAP_WORLD_MIN_X);
        const h = getTerrainHeight(wx, wz);
        getBiomeWeights(wx, wz, w);

        let r = 56, g = 138, b = 166;
        if (h < WATER_LEVEL - 1.5) {
          r = 44; g = 110; b = 140;
        } else if (h < WATER_LEVEL + 0.15) {
          r = 68; g = 172; b = 186;
        } else {
          // Base Emerald Coast
          let er = 108, eg = 162, eb = 80;
          if (h < WATER_LEVEL + 2.2) { er = 224; eg = 200; eb = 152; }
          else if (h > 14) { er = 138; eg = 128; eb = 114; }

          // Sunstone Canyon terracotta/ochre
          const sr = h > 12 ? 179 : 214;
          const sg = h > 12 ? 92 : 142;
          const sb = h > 12 ? 56 : 86;

          // Frostpeak Summit snow/slate
          const fr = h > 19 ? 222 : h > 11 ? 162 : 112;
          const fg = h > 19 ? 232 : h > 11 ? 182 : 128;
          const fb = h > 19 ? 242 : h > 11 ? 202 : 144;

          r = er * w.emerald + sr * w.sunstone + fr * w.frostpeak;
          g = eg * w.emerald + sg * w.sunstone + fg * w.frostpeak;
          b = eb * w.emerald + sb * w.sunstone + fb * w.frostpeak;
        }

        if (h > WATER_LEVEL + 0.5 && Math.abs((h % 5) - 0.1) < 0.22) {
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

  private isLandmarkUnlocked(lm: MapLandmark): boolean {
    if (lm.requiresBeacon && !this.watchtower.isBeaconActivated()) return false;
    if (lm.biomeRequired && !this.isDiscovered(lm.biomeRequired)) return false;
    return true;
  }

  private getShrineLandmarks(): MapLandmark[] {
    if (!this.shrineProvider) return [];
    return this.shrineProvider().map((s) => ({
      id: `shrine-${s.id}`,
      label: s.cleared ? `${s.name} ✓` : s.name,
      x: s.x,
      y: s.y,
      z: s.z,
      isShrine: true,
      shrineDiscovered: s.discovered,
      shrineCleared: s.cleared,
      color: s.cleared ? '#67f59c' : s.biome === 'sunstone' ? '#ffd25c' : s.biome === 'frostpeak' ? '#7de4ff' : '#4ef5e6',
    }));
  }

  private handleCanvasTap(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = MAP_SIZE / rect.width;
    const scaleY = MAP_SIZE / rect.height;
    const cx = (e.clientX - rect.left) * scaleX;
    const cy = (e.clientY - rect.top) * scaleY;

    let best: MapLandmark | null = null;
    let bestDist = 26;
    const allPins = [...this.landmarks, ...this.getShrineLandmarks()];
    for (const lm of allPins) {
      if (lm.isShrine) {
        if (!lm.shrineDiscovered) continue;
      } else if (!this.isLandmarkUnlocked(lm)) {
        continue;
      }
      const [lx, ly] = this.worldToMap(lm.x, lm.z);
      const d = Math.hypot(cx - lx, cy - ly);
      if (d < bestDist) {
        bestDist = d;
        best = lm;
      }
    }

    this.selectedLandmark = best;
    if (best) {
      this.selectedLabelEl.textContent = this.fastTravelDisabled
        ? `${best.label} (Exit Shrine to travel)`
        : best.label;
      this.travelBtn.hidden = this.fastTravelDisabled;
      this.audio.playDialogueBlip(false);
    } else {
      this.selectedLabelEl.textContent = this.fastTravelDisabled
        ? 'Exit the Shrine to Fast Travel'
        : this.watchtower.isBeaconActivated()
          ? 'Tap a landmark or Shrine pin to Fast Travel'
          : 'Sync Watchtower Beacon to reveal shards & Summit travel';
      this.travelBtn.hidden = true;
    }
  }

  private performFastTravel(): void {
    if (!this.selectedLandmark || this.fastTravelDisabled) return;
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

    const beaconSynced = this.watchtower.isBeaconActivated();
    const localRevealSq = 48 * 48;

    // Draw subtle Watchtower Beacon sync aura on map once activated
    if (beaconSynced) {
      const [tx, ty] = this.worldToMap(LANDMARK_X, LANDMARK_Z);
      ctx.beginPath();
      ctx.arc(tx, ty, 38, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 222, 108, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Draw Floating Sky Islands ("Skybound Archipelago") & glowing Wind Bridges above the bay
    ctx.save();
    ctx.strokeStyle = 'rgba(110, 248, 238, 0.55)';
    ctx.lineWidth = 1.6;
    for (let i = 0; i < SKY_BRIDGES.length; i++) {
      const b = SKY_BRIDGES[i];
      const [ax, ay] = this.worldToMap(SKY_ISLANDS[b.fromIdx].x, SKY_ISLANDS[b.fromIdx].z);
      const [bx, by] = this.worldToMap(SKY_ISLANDS[b.toIdx].x, SKY_ISLANDS[b.toIdx].z);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    for (let i = 0; i < SKY_ISLANDS.length; i++) {
      const isl = SKY_ISLANDS[i];
      const [ix, iy] = this.worldToMap(isl.x, isl.z);
      const mapR = Math.max(4.5, (isl.radius / (MAP_WORLD_MAX_X - MAP_WORLD_MIN_X)) * MAP_SIZE * 1.15);
      ctx.beginPath();
      ctx.arc(ix, iy, mapR, 0, Math.PI * 2);
      ctx.fillStyle = isl.isSanctuary ? 'rgba(98, 224, 178, 0.78)' : 'rgba(84, 198, 152, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 255, 246, 0.85)';
      ctx.lineWidth = isl.isSanctuary ? 1.6 : 1.1;
      ctx.stroke();
    }
    ctx.restore();

    // Draw Wind Shard pins (revealed island-wide once Watchtower Beacon is synced, else nearby/collected)
    const spots = this.windShards.getSpots();
    for (let i = 0; i < spots.length; i++) {
      const done = this.windShards.isCollected(i);
      const sdx = spots[i].x - playerPos.x;
      const sdz = spots[i].z - playerPos.z;
      if (!done && !beaconSynced && sdx * sdx + sdz * sdz > localRevealSq) continue;
      const [sx, sy] = this.worldToMap(spots[i].x, spots[i].z);
      ctx.beginPath();
      ctx.arc(sx, sy, done ? 2.2 : 3.8, 0, Math.PI * 2);
      ctx.fillStyle = done ? 'rgba(200,220,220,0.42)' : '#6efcf0';
      ctx.fill();
      if (!done && beaconSynced) {
        ctx.strokeStyle = 'rgba(18, 42, 48, 0.78)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Draw 15 Treasure Chest pins (revealed island-wide once Watchtower Beacon is synced, else nearby/opened)
    const chests = this.treasureChests.getChestSummaries();
    for (let i = 0; i < chests.length; i++) {
      const c = chests[i];
      const cdx = c.spot.x - playerPos.x;
      const cdz = c.spot.z - playerPos.z;
      if (!c.opened && !beaconSynced && cdx * cdx + cdz * cdz > localRevealSq) continue;
      const [cx, cy] = this.worldToMap(c.spot.x, c.spot.z);
      if (c.opened) {
        ctx.fillStyle = 'rgba(210, 200, 175, 0.35)';
        ctx.fillRect(cx - 2.2, cy - 2.2, 4.4, 4.4);
      } else {
        ctx.fillStyle = '#ffdf5c';
        ctx.strokeStyle = '#3b2408';
        ctx.lineWidth = 1.2;
        ctx.fillRect(cx - 3.2, cy - 2.8, 6.4, 5.6);
        ctx.strokeRect(cx - 3.2, cy - 2.8, 6.4, 5.6);
      }
    }

    // Draw landmark pins (biome & Watchtower Summit pins appear once unlocked)
    for (const lm of this.landmarks) {
      if (!this.isLandmarkUnlocked(lm)) continue;
      const [lx, ly] = this.worldToMap(lm.x, lm.z);
      const isSelected = this.selectedLandmark?.id === lm.id;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(Math.PI / 4);
      const sz = isSelected ? 10 : 7.5;
      ctx.fillStyle = lm.color;
      ctx.strokeStyle = isSelected ? '#ffffff' : 'rgba(255,250,238,0.9)';
      ctx.lineWidth = isSelected ? 2.5 : 1.5;
      ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
      ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }

    // Draw Ancient Challenge Shrine pins (dimmed until discovered, glowing diamond S, green ✓ when cleared)
    const shrines = this.getShrineLandmarks();
    for (const sm of shrines) {
      const [lx, ly] = this.worldToMap(sm.x, sm.z);
      const isSelected = this.selectedLandmark?.id === sm.id;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.save();
      ctx.rotate(Math.PI / 4);
      const sz = isSelected ? 12.5 : 10.5;
      ctx.fillStyle = sm.shrineDiscovered ? sm.color : 'rgba(20, 32, 46, 0.72)';
      ctx.strokeStyle = isSelected ? '#ffffff' : sm.shrineDiscovered ? '#eaffff' : 'rgba(130, 210, 225, 0.5)';
      ctx.lineWidth = isSelected ? 2.5 : 1.6;
      ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
      ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
      ctx.restore();
      ctx.font = 'bold 8px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = sm.shrineDiscovered ? '#071a26' : 'rgba(190, 235, 245, 0.7)';
      ctx.fillText('S', 0, 0.5);
      if (sm.shrineCleared) {
        ctx.beginPath();
        ctx.arc(6.5, -6.5, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#22c55e';
        ctx.fill();
        ctx.strokeStyle = '#071a26';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.font = 'bold 6.5px sans-serif';
        ctx.fillStyle = '#041a0d';
        ctx.fillText('✓', 6.5, -6.0);
      }
      ctx.restore();
    }

    // Draw live Player heading arrow
    const [px, py] = this.worldToMap(playerPos.x, playerPos.z);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-cameraYaw);
    ctx.beginPath();
    ctx.moveTo(0, -7.5);
    ctx.lineTo(5, 5.5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5, 5.5);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#1e2c38';
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

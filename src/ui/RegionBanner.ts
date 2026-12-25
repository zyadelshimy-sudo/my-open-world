import { type BiomeId } from '../world/TerrainNoise';

const STORAGE_KEY = 'windcrest_discovered_biomes_v1';

const BIOME_TITLES: Record<BiomeId, { title: string; subtitle: string }> = {
  emerald: { title: 'Emerald Coast', subtitle: 'Windcrest Meadows' },
  sunstone: { title: 'Sunstone Canyon', subtitle: 'Ancient Terracotta Mesas' },
  frostpeak: { title: 'Frostpeak Summit', subtitle: 'Highland Snow Peaks' },
  skybound: { title: 'Skybound Sanctuary', subtitle: 'Floating Sky Islands' },
};

/**
 * Subtle, brief Region Discovery Banner fading in when the player first enters a biome.
 * Persists discovered regions in localStorage so World Map fast-travel pins stay unlocked.
 */
export class RegionBanner {
  private readonly bannerEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly discovered = new Set<BiomeId>(['emerald']);
  private currentBiome: BiomeId = 'emerald';
  private hideTimer = 0;

  constructor() {
    this.bannerEl = document.getElementById('region-banner')!;
    this.titleEl = document.getElementById('region-title')!;
    this.subtitleEl = document.getElementById('region-subtitle')!;
    this.load();
  }

  public isDiscovered(biome: BiomeId): boolean {
    return this.discovered.has(biome);
  }

  public update(biome: BiomeId, onDiscover?: (b: BiomeId) => void): void {
    if (biome === this.currentBiome) return;
    this.currentBiome = biome;

    if (!this.discovered.has(biome)) {
      this.discovered.add(biome);
      this.save();
      this.show(biome);
      onDiscover?.(biome);
    }
  }

  public show(biome: BiomeId): void {
    const info = BIOME_TITLES[biome];
    this.titleEl.textContent = info.title;
    this.subtitleEl.textContent = info.subtitle;
    this.bannerEl.classList.add('is-visible');
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      this.bannerEl.classList.remove('is-visible');
    }, 3200);
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item === 'emerald' || item === 'sunstone' || item === 'frostpeak' || item === 'skybound') {
            this.discovered.add(item);
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(this.discovered)));
    } catch {
      // Ignore storage errors
    }
  }
}

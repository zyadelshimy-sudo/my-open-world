export type SaveSlotId = 1 | 2 | 3;

export const SHRINE_STORAGE_KEY = 'windcrest_shrines_v1';
export const PRE_V130_BACKUP_KEY = 'windcrest_pre_v130_backup_v1';

export const PROGRESS_STORAGE_KEYS: readonly string[] = [
  'windcrest_collected_shards_v1',
  'windcrest_quests_v1',
  'windcrest_discovered_biomes_v1',
  'windcrest_puzzles_v1',
  'windcrest_cosmetics_v1',
  'windcrest_aether_essence_v1',
  'windcrest_campfires_v1',
  'windcrest_story_v1',
  'windcrest_upgrades_v1',
  'windcrest_chests_v1',
  'windcrest_glide_trials_v1',
  'windcrest_parkour_trials_v1',
  'windcrest_active_weapon_v1',
  'windcrest_watchtower_beacon_v1',
  SHRINE_STORAGE_KEY,
];

const SLOT_KEY_PREFIX = 'windcrest_save_slot_';
const ACTIVE_SLOT_KEY = 'windcrest_active_slot_v1';
const MIGRATED_FLAG_KEY = 'windcrest_slots_migrated_v1';
const AUTOSTART_SESSION_KEY = 'windcrest_autostart_slot_v1';

export interface SaveSlotRecord {
  slotId: SaveSlotId;
  exists: boolean;
  updatedAt: number;
  playtimeSeconds: number;
  data: Record<string, string>;
}

export interface SaveSlotSummary {
  slotId: SaveSlotId;
  exists: boolean;
  isActive: boolean;
  actLabel: string;
  shardsCollected: number;
  shardsTotal: number;
  hearts: number;
  playtimeSeconds: number;
  playtimeLabel: string;
  updatedAt: number;
}

export function formatPlaytime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) return `${hrs}h ${mins.toString().padStart(2, '0')}m`;
  if (mins > 0) return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  return `${secs}s`;
}

function slotStorageKey(slotId: SaveSlotId): string {
  return `${SLOT_KEY_PREFIX}${slotId}`;
}

/**
 * 3-Slot Save System for Windcrest with automatic migration of any existing
 * legacy localStorage progress into Slot 1.
 * Keeps live progress keys synchronized with the active slot so all game systems
 * remain simple and deterministic.
 */
export class SaveManager {
  private activeSlot: SaveSlotId = 1;
  private hydratedSlot: SaveSlotId = 1;
  private pendingPlaytimeSeconds = 0;

  constructor() {
    this.ensurePreV130Backup();
    this.migrateLegacyIfNeeded();
    this.activeSlot = this.readActiveSlotId();
    this.hydratedSlot = this.activeSlot;
  }

  public getActiveSlotId(): SaveSlotId {
    return this.activeSlot;
  }

  /**
   * Returns whether this boot was triggered by a slot switch or New Game
   * that should fly straight from the Watchtower into gameplay.
   */
  public consumeAutoStartFlag(): boolean {
    try {
      const val = sessionStorage.getItem(AUTOSTART_SESSION_KEY);
      if (val) {
        sessionStorage.removeItem(AUTOSTART_SESSION_KEY);
        return true;
      }
    } catch {
      // Ignore sessionStorage errors
    }
    return false;
  }

  /**
   * Returns true if at least one save slot has recorded journey progress.
   */
  public hasAnySave(): boolean {
    return this.getSlotSummaries().some((s) => s.exists);
  }

  /**
   * Accumulates active gameplay time (called in the animation loop with zero allocations)
   * and periodically flushes to localStorage every ~6 seconds.
   */
  public tickPlaytime(dt: number): void {
    this.pendingPlaytimeSeconds += dt;
    if (this.pendingPlaytimeSeconds >= 6.0) {
      this.flushActiveSlot();
    }
  }

  /**
   * Captures all 11 live progress keys + accumulated playtime into the active save slot.
   */
  public flushActiveSlot(): void {
    const rec = this.readSlotRecord(this.activeSlot);
    const liveData = this.captureLiveProgress();
    const added = this.pendingPlaytimeSeconds;
    this.pendingPlaytimeSeconds = 0;

    rec.exists = true;
    rec.updatedAt = Date.now();
    rec.playtimeSeconds = Math.max(0, rec.playtimeSeconds + added);
    rec.data = liveData;
    this.writeSlotRecord(rec);
  }

  /**
   * Ensures the active slot is marked existing when beginning/continuing a journey.
   */
  public ensureActiveSlotCreated(): void {
    const rec = this.readSlotRecord(this.activeSlot);
    if (!rec.exists) {
      rec.exists = true;
      rec.updatedAt = Date.now();
      rec.playtimeSeconds = 0;
      rec.data = this.captureLiveProgress();
      this.writeSlotRecord(rec);
    }
    this.writeActiveSlotId(this.activeSlot);
  }

  /**
   * Loads a save slot.
   * Returns `true` if a page reload is required (switching to a different slot's data),
   * or `false` if the live world is already hydrated with this slot (zero-flicker instant fly-in!).
   */
  public loadSlot(slotId: SaveSlotId): boolean {
    const target = this.readSlotRecord(slotId);
    if (!target.exists) {
      return this.startNewSlot(slotId);
    }

    if (slotId === this.hydratedSlot) {
      this.activeSlot = slotId;
      this.writeActiveSlotId(slotId);
      return false;
    }

    // Flush current slot before switching away
    if (this.readSlotRecord(this.activeSlot).exists) {
      this.flushActiveSlot();
    }

    this.applyDataToLiveStorage(target.data);
    this.activeSlot = slotId;
    this.writeActiveSlotId(slotId);
    try {
      sessionStorage.setItem(AUTOSTART_SESSION_KEY, String(slotId));
    } catch {
      // Ignore
    }
    window.location.reload();
    return true;
  }

  /**
   * Starts a brand-new journey in `slotId`.
   * Reloads cleanly if the live world had any existing progress, or starts immediately if already clean.
   */
  public startNewSlot(slotId: SaveSlotId): boolean {
    // Save current active slot first if we're starting new in a DIFFERENT slot
    if (slotId !== this.activeSlot && this.readSlotRecord(this.activeSlot).exists) {
      this.flushActiveSlot();
    }

    const hadLiveProgress = Object.keys(this.captureLiveProgress()).length > 0;
    const fresh: SaveSlotRecord = {
      slotId,
      exists: true,
      updatedAt: Date.now(),
      playtimeSeconds: 0,
      data: {},
    };
    this.writeSlotRecord(fresh);
    this.activeSlot = slotId;
    this.writeActiveSlotId(slotId);
    this.applyDataToLiveStorage({});
    this.pendingPlaytimeSeconds = 0;

    if (hadLiveProgress || slotId !== this.hydratedSlot) {
      try {
        sessionStorage.setItem(AUTOSTART_SESSION_KEY, String(slotId));
      } catch {
        // Ignore
      }
      window.location.reload();
      return true;
    }

    this.hydratedSlot = slotId;
    return false;
  }

  /**
   * Deletes a save slot. If deleting the active slot, clears live storage and picks
   * the next available existing slot (or resets activeSlot to 1).
   */
  public deleteSlot(slotId: SaveSlotId): void {
    try {
      localStorage.removeItem(slotStorageKey(slotId));
    } catch {
      // Ignore
    }

    if (slotId === this.activeSlot) {
      this.pendingPlaytimeSeconds = 0;
      const summaries = this.getSlotSummaries();
      const fallback = summaries.find((s) => s.exists && s.slotId !== slotId);
      if (fallback) {
        const rec = this.readSlotRecord(fallback.slotId);
        this.activeSlot = fallback.slotId;
        this.writeActiveSlotId(fallback.slotId);
        this.applyDataToLiveStorage(rec.data);
        // Mark hydratedSlot invalid so loading it reloads fresh world state
        this.hydratedSlot = (fallback.slotId === 1 ? 2 : 1) as SaveSlotId;
      } else {
        this.activeSlot = 1;
        this.writeActiveSlotId(1);
        this.applyDataToLiveStorage({});
        this.hydratedSlot = 2; // Force clean reload on next start if live world had state
      }
    }
  }

  /**
   * Resets only the currently active slot (used by Settings -> Reset Progress).
   */
  public resetActiveSlotAndReload(): void {
    this.pendingPlaytimeSeconds = 0;
    try {
      localStorage.removeItem(slotStorageKey(this.activeSlot));
    } catch {
      // Ignore
    }
    this.applyDataToLiveStorage({});
    window.location.reload();
  }

  public getSlotSummaries(): SaveSlotSummary[] {
    const ids: SaveSlotId[] = [1, 2, 3];
    return ids.map((slotId) => {
      const rec = this.readSlotRecord(slotId);
      const isLiveActive = slotId === this.activeSlot && rec.exists;
      const data = isLiveActive ? this.captureLiveProgress() : rec.data;
      const playtime = rec.playtimeSeconds + (isLiveActive ? this.pendingPlaytimeSeconds : 0);

      if (!rec.exists) {
        return {
          slotId,
          exists: false,
          isActive: slotId === this.activeSlot,
          actLabel: 'Empty Slot',
          shardsCollected: 0,
          shardsTotal: 30,
          hearts: 5,
          playtimeSeconds: 0,
          playtimeLabel: '0s',
          updatedAt: 0,
        };
      }

      // Parse Story Act
      let actLabel = 'Act I · Emerald Coast';
      try {
        const storyRaw = data['windcrest_story_v1'];
        if (storyRaw) {
          const st = JSON.parse(storyRaw) as {
            currentAct?: number;
            bossDefeated?: boolean;
          };
          if (st.bossDefeated) {
            actLabel = 'Windcrest Restored 👑';
          } else if (st.currentAct === 4) {
            actLabel = 'Act IV · Storm Citadel';
          } else if (st.currentAct === 3) {
            actLabel = 'Act III · Frostpeak';
          } else if (st.currentAct === 2) {
            actLabel = 'Act II · Sunstone';
          }
        }
      } catch {
        // Use default
      }

      // Parse Shards (X/30)
      let shardsCollected = 0;
      try {
        const shardsRaw = data['windcrest_collected_shards_v1'];
        if (shardsRaw) {
          const arr = JSON.parse(shardsRaw);
          if (Array.isArray(arr)) shardsCollected = arr.length;
        }
      } catch {
        // Use default
      }

      // Parse Hearts (5 base + vitality tier + optional Aegis of Frost relic bonus)
      let hearts = 5;
      try {
        const upgRaw = data['windcrest_upgrades_v1'];
        if (upgRaw) {
          const upg = JSON.parse(upgRaw) as { vitality?: number };
          if (typeof upg.vitality === 'number' && Number.isFinite(upg.vitality)) {
            hearts = 5 + Math.max(0, Math.min(3, Math.floor(upg.vitality)));
          }
        }
        const shrineRaw = data[SHRINE_STORAGE_KEY];
        if (shrineRaw) {
          const sh = JSON.parse(shrineRaw) as { shrines?: { endless_frost?: { relicClaimed?: boolean } } };
          if (sh?.shrines?.endless_frost?.relicClaimed) {
            hearts = Math.min(9, hearts + 1);
          }
        }
      } catch {
        // Use default
      }

      return {
        slotId,
        exists: true,
        isActive: slotId === this.activeSlot,
        actLabel,
        shardsCollected,
        shardsTotal: 30,
        hearts,
        playtimeSeconds: playtime,
        playtimeLabel: formatPlaytime(playtime),
        updatedAt: rec.updatedAt,
      };
    });
  }

  private ensurePreV130Backup(): void {
    try {
      if (localStorage.getItem(PRE_V130_BACKUP_KEY) !== null) return;
      const keys: Record<string, string> = {};
      let count = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith('windcrest_')) continue;
        if (k === PRE_V130_BACKUP_KEY || k === SHRINE_STORAGE_KEY) continue;
        const v = localStorage.getItem(k);
        if (v !== null) {
          keys[k] = v;
          count++;
        }
      }
      if (count > 0) {
        localStorage.setItem(
          PRE_V130_BACKUP_KEY,
          JSON.stringify({ backedUpAt: Date.now(), keys })
        );
      }
    } catch {
      // Ignore storage errors
    }
  }

  private migrateLegacyIfNeeded(): void {
    try {
      if (localStorage.getItem(MIGRATED_FLAG_KEY) === '1') return;
      const liveData = this.captureLiveProgress();
      const hasLegacyData = Object.keys(liveData).length > 0;
      const existingSlot1 = localStorage.getItem(slotStorageKey(1));

      if (hasLegacyData && !existingSlot1) {
        const migrated: SaveSlotRecord = {
          slotId: 1,
          exists: true,
          updatedAt: Date.now(),
          playtimeSeconds: 0,
          data: liveData,
        };
        this.writeSlotRecord(migrated);
        this.writeActiveSlotId(1);
      }
      localStorage.setItem(MIGRATED_FLAG_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  }

  private captureLiveProgress(): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      for (let i = 0; i < PROGRESS_STORAGE_KEYS.length; i++) {
        const key = PROGRESS_STORAGE_KEYS[i];
        const val = localStorage.getItem(key);
        if (val !== null) {
          out[key] = val;
        }
      }
    } catch {
      // Ignore storage errors
    }
    return out;
  }

  private applyDataToLiveStorage(data: Record<string, string>): void {
    try {
      for (let i = 0; i < PROGRESS_STORAGE_KEYS.length; i++) {
        const key = PROGRESS_STORAGE_KEYS[i];
        if (Object.prototype.hasOwnProperty.call(data, key)) {
          localStorage.setItem(key, data[key]);
        } else {
          localStorage.removeItem(key);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  private readActiveSlotId(): SaveSlotId {
    try {
      const raw = localStorage.getItem(ACTIVE_SLOT_KEY);
      if (raw === '1' || raw === '2' || raw === '3') {
        return Number(raw) as SaveSlotId;
      }
    } catch {
      // Ignore
    }
    return 1;
  }

  private writeActiveSlotId(slotId: SaveSlotId): void {
    try {
      localStorage.setItem(ACTIVE_SLOT_KEY, String(slotId));
    } catch {
      // Ignore
    }
  }

  private readSlotRecord(slotId: SaveSlotId): SaveSlotRecord {
    try {
      const raw = localStorage.getItem(slotStorageKey(slotId));
      if (raw) {
        const p = JSON.parse(raw) as Partial<SaveSlotRecord>;
        if (p && p.exists) {
          return {
            slotId,
            exists: true,
            updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
            playtimeSeconds:
              typeof p.playtimeSeconds === 'number' && Number.isFinite(p.playtimeSeconds)
                ? p.playtimeSeconds
                : 0,
            data: p.data && typeof p.data === 'object' ? p.data : {},
          };
        }
      }
    } catch {
      // Ignore storage errors
    }
    return {
      slotId,
      exists: false,
      updatedAt: 0,
      playtimeSeconds: 0,
      data: {},
    };
  }

  private writeSlotRecord(record: SaveSlotRecord): void {
    try {
      localStorage.setItem(slotStorageKey(record.slotId), JSON.stringify(record));
    } catch {
      // Ignore storage errors
    }
  }
}

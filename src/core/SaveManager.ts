import { SHARD_TOTAL } from '../world/WindShards';

export type SaveSlotId = 1 | 2 | 3;

export const SHRINE_STORAGE_KEY = 'windcrest_shrines_v1';
export const PRE_V130_BACKUP_KEY = 'windcrest_pre_v130_backup_v1';
export const SAVE_CODE_PREFIX = 'WC1:';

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

const JSON_PROGRESS_KEYS: ReadonlySet<string> = new Set([
  'windcrest_collected_shards_v1',
  'windcrest_quests_v1',
  'windcrest_discovered_biomes_v1',
  'windcrest_puzzles_v1',
  'windcrest_cosmetics_v1',
  'windcrest_campfires_v1',
  'windcrest_story_v1',
  'windcrest_upgrades_v1',
  'windcrest_chests_v1',
  'windcrest_glide_trials_v1',
  'windcrest_parkour_trials_v1',
  SHRINE_STORAGE_KEY,
]);

const SLOT_KEY_PREFIX = 'windcrest_save_slot_';
const ACTIVE_SLOT_KEY = 'windcrest_active_slot_v1';
const MIGRATED_FLAG_KEY = 'windcrest_slots_migrated_v1';
const AUTOSTART_SESSION_KEY = 'windcrest_autostart_slot_v1';

export interface SaveSlotRecord {
  version?: number;
  slotId: SaveSlotId;
  exists: boolean;
  updatedAt: number;
  playtimeSeconds: number;
  data: Record<string, string>;
  checksum?: string;
}

export interface SaveSlotSummary {
  slotId: SaveSlotId;
  exists: boolean;
  isActive: boolean;
  actLabel: string;
  shardsCollected: number;
  shardsTotal: number;
  hearts: number;
  relicsCount: number;
  playtimeSeconds: number;
  playtimeLabel: string;
  updatedAt: number;
}

export interface SaveCodeEnvelope {
  app: 'windcrest';
  format: 1;
  slotId: SaveSlotId;
  savedAt: number;
  playtimeSeconds: number;
  summary: {
    actLabel: string;
    shardsCollected: number;
    shardsTotal: number;
    relicsCount: number;
    hearts: number;
    playtimeLabel: string;
  };
  keys: Record<string, string>;
  checksum: string;
}

export type ParseSaveCodeResult =
  | { ok: true; envelope: SaveCodeEnvelope }
  | { ok: false; error: string };

export interface SaveManagerCallbacks {
  onStorageError?: (message: string) => void;
  onRecovery?: (slotId: SaveSlotId, message: string) => void;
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

function slotBackupKey(slotId: SaveSlotId): string {
  return `${SLOT_KEY_PREFIX}${slotId}_bak`;
}

function slotTempKey(slotId: SaveSlotId): string {
  return `${SLOT_KEY_PREFIX}${slotId}_tmp`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Deterministic canonical JSON + FNV-1a 32-bit checksum over progress key/value pairs.
 */
export function computeDataChecksum(data: Record<string, string>): string {
  const sortedKeys = Object.keys(data).sort();
  const canonical: Record<string, string> = {};
  for (let i = 0; i < sortedKeys.length; i++) {
    const k = sortedKeys[i];
    canonical[k] = data[k];
  }
  const str = JSON.stringify(canonical);
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function validateProgressData(data: unknown): data is Record<string, string> {
  if (!isPlainObject(data)) return false;
  const entries = Object.entries(data);
  for (let i = 0; i < entries.length; i++) {
    const [key, val] = entries[i];
    if (typeof val !== 'string') return false;
    if (JSON_PROGRESS_KEYS.has(key)) {
      try {
        JSON.parse(val);
      } catch {
        return false;
      }
    }
  }
  return true;
}

/**
 * Validates a parsed SaveSlotRecord. v1.3.0 saves without `checksum` or `version`
 * validate cleanly so existing progress loads with zero loss.
 */
export function validateSlotRecord(rawObj: unknown, expectedSlotId?: SaveSlotId): SaveSlotRecord | null {
  if (!isPlainObject(rawObj)) return null;
  if (rawObj.exists !== true) return null;

  const slotId = rawObj.slotId;
  if (slotId !== 1 && slotId !== 2 && slotId !== 3) {
    if (!expectedSlotId) return null;
  }
  const resolvedSlotId =
    slotId === 1 || slotId === 2 || slotId === 3 ? (slotId as SaveSlotId) : expectedSlotId!;
  if (expectedSlotId !== undefined && slotId !== undefined && slotId !== expectedSlotId) {
    return null;
  }

  const version = rawObj.version;
  if (version !== undefined && (typeof version !== 'number' || !Number.isFinite(version) || version < 1)) {
    return null;
  }

  const updatedAt = rawObj.updatedAt;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt < 0) {
    return null;
  }

  const playtimeSeconds = rawObj.playtimeSeconds;
  if (
    typeof playtimeSeconds !== 'number' ||
    !Number.isFinite(playtimeSeconds) ||
    playtimeSeconds < 0
  ) {
    return null;
  }

  if (!validateProgressData(rawObj.data)) return null;

  const checksum = rawObj.checksum;
  if (checksum !== undefined) {
    if (typeof checksum !== 'string' || checksum !== computeDataChecksum(rawObj.data)) {
      return null;
    }
  }

  return {
    version: typeof version === 'number' ? version : 1,
    slotId: resolvedSlotId,
    exists: true,
    updatedAt,
    playtimeSeconds,
    data: { ...rawObj.data },
    checksum: typeof checksum === 'string' ? checksum : undefined,
  };
}

function summarizeData(data: Record<string, string>): {
  actLabel: string;
  shardsCollected: number;
  shardsTotal: number;
  hearts: number;
  relicsCount: number;
} {
  const shardsTotal = SHARD_TOTAL;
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

  let hearts = 5;
  let relicsCount = 0;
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
      const sh = JSON.parse(shrineRaw) as {
        shrines?: Record<string, { relicClaimed?: boolean }>;
      };
      if (sh?.shrines && isPlainObject(sh.shrines)) {
        for (const rec of Object.values(sh.shrines)) {
          if (rec?.relicClaimed) relicsCount++;
        }
        if (sh.shrines.endless_frost?.relicClaimed) {
          hearts = Math.min(9, hearts + 1);
        }
      }
    }
  } catch {
    // Use default
  }

  return { actLabel, shardsCollected, shardsTotal, hearts, relicsCount };
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUtf8(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/**
 * 3-Slot Save System for Windcrest with automatic migration of legacy localStorage
 * progress into Slot 1, integrity checksums, atomic temp-write verification, automatic
 * per-slot backups (`_bak`), corrupted-save recovery, and Save Code export/import.
 */
export class SaveManager {
  private activeSlot: SaveSlotId = 1;
  private hydratedSlot: SaveSlotId = 1;
  private pendingPlaytimeSeconds = 0;
  private callbacks: SaveManagerCallbacks = {};
  private readonly pendingNotices: Array<{ kind: 'error' | 'recovery'; message: string; slotId?: SaveSlotId }> = [];

  constructor() {
    this.ensurePreV130Backup();
    this.migrateLegacyIfNeeded();
    this.activeSlot = this.readActiveSlotId();
    this.hydratedSlot = this.activeSlot;
    // Proactively validate active slot on startup so corrupted data recovers immediately
    this.readSlotRecord(this.activeSlot, true);
  }

  public setCallbacks(callbacks: SaveManagerCallbacks): void {
    this.callbacks = callbacks;
    if (this.pendingNotices.length > 0) {
      const notices = this.pendingNotices.splice(0, this.pendingNotices.length);
      for (const n of notices) {
        if (n.kind === 'error') {
          this.callbacks.onStorageError?.(n.message);
        } else {
          this.callbacks.onRecovery?.(n.slotId ?? this.activeSlot, n.message);
        }
      }
    }
  }

  private emitStorageError(message: string): void {
    if (this.callbacks.onStorageError) {
      this.callbacks.onStorageError(message);
    } else {
      this.pendingNotices.push({ kind: 'error', message });
    }
  }

  private emitRecovery(slotId: SaveSlotId, message: string): void {
    if (this.callbacks.onRecovery) {
      this.callbacks.onRecovery(slotId, message);
    } else {
      this.pendingNotices.push({ kind: 'recovery', slotId, message });
    }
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
   * Captures all live progress keys + accumulated playtime into the active save slot
   * using atomic temp-write verification and automatic per-slot backup rotation.
   */
  public flushActiveSlot(): boolean {
    const rec = this.readSlotRecord(this.activeSlot, false);
    const liveData = this.captureLiveProgress();
    const added = this.pendingPlaytimeSeconds;

    const nextRecord: SaveSlotRecord = {
      version: 2,
      slotId: this.activeSlot,
      exists: true,
      updatedAt: Date.now(),
      playtimeSeconds: Math.max(0, rec.playtimeSeconds + added),
      data: liveData,
    };

    const ok = this.saveSlotAtomic(this.activeSlot, nextRecord);
    if (ok) {
      this.pendingPlaytimeSeconds = 0;
    }
    return ok;
  }

  /**
   * Ensures the active slot is marked existing when beginning/continuing a journey.
   */
  public ensureActiveSlotCreated(): void {
    const rec = this.readSlotRecord(this.activeSlot, true);
    if (!rec.exists) {
      const next: SaveSlotRecord = {
        version: 2,
        slotId: this.activeSlot,
        exists: true,
        updatedAt: Date.now(),
        playtimeSeconds: 0,
        data: this.captureLiveProgress(),
      };
      this.saveSlotAtomic(this.activeSlot, next);
    }
    this.writeActiveSlotId(this.activeSlot);
  }

  /**
   * Loads a save slot.
   * Returns `true` if a page reload is required (switching to a different slot's data),
   * or `false` if the live world is already hydrated with this slot (zero-flicker instant fly-in!).
   */
  public loadSlot(slotId: SaveSlotId): boolean {
    const target = this.readSlotRecord(slotId, true);
    if (!target.exists) {
      return this.startNewSlot(slotId);
    }

    if (slotId === this.hydratedSlot) {
      this.activeSlot = slotId;
      this.writeActiveSlotId(slotId);
      return false;
    }

    if (this.readSlotRecord(this.activeSlot, false).exists) {
      this.flushActiveSlot();
    }

    if (!this.applyDataToLiveStorage(target.data)) {
      this.emitStorageError('Could not load save slot into device storage.');
      return false;
    }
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
   */
  public startNewSlot(slotId: SaveSlotId): boolean {
    if (slotId !== this.activeSlot && this.readSlotRecord(this.activeSlot, false).exists) {
      this.flushActiveSlot();
    }

    const hadLiveProgress = Object.keys(this.captureLiveProgress()).length > 0;
    const fresh: SaveSlotRecord = {
      version: 2,
      slotId,
      exists: true,
      updatedAt: Date.now(),
      playtimeSeconds: 0,
      data: {},
    };
    if (!this.saveSlotAtomic(slotId, fresh)) {
      return false;
    }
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
   * Deletes a save slot and its per-slot backup/temp keys.
   */
  public deleteSlot(slotId: SaveSlotId): void {
    try {
      localStorage.removeItem(slotStorageKey(slotId));
      localStorage.removeItem(slotBackupKey(slotId));
      localStorage.removeItem(slotTempKey(slotId));
    } catch {
      this.emitStorageError('Could not delete save slot from device storage.');
      return;
    }

    if (slotId === this.activeSlot) {
      this.pendingPlaytimeSeconds = 0;
      const summaries = this.getSlotSummaries();
      const fallback = summaries.find((s) => s.exists && s.slotId !== slotId);
      if (fallback) {
        const rec = this.readSlotRecord(fallback.slotId, true);
        this.activeSlot = fallback.slotId;
        this.writeActiveSlotId(fallback.slotId);
        this.applyDataToLiveStorage(rec.data);
        this.hydratedSlot = (fallback.slotId === 1 ? 2 : 1) as SaveSlotId;
      } else {
        this.activeSlot = 1;
        this.writeActiveSlotId(1);
        this.applyDataToLiveStorage({});
        this.hydratedSlot = 2;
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
      localStorage.removeItem(slotBackupKey(this.activeSlot));
      localStorage.removeItem(slotTempKey(this.activeSlot));
    } catch {
      this.emitStorageError('Could not clear active save slot.');
      return;
    }
    this.applyDataToLiveStorage({});
    window.location.reload();
  }

  public getSlotSummaries(): SaveSlotSummary[] {
    const ids: SaveSlotId[] = [1, 2, 3];
    return ids.map((slotId) => {
      const rec = this.readSlotRecord(slotId, false);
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
          shardsTotal: SHARD_TOTAL,
          hearts: 5,
          relicsCount: 0,
          playtimeSeconds: 0,
          playtimeLabel: '0s',
          updatedAt: 0,
        };
      }

      const sum = summarizeData(data);
      return {
        slotId,
        exists: true,
        isActive: slotId === this.activeSlot,
        actLabel: sum.actLabel,
        shardsCollected: sum.shardsCollected,
        shardsTotal: sum.shardsTotal,
        hearts: sum.hearts,
        relicsCount: sum.relicsCount,
        playtimeSeconds: playtime,
        playtimeLabel: formatPlaytime(playtime),
        updatedAt: rec.updatedAt,
      };
    });
  }

  /**
   * Exports the active save slot as a validated, checksummed `WC1:...` code string.
   */
  public exportActiveSlotCode(): string {
    this.flushActiveSlot();
    const rec = this.readSlotRecord(this.activeSlot, false);
    const liveData = this.captureLiveProgress();
    const keys = Object.keys(liveData).length >= Object.keys(rec.data).length ? liveData : rec.data;
    const sum = summarizeData(keys);
    const checksum = computeDataChecksum(keys);
    const envelope: SaveCodeEnvelope = {
      app: 'windcrest',
      format: 1,
      slotId: this.activeSlot,
      savedAt: rec.updatedAt || Date.now(),
      playtimeSeconds: Math.max(0, rec.playtimeSeconds),
      summary: {
        actLabel: sum.actLabel,
        shardsCollected: sum.shardsCollected,
        shardsTotal: sum.shardsTotal,
        relicsCount: sum.relicsCount,
        hearts: sum.hearts,
        playtimeLabel: formatPlaytime(rec.playtimeSeconds),
      },
      keys,
      checksum,
    };
    return SAVE_CODE_PREFIX + utf8ToBase64(JSON.stringify(envelope));
  }

  /**
   * Strictly validates an imported `WC1:...` save code without touching storage.
   */
  public parseSaveCode(rawInput: string): ParseSaveCodeResult {
    const trimmed = rawInput.trim().replace(/\s+/g, '');
    if (!trimmed) {
      return { ok: false, error: 'Paste a Windcrest save code starting with WC1:.' };
    }
    if (!trimmed.startsWith(SAVE_CODE_PREFIX)) {
      return { ok: false, error: 'Invalid code prefix. Expected a code starting with WC1:.' };
    }
    const b64 = trimmed.slice(SAVE_CODE_PREFIX.length);
    if (!b64) {
      return { ok: false, error: 'Save code is empty after WC1:.' };
    }

    let decodedJson: string;
    try {
      decodedJson = base64ToUtf8(b64);
    } catch {
      return { ok: false, error: 'Save code is corrupted or truncated (invalid Base64).' };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(decodedJson);
    } catch {
      return { ok: false, error: 'Save code payload is not valid JSON.' };
    }

    if (!isPlainObject(parsed)) {
      return { ok: false, error: 'Save code structure is invalid.' };
    }
    if (parsed.app !== 'windcrest' || parsed.format !== 1) {
      return { ok: false, error: 'Unsupported save code app or format version.' };
    }
    if (parsed.slotId !== 1 && parsed.slotId !== 2 && parsed.slotId !== 3) {
      return { ok: false, error: 'Save code has an invalid slot identifier.' };
    }
    if (typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt) || parsed.savedAt < 0) {
      return { ok: false, error: 'Save code has an invalid timestamp.' };
    }
    if (
      typeof parsed.playtimeSeconds !== 'number' ||
      !Number.isFinite(parsed.playtimeSeconds) ||
      parsed.playtimeSeconds < 0
    ) {
      return { ok: false, error: 'Save code has an invalid playtime value.' };
    }
    if (!validateProgressData(parsed.keys)) {
      return { ok: false, error: 'Save code progress keys failed validation.' };
    }
    const expectedHash = computeDataChecksum(parsed.keys);
    if (typeof parsed.checksum !== 'string' || parsed.checksum !== expectedHash) {
      return { ok: false, error: 'Save code checksum mismatch (code may be edited or truncated).' };
    }

    const sum = summarizeData(parsed.keys);
    return {
      ok: true,
      envelope: {
        app: 'windcrest',
        format: 1,
        slotId: parsed.slotId as SaveSlotId,
        savedAt: parsed.savedAt,
        playtimeSeconds: parsed.playtimeSeconds,
        summary: {
          actLabel: sum.actLabel,
          shardsCollected: sum.shardsCollected,
          shardsTotal: sum.shardsTotal,
          relicsCount: sum.relicsCount,
          hearts: sum.hearts,
          playtimeLabel: formatPlaytime(parsed.playtimeSeconds),
        },
        keys: { ...parsed.keys },
        checksum: expectedHash,
      },
    };
  }

  /**
   * Restores a validated save code atomically into `targetSlotId` (defaults to active slot),
   * rotating the previous valid slot into `_bak` before overwriting.
   */
  public importSaveCodeToSlot(
    rawInput: string,
    targetSlotId: SaveSlotId = this.activeSlot
  ): { ok: boolean; error?: string; reloaded?: boolean } {
    const parsed = this.parseSaveCode(rawInput);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }

    const record: SaveSlotRecord = {
      version: 2,
      slotId: targetSlotId,
      exists: true,
      updatedAt: Date.now(),
      playtimeSeconds: parsed.envelope.playtimeSeconds,
      data: parsed.envelope.keys,
    };

    const wrote = this.saveSlotAtomic(targetSlotId, record);
    if (!wrote) {
      return { ok: false, error: 'Storage write failed. Previous save was preserved.' };
    }

    if (targetSlotId === this.activeSlot) {
      this.pendingPlaytimeSeconds = 0;
      if (!this.applyDataToLiveStorage(record.data)) {
        return { ok: false, error: 'Failed to apply restored save to live storage.' };
      }
      this.writeActiveSlotId(targetSlotId);
      try {
        sessionStorage.setItem(AUTOSTART_SESSION_KEY, String(targetSlotId));
      } catch {
        // Ignore
      }
      return { ok: true, reloaded: true };
    }

    return { ok: true, reloaded: false };
  }

  /**
   * Atomically writes a slot record:
   * 1. Write serialized JSON (with checksum) to `_tmp`.
   * 2. Read back `_tmp`, parse, validate, and verify matching checksum.
   * 3. If existing primary is valid, rotate it into `_bak` and verify readback.
   * 4. Write verified JSON to primary, read back & verify matching checksum.
   * 5. Remove `_tmp`.
   * Keeps old primary and `_bak` intact if any step fails.
   */
  public saveSlotAtomic(slotId: SaveSlotId, record: SaveSlotRecord): boolean {
    const normalized: SaveSlotRecord = {
      version: 2,
      slotId,
      exists: true,
      updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now(),
      playtimeSeconds:
        Number.isFinite(record.playtimeSeconds) && record.playtimeSeconds >= 0
          ? record.playtimeSeconds
          : 0,
      data: { ...record.data },
      checksum: computeDataChecksum(record.data),
    };

    let serialized: string;
    try {
      serialized = JSON.stringify(normalized);
    } catch {
      this.emitStorageError('Save failed: could not serialize progress data.');
      return false;
    }

    const tmpKey = slotTempKey(slotId);
    const bakKey = slotBackupKey(slotId);
    const primaryKey = slotStorageKey(slotId);

    // Step 1 & 2: Stage in _tmp and read back to verify integrity
    try {
      localStorage.setItem(tmpKey, serialized);
      const readBackTmp = localStorage.getItem(tmpKey);
      if (readBackTmp !== serialized) {
        this.safeRemove(tmpKey);
        this.emitStorageError('Save verification failed before commit. Previous save kept safe.');
        return false;
      }
      const verifiedTmp = validateSlotRecord(JSON.parse(readBackTmp), slotId);
      if (!verifiedTmp || verifiedTmp.checksum !== normalized.checksum) {
        this.safeRemove(tmpKey);
        this.emitStorageError('Save integrity check failed. Previous save kept safe.');
        return false;
      }
    } catch {
      this.safeRemove(tmpKey);
      this.emitStorageError('Storage full or unavailable — save skipped. Previous save kept safe.');
      return false;
    }

    // Step 3: Preserve previous valid primary into _bak before replacing primary
    try {
      const existingRaw = localStorage.getItem(primaryKey);
      if (existingRaw) {
        let existingValid = false;
        try {
          existingValid = validateSlotRecord(JSON.parse(existingRaw), slotId) !== null;
        } catch {
          existingValid = false;
        }
        if (existingValid) {
          localStorage.setItem(bakKey, existingRaw);
          if (localStorage.getItem(bakKey) !== existingRaw) {
            this.safeRemove(tmpKey);
            this.emitStorageError('Backup write failed. Previous save kept safe.');
            return false;
          }
        }
      }
    } catch {
      this.safeRemove(tmpKey);
      this.emitStorageError('Backup rotation failed (storage full?). Previous save kept safe.');
      return false;
    }

    // Step 4: Commit to primary and verify readback
    try {
      localStorage.setItem(primaryKey, serialized);
      const readBackPrimary = localStorage.getItem(primaryKey);
      if (readBackPrimary !== serialized) {
        this.safeRemove(tmpKey);
        this.emitStorageError('Save commit verification failed. Backup preserved.');
        return false;
      }
      const parsedPrimary = validateSlotRecord(JSON.parse(readBackPrimary), slotId);
      if (!parsedPrimary || parsedPrimary.checksum !== normalized.checksum) {
        this.safeRemove(tmpKey);
        this.emitStorageError('Save commit integrity mismatch. Backup preserved.');
        return false;
      }
    } catch {
      this.safeRemove(tmpKey);
      this.emitStorageError('Storage write failed during save commit. Previous save/backup preserved.');
      return false;
    }

    // Step 5: Clean up staged temp key
    this.safeRemove(tmpKey);
    return true;
  }

  private safeRemove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore cleanup errors
    }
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
          version: 2,
          slotId: 1,
          exists: true,
          updatedAt: Date.now(),
          playtimeSeconds: 0,
          data: liveData,
        };
        this.saveSlotAtomic(1, migrated);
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

  private applyDataToLiveStorage(data: Record<string, string>): boolean {
    try {
      for (let i = 0; i < PROGRESS_STORAGE_KEYS.length; i++) {
        const key = PROGRESS_STORAGE_KEYS[i];
        if (Object.prototype.hasOwnProperty.call(data, key)) {
          localStorage.setItem(key, data[key]);
        } else {
          localStorage.removeItem(key);
        }
      }
      return true;
    } catch {
      this.emitStorageError('Storage error while updating live save data.');
      return false;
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

  private readSlotRecord(slotId: SaveSlotId, allowRecovery: boolean): SaveSlotRecord {
    const primaryKey = slotStorageKey(slotId);
    const bakKey = slotBackupKey(slotId);
    let primaryRaw: string | null = null;
    let bakRaw: string | null = null;

    try {
      primaryRaw = localStorage.getItem(primaryKey);
      bakRaw = localStorage.getItem(bakKey);
    } catch {
      if (allowRecovery) {
        this.emitStorageError('Device storage is unavailable — saves cannot be read.');
      }
      return { slotId, exists: false, updatedAt: 0, playtimeSeconds: 0, data: {} };
    }

    if (primaryRaw !== null) {
      try {
        const parsed = validateSlotRecord(JSON.parse(primaryRaw), slotId);
        if (parsed) return parsed;
      } catch {
        // Fall through to backup recovery
      }
    }

    // Attempt recovery from automatic per-slot backup
    if (bakRaw !== null) {
      try {
        const recovered = validateSlotRecord(JSON.parse(bakRaw), slotId);
        if (recovered) {
          if (allowRecovery) {
            try {
              const serialized = JSON.stringify({
                ...recovered,
                version: 2,
                checksum: computeDataChecksum(recovered.data),
              });
              localStorage.setItem(primaryKey, serialized);
            } catch {
              // Still return recovered data in memory
            }
            this.emitRecovery(
              slotId,
              `Slot ${slotId} was damaged — restored from automatic backup.`
            );
          }
          return recovered;
        }
      } catch {
        // Backup also corrupted
      }
    }

    // Last resort for active slot only: recover from valid live windcrest_* keys
    if (allowRecovery && (primaryRaw !== null || bakRaw !== null) && slotId === this.activeSlot) {
      const liveData = this.captureLiveProgress();
      if (Object.keys(liveData).length > 0 && validateProgressData(liveData)) {
        const recoveredLive: SaveSlotRecord = {
          version: 2,
          slotId,
          exists: true,
          updatedAt: Date.now(),
          playtimeSeconds: 0,
          data: liveData,
        };
        this.saveSlotAtomic(slotId, recoveredLive);
        this.emitRecovery(
          slotId,
          `Slot ${slotId} was damaged — recovered progress from active session keys.`
        );
        return recoveredLive;
      }
      this.emitStorageError(`Slot ${slotId} save data is corrupted and no valid backup was found.`);
    }

    return {
      slotId,
      exists: false,
      updatedAt: 0,
      playtimeSeconds: 0,
      data: {},
    };
  }
}

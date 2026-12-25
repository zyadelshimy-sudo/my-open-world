import * as THREE from 'three';
import {
  FROSTPEAK_X,
  FROSTPEAK_Z,
  getBiomeAt,
  LANDMARK_X,
  LANDMARK_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
} from './TerrainNoise';
import { CampNPCs } from './CampNPCs';
import { EnemyManager, type EnemyType } from './EnemyManager';
import { WindShards } from './WindShards';

const STORY_STORAGE_KEY = 'windcrest_story_v1';

export type TrackTargetId =
  | 'story'
  | 'side_elowen'
  | 'side_rowan'
  | 'side_sol'
  | 'trial_watchtower'
  | 'trial_canyon'
  | 'trial_frostpeak'
  | 'parkour_watchtower'
  | 'parkour_canyon'
  | 'parkour_skybound'
  | 'none';

export interface StorySaveState {
  currentAct: 1 | 2 | 3 | 4; // 4 = Act IV Storm Guardian unlocked / Post-Game Free Roam
  spokeElowen: boolean;
  stalkersDefeated: number;
  reachedWatchtowerSummit: boolean;
  spokeSol: boolean;
  golemsDefeated: number;
  sunRelic: boolean;
  ascendedFrostpeak: boolean;
  wispsDefeated: number;
  frostRelic: boolean;
  stormSealAwakened: boolean;
  bossDefeated: boolean;
  bestBossTime: number | null;
  stormCrownUnlocked: boolean;
  trackedTarget: TrackTargetId;
}

export interface StoryCompletionEvent {
  act: 1 | 2 | 3;
  title: string;
  subtitle: string;
  essenceReward: number;
  isFrost: boolean;
}

export interface StorySubObjective {
  label: string;
  done: boolean;
}

export interface TrackedWaypointInfo {
  label: string;
  color: string;
}

export const ACT1_STALKER_TARGET = 3;
export const ACT2_GOLEM_TARGET = 3;
export const ACT3_WISP_TARGET = 3;

/**
 * Persistent 4-Act Main Storyline engine for Windcrest:
 * - Act I — The Shattered Gale (Emerald Coast)
 * - Act II — Embers of Sunstone (Sunstone Canyon -> Sun Relic)
 * - Act III — The Frozen Spire (Frostpeak Summit -> Frost Relic & Storm Citadel Seal)
 * - Act IV — Ancient Storm Guardian Boss Fight -> Windcrest Restored & Storm-Crown Glider
 */
export class StoryManager {
  public readonly state: StorySaveState = {
    currentAct: 1,
    spokeElowen: false,
    stalkersDefeated: 0,
    reachedWatchtowerSummit: false,
    spokeSol: false,
    golemsDefeated: 0,
    sunRelic: false,
    ascendedFrostpeak: false,
    wispsDefeated: 0,
    frostRelic: false,
    stormSealAwakened: false,
    bossDefeated: false,
    bestBossTime: null,
    stormCrownUnlocked: false,
    trackedTarget: 'story',
  };

  private litBraziers = 0;
  private resonatedStones = 0;
  private onActCompleted?: (evt: StoryCompletionEvent) => void;
  private onStateChanged?: (state: StorySaveState) => void;

  constructor() {
    this.load();
  }

  public setCallbacks(cbs: {
    onActCompleted?: (evt: StoryCompletionEvent) => void;
    onStateChanged?: (state: StorySaveState) => void;
  }): void {
    this.onActCompleted = cbs.onActCompleted;
    this.onStateChanged = cbs.onStateChanged;
    this.onStateChanged?.(this.state);
  }

  public setTrackedTarget(target: TrackTargetId): void {
    if (this.state.trackedTarget === target) return;
    this.state.trackedTarget = target;
    this.save();
    this.onStateChanged?.(this.state);
  }

  public markSpokeElowen(): boolean {
    if (this.state.spokeElowen) return false;
    this.state.spokeElowen = true;
    this.save();
    this.checkActProgression();
    this.onStateChanged?.(this.state);
    return true;
  }

  public markSpokeSol(): boolean {
    if (this.state.spokeSol) return false;
    this.state.spokeSol = true;
    this.save();
    this.checkActProgression();
    this.onStateChanged?.(this.state);
    return true;
  }

  public recordEnemyDefeat(type: EnemyType): void {
    let changed = false;
    if (type === 'stalker' && this.state.stalkersDefeated < ACT1_STALKER_TARGET) {
      this.state.stalkersDefeated++;
      changed = true;
    } else if (type === 'golem' && this.state.golemsDefeated < ACT2_GOLEM_TARGET) {
      this.state.golemsDefeated++;
      changed = true;
    } else if (type === 'wisp' && this.state.wispsDefeated < ACT3_WISP_TARGET) {
      this.state.wispsDefeated++;
      changed = true;
    }
    if (changed) {
      this.save();
      this.checkActProgression();
      this.onStateChanged?.(this.state);
    }
  }

  public syncPuzzleCounts(litBraziers: number, resonatedStones: number): void {
    const prevB = this.litBraziers;
    const prevR = this.resonatedStones;
    this.litBraziers = litBraziers;
    this.resonatedStones = resonatedStones;
    if (prevB !== litBraziers || prevR !== resonatedStones) {
      this.checkActProgression();
      this.onStateChanged?.(this.state);
    }
  }

  /**
   * Lightweight zero-allocation spatial check each frame for Watchtower Summit & Frostpeak ascent.
   */
  public update(playerPos: THREE.Vector3, watchtowerGroundY: number): void {
    let changed = false;

    if (!this.state.reachedWatchtowerSummit) {
      const dx = playerPos.x - LANDMARK_X;
      const dz = playerPos.z - LANDMARK_Z;
      if (dx * dx + dz * dz <= 7.2 * 7.2 && playerPos.y >= watchtowerGroundY + 1.45) {
        this.state.reachedWatchtowerSummit = true;
        changed = true;
      }
    }

    if (!this.state.ascendedFrostpeak) {
      const biome = getBiomeAt(playerPos.x, playerPos.z);
      if (biome === 'frostpeak' && playerPos.y >= 22.0) {
        this.state.ascendedFrostpeak = true;
        changed = true;
      }
    }

    if (changed) {
      this.save();
      this.checkActProgression();
      this.onStateChanged?.(this.state);
    }
  }

  private checkActProgression(): void {
    // Act I -> Act II
    if (
      this.state.currentAct === 1 &&
      this.state.spokeElowen &&
      this.state.stalkersDefeated >= ACT1_STALKER_TARGET &&
      this.state.reachedWatchtowerSummit
    ) {
      this.state.currentAct = 2;
      this.save();
      this.onActCompleted?.({
        act: 1,
        title: 'Act I Complete · The Shattered Gale',
        subtitle: '+60 Aether Essence · Act II: Embers of Sunstone Unlocked!',
        essenceReward: 60,
        isFrost: false,
      });
    }

    // Act II -> Act III
    if (
      this.state.currentAct === 2 &&
      this.state.spokeSol &&
      this.state.golemsDefeated >= ACT2_GOLEM_TARGET &&
      this.litBraziers >= 3
    ) {
      this.state.sunRelic = true;
      this.state.currentAct = 3;
      this.save();
      this.onActCompleted?.({
        act: 2,
        title: 'Act II Complete · Sun Relic Claimed',
        subtitle: '+100 Aether Essence · Act III: The Frozen Spire Unlocked!',
        essenceReward: 100,
        isFrost: false,
      });
    }

    // Act III -> Storm Citadel Seal Awakened
    if (
      this.state.currentAct === 3 &&
      this.state.ascendedFrostpeak &&
      this.state.wispsDefeated >= ACT3_WISP_TARGET &&
      this.resonatedStones >= 3
    ) {
      this.state.frostRelic = true;
      this.state.stormSealAwakened = true;
      this.state.currentAct = 4;
      this.save();
      this.onActCompleted?.({
        act: 3,
        title: 'Act III Complete · Frost Relic Claimed',
        subtitle: '+120 Aether Essence · Storm Citadel Seal Awakened at Watchtower Summit!',
        essenceReward: 120,
        isFrost: true,
      });
    }
  }

  /**
   * Records defeating the Ancient Storm Guardian, persists best clear time & unlocks Storm-Crown Glider.
   */
  public recordBossVictory(clearTimeSeconds: number): { firstClear: boolean; bestTime: number } {
    const firstClear = !this.state.bossDefeated;
    const rounded = Math.round(clearTimeSeconds * 10) / 10;
    this.state.bossDefeated = true;
    this.state.stormCrownUnlocked = true;
    if (this.state.bestBossTime === null || rounded < this.state.bestBossTime) {
      this.state.bestBossTime = rounded;
    }
    this.save();
    this.onStateChanged?.(this.state);
    return { firstClear, bestTime: this.state.bestBossTime };
  }

  public getCurrentActMeta(): {
    actNum: 1 | 2 | 3 | 4;
    title: string;
    region: string;
    rewardText: string;
    objectives: StorySubObjective[];
    shortObjective: string;
  } {
    if (this.state.currentAct === 1) {
      const s = this.state;
      const shortObjective = !s.spokeElowen
        ? 'Act I: Speak with Elowen'
        : s.stalkersDefeated < ACT1_STALKER_TARGET
          ? `Act I: Stalkers ${s.stalkersDefeated}/${ACT1_STALKER_TARGET}`
          : 'Act I: Watchtower Summit';
      return {
        actNum: 1,
        title: 'Act I — The Shattered Gale',
        region: 'Emerald Coast',
        rewardText: '+60 Aether Essence · Unlocks Act II',
        shortObjective,
        objectives: [
          { label: 'Speak with Warden Elowen at Watchtower Base Camp', done: s.spokeElowen },
          {
            label: `Defeat Moss Stalkers near Watchtower ruins (${s.stalkersDefeated} / ${ACT1_STALKER_TARGET})`,
            done: s.stalkersDefeated >= ACT1_STALKER_TARGET,
          },
          { label: 'Reach the Watchtower Summit plinth', done: s.reachedWatchtowerSummit },
        ],
      };
    }

    if (this.state.currentAct === 2) {
      const s = this.state;
      const shortObjective = !s.spokeSol
        ? 'Act II: Speak with Sol'
        : s.golemsDefeated < ACT2_GOLEM_TARGET
          ? `Act II: Golems ${s.golemsDefeated}/${ACT2_GOLEM_TARGET}`
          : `Act II: Braziers ${this.litBraziers}/3`;
      return {
        actNum: 2,
        title: 'Act II — Embers of Sunstone',
        region: 'Sunstone Canyon',
        rewardText: 'Sun Relic · +100 Aether Essence · Unlocks Act III',
        shortObjective,
        objectives: [
          { label: 'Speak with Archivist Sol at Sunstone Ruins', done: s.spokeSol },
          {
            label: `Defeat Sandstone Golems guarding the Sun Arch (${s.golemsDefeated} / ${ACT2_GOLEM_TARGET})`,
            done: s.golemsDefeated >= ACT2_GOLEM_TARGET,
          },
          {
            label: `Ignite all 3 Sunstone Braziers (${this.litBraziers} / 3)`,
            done: this.litBraziers >= 3,
          },
        ],
      };
    }

    if (this.state.currentAct === 3) {
      const s = this.state;
      const shortObjective = !s.ascendedFrostpeak
        ? 'Act III: Ascend Frostpeak'
        : s.wispsDefeated < ACT3_WISP_TARGET
          ? `Act III: Frost Wisps ${s.wispsDefeated}/${ACT3_WISP_TARGET}`
          : `Act III: Resonance ${this.resonatedStones}/3`;
      return {
        actNum: 3,
        title: 'Act III — The Frozen Spire',
        region: 'Frostpeak Summit',
        rewardText: 'Frost Relic · +120 Aether Essence · Storm Citadel Seal',
        shortObjective,
        objectives: [
          { label: 'Ascend Frostpeak Summit via thermal updrafts', done: s.ascendedFrostpeak },
          {
            label: `Defeat Frost Wisps on the alpine ridges (${s.wispsDefeated} / ${ACT3_WISP_TARGET})`,
            done: s.wispsDefeated >= ACT3_WISP_TARGET,
          },
          {
            label: `Activate all 3 Frostpeak Resonance Stones (${this.resonatedStones} / 3)`,
            done: this.resonatedStones >= 3,
          },
        ],
      };
    }

    if (!this.state.bossDefeated) {
      return {
        actNum: 4,
        title: 'Act IV — The Ancient Storm Guardian',
        region: 'Watchtower Summit',
        rewardText: 'Storm-Crown Glider · +200 Aether Essence',
        shortObjective: 'Act IV: Challenge Storm Seal',
        objectives: [
          { label: 'Sun Relic & Frost Relic united', done: true },
          { label: 'Step into the Storm Citadel Seal atop Watchtower Summit', done: false },
          { label: 'Defeat the Ancient Storm Guardian', done: false },
        ],
      };
    }

    const bestLabel =
      this.state.bestBossTime !== null ? `Best Clear: ${this.state.bestBossTime.toFixed(1)}s` : 'Cleared';
    return {
      actNum: 4,
      title: 'Windcrest Restored — Post-Game',
      region: 'Free Roam',
      rewardText: `Storm-Crown Glider Unlocked · ${bestLabel}`,
      shortObjective: 'Windcrest Restored ✦',
      objectives: [
        { label: 'Act I — The Shattered Gale completed', done: true },
        { label: 'Act II — Sun Relic claimed in Sunstone Canyon', done: true },
        { label: 'Act III — Frost Relic claimed on Frostpeak Summit', done: true },
        { label: `Act IV — Ancient Storm Guardian defeated (${bestLabel})`, done: true },
      ],
    };
  }

  /**
   * Resolves the active compass waypoint into `outPos` with zero allocations.
   */
  public resolveTrackedWaypoint(
    playerPos: THREE.Vector3,
    campNpcs: CampNPCs,
    enemyManager: EnemyManager,
    windShards: WindShards,
    watchtowerPos: THREE.Vector3,
    sideQuestState: { elowen: string; rowan: string; sol: string; shards: number; bestGlide: number },
    outPos: THREE.Vector3,
    getTrialGatePos?: (id: 'watchtower_plunge' | 'canyon_run' | 'frostpeak_descent', out: THREE.Vector3) => boolean,
    getParkourGatePos?: (id: 'watchtower_cliff_run' | 'sunstone_slingshot' | 'skybound_ascent', out: THREE.Vector3) => boolean
  ): TrackedWaypointInfo | null {
    const t = this.state.trackedTarget;
    if (t === 'none') return null;

    if (t === 'trial_watchtower' && getTrialGatePos?.('watchtower_plunge', outPos)) {
      return { label: 'Plunge Gate', color: '#ffdf5c' };
    }
    if (t === 'trial_canyon' && getTrialGatePos?.('canyon_run', outPos)) {
      return { label: 'Canyon Gate', color: '#ffdf5c' };
    }
    if (t === 'trial_frostpeak' && getTrialGatePos?.('frostpeak_descent', outPos)) {
      return { label: 'Frost Gate', color: '#ffdf5c' };
    }
    if (t === 'parkour_watchtower' && getParkourGatePos?.('watchtower_cliff_run', outPos)) {
      return { label: 'Cliff Parkour', color: '#52ffde' };
    }
    if (t === 'parkour_canyon' && getParkourGatePos?.('sunstone_slingshot', outPos)) {
      return { label: 'Canyon Hook', color: '#52ffde' };
    }
    if (t === 'parkour_skybound' && getParkourGatePos?.('skybound_ascent', outPos)) {
      return { label: 'Sky Parkour', color: '#52ffde' };
    }

    if (t === 'side_elowen') {
      if (sideQuestState.elowen === 'active' && sideQuestState.shards < 6) {
        if (windShards.getNearestUncollected(playerPos, outPos)) {
          return { label: 'Shard', color: '#6efcf0' };
        }
      }
      outPos.copy(campNpcs.getNpcPosition('elowen'));
      return { label: 'Elowen', color: '#f2c464' };
    }

    if (t === 'side_rowan') {
      if (sideQuestState.rowan === 'active' && sideQuestState.bestGlide < 5.0) {
        outPos.copy(watchtowerPos);
        return { label: 'Glide Cliff', color: '#86f2a6' };
      }
      outPos.copy(campNpcs.getNpcPosition('rowan'));
      return { label: 'Rowan', color: '#f2c464' };
    }

    if (t === 'side_sol') {
      if (sideQuestState.sol === 'active' && this.litBraziers < 3) {
        outPos.set(SUNSTONE_X, 15, SUNSTONE_Z);
        return { label: 'Braziers', color: '#ff9d42' };
      }
      outPos.copy(campNpcs.getNpcPosition('sol'));
      return { label: 'Sol', color: '#ff9d42' };
    }

    // Default: Main Story tracking
    const s = this.state;
    if (s.currentAct === 1) {
      if (!s.spokeElowen) {
        outPos.copy(campNpcs.getNpcPosition('elowen'));
        return { label: 'Elowen', color: '#f2c464' };
      }
      if (s.stalkersDefeated < ACT1_STALKER_TARGET) {
        if (enemyManager.getNearestAliveOfType('stalker', playerPos, outPos)) {
          return { label: 'Stalker', color: '#9cf264' };
        }
        outPos.set(12, 8, -26);
        return { label: 'Ruins', color: '#9cf264' };
      }
      outPos.copy(watchtowerPos);
      return { label: 'Summit', color: '#f2c464' };
    }

    if (s.currentAct === 2) {
      if (!s.spokeSol) {
        outPos.copy(campNpcs.getNpcPosition('sol'));
        return { label: 'Sol', color: '#ff9d42' };
      }
      if (s.golemsDefeated < ACT2_GOLEM_TARGET) {
        if (enemyManager.getNearestAliveOfType('golem', playerPos, outPos)) {
          return { label: 'Golem', color: '#ff8a3d' };
        }
        outPos.set(SUNSTONE_X + 12, 15, SUNSTONE_Z - 12);
        return { label: 'Sun Arch', color: '#ff8a3d' };
      }
      outPos.set(SUNSTONE_X, 15, SUNSTONE_Z);
      return { label: 'Braziers', color: '#ffbe4d' };
    }

    if (s.currentAct === 3) {
      if (!s.ascendedFrostpeak) {
        outPos.set(FROSTPEAK_X + 44, 18, FROSTPEAK_Z + 52);
        return { label: 'Updraft', color: '#7eeeff' };
      }
      if (s.wispsDefeated < ACT3_WISP_TARGET) {
        if (enemyManager.getNearestAliveOfType('wisp', playerPos, outPos)) {
          return { label: 'Frost Wisp', color: '#7eeeff' };
        }
        outPos.set(FROSTPEAK_X, 32, FROSTPEAK_Z);
        return { label: 'Frostpeak', color: '#7eeeff' };
      }
      outPos.set(FROSTPEAK_X, 32, FROSTPEAK_Z);
      return { label: 'Stones', color: '#9ef6ff' };
    }

    // Act IV: Storm Citadel Seal atop Watchtower Summit
    outPos.copy(watchtowerPos);
    return { label: 'Storm Seal', color: '#c48eff' };
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(STORY_STORAGE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as Partial<StorySaveState>;
      if (p.currentAct === 1 || p.currentAct === 2 || p.currentAct === 3 || p.currentAct === 4) {
        this.state.currentAct = p.currentAct;
      }
      if (typeof p.spokeElowen === 'boolean') this.state.spokeElowen = p.spokeElowen;
      if (typeof p.stalkersDefeated === 'number') this.state.stalkersDefeated = Math.max(0, Math.floor(p.stalkersDefeated));
      if (typeof p.reachedWatchtowerSummit === 'boolean') this.state.reachedWatchtowerSummit = p.reachedWatchtowerSummit;
      if (typeof p.spokeSol === 'boolean') this.state.spokeSol = p.spokeSol;
      if (typeof p.golemsDefeated === 'number') this.state.golemsDefeated = Math.max(0, Math.floor(p.golemsDefeated));
      if (typeof p.sunRelic === 'boolean') this.state.sunRelic = p.sunRelic;
      if (typeof p.ascendedFrostpeak === 'boolean') this.state.ascendedFrostpeak = p.ascendedFrostpeak;
      if (typeof p.wispsDefeated === 'number') this.state.wispsDefeated = Math.max(0, Math.floor(p.wispsDefeated));
      if (typeof p.frostRelic === 'boolean') this.state.frostRelic = p.frostRelic;
      if (typeof p.stormSealAwakened === 'boolean') this.state.stormSealAwakened = p.stormSealAwakened;
      if (typeof p.bossDefeated === 'boolean') this.state.bossDefeated = p.bossDefeated;
      if (typeof p.bestBossTime === 'number' && Number.isFinite(p.bestBossTime) && p.bestBossTime > 0) {
        this.state.bestBossTime = p.bestBossTime;
      }
      if (typeof p.stormCrownUnlocked === 'boolean') this.state.stormCrownUnlocked = p.stormCrownUnlocked;
      if (
        p.trackedTarget === 'story' ||
        p.trackedTarget === 'side_elowen' ||
        p.trackedTarget === 'side_rowan' ||
        p.trackedTarget === 'side_sol' ||
        p.trackedTarget === 'trial_watchtower' ||
        p.trackedTarget === 'trial_canyon' ||
        p.trackedTarget === 'trial_frostpeak' ||
        p.trackedTarget === 'parkour_watchtower' ||
        p.trackedTarget === 'parkour_canyon' ||
        p.trackedTarget === 'parkour_skybound' ||
        p.trackedTarget === 'none'
      ) {
        this.state.trackedTarget = p.trackedTarget;
      }
    } catch {
      // Ignore storage errors
    }
  }

  private save(): void {
    try {
      localStorage.setItem(STORY_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage errors
    }
  }
}

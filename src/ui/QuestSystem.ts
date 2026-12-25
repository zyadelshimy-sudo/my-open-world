import { CampNPCs, type CampNpcInfo, type NpcId } from '../world/CampNPCs';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';

const STORAGE_KEY = 'windcrest_quests_v1';

export type QuestStatus = 'available' | 'active' | 'completed';

export interface QuestSaveState {
  elowen: QuestStatus;
  rowan: QuestStatus;
  sol: QuestStatus;
  goldenTrail: boolean;
  glideBoost: boolean;
}

interface DialoguePage {
  text: string;
}

/**
 * Manages the 3 friendly camp NPC quests (Elowen, Rowan, Archivist Sol),
 * mobile glassmorphic dialogue UI, active objective pill, localStorage persistence,
 * and reward unlocks.
 */
export class QuestSystem {
  public state: QuestSaveState = {
    elowen: 'available',
    rowan: 'available',
    sol: 'available',
    goldenTrail: false,
    glideBoost: false,
  };

  private readonly npcs: CampNPCs;
  private readonly audio: AudioManager;

  private readonly talkBtn: HTMLButtonElement;
  private readonly dialogEl: HTMLElement;
  private readonly speakerEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly actionBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly pillEl: HTMLElement;
  private readonly pillTextEl: HTMLElement;

  private nearbyNpc: CampNpcInfo | null = null;
  private lastNearbyNpcId: NpcId | null = null;
  private activeNpcId: NpcId | null = null;
  private pages: DialoguePage[] = [];
  private pageIdx = 0;
  private pendingAction:
    | 'none'
    | 'accept_elowen'
    | 'claim_elowen'
    | 'accept_rowan'
    | 'claim_rowan'
    | 'accept_sol'
    | 'claim_sol' = 'none';

  private currentShards = 0;
  private totalShards = 24;
  private bestGlideSeconds = 0;
  private litBraziers = 0;
  private onRewardsChanged?: (state: QuestSaveState) => void;

  constructor(npcs: CampNPCs, audio: AudioManager) {
    this.npcs = npcs;
    this.audio = audio;
    this.loadState();

    this.talkBtn = document.getElementById('btn-talk') as HTMLButtonElement;
    this.dialogEl = document.getElementById('dialogue-card')!;
    this.speakerEl = document.getElementById('dialogue-speaker')!;
    this.bodyEl = document.getElementById('dialogue-body')!;
    this.actionBtn = document.getElementById('dialogue-action') as HTMLButtonElement;
    this.closeBtn = document.getElementById('dialogue-close') as HTMLButtonElement;
    this.pillEl = document.getElementById('quest-pill')!;
    this.pillTextEl = document.getElementById('quest-pill-text')!;

    this.talkBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.nearbyNpc) this.openDialogue(this.nearbyNpc);
    });

    this.actionBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handleDialogueAdvance();
    });

    this.closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeDialogue();
    });

    this.syncMarkersAndPill();
  }

  public setOnRewardsChanged(cb: (state: QuestSaveState) => void): void {
    this.onRewardsChanged = cb;
    cb(this.state);
  }

  public isDialogueOpen(): boolean {
    return !this.dialogEl.hidden;
  }

  public update(
    nearbyNpc: CampNpcInfo | null,
    shardCount: number,
    totalShards: number,
    glideSeconds: number,
    litBraziers: number
  ): void {
    this.nearbyNpc = nearbyNpc;
    this.currentShards = shardCount;
    this.totalShards = totalShards;
    this.litBraziers = litBraziers;
    if (glideSeconds > this.bestGlideSeconds) {
      this.bestGlideSeconds = glideSeconds;
    }

    const showTalk = nearbyNpc !== null && this.dialogEl.hidden;
    if (this.talkBtn.hidden === showTalk) {
      this.talkBtn.hidden = !showTalk;
    }
    if (nearbyNpc && nearbyNpc.id !== this.lastNearbyNpcId) {
      this.lastNearbyNpcId = nearbyNpc.id;
      this.talkBtn.textContent = `Talk • ${nearbyNpc.name.split(' ')[1] ?? nearbyNpc.name}`;
    } else if (!nearbyNpc) {
      this.lastNearbyNpcId = null;
    }

    this.syncMarkersAndPill();
  }

  private openDialogue(npc: CampNpcInfo): void {
    this.audio.ensureUnlocked();
    this.audio.playDialogueBlip(false);
    this.activeNpcId = npc.id;
    this.speakerEl.textContent = `${npc.name} · ${npc.role}`;
    this.pageIdx = 0;
    this.pendingAction = 'none';

    if (npc.id === 'elowen') {
      if (this.state.elowen === 'available') {
        this.pages = [
          { text: 'Welcome to the Watchtower base, traveler. The old winds have scattered glowing shards across all three regions.' },
          { text: 'Bring back the light of at least 6 Wind Shards, and I will weave a Golden Wing-Trail onto your glider!' },
        ];
        this.pendingAction = 'accept_elowen';
      } else if (this.state.elowen === 'active' && this.currentShards >= 6) {
        const bonus =
          this.currentShards >= this.totalShards
            ? ` And you even gathered ALL ${this.totalShards}—extraordinary!`
            : '';
        this.pages = [
          { text: `You found ${this.currentShards} Wind Shards! The tower beacon shines brighter already.${bonus}` },
          { text: 'Take this Golden Wing-Trail blessing for your backpack glider. Safe skies!' },
        ];
        this.pendingAction = 'claim_elowen';
      } else if (this.state.elowen === 'active') {
        this.pages = [
          { text: `You have ${this.currentShards} / 6 Wind Shards so far. Follow the soft cyan beacons on your compass!` },
        ];
      } else {
        this.pages = [
          {
            text:
              this.currentShards >= this.totalShards
                ? `All ${this.totalShards} shards restored! Windcrest owes its skies to you.`
                : 'Your golden wing-trail gleams nicely! Keep exploring Sunstone Canyon and Frostpeak Summit.',
          },
        ];
      }
    } else if (npc.id === 'rowan') {
      if (this.state.rowan === 'available') {
        this.pages = [
          { text: 'Hey! The bay breeze is strong up here today. Nothing beats soaring off the Watchtower cliff.' },
          { text: 'Show me you can glide continuously for 5 seconds in a single flight, and I’ll tune your wings for +15% speed!' },
        ];
        this.pendingAction = 'accept_rowan';
      } else if (this.state.rowan === 'active' && this.bestGlideSeconds >= 5.0) {
        this.pages = [
          { text: `Whoa—what a flight! You rode the wind for over ${this.bestGlideSeconds.toFixed(1)} seconds straight!` },
          { text: 'I’ve rigged your glider for +15% permanent Glide Speed. Fly far, wayfinder!' },
        ];
        this.pendingAction = 'claim_rowan';
      } else if (this.state.rowan === 'active') {
        this.pages = [
          { text: `Best single glide so far: ${this.bestGlideSeconds.toFixed(1)} / 5.0s. Try leaping off the Watchtower hill!` },
        ];
      } else {
        this.pages = [
          { text: 'Enjoy that +15% glide speed boost—it’ll carry you right up Frostpeak’s thermal updrafts!' },
        ];
      }
    } else {
      // Archivist Sol (Sunstone Ruins Camp)
      if (this.state.sol === 'available') {
        if (this.litBraziers >= 3) {
          this.pages = [
            { text: 'By the dunes—you already awakened all three Sunstone Braziers and raised the Solar Crown Shard!' },
            { text: 'The Solar Flare trail is yours to toggle anytime in Settings. Seek the 3 Resonance Stones on Frostpeak next!' },
          ];
          this.pendingAction = 'claim_sol';
        } else {
          this.pages = [
            { text: 'Greetings, traveler! Welcome to the Sunstone Ruins. Beneath this Ancient Sun Arch lie three unlit stone braziers.' },
            { text: 'Ignite all 3 ancient braziers around the plaza to awaken the Solar Crown Shard above the obelisk and unlock the Solar Flare trail!' },
          ];
          this.pendingAction = 'accept_sol';
        }
      } else if (this.state.sol === 'active' && this.litBraziers >= 3) {
        this.pages = [
          { text: 'Magnificent! Look at the Solar Crown Shard gleaming atop the obelisk—the ruins haven’t shone like this in centuries.' },
          { text: 'Your Solar Flare trail is unlocked! Rumor says 3 crystalline Resonance Stones await up Frostpeak’s thermal updrafts too.' },
        ];
        this.pendingAction = 'claim_sol';
      } else if (this.state.sol === 'active') {
        this.pages = [
          { text: `You’ve lit ${this.litBraziers} / 3 Sunstone Braziers around the ruins. Approach each carved stone bowl to ignite its flame!` },
        ];
      } else {
        this.pages = [
          { text: 'The Solar Crown Shard watches over the canyon once more. You can switch glider trails anytime in Settings!' },
        ];
      }
    }

    this.renderPage();
    this.dialogEl.hidden = false;
    this.talkBtn.hidden = true;
  }

  private renderPage(): void {
    const page = this.pages[this.pageIdx];
    this.bodyEl.textContent = page ? page.text : '';
    const isLast = this.pageIdx >= this.pages.length - 1;
    if (!isLast) {
      this.actionBtn.textContent = 'Next';
    } else if (
      this.pendingAction === 'accept_elowen' ||
      this.pendingAction === 'accept_rowan' ||
      this.pendingAction === 'accept_sol'
    ) {
      this.actionBtn.textContent = 'Accept Quest';
    } else if (
      this.pendingAction === 'claim_elowen' ||
      this.pendingAction === 'claim_rowan' ||
      this.pendingAction === 'claim_sol'
    ) {
      this.actionBtn.textContent = 'Claim Reward';
    } else {
      this.actionBtn.textContent = 'Close';
    }
  }

  private handleDialogueAdvance(): void {
    if (this.pageIdx < this.pages.length - 1) {
      this.pageIdx++;
      this.audio.playDialogueBlip(false);
      this.renderPage();
      return;
    }

    if (this.pendingAction === 'accept_elowen') {
      this.state.elowen = 'active';
      this.audio.playDialogueBlip(true);
      this.saveState();
    } else if (this.pendingAction === 'claim_elowen') {
      this.state.elowen = 'completed';
      this.state.goldenTrail = true;
      this.audio.playShardPickup(this.totalShards, this.totalShards);
      nativeBridge.hapticSuccess();
      this.saveState();
      this.onRewardsChanged?.(this.state);
    } else if (this.pendingAction === 'accept_rowan') {
      this.state.rowan = 'active';
      this.audio.playDialogueBlip(true);
      this.saveState();
    } else if (this.pendingAction === 'claim_rowan') {
      this.state.rowan = 'completed';
      this.state.glideBoost = true;
      this.audio.playShardPickup(this.totalShards, this.totalShards);
      nativeBridge.hapticSuccess();
      this.saveState();
      this.onRewardsChanged?.(this.state);
    } else if (this.pendingAction === 'accept_sol') {
      this.state.sol = 'active';
      this.audio.playDialogueBlip(true);
      this.saveState();
    } else if (this.pendingAction === 'claim_sol') {
      this.state.sol = 'completed';
      this.audio.playSolarCrownChime();
      nativeBridge.hapticSuccess();
      this.saveState();
      this.onRewardsChanged?.(this.state);
    }

    this.closeDialogue();
  }

  public closeDialogue(): void {
    if (this.dialogEl.hidden) return;
    this.dialogEl.hidden = true;
    this.activeNpcId = null;
    void this.activeNpcId;
    this.syncMarkersAndPill();
  }

  private syncMarkersAndPill(): void {
    // Update floating ! / ? / ✓ markers above all 3 NPCs
    const elowenReady = this.state.elowen === 'active' && this.currentShards >= 6;
    this.npcs.setMarkerState(
      'elowen',
      this.state.elowen === 'completed'
        ? 'done'
        : elowenReady
          ? 'ready'
          : this.state.elowen === 'active'
            ? 'active'
            : 'available'
    );

    const rowanReady = this.state.rowan === 'active' && this.bestGlideSeconds >= 5.0;
    this.npcs.setMarkerState(
      'rowan',
      this.state.rowan === 'completed'
        ? 'done'
        : rowanReady
          ? 'ready'
          : this.state.rowan === 'active'
            ? 'active'
            : 'available'
    );

    const solReady = this.state.sol === 'active' && this.litBraziers >= 3;
    this.npcs.setMarkerState(
      'sol',
      this.state.sol === 'completed'
        ? 'done'
        : solReady
          ? 'ready'
          : this.state.sol === 'active'
            ? 'active'
            : 'available'
    );

    // Compact active quest pill beneath the top-left shard counter
    if (this.state.sol === 'active') {
      this.pillEl.hidden = false;
      this.pillTextEl.textContent = solReady
        ? 'Return to Sol ✓'
        : `Braziers: ${this.litBraziers} / 3`;
    } else if (this.state.elowen === 'active') {
      this.pillEl.hidden = false;
      this.pillTextEl.textContent = elowenReady
        ? 'Return to Elowen ✓'
        : `Shards: ${Math.min(this.currentShards, 6)} / 6`;
    } else if (this.state.rowan === 'active') {
      this.pillEl.hidden = false;
      this.pillTextEl.textContent = rowanReady
        ? 'Return to Rowan ✓'
        : `Glide: ${Math.min(this.bestGlideSeconds, 5).toFixed(1)} / 5s`;
    } else {
      this.pillEl.hidden = true;
    }
  }

  private loadState(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<QuestSaveState>;
      if (parsed.elowen) this.state.elowen = parsed.elowen;
      if (parsed.rowan) this.state.rowan = parsed.rowan;
      if (parsed.sol) this.state.sol = parsed.sol;
      if (typeof parsed.goldenTrail === 'boolean') this.state.goldenTrail = parsed.goldenTrail;
      if (typeof parsed.glideBoost === 'boolean') this.state.glideBoost = parsed.glideBoost;
    } catch {
      // Ignore storage errors
    }
  }

  private saveState(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage errors
    }
  }
}

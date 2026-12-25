import { AudioManager } from '../audio/AudioManager';

export interface VictorySummaryStats {
  shardsCollected: number;
  shardsTotal: number;
  chestsOpened: number;
  chestsTotal: number;
  upgradesBought: number;
  upgradesTotal: number;
  clearTimeSeconds: number;
  bestTimeSeconds: number;
  firstClear: boolean;
  essenceReward: number;
}

/**
 * Clean native `<dialog>` summary modal ("Windcrest Restored — Victory") shown after
 * defeating the Ancient Storm Guardian and completing the sunrise Watchtower orbit cutscene.
 * Uses `closedby="any"` + Safari light-dismiss fallback, zero CSS backdrop-filter over WebGL.
 */
export class VictoryModal {
  private readonly dialog: HTMLDialogElement;
  private readonly shardsValEl: HTMLElement;
  private readonly chestsValEl: HTMLElement;
  private readonly upgradesValEl: HTMLElement;
  private readonly timeValEl: HTMLElement;
  private readonly rewardNoteEl: HTMLElement;
  private readonly continueBtn: HTMLButtonElement;
  private readonly audio: AudioManager;
  private onContinue?: () => void;

  constructor(audio: AudioManager, onContinue?: () => void) {
    this.audio = audio;
    this.onContinue = onContinue;

    this.dialog = document.getElementById('victory-modal') as HTMLDialogElement;
    this.shardsValEl = document.getElementById('victory-shards-val')!;
    this.chestsValEl = document.getElementById('victory-chests-val')!;
    this.upgradesValEl = document.getElementById('victory-upgrades-val')!;
    this.timeValEl = document.getElementById('victory-time-val')!;
    this.rewardNoteEl = document.getElementById('victory-reward-note')!;
    this.continueBtn = document.getElementById('victory-continue') as HTMLButtonElement;

    this.continueBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });

    this.dialog.addEventListener('close', () => {
      this.dialog.returnValue = '';
      this.audio.playDialogueBlip(true);
      this.onContinue?.();
    });

    // Safari fallback for light-dismiss (`closedby="any"`)
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      this.dialog.addEventListener('click', (event) => {
        if (event.target !== this.dialog) return;
        const rect = this.dialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) this.dialog.close();
      });
    }
  }

  public isOpen(): boolean {
    return this.dialog.open;
  }

  public open(stats: VictorySummaryStats): void {
    this.shardsValEl.textContent = `${stats.shardsCollected} / ${stats.shardsTotal}`;
    this.chestsValEl.textContent = `${stats.chestsOpened} / ${stats.chestsTotal}`;
    this.upgradesValEl.textContent = `${stats.upgradesBought} / ${stats.upgradesTotal}`;
    this.timeValEl.textContent = this.formatTime(stats.clearTimeSeconds);

    if (stats.firstClear) {
      this.rewardNoteEl.textContent = `👑 Legendary Storm-Crown Glider Unlocked · +${stats.essenceReward} ◆ Aether Essence`;
    } else {
      this.rewardNoteEl.textContent = `⚡ Rematch Cleared! Best Time: ${this.formatTime(stats.bestTimeSeconds)} · +${stats.essenceReward} ◆ Aether Essence`;
    }

    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  public close(): void {
    if (!this.dialog.open) return;
    this.dialog.close();
  }

  private formatTime(sec: number): string {
    const mins = Math.floor(sec / 60);
    const rem = sec - mins * 60;
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10);
    return mins > 0
      ? `${mins}:${String(whole).padStart(2, '0')}.${tenths}`
      : `${whole}.${tenths}s`;
  }
}

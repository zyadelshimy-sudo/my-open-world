import {
  MAX_UPGRADE_TIER,
  UPGRADE_DEFINITIONS,
  UpgradeManager,
  type UpgradeStatId,
} from '../world/UpgradeManager';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';

export interface ForgeModalCallbacks {
  getEssence: () => number;
  spendEssence: (cost: number) => boolean;
  onUpgraded: (statId: UpgradeStatId, newTier: number) => void;
}

/**
 * Warden Elowen's Runic Upgrade Forge modal built on native <dialog> with light-dismiss
 * (`closedby="any"` + Safari pointer fallback, zero CSS backdrop-filter).
 */
export class ForgeModal {
  private readonly dialog: HTMLDialogElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly essenceEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly forgePromptBtn: HTMLButtonElement;
  private readonly campfireForgeBtn: HTMLButtonElement;

  private readonly upgrades: UpgradeManager;
  private readonly audio: AudioManager;
  private readonly callbacks: ForgeModalCallbacks;

  constructor(
    upgrades: UpgradeManager,
    audio: AudioManager,
    callbacks: ForgeModalCallbacks
  ) {
    this.upgrades = upgrades;
    this.audio = audio;
    this.callbacks = callbacks;

    this.dialog = document.getElementById('forge-modal') as HTMLDialogElement;
    this.closeBtn = document.getElementById('forge-close') as HTMLButtonElement;
    this.essenceEl = document.getElementById('forge-essence-val')!;
    this.listEl = document.getElementById('forge-upgrade-list')!;
    this.forgePromptBtn = document.getElementById('btn-forge') as HTMLButtonElement;
    this.campfireForgeBtn = document.getElementById('btn-rest-forge') as HTMLButtonElement;

    this.forgePromptBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.open();
    });

    this.campfireForgeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.open();
    });

    this.closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });

    this.dialog.addEventListener('close', () => {
      this.dialog.returnValue = '';
    });

    // Safari fallback for `closedby="any"`
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent): boolean => {
        const r = this.dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      this.dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      this.dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.dialog.close();
        }
        pressedOutside = false;
      });
    }

    this.listEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-upgrade]');
      if (!btn || btn.disabled) return;
      const statId = btn.dataset.upgrade as UpgradeStatId;
      this.handlePurchase(statId);
    });
  }

  public isOpen(): boolean {
    return this.dialog.open;
  }

  public open(): void {
    if (this.dialog.open) return;
    this.audio.ensureUnlocked();
    this.audio.playDialogueBlip(false);
    this.render();
    this.dialog.showModal();
  }

  public close(): void {
    if (!this.dialog.open) return;
    this.dialog.close();
  }

  public updateForgePrompt(nearForgeOrElowen: boolean, uiBlocked: boolean): void {
    const show = nearForgeOrElowen && !uiBlocked;
    if (this.forgePromptBtn.hidden === show) {
      this.forgePromptBtn.hidden = !show;
    }
  }

  private handlePurchase(statId: UpgradeStatId): void {
    const ok = this.upgrades.purchase(statId, (cost) => this.callbacks.spendEssence(cost));
    if (!ok) return;
    this.audio.ensureUnlocked();
    this.audio.playForgeUpgrade();
    nativeBridge.hapticSuccess();
    this.callbacks.onUpgraded(statId, this.upgrades.getTier(statId));
    this.render();
  }

  public render(): void {
    const essence = this.callbacks.getEssence();
    this.essenceEl.textContent = String(essence);

    const frag = document.createDocumentFragment();
    for (let i = 0; i < UPGRADE_DEFINITIONS.length; i++) {
      const def = UPGRADE_DEFINITIONS[i];
      const tier = this.upgrades.getTier(def.id);
      const nextCost = this.upgrades.getNextCost(def.id);
      const isMax = nextCost === null;
      const canAfford = nextCost !== null && essence >= nextCost;

      const card = document.createElement('div');
      card.className = `forge-card${isMax ? ' is-max' : ''}`;

      const head = document.createElement('div');
      head.className = 'forge-card-head';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'forge-card-title';
      titleWrap.textContent = `${def.icon} ${def.name}`;

      const pips = document.createElement('div');
      pips.className = 'forge-pips';
      pips.setAttribute('aria-label', `Tier ${tier} of ${MAX_UPGRADE_TIER}`);
      for (let p = 0; p < MAX_UPGRADE_TIER; p++) {
        const pip = document.createElement('span');
        pip.className = `forge-pip${p < tier ? ' is-filled' : ''}`;
        pips.appendChild(pip);
      }

      head.append(titleWrap, pips);

      const currentLine = document.createElement('div');
      currentLine.className = 'forge-card-current';
      currentLine.textContent = def.getSummary(tier);

      const foot = document.createElement('div');
      foot.className = 'forge-card-foot';

      const nextLine = document.createElement('div');
      nextLine.className = 'forge-card-next';
      nextLine.textContent = isMax ? 'Mastered' : `Next: ${def.getNextBenefit(tier + 1)}`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `forge-buy-btn${isMax ? ' is-maxed' : canAfford ? ' is-ready' : ''}`;
      btn.dataset.upgrade = def.id;
      btn.disabled = isMax || !canAfford;
      btn.textContent = isMax ? 'MAX' : `◆ ${nextCost}`;

      foot.append(nextLine, btn);
      card.append(head, currentLine, foot);
      frag.appendChild(card);
    }

    this.listEl.replaceChildren(frag);
  }
}

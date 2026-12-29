import { type CampfireInfo } from '../world/CampNPCs';

const ESSENCE_STORAGE_KEY = 'windcrest_aether_essence_v1';

export interface CampfireRestCallbacks {
  onRestAndHeal: (fire: CampfireInfo, advanceTime: boolean) => void;
}

/**
 * Manages the action-adventure HUD:
 * - 5 stylized Heart icons above the shard counter (pulse on heal, shake on hit)
 * - Subtle fullscreen red vignette flash on damage (zero backdrop-filter)
 * - Aether Essence currency counter persisted in localStorage (ready for Upgrade Forge)
 * - Contextual Campfire "Rest & Heal" + "Pass Time" buttons
 * - Lightweight combat/respawn toast feedback
 */
export class CombatHUD {
  private readonly heartsContainer: HTMLElement;
  private readonly heartEls: HTMLElement[];
  private readonly vignetteEl: HTMLElement;
  private readonly essenceCounterEl: HTMLElement;
  private readonly essenceCountTextEl: HTMLElement;
  private readonly campfireActionsEl: HTMLElement;
  private readonly btnRestHeal: HTMLButtonElement;
  private readonly btnRestTime: HTMLButtonElement;
  private readonly fadeEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly toastTitleEl: HTMLElement;
  private readonly toastSubEl: HTMLElement;

  private essence = 0;
  private lastHealth = 5;
  private maxHearts = 5;
  private nearbyCampfire: CampfireInfo | null = null;
  private vignetteTimeout = 0;
  private heartAnimTimeout = 0;
  private essencePulseTimeout = 0;
  private toastTimeout = 0;
  private readonly callbacks: CampfireRestCallbacks;

  constructor(callbacks: CampfireRestCallbacks) {
    this.callbacks = callbacks;
    this.loadEssence();

    this.heartsContainer = document.getElementById('health-hearts')!;
    this.heartEls = Array.from(this.heartsContainer.querySelectorAll<HTMLElement>('.heart-icon'));
    this.vignetteEl = document.getElementById('damage-vignette')!;
    this.essenceCounterEl = document.getElementById('essence-counter')!;
    this.essenceCountTextEl = document.getElementById('essence-count-text')!;
    this.campfireActionsEl = document.getElementById('campfire-actions')!;
    this.btnRestHeal = document.getElementById('btn-rest-heal') as HTMLButtonElement;
    this.btnRestTime = document.getElementById('btn-rest-time') as HTMLButtonElement;
    this.fadeEl = document.getElementById('fade-overlay')!;
    this.toastEl = document.getElementById('puzzle-toast')!;
    this.toastTitleEl = document.getElementById('puzzle-toast-title')!;
    this.toastSubEl = document.getElementById('puzzle-toast-sub')!;

    this.essenceCountTextEl.textContent = String(this.essence);
    this.syncHearts(5, 5, 'none');

    this.btnRestHeal.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.nearbyCampfire) {
        this.callbacks.onRestAndHeal(this.nearbyCampfire, false);
      }
    });

    this.btnRestTime.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.nearbyCampfire) {
        this.callbacks.onRestAndHeal(this.nearbyCampfire, true);
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.code !== 'KeyR') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.closest('dialog[open]') || target.tagName === 'INPUT' || target.tagName === 'BUTTON')) {
        return;
      }
      if (this.nearbyCampfire && !this.campfireActionsEl.hidden) {
        this.callbacks.onRestAndHeal(this.nearbyCampfire, false);
      }
    });
  }

  public getEssence(): number {
    return this.essence;
  }

  public addEssence(amount: number): void {
    if (amount <= 0) return;
    this.essence += amount;
    this.essenceCountTextEl.textContent = String(this.essence);
    this.saveEssence();

    this.essenceCounterEl.classList.add('is-pulse');
    window.clearTimeout(this.essencePulseTimeout);
    this.essencePulseTimeout = window.setTimeout(() => {
      this.essenceCounterEl.classList.remove('is-pulse');
    }, 300);
  }

  public spendEssence(amount: number): boolean {
    if (amount <= 0 || this.essence < amount) return false;
    this.essence -= amount;
    this.essenceCountTextEl.textContent = String(this.essence);
    this.saveEssence();
    return true;
  }

  public syncHearts(current: number, max: number, mode: 'none' | 'damage' | 'heal' = 'none'): void {
    this.maxHearts = Math.max(5, Math.min(9, max));
    while (this.heartEls.length < this.maxHearts) {
      const span = document.createElement('span');
      span.className = 'heart-icon';
      span.setAttribute('aria-hidden', 'true');
      span.textContent = '♥';
      this.heartsContainer.appendChild(span);
      this.heartEls.push(span);
    }

    const clamped = Math.max(0, Math.min(this.maxHearts, current));
    this.lastHealth = clamped;

    for (let i = 0; i < this.heartEls.length; i++) {
      const el = this.heartEls[i];
      el.hidden = i >= this.maxHearts;
      el.classList.toggle('is-empty', i >= clamped);
    }
    this.heartsContainer.setAttribute('aria-label', `Health: ${clamped} of ${this.maxHearts} hearts`);

    if (mode === 'damage') {
      this.flashDamageVignette();
      this.heartsContainer.classList.remove('is-heal-pulse');
      this.heartsContainer.classList.add('is-hurt-shake');
      window.clearTimeout(this.heartAnimTimeout);
      this.heartAnimTimeout = window.setTimeout(() => {
        this.heartsContainer.classList.remove('is-hurt-shake');
      }, 320);
    } else if (mode === 'heal') {
      this.heartsContainer.classList.remove('is-hurt-shake');
      this.heartsContainer.classList.add('is-heal-pulse');
      window.clearTimeout(this.heartAnimTimeout);
      this.heartAnimTimeout = window.setTimeout(() => {
        this.heartsContainer.classList.remove('is-heal-pulse');
      }, 420);
    }
  }

  public flashDamageVignette(): void {
    this.vignetteEl.classList.add('is-active');
    window.clearTimeout(this.vignetteTimeout);
    this.vignetteTimeout = window.setTimeout(() => {
      this.vignetteEl.classList.remove('is-active');
    }, 300);
  }

  public updateCampfirePrompt(nearby: CampfireInfo | null, uiBlocked: boolean): void {
    this.nearbyCampfire = nearby;
    const show = nearby !== null && !uiBlocked;
    if (this.campfireActionsEl.hidden === show) {
      this.campfireActionsEl.hidden = !show;
    }
  }

  public showBannerToast(title: string, subtitle: string, isFrost = false): void {
    this.toastTitleEl.textContent = title;
    this.toastSubEl.textContent = subtitle;
    this.toastEl.classList.toggle('is-frost', isFrost);
    this.toastEl.classList.add('is-visible');
    window.clearTimeout(this.toastTimeout);
    this.toastTimeout = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
    }, 3200);
  }

  private respawnFadeTimer = 0;
  private respawnSwapTimer = 0;
  private respawnClearTimer = 0;

  public triggerRespawnSequence(campName: string, onRespawn: () => void): void {
    window.clearTimeout(this.respawnFadeTimer);
    window.clearTimeout(this.respawnSwapTimer);
    window.clearTimeout(this.respawnClearTimer);
    // Let the explorer's Death clip play visibly before fading out
    this.respawnFadeTimer = window.setTimeout(() => {
      this.fadeEl.classList.add('is-active');
      this.respawnSwapTimer = window.setTimeout(() => {
        onRespawn();
        this.syncHearts(this.maxHearts, this.maxHearts, 'heal');
        this.showBannerToast('Restored at Campfire', campName, false);
        this.respawnClearTimer = window.setTimeout(() => {
          this.fadeEl.classList.remove('is-active');
        }, 240);
      }, 340);
    }, 1050);
  }

  public getLastHealth(): number {
    return this.lastHealth;
  }

  private loadEssence(): void {
    try {
      const raw = localStorage.getItem(ESSENCE_STORAGE_KEY);
      if (!raw) return;
      const val = parseInt(raw, 10);
      if (Number.isFinite(val) && val >= 0) {
        this.essence = val;
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveEssence(): void {
    try {
      localStorage.setItem(ESSENCE_STORAGE_KEY, String(this.essence));
    } catch {
      // Ignore storage errors
    }
  }
}

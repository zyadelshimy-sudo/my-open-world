import { type GraphicsQuality } from '../core/Engine';
import { type GliderTrailStyle } from '../player/CharacterMesh';
import { AudioManager } from '../audio/AudioManager';

const SETTINGS_STORAGE_KEY = 'windcrest_settings_v1';
const PROGRESS_KEYS = [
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
];

export interface SettingsState {
  quality: GraphicsQuality;
  sensitivity: number;
  showPerfOverlay: boolean;
  /** @deprecated Migrated safely into showPerfOverlay (off by default in v1.3.0). */
  showFpsBadge?: boolean;
  haptics: boolean;
  musicEnabled: boolean;
  sfxEnabled: boolean;
}

export interface CosmeticUnlocks {
  goldenTrail: boolean;
  solarTrail: boolean;
  frostWing: boolean;
  stormCrown: boolean;
  activeTrail: GliderTrailStyle;
  frostWingEnabled: boolean;
  stormCrownEnabled: boolean;
}

export interface SettingsCallbacks {
  onSettingsChanged: (settings: SettingsState) => void;
  onTrailSelected: (style: GliderTrailStyle) => void;
  onFrostWingToggled: (enabled: boolean) => void;
  onStormCrownToggled: (enabled: boolean) => void;
  onResetProgress?: () => void;
}

/**
 * Compact dark-glass Settings modal built on native <dialog> with light-dismiss
 * (`closedby="any"` + Safari fallback), Graphics Quality presets, Camera Sensitivity,
 * Music & SFX toggles, Performance Overlay (off by default), Haptics, unlocked glider cosmetics, and two-step Reset Progress confirmation.
 */
export class SettingsModal {
  public state: SettingsState = {
    quality: 'balanced',
    sensitivity: 1.0,
    showPerfOverlay: false,
    haptics: true,
    musicEnabled: true,
    sfxEnabled: true,
  };

  private readonly dialog: HTMLDialogElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly qualityBtns: HTMLButtonElement[];
  private readonly sensSlider: HTMLInputElement;
  private readonly sensValueEl: HTMLElement;
  private readonly musicCheckbox: HTMLInputElement | null;
  private readonly sfxCheckbox: HTMLInputElement | null;
  private readonly fpsCheckbox: HTMLInputElement;
  private readonly hapticsCheckbox: HTMLInputElement;

  private readonly cosmeticsSection: HTMLElement;
  private readonly trailBtns: HTMLButtonElement[];
  private readonly frostWingRow: HTMLElement;
  private readonly frostWingCheckbox: HTMLInputElement;
  private readonly stormCrownRow: HTMLElement;
  private readonly stormCrownCheckbox: HTMLInputElement;

  private readonly resetTriggerBtn: HTMLButtonElement;
  private readonly resetConfirmBox: HTMLElement;
  private readonly resetCancelBtn: HTMLButtonElement;
  private readonly resetConfirmBtn: HTMLButtonElement;

  private readonly audio: AudioManager;
  private readonly callbacks: SettingsCallbacks;

  constructor(audio: AudioManager, callbacks: SettingsCallbacks) {
    this.audio = audio;
    this.callbacks = callbacks;
    this.loadSettings();

    this.dialog = document.getElementById('settings-modal') as HTMLDialogElement;
    this.toggleBtn = document.getElementById('settings-toggle') as HTMLButtonElement;
    this.closeBtn = document.getElementById('settings-close') as HTMLButtonElement;
    this.qualityBtns = Array.from(
      this.dialog.querySelectorAll<HTMLButtonElement>('[data-quality]')
    );
    this.sensSlider = document.getElementById('settings-sensitivity') as HTMLInputElement;
    this.sensValueEl = document.getElementById('settings-sensitivity-val')!;
    this.musicCheckbox = document.getElementById('settings-music-toggle') as HTMLInputElement | null;
    this.sfxCheckbox = document.getElementById('settings-sfx-toggle') as HTMLInputElement | null;
    this.fpsCheckbox = document.getElementById('settings-fps-toggle') as HTMLInputElement;
    this.hapticsCheckbox = document.getElementById('settings-haptics-toggle') as HTMLInputElement;

    this.cosmeticsSection = document.getElementById('settings-cosmetics')!;
    this.trailBtns = Array.from(
      this.dialog.querySelectorAll<HTMLButtonElement>('[data-trail]')
    );
    this.frostWingRow = document.getElementById('settings-frost-wing-row')!;
    this.frostWingCheckbox = document.getElementById('settings-frost-wing') as HTMLInputElement;
    this.stormCrownRow = document.getElementById('settings-storm-crown-row')!;
    this.stormCrownCheckbox = document.getElementById('settings-storm-crown') as HTMLInputElement;

    this.resetTriggerBtn = document.getElementById('settings-reset-btn') as HTMLButtonElement;
    this.resetConfirmBox = document.getElementById('settings-reset-confirm')!;
    this.resetCancelBtn = document.getElementById('settings-reset-cancel') as HTMLButtonElement;
    this.resetConfirmBtn = document.getElementById('settings-reset-confirm-btn') as HTMLButtonElement;

    this.bindEvents();
    this.syncControls();
    this.audio.setMusicEnabled(this.state.musicEnabled);
    this.audio.setSfxEnabled(this.state.sfxEnabled);
    this.callbacks.onSettingsChanged(this.state);
  }

  public isOpen(): boolean {
    return this.dialog.open;
  }

  public open(): void {
    if (this.dialog.open) return;
    this.audio.ensureUnlocked();
    this.audio.playDialogueBlip(false);
    this.setResetConfirmVisible(false);
    this.dialog.showModal();
  }

  public close(): void {
    if (!this.dialog.open) return;
    this.dialog.close();
  }

  public syncCosmetics(unlocks: CosmeticUnlocks): void {
    const anyUnlocked =
      unlocks.goldenTrail || unlocks.solarTrail || unlocks.frostWing || unlocks.stormCrown;
    this.cosmeticsSection.hidden = !anyUnlocked;

    for (const btn of this.trailBtns) {
      const style = btn.dataset.trail as GliderTrailStyle;
      const available =
        style === 'wind' ||
        (style === 'golden' && unlocks.goldenTrail) ||
        (style === 'solar' && unlocks.solarTrail);
      btn.disabled = !available;
      btn.classList.toggle('is-active', unlocks.activeTrail === style);
      btn.setAttribute('aria-pressed', String(unlocks.activeTrail === style));
    }

    this.frostWingRow.hidden = !unlocks.frostWing;
    this.frostWingCheckbox.checked = unlocks.frostWingEnabled;
    this.stormCrownRow.hidden = !unlocks.stormCrown;
    this.stormCrownCheckbox.checked = unlocks.stormCrownEnabled;
  }

  private bindEvents(): void {
    this.toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.dialog.open) this.close();
      else this.open();
    });

    this.closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });

    this.dialog.addEventListener('close', () => {
      this.setResetConfirmVisible(false);
      this.dialog.returnValue = '';
    });

    // Light-dismiss fallback for browsers without native `closedby="any"` (e.g., Safari)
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

    for (const btn of this.qualityBtns) {
      btn.addEventListener('click', () => {
        const q = btn.dataset.quality as GraphicsQuality;
        if (!q || q === this.state.quality) return;
        this.state.quality = q;
        this.audio.playDialogueBlip(false);
        this.syncControls();
        this.saveSettings();
        this.callbacks.onSettingsChanged(this.state);
      });
    }

    this.sensSlider.addEventListener('input', () => {
      const val = Math.round(parseFloat(this.sensSlider.value) * 10) / 10;
      this.state.sensitivity = Math.max(0.5, Math.min(2.0, val));
      this.sensValueEl.textContent = `${this.state.sensitivity.toFixed(1)}x`;
      this.saveSettings();
      this.callbacks.onSettingsChanged(this.state);
    });

    if (this.musicCheckbox) {
      this.musicCheckbox.addEventListener('change', () => {
        this.state.musicEnabled = this.musicCheckbox!.checked;
        this.audio.ensureUnlocked();
        this.audio.setMusicEnabled(this.state.musicEnabled);
        this.audio.playDialogueBlip(false);
        this.saveSettings();
        this.callbacks.onSettingsChanged(this.state);
      });
    }

    if (this.sfxCheckbox) {
      this.sfxCheckbox.addEventListener('change', () => {
        this.state.sfxEnabled = this.sfxCheckbox!.checked;
        this.audio.ensureUnlocked();
        this.audio.setSfxEnabled(this.state.sfxEnabled);
        if (this.state.sfxEnabled) this.audio.playDialogueBlip(false);
        this.saveSettings();
        this.callbacks.onSettingsChanged(this.state);
      });
    }

    this.fpsCheckbox.addEventListener('change', () => {
      this.state.showPerfOverlay = this.fpsCheckbox.checked;
      this.audio.playDialogueBlip(false);
      this.saveSettings();
      this.callbacks.onSettingsChanged(this.state);
    });

    this.hapticsCheckbox.addEventListener('change', () => {
      this.state.haptics = this.hapticsCheckbox.checked;
      this.audio.playDialogueBlip(false);
      this.saveSettings();
      this.callbacks.onSettingsChanged(this.state);
    });

    for (const btn of this.trailBtns) {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const style = btn.dataset.trail as GliderTrailStyle;
        this.audio.playDialogueBlip(true);
        this.callbacks.onTrailSelected(style);
      });
    }

    this.frostWingCheckbox.addEventListener('change', () => {
      this.audio.playDialogueBlip(true);
      this.callbacks.onFrostWingToggled(this.frostWingCheckbox.checked);
    });

    this.stormCrownCheckbox.addEventListener('change', () => {
      this.audio.playDialogueBlip(true);
      this.callbacks.onStormCrownToggled(this.stormCrownCheckbox.checked);
    });

    this.resetTriggerBtn.addEventListener('click', () => {
      this.audio.playDialogueBlip(false);
      this.setResetConfirmVisible(true);
      this.resetCancelBtn.focus();
    });

    this.resetCancelBtn.addEventListener('click', () => {
      this.audio.playDialogueBlip(false);
      this.setResetConfirmVisible(false);
    });

    this.resetConfirmBtn.addEventListener('click', () => {
      this.resetAllProgress();
    });
  }

  private setResetConfirmVisible(show: boolean): void {
    this.resetConfirmBox.classList.toggle('is-visible', show);
    this.resetConfirmBox.setAttribute('aria-hidden', String(!show));
    this.resetCancelBtn.tabIndex = show ? 0 : -1;
    this.resetConfirmBtn.tabIndex = show ? 0 : -1;
  }

  private resetAllProgress(): void {
    if (this.callbacks.onResetProgress) {
      this.callbacks.onResetProgress();
      return;
    }
    try {
      for (const key of PROGRESS_KEYS) {
        localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
    window.location.reload();
  }

  private syncControls(): void {
    for (const btn of this.qualityBtns) {
      const active = btn.dataset.quality === this.state.quality;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    this.sensSlider.value = this.state.sensitivity.toFixed(1);
    this.sensValueEl.textContent = `${this.state.sensitivity.toFixed(1)}x`;
    if (this.musicCheckbox) this.musicCheckbox.checked = this.state.musicEnabled;
    if (this.sfxCheckbox) this.sfxCheckbox.checked = this.state.sfxEnabled;
    this.fpsCheckbox.checked = this.state.showPerfOverlay;
    this.hapticsCheckbox.checked = this.state.haptics;
  }

  private loadSettings(): void {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SettingsState>;
      if (
        parsed.quality === 'performance' ||
        parsed.quality === 'balanced' ||
        parsed.quality === 'high' ||
        parsed.quality === 'cinematic'
      ) {
        this.state.quality = parsed.quality;
      }
      if (typeof parsed.sensitivity === 'number' && Number.isFinite(parsed.sensitivity)) {
        this.state.sensitivity = Math.max(0.5, Math.min(2.0, Math.round(parsed.sensitivity * 10) / 10));
      }
      if (typeof parsed.showPerfOverlay === 'boolean') {
        this.state.showPerfOverlay = parsed.showPerfOverlay;
      } else {
        // Off by default on upgrade to v1.3.0
        this.state.showPerfOverlay = false;
      }
      if (typeof parsed.haptics === 'boolean') {
        this.state.haptics = parsed.haptics;
      }
      if (typeof parsed.musicEnabled === 'boolean') {
        this.state.musicEnabled = parsed.musicEnabled;
      }
      if (typeof parsed.sfxEnabled === 'boolean') {
        this.state.sfxEnabled = parsed.sfxEnabled;
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage errors
    }
  }
}

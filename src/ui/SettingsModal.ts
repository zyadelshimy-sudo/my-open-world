import { type GraphicsQuality } from '../core/Engine';
import {
  PROGRESS_STORAGE_KEYS,
  type ParseSaveCodeResult,
  type SaveSlotId,
} from '../core/SaveManager';
import { type GliderTrailStyle } from '../player/CharacterMesh';
import { AudioManager } from '../audio/AudioManager';

const SETTINGS_STORAGE_KEY = 'windcrest_settings_v1';
const PROGRESS_KEYS = PROGRESS_STORAGE_KEYS;

function legacyCopyText(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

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
  onExportSaveCode?: () => string;
  onParseSaveCode?: (raw: string) => ParseSaveCodeResult;
  onImportSaveCode?: (raw: string, targetSlotId: SaveSlotId) => { ok: boolean; error?: string; reloaded?: boolean };
  getActiveSlotId?: () => SaveSlotId;
}

/**
 * Compact dark-glass Settings modal built on native <dialog> with light-dismiss
 * (`closedby="any"` + Safari fallback), Graphics Quality presets, Camera Sensitivity,
 * Music & SFX toggles, Performance Overlay (off by default), Haptics, unlocked glider cosmetics,
 * Save Backup export/import, and two-step Reset Progress confirmation.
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

  private readonly exportBtn: HTMLButtonElement | null;
  private readonly exportStatusEl: HTMLElement | null;
  private readonly exportFallbackBox: HTMLTextAreaElement | null;
  private readonly importInput: HTMLTextAreaElement | null;
  private readonly importBtn: HTMLButtonElement | null;
  private readonly importStatusEl: HTMLElement | null;
  private readonly importConfirmBox: HTMLElement | null;
  private readonly importSummaryEl: HTMLElement | null;
  private readonly importConfirmBtn: HTMLButtonElement | null;
  private readonly importCancelBtn: HTMLButtonElement | null;
  private pendingImportCode = '';
  private exportStatusTimer = 0;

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

    this.exportBtn = document.getElementById('btn-export-save') as HTMLButtonElement | null;
    this.exportStatusEl = document.getElementById('save-export-status');
    this.exportFallbackBox = document.getElementById('export-save-fallback') as HTMLTextAreaElement | null;
    this.importInput = document.getElementById('import-save-input') as HTMLTextAreaElement | null;
    this.importBtn = document.getElementById('btn-import-save') as HTMLButtonElement | null;
    this.importStatusEl = document.getElementById('save-import-status');
    this.importConfirmBox = document.getElementById('save-import-confirm');
    this.importSummaryEl = document.getElementById('save-import-summary');
    this.importConfirmBtn = document.getElementById('btn-import-confirm') as HTMLButtonElement | null;
    this.importCancelBtn = document.getElementById('btn-import-cancel') as HTMLButtonElement | null;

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
    this.clearImportConfirm();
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
      this.clearImportConfirm();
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

    if (this.exportBtn) {
      this.exportBtn.addEventListener('click', () => {
        void this.handleExportSave();
      });
    }

    if (this.importBtn) {
      this.importBtn.addEventListener('click', () => {
        this.handleValidateImport();
      });
    }

    if (this.importCancelBtn) {
      this.importCancelBtn.addEventListener('click', () => {
        this.audio.playDialogueBlip(false);
        this.clearImportConfirm();
      });
    }

    if (this.importConfirmBtn) {
      this.importConfirmBtn.addEventListener('click', () => {
        this.handleConfirmImport();
      });
    }
  }

  private async handleExportSave(): Promise<void> {
    if (!this.callbacks.onExportSaveCode) return;
    const code = this.callbacks.onExportSaveCode();
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(code);
        ok = true;
      } else {
        ok = legacyCopyText(code);
      }
    } catch {
      ok = legacyCopyText(code);
    }

    if (this.exportFallbackBox) {
      this.exportFallbackBox.value = code;
      this.exportFallbackBox.hidden = false;
      if (!ok) {
        this.exportFallbackBox.focus();
        this.exportFallbackBox.select();
      }
    }

    window.clearTimeout(this.exportStatusTimer);
    if (this.exportStatusEl) {
      this.exportStatusEl.textContent = ok ? 'Save code copied' : 'Copy manually below';
      this.exportStatusEl.classList.toggle('is-error', !ok);
      this.exportStatusTimer = window.setTimeout(() => {
        if (this.exportStatusEl) this.exportStatusEl.textContent = '';
      }, 3500);
    }
    this.audio.playDialogueBlip(ok);
  }

  private handleValidateImport(): void {
    if (!this.importInput || !this.callbacks.onParseSaveCode) return;
    const raw = this.importInput.value;
    const result = this.callbacks.onParseSaveCode(raw);
    if (!result.ok) {
      this.clearImportConfirm();
      if (this.importStatusEl) {
        this.importStatusEl.textContent = result.error;
        this.importStatusEl.classList.add('is-error');
      }
      this.audio.playDialogueBlip(false);
      return;
    }

    const activeSlot = this.callbacks.getActiveSlotId?.() ?? 1;
    const s = result.envelope.summary;
    const dateStr = new Date(result.envelope.savedAt).toLocaleDateString();
    this.pendingImportCode = raw;
    if (this.importStatusEl) {
      this.importStatusEl.textContent = 'Valid save code';
      this.importStatusEl.classList.remove('is-error');
    }
    if (this.importSummaryEl) {
      this.importSummaryEl.textContent =
        `Overwrite Slot ${activeSlot}? (${s.actLabel} · ${s.shardsCollected}/${s.shardsTotal} shards · ${s.relicsCount} relics · ${s.playtimeLabel} · ${dateStr}). Backup of Slot ${activeSlot} will be kept.`;
    }
    if (this.importConfirmBox) {
      this.importConfirmBox.hidden = false;
      this.importConfirmBox.classList.add('is-visible');
      this.importConfirmBox.setAttribute('aria-hidden', 'false');
    }
    this.importCancelBtn?.focus();
    this.audio.playDialogueBlip(true);
  }

  private handleConfirmImport(): void {
    if (!this.pendingImportCode || !this.callbacks.onImportSaveCode) return;
    const activeSlot = this.callbacks.getActiveSlotId?.() ?? 1;
    const res = this.callbacks.onImportSaveCode(this.pendingImportCode, activeSlot);
    if (!res.ok) {
      if (this.importStatusEl) {
        this.importStatusEl.textContent = res.error ?? 'Restore failed.';
        this.importStatusEl.classList.add('is-error');
      }
      this.clearImportConfirm();
      this.audio.playDialogueBlip(false);
      return;
    }
    this.clearImportConfirm();
    if (this.importInput) this.importInput.value = '';
    if (this.importStatusEl) {
      this.importStatusEl.textContent = `Slot ${activeSlot} restored! Reloading...`;
      this.importStatusEl.classList.remove('is-error');
    }
    if (res.reloaded) {
      window.location.reload();
    }
  }

  private clearImportConfirm(): void {
    this.pendingImportCode = '';
    if (this.importConfirmBox) {
      this.importConfirmBox.classList.remove('is-visible');
      this.importConfirmBox.setAttribute('aria-hidden', 'true');
      this.importConfirmBox.hidden = true;
    }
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

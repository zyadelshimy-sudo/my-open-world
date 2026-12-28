import { AudioManager } from '../audio/AudioManager';

export interface PauseMenuCallbacks {
  onOpenSettings: () => void;
  onEnterPhotoMode: () => void;
  onReturnToTitle: () => void;
  onExitApp: () => void;
  onExitShrine?: () => void;
}

/**
 * Sleek lightweight Pause menu built on native <dialog> with light-dismiss
 * (`closedby="any"` + fallback), offering Resume, Exit Shrine (when inside one),
 * Photo Mode, Settings, Return to Title Screen, and Exit App.
 * Triggered by the Android hardware Back button or Esc key when no other modal is open.
 */
export class PauseMenu {
  private readonly dialog: HTMLDialogElement;
  private readonly resumeBtn: HTMLButtonElement;
  private readonly exitShrineBtn: HTMLButtonElement | null;
  private readonly photoBtn: HTMLButtonElement | null;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly titleBtn: HTMLButtonElement | null;
  private readonly exitBtn: HTMLButtonElement;
  private readonly audio: AudioManager;
  private readonly callbacks: PauseMenuCallbacks;

  constructor(audio: AudioManager, callbacks: PauseMenuCallbacks) {
    this.audio = audio;
    this.callbacks = callbacks;

    this.dialog = document.getElementById('pause-modal') as HTMLDialogElement;
    this.resumeBtn = document.getElementById('pause-resume') as HTMLButtonElement;
    this.exitShrineBtn = document.getElementById('pause-exit-shrine') as HTMLButtonElement | null;
    this.photoBtn = document.getElementById('pause-photo') as HTMLButtonElement | null;
    this.settingsBtn = document.getElementById('pause-settings') as HTMLButtonElement;
    this.titleBtn = document.getElementById('pause-title-screen') as HTMLButtonElement | null;
    this.exitBtn = document.getElementById('pause-exit') as HTMLButtonElement;

    this.bindEvents();
  }

  public setInShrine(inShrine: boolean): void {
    if (this.exitShrineBtn) {
      this.exitShrineBtn.hidden = !inShrine;
    }
  }

  public isOpen(): boolean {
    return this.dialog.open;
  }

  public open(): void {
    if (this.dialog.open) return;
    this.audio.ensureUnlocked();
    this.audio.playDialogueBlip(false);
    this.dialog.showModal();
  }

  public close(): void {
    if (!this.dialog.open) return;
    this.dialog.close();
  }

  public toggle(): void {
    if (this.dialog.open) this.close();
    else this.open();
  }

  private bindEvents(): void {
    this.resumeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.playDialogueBlip(false);
      this.close();
    });

    if (this.exitShrineBtn) {
      this.exitShrineBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.audio.playDialogueBlip(false);
        this.close();
        this.callbacks.onExitShrine?.();
      });
    }

    if (this.photoBtn) {
      this.photoBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.audio.playDialogueBlip(true);
        this.close();
        this.callbacks.onEnterPhotoMode();
      });
    }

    this.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
      this.callbacks.onOpenSettings();
    });

    if (this.titleBtn) {
      this.titleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.audio.playDialogueBlip(false);
        this.close();
        this.callbacks.onReturnToTitle();
      });
    }

    this.exitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onExitApp();
    });

    this.dialog.addEventListener('close', () => {
      this.dialog.returnValue = '';
    });

    // Light-dismiss fallback for browsers without native `closedby="any"`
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
  }
}

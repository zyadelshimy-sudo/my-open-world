import { AudioManager } from '../audio/AudioManager';
import { SaveManager, type SaveSlotId, type SaveSlotSummary } from '../core/SaveManager';
import { nativeBridge } from '../native/NativeBridge';

export interface TitleScreenCallbacks {
  onPlayActiveSlot: () => void;
  onOpenSettings: () => void;
}

/**
 * Cinematic 3D Title Screen overlay & 3-Slot Save Selector (zero CSS backdrop-filter).
 * Shows the WINDCREST emblem over the live golden-hour Watchtower camera orbit with
 * Continue Journey, Save Slots (3 Slots with Load / New / Delete), and Settings.
 */
export class TitleScreen {
  private readonly root: HTMLElement;
  private readonly continueBtn: HTMLButtonElement;
  private readonly continueLabelEl: HTMLElement;
  private readonly continueMetaEl: HTMLElement;
  private readonly slotsToggleBtn: HTMLButtonElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly slotsDialog: HTMLDialogElement;
  private readonly slotsCloseBtn: HTMLButtonElement;
  private readonly slotsListEl: HTMLElement;

  private readonly saveManager: SaveManager;
  private readonly audio: AudioManager;
  private readonly callbacks: TitleScreenCallbacks;

  private active = true;
  private pendingConfirm: { slotId: SaveSlotId; action: 'delete' | 'overwrite' } | null = null;

  constructor(
    saveManager: SaveManager,
    audio: AudioManager,
    callbacks: TitleScreenCallbacks
  ) {
    this.saveManager = saveManager;
    this.audio = audio;
    this.callbacks = callbacks;

    this.root = document.getElementById('title-screen')!;
    this.continueBtn = document.getElementById('title-continue-btn') as HTMLButtonElement;
    this.continueLabelEl = document.getElementById('title-continue-label')!;
    this.continueMetaEl = document.getElementById('title-continue-meta')!;
    this.slotsToggleBtn = document.getElementById('title-slots-btn') as HTMLButtonElement;
    this.settingsBtn = document.getElementById('title-settings-btn') as HTMLButtonElement;
    this.slotsDialog = document.getElementById('save-slots-modal') as HTMLDialogElement;
    this.slotsCloseBtn = document.getElementById('save-slots-close') as HTMLButtonElement;
    this.slotsListEl = document.getElementById('save-slots-list')!;

    this.bindEvents();
    this.refreshSummary();
  }

  public isActive(): boolean {
    return this.active;
  }

  public isSlotsDialogOpen(): boolean {
    return this.slotsDialog.open;
  }

  public closeSlotsDialog(): void {
    if (this.slotsDialog.open) {
      this.slotsDialog.close();
    }
  }

  public show(): void {
    this.active = true;
    this.pendingConfirm = null;
    this.refreshSummary();
    document.body.classList.add('is-title-screen');
    this.root.hidden = false;
    // Allow CSS fade-in on next frame
    requestAnimationFrame(() => {
      if (this.active) this.root.classList.add('is-visible');
    });
  }

  public hide(immediate = false): void {
    this.active = false;
    this.closeSlotsDialog();
    this.root.classList.remove('is-visible');
    document.body.classList.remove('is-title-screen');
    if (immediate) {
      this.root.hidden = true;
    } else {
      window.setTimeout(() => {
        if (!this.active) this.root.hidden = true;
      }, 420);
    }
  }

  public refreshSummary(): void {
    const summaries = this.saveManager.getSlotSummaries();
    const activeId = this.saveManager.getActiveSlotId();
    const activeSlot = summaries.find((s) => s.slotId === activeId) ?? summaries[0];

    if (activeSlot && activeSlot.exists) {
      this.continueLabelEl.textContent = 'Continue Journey';
      this.continueMetaEl.textContent =
        `Slot ${activeSlot.slotId} · ${activeSlot.actLabel} · ✦ ${activeSlot.shardsCollected}/${activeSlot.shardsTotal}`;
      this.continueMetaEl.hidden = false;
    } else {
      const anyExisting = summaries.find((s) => s.exists);
      if (anyExisting) {
        this.continueLabelEl.textContent = 'Continue Journey';
        this.continueMetaEl.textContent =
          `Slot ${anyExisting.slotId} · ${anyExisting.actLabel} · ✦ ${anyExisting.shardsCollected}/${anyExisting.shardsTotal}`;
        this.continueMetaEl.hidden = false;
      } else {
        this.continueLabelEl.textContent = 'Begin Journey';
        this.continueMetaEl.textContent = 'Slot 1 · New Adventure';
        this.continueMetaEl.hidden = false;
      }
    }

    if (this.slotsDialog.open) {
      this.renderSlots(summaries);
    }
  }

  private bindEvents(): void {
    this.continueBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.ensureUnlocked();
      this.audio.playDialogueBlip(true);
      nativeBridge.hapticLight();

      const summaries = this.saveManager.getSlotSummaries();
      const activeId = this.saveManager.getActiveSlotId();
      const activeSummary = summaries.find((s) => s.slotId === activeId);

      if (activeSummary && activeSummary.exists) {
        const reloaded = this.saveManager.loadSlot(activeId);
        if (!reloaded) this.callbacks.onPlayActiveSlot();
      } else {
        const existing = summaries.find((s) => s.exists);
        if (existing) {
          const reloaded = this.saveManager.loadSlot(existing.slotId);
          if (!reloaded) this.callbacks.onPlayActiveSlot();
        } else {
          this.saveManager.ensureActiveSlotCreated();
          this.callbacks.onPlayActiveSlot();
        }
      }
    });

    this.slotsToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.ensureUnlocked();
      this.audio.playDialogueBlip(false);
      nativeBridge.hapticLight();
      this.pendingConfirm = null;
      this.renderSlots(this.saveManager.getSlotSummaries());
      if (!this.slotsDialog.open) {
        this.slotsDialog.showModal();
      }
    });

    this.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.ensureUnlocked();
      nativeBridge.hapticLight();
      this.callbacks.onOpenSettings();
    });

    this.slotsCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.playDialogueBlip(false);
      this.closeSlotsDialog();
    });

    this.slotsDialog.addEventListener('close', () => {
      this.pendingConfirm = null;
      this.slotsDialog.returnValue = '';
    });

    // Safari / fallback light-dismiss for closedby="any"
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent): boolean => {
        const r = this.slotsDialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      this.slotsDialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      this.slotsDialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.slotsDialog.close();
        }
        pressedOutside = false;
      });
    }
  }

  private renderSlots(summaries: SaveSlotSummary[]): void {
    this.slotsListEl.innerHTML = '';

    for (const slot of summaries) {
      const card = document.createElement('article');
      card.className = `save-slot-card${slot.exists ? ' is-occupied' : ' is-empty'}${slot.isActive && slot.exists ? ' is-active-slot' : ''}`;

      const header = document.createElement('div');
      header.className = 'save-slot-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'save-slot-title-wrap';

      const title = document.createElement('span');
      title.className = 'save-slot-name';
      title.textContent = `Slot ${slot.slotId}`;
      titleWrap.appendChild(title);

      if (slot.isActive && slot.exists) {
        const badge = document.createElement('span');
        badge.className = 'save-slot-active-badge';
        badge.textContent = 'Active';
        titleWrap.appendChild(badge);
      }

      const act = document.createElement('span');
      act.className = 'save-slot-act';
      act.textContent = slot.actLabel;

      header.append(titleWrap, act);
      card.appendChild(header);

      if (slot.exists) {
        const stats = document.createElement('div');
        stats.className = 'save-slot-stats';
        stats.innerHTML =
          `<span><i class="slot-stat-icon slot-stat-shard" aria-hidden="true">✦</i> ${slot.shardsCollected}/${slot.shardsTotal}</span>` +
          `<span><i class="slot-stat-icon slot-stat-heart" aria-hidden="true">♥</i> ${slot.hearts}</span>` +
          `<span><i class="slot-stat-icon slot-stat-time" aria-hidden="true">⏱</i> ${slot.playtimeLabel}</span>`;
        card.appendChild(stats);
      } else {
        const emptyHint = document.createElement('div');
        emptyHint.className = 'save-slot-empty-hint';
        emptyHint.textContent = 'Uncharted Journey · Ready to begin';
        card.appendChild(emptyHint);
      }

      const actions = document.createElement('div');
      actions.className = 'save-slot-actions';

      const confirmingThis =
        this.pendingConfirm !== null && this.pendingConfirm.slotId === slot.slotId;

      if (confirmingThis && this.pendingConfirm) {
        const actionType = this.pendingConfirm.action;
        const msg = document.createElement('span');
        msg.className = 'save-slot-confirm-msg';
        msg.textContent =
          actionType === 'delete'
            ? `Delete Slot ${slot.slotId}?`
            : `Overwrite Slot ${slot.slotId}?`;

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'slot-btn slot-btn--ghost';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
          this.audio.playDialogueBlip(false);
          this.pendingConfirm = null;
          this.renderSlots(this.saveManager.getSlotSummaries());
        });

        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'slot-btn slot-btn--danger';
        confirmBtn.textContent = actionType === 'delete' ? 'Delete' : 'Overwrite';
        confirmBtn.addEventListener('click', () => {
          this.audio.ensureUnlocked();
          nativeBridge.hapticLight();
          if (actionType === 'delete') {
            this.audio.playDialogueBlip(false);
            this.saveManager.deleteSlot(slot.slotId);
            this.pendingConfirm = null;
            this.refreshSummary();
          } else {
            this.audio.playDialogueBlip(true);
            this.pendingConfirm = null;
            const reloaded = this.saveManager.startNewSlot(slot.slotId);
            if (!reloaded) {
              this.closeSlotsDialog();
              this.callbacks.onPlayActiveSlot();
            }
          }
        });

        actions.append(msg, cancelBtn, confirmBtn);
      } else if (slot.exists) {
        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'slot-btn slot-btn--primary';
        loadBtn.textContent = 'Load';
        loadBtn.setAttribute('aria-label', `Load Slot ${slot.slotId}`);
        loadBtn.addEventListener('click', () => {
          this.audio.ensureUnlocked();
          this.audio.playDialogueBlip(true);
          nativeBridge.hapticLight();
          const reloaded = this.saveManager.loadSlot(slot.slotId);
          if (!reloaded) {
            this.closeSlotsDialog();
            this.callbacks.onPlayActiveSlot();
          }
        });

        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.className = 'slot-btn';
        newBtn.textContent = 'New';
        newBtn.setAttribute('aria-label', `Start New Journey in Slot ${slot.slotId}`);
        newBtn.addEventListener('click', () => {
          this.audio.playDialogueBlip(false);
          this.pendingConfirm = { slotId: slot.slotId, action: 'overwrite' };
          this.renderSlots(this.saveManager.getSlotSummaries());
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'slot-btn slot-btn--danger';
        delBtn.textContent = 'Delete';
        delBtn.setAttribute('aria-label', `Delete Slot ${slot.slotId}`);
        delBtn.addEventListener('click', () => {
          this.audio.playDialogueBlip(false);
          this.pendingConfirm = { slotId: slot.slotId, action: 'delete' };
          this.renderSlots(this.saveManager.getSlotSummaries());
        });

        actions.append(loadBtn, newBtn, delBtn);
      } else {
        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.className = 'slot-btn slot-btn--primary';
        newBtn.textContent = 'New Journey';
        newBtn.setAttribute('aria-label', `Start New Journey in Slot ${slot.slotId}`);
        newBtn.addEventListener('click', () => {
          this.audio.ensureUnlocked();
          this.audio.playDialogueBlip(true);
          nativeBridge.hapticLight();
          const reloaded = this.saveManager.startNewSlot(slot.slotId);
          if (!reloaded) {
            this.closeSlotsDialog();
            this.callbacks.onPlayActiveSlot();
          }
        });

        actions.append(newBtn);
      }

      card.appendChild(actions);
      this.slotsListEl.appendChild(card);
    }
  }
}

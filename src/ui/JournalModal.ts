import { StoryManager, type TrackTargetId } from '../world/StoryManager';
import { UpgradeManager } from '../world/UpgradeManager';
import { AudioManager } from '../audio/AudioManager';
import { type GlideTrialSummary } from '../world/GlideTrials';
import { type ParkourTrialSummary } from '../world/ParkourTrials';
import { type WeaponId } from '../player/CharacterMesh';
import { type RelicId } from '../shrines/ShrineTypes';

export interface JournalRelicItem {
  id: RelicId;
  name: string;
  shrine: string;
  effect: string;
  claimed: boolean;
}

export interface JournalSnapshot {
  essence: number;
  shardsCollected: number;
  shardsTotal: number;
  chestsOpened: number;
  chestsTotal: number;
  shrinesCleared: number;
  shrinesTotal: number;
  relics: JournalRelicItem[];
  maxHearts: number;
  sideQuests: {
    elowen: 'available' | 'active' | 'completed';
    rowan: 'available' | 'active' | 'completed';
    sol: 'available' | 'active' | 'completed';
    bestGlideSeconds: number;
    litBraziers: number;
  };
  glideTrials: GlideTrialSummary[];
  parkourTrials: ParkourTrialSummary[];
  activeWeapon: WeaponId;
}

/**
 * Tabbed Journal / Inventory modal (`🎒`) built on native `<dialog>` with `closedby="any"`
 * light-dismiss (plus Safari fallback), WCAG-compliant ARIA tabs with border underline indicator,
 * keyboard arrow navigation, and zero CSS backdrop-filter over WebGL.
 */
export class JournalModal {
  private readonly dialog: HTMLDialogElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly tabBtns: HTMLButtonElement[];
  private readonly tabPanels: HTMLElement[];
  private readonly questsContainer: HTMLElement;
  private readonly inventoryContainer: HTMLElement;

  private readonly story: StoryManager;
  private readonly upgrades: UpgradeManager;
  private readonly audio: AudioManager;
  private readonly getSnapshot: () => JournalSnapshot;

  constructor(
    story: StoryManager,
    upgrades: UpgradeManager,
    audio: AudioManager,
    getSnapshot: () => JournalSnapshot
  ) {
    this.story = story;
    this.upgrades = upgrades;
    this.audio = audio;
    this.getSnapshot = getSnapshot;

    this.dialog = document.getElementById('journal-modal') as HTMLDialogElement;
    this.toggleBtn = document.getElementById('journal-toggle') as HTMLButtonElement;
    this.closeBtn = document.getElementById('journal-close') as HTMLButtonElement;
    this.tabBtns = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    this.tabPanels = Array.from(this.dialog.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
    this.questsContainer = document.getElementById('journal-quests-content')!;
    this.inventoryContainer = document.getElementById('journal-inventory-content')!;

    this.bindEvents();
  }

  public isOpen(): boolean {
    return this.dialog.open;
  }

  public open(initialTab?: 'quests' | 'inventory'): void {
    if (initialTab) this.selectTab(initialTab);
    if (!this.dialog.open) {
      this.audio.ensureUnlocked();
      this.audio.playDialogueBlip(false);
      this.render();
      this.dialog.showModal();
    } else {
      this.render();
    }
  }

  public close(): void {
    if (!this.dialog.open) return;
    this.dialog.close();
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
      this.dialog.returnValue = '';
    });

    // Light-dismiss fallback for browsers without native `closedby="any"` (Safari)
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

    // Tab selection (click + Left/Right keyboard navigation)
    for (let i = 0; i < this.tabBtns.length; i++) {
      const btn = this.tabBtns[i];
      btn.addEventListener('click', () => {
        const nextTab = (btn.dataset.tab as 'quests' | 'inventory') ?? 'quests';
        this.audio.playDialogueBlip(false);
        this.selectTab(nextTab);
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx = (i + dir + this.tabBtns.length) % this.tabBtns.length;
        const nextBtn = this.tabBtns[nextIdx];
        const nextTab = (nextBtn.dataset.tab as 'quests' | 'inventory') ?? 'quests';
        this.selectTab(nextTab);
        nextBtn.focus();
      });
    }

    // 1-tap Track on Compass toggle inside Quests tab
    this.questsContainer.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-track]');
      if (!btn) return;
      const target = btn.dataset.track as TrackTargetId;
      const next: TrackTargetId = this.story.state.trackedTarget === target ? 'none' : target;
      this.story.setTrackedTarget(next);
      this.audio.playDialogueBlip(true);
      this.renderQuests(this.getSnapshot());
    });

    // Keyboard shortcut 'I' to open/close Journal
    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.code !== 'KeyI') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (this.dialog.open) this.close();
      else this.open();
    });
  }

  private selectTab(tab: 'quests' | 'inventory'): void {
    for (let i = 0; i < this.tabBtns.length; i++) {
      const btn = this.tabBtns[i];
      const selected = btn.dataset.tab === tab;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
      btn.toggleAttribute('focusgroupstart', selected);
    }
    for (let i = 0; i < this.tabPanels.length; i++) {
      const panel = this.tabPanels[i];
      const active = panel.dataset.panel === tab;
      panel.hidden = !active;
      if (active) panel.setAttribute('tabindex', '0');
      else panel.removeAttribute('tabindex');
    }
  }

  public render(): void {
    const snap = this.getSnapshot();
    this.renderQuests(snap);
    this.renderInventory(snap);
  }

  private renderQuests(snap: JournalSnapshot): void {
    const meta = this.story.getCurrentActMeta();
    const tracked = this.story.state.trackedTarget;
    const frag = document.createDocumentFragment();

    // 1. Main Story Campaign Card
    const mainCard = document.createElement('div');
    const storyDone = meta.actNum === 4 && this.story.state.bossDefeated;
    mainCard.className = `journal-card journal-card--story${storyDone ? ' is-complete' : ''}`;

    const head = document.createElement('div');
    head.className = 'journal-card-head';

    const titleCol = document.createElement('div');
    const badge = document.createElement('span');
    badge.className = 'journal-badge journal-badge--main';
    badge.textContent = storyDone
      ? 'MAIN STORY · COMPLETE'
      : meta.actNum === 4
        ? 'FINAL ACT · WATCHTOWER SUMMIT'
        : `MAIN STORY · ${meta.region.toUpperCase()}`;

    const title = document.createElement('div');
    title.className = 'journal-card-title';
    title.textContent = meta.title;
    titleCol.append(badge, title);

    const trackBtn = document.createElement('button');
    trackBtn.type = 'button';
    trackBtn.dataset.track = 'story';
    trackBtn.className = `track-btn${tracked === 'story' ? ' is-tracked' : ''}`;
    trackBtn.setAttribute('aria-pressed', String(tracked === 'story'));
    trackBtn.textContent = tracked === 'story' ? '🧭 Tracking' : 'Track';

    head.append(titleCol, trackBtn);

    const list = document.createElement('ul');
    list.className = 'journal-objectives';
    for (let i = 0; i < meta.objectives.length; i++) {
      const obj = meta.objectives[i];
      const li = document.createElement('li');
      li.className = obj.done ? 'is-done' : '';
      li.textContent = `${obj.done ? '✓' : '○'} ${obj.label}`;
      list.appendChild(li);
    }

    const reward = document.createElement('div');
    reward.className = 'journal-reward';
    reward.textContent = `Reward: ${meta.rewardText}`;

    mainCard.append(head, list, reward);
    frag.appendChild(mainCard);

    // 2. Side Quests Section
    const sideHeading = document.createElement('div');
    sideHeading.className = 'journal-section-label';
    sideHeading.textContent = 'Side Quests';
    frag.appendChild(sideHeading);

    const sideItems: Array<{
      trackId: TrackTargetId;
      title: string;
      status: 'available' | 'active' | 'completed';
      objective: string;
      reward: string;
    }> = [
      {
        trackId: 'side_elowen',
        title: 'Warden Elowen — Shards of the Gale',
        status: snap.sideQuests.elowen,
        objective:
          snap.sideQuests.elowen === 'completed'
            ? 'Completed · Golden Wing-Trail unlocked'
            : snap.sideQuests.elowen === 'available'
              ? 'Speak with Warden Elowen at Watchtower Base Camp'
              : `Collect 6 Wind Shards (${Math.min(snap.shardsCollected, 6)} / 6)`,
        reward: 'Golden Wing-Trail',
      },
      {
        trackId: 'side_rowan',
        title: 'Scout Rowan — Soaring Trial',
        status: snap.sideQuests.rowan,
        objective:
          snap.sideQuests.rowan === 'completed'
            ? 'Completed · +15% Glide Speed unlocked'
            : snap.sideQuests.rowan === 'available'
              ? 'Speak with Scout Rowan at Coastal Overlook Camp'
              : `Glide continuously for 5.0s (Best: ${Math.min(snap.sideQuests.bestGlideSeconds, 5).toFixed(1)}s)`,
        reward: '+15% Glide Speed',
      },
      {
        trackId: 'side_sol',
        title: 'Archivist Sol — Solar Crown',
        status: snap.sideQuests.sol,
        objective:
          snap.sideQuests.sol === 'completed'
            ? 'Completed · Solar Flare Trail unlocked'
            : snap.sideQuests.sol === 'available'
              ? 'Speak with Archivist Sol at Sunstone Ruins Camp'
              : `Ignite all 3 Sunstone Braziers (${snap.sideQuests.litBraziers} / 3)`,
        reward: 'Solar Flare Trail',
      },
    ];

    for (let i = 0; i < sideItems.length; i++) {
      const item = sideItems[i];
      const card = document.createElement('div');
      card.className = `journal-card${item.status === 'completed' ? ' is-complete' : ''}`;

      const row = document.createElement('div');
      row.className = 'journal-card-head';

      const info = document.createElement('div');
      const st = document.createElement('span');
      st.className = `journal-badge journal-badge--${item.status}`;
      st.textContent =
        item.status === 'completed' ? 'COMPLETED' : item.status === 'active' ? 'ACTIVE' : 'AVAILABLE';

      const tEl = document.createElement('div');
      tEl.className = 'journal-card-title journal-card-title--sm';
      tEl.textContent = item.title;
      info.append(st, tEl);

      if (item.status !== 'completed') {
        const tb = document.createElement('button');
        tb.type = 'button';
        tb.dataset.track = item.trackId;
        tb.className = `track-btn${tracked === item.trackId ? ' is-tracked' : ''}`;
        tb.setAttribute('aria-pressed', String(tracked === item.trackId));
        tb.textContent = tracked === item.trackId ? '🧭 Tracking' : 'Track';
        row.append(info, tb);
      } else {
        row.append(info);
      }

      const desc = document.createElement('div');
      desc.className = 'journal-card-desc';
      desc.textContent = item.objective;

      card.append(row, desc);
      frag.appendChild(card);
    }

    // 3. Aerial Sky-Ring Glide Trials Section
    const trialsHeading = document.createElement('div');
    trialsHeading.className = 'journal-section-label';
    trialsHeading.textContent = 'Aerial Sky-Ring Glide Trials';
    frag.appendChild(trialsHeading);

    const trialTrackMap: Record<string, TrackTargetId> = {
      watchtower_plunge: 'trial_watchtower',
      canyon_run: 'trial_canyon',
      frostpeak_descent: 'trial_frostpeak',
    };

    for (let i = 0; i < snap.glideTrials.length; i++) {
      const tr = snap.glideTrials[i];
      const trackId = trialTrackMap[tr.id] ?? 'none';
      const card = document.createElement('div');
      card.className = `journal-card${tr.medal === 'gold' ? ' is-complete' : ''}`;

      const row = document.createElement('div');
      row.className = 'journal-card-head';

      const info = document.createElement('div');
      const medalBadge = document.createElement('span');
      medalBadge.className = `journal-badge journal-badge--medal-${tr.medal}`;
      medalBadge.textContent =
        tr.medal === 'gold'
          ? '🥇 GOLD'
          : tr.medal === 'silver'
            ? '🥈 SILVER'
            : tr.medal === 'bronze'
              ? '🥉 BRONZE'
              : 'UNCLAIMED';

      const tEl = document.createElement('div');
      tEl.className = 'journal-card-title journal-card-title--sm';
      tEl.textContent = tr.name;
      info.append(medalBadge, tEl);

      const tb = document.createElement('button');
      tb.type = 'button';
      tb.dataset.track = trackId;
      tb.className = `track-btn${tracked === trackId ? ' is-tracked' : ''}`;
      tb.setAttribute('aria-pressed', String(tracked === trackId));
      tb.textContent = tracked === trackId ? '🧭 Tracking' : 'Track';
      row.append(info, tb);

      const desc = document.createElement('div');
      desc.className = 'journal-card-desc';
      const bestStr = tr.bestTime !== null ? `Best: ${tr.bestTime.toFixed(1)}s` : 'Not cleared yet';
      desc.textContent = `${tr.route} · ${bestStr} (Gold ≤ ${tr.goldTime.toFixed(0)}s)`;

      card.append(row, desc);
      frag.appendChild(card);
    }

    // 4. Timed Grapple-Parkour Trials Section
    const parkourHeading = document.createElement('div');
    parkourHeading.className = 'journal-section-label';
    parkourHeading.textContent = 'Grapple-Parkour Trials';
    frag.appendChild(parkourHeading);

    const parkourTrackMap: Record<string, TrackTargetId> = {
      watchtower_cliff_run: 'parkour_watchtower',
      sunstone_slingshot: 'parkour_canyon',
      skybound_ascent: 'parkour_skybound',
    };

    for (let i = 0; i < snap.parkourTrials.length; i++) {
      const pk = snap.parkourTrials[i];
      const trackId = parkourTrackMap[pk.id] ?? 'none';
      const card = document.createElement('div');
      card.className = `journal-card${pk.medal === 'gold' ? ' is-complete' : ''}`;

      const row = document.createElement('div');
      row.className = 'journal-card-head';

      const info = document.createElement('div');
      const medalBadge = document.createElement('span');
      medalBadge.className = `journal-badge journal-badge--medal-${pk.medal}`;
      medalBadge.textContent =
        pk.medal === 'gold'
          ? '🥇 GOLD'
          : pk.medal === 'silver'
            ? '🥈 SILVER'
            : pk.medal === 'bronze'
              ? '🥉 BRONZE'
              : 'UNCLAIMED';

      const tEl = document.createElement('div');
      tEl.className = 'journal-card-title journal-card-title--sm';
      tEl.textContent = pk.name;
      info.append(medalBadge, tEl);

      const tb = document.createElement('button');
      tb.type = 'button';
      tb.dataset.track = trackId;
      tb.className = `track-btn${tracked === trackId ? ' is-tracked' : ''}`;
      tb.setAttribute('aria-pressed', String(tracked === trackId));
      tb.textContent = tracked === trackId ? '🧭 Tracking' : 'Track';
      row.append(info, tb);

      const desc = document.createElement('div');
      desc.className = 'journal-card-desc';
      const bestStr = pk.bestTime !== null ? `Best: ${pk.bestTime.toFixed(1)}s` : 'Not cleared yet';
      desc.textContent = `${pk.route} · ${bestStr} (Gold ≤ ${pk.goldTime.toFixed(0)}s)`;

      card.append(row, desc);
      frag.appendChild(card);
    }

    this.questsContainer.replaceChildren(frag);
  }

  private renderInventory(snap: JournalSnapshot): void {
    const frag = document.createDocumentFragment();

    // 1. Key Counters Grid
    const statsGrid = document.createElement('div');
    statsGrid.className = 'inv-stats-grid';

    const makeStat = (icon: string, label: string, val: string, accent: string): HTMLElement => {
      const box = document.createElement('div');
      box.className = 'inv-stat-box';
      const ic = document.createElement('span');
      ic.className = `inv-stat-icon inv-stat-icon--${accent}`;
      ic.textContent = icon;
      const v = document.createElement('div');
      v.className = 'inv-stat-val';
      v.textContent = val;
      const l = document.createElement('div');
      l.className = 'inv-stat-label';
      l.textContent = label;
      box.append(ic, v, l);
      return box;
    };

    statsGrid.append(
      makeStat('◆', 'Aether Essence', String(snap.essence), 'essence'),
      makeStat('✦', 'Wind Shards', `${snap.shardsCollected} / ${snap.shardsTotal}`, 'shard'),
      makeStat('🧰', 'Chests Opened', `${snap.chestsOpened} / ${snap.chestsTotal}`, 'chest'),
      makeStat('◈', 'Shrines', `${snap.shrinesCleared} / ${snap.shrinesTotal}`, 'shard')
    );
    frag.appendChild(statsGrid);

    // 2. Story Relics & Ancient Shrine Relics
    const relicLabel = document.createElement('div');
    relicLabel.className = 'journal-section-label';
    relicLabel.textContent = 'Story Relics & Trophies';
    frag.appendChild(relicLabel);

    const relicGrid = document.createElement('div');
    relicGrid.className = 'inv-relics-grid';

    const makeRelic = (
      icon: string,
      name: string,
      region: string,
      claimed: boolean,
      effect?: string
    ): HTMLElement => {
      const card = document.createElement('div');
      card.className = `inv-relic-card${claimed ? ' is-claimed' : ''}`;
      const rIcon = document.createElement('div');
      rIcon.className = 'inv-relic-icon';
      rIcon.textContent = icon;
      const rName = document.createElement('div');
      rName.className = 'inv-relic-name';
      rName.textContent = name;
      const rStatus = document.createElement('div');
      rStatus.className = 'inv-relic-status';
      rStatus.textContent = claimed ? `Claimed · ${region}` : `Sealed · ${region}`;
      card.append(rIcon, rName, rStatus);
      if (effect) {
        const rEff = document.createElement('div');
        rEff.className = 'inv-relic-effect';
        rEff.textContent = effect;
        card.appendChild(rEff);
      }
      return card;
    };

    relicGrid.append(
      makeRelic('☀', 'Sun Relic', 'Sunstone Canyon', this.story.state.sunRelic),
      makeRelic('❄', 'Frost Relic', 'Frostpeak Summit', this.story.state.frostRelic)
    );
    frag.appendChild(relicGrid);

    const shrineRelicLabel = document.createElement('div');
    shrineRelicLabel.className = 'journal-section-label';
    shrineRelicLabel.textContent = `Ancient Shrine Relics (${snap.shrinesCleared} / ${snap.shrinesTotal})`;
    frag.appendChild(shrineRelicLabel);

    const shrineRelicGrid = document.createElement('div');
    shrineRelicGrid.className = 'inv-relics-grid';
    for (const rel of snap.relics) {
      const icon = rel.id === 'gale_crest' ? '🌀' : rel.id === 'solar_prism' ? '☀' : '❄';
      shrineRelicGrid.appendChild(
        makeRelic(icon, rel.name, rel.shrine.replace('Shrine of ', ''), rel.claimed, rel.effect)
      );
    }
    frag.appendChild(shrineRelicGrid);

    // 3. Current Weapon & Glider Gear Tiers
    const gearLabel = document.createElement('div');
    gearLabel.className = 'journal-section-label';
    gearLabel.textContent = 'Elemental Arsenal & Forged Gear';
    frag.appendChild(gearLabel);

    const gearList = document.createElement('div');
    gearList.className = 'inv-gear-list';

    const hasGale = snap.relics.some((r) => r.id === 'gale_crest' && r.claimed);
    const hasSolar = snap.relics.some((r) => r.id === 'solar_prism' && r.claimed);
    const hasAegis = snap.relics.some((r) => r.id === 'aegis_of_frost' && r.claimed);

    const wingDisplay = this.story.state.stormCrownUnlocked
      ? `👑 Storm-Crown Glider (+${this.upgrades.getTier('gliderWings') * 20}% Speed)`
      : `${this.upgrades.getWingTierName()} (+${this.upgrades.getTier('gliderWings') * 20}% Speed)`;
    const dmgPct = Math.round(this.upgrades.getMeleeDamageMultiplier() * 100);
    const bowDmgPct = Math.round(this.upgrades.getMeleeDamageMultiplier() * (hasSolar ? 1.3 : 1.0) * 100);
    const activeMark = (id: WeaponId): string => (snap.activeWeapon === id ? ' · Equipped' : '');

    const gearRows: Array<[string, string]> = [
      [
        '⚔ Wind Blade',
        `${this.upgrades.getBladeTierName()} (${dmgPct}% DMG${hasAegis ? ' · Frost-Chill 3s' : ''})${activeMark('blade')}`,
      ],
      [
        '🏹 Sun Bow',
        `Solar Arrows (${bowDmgPct}% DMG${hasSolar ? ' · +35% Charge' : ''})${activeMark('bow')}`,
      ],
      ['❄ Frost Staff', `3.5s Freeze Wave -> Shatter (${dmgPct}% DMG)${activeMark('staff')}`],
      ['🪽 Glider & Cloak', `${wingDisplay}${hasGale ? ' · +20% Double-Jump' : ''}`],
      ['🪝 Wind-Hook', `34m Grapple Tether${hasGale ? ' · Gale Crest Boost' : ' · Kinetic Launch'}`],
      ['🛹 Mount', 'Wind-Hoverboard · 360° Spins & Bridge Grind'],
      [
        '🦉 Companion',
        this.upgrades.isSpiritOwlUnlocked()
          ? 'Spirit Owl · Treasure Sense & Combat Assist'
          : 'Locked · Elowen’s Forge (80 ◆)',
      ],
      ['♥ Vitality', `${snap.maxHearts} / ${hasAegis ? 9 : 8} Max Hearts`],
      ['🌀 Gale Mastery', `${Math.round(this.upgrades.getGustDamageMultiplier() * 100)}% DMG · ${this.upgrades.getGustCooldown().toFixed(1)}s CD`],
      ['⚡ Endurance', `${Math.round((1 + this.upgrades.getTier('endurance') * 0.25) * 100)}% Stamina Pool`],
    ];

    for (let i = 0; i < gearRows.length; i++) {
      const row = document.createElement('div');
      row.className = 'inv-gear-row';
      const k = document.createElement('span');
      k.className = 'inv-gear-key';
      k.textContent = gearRows[i][0];
      const v = document.createElement('span');
      v.className = 'inv-gear-val';
      v.textContent = gearRows[i][1];
      row.append(k, v);
      gearList.appendChild(row);
    }

    frag.appendChild(gearList);
    this.inventoryContainer.replaceChildren(frag);
  }
}

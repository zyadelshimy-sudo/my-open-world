export type UpgradeStatId = 'vitality' | 'windBlade' | 'galeMastery' | 'endurance' | 'gliderWings';

export interface UpgradeSaveState {
  vitality: number; // 0..3 -> 5..8 Max Hearts
  windBlade: number; // 0..3 -> +35% melee damage & wider cyan-gold slash arc per tier
  galeMastery: number; // 0..3 -> +40% Gust Blast damage & 4.0s -> 2.2s cooldown
  endurance: number; // 0..3 -> +25% max stamina & faster recovery
  gliderWings: number; // 0..3 -> +20% glide speed, gentler descent, Emerald/Solar Gold/Storm Violet
  spiritOwl: boolean; // Unlockable Spirit Owl companion (80 Aether Essence)
}

export interface UpgradeStatDefinition {
  id: UpgradeStatId;
  name: string;
  icon: string;
  costs: readonly [number, number, number];
  getSummary: (tier: number) => string;
  getNextBenefit: (nextTier: number) => string;
}

const UPGRADE_STORAGE_KEY = 'windcrest_upgrades_v1';
export const MAX_UPGRADE_TIER = 3;
export const SPIRIT_OWL_COST = 80;

const GUST_COOLDOWNS = [4.0, 3.4, 2.8, 2.2] as const;
const GLIDE_FALL_CAPS = [-2.6, -2.2, -1.85, -1.55] as const;
const STAMINA_REGEN_RATES = [0.42, 0.54, 0.66, 0.80] as const;
const STAMINA_REGEN_DELAYS = [0.35, 0.28, 0.22, 0.16] as const;

export const WING_TIER_NAMES = ['Classic Parchment', 'Emerald Gale', 'Solar Gold', 'Storm Violet'] as const;
export const BLADE_TIER_NAMES = ['Wind Blade I', 'Wind Blade II', 'Sun-Forged Blade III', 'Tempest Blade IV'] as const;

export const UPGRADE_DEFINITIONS: readonly UpgradeStatDefinition[] = [
  {
    id: 'vitality',
    name: 'Vitality',
    icon: '♥',
    costs: [45, 90, 150],
    getSummary: (t) => `${5 + t} Max Hearts`,
    getNextBenefit: (n) => `+1 Max Heart (${5 + n} Hearts)`,
  },
  {
    id: 'windBlade',
    name: 'Wind Blade',
    icon: '⚔',
    costs: [50, 95, 160],
    getSummary: (t) => `${Math.round((1 + t * 0.35) * 100)}% Melee · Tier ${t + 1}`,
    getNextBenefit: (n) => `+35% Melee DMG & Wider Cyan-Gold Arc (${Math.round((1 + n * 0.35) * 100)}%)`,
  },
  {
    id: 'galeMastery',
    name: 'Gale Mastery',
    icon: '🌀',
    costs: [45, 90, 150],
    getSummary: (t) => `${Math.round((1 + t * 0.4) * 100)}% Gust · ${GUST_COOLDOWNS[t].toFixed(1)}s CD`,
    getNextBenefit: (n) => `+40% Gust DMG & ${GUST_COOLDOWNS[n].toFixed(1)}s Cooldown`,
  },
  {
    id: 'endurance',
    name: 'Endurance',
    icon: '⚡',
    costs: [40, 85, 140],
    getSummary: (t) => `${Math.round((1 + t * 0.25) * 100)}% Stamina · Fast Recovery`,
    getNextBenefit: (n) => `+25% Max Stamina (${Math.round((1 + n * 0.25) * 100)}%) & Faster Regen`,
  },
  {
    id: 'gliderWings',
    name: 'Glider Wings',
    icon: '🪽',
    costs: [45, 95, 155],
    getSummary: (t) => `${WING_TIER_NAMES[t]} · +${t * 20}% Speed`,
    getNextBenefit: (n) => `+20% Glide Speed, Gentler Descent & ${WING_TIER_NAMES[n]} Wings`,
  },
];

/**
 * Persistent RPG upgrade progression for Warden Elowen's Runic Forge.
 * Drives live gameplay stats across PlayerController, CharacterMesh, EnemyManager, SpiritOwl, and CombatHUD.
 */
export class UpgradeManager {
  public readonly state: UpgradeSaveState = {
    vitality: 0,
    windBlade: 0,
    galeMastery: 0,
    endurance: 0,
    gliderWings: 0,
    spiritOwl: false,
  };

  private listeners: Array<(state: UpgradeSaveState) => void> = [];

  constructor() {
    this.load();
  }

  public subscribe(cb: (state: UpgradeSaveState) => void): void {
    this.listeners.push(cb);
    cb(this.state);
  }

  public getTier(id: UpgradeStatId): number {
    return this.state[id];
  }

  public isSpiritOwlUnlocked(): boolean {
    return this.state.spiritOwl;
  }

  public purchaseSpiritOwl(spendEssence: (cost: number) => boolean): boolean {
    if (this.state.spiritOwl) return false;
    if (!spendEssence(SPIRIT_OWL_COST)) return false;
    this.state.spiritOwl = true;
    this.save();
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](this.state);
    }
    return true;
  }

  public getNextCost(id: UpgradeStatId): number | null {
    const tier = this.state[id];
    if (tier >= MAX_UPGRADE_TIER) return null;
    const def = UPGRADE_DEFINITIONS.find((d) => d.id === id);
    return def ? def.costs[tier] : null;
  }

  public purchase(id: UpgradeStatId, spendEssence: (cost: number) => boolean): boolean {
    const cost = this.getNextCost(id);
    if (cost === null) return false;
    if (!spendEssence(cost)) return false;

    this.state[id] = Math.min(MAX_UPGRADE_TIER, this.state[id] + 1);
    this.save();
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](this.state);
    }
    return true;
  }

  public getMaxHearts(): number {
    return 5 + this.state.vitality;
  }

  public getMeleeDamageMultiplier(): number {
    return 1 + this.state.windBlade * 0.35;
  }

  public getSlashScaleMultiplier(): number {
    return 1 + this.state.windBlade * 0.16;
  }

  public getGustDamageMultiplier(): number {
    return 1 + this.state.galeMastery * 0.40;
  }

  public getGustCooldown(): number {
    return GUST_COOLDOWNS[this.state.galeMastery];
  }

  public getStaminaDrainMultiplier(): number {
    // +25% max stamina per tier translates cleanly to 1 / (1 + 0.25 * tier) drain rate
    return 1 / (1 + this.state.endurance * 0.25);
  }

  public getStaminaRegenRate(): number {
    return STAMINA_REGEN_RATES[this.state.endurance];
  }

  public getStaminaRegenDelay(): number {
    return STAMINA_REGEN_DELAYS[this.state.endurance];
  }

  public getGliderSpeedMultiplier(): number {
    return 1 + this.state.gliderWings * 0.20;
  }

  public getGlideMaxFall(): number {
    return GLIDE_FALL_CAPS[this.state.gliderWings];
  }

  public getBladeTierName(): string {
    return BLADE_TIER_NAMES[this.state.windBlade];
  }

  public getWingTierName(): string {
    return WING_TIER_NAMES[this.state.gliderWings];
  }

  public getTotalUpgradesBought(): number {
    return (
      this.state.vitality +
      this.state.windBlade +
      this.state.galeMastery +
      this.state.endurance +
      this.state.gliderWings +
      (this.state.spiritOwl ? 1 : 0)
    );
  }

  public getMaxTotalUpgrades(): number {
    return UPGRADE_DEFINITIONS.length * MAX_UPGRADE_TIER + 1;
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(UPGRADE_STORAGE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as Partial<UpgradeSaveState>;
      const clampTier = (v: unknown): number =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(MAX_UPGRADE_TIER, Math.floor(v))) : 0;
      this.state.vitality = clampTier(p.vitality);
      this.state.windBlade = clampTier(p.windBlade);
      this.state.galeMastery = clampTier(p.galeMastery);
      this.state.endurance = clampTier(p.endurance);
      this.state.gliderWings = clampTier(p.gliderWings);
      this.state.spiritOwl = Boolean(p.spiritOwl);
    } catch {
      // Ignore storage errors
    }
  }

  private save(): void {
    try {
      localStorage.setItem(UPGRADE_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage errors
    }
  }
}

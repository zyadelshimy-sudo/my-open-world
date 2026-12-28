import './style.css';
import { Engine } from './core/Engine';
import { SaveManager } from './core/SaveManager';
import { createProceduralTextures } from './core/ProceduralTextures';
import { assetLoader, extractInstancedParts } from './core/AssetLoader';
import { ChunkManager } from './world/ChunkManager';
import { Watchtower } from './world/Watchtower';
import { AtmosphereEffects } from './world/AtmosphereEffects';
import { SkyWildlife } from './world/SkyWildlife';
import { WeatherSystem } from './world/WeatherSystem';
import { WindShards } from './world/WindShards';
import { WaterEffects } from './world/WaterEffects';
import { DayNightCycle } from './world/DayNightCycle';
import { CampNPCs } from './world/CampNPCs';
import { BiomeLandmarks } from './world/BiomeLandmarks';
import { LandmarkPuzzles } from './world/LandmarkPuzzles';
import { EnemyManager } from './world/EnemyManager';
import { TreasureChests } from './world/TreasureChests';
import { StoryManager } from './world/StoryManager';
import { UpgradeManager } from './world/UpgradeManager';
import { StormGuardianBoss } from './world/StormGuardianBoss';
import { GlideTrials } from './world/GlideTrials';
import { ParkourTrials } from './world/ParkourTrials';
import { GrappleSystem } from './world/GrappleSystem';
import { SunShafts } from './world/SunShafts';
import { SkyIslands } from './world/SkyIslands';
import { SpiritOwl } from './world/SpiritOwl';
import { ContactShadows } from './world/ContactShadows';
import { DistantHorizon } from './world/DistantHorizon';
import { PMREM_HEMI_SCALE } from './core/SkyIBL';
import { ATMOSPHERE_GRADE_UNIFORMS } from './shaders/atmosphereGrade';
import { type BiomeId, getBiomeAt, LANDMARK_X, LANDMARK_Z } from './world/TerrainNoise';
import { AudioManager } from './audio/AudioManager';
import { FROST_WAVE_COOLDOWN, PlayerController } from './player/PlayerController';
import { type GliderTrailStyle } from './player/CharacterMesh';
import { InputManager } from './controls/InputManager';
import { TouchControls } from './controls/TouchControls';
import { OrbitCamera } from './controls/OrbitCamera';
import { Compass } from './ui/Compass';
import { StatsBadge } from './ui/StatsBadge';
import { StaminaRing } from './ui/StaminaRing';
import { QuestSystem } from './ui/QuestSystem';
import { WorldMap } from './ui/WorldMap';
import { RegionBanner } from './ui/RegionBanner';
import { SettingsModal } from './ui/SettingsModal';
import { PauseMenu } from './ui/PauseMenu';
import { TitleScreen } from './ui/TitleScreen';
import { CombatHUD } from './ui/CombatHUD';
import { ForgeModal } from './ui/ForgeModal';
import { JournalModal } from './ui/JournalModal';
import { VictoryModal, type VictorySummaryStats } from './ui/VictoryModal';
import { nativeBridge } from './native/NativeBridge';
import * as THREE from 'three';

nativeBridge.init();

// Initialize 3-Slot SaveManager FIRST so any legacy localStorage progress auto-migrates into Slot 1
const saveManager = new SaveManager();

const COSMETICS_STORAGE_KEY = 'windcrest_cosmetics_v1';

interface CosmeticPrefs {
  trailStyle: GliderTrailStyle;
  frostWingEnabled: boolean;
  stormCrownEnabled: boolean;
}

function loadCosmeticPrefs(): CosmeticPrefs {
  try {
    const raw = localStorage.getItem(COSMETICS_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<CosmeticPrefs>;
      const trailStyle: GliderTrailStyle =
        p.trailStyle === 'solar' || p.trailStyle === 'golden' || p.trailStyle === 'wind'
          ? p.trailStyle
          : 'wind';
      return {
        trailStyle,
        frostWingEnabled: Boolean(p.frostWingEnabled),
        stormCrownEnabled: Boolean(p.stormCrownEnabled),
      };
    }
  } catch {
    // Ignore storage errors
  }
  return { trailStyle: 'wind', frostWingEnabled: false, stormCrownEnabled: false };
}

function saveCosmeticPrefs(prefs: CosmeticPrefs): void {
  try {
    localStorage.setItem(COSMETICS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
}

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const shardCounterEl = document.getElementById('shard-counter')!;
const shardCountTextEl = document.getElementById('shard-count-text')!;
const timeToggleBtn = document.getElementById('time-toggle') as HTMLButtonElement | null;
const questPillEl = document.getElementById('quest-pill');

// Prevent iOS Safari pinch/gesture zoom on the game surface
document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });

const textures = createProceduralTextures();
const engine = new Engine(canvas);
textures.setMaxAnisotropy(engine.renderer.capabilities.getMaxAnisotropy());
engine.setContextRestoredCallback(() => textures.restoreAfterContextLoss());
const contactShadows = new ContactShadows(engine.scene, textures.contactShadowMap);
const distantHorizon = new DistantHorizon(engine.scene, engine.fog.color);
distantHorizon.setVisible(engine.getQualityPreset() !== 'performance');
const chunkManager = new ChunkManager(engine.scene, textures);
const watchtower = new Watchtower(engine.scene, textures);
const atmosphere = new AtmosphereEffects(engine.scene, textures.pollenMap);
const skyWildlife = new SkyWildlife(engine.scene, engine.fog.color, engine.getBaseFogDensity());
const weather = new WeatherSystem();
const windShards = new WindShards(engine.scene, textures.pollenMap);
const waterEffects = new WaterEffects(engine.scene, textures.pollenMap);
const dayNight = new DayNightCycle(engine.scene);
const campNpcs = new CampNPCs(engine.scene, textures.pollenMap);
const biomeLandmarks = new BiomeLandmarks(engine.scene, textures);
const skyIslands = new SkyIslands(engine.scene, textures);
const sunShafts = new SunShafts(engine.scene);
const grappleSystem = new GrappleSystem(engine.scene);
const audio = new AudioManager();
const landmarkPuzzles = new LandmarkPuzzles(
  engine.scene,
  textures,
  biomeLandmarks.obeliskTopPos,
  audio
);
const enemyManager = new EnemyManager(engine.scene, textures.pollenMap, audio);
const treasureChests = new TreasureChests(engine.scene, textures.pollenMap, audio);
const stormBoss = new StormGuardianBoss(engine.scene, textures.pollenMap, audio);
const glideTrials = new GlideTrials(engine.scene, textures.pollenMap, audio);
const parkourTrials = new ParkourTrials(engine.scene, audio);
const spiritOwl = new SpiritOwl(engine.scene, textures.pollenMap);
const storyManager = new StoryManager();
const upgradeManager = new UpgradeManager();
const player = new PlayerController(engine.scene, textures.contactShadowMap);

// Keep trees/boulders clear of all camps, Runic Forge, ground Treasure Chests, Glide & Parkour Trial Gates/Walls
chunkManager.setExtraClearZones([
  ...campNpcs.getClearZones(),
  ...treasureChests.getClearZones(),
  ...glideTrials.getClearZones(),
  ...parkourTrials.getClearZones(),
]);

const input = new InputManager(canvas);
const touchControls = new TouchControls(input);
touchControls.syncWeaponState(player.activeWeapon, 0, FROST_WAVE_COOLDOWN, 0);
const orbitCamera = new OrbitCamera();

const compass = new Compass();
const statsBadge = new StatsBadge();
const staminaRing = new StaminaRing();
const regionBanner = new RegionBanner();
const questSystem = new QuestSystem(campNpcs, audio, storyManager);
const combatHud = new CombatHUD({
  onRestAndHeal: (fire, advanceTime) => {
    audio.ensureUnlocked();
    player.healFull();
    combatHud.syncHearts(player.health, player.maxHealth, 'heal');
    enemyManager.spawnHealBurst(player.position);
    audio.playCampfireRest();
    nativeBridge.hapticSuccess();
    campNpcs.discoverCampfire(fire.id);
    if (advanceTime) {
      dayNight.advancePhase();
      combatHud.showBannerToast('Rested by the Fire', `${fire.name} · Time Advanced`, false);
    } else {
      combatHud.showBannerToast('Hearts Restored', fire.name, false);
    }
  },
});

// Apply persisted RPG Forge upgrades immediately on boot & on every purchase
const applyForgeUpgrades = (healDelta = false): void => {
  player.applyForgeStats({
    maxHearts: upgradeManager.getMaxHearts(),
    gustCooldown: upgradeManager.getGustCooldown(),
    staminaDrainMultiplier: upgradeManager.getStaminaDrainMultiplier(),
    staminaRegenRate: upgradeManager.getStaminaRegenRate(),
    staminaRegenDelay: upgradeManager.getStaminaRegenDelay(),
    glideSpeedMultiplier: upgradeManager.getGliderSpeedMultiplier(),
    glideMaxFall: upgradeManager.getGlideMaxFall(),
    bladeTier: upgradeManager.getTier('windBlade'),
    wingTier: upgradeManager.getTier('gliderWings'),
    healDelta,
  });
  enemyManager.setDamageMultipliers(
    upgradeManager.getMeleeDamageMultiplier(),
    upgradeManager.getGustDamageMultiplier(),
    upgradeManager.getTier('windBlade')
  );
  spiritOwl.setUnlocked(upgradeManager.isSpiritOwlUnlocked());
  combatHud.syncHearts(player.health, player.maxHealth, healDelta ? 'heal' : 'none');
};

applyForgeUpgrades(false);
if (player.health < player.maxHealth) {
  player.health = player.maxHealth;
  combatHud.syncHearts(player.health, player.maxHealth, 'none');
}

const forgeModal = new ForgeModal(upgradeManager, audio, {
  getEssence: () => combatHud.getEssence(),
  spendEssence: (cost) => combatHud.spendEssence(cost),
  onUpgraded: (statId, newTier) => {
    applyForgeUpgrades(statId === 'vitality');
    enemyManager.spawnHealBurst(player.position);
    const labelMap = {
      vitality: `Vitality Tier ${newTier} · ${upgradeManager.getMaxHearts()} Hearts`,
      windBlade: `${upgradeManager.getBladeTierName()} Forged`,
      galeMastery: `Gale Mastery Tier ${newTier} · ${upgradeManager.getGustCooldown().toFixed(1)}s CD`,
      endurance: `Endurance Tier ${newTier} · +${newTier * 25}% Stamina`,
      gliderWings: `${upgradeManager.getWingTierName()} Wings Forged`,
    };
    combatHud.showBannerToast('Forge Upgrade Complete', labelMap[statId], false);
  },
  onSpiritOwlUnlocked: () => {
    spiritOwl.setUnlocked(true);
    enemyManager.spawnWindBurst(player.position, 22);
    combatHud.showBannerToast(
      'Spirit Owl Companion Awakened',
      'Treasure Sense (28m Chime) & Combat Assist (1.5s Stun) Active!',
      false
    );
    if (journalModal.isOpen()) journalModal.render();
  },
});

const journalModal = new JournalModal(storyManager, upgradeManager, audio, () => ({
  essence: combatHud.getEssence(),
  shardsCollected: windShards.getCollectedCount(),
  shardsTotal: windShards.total,
  chestsOpened: treasureChests.getOpenedCount(),
  chestsTotal: treasureChests.total,
  sideQuests: {
    elowen: questSystem.state.elowen,
    rowan: questSystem.state.rowan,
    sol: questSystem.state.sol,
    bestGlideSeconds: questSystem.getBestGlideSeconds(),
    litBraziers: landmarkPuzzles.getLitBrazierCount(),
  },
  glideTrials: glideTrials.getCourseSummaries(),
  parkourTrials: parkourTrials.getCourseSummaries(),
  activeWeapon: player.activeWeapon,
}));

let victoryCutsceneTimer = 0;
let pendingVictoryStats: VictorySummaryStats | null = null;
const victoryModal = new VictoryModal(audio, () => {
  orbitCamera.stopVictoryOrbit();
});

if (questPillEl) {
  questPillEl.addEventListener('click', (e) => {
    e.stopPropagation();
    journalModal.open('quests');
  });
}

// Wire 4-Act Storyline completion rewards & Watchtower Storm Citadel Seal
storyManager.setCallbacks({
  onActCompleted: (evt) => {
    combatHud.addEssence(evt.essenceReward);
    audio.playStoryFanfare();
    nativeBridge.hapticSuccess();
    combatHud.showBannerToast(evt.title, evt.subtitle, evt.isFrost);
    watchtower.setStormSealAwakened(storyManager.state.stormSealAwakened);
    if (journalModal.isOpen()) journalModal.render();
  },
  onStateChanged: (st) => {
    watchtower.setStormSealAwakened(st.stormSealAwakened);
    if (journalModal.isOpen()) journalModal.render();
  },
});

// Wire 15 Hidden Treasure Chests rewards
treasureChests.setOnChestOpened((chest, openedCount, total) => {
  combatHud.addEssence(chest.reward);
  combatHud.showBannerToast(
    `${chest.name}`,
    `+${chest.reward} Aether Essence · Chests ${openedCount} / ${total}`,
    chest.biome === 'frostpeak'
  );
  if (journalModal.isOpen()) journalModal.render();
});

const worldMap = new WorldMap(
  windShards,
  campNpcs,
  treasureChests,
  watchtower,
  audio,
  (b) => regionBanner.isDiscovered(b),
  (x, y, z) => {
    glideTrials.cancelTrial();
    parkourTrials.cancelTrial();
    if (stormBoss.isActive()) stormBoss.abortFight();
    chunkManager.prewarmAround(x, z);
    player.teleportTo(x, y, z);
    engine.followTarget(player.position);
  }
);

// Watchtower Interactive Elevator & Summit Beacon UI Controls
const ascendTowerBtn = document.getElementById('btn-ascend-tower') as HTMLButtonElement | null;
const activateBeaconBtn = document.getElementById('btn-activate-beacon') as HTMLButtonElement | null;
const elevatorEntryScratch = new THREE.Vector3();
const summitLandScratch = new THREE.Vector3();

const triggerWatchtowerElevator = (): void => {
  if (player.isOnElevator || orbitCamera.isBeaconSweepActive()) return;
  audio.ensureUnlocked();
  watchtower.getElevatorEntryPos(elevatorEntryScratch);
  watchtower.getSummitLandingPos(summitLandScratch);
  if (ascendTowerBtn) ascendTowerBtn.hidden = true;
  player.startTowerElevator(elevatorEntryScratch, summitLandScratch, audio, () => {
    const faceBeaconYaw = Math.atan2(
      LANDMARK_X - summitLandScratch.x,
      LANDMARK_Z - summitLandScratch.z
    );
    orbitCamera.alignBehindYaw(faceBeaconYaw, 0.22);
    combatHud.showBannerToast(
      'Watchtower Summit',
      watchtower.isBeaconActivated()
        ? 'Overlook Balcony · Ready to Plunge'
        : 'Activate the Windcrest Beacon Pedestal',
      false
    );
  });
};

const triggerWatchtowerBeacon = (): void => {
  if (watchtower.isBeaconActivated() || orbitCamera.isBeaconSweepActive()) return;
  audio.ensureUnlocked();
  watchtower.activateBeacon();
  if (activateBeaconBtn) activateBeaconBtn.hidden = true;
  audio.playBeaconActivate();
  nativeBridge.hapticSuccess();
  enemyManager.spawnHealBurst(player.position);
  enemyManager.spawnWindBurst(player.position, 22);
  orbitCamera.startBeaconSweep(
    LANDMARK_X,
    watchtower.getSummitFloorY(),
    LANDMARK_Z,
    4.0
  );
  combatHud.showBannerToast(
    'Windcrest Beacon Synchronized',
    'Wind Shards, Treasure Chests & Summit Fast Travel Unlocked!',
    false
  );
  saveManager.flushActiveSlot();
};

if (ascendTowerBtn) {
  ascendTowerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    triggerWatchtowerElevator();
  });
}

if (activateBeaconBtn) {
  activateBeaconBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    triggerWatchtowerBeacon();
  });
}

window.addEventListener('keydown', (e) => {
  if (e.repeat || e.code !== 'KeyF') return;
  const target = e.target as HTMLElement | null;
  if (target && (target.closest('dialog[open]') || target.tagName === 'INPUT' || target.tagName === 'BUTTON')) {
    return;
  }
  if (ascendTowerBtn && !ascendTowerBtn.hidden) {
    triggerWatchtowerElevator();
  } else if (activateBeaconBtn && !activateBeaconBtn.hidden) {
    triggerWatchtowerBeacon();
  }
});

// Hit-stop micro-pause timer (35ms on melee impact for tactile action feel)
let hitStopTimer = 0;

const resolveDynamicCollisions = (pos: THREE.Vector3, radius: number): void => {
  enemyManager.resolveCollisions(pos, radius);
  treasureChests.resolveCollisions(pos, radius);
  parkourTrials.resolveCollisions(pos, radius);
};

const tmpCpBurstPos = new THREE.Vector3();

player.setCombatCallbacks({
  getSoftLockTarget: (pos, fwdX, fwdZ, outPos, maxRange) => {
    if (stormBoss.isActive() && stormBoss.getSoftLockTarget(pos, fwdX, fwdZ, outPos, maxRange)) {
      return true;
    }
    return enemyManager.getSoftLockTarget(pos, fwdX, fwdZ, outPos, maxRange);
  },
  onMeleeSwing: (origin, facingYaw, comboStep, isDive) => {
    enemyManager.handleMeleeSwing(origin, facingYaw, comboStep, isDive);
    if (stormBoss.isActive()) {
      stormBoss.handleMeleeSwing(
        origin,
        facingYaw,
        comboStep,
        isDive,
        upgradeManager.getMeleeDamageMultiplier(),
        upgradeManager.getTier('windBlade') * 0.25
      );
    }
  },
  onDiveLand: (origin) => {
    enemyManager.handleDiveLand(origin);
    orbitCamera.addShake(0.28);
    if (stormBoss.isActive()) {
      stormBoss.handleDiveLand(
        origin,
        upgradeManager.getMeleeDamageMultiplier(),
        upgradeManager.getTier('windBlade') * 0.25
      );
    }
  },
  onSolarArrow: (origin, dirX, dirY, dirZ, charged) =>
    enemyManager.spawnSolarArrow(origin, dirX, dirY, dirZ, charged),
  onFrostWave: (origin, facingYaw) => {
    enemyManager.handleFrostWave(origin, facingYaw);
    if (stormBoss.isActive()) {
      stormBoss.handleFrostWave(origin, facingYaw, upgradeManager.getMeleeDamageMultiplier());
    }
  },
  onGustBlast: (origin, dirX, dirY, dirZ) =>
    enemyManager.spawnGustBlast(origin, dirX, dirY, dirZ),
  onDodgeDust: (origin) => enemyManager.spawnDodgeDust(origin),
  onSlideSparks: (origin) => enemyManager.spawnSlideSparks(origin),
  onWindBurst: (origin, count) => enemyManager.spawnWindBurst(origin, count),
  onGoldenBurst: (origin) => enemyManager.spawnGoldenBurst(origin),
  onLandingDip: (strength) => orbitCamera.triggerLandingDip(strength),
  onWeaponChanged: () => {
    if (journalModal.isOpen()) journalModal.render();
  },
  onPlayerDamaged: (health, maxHealth) => {
    combatHud.syncHearts(health, maxHealth, 'damage');
    orbitCamera.addShake(0.24);
  },
  onPlayerDefeated: () => {
    stormBoss.abortFight();
    glideTrials.cancelTrial();
    parkourTrials.cancelTrial();
    const camp = campNpcs.getNearestDiscoveredCampfire(player.position);
    combatHud.triggerRespawnSequence(camp.name, () => {
      const rp = camp.respawnPosition;
      chunkManager.prewarmAround(rp.x, rp.z);
      player.respawnAt(rp.x, rp.y, rp.z);
      enemyManager.resetAllAggro();
      enemyManager.spawnHealBurst(player.position);
      engine.followTarget(player.position);
      audio.playCampfireRest();
    });
  },
});

enemyManager.setCombatHooks({
  onPlayerHit: (damage, sourceX, sourceZ) => {
    player.takeDamage(damage, sourceX, sourceZ, audio);
  },
  onHitStop: (seconds, shake) => {
    if (seconds > hitStopTimer) hitStopTimer = seconds;
    if (shake > 0) orbitCamera.addShake(shake);
  },
  onEssenceCollected: (amount) => {
    combatHud.addEssence(amount);
  },
  onEnemyDefeated: (type) => {
    storyManager.recordEnemyDefeat(type);
  },
  onCheckExternalGustHit: (x, y, z, gustMult) =>
    stormBoss.checkGustProjectileHit(x, y, z, gustMult),
  onCheckExternalArrowHit: (x, y, z, dmg, charged) =>
    stormBoss.checkSolarArrowHit(x, y, z, dmg, charged),
});

stormBoss.setHooks({
  onFightStarted: () => {
    glideTrials.cancelTrial();
    parkourTrials.cancelTrial();
    enemyManager.resetAllAggro();
    player.refillStamina(1.0);
  },
  onPlayerHit: (damage, sourceX, sourceZ) => {
    player.takeDamage(damage, sourceX, sourceZ, audio);
  },
  onHitStop: (seconds, shake) => {
    if (seconds > hitStopTimer) hitStopTimer = seconds;
    if (shake > 0) orbitCamera.addShake(shake);
  },
  onVictory: (clearTimeSeconds) => {
    const res = storyManager.recordBossVictory(clearTimeSeconds);
    const essenceReward = res.firstClear ? 200 : 50;
    combatHud.addEssence(essenceReward);
    if (res.firstClear) {
      cosmeticPrefs.stormCrownEnabled = true;
      saveCosmeticPrefs(cosmeticPrefs);
      applyCosmetics();
    }
    dayNight.transitionToSunrise();
    orbitCamera.startVictoryOrbit(
      watchtower.worldPosition.x,
      watchtower.worldPosition.y,
      watchtower.worldPosition.z
    );
    combatHud.showBannerToast(
      'Ancient Storm Guardian Defeated!',
      res.firstClear ? 'Sunrise returns to Windcrest · Storm-Crown Glider Unlocked!' : 'Windcrest Skies Cleared!',
      false
    );
    pendingVictoryStats = {
      shardsCollected: windShards.getCollectedCount(),
      shardsTotal: windShards.total,
      chestsOpened: treasureChests.getOpenedCount(),
      chestsTotal: treasureChests.total,
      upgradesBought: upgradeManager.getTotalUpgradesBought(),
      upgradesTotal: upgradeManager.getMaxTotalUpgrades(),
      clearTimeSeconds,
      bestTimeSeconds: res.bestTime,
      firstClear: res.firstClear,
      essenceReward,
    };
    victoryCutsceneTimer = 3.2;
  },
  onToast: (title, subtitle, isFrost = false) => {
    combatHud.showBannerToast(title, subtitle, isFrost);
  },
});

glideTrials.setHooks({
  onStartLaunch: (x, y, z, yaw) => {
    parkourTrials.cancelTrial();
    chunkManager.prewarmAround(x, z);
    player.launchIntoGlide(x, y, z, yaw);
    orbitCamera.alignBehindYaw(yaw, 0.14);
    engine.followTarget(player.position);
  },
  onRingPass: (staminaRefill, boostDuration, boostSpeed, upwardLift) => {
    player.refillStamina(staminaRefill);
    player.triggerGlideBoost(boostDuration, boostSpeed, upwardLift);
  },
  onEssenceReward: (amount) => {
    combatHud.addEssence(amount);
  },
  onToast: (title, subtitle, isFrost = false) => {
    combatHud.showBannerToast(title, subtitle, isFrost);
  },
  onRecordsChanged: () => {
    if (journalModal.isOpen()) journalModal.render();
  },
});

parkourTrials.setHooks({
  onStartCourse: (x, y, z, yaw) => {
    glideTrials.cancelTrial();
    chunkManager.prewarmAround(x, z);
    player.teleportTo(x, y, z);
    player.refillStamina(1.0);
    orbitCamera.alignBehindYaw(yaw, 0.14);
    engine.followTarget(player.position);
  },
  onCheckpointPass: (x, y, z) => {
    player.refillStamina(0.35);
    tmpCpBurstPos.set(x, y, z);
    enemyManager.spawnWindBurst(tmpCpBurstPos, 14);
  },
  onEssenceReward: (amount) => {
    combatHud.addEssence(amount);
  },
  onToast: (title, subtitle, isFrost = false) => {
    combatHud.showBannerToast(title, subtitle, isFrost);
  },
  onRecordsChanged: () => {
    if (journalModal.isOpen()) journalModal.render();
  },
});

const cosmeticPrefs = loadCosmeticPrefs();
let hadGoldenUnlock = questSystem.state.goldenTrail;
let hadSolarUnlock = landmarkPuzzles.state.solarCrownRaised;
let hadFrostUnlock = landmarkPuzzles.state.frostWingUnlocked;

engine.setIblStateProvider(() => ({
  timeOfDay: dayNight.timeOfDay,
  stormBlend: dayNight.getStormBlend(),
  flashIntensity: dayNight.getFlashIntensity(),
}));

const settingsModal = new SettingsModal(audio, {
  onSettingsChanged: (s) => {
    engine.setGraphicsQuality(s.quality);
    chunkManager.setGraphicsQuality(s.quality);
    atmosphere.setGraphicsQuality(s.quality);
    distantHorizon.setVisible(s.quality !== 'performance');
    watchtower.setCastShadow(s.quality === 'high' || s.quality === 'cinematic');
    player.realtimeShadowsEnabled = s.quality !== 'performance';
    orbitCamera.sensitivity = s.sensitivity;
    statsBadge.setPresetLabel(s.quality);
    statsBadge.setVisible(s.showPerfOverlay);
    nativeBridge.setHapticsEnabled(s.haptics);
    audio.setMusicEnabled(s.musicEnabled);
    audio.setSfxEnabled(s.sfxEnabled);
  },
  onTrailSelected: (style) => {
    cosmeticPrefs.trailStyle = style;
    saveCosmeticPrefs(cosmeticPrefs);
    applyCosmetics();
  },
  onFrostWingToggled: (enabled) => {
    cosmeticPrefs.frostWingEnabled = enabled;
    saveCosmeticPrefs(cosmeticPrefs);
    applyCosmetics();
  },
  onStormCrownToggled: (enabled) => {
    cosmeticPrefs.stormCrownEnabled = enabled;
    saveCosmeticPrefs(cosmeticPrefs);
    applyCosmetics();
  },
  onResetProgress: () => {
    saveManager.resetActiveSlotAndReload();
  },
});

statsBadge.setGpuInfo(engine.renderer);
statsBadge.setContextProvider(() => ({
  preset: settingsModal.state.quality,
  location: skyIslands.isInSkyBiome(player.position)
    ? 'Skybound Archipelago'
    : getBiomeAt(player.position.x, player.position.z),
  x: player.position.x,
  y: player.position.y,
  z: player.position.z,
  timeOfDay: dayNight.timeOfDay,
  isNative: nativeBridge.isNative,
}));

// --- Photo Mode State & Gestures (free orbit + zoom with zero HUD) ---
let photoModeActive = false;
const photoModeBarEl = document.getElementById('photo-mode-bar');
const photoModeExitBtn = document.getElementById('photo-mode-exit') as HTMLButtonElement | null;
const photoModeHideBtn = document.getElementById('photo-mode-hide-ui') as HTMLButtonElement | null;

function enterPhotoMode(): void {
  if (photoModeActive || titleScreen.isActive()) return;
  photoModeActive = true;
  orbitCamera.setPhotoMode(true);
  document.body.classList.add('is-photo-mode');
  if (photoModeBarEl) {
    photoModeBarEl.hidden = false;
    photoModeBarEl.classList.remove('is-bar-hidden');
  }
}

function exitPhotoMode(): void {
  if (!photoModeActive) return;
  photoModeActive = false;
  orbitCamera.setPhotoMode(false);
  document.body.classList.remove('is-photo-mode');
  if (photoModeBarEl) {
    photoModeBarEl.hidden = true;
    photoModeBarEl.classList.remove('is-bar-hidden');
  }
}

if (photoModeExitBtn) {
  photoModeExitBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    audio.playDialogueBlip(false);
    exitPhotoMode();
  });
}

if (photoModeHideBtn && photoModeBarEl) {
  photoModeHideBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    audio.playDialogueBlip(false);
    photoModeBarEl.classList.add('is-bar-hidden');
  });
}

// Photo Mode free-orbit drag & pinch/wheel zoom directly on the canvas
let photoDragPointerId = -1;
let photoLastX = 0;
let photoLastY = 0;
let photoDragged = false;
const photoActivePointers = new Map<number, { x: number; y: number }>();
let photoLastPinchDist = 0;

canvas.addEventListener('pointerdown', (e) => {
  if (!photoModeActive) return;
  photoActivePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (photoActivePointers.size === 1) {
    photoDragPointerId = e.pointerId;
    photoLastX = e.clientX;
    photoLastY = e.clientY;
    photoDragged = false;
  } else if (photoActivePointers.size === 2) {
    const pts = Array.from(photoActivePointers.values());
    photoLastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    photoDragPointerId = -1;
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!photoModeActive) return;
  if (photoActivePointers.has(e.pointerId)) {
    photoActivePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  if (photoActivePointers.size === 2) {
    const pts = Array.from(photoActivePointers.values());
    const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    if (photoLastPinchDist > 0) {
      orbitCamera.applyZoomDelta((photoLastPinchDist - dist) * 0.025);
    }
    photoLastPinchDist = dist;
    photoDragged = true;
    return;
  }
  if (e.pointerId === photoDragPointerId) {
    const dx = e.clientX - photoLastX;
    const dy = e.clientY - photoLastY;
    photoLastX = e.clientX;
    photoLastY = e.clientY;
    if (Math.abs(dx) + Math.abs(dy) > 2) photoDragged = true;
    orbitCamera.applyLookDelta(dx * 0.0062, dy * 0.0052);
  }
});

const releasePhotoPointer = (e: PointerEvent): void => {
  if (!photoModeActive) return;
  photoActivePointers.delete(e.pointerId);
  if (e.pointerId === photoDragPointerId) {
    photoDragPointerId = -1;
    // Quick tap restores hidden Photo Mode bar cleanly
    if (!photoDragged && photoModeBarEl && photoModeBarEl.classList.contains('is-bar-hidden')) {
      photoModeBarEl.classList.remove('is-bar-hidden');
    }
  }
  if (photoActivePointers.size < 2) {
    photoLastPinchDist = 0;
  }
};
canvas.addEventListener('pointerup', releasePhotoPointer);
canvas.addEventListener('pointercancel', releasePhotoPointer);
canvas.addEventListener(
  'wheel',
  (e) => {
    if (!photoModeActive) return;
    e.preventDefault();
    orbitCamera.applyZoomDelta(e.deltaY * 0.008);
  },
  { passive: false }
);

// --- Cinematic 3D Title Screen & Smooth Camera Fly-In ---
function enterGameplayFromTitle(): void {
  saveManager.ensureActiveSlotCreated();
  dayNight.setTitleScreenLock(false);
  titleScreen.hide(false);
  chunkManager.prewarmAround(player.position.x, player.position.z);
  orbitCamera.startIntroFlyIn(engine.camera, player.position, 0.9);
}

function returnToTitleScreen(): void {
  exitPhotoMode();
  glideTrials.cancelTrial();
  parkourTrials.cancelTrial();
  if (stormBoss.isActive()) stormBoss.abortFight();
  saveManager.flushActiveSlot();
  dayNight.setTitleScreenLock(true);
  orbitCamera.startTitleOrbit(
    watchtower.worldPosition.x,
    watchtower.worldPosition.y,
    watchtower.worldPosition.z
  );
  titleScreen.show();
}

const titleScreen = new TitleScreen(saveManager, audio, {
  onPlayActiveSlot: () => {
    enterGameplayFromTitle();
  },
  onOpenSettings: () => {
    settingsModal.open();
  },
});

const pauseMenu = new PauseMenu(audio, {
  onOpenSettings: () => {
    settingsModal.open();
  },
  onEnterPhotoMode: () => {
    enterPhotoMode();
  },
  onReturnToTitle: () => {
    returnToTitleScreen();
  },
  onExitApp: () => {
    saveManager.flushActiveSlot();
    if (!nativeBridge.exitApp()) {
      pauseMenu.close();
    }
  },
});

const handleBackAction = (): void => {
  if (photoModeActive) {
    exitPhotoMode();
    return;
  }
  if (titleScreen.isActive()) {
    if (settingsModal.isOpen()) {
      settingsModal.close();
      return;
    }
    if (titleScreen.isSlotsDialogOpen()) {
      titleScreen.closeSlotsDialog();
      return;
    }
    nativeBridge.exitApp();
    return;
  }
  if (victoryModal.isOpen()) {
    victoryModal.close();
    return;
  }
  if (forgeModal.isOpen()) {
    forgeModal.close();
    return;
  }
  if (journalModal.isOpen()) {
    journalModal.close();
    return;
  }
  if (settingsModal.isOpen()) {
    settingsModal.close();
    return;
  }
  if (worldMap.isOpen()) {
    worldMap.setOpen(false);
    return;
  }
  if (questSystem.isDialogueOpen()) {
    questSystem.closeDialogue();
    return;
  }
  pauseMenu.toggle();
};

nativeBridge.registerBackButton(handleBackAction);

// Desktop Escape key convenience for Photo Mode & Pause Menu
window.addEventListener('keydown', (e) => {
  if (e.repeat || e.code !== 'Escape') return;
  if (photoModeActive) {
    e.preventDefault();
    exitPhotoMode();
    return;
  }
  if (titleScreen.isActive()) return;
  // Let native <dialog> close itself when a modal is already open; otherwise open Pause Menu
  const anyDialogOpen =
    victoryModal.isOpen() ||
    forgeModal.isOpen() ||
    journalModal.isOpen() ||
    settingsModal.isOpen() ||
    pauseMenu.isOpen();
  if (!anyDialogOpen && !worldMap.isOpen() && !questSystem.isDialogueOpen()) {
    e.preventDefault();
    pauseMenu.open();
  }
});

// Flush active save slot safely on tab hide or app close
window.addEventListener('pagehide', () => {
  if (!titleScreen.isActive()) saveManager.flushActiveSlot();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && !titleScreen.isActive()) {
    saveManager.flushActiveSlot();
  }
});

function applyCosmetics(): void {
  const goldenUnlocked = questSystem.state.goldenTrail;
  const solarUnlocked = landmarkPuzzles.state.solarCrownRaised;
  const frostUnlocked = landmarkPuzzles.state.frostWingUnlocked;
  const stormCrownUnlocked = storyManager.state.stormCrownUnlocked;

  if (cosmeticPrefs.trailStyle === 'solar' && !solarUnlocked) {
    cosmeticPrefs.trailStyle = goldenUnlocked ? 'golden' : 'wind';
  } else if (cosmeticPrefs.trailStyle === 'golden' && !goldenUnlocked) {
    cosmeticPrefs.trailStyle = solarUnlocked ? 'solar' : 'wind';
  }
  const activeFrost = frostUnlocked && cosmeticPrefs.frostWingEnabled;
  const activeStormCrown = stormCrownUnlocked && cosmeticPrefs.stormCrownEnabled;

  player.mesh.setTrailStyle(cosmeticPrefs.trailStyle);
  player.mesh.setFrostWingAccent(activeFrost);
  player.mesh.setStormCrownGlider(activeStormCrown);
  settingsModal.syncCosmetics({
    goldenTrail: goldenUnlocked,
    solarTrail: solarUnlocked,
    frostWing: frostUnlocked,
    stormCrown: stormCrownUnlocked,
    activeTrail: cosmeticPrefs.trailStyle,
    frostWingEnabled: activeFrost,
    stormCrownEnabled: activeStormCrown,
  });
}

// Apply persisted quest rewards & auto-equip newly unlocked cosmetics
questSystem.setOnRewardsChanged((state) => {
  if (state.goldenTrail && !hadGoldenUnlock) {
    hadGoldenUnlock = true;
    if (cosmeticPrefs.trailStyle === 'wind') {
      cosmeticPrefs.trailStyle = 'golden';
      saveCosmeticPrefs(cosmeticPrefs);
    }
  }
  player.glideSpeedMultiplier = state.glideBoost ? 1.15 : 1.0;
  applyCosmetics();
});

landmarkPuzzles.setOnStateChanged((pState) => {
  if (pState.solarCrownRaised && !hadSolarUnlock) {
    hadSolarUnlock = true;
    cosmeticPrefs.trailStyle = 'solar';
    saveCosmeticPrefs(cosmeticPrefs);
  }
  if (pState.frostWingUnlocked && !hadFrostUnlock) {
    hadFrostUnlock = true;
    cosmeticPrefs.frostWingEnabled = true;
    saveCosmeticPrefs(cosmeticPrefs);
  }
  storyManager.syncPuzzleCounts(
    landmarkPuzzles.getLitBrazierCount(),
    landmarkPuzzles.getResonatedCount()
  );
  applyCosmetics();
});

if (timeToggleBtn) {
  timeToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    dayNight.advancePhase();
  });
}

let pulseTimeout = 0;
let initialSync = true;
windShards.setOnCollect((collected, total) => {
  shardCountTextEl.textContent = `${collected} / ${total}`;
  if (!initialSync && collected > 0) {
    audio.playShardPickup(collected, total);
    nativeBridge.hapticSuccess();
    shardCounterEl.classList.add('is-pulse');
    window.clearTimeout(pulseTimeout);
    pulseTimeout = window.setTimeout(() => {
      shardCounterEl.classList.remove('is-pulse');
    }, 320);
  }
  initialSync = false;
});

// Prewarm chunks around both Watchtower (Title Screen showcase) and Explorer spawn
chunkManager.prewarmAround(LANDMARK_X, LANDMARK_Z);
chunkManager.prewarmAround(player.position.x, player.position.z);

// Launch into live 3D golden-hour Title Screen orbit (or smooth fly-in after slot switch)
const autoStartGameplay = saveManager.consumeAutoStartFlag();
orbitCamera.startTitleOrbit(
  watchtower.worldPosition.x,
  watchtower.worldPosition.y,
  watchtower.worldPosition.z,
  engine.camera
);
if (autoStartGameplay) {
  titleScreen.hide(true);
  dayNight.setTitleScreenLock(false);
  orbitCamera.startIntroFlyIn(engine.camera, player.position, 0.9);
} else {
  dayNight.setTitleScreenLock(true);
  titleScreen.show();
}

async function loadSculptedAssets(): Promise<void> {
  const [
    adventurerRes,
    pineRes,
    oakRes,
    snowPineRes,
    rockRes,
    desertRockRes,
    iceRockRes,
    bushRes,
    cactusRes,
    ruinPillarRes,
    ruinArchRes,
    tentRes,
    campfireRes,
    crateRes,
    chestRes,
  ] = await Promise.allSettled([
    assetLoader.loadGLB('adventurer.glb'),
    assetLoader.loadGLB('pine.glb'),
    assetLoader.loadGLB('oak.glb'),
    assetLoader.loadGLB('snow_pine.glb'),
    assetLoader.loadGLB('rock.glb'),
    assetLoader.loadGLB('desert_rock.glb'),
    assetLoader.loadGLB('ice_rock.glb'),
    assetLoader.loadGLB('bush.glb'),
    assetLoader.loadGLB('cactus.glb'),
    assetLoader.loadGLB('ruin_pillar.glb'),
    assetLoader.loadGLB('ruin_arch.glb'),
    assetLoader.loadGLB('tent.glb'),
    assetLoader.loadGLB('campfire.glb'),
    assetLoader.loadGLB('crate.glb'),
    assetLoader.loadGLB('chest.glb'),
  ]);

  if (adventurerRes.status === 'fulfilled') {
    campNpcs.applyLoadedModel(adventurerRes.value.scene, adventurerRes.value.animations);
    player.mesh.applyLoadedModel(adventurerRes.value.scene, adventurerRes.value.animations);
  } else {
    console.warn('Using fallback explorer mesh:', adventurerRes.reason);
  }

  if (pineRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('tree', extractInstancedParts(pineRes.value, 6.2), true, true);
  }
  if (oakRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('oak', extractInstancedParts(oakRes.value, 6.6), true, true);
  }
  if (snowPineRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('snow_pine', extractInstancedParts(snowPineRes.value, 6.8), true, true);
  }
  if (rockRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('boulder', extractInstancedParts(rockRes.value, 1.45), false, true);
  }
  if (desertRockRes.status === 'fulfilled') {
    chunkManager.applySculptedPool(
      'desert_rock',
      extractInstancedParts(desertRockRes.value, 3.2, { tintHex: 0xc97448 }),
      false,
      true
    );
  }
  if (iceRockRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('ice_rock', extractInstancedParts(iceRockRes.value, 1.85), false, true);
  }
  if (bushRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('bush', extractInstancedParts(bushRes.value, 1.25, { isFoliage: true }), false, true);
  }
  if (cactusRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('cactus', extractInstancedParts(cactusRes.value, 2.35), false, true);
  }
  if (ruinPillarRes.status === 'fulfilled') {
    chunkManager.applySculptedPool(
      'ruin',
      extractInstancedParts(ruinPillarRes.value, 1.65, { tintHex: 0xbcb09a }),
      false,
      true
    );
  }
  if (ruinArchRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('ruin_arch', extractInstancedParts(ruinArchRes.value, 4.4), false, true);
  }

  campNpcs.applyCampPropModels({
    tent:
      tentRes.status === 'fulfilled'
        ? extractInstancedParts(tentRes.value, 2.45, { doubleSide: true, liftDarkColors: true })
        : undefined,
    campfire:
      campfireRes.status === 'fulfilled'
        ? extractInstancedParts(campfireRes.value, 1.15, { emissiveFire: true })
        : undefined,
    crate: crateRes.status === 'fulfilled' ? extractInstancedParts(crateRes.value, 0.88) : undefined,
  });

  if (chestRes.status === 'fulfilled') {
    treasureChests.applyLoadedModel(chestRes.value);
  }
  sculptedAssetsReady = true;
}

let sculptedAssetsReady = false;
void loadSculptedAssets();

// Pre-allocated scratch objects (zero allocations in animation loop)
const lookDelta = { x: 0, y: 0 };
const nearestShardPos = new THREE.Vector3();
const trackedWaypointPos = new THREE.Vector3();
const sideQuestScratch = {
  elowen: 'available',
  rowan: 'available',
  sol: 'available',
  shards: 0,
  bestGlide: 0,
};
const sunFogTint = new THREE.Color(0xe6b482);
const frostFogTint = new THREE.Color(0xc8dce8);
const skyFogTint = new THREE.Color(0xcff2f7);
let lastNightIconState = false;

const getTrialGatePos = (
  id: 'watchtower_plunge' | 'canyon_run' | 'frostpeak_descent',
  out: THREE.Vector3
): boolean => glideTrials.getGatePosition(id, out);

const getParkourGatePos = (
  id: 'watchtower_cliff_run' | 'sunstone_slingshot' | 'skybound_ascent',
  out: THREE.Vector3
): boolean => parkourTrials.getGatePosition(id, out);

let debugPose: { x: number; y: number; z: number; lx: number; ly: number; lz: number } | null = null;
let debugTimeLock: number | null = null;

engine.start((dt, elapsed) => {
  const onTitle = titleScreen.isActive();
  const inFlyIn = orbitCamera.isFlyInActive();
  const inBeaconSweep = orbitCamera.isBeaconSweepActive();
  const inPhoto = photoModeActive;

  const modalPaused =
    worldMap.isOpen() ||
    questSystem.isDialogueOpen() ||
    settingsModal.isOpen() ||
    pauseMenu.isOpen() ||
    forgeModal.isOpen() ||
    journalModal.isOpen() ||
    victoryModal.isOpen();

  const simPaused = modalPaused || onTitle || inFlyIn || inPhoto || inBeaconSweep;

  // Victory Sunrise Watchtower Orbit Cutscene timer
  const inVictoryCutscene = victoryCutsceneTimer > 0;
  if (!simPaused && inVictoryCutscene) {
    victoryCutsceneTimer = Math.max(0, victoryCutsceneTimer - dt);
    if (victoryCutsceneTimer === 0 && pendingVictoryStats) {
      const stats = pendingVictoryStats;
      pendingVictoryStats = null;
      victoryModal.open(stats);
    }
  }

  // Tactile 35ms hit-stop micro-pause on melee impacts without dropping frame renders
  let simDt = dt;
  if (!simPaused && hitStopTimer > 0) {
    hitStopTimer = Math.max(0, hitStopTimer - dt);
    simDt = dt * 0.06;
  }

  if (simPaused) {
    audio.updateHoverboardHum(false, 0, false, false);
  } else {
    saveManager.tickPlaytime(dt);
    if (!inVictoryCutscene) {
      input.update();
      input.consumeLookDelta(lookDelta);
      if (lookDelta.x !== 0 || lookDelta.y !== 0) {
        orbitCamera.applyLookDelta(lookDelta.x, lookDelta.y);
      }

      const bossUpdraftLift = stormBoss.getUpdraftLift(player.position);
      player.update(
        input,
        orbitCamera.yaw,
        orbitCamera.pitch,
        watchtower,
        chunkManager,
        campNpcs,
        biomeLandmarks,
        landmarkPuzzles,
        skyIslands,
        grappleSystem,
        waterEffects,
        audio,
        simDt,
        elapsed,
        resolveDynamicCollisions,
        bossUpdraftLift,
        parkourTrials.findWallRunWall
      );
      storyManager.update(player.position, watchtower.worldPosition.y);
    }
  }

  // Always update camera when on Title Screen, Fly-In, Beacon Sweep, Photo Mode, or active gameplay
  if (!modalPaused || onTitle) {
    orbitCamera.update(
      engine.camera,
      player.position,
      player.isGliding,
      player.isDashing,
      dt,
      player.isSprinting || player.isSliding || player.isWallRunning,
      player.isDiveAttacking,
      player.isMounted,
      player.isHoverBoosting,
      player.isGrappling || player.isBridgeGrinding
    );
  }

  // Feed Storm Guardian twilight storm tint & lightning sky flashes into DayNightCycle (zero PointLights)
  if (debugTimeLock !== null) {
    dayNight.timeOfDay = debugTimeLock;
  }
  dayNight.setStormState(stormBoss.getStormSkyTarget(), stormBoss.getSkyFlashIntensity());
  const hemiScale = engine.isPmremActive() ? PMREM_HEMI_SCALE : 1.0;
  dayNight.update(
    inPhoto || debugTimeLock !== null ? 0 : dt,
    engine.skyUniforms,
    engine.waterUniforms,
    engine.sunLight,
    engine.hemiLight,
    engine.sunDirection,
    engine.fog,
    engine.scene.background as THREE.Color,
    engine.camera.position,
    hemiScale
  );
  engine.renderer.toneMappingExposure = dayNight.getExposure();
  if (debugPose) {
    engine.camera.position.set(debugPose.x, debugPose.y, debugPose.z);
    engine.camera.lookAt(debugPose.lx, debugPose.ly, debugPose.lz);
    engine.camera.updateMatrixWorld(true);
  }
  const nf = dayNight.nightFactor;

  // Detect player biome (including 4th Skybound Archipelago biome) for discovery banner, fog tint, weather, and soundtrack
  const biome: BiomeId = onTitle
    ? 'emerald'
    : skyIslands.isInSkyBiome(player.position)
      ? 'skybound'
      : getBiomeAt(player.position.x, player.position.z);
  if (!onTitle && !inFlyIn && !inPhoto) {
    regionBanner.update(biome, (discoveredBiome) => {
      audio.playFastTravel();
      if (discoveredBiome === 'sunstone') campNpcs.discoverCampfire('sunstone');
      else if (discoveredBiome === 'frostpeak') campNpcs.discoverCampfire('frostpeak');
    });
  }

  // Smooth biome-aware Dynamic Weather cycle (Clear Skies, Golden Coastal Mist, Desert Breeze, Frostpeak Snowfall)
  weather.update(dt, biome, onTitle, stormBoss.isActive());

  const effectiveFogDensity = engine.getBaseFogDensity() * weather.fogDensityMult;
  engine.fog.density = effectiveFogDensity;
  engine.waterUniforms.uFogDensity.value = effectiveFogDensity;
  engine.skyUniforms.uCloudCover.value = weather.cloudCover;

  if (!stormBoss.isActive()) {
    if (biome === 'sunstone' && nf < 0.7) {
      engine.fog.color.lerp(sunFogTint, 0.25 * (1 - nf));
    } else if (biome === 'frostpeak' && nf < 0.7) {
      engine.fog.color.lerp(frostFogTint, 0.35 * (1 - nf));
    } else if (biome === 'skybound' && nf < 0.7) {
      engine.fog.color.lerp(skyFogTint, 0.28 * (1 - nf));
    }
    if (weather.fogTintStrength > 0.005 && nf < 0.75) {
      engine.fog.color.lerp(weather.fogTintColor, weather.fogTintStrength * (1 - nf * 0.75));
    }
    (engine.scene.background as THREE.Color).copy(engine.fog.color);
    engine.waterUniforms.uFogColor.value.copy(engine.fog.color);
  }
  ATMOSPHERE_GRADE_UNIFORMS.uLinearFogColor.value.copy(engine.fog.color);

  if (timeToggleBtn) {
    const showMoon = nf > 0.45;
    if (showMoon !== lastNightIconState) {
      lastNightIconState = showMoon;
      timeToggleBtn.classList.toggle('is-night', showMoon);
    }
  }

  const uiBusy =
    simPaused ||
    player.isRespawning ||
    player.isOnElevator ||
    inVictoryCutscene ||
    stormBoss.isActive() ||
    glideTrials.isActive() ||
    parkourTrials.isActive();

  const atTowerElevator = !uiBusy && watchtower.isPlayerAtElevator(player.position);
  const nearTowerBeacon =
    !uiBusy && !watchtower.isBeaconActivated() && watchtower.isPlayerNearBeacon(player.position);

  if (ascendTowerBtn && ascendTowerBtn.hidden === atTowerElevator) {
    ascendTowerBtn.hidden = !atTowerElevator;
  }
  if (activateBeaconBtn && activateBeaconBtn.hidden === nearTowerBeacon) {
    activateBeaconBtn.hidden = !nearTowerBeacon;
  }

  const focusPos = onTitle ? watchtower.worldPosition : player.position;
  chunkManager.setPlayerGrassInteraction(
    player.position,
    onTitle ? 0.01 : player.getGrassBendRadius()
  );
  chunkManager.syncGrassEnvironment(
    engine.fog.color,
    effectiveFogDensity,
    engine.sunDirection,
    engine.sunLight.color,
    nf,
    weather.windStrength
  );
  engine.followTarget(focusPos);
  chunkManager.update(focusPos, engine.camera, elapsed);
  watchtower.update(focusPos, elapsed, nf, atTowerElevator);
  campNpcs.update(focusPos, engine.camera, dt, elapsed, nf);
  biomeLandmarks.update(focusPos, elapsed, nf);
  skyIslands.update(focusPos, elapsed, nf);
  sunShafts.update(focusPos, elapsed, nf, dayNight.timeOfDay, stormBoss.isActive());
  grappleSystem.update(
    player.position,
    engine.camera,
    elapsed,
    player.isGrappling,
    player.grappleTarget,
    simPaused || onTitle || inPhoto || player.isRespawning || player.isOnElevator
  );
  landmarkPuzzles.update(player.position, dt, elapsed, nf, simPaused);
  treasureChests.update(player.position, dt, elapsed, simPaused || player.isRespawning || stormBoss.isActive());
  enemyManager.update(
    player.position,
    player.getFacingYaw(),
    engine.camera,
    simDt,
    elapsed,
    simPaused,
    player.activeWeapon
  );
  spiritOwl.update(
    player.position,
    player.getFacingYaw(),
    windShards,
    treasureChests,
    enemyManager,
    audio,
    simDt,
    elapsed,
    simPaused || onTitle || inPhoto || player.isRespawning
  );
  stormBoss.update(player.position, simDt, elapsed, simPaused);
  stormBoss.updateSealPrompt(
    player.position,
    watchtower.worldPosition.y,
    storyManager.state.stormSealAwakened,
    storyManager.state.bossDefeated,
    simPaused ||
      player.isRespawning ||
      player.isOnElevator ||
      inVictoryCutscene ||
      glideTrials.isActive() ||
      parkourTrials.isActive()
  );
  glideTrials.update(
    player.position,
    player.isGrounded,
    simDt,
    elapsed,
    simPaused ||
      player.isRespawning ||
      player.isOnElevator ||
      inVictoryCutscene ||
      stormBoss.isActive() ||
      parkourTrials.isActive()
  );
  parkourTrials.update(
    player.position,
    simDt,
    elapsed,
    simPaused ||
      player.isRespawning ||
      player.isOnElevator ||
      inVictoryCutscene ||
      stormBoss.isActive() ||
      glideTrials.isActive()
  );

  // Keep clouds, fireflies/pollen/snow, soaring birds, and water ripples alive on Title Screen & Photo Mode
  atmosphere.setEnvironment(nf, biome, weather.particleSpeed, weather.particleOpacityBoost);
  atmosphere.update(focusPos, dt, elapsed, player.velocity);
  distantHorizon.sync(
    engine.camera.position,
    engine.fog.color,
    engine.skyUniforms.uMidSkyColor.value,
    nf
  );
  contactShadows.beginFrame();
  if (!onTitle && player.contactShadowState.visible) {
    contactShadows.emit(
      player.contactShadowState.x,
      player.contactShadowState.surfaceY,
      player.contactShadowState.z,
      player.contactShadowState.diameter,
      player.contactShadowState.strength
    );
  }
  campNpcs.collectContactShadows(contactShadows, focusPos);
  treasureChests.collectContactShadows(contactShadows, focusPos);
  enemyManager.collectContactShadows(contactShadows, focusPos);
  contactShadows.commit();
  skyWildlife.update(dt, elapsed, engine.fog.color, effectiveFogDensity, nf);
  windShards.update(focusPos, orbitCamera.yaw, dt, elapsed, nf);
  waterEffects.update(dt);

  const nearbyNpc = uiBusy ? null : campNpcs.getNearbyNpc(player.position, 4.5);
  questSystem.update(
    nearbyNpc,
    windShards.getCollectedCount(),
    windShards.total,
    player.currentGlideDuration,
    landmarkPuzzles.getLitBrazierCount()
  );

  const nearbyCampfire = uiBusy ? null : campNpcs.getNearbyCampfire(player.position, 4.2);
  combatHud.updateCampfirePrompt(nearbyCampfire, uiBusy);

  const nearRunicForge =
    !uiBusy &&
    (campNpcs.isNearForge(player.position, 4.8) || (nearbyNpc !== null && nearbyNpc.id === 'elowen'));
  forgeModal.updateForgePrompt(nearRunicForge && nearbyCampfire === null, uiBusy);

  worldMap.renderIfOpen(player.position, orbitCamera.yaw);

  // Subtle swirling wind shimmer near Watchtower + biome ambient wind + procedural soundtrack
  const tdx = focusPos.x - watchtower.worldPosition.x;
  const tdz = focusPos.z - watchtower.worldPosition.z;
  const towerDist = Math.hypot(tdx, tdz);
  const nearTowerFactor = towerDist < 18 ? 1 - towerDist / 18 : 0;
  const biomeFreqOffset =
    biome === 'skybound' ? 190 : biome === 'frostpeak' ? 140 : biome === 'sunstone' ? -55 : 0;
  audio.updateAmbience(
    focusPos.y,
    !onTitle && player.isGliding,
    nearTowerFactor,
    elapsed,
    biomeFreqOffset,
    weather.windStrength
  );
  audio.updateMusic(dt, biome, stormBoss.isActive(), onTitle, nf);

  if (!onTitle && !inPhoto) {
    const hasShard = windShards.getNearestUncollected(player.position, nearestShardPos);

    sideQuestScratch.elowen = questSystem.state.elowen;
    sideQuestScratch.rowan = questSystem.state.rowan;
    sideQuestScratch.sol = questSystem.state.sol;
    sideQuestScratch.shards = windShards.getCollectedCount();
    sideQuestScratch.bestGlide = questSystem.getBestGlideSeconds();

    let trackedInfo: { label: string; color: string } | null = null;
    if (parkourTrials.isActive()) {
      trackedInfo = parkourTrials.getActiveCheckpointTarget(trackedWaypointPos);
    } else if (glideTrials.isActive()) {
      trackedInfo = glideTrials.getActiveRingTarget(trackedWaypointPos);
    } else if (stormBoss.isActive()) {
      stormBoss.getBossPosition(trackedWaypointPos);
      trackedInfo = { label: 'Guardian', color: '#c48eff' };
    } else {
      trackedInfo = storyManager.resolveTrackedWaypoint(
        player.position,
        campNpcs,
        enemyManager,
        windShards,
        watchtower.worldPosition,
        sideQuestScratch,
        trackedWaypointPos,
        getTrialGatePos,
        getParkourGatePos
      );
    }

    touchControls.syncActionState(
      !player.isGrounded,
      player.isGliding,
      player.isMounted,
      player.isHoverBoosting || player.isBridgeGrinding
    );
    touchControls.syncGrappleState(grappleSystem.hasLockedTarget() && !player.isGrappling && !simPaused);
    touchControls.syncWeaponState(
      player.activeWeapon,
      player.frostWaveCooldown,
      FROST_WAVE_COOLDOWN,
      player.bowChargeRatio
    );
    touchControls.syncGustCooldown(player.gustCooldown, player.gustCooldownDuration);
    staminaRing.update(player.stamina, player.isExhausted);
    compass.update(
      player.position,
      watchtower.worldPosition,
      hasShard ? nearestShardPos : null,
      orbitCamera.yaw,
      dt,
      trackedInfo ? trackedWaypointPos : null,
      trackedInfo ? trackedInfo.label : '',
      trackedInfo ? trackedInfo.color : '#f2c464'
    );
    statsBadge.update(engine.renderer, chunkManager.getActiveChunkCount(), engine.lastRawDt);
  }
});

(window as unknown as Record<string, unknown>).__WINDCREST_DEBUG__ = {
  dismissTitle: () => {
    if (titleScreen.isActive()) {
      titleScreen.hide(true);
      dayNight.setTitleScreenLock(false);
    }
  },
  setTimeOfDay: (t: number | null) => {
    debugTimeLock = t;
    if (t !== null) {
      dayNight.setTitleScreenLock(false);
      dayNight.timeOfDay = t;
      dayNight.update(
        0,
        engine.skyUniforms,
        engine.waterUniforms,
        engine.sunLight,
        engine.hemiLight,
        engine.sunDirection,
        engine.fog,
        engine.scene.background as THREE.Color,
        engine.camera.position,
        engine.isPmremActive() ? PMREM_HEMI_SCALE : 1.0
      );
      ATMOSPHERE_GRADE_UNIFORMS.uLinearFogColor.value.copy(engine.fog.color);
      engine.renderer.toneMappingExposure = dayNight.getExposure();
      engine.skyIBL.markDirty();
    }
  },
  setQuality: (q: 'performance' | 'balanced' | 'high' | 'cinematic') => {
    settingsModal.state.quality = q;
    engine.setGraphicsQuality(q);
    chunkManager.setGraphicsQuality(q);
    atmosphere.setGraphicsQuality(q);
    distantHorizon.setVisible(q !== 'performance');
    watchtower.setCastShadow(q === 'high' || q === 'cinematic');
    player.realtimeShadowsEnabled = q !== 'performance';
    statsBadge.setPresetLabel(q);
    dayNight.update(
      0,
      engine.skyUniforms,
      engine.waterUniforms,
      engine.sunLight,
      engine.hemiLight,
      engine.sunDirection,
      engine.fog,
      engine.scene.background as THREE.Color,
      engine.camera.position,
      engine.isPmremActive() ? PMREM_HEMI_SCALE : 1.0
    );
    ATMOSPHERE_GRADE_UNIFORMS.uLinearFogColor.value.copy(engine.fog.color);
  },
  getTextureLoadTimeMs: () => textures.loadTimeMs,
  isAssetsLoaded: () => sculptedAssetsReady,
  triggerContextLossTest: () => {
    const gl = engine.renderer.getContext();
    const ext = gl.getExtension('WEBGL_lose_context');
    if (!ext) return { supported: false };
    ext.loseContext();
    window.setTimeout(() => ext.restoreContext(), 250);
    return { supported: true };
  },
  setPerfOverlay: (show: boolean) => {
    settingsModal.state.showPerfOverlay = show;
    statsBadge.setVisible(show);
  },
  getPerfReport: () => statsBadge.buildReportText(),
  freezeNearestEnemy: () => {
    const out = new THREE.Vector3();
    const ok =
      enemyManager.getNearestAliveOfType('stalker', player.position, out) ||
      enemyManager.getNearestAliveOfType('wisp', player.position, out) ||
      enemyManager.getNearestAliveOfType('golem', player.position, out);
    if (!ok) return null;
    const yaw = Math.atan2(out.x - player.position.x, out.z - player.position.z);
    player.teleportTo(out.x - Math.sin(yaw) * 3.8, out.y, out.z - Math.cos(yaw) * 3.8);
    player.setWeapon('staff', audio);
    enemyManager.handleFrostWave(player.position, yaw);
    return { x: out.x, y: out.y, z: out.z };
  },
  resetEnemies: () => enemyManager.resetAllAggro(),
  setCameraPose: (x: number, y: number, z: number, lx: number, ly: number, lz: number) => {
    debugPose = { x, y, z, lx, ly, lz };
    engine.camera.position.set(x, y, z);
    engine.camera.lookAt(lx, ly, lz);
    engine.camera.updateMatrixWorld(true);
    chunkManager.forceCullRefresh(player.position, engine.camera);
    engine.renderFrame(true);
  },
  clearCameraPose: () => {
    debugPose = null;
  },
  setPlayerPos: (x: number, y: number, z: number) => {
    chunkManager.prewarmAround(x, z);
    player.teleportTo(x, y, z);
    engine.followTarget(player.position);
    chunkManager.forceCullRefresh(player.position, engine.camera);
  },
  setStamina: (val: number, exhausted = false) => {
    player.stamina = val;
    player.isExhausted = exhausted;
    staminaRing.update(val, exhausted);
  },
  getWatchtowerPos: () => ({
    x: LANDMARK_X,
    y: watchtower.worldPosition.y,
    z: LANDMARK_Z,
  }),
  renderAndGetStats: () => {
    if (debugPose) {
      engine.camera.position.set(debugPose.x, debugPose.y, debugPose.z);
      engine.camera.lookAt(debugPose.lx, debugPose.ly, debugPose.lz);
      engine.camera.updateMatrixWorld(true);
    }
    engine.renderFrame(true);
    const byType: Record<string, number> = {};
    const detailList: string[] = [];
    let visibleMeshes = 0;
    let shadowCasters = 0;
    engine.scene.traverse((obj) => {
      if (!obj.visible) return;
      let p: THREE.Object3D | null = obj.parent;
      while (p) {
        if (!p.visible) return;
        p = p.parent;
      }
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh || (obj as THREE.Points).isPoints || (obj as THREE.Sprite).isSprite) {
        visibleMeshes++;
        if (mesh.castShadow) shadowCasters++;
        const key = (obj as THREE.InstancedMesh).isInstancedMesh
          ? `Instanced:${obj.type}:${(mesh.geometry?.type || 'geom')}`
          : `${obj.type}:${mesh.geometry?.type || 'geom'}`;
        byType[key] = (byType[key] || 0) + 1;
        if (detailList.length < 90) {
          const im = obj as THREE.InstancedMesh;
          const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
          detailList.push(`${obj.name || key}[${mat?.type || '?'}]${im.isInstancedMesh ? 'x' + im.count : ''}${mesh.castShadow ? '*S' : ''}`);
        }
      }
    });
    return {
      calls: engine.renderer.info.render.calls,
      triangles: engine.renderer.info.render.triangles,
      lines: engine.renderer.info.render.lines,
      points: engine.renderer.info.render.points,
      geometries: engine.renderer.info.memory.geometries,
      textures: engine.renderer.info.memory.textures,
      programs: engine.renderer.info.programs?.length ?? 0,
      activeChunks: chunkManager.getActiveChunkCount(),
      visibleMeshes,
      shadowCasters,
      texturesLoadMs: textures.loadTimeMs,
      hasEnv: engine.scene.environment !== null,
      exposure: engine.renderer.toneMappingExposure,
      byType,
      detailList,
      timeOfDay: dayNight.timeOfDay,
    };
  },
};


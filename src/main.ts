import './style.css';
import { Engine } from './core/Engine';
import { createProceduralTextures } from './core/ProceduralTextures';
import { assetLoader, extractInstancedParts } from './core/AssetLoader';
import { ChunkManager } from './world/ChunkManager';
import { Watchtower } from './world/Watchtower';
import { AtmosphereEffects } from './world/AtmosphereEffects';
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
import { getBiomeAt } from './world/TerrainNoise';
import { AudioManager } from './audio/AudioManager';
import { PlayerController } from './player/PlayerController';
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
import { CombatHUD } from './ui/CombatHUD';
import { ForgeModal } from './ui/ForgeModal';
import { JournalModal } from './ui/JournalModal';
import { VictoryModal, type VictorySummaryStats } from './ui/VictoryModal';
import { nativeBridge } from './native/NativeBridge';
import * as THREE from 'three';

nativeBridge.init();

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
const chunkManager = new ChunkManager(engine.scene, textures);
const watchtower = new Watchtower(engine.scene, textures);
const atmosphere = new AtmosphereEffects(engine.scene, textures.pollenMap);
const windShards = new WindShards(engine.scene, textures.pollenMap);
const waterEffects = new WaterEffects(engine.scene, textures.pollenMap);
const dayNight = new DayNightCycle(engine.scene);
const campNpcs = new CampNPCs(engine.scene, textures.pollenMap);
const biomeLandmarks = new BiomeLandmarks(engine.scene, textures);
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
const storyManager = new StoryManager();
const upgradeManager = new UpgradeManager();
const player = new PlayerController(engine.scene, textures.contactShadowMap);

// Keep trees/boulders clear of all camps, Runic Forge, all 15 Treasure Chests, and 3 Glide Trial Gates
chunkManager.setExtraClearZones([
  ...campNpcs.getClearZones(),
  ...treasureChests.getClearZones(),
  ...glideTrials.getClearZones(),
]);

const input = new InputManager(canvas);
const touchControls = new TouchControls(input);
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
  audio,
  (b) => regionBanner.isDiscovered(b),
  (x, y, z) => {
    glideTrials.cancelTrial();
    if (stormBoss.isActive()) stormBoss.abortFight();
    chunkManager.prewarmAround(x, z);
    player.teleportTo(x, y, z);
    engine.followTarget(player.position);
  }
);

// Hit-stop micro-pause timer (35ms on melee impact for tactile action feel)
let hitStopTimer = 0;

const resolveDynamicCollisions = (pos: THREE.Vector3, radius: number): void => {
  enemyManager.resolveCollisions(pos, radius);
  treasureChests.resolveCollisions(pos, radius);
};

player.setCombatCallbacks({
  getSoftLockTarget: (pos, fwdX, fwdZ, outPos) => {
    if (stormBoss.isActive() && stormBoss.getSoftLockTarget(pos, fwdX, fwdZ, outPos)) {
      return true;
    }
    return enemyManager.getSoftLockTarget(pos, fwdX, fwdZ, outPos);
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
    if (stormBoss.isActive()) {
      stormBoss.handleDiveLand(
        origin,
        upgradeManager.getMeleeDamageMultiplier(),
        upgradeManager.getTier('windBlade') * 0.25
      );
    }
  },
  onGustBlast: (origin, dirX, dirY, dirZ) =>
    enemyManager.spawnGustBlast(origin, dirX, dirY, dirZ),
  onDodgeDust: (origin) => enemyManager.spawnDodgeDust(origin),
  onPlayerDamaged: (health, maxHealth) => {
    combatHud.syncHearts(health, maxHealth, 'damage');
    orbitCamera.addShake(0.24);
  },
  onPlayerDefeated: () => {
    stormBoss.abortFight();
    glideTrials.cancelTrial();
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
});

stormBoss.setHooks({
  onFightStarted: () => {
    glideTrials.cancelTrial();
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

const cosmeticPrefs = loadCosmeticPrefs();
let hadGoldenUnlock = questSystem.state.goldenTrail;
let hadSolarUnlock = landmarkPuzzles.state.solarCrownRaised;
let hadFrostUnlock = landmarkPuzzles.state.frostWingUnlocked;

const settingsModal = new SettingsModal(audio, {
  onSettingsChanged: (s) => {
    engine.setGraphicsQuality(s.quality);
    chunkManager.setGraphicsQuality(s.quality);
    atmosphere.setGraphicsQuality(s.quality);
    watchtower.setCastShadow(s.quality === 'high');
    orbitCamera.sensitivity = s.sensitivity;
    statsBadge.setVisible(s.showFpsBadge);
    nativeBridge.setHapticsEnabled(s.haptics);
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
});

const pauseMenu = new PauseMenu(audio, {
  onOpenSettings: () => {
    settingsModal.open();
  },
  onExitApp: () => {
    if (!nativeBridge.exitApp()) {
      pauseMenu.close();
    }
  },
});

nativeBridge.registerBackButton(() => {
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

chunkManager.prewarmAround(player.position.x, player.position.z);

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
    chunkManager.applySculptedPool('ruin', extractInstancedParts(ruinPillarRes.value, 3.6), false, true);
  }
  if (ruinArchRes.status === 'fulfilled') {
    chunkManager.applySculptedPool('ruin_arch', extractInstancedParts(ruinArchRes.value, 4.4), false, true);
  }

  campNpcs.applyCampPropModels({
    tent: tentRes.status === 'fulfilled' ? extractInstancedParts(tentRes.value, 2.45) : undefined,
    campfire:
      campfireRes.status === 'fulfilled'
        ? extractInstancedParts(campfireRes.value, 1.15, { emissiveFire: true })
        : undefined,
    crate: crateRes.status === 'fulfilled' ? extractInstancedParts(crateRes.value, 0.88) : undefined,
  });

  if (chestRes.status === 'fulfilled') {
    treasureChests.applyLoadedModel(chestRes.value);
  }
}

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
let lastNightIconState = false;

const getTrialGatePos = (
  id: 'watchtower_plunge' | 'canyon_run' | 'frostpeak_descent',
  out: THREE.Vector3
): boolean => glideTrials.getGatePosition(id, out);

engine.start((dt, elapsed) => {
  const paused =
    worldMap.isOpen() ||
    questSystem.isDialogueOpen() ||
    settingsModal.isOpen() ||
    pauseMenu.isOpen() ||
    forgeModal.isOpen() ||
    journalModal.isOpen() ||
    victoryModal.isOpen();

  // Victory Sunrise Watchtower Orbit Cutscene timer
  const inVictoryCutscene = victoryCutsceneTimer > 0;
  if (!paused && inVictoryCutscene) {
    victoryCutsceneTimer = Math.max(0, victoryCutsceneTimer - dt);
    if (victoryCutsceneTimer === 0 && pendingVictoryStats) {
      const stats = pendingVictoryStats;
      pendingVictoryStats = null;
      victoryModal.open(stats);
    }
  }

  // Tactile 35ms hit-stop micro-pause on melee impacts without dropping frame renders
  let simDt = dt;
  if (!paused && hitStopTimer > 0) {
    hitStopTimer = Math.max(0, hitStopTimer - dt);
    simDt = dt * 0.06;
  }

  if (!paused) {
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
        watchtower,
        chunkManager,
        campNpcs,
        biomeLandmarks,
        landmarkPuzzles,
        waterEffects,
        audio,
        simDt,
        elapsed,
        resolveDynamicCollisions,
        bossUpdraftLift
      );
      storyManager.update(player.position, watchtower.worldPosition.y);
    }
    orbitCamera.update(engine.camera, player.position, player.isGliding, player.isDashing, dt);
  }

  // Feed Storm Guardian twilight storm tint & lightning sky flashes into DayNightCycle (zero PointLights)
  dayNight.setStormState(stormBoss.getStormSkyTarget(), stormBoss.getSkyFlashIntensity());
  dayNight.update(
    dt,
    engine.skyUniforms,
    engine.sunLight,
    engine.hemiLight,
    engine.sunDirection,
    engine.fog,
    engine.scene.background as THREE.Color,
    engine.waterUniforms.uFogColor.value,
    engine.camera.position
  );
  const nf = dayNight.nightFactor;

  // Detect player biome for discovery banner, fog tint, snowfall, and wind pitch
  const biome = getBiomeAt(player.position.x, player.position.z);
  regionBanner.update(biome, (discoveredBiome) => {
    audio.playFastTravel();
    if (discoveredBiome === 'sunstone') campNpcs.discoverCampfire('sunstone');
    else if (discoveredBiome === 'frostpeak') campNpcs.discoverCampfire('frostpeak');
  });

  if (!stormBoss.isActive()) {
    if (biome === 'sunstone' && nf < 0.7) {
      engine.fog.color.lerp(sunFogTint, 0.25 * (1 - nf));
      (engine.scene.background as THREE.Color).copy(engine.fog.color);
      engine.waterUniforms.uFogColor.value.copy(engine.fog.color);
    } else if (biome === 'frostpeak' && nf < 0.7) {
      engine.fog.color.lerp(frostFogTint, 0.35 * (1 - nf));
      (engine.scene.background as THREE.Color).copy(engine.fog.color);
      engine.waterUniforms.uFogColor.value.copy(engine.fog.color);
    }
  }

  if (timeToggleBtn) {
    const showMoon = nf > 0.45;
    if (showMoon !== lastNightIconState) {
      lastNightIconState = showMoon;
      timeToggleBtn.classList.toggle('is-night', showMoon);
    }
  }

  chunkManager.syncFogColor(engine.fog.color);
  engine.followTarget(player.position);
  chunkManager.update(player.position, elapsed);
  watchtower.update(player.position, elapsed, nf);
  campNpcs.update(player.position, engine.camera, dt, elapsed, nf);
  biomeLandmarks.update(player.position, elapsed, nf);
  landmarkPuzzles.update(player.position, dt, elapsed, nf, paused);
  treasureChests.update(player.position, dt, elapsed, paused || player.isRespawning || stormBoss.isActive());
  enemyManager.update(player.position, player.getFacingYaw(), engine.camera, simDt, elapsed, paused);
  stormBoss.update(player.position, simDt, elapsed, paused);
  stormBoss.updateSealPrompt(
    player.position,
    watchtower.worldPosition.y,
    storyManager.state.stormSealAwakened,
    storyManager.state.bossDefeated,
    paused || player.isRespawning || inVictoryCutscene || glideTrials.isActive()
  );
  glideTrials.update(
    player.position,
    player.isGrounded,
    simDt,
    elapsed,
    paused || player.isRespawning || inVictoryCutscene || stormBoss.isActive()
  );
  atmosphere.setEnvironment(nf, biome);
  atmosphere.update(player.position, dt, elapsed);
  windShards.update(player.position, orbitCamera.yaw, dt, elapsed, nf);
  waterEffects.update(dt);

  const uiBusy = paused || player.isRespawning || inVictoryCutscene || stormBoss.isActive() || glideTrials.isActive();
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

  // Subtle swirling wind shimmer near Watchtower + biome ambient wind pitch
  const tdx = player.position.x - watchtower.worldPosition.x;
  const tdz = player.position.z - watchtower.worldPosition.z;
  const towerDist = Math.hypot(tdx, tdz);
  const nearTowerFactor = towerDist < 18 ? 1 - towerDist / 18 : 0;
  const biomeFreqOffset = biome === 'frostpeak' ? 140 : biome === 'sunstone' ? -55 : 0;
  audio.updateAmbience(player.position.y, player.isGliding, nearTowerFactor, elapsed, biomeFreqOffset);

  const hasShard = windShards.getNearestUncollected(player.position, nearestShardPos);

  sideQuestScratch.elowen = questSystem.state.elowen;
  sideQuestScratch.rowan = questSystem.state.rowan;
  sideQuestScratch.sol = questSystem.state.sol;
  sideQuestScratch.shards = windShards.getCollectedCount();
  sideQuestScratch.bestGlide = questSystem.getBestGlideSeconds();

  let trackedInfo: { label: string; color: string } | null = null;
  if (glideTrials.isActive()) {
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
      getTrialGatePos
    );
  }

  touchControls.syncActionState(!player.isGrounded, player.isGliding);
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
  statsBadge.update(engine.renderer, chunkManager.getActiveChunkCount(), dt);
});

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
import { nativeBridge } from './native/NativeBridge';
import * as THREE from 'three';

nativeBridge.init();

const COSMETICS_STORAGE_KEY = 'windcrest_cosmetics_v1';

interface CosmeticPrefs {
  trailStyle: GliderTrailStyle;
  frostWingEnabled: boolean;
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
      };
    }
  } catch {
    // Ignore storage errors
  }
  return { trailStyle: 'wind', frostWingEnabled: false };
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
const player = new PlayerController(engine.scene, textures.contactShadowMap);

const input = new InputManager(canvas);
const touchControls = new TouchControls(input);
const orbitCamera = new OrbitCamera();

const compass = new Compass();
const statsBadge = new StatsBadge();
const staminaRing = new StaminaRing();
const regionBanner = new RegionBanner();
const questSystem = new QuestSystem(campNpcs, audio);
const worldMap = new WorldMap(
  windShards,
  campNpcs,
  audio,
  (b) => regionBanner.isDiscovered(b),
  (x, y, z) => {
    chunkManager.prewarmAround(x, z);
    player.teleportTo(x, y, z);
    engine.followTarget(player.position);
  }
);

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

  // Guard saved preference against locked cosmetics (e.g. fresh/partial save)
  if (cosmeticPrefs.trailStyle === 'solar' && !solarUnlocked) {
    cosmeticPrefs.trailStyle = goldenUnlocked ? 'golden' : 'wind';
  } else if (cosmeticPrefs.trailStyle === 'golden' && !goldenUnlocked) {
    cosmeticPrefs.trailStyle = solarUnlocked ? 'solar' : 'wind';
  }
  const activeFrost = frostUnlocked && cosmeticPrefs.frostWingEnabled;

  player.mesh.setTrailStyle(cosmeticPrefs.trailStyle);
  player.mesh.setFrostWingAccent(activeFrost);
  settingsModal.syncCosmetics({
    goldenTrail: goldenUnlocked,
    solarTrail: solarUnlocked,
    frostWing: frostUnlocked,
    activeTrail: cosmeticPrefs.trailStyle,
    frostWingEnabled: activeFrost,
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
  const [adventurerRes, pineRes, rockRes, bushRes] = await Promise.allSettled([
    assetLoader.loadGLB('adventurer.glb'),
    assetLoader.loadGLB('pine.glb'),
    assetLoader.loadGLB('rock.glb'),
    assetLoader.loadGLB('bush.glb'),
  ]);

  if (adventurerRes.status === 'fulfilled') {
    campNpcs.applyLoadedModel(adventurerRes.value.scene, adventurerRes.value.animations);
    player.mesh.applyLoadedModel(adventurerRes.value.scene, adventurerRes.value.animations);
  } else {
    console.warn('Using fallback explorer mesh:', adventurerRes.reason);
  }

  if (pineRes.status === 'fulfilled') {
    const parts = extractInstancedParts(pineRes.value, 6.2, { isFoliage: false });
    chunkManager.applySculptedPool('tree', parts, true, true);
  } else {
    console.warn('Using fallback tree mesh:', pineRes.reason);
  }

  if (rockRes.status === 'fulfilled') {
    const parts = extractInstancedParts(rockRes.value, 1.45, { isFoliage: false });
    chunkManager.applySculptedPool('boulder', parts, false, true);
  } else {
    console.warn('Using fallback boulder mesh:', rockRes.reason);
  }

  if (bushRes.status === 'fulfilled') {
    const parts = extractInstancedParts(bushRes.value, 1.25, { isFoliage: true });
    chunkManager.applySculptedPool('bush', parts, false, true);
  } else {
    console.warn('Using fallback bush mesh:', bushRes.reason);
  }
}

void loadSculptedAssets();

// Pre-allocated scratch objects (zero allocations in animation loop)
const lookDelta = { x: 0, y: 0 };
const nearestShardPos = new THREE.Vector3();
const sunFogTint = new THREE.Color(0xe6b482);
const frostFogTint = new THREE.Color(0xc8dce8);
let lastNightIconState = false;

engine.start((dt, elapsed) => {
  const paused =
    worldMap.isOpen() ||
    questSystem.isDialogueOpen() ||
    settingsModal.isOpen() ||
    pauseMenu.isOpen();

  if (!paused) {
    input.update();
    input.consumeLookDelta(lookDelta);
    if (lookDelta.x !== 0 || lookDelta.y !== 0) {
      orbitCamera.applyLookDelta(lookDelta.x, lookDelta.y);
    }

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
      dt,
      elapsed
    );
    orbitCamera.update(engine.camera, player.position, player.isGliding, player.isDashing, dt);
  }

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
  regionBanner.update(biome, () => audio.playFastTravel());

  if (biome === 'sunstone' && nf < 0.7) {
    engine.fog.color.lerp(sunFogTint, 0.25 * (1 - nf));
    (engine.scene.background as THREE.Color).copy(engine.fog.color);
    engine.waterUniforms.uFogColor.value.copy(engine.fog.color);
  } else if (biome === 'frostpeak' && nf < 0.7) {
    engine.fog.color.lerp(frostFogTint, 0.35 * (1 - nf));
    (engine.scene.background as THREE.Color).copy(engine.fog.color);
    engine.waterUniforms.uFogColor.value.copy(engine.fog.color);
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
  atmosphere.setEnvironment(nf, biome);
  atmosphere.update(player.position, dt, elapsed);
  windShards.update(player.position, orbitCamera.yaw, dt, elapsed, nf);
  waterEffects.update(dt);

  const nearbyNpc = campNpcs.getNearbyNpc(player.position, 4.5);
  questSystem.update(
    nearbyNpc,
    windShards.getCollectedCount(),
    windShards.total,
    player.currentGlideDuration,
    landmarkPuzzles.getLitBrazierCount()
  );
  worldMap.renderIfOpen(player.position, orbitCamera.yaw);

  // Subtle swirling wind shimmer near Watchtower + biome ambient wind pitch
  const tdx = player.position.x - watchtower.worldPosition.x;
  const tdz = player.position.z - watchtower.worldPosition.z;
  const towerDist = Math.hypot(tdx, tdz);
  const nearTowerFactor = towerDist < 18 ? 1 - towerDist / 18 : 0;
  const biomeFreqOffset = biome === 'frostpeak' ? 140 : biome === 'sunstone' ? -55 : 0;
  audio.updateAmbience(player.position.y, player.isGliding, nearTowerFactor, elapsed, biomeFreqOffset);

  const hasShard = windShards.getNearestUncollected(player.position, nearestShardPos);

  touchControls.syncActionState(!player.isGrounded, player.isGliding);
  staminaRing.update(player.stamina, player.isExhausted);
  compass.update(
    player.position,
    watchtower.worldPosition,
    hasShard ? nearestShardPos : null,
    orbitCamera.yaw,
    dt
  );
  statsBadge.update(engine.renderer, chunkManager.getActiveChunkCount(), dt);
});

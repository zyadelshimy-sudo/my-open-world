import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { freezeStaticObject } from '../core/GeometryMerge';
import { type ProceduralTextureSet } from '../core/ProceduralTextures';
import { SHRINE_STORAGE_KEY } from '../core/SaveManager';
import {
  getBiomeAt,
  getTerrainHeight,
  getTerrainSlope,
  WATER_LEVEL,
  type BiomeId,
} from '../world/TerrainNoise';
import { AudioManager } from '../audio/AudioManager';
import { nativeBridge } from '../native/NativeBridge';
import { type ContactShadows } from '../world/ContactShadows';
import {
  pointToSegmentDistSq,
  type PlayerAbilityId,
  type RelicId,
  type ShrineChamber,
  type ShrineId,
  type ShrineRecord,
  type ShrineRelicModifiers,
  type ShrineSaveState,
} from './ShrineTypes';
import { SkywardGaleShrine } from './SkywardGaleShrine';
import { RefractedLightShrine } from './RefractedLightShrine';
import { EndlessFrostShrine } from './EndlessFrostShrine';

export const PORTAL_FOOTPRINT_RADIUS = 6.0;
export const PORTAL_MIN_ELEVATION = WATER_LEVEL + 2.5;
export const PORTAL_MAX_SLOPE = 0.22;
export const PORTAL_MAX_HEIGHT_SPREAD = 1.25;
export const PORTAL_MIN_LANDMARK_DIST = 24.0;
export const PORTAL_CULL_DIST_SQ = 75 * 75;
export const PORTAL_INTERACT_DIST = 4.6;
export const PORTAL_DISCOVER_DIST = 26.0;

// Permanent Relic Named Constants (computed purely from owned Relics on load — never mutate base stats!)
export const GALE_CREST_JUMP_HEIGHT_BONUS = 0.20;
export const GALE_CREST_GRAPPLE_CD_MULT = 0.60;
export const GALE_CREST_GRAPPLE_SPEED_MULT = 1.15;
export const SOLAR_PRISM_BOW_DMG_MULT = 1.30;
export const SOLAR_PRISM_BOW_CHARGE_MULT = 1.35;
export const AEGIS_FROST_EXTRA_HEARTS = 1;
export const AEGIS_CHILL_DURATION = 3.0;
export const AEGIS_CHILL_SPEED_MULT = 0.55;

const ABILITY_LABELS: Record<PlayerAbilityId, string> = {
  wind_hook: 'Wind-Hook Grapple',
  glide: 'Glider',
  sun_bow: 'Sun Bow',
  wind_blade: 'Wind Blade',
  frost_staff: 'Frost Staff',
};

export interface ShrineDefinition {
  id: ShrineId;
  name: string;
  biome: BiomeId;
  relicId: RelicId;
  relicName: string;
  relicEffect: string;
  essenceReward: number;
  requiredAbilities: readonly PlayerAbilityId[];
  seedX: number;
  seedZ: number;
  portalColorHex: number;
  stoneKind: 'watchtower' | 'sunstone' | 'cliff';
}

export const SHRINE_DEFINITIONS: readonly ShrineDefinition[] = [
  {
    id: 'skyward_gale',
    name: 'Shrine of the Skyward Gale',
    biome: 'emerald',
    relicId: 'gale_crest',
    relicName: 'Gale Crest',
    relicEffect: '+20% Double-Jump height, faster Wind-Hook recharge & zip speed',
    essenceReward: 100,
    requiredAbilities: ['wind_hook', 'glide'],
    seedX: -48,
    seedZ: 22,
    portalColorHex: 0x4ef5e6,
    stoneKind: 'watchtower',
  },
  {
    id: 'refracted_light',
    name: 'Shrine of Refracted Light',
    biome: 'sunstone',
    relicId: 'solar_prism',
    relicName: 'Solar Prism',
    relicEffect: '+30% Sun Bow damage, +35% faster arrow charge',
    essenceReward: 100,
    requiredAbilities: ['sun_bow'],
    seedX: 116,
    seedZ: 122,
    portalColorHex: 0xffd25c,
    stoneKind: 'sunstone',
  },
  {
    id: 'endless_frost',
    name: 'Shrine of Endless Frost',
    biome: 'frostpeak',
    relicId: 'aegis_of_frost',
    relicName: 'Aegis of Frost',
    relicEffect: '+1 Max Heart, Wind Blade frost-chill slow (3.0s)',
    essenceReward: 120,
    requiredAbilities: ['wind_blade', 'frost_staff'],
    seedX: -82,
    seedZ: -162,
    portalColorHex: 0x7de4ff,
    stoneKind: 'cliff',
  },
];

export interface ShrinePortalSite {
  def: ShrineDefinition;
  x: number;
  y: number;
  z: number;
  yaw: number;
  maxSlope: number;
  heightSpread: number;
  exitX: number;
  exitY: number;
  exitZ: number;
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  veilMat: THREE.MeshBasicMaterial;
}

export interface ShrineManagerCallbacks {
  hasAbility: (ability: PlayerAbilityId) => boolean;
  onEnterChamber: (chamber: ShrineChamber) => void;
  onExitChamber: (portalPos: { x: number; y: number; z: number; yaw: number }) => void;
  onCheckpointRespawn: (x: number, y: number, z: number, yaw: number) => void;
  onRelicStateChanged: (healDelta: boolean) => void;
  onEssenceReward: (amount: number) => void;
  onToast: (title: string, subtitle: string, isFrost?: boolean) => void;
  onFlushSave: () => void;
  onDamagePlayer: (amount: number, srcX: number, srcZ: number) => void;
  onHitStop: (seconds: number, shake: number) => void;
  getMeleeDamageMultiplier: () => number;
  getWindBladeRangeBonus: () => number;
}

function makeDefaultSave(): ShrineSaveState {
  return {
    shrines: {
      skyward_gale: { discovered: false, cleared: false, relicClaimed: false, essenceClaimed: false },
      refracted_light: { discovered: false, cleared: false, relicClaimed: false, essenceClaimed: false },
      endless_frost: { discovered: false, cleared: false, relicClaimed: false, essenceClaimed: false },
    },
    activePortalOnExit: null,
  };
}

function findFlatShrineSite(
  seedX: number,
  seedZ: number,
  targetBiome: BiomeId,
  forbiddenZones: Array<{ x: number; z: number; radius: number }>
): { x: number; y: number; z: number; maxSlope: number; heightSpread: number } {
  const sampleSite = (cx: number, cz: number) => {
    const centerH = getTerrainHeight(cx, cz);
    if (centerH < PORTAL_MIN_ELEVATION) return null;
    if (getBiomeAt(cx, cz) !== targetBiome) return null;
    for (const fz of forbiddenZones) {
      if (Math.hypot(cx - fz.x, cz - fz.z) < Math.max(PORTAL_MIN_LANDMARK_DIST, fz.radius + PORTAL_FOOTPRINT_RADIUS + 4)) {
        return null;
      }
    }
    let minH = centerH;
    let maxH = centerH;
    let maxSlope = getTerrainSlope(cx, cz);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const sx = cx + Math.cos(a) * PORTAL_FOOTPRINT_RADIUS;
      const sz = cz + Math.sin(a) * PORTAL_FOOTPRINT_RADIUS;
      const h = getTerrainHeight(sx, sz);
      if (h < PORTAL_MIN_ELEVATION) return null;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const sl = getTerrainSlope(sx, sz);
      if (sl > maxSlope) maxSlope = sl;
    }
    const spread = maxH - minH;
    if (maxSlope > PORTAL_MAX_SLOPE || spread > PORTAL_MAX_HEIGHT_SPREAD) return null;
    return { x: cx, y: centerH, z: cz, maxSlope, heightSpread: spread };
  };

  const direct = sampleSite(seedX, seedZ);
  if (direct) return direct;

  for (let r = 4; r <= 76; r += 4) {
    const steps = Math.max(12, Math.floor(r * 0.7));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const hit = sampleSite(seedX + Math.cos(a) * r, seedZ + Math.sin(a) * r);
      if (hit) return hit;
    }
  }

  // Fallback: relax slope/spread slightly while strictly remaining dry and clear of landmarks
  let best: { x: number; y: number; z: number; maxSlope: number; heightSpread: number } | null = null;
  let bestScore = Infinity;
  for (let r = 0; r <= 72; r += 6) {
    const steps = r === 0 ? 1 : 16;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const cx = seedX + Math.cos(a) * r;
      const cz = seedZ + Math.sin(a) * r;
      const h = getTerrainHeight(cx, cz);
      if (h < PORTAL_MIN_ELEVATION || getBiomeAt(cx, cz) !== targetBiome) continue;
      let tooClose = false;
      for (const fz of forbiddenZones) {
        if (Math.hypot(cx - fz.x, cz - fz.z) < PORTAL_MIN_LANDMARK_DIST) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      let minH = h;
      let maxH = h;
      let maxSlope = getTerrainSlope(cx, cz);
      for (let j = 0; j < 8; j++) {
        const aj = (j / 8) * Math.PI * 2;
        const sh = getTerrainHeight(cx + Math.cos(aj) * PORTAL_FOOTPRINT_RADIUS, cz + Math.sin(aj) * PORTAL_FOOTPRINT_RADIUS);
        if (sh < minH) minH = sh;
        if (sh > maxH) maxH = sh;
        const sl = getTerrainSlope(cx + Math.cos(aj) * PORTAL_FOOTPRINT_RADIUS, cz + Math.sin(aj) * PORTAL_FOOTPRINT_RADIUS);
        if (sl > maxSlope) maxSlope = sl;
      }
      const spread = maxH - minH;
      const score = spread * 2.0 + maxSlope * 5.0 + r * 0.02;
      if (score < bestScore) {
        bestScore = score;
        best = { x: cx, y: h, z: cz, maxSlope, heightSpread: spread };
      }
    }
  }
  return best ?? { x: seedX, y: Math.max(PORTAL_MIN_ELEVATION, getTerrainHeight(seedX, seedZ)), z: seedZ, maxSlope: 0.25, heightSpread: 1.5 };
}

function buildPortalStoneGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const dummy = new THREE.Object3D();
  const addBox = (x: number, y: number, z: number, w: number, h: number, d: number, rz = 0) => {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, 0, rz);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    g.applyMatrix4(dummy.matrix);
    parts.push(g);
  };
  const plinth = new THREE.CylinderGeometry(4.0, 4.45, 0.75, 8).toNonIndexed();
  plinth.translate(0, 0.12, 0);
  parts.push(plinth);
  addBox(-1.95, 2.35, 0, 1.05, 4.1, 1.15);
  addBox(1.95, 2.35, 0, 1.05, 4.1, 1.15);
  addBox(0, 4.55, 0, 5.2, 0.85, 1.35);
  addBox(-2.25, 4.1, 0, 0.55, 0.85, 1.45, 0.35);
  addBox(2.25, 4.1, 0, 0.55, 0.85, 1.45, -0.35);

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('Failed to build Shrine portal stone geometry');
  merged.computeVertexNormals();
  return merged;
}

export class ShrineManager {
  public readonly portals: ShrinePortalSite[] = [];
  private readonly saveState: ShrineSaveState;
  private readonly openWorldGroup: THREE.Object3D;
  private readonly chamberRoot: THREE.Group;
  private readonly textures: ProceduralTextureSet;
  private readonly audio: AudioManager;
  private readonly callbacks: ShrineManagerCallbacks;

  private readonly fadeEl: HTMLElement | null;
  private readonly hudEl: HTMLElement | null;
  private readonly hudTitleEl: HTMLElement | null;
  private readonly hudSubEl: HTMLElement | null;
  private readonly enterBtn: HTMLButtonElement | null;
  private readonly interactBtn: HTMLButtonElement | null;
  private readonly exitBtn: HTMLButtonElement | null;

  private activeChamber: ShrineChamber | null = null;
  private activePortal: ShrinePortalSite | null = null;
  private nearbyPortal: ShrinePortalSite | null = null;
  private transitionBusy = false;
  private lastHudTitle = '';
  private lastHudSub = '';
  private playerPosRef: THREE.Vector3 | null = null;
  private customChamberBuilders = new Map<ShrineId, () => ShrineChamber>();

  public setPlayerPosRef(pos: THREE.Vector3): void {
    this.playerPosRef = pos;
  }

  constructor(
    openWorldGroup: THREE.Object3D,
    chamberRoot: THREE.Group,
    textures: ProceduralTextureSet,
    audio: AudioManager,
    forbiddenZones: Array<{ x: number; z: number; radius: number }>,
    callbacks: ShrineManagerCallbacks
  ) {
    this.openWorldGroup = openWorldGroup;
    this.chamberRoot = chamberRoot;
    this.textures = textures;
    this.audio = audio;
    this.callbacks = callbacks;
    this.saveState = this.loadState();

    this.fadeEl = document.getElementById('shrine-fade');
    this.hudEl = document.getElementById('shrine-hud');
    this.hudTitleEl = document.getElementById('shrine-hud-title');
    this.hudSubEl = document.getElementById('shrine-hud-sub');
    this.enterBtn = document.getElementById('btn-enter-shrine') as HTMLButtonElement | null;
    this.interactBtn = document.getElementById('btn-shrine-interact') as HTMLButtonElement | null;
    this.exitBtn = document.getElementById('btn-exit-shrine') as HTMLButtonElement | null;

    // Build all 3 biome portals (2 meshes per portal: 1 PBR stone arch + 1 emissive veil/ring)
    const stoneGeom = buildPortalStoneGeometry();
    const veilGeom = new THREE.PlaneGeometry(2.85, 3.65);
    const ringGeom = new THREE.TorusGeometry(1.42, 0.11, 6, 20);

    for (const def of SHRINE_DEFINITIONS) {
      const site = findFlatShrineSite(def.seedX, def.seedZ, def.biome, forbiddenZones);
      // Face toward spawn / landmark center so the arch reads clearly on approach
      const yaw = Math.atan2(-site.x, -site.z);
      const group = new THREE.Group();
      group.position.set(site.x, site.y - 0.18, site.z);
      group.rotation.y = yaw;

      const stoneMap =
        def.stoneKind === 'sunstone'
          ? textures.sunstoneMap
          : def.stoneKind === 'cliff'
            ? textures.cliffMap
            : textures.stoneMap;
      const stoneNormal =
        def.stoneKind === 'sunstone'
          ? textures.sunstoneNormal
          : def.stoneKind === 'cliff'
            ? textures.cliffNormal
            : textures.stoneNormal;
      const stoneAoRough =
        def.stoneKind === 'sunstone'
          ? textures.sunstoneAoRough
          : def.stoneKind === 'cliff'
            ? textures.cliffAoRough
            : textures.stoneAoRough;
      const stoneMat = new THREE.MeshStandardMaterial({
        map: stoneMap,
        normalMap: stoneNormal,
        aoMap: stoneAoRough,
        roughnessMap: stoneAoRough,
        roughness: 0.92,
        metalness: 0.0,
      });
      const stoneMesh = new THREE.Mesh(stoneGeom, stoneMat);
      stoneMesh.receiveShadow = true;
      stoneMesh.castShadow = false;
      freezeStaticObject(stoneMesh);
      group.add(stoneMesh);

      const rec = this.saveState.shrines[def.id];
      const veilMat = new THREE.MeshBasicMaterial({
        color: rec.cleared ? 0x67f59c : def.portalColorHex,
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const veilMesh = new THREE.Mesh(veilGeom, veilMat);
      veilMesh.position.set(0, 2.25, 0);
      group.add(veilMesh);

      const ringMat = new THREE.MeshBasicMaterial({
        color: rec.cleared ? 0x7effb2 : def.portalColorHex,
        transparent: true,
        opacity: 0.94,
        toneMapped: false,
      });
      const ringMesh = new THREE.Mesh(ringGeom, ringMat);
      ringMesh.position.set(0, 2.35, 0.06);
      group.add(ringMesh);

      group.visible = false;
      this.openWorldGroup.add(group);

      const fwdX = Math.sin(yaw);
      const fwdZ = Math.cos(yaw);
      const exitX = site.x + fwdX * 5.8;
      const exitZ = site.z + fwdZ * 5.8;
      const exitY = Math.max(PORTAL_MIN_ELEVATION - 1.5, getTerrainHeight(exitX, exitZ));

      this.portals.push({
        def,
        x: site.x,
        y: site.y,
        z: site.z,
        yaw,
        maxSlope: Math.round(site.maxSlope * 1000) / 1000,
        heightSpread: Math.round(site.heightSpread * 1000) / 1000,
        exitX,
        exitY,
        exitZ,
        group,
        ringMat,
        veilMat,
      });
    }

    // Wire built-in Shrine 1 builder (Phases 4 & 5 register Refracted Light & Endless Frost)
    this.registerChamberBuilder('skyward_gale', () => new SkywardGaleShrine(this.textures, this.audio, {
      alreadyCleared: this.saveState.shrines.skyward_gale.relicClaimed,
      onClaimRelic: () => this.claimShrineReward('skyward_gale'),
      onRequestExit: () => void this.exitShrine(),
      onFallRespawn: (x, y, z, yaw) => {
        this.callbacks.onCheckpointRespawn(x, y, z, yaw);
      },
    }));

    this.registerChamberBuilder('refracted_light', () => new RefractedLightShrine(this.textures, this.audio, {
      alreadyCleared: this.saveState.shrines.refracted_light.relicClaimed,
      onClaimRelic: () => this.claimShrineReward('refracted_light'),
      onRequestExit: () => void this.exitShrine(),
    }));

    this.registerChamberBuilder('endless_frost', () => new EndlessFrostShrine(this.textures, this.audio, {
      alreadyCleared: this.saveState.shrines.endless_frost.relicClaimed,
      hasBladeFrostChill: () => this.saveState.shrines.endless_frost.relicClaimed,
      getMeleeDamageMultiplier: () => this.callbacks.getMeleeDamageMultiplier(),
      getWindBladeRangeBonus: () => this.callbacks.getWindBladeRangeBonus(),
      onDamagePlayer: (amount, srcX, srcZ) => this.callbacks.onDamagePlayer(amount, srcX, srcZ),
      onHitStop: (seconds, shake) => this.callbacks.onHitStop(seconds, shake),
      onClaimRelic: () => this.claimShrineReward('endless_frost'),
      onRequestExit: () => void this.exitShrine(),
    }));

    this.enterBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.triggerPortalEntry();
    });
    this.interactBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.triggerChamberInteract();
    });
    this.exitBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.exitShrine();
    });
  }

  public registerChamberBuilder(id: ShrineId, builder: () => ShrineChamber): void {
    this.customChamberBuilders.set(id, builder);
  }

  public consumeMidShrineRecoveryPortal(): { x: number; y: number; z: number; yaw: number } | null {
    const id = this.saveState.activePortalOnExit;
    if (!id) return null;
    this.saveState.activePortalOnExit = null;
    this.saveStateNow();
    const portal = this.portals.find((p) => p.def.id === id);
    if (!portal) return null;
    return { x: portal.exitX, y: portal.exitY, z: portal.exitZ, yaw: portal.yaw };
  }

  public getClearZones(): Array<{ x: number; z: number; radius: number }> {
    return this.portals.map((p) => ({ x: p.x, z: p.z, radius: 11.5 }));
  }

  public isInShrine(): boolean {
    return this.activeChamber !== null;
  }

  public getActiveChamber(): ShrineChamber | null {
    return this.activeChamber;
  }

  public getActiveShrineId(): ShrineId | null {
    return this.activeChamber?.id ?? null;
  }

  public getSaveState(): ShrineSaveState {
    return this.saveState;
  }

  public getShrinesClearedCount(): number {
    let n = 0;
    for (const def of SHRINE_DEFINITIONS) {
      if (this.saveState.shrines[def.id].cleared) n++;
    }
    return n;
  }

  public getRelicModifiers(): ShrineRelicModifiers {
    const gale = this.saveState.shrines.skyward_gale.relicClaimed;
    const solar = this.saveState.shrines.refracted_light.relicClaimed;
    const aegis = this.saveState.shrines.endless_frost.relicClaimed;
    return {
      doubleJumpVelMultiplier: gale ? Math.sqrt(1 + GALE_CREST_JUMP_HEIGHT_BONUS) : 1.0,
      grappleCooldownMultiplier: gale ? GALE_CREST_GRAPPLE_CD_MULT : 1.0,
      grappleSpeedMultiplier: gale ? GALE_CREST_GRAPPLE_SPEED_MULT : 1.0,
      bowDamageMultiplier: solar ? SOLAR_PRISM_BOW_DMG_MULT : 1.0,
      bowChargeSpeedMultiplier: solar ? SOLAR_PRISM_BOW_CHARGE_MULT : 1.0,
      maxHeartsBonus: aegis ? AEGIS_FROST_EXTRA_HEARTS : 0,
      bladeFrostChill: aegis,
    };
  }

  public getMapSummaries(): Array<{
    id: ShrineId;
    name: string;
    biome: BiomeId;
    x: number;
    y: number;
    z: number;
    discovered: boolean;
    cleared: boolean;
  }> {
    return this.portals.map((p) => {
      const rec = this.saveState.shrines[p.def.id];
      return {
        id: p.def.id,
        name: p.def.name,
        biome: p.def.biome,
        x: p.exitX,
        y: p.exitY,
        z: p.exitZ,
        discovered: rec.discovered,
        cleared: rec.cleared,
      };
    });
  }

  public getRelicSummaries(): Array<{
    id: RelicId;
    name: string;
    shrine: string;
    effect: string;
    claimed: boolean;
  }> {
    return SHRINE_DEFINITIONS.map((def) => ({
      id: def.relicId,
      name: def.relicName,
      shrine: def.name,
      effect: def.relicEffect,
      claimed: this.saveState.shrines[def.id].relicClaimed,
    }));
  }

  public getMissingAbilityForShrine(id: ShrineId): string | null {
    const def = SHRINE_DEFINITIONS.find((d) => d.id === id);
    if (!def) return null;
    for (const ab of def.requiredAbilities) {
      if (!this.callbacks.hasAbility(ab)) {
        return ABILITY_LABELS[ab];
      }
    }
    return null;
  }

  public triggerPortalEntry(): void {
    if (!this.nearbyPortal || this.transitionBusy || this.activeChamber) return;
    const id = this.nearbyPortal.def.id;
    const missing = this.getMissingAbilityForShrine(id);
    if (missing) {
      this.callbacks.onToast('Ability Required', `Requires ${missing} to enter`, false);
      return;
    }
    void this.enterShrine(id);
  }

  public triggerChamberInteract(playerPos?: THREE.Vector3): void {
    if (!this.activeChamber || this.transitionBusy) return;
    const pos = playerPos ?? this.playerPosRef;
    if (pos) {
      this.activeChamber.interact(pos);
    }
  }

  public async enterShrine(id: ShrineId): Promise<boolean> {
    if (this.transitionBusy || this.activeChamber) return false;
    const portal = this.portals.find((p) => p.def.id === id);
    const builder = this.customChamberBuilders.get(id);
    if (!portal || !builder) {
      this.callbacks.onToast('Shrine Sealed', 'This ancient chamber is still awakening', false);
      return false;
    }
    const missing = this.getMissingAbilityForShrine(id);
    if (missing) {
      this.callbacks.onToast('Ability Required', `Requires ${missing} to enter`, false);
      return false;
    }

    this.transitionBusy = true;
    this.hideAllPrompts();
    this.audio.ensureUnlocked();
    this.audio.playFastTravel();
    this.setFade(true);
    await this.waitMs(220);

    // Mark discovered on enter
    if (!this.saveState.shrines[id].discovered) {
      this.saveState.shrines[id].discovered = true;
    }
    this.saveState.activePortalOnExit = id;
    this.saveStateNow();

    const chamber = builder();
    this.activeChamber = chamber;
    this.activePortal = portal;
    this.chamberRoot.add(chamber.root);
    this.callbacks.onEnterChamber(chamber);
    this.syncHud(true);

    await this.waitFrames(2);
    this.setFade(false);
    this.transitionBusy = false;
    return true;
  }

  public async exitShrine(): Promise<void> {
    if (this.transitionBusy || !this.activeChamber || !this.activePortal) return;
    this.transitionBusy = true;
    this.hideAllPrompts();
    this.audio.playFastTravel();
    this.setFade(true);
    await this.waitMs(220);

    const returnPortal = this.activePortal;
    this.chamberRoot.remove(this.activeChamber.root);
    this.activeChamber.dispose();
    this.activeChamber = null;
    this.activePortal = null;

    this.saveState.activePortalOnExit = null;
    this.saveStateNow();

    if (this.hudEl) this.hudEl.hidden = true;
    this.callbacks.onExitChamber({
      x: returnPortal.exitX,
      y: returnPortal.exitY,
      z: returnPortal.exitZ,
      yaw: returnPortal.yaw + 0.85,
    });

    await this.waitFrames(2);
    this.setFade(false);
    this.transitionBusy = false;
  }

  public exitShrineImmediate(): void {
    if (!this.activeChamber || !this.activePortal) return;
    const returnPortal = this.activePortal;
    this.hideAllPrompts();
    this.setFade(false);
    this.chamberRoot.remove(this.activeChamber.root);
    this.activeChamber.dispose();
    this.activeChamber = null;
    this.activePortal = null;
    this.transitionBusy = false;
    this.saveState.activePortalOnExit = null;
    this.saveStateNow();
    if (this.hudEl) this.hudEl.hidden = true;
    this.callbacks.onExitChamber({
      x: returnPortal.exitX,
      y: returnPortal.exitY,
      z: returnPortal.exitZ,
      yaw: returnPortal.yaw + 0.85,
    });
  }

  public async restartActiveShrine(): Promise<void> {
    if (this.transitionBusy || !this.activeChamber || !this.activePortal) return;
    this.transitionBusy = true;
    const id = this.activeChamber.id;
    const builder = this.customChamberBuilders.get(id);
    if (!builder) {
      this.transitionBusy = false;
      return;
    }

    this.hideAllPrompts();
    this.setFade(true);
    await this.waitMs(220);

    this.chamberRoot.remove(this.activeChamber.root);
    this.activeChamber.dispose();
    const fresh = builder();
    this.activeChamber = fresh;
    this.chamberRoot.add(fresh.root);
    this.callbacks.onEnterChamber(fresh);
    this.syncHud(true);

    await this.waitFrames(2);
    this.setFade(false);
    this.transitionBusy = false;
  }

  public claimShrineReward(id: ShrineId): void {
    const def = SHRINE_DEFINITIONS.find((d) => d.id === id);
    if (!def) return;
    const rec = this.saveState.shrines[id];
    const firstRelic = !rec.relicClaimed;
    rec.discovered = true;
    rec.cleared = true;
    rec.relicClaimed = true;
    let grantedEssence = 0;
    if (!rec.essenceClaimed) {
      rec.essenceClaimed = true;
      grantedEssence = def.essenceReward;
      this.callbacks.onEssenceReward(grantedEssence);
    }
    this.saveStateNow();
    this.updatePortalColors();
    if (firstRelic) {
      this.callbacks.onRelicStateChanged(id === 'endless_frost');
    }
    this.audio.playStoryFanfare();
    nativeBridge.hapticSuccess();
    const extra = grantedEssence > 0 ? ` · +${grantedEssence} ◆` : '';
    this.callbacks.onToast(`${def.relicName} Claimed`, `${def.relicEffect}${extra}`, id === 'endless_frost');
    this.syncHud(true);
  }

  public updateOpenWorld(
    playerPos: THREE.Vector3,
    uiBusy: boolean,
    elapsed: number,
    cameraPos?: THREE.Vector3
  ): void {
    let best: ShrinePortalSite | null = null;
    let bestDist = PORTAL_INTERACT_DIST;
    for (const p of this.portals) {
      const dx = p.x - playerPos.x;
      const dz = p.z - playerPos.z;
      const dSq = dx * dx + dz * dz;
      const visible = dSq <= PORTAL_CULL_DIST_SQ;
      p.group.visible = visible;
      if (!visible) continue;
      let fadeFactor = 1.0;
      if (cameraPos) {
        const py = p.y + 2.25;
        const segDistSq = pointToSegmentDistSq(
          p.x, py, p.z,
          cameraPos.x, cameraPos.y, cameraPos.z,
          playerPos.x, playerPos.y + 1.3, playerPos.z
        );
        const camDistSq =
          (cameraPos.x - p.x) * (cameraPos.x - p.x) +
          (cameraPos.y - py) * (cameraPos.y - py) +
          (cameraPos.z - p.z) * (cameraPos.z - p.z);
        const prox = Math.min(segDistSq / (3.0 * 3.0), camDistSq / (4.5 * 4.5));
        if (prox < 1.0) {
          fadeFactor = 0.08 + Math.max(0, prox) * 0.92;
        }
      }
      p.veilMat.opacity = (0.34 + Math.sin(elapsed * 2.2) * 0.08) * fadeFactor;
      p.ringMat.opacity = 0.94 * fadeFactor;

      const rec = this.saveState.shrines[p.def.id];
      if (!rec.discovered && dSq <= PORTAL_DISCOVER_DIST * PORTAL_DISCOVER_DIST) {
        rec.discovered = true;
        this.saveStateNow();
        this.callbacks.onToast('Shrine Discovered', `${p.def.name} · Fast Travel Unlocked`, p.def.biome === 'frostpeak');
      }

      const d = Math.sqrt(dSq);
      if (!uiBusy && d < bestDist && Math.abs(playerPos.y - p.y) < 4.0) {
        bestDist = d;
        best = p;
      }
    }

    this.nearbyPortal = best;
    if (this.enterBtn) {
      if (best && !this.transitionBusy) {
        const missing = this.getMissingAbilityForShrine(best.def.id);
        this.enterBtn.hidden = false;
        this.enterBtn.disabled = missing !== null;
        this.enterBtn.textContent = missing
          ? `🔒 Requires ${missing}`
          : `✦ Enter ${best.def.name.replace('Shrine of ', '').replace('the ', '')}`;
      } else {
        this.enterBtn.hidden = true;
      }
    }
    if (this.interactBtn) this.interactBtn.hidden = true;
    if (this.exitBtn) this.exitBtn.hidden = true;
  }

  public updateChamber(
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    playerYaw: number,
    camera: THREE.PerspectiveCamera,
    contactShadows: ContactShadows,
    uiBusy: boolean
  ): void {
    const ch = this.activeChamber;
    if (!ch) return;
    ch.update(dt, elapsed, playerPos, playerYaw, camera, contactShadows);
    this.syncHud(false);

    if (this.enterBtn) this.enterBtn.hidden = true;
    const prompt = uiBusy || this.transitionBusy ? null : ch.getNearbyPrompt(playerPos);
    if (this.interactBtn && this.exitBtn) {
      if (!prompt) {
        this.interactBtn.hidden = true;
        this.exitBtn.hidden = true;
      } else if (prompt.kind === 'exit') {
        this.interactBtn.hidden = true;
        this.exitBtn.hidden = false;
        this.exitBtn.textContent = `⬈ ${prompt.label}`;
      } else {
        this.exitBtn.hidden = true;
        this.interactBtn.hidden = false;
        this.interactBtn.textContent = prompt.kind === 'altar' ? `✦ ${prompt.label}` : `⟳ ${prompt.label}`;
      }
    }
  }

  private syncHud(force: boolean): void {
    if (!this.hudEl || !this.activeChamber) return;
    this.hudEl.hidden = false;
    const obj = this.activeChamber.getHudObjective();
    if (force || obj.title !== this.lastHudTitle) {
      this.lastHudTitle = obj.title;
      if (this.hudTitleEl) this.hudTitleEl.textContent = obj.title;
    }
    if (force || obj.subtitle !== this.lastHudSub) {
      this.lastHudSub = obj.subtitle;
      if (this.hudSubEl) this.hudSubEl.textContent = obj.subtitle;
    }
  }

  private hideAllPrompts(): void {
    if (this.enterBtn) this.enterBtn.hidden = true;
    if (this.interactBtn) this.interactBtn.hidden = true;
    if (this.exitBtn) this.exitBtn.hidden = true;
  }

  private setFade(active: boolean): void {
    if (this.fadeEl) this.fadeEl.classList.toggle('is-active', active);
  }

  private updatePortalColors(): void {
    for (const p of this.portals) {
      const cleared = this.saveState.shrines[p.def.id].cleared;
      p.ringMat.color.setHex(cleared ? 0x7effb2 : p.def.portalColorHex);
      p.veilMat.color.setHex(cleared ? 0x67f59c : p.def.portalColorHex);
    }
  }

  private loadState(): ShrineSaveState {
    const out = makeDefaultSave();
    try {
      const raw = localStorage.getItem(SHRINE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ShrineSaveState>;
        if (parsed.shrines) {
          for (const def of SHRINE_DEFINITIONS) {
            const src: Partial<ShrineRecord> | undefined = parsed.shrines[def.id];
            if (src) {
              out.shrines[def.id] = {
                discovered: Boolean(src.discovered),
                cleared: Boolean(src.cleared),
                relicClaimed: Boolean(src.relicClaimed),
                essenceClaimed: Boolean(src.essenceClaimed),
              };
            }
          }
        }
        if (
          parsed.activePortalOnExit === 'skyward_gale' ||
          parsed.activePortalOnExit === 'refracted_light' ||
          parsed.activePortalOnExit === 'endless_frost'
        ) {
          out.activePortalOnExit = parsed.activePortalOnExit;
        }
      }
    } catch {
      // Ignore storage errors
    }
    return out;
  }

  private saveStateNow(): void {
    try {
      localStorage.setItem(SHRINE_STORAGE_KEY, JSON.stringify(this.saveState));
    } catch {
      // Ignore storage errors
    }
    this.callbacks.onFlushSave();
  }

  private waitMs(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  private waitFrames(count: number): Promise<void> {
    return new Promise((resolve) => {
      let remaining = count;
      const step = (): void => {
        if (--remaining <= 0) resolve();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
}

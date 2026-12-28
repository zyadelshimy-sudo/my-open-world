import * as THREE from 'three';
import { freezeStaticObject } from '../core/GeometryMerge';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { AudioManager } from '../audio/AudioManager';
import { getTerrainHeight, SUNSTONE_X, SUNSTONE_Z } from './TerrainNoise';

const PUZZLE_STORAGE_KEY = 'windcrest_puzzles_v1';
const EMBER_PARTICLES = 36; // 12 pooled rising embers per Sunstone Brazier
const BRAZIER_PROMPT_DIST = 4.6;
const BRAZIER_AUTO_DIST = 1.85;
const STONE_PROMPT_DIST = 5.0;
const STONE_AUTO_DIST = 2.8;
const PUZZLE_CULL_DIST_SQ = 110 * 110;

export interface PuzzleSaveState {
  braziers: [boolean, boolean, boolean];
  solarCrownRaised: boolean;
  resonanceStones: [boolean, boolean, boolean];
  frostWingUnlocked: boolean;
}

interface PuzzlePoint {
  x: number;
  y: number;
  z: number;
  colliderRadius: number;
}

interface NearbyTarget {
  kind: 'brazier' | 'stone';
  index: number;
}

/**
 * Interactive landmark puzzles across Sunstone Canyon and Frostpeak Summit
 * (zero extra PointLights, instanced geometry, pooled embers, zero per-frame allocations):
 *
 * 1. Sunstone Brazier Puzzle (3 ancient braziers around Sunstone Ruins):
 *    - Approaching shows a clean "Ignite" button (or auto-ignites right at the rim) with flame-whoosh audio & pooled embers.
 *    - Lighting all 3 raises a dramatic golden Solar Crown Shard above the central obelisk & unlocks the Solar Flare trail.
 *
 * 2. Frostpeak Resonance Stones (3 glowing ice-crystal chimes along the upper mountain ridge):
 *    - Reachable by chaining the 3 Frostpeak thermal updrafts; approaching shows "Resonate" (or auto-resonates on glide pass).
 *    - Activating all 3 plays an echoing alpine chord & unlocks the Frost-Wing Glider visual accent.
 */
export class LandmarkPuzzles {
  public readonly state: PuzzleSaveState = {
    braziers: [false, false, false],
    solarCrownRaised: false,
    resonanceStones: [false, false, false],
    frostWingUnlocked: false,
  };

  private readonly braziers: PuzzlePoint[] = [];
  private readonly stones: PuzzlePoint[] = [];
  private readonly obeliskTopPos: THREE.Vector3;
  private readonly audio: AudioManager;

  // Instanced Sunstone Braziers (3 draw calls + 1 pooled Points)
  private readonly brazierBases: THREE.InstancedMesh;
  private readonly brazierFlames: THREE.InstancedMesh;
  private readonly flameMat: THREE.MeshStandardMaterial;
  private readonly emberPoints: THREE.Points;
  private readonly emberPos: Float32Array;
  private readonly emberPhase = new Float32Array(EMBER_PARTICLES);

  // Solar Crown Shard rising above central obelisk
  private readonly crownGroup = new THREE.Group();
  private readonly crownCrystal: THREE.Mesh;
  private readonly crownHalo: THREE.Mesh;
  private readonly crownBeam: THREE.Mesh;
  private crownRiseProgress = 0;

  // Instanced Frostpeak Resonance Stones (3 draw calls total)
  private readonly stonePlinths: THREE.InstancedMesh;
  private readonly stoneCrystals: THREE.InstancedMesh;
  private readonly stoneRings: THREE.InstancedMesh;
  private readonly crystalBaseColor = new THREE.Color(0x52a8c8);
  private readonly crystalLitColor = new THREE.Color(0xaef9ff);

  // UI elements
  private readonly interactBtn: HTMLButtonElement;
  private readonly toastEl: HTMLElement;
  private readonly toastTitleEl: HTMLElement;
  private readonly toastSubEl: HTMLElement;
  private toastTimer = 0;

  private nearbyTarget: NearbyTarget | null = null;
  private lastInteractLabel = '';
  private onStateChanged?: (state: PuzzleSaveState) => void;

  // Pre-allocated scratch math objects (zero per-frame allocations)
  private readonly dummy = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly tmpColor = new THREE.Color();

  constructor(
    scene: THREE.Object3D,
    textures: ProceduralTextureSet,
    obeliskTopPos: THREE.Vector3,
    audio: AudioManager
  ) {
    this.obeliskTopPos = obeliskTopPos.clone();
    this.audio = audio;
    this.loadState();

    this.interactBtn = document.getElementById('btn-interact') as HTMLButtonElement;
    this.toastEl = document.getElementById('puzzle-toast')!;
    this.toastTitleEl = document.getElementById('puzzle-toast-title')!;
    this.toastSubEl = document.getElementById('puzzle-toast-sub')!;

    // --- 1. Sunstone Brazier Puzzle (3 verified flat sites around Sunstone Ruins) ---
    const brazierCoords: Array<[number, number]> = [
      [SUNSTONE_X - 8.5, SUNSTONE_Z - 5.2],
      [SUNSTONE_X + 8.5, SUNSTONE_Z + 6.5],
      [SUNSTONE_X - 1.5, SUNSTONE_Z - 10.5],
    ];
    for (const [bx, bz] of brazierCoords) {
      this.braziers.push({ x: bx, y: getTerrainHeight(bx, bz), z: bz, colliderRadius: 0.85 });
    }

    const brazierStoneMat = new THREE.MeshStandardMaterial({
      color: 0xb8663d,
      map: textures.stoneMap,
      bumpMap: textures.stoneBump,
      bumpScale: 0.14,
      roughness: 0.9,
      flatShading: true,
    });
    // Tapered carved pedestal + flared fire bowl merged visually via cylinder silhouette
    const brazierGeom = new THREE.CylinderGeometry(0.84, 0.56, 1.38, 6);
    brazierGeom.translate(0, 0.55, 0);
    this.brazierBases = new THREE.InstancedMesh(brazierGeom, brazierStoneMat, this.braziers.length);
    this.brazierBases.castShadow = false;
    this.brazierBases.receiveShadow = true;
    this.brazierBases.frustumCulled = false;

    for (let i = 0; i < this.braziers.length; i++) {
      const b = this.braziers[i];
      this.dummy.position.set(b.x, b.y - 0.12, b.z);
      this.dummy.rotation.set(0, i * 1.05, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.brazierBases.setMatrixAt(i, this.dummy.matrix);
    }
    this.brazierBases.instanceMatrix.needsUpdate = true;

    this.flameMat = new THREE.MeshStandardMaterial({
      color: 0xffb347,
      emissive: 0xff6e1a,
      emissiveIntensity: 2.6,
      roughness: 0.25,
      flatShading: true,
    });
    const flameGeom = new THREE.OctahedronGeometry(0.54, 0);
    flameGeom.scale(0.9, 1.45, 0.9);
    this.brazierFlames = new THREE.InstancedMesh(flameGeom, this.flameMat, this.braziers.length);
    this.brazierFlames.frustumCulled = false;
    freezeStaticObject(this.brazierBases);
    freezeStaticObject(this.brazierFlames);
    scene.add(this.brazierBases, this.brazierFlames);

    // Pooled glowing embers rising from lit braziers
    this.emberPos = new Float32Array(EMBER_PARTICLES * 3);
    for (let i = 0; i < EMBER_PARTICLES; i++) {
      this.emberPhase[i] = Math.random();
      this.emberPos[i * 3 + 1] = -999;
    }
    const emberGeom = new THREE.BufferGeometry();
    emberGeom.setAttribute('position', new THREE.BufferAttribute(this.emberPos, 3));
    const emberMat = new THREE.PointsMaterial({
      map: textures.pollenMap,
      color: 0xffa642,
      size: 0.36,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.emberPoints = new THREE.Points(emberGeom, emberMat);
    this.emberPoints.frustumCulled = false;
    this.emberPoints.visible = false;
    freezeStaticObject(this.emberPoints);
    scene.add(this.emberPoints);

    // Dramatic Solar Crown Shard monument above the Sunstone Ruined Obelisk
    const crownMat = new THREE.MeshStandardMaterial({
      color: 0xffe484,
      emissive: 0xff9d24,
      emissiveIntensity: 2.6,
      roughness: 0.16,
      metalness: 0.0,
      flatShading: true,
    });
    const crownGeom = new THREE.OctahedronGeometry(1.15, 0);
    crownGeom.scale(0.82, 1.85, 0.82);
    this.crownCrystal = new THREE.Mesh(crownGeom, crownMat);

    const haloMat = new THREE.MeshStandardMaterial({
      color: 0xffd166,
      emissive: 0xff8c22,
      emissiveIntensity: 2.0,
      roughness: 0.2,
      flatShading: true,
    });
    this.crownHalo = new THREE.Mesh(new THREE.TorusGeometry(1.85, 0.14, 5, 16), haloMat);

    const beamGeom = new THREE.CylinderGeometry(0.45, 1.35, 16, 8, 1, true);
    beamGeom.translate(0, 7.5, 0);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffd573,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.crownBeam = new THREE.Mesh(beamGeom, beamMat);
    this.crownBeam.renderOrder = 3;

    this.crownGroup.add(this.crownCrystal, this.crownHalo, this.crownBeam);
    this.crownGroup.position.copy(this.obeliskTopPos);
    if (this.state.solarCrownRaised) {
      this.crownRiseProgress = 1;
      this.crownGroup.position.y = this.obeliskTopPos.y + 3.2;
      this.crownGroup.visible = true;
    } else {
      this.crownRiseProgress = 0;
      this.crownGroup.visible = false;
    }
    scene.add(this.crownGroup);

    // --- 2. Frostpeak Resonance Stones (3 ridge chimes along the thermal updraft chain) ---
    const stoneCoords: Array<[number, number]> = [
      [-67, -158], // Lower glacial ledge off Updraft 1
      [-91, -158], // Mid-upper alpine ridge beside Updraft 2
      [-115, -218], // Upper summit ridge overlook reached from Updraft 3
    ];
    for (const [sx, sz] of stoneCoords) {
      this.stones.push({ x: sx, y: getTerrainHeight(sx, sz), z: sz, colliderRadius: 0.8 });
    }

    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x8ea4b8,
      map: textures.stoneMap,
      roughness: 0.86,
      flatShading: true,
    });
    const plinthGeom = new THREE.CylinderGeometry(0.75, 1.05, 0.95, 6);
    plinthGeom.translate(0, 0.35, 0);
    this.stonePlinths = new THREE.InstancedMesh(plinthGeom, plinthMat, this.stones.length);
    this.stonePlinths.castShadow = false;
    this.stonePlinths.receiveShadow = true;
    this.stonePlinths.frustumCulled = false;

    for (let i = 0; i < this.stones.length; i++) {
      const s = this.stones[i];
      this.dummy.position.set(s.x, s.y - 0.14, s.z);
      this.dummy.rotation.set(0, i * 0.9, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.stonePlinths.setMatrixAt(i, this.dummy.matrix);
    }
    this.stonePlinths.instanceMatrix.needsUpdate = true;

    const chimeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x3ec8f2,
      emissiveIntensity: 1.4,
      roughness: 0.18,
      metalness: 0.0,
      flatShading: true,
    });
    const chimeGeom = new THREE.OctahedronGeometry(0.62, 0);
    chimeGeom.scale(0.65, 2.25, 0.65);
    this.stoneCrystals = new THREE.InstancedMesh(chimeGeom, chimeMat, this.stones.length);
    this.stoneCrystals.frustumCulled = false;

    const ringGeom = new THREE.TorusGeometry(1.15, 0.06, 5, 16);
    ringGeom.rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x9ef6ff,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.stoneRings = new THREE.InstancedMesh(ringGeom, ringMat, this.stones.length);
    this.stoneRings.frustumCulled = false;
    this.stoneRings.renderOrder = 3;

    freezeStaticObject(this.stonePlinths);
    freezeStaticObject(this.stoneCrystals);
    freezeStaticObject(this.stoneRings);
    scene.add(this.stonePlinths, this.stoneCrystals, this.stoneRings);

    // Contextual Interact button tap handler
    this.interactBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.activateNearbyTarget();
    });
  }

  public setOnStateChanged(cb: (state: PuzzleSaveState) => void): void {
    this.onStateChanged = cb;
    cb(this.state);
  }

  public getLitBrazierCount(): number {
    let n = 0;
    for (let i = 0; i < this.state.braziers.length; i++) {
      if (this.state.braziers[i]) n++;
    }
    return n;
  }

  public getResonatedCount(): number {
    let n = 0;
    for (let i = 0; i < this.state.resonanceStones.length; i++) {
      if (this.state.resonanceStones[i]) n++;
    }
    return n;
  }

  public resolveCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    for (let i = 0; i < this.braziers.length; i++) {
      const b = this.braziers[i];
      const dx = position.x - b.x;
      const dz = position.z - b.z;
      const minDist = b.colliderRadius + playerRadius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const push = (minDist - d) / d;
        position.x += dx * push;
        position.z += dz * push;
      }
    }

    for (let i = 0; i < this.stones.length; i++) {
      const s = this.stones[i];
      const dx = position.x - s.x;
      const dz = position.z - s.z;
      const minDist = s.colliderRadius + playerRadius;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const push = (minDist - d) / d;
        position.x += dx * push;
        position.z += dz * push;
      }
    }
  }

  private activateNearbyTarget(): void {
    if (!this.nearbyTarget) return;
    this.audio.ensureUnlocked();
    if (this.nearbyTarget.kind === 'brazier') {
      this.igniteBrazier(this.nearbyTarget.index);
    } else {
      this.resonateStone(this.nearbyTarget.index);
    }
  }

  private igniteBrazier(index: number): void {
    if (this.state.braziers[index]) return;
    this.state.braziers[index] = true;
    this.audio.playFlameWhoosh();

    const lit = this.getLitBrazierCount();
    if (lit >= 3 && !this.state.solarCrownRaised) {
      this.state.solarCrownRaised = true;
      this.crownGroup.visible = true;
      this.audio.playSolarCrownChime();
      this.showToast('Solar Crown Awakened', 'Solar Flare glider trail unlocked!', false);
    } else {
      this.showToast('Sunstone Brazier Lit', `${lit} / 3 ancient braziers ignited`, false);
    }

    this.saveState();
    this.onStateChanged?.(this.state);
  }

  private resonateStone(index: number): void {
    if (this.state.resonanceStones[index]) return;
    this.state.resonanceStones[index] = true;
    this.audio.playResonanceChime(index);

    const lit = this.getResonatedCount();
    if (lit >= 3 && !this.state.frostWingUnlocked) {
      this.state.frostWingUnlocked = true;
      this.audio.playAlpineChord();
      this.showToast('Frostpeak Resonance Complete', 'Frost-Wing Glider accent unlocked!', true);
    } else {
      this.showToast('Resonance Stone Harmonized', `${lit} / 3 alpine chimes attuned`, true);
    }

    this.saveState();
    this.onStateChanged?.(this.state);
  }

  private showToast(title: string, subtitle: string, isFrost: boolean): void {
    this.toastTitleEl.textContent = title;
    this.toastSubEl.textContent = subtitle;
    this.toastEl.classList.toggle('is-frost', isFrost);
    this.toastEl.classList.add('is-visible');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
    }, 3600);
  }

  public update(
    playerPos: THREE.Vector3,
    dt: number,
    elapsedTime: number,
    nightFactor: number,
    uiBlocked: boolean
  ): void {
    const sunDx = playerPos.x - SUNSTONE_X;
    const sunDz = playerPos.z - SUNSTONE_Z;
    const nearSunstone = sunDx * sunDx + sunDz * sunDz <= PUZZLE_CULL_DIST_SQ;

    let anyStoneNear = false;
    for (let i = 0; i < this.stones.length; i++) {
      const s = this.stones[i];
      const dx = playerPos.x - s.x;
      const dz = playerPos.z - s.z;
      if (dx * dx + dz * dz <= PUZZLE_CULL_DIST_SQ) {
        anyStoneNear = true;
        break;
      }
    }

    // 1. Proximity check for unlit Sunstone Braziers & dormant Frostpeak Resonance Stones
    this.nearbyTarget = null;
    if (!uiBlocked) {
      if (nearSunstone) {
        for (let i = 0; i < this.braziers.length; i++) {
          if (this.state.braziers[i]) continue;
          const b = this.braziers[i];
          const dx = playerPos.x - b.x;
          const dz = playerPos.z - b.z;
          const dy = Math.abs(playerPos.y - b.y);
          const dSq = dx * dx + dz * dz;
          if (dy < 3.2 && dSq <= BRAZIER_AUTO_DIST * BRAZIER_AUTO_DIST) {
            this.audio.ensureUnlocked();
            this.igniteBrazier(i);
            break;
          }
          if (dy < 3.2 && dSq <= BRAZIER_PROMPT_DIST * BRAZIER_PROMPT_DIST) {
            this.nearbyTarget = { kind: 'brazier', index: i };
            break;
          }
        }
      }

      if (!this.nearbyTarget && anyStoneNear) {
        for (let i = 0; i < this.stones.length; i++) {
          if (this.state.resonanceStones[i]) continue;
          const s = this.stones[i];
          const dx = playerPos.x - s.x;
          const dz = playerPos.z - s.z;
          const dy = Math.abs(playerPos.y - s.y);
          const dSq = dx * dx + dz * dz;
          if (dy < 4.5 && dSq <= STONE_AUTO_DIST * STONE_AUTO_DIST) {
            this.audio.ensureUnlocked();
            this.resonateStone(i);
            break;
          }
          if (dy < 4.5 && dSq <= STONE_PROMPT_DIST * STONE_PROMPT_DIST) {
            this.nearbyTarget = { kind: 'stone', index: i };
            break;
          }
        }
      }
    }

    // Update contextual Ignite / Resonate button with zero DOM thrash
    const showBtn = this.nearbyTarget !== null;
    if (this.interactBtn.hidden === showBtn) {
      this.interactBtn.hidden = !showBtn;
    }
    if (this.nearbyTarget) {
      const label = this.nearbyTarget.kind === 'brazier' ? 'Ignite' : 'Resonate';
      if (label !== this.lastInteractLabel) {
        this.lastInteractLabel = label;
        this.interactBtn.textContent = label;
        this.interactBtn.classList.toggle('is-frost', this.nearbyTarget.kind === 'stone');
      }
    }

    // 2. Animate Sunstone Brazier flames, pooled embers & Solar Crown only within 110m
    this.brazierBases.visible = nearSunstone;
    if (nearSunstone) {
      this.flameMat.emissiveIntensity = 2.3 + nightFactor * 1.8 + Math.sin(elapsedTime * 9.5) * 0.35;
      let anyLitBrazier = false;
      for (let i = 0; i < this.braziers.length; i++) {
        if (this.state.braziers[i]) {
          anyLitBrazier = true;
          const b = this.braziers[i];
          const flicker = 0.88 + 0.18 * Math.sin(elapsedTime * 11.2 + i * 2.1);
          this.dummy.position.set(b.x, b.y + 1.38 + Math.sin(elapsedTime * 6.5 + i) * 0.05, b.z);
          this.dummy.rotation.set(0, elapsedTime * 2.2 + i, 0);
          this.dummy.scale.set(flicker, 0.9 + 0.22 * flicker, flicker);
          this.dummy.updateMatrix();
          this.brazierFlames.setMatrixAt(i, this.dummy.matrix);
        } else {
          this.brazierFlames.setMatrixAt(i, this.zeroMatrix);
        }
      }
      this.brazierFlames.visible = anyLitBrazier;
      if (anyLitBrazier) {
        this.brazierFlames.instanceMatrix.needsUpdate = true;
      }

      this.emberPoints.visible = anyLitBrazier;
      if (anyLitBrazier) {
        const attr = this.emberPoints.geometry.attributes.position as THREE.BufferAttribute;
        const arr = attr.array as Float32Array;
        for (let i = 0; i < EMBER_PARTICLES; i++) {
          const bIdx = i % 3;
          const idx = i * 3;
          if (!this.state.braziers[bIdx]) {
            arr[idx + 1] = -999;
            continue;
          }
          const b = this.braziers[bIdx];
          this.emberPhase[i] = (this.emberPhase[i] + dt * (0.45 + (i % 5) * 0.08)) % 1.0;
          const life = this.emberPhase[i];
          const angle = i * 1.9 + elapsedTime * 1.8;
          const swirl = 0.16 + life * 0.48;
          arr[idx] = b.x + Math.cos(angle) * swirl;
          arr[idx + 1] = b.y + 1.25 + life * 3.1;
          arr[idx + 2] = b.z + Math.sin(angle) * swirl;
        }
        attr.needsUpdate = true;
      }

      // 3. Animate rising Solar Crown Shard above the central obelisk
      this.crownGroup.visible = this.state.solarCrownRaised;
      if (this.state.solarCrownRaised) {
        if (this.crownRiseProgress < 1) {
          this.crownRiseProgress = Math.min(1, this.crownRiseProgress + dt * 0.45);
        }
        const ease = 1 - (1 - this.crownRiseProgress) * (1 - this.crownRiseProgress);
        const bob = Math.sin(elapsedTime * 2.2) * 0.28;
        this.crownGroup.position.set(
          this.obeliskTopPos.x,
          this.obeliskTopPos.y + ease * 3.2 + bob,
          this.obeliskTopPos.z
        );
        this.crownCrystal.rotation.y = elapsedTime * 1.1;
        this.crownHalo.rotation.x = Math.PI * 0.32 + Math.sin(elapsedTime * 1.4) * 0.2;
        this.crownHalo.rotation.y = -elapsedTime * 1.6;
        const scale = 0.2 + ease * 0.8;
        this.crownCrystal.scale.setScalar(scale);
        this.crownHalo.scale.setScalar(scale);
      }
    } else {
      this.brazierFlames.visible = false;
      this.emberPoints.visible = false;
      this.crownGroup.visible = false;
    }

    // 4. Animate Frostpeak Resonance Stones only within 110m
    this.stonePlinths.visible = anyStoneNear;
    this.stoneCrystals.visible = anyStoneNear;
    if (anyStoneNear) {
      const chimeMat = this.stoneCrystals.material as THREE.MeshStandardMaterial;
      chimeMat.emissiveIntensity = 1.15 + nightFactor * 1.3;
      let anyActiveRing = false;
      for (let i = 0; i < this.stones.length; i++) {
        const s = this.stones[i];
        const active = this.state.resonanceStones[i];
        const bob = active ? Math.sin(elapsedTime * 3.2 + i * 1.4) * 0.28 : Math.sin(elapsedTime * 1.4 + i) * 0.06;
        const baseH = active ? 2.45 : 1.95;

        this.dummy.position.set(s.x, s.y + baseH + bob, s.z);
        this.dummy.rotation.set(0, elapsedTime * (active ? 1.85 : 0.35) + i * 0.8, 0);
        this.dummy.scale.setScalar(active ? 1.12 : 0.92);
        this.dummy.updateMatrix();
        this.stoneCrystals.setMatrixAt(i, this.dummy.matrix);

        this.tmpColor.copy(active ? this.crystalLitColor : this.crystalBaseColor);
        this.stoneCrystals.setColorAt(i, this.tmpColor);

        if (active) {
          anyActiveRing = true;
          const pulse = 1.0 + Math.sin(elapsedTime * 3.8 + i) * 0.14;
          this.dummy.position.set(s.x, s.y + baseH + bob, s.z);
          this.dummy.rotation.set(
            Math.sin(elapsedTime * 1.8 + i) * 0.35,
            elapsedTime * 1.4 + i,
            Math.cos(elapsedTime * 1.6 + i) * 0.35
          );
          this.dummy.scale.setScalar(pulse);
          this.dummy.updateMatrix();
          this.stoneRings.setMatrixAt(i, this.dummy.matrix);
        } else {
          this.stoneRings.setMatrixAt(i, this.zeroMatrix);
        }
      }
      this.stoneRings.visible = anyActiveRing;
      this.stoneCrystals.instanceMatrix.needsUpdate = true;
      if (this.stoneCrystals.instanceColor) this.stoneCrystals.instanceColor.needsUpdate = true;
      if (anyActiveRing) {
        this.stoneRings.instanceMatrix.needsUpdate = true;
      }
    } else {
      this.stoneRings.visible = false;
    }
  }

  private loadState(): void {
    try {
      const raw = localStorage.getItem(PUZZLE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PuzzleSaveState>;
      if (Array.isArray(parsed.braziers) && parsed.braziers.length === 3) {
        this.state.braziers = [
          Boolean(parsed.braziers[0]),
          Boolean(parsed.braziers[1]),
          Boolean(parsed.braziers[2]),
        ];
      }
      if (typeof parsed.solarCrownRaised === 'boolean') {
        this.state.solarCrownRaised = parsed.solarCrownRaised;
      }
      if (Array.isArray(parsed.resonanceStones) && parsed.resonanceStones.length === 3) {
        this.state.resonanceStones = [
          Boolean(parsed.resonanceStones[0]),
          Boolean(parsed.resonanceStones[1]),
          Boolean(parsed.resonanceStones[2]),
        ];
      }
      if (typeof parsed.frostWingUnlocked === 'boolean') {
        this.state.frostWingUnlocked = parsed.frostWingUnlocked;
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveState(): void {
    try {
      localStorage.setItem(PUZZLE_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage errors
    }
  }
}

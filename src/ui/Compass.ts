import * as THREE from 'three';
import { clamp } from '../core/MathUtils';

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * Minimalist top compass bar pointing to the Watchtower landmark
 * with cardinal heading and distance readout (throttled DOM text updates).
 */
export class Compass {
  private readonly landmarkEl: HTMLElement;
  private readonly shardMarkerEl: HTMLElement;
  private readonly headingEl: HTMLElement;
  private readonly distanceEl: HTMLElement;
  private readonly ticksEl: HTMLElement;

  private textTimer = 0;
  private lastDistInt = -1;
  private lastCardinal = '';

  constructor() {
    this.landmarkEl = document.getElementById('compass-landmark')!;
    this.shardMarkerEl = document.getElementById('compass-shard')!;
    this.headingEl = document.getElementById('compass-heading')!;
    this.distanceEl = document.getElementById('landmark-distance')!;
    this.ticksEl = document.getElementById('compass-ticks')!;
  }

  public update(
    playerPos: THREE.Vector3,
    landmarkPos: THREE.Vector3,
    nearestShardPos: THREE.Vector3 | null,
    cameraYaw: number,
    dt: number
  ): void {
    // Camera forward = (-sin(yaw), -cos(yaw)); clockwise heading from North (-Z) is -yaw
    const camHeading = -cameraYaw;
    const dx = landmarkPos.x - playerPos.x;
    const dz = landmarkPos.z - playerPos.z;
    const targetHeading = Math.atan2(dx, -dz);

    // Relative bearing in [-PI, PI]
    let rel = ((targetHeading - camHeading + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (rel < -Math.PI) rel += Math.PI * 2;

    // Map [-90deg, +90deg] across the compass track width
    const normOffset = clamp(rel / (Math.PI * 0.55), -1, 1);
    const pct = 50 + normOffset * 44;
    this.landmarkEl.style.left = `${pct.toFixed(2)}%`;
    this.landmarkEl.classList.toggle('is-behind', Math.abs(rel) > Math.PI * 0.6);

    // Nearest uncollected Wind Shard marker
    if (nearestShardPos) {
      const sdx = nearestShardPos.x - playerPos.x;
      const sdz = nearestShardPos.z - playerPos.z;
      const sHeading = Math.atan2(sdx, -sdz);
      let sRel = ((sHeading - camHeading + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (sRel < -Math.PI) sRel += Math.PI * 2;
      const sPct = 50 + clamp(sRel / (Math.PI * 0.55), -1, 1) * 44;
      this.shardMarkerEl.style.left = `${sPct.toFixed(2)}%`;
      this.shardMarkerEl.style.display = '';
      this.shardMarkerEl.classList.toggle('is-behind', Math.abs(sRel) > Math.PI * 0.6);
    } else {
      this.shardMarkerEl.style.display = 'none';
    }

    // Subtle parallax tick scroll
    const tickShift = (((camHeading / (Math.PI * 2)) * 240) % 24 + 24) % 24;
    this.ticksEl.style.backgroundPositionX = `${(-tickShift).toFixed(1)}px`;

    // Throttle text DOM writes to ~6 Hz
    this.textTimer += dt;
    if (this.textTimer < 0.16) return;
    this.textTimer = 0;

    const distInt = Math.round(Math.hypot(dx, dz));
    if (distInt !== this.lastDistInt) {
      this.lastDistInt = distInt;
      this.distanceEl.textContent = distInt < 12 ? 'At Tower' : `Tower ${distInt}m`;
    }

    const normHeading = ((camHeading % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const cardIdx = Math.round(normHeading / (Math.PI / 4)) & 7;
    const cardinal = CARDINALS[cardIdx];
    if (cardinal !== this.lastCardinal) {
      this.lastCardinal = cardinal;
      this.headingEl.textContent = cardinal;
    }
  }
}

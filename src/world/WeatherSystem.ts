import * as THREE from 'three';
import { type BiomeId } from './TerrainNoise';

export type WeatherKind = 'clear' | 'coastal_mist' | 'desert_breeze' | 'frost_snow';

interface WeatherProfile {
  fogDensityMult: number;
  fogTintHex: number;
  fogTintStrength: number;
  windStrength: number;
  cloudCover: number;
  particleSpeed: number;
  particleOpacityBoost: number;
}

const WEATHER_PROFILES: Record<WeatherKind, WeatherProfile> = {
  clear: {
    fogDensityMult: 1.0,
    fogTintHex: 0xffffff,
    fogTintStrength: 0.0,
    windStrength: 1.0,
    cloudCover: 0.0,
    particleSpeed: 1.0,
    particleOpacityBoost: 0.0,
  },
  coastal_mist: {
    fogDensityMult: 1.24,
    fogTintHex: 0xffe8c6,
    fogTintStrength: 0.26,
    windStrength: 1.15,
    cloudCover: 0.32,
    particleSpeed: 1.15,
    particleOpacityBoost: 0.14,
  },
  desert_breeze: {
    fogDensityMult: 1.22,
    fogTintHex: 0xf0be86,
    fogTintStrength: 0.34,
    windStrength: 1.52,
    cloudCover: 0.18,
    particleSpeed: 1.95,
    particleOpacityBoost: 0.18,
  },
  frost_snow: {
    fogDensityMult: 1.30,
    fogTintHex: 0xd2e6f5,
    fogTintStrength: 0.36,
    windStrength: 1.42,
    cloudCover: 0.48,
    particleSpeed: 1.55,
    particleOpacityBoost: 0.22,
  },
};

/**
 * Lightweight biome-aware Dynamic Weather cycler (zero draw calls, zero per-frame allocations).
 * Smoothly cycles Clear Skies, Golden Coastal Mist, Desert Breeze, and Frostpeak Snowfall
 * while adapting automatically when entering a new biome.
 */
export class WeatherSystem {
  public currentWeather: WeatherKind = 'clear';
  public fogDensityMult = 1.0;
  public windStrength = 1.0;
  public cloudCover = 0.0;
  public particleSpeed = 1.0;
  public particleOpacityBoost = 0.0;
  public fogTintStrength = 0.0;
  public readonly fogTintColor = new THREE.Color(0xffffff);

  private targetWeather: WeatherKind = 'clear';
  private lastBiome: BiomeId = 'emerald';
  private cycleTimer = 46; // Start in crisp golden skies, then gently roll into biome weather
  private readonly targetTintColor = new THREE.Color(0xffffff);

  public update(dt: number, biome: BiomeId, isTitleScreen: boolean, isBossFight: boolean): void {
    if (isTitleScreen) {
      // Keep the Title Screen showcase in clear skies or very soft golden coastal mist
      this.targetWeather = 'clear';
      this.cycleTimer = 38;
    } else if (isBossFight) {
      this.targetWeather = 'clear';
    } else {
      // If player enters a new biome, bias weather cleanly to that biome's signature look
      if (biome !== this.lastBiome) {
        this.lastBiome = biome;
        if (biome === 'frostpeak') {
          this.targetWeather = 'frost_snow';
          this.cycleTimer = 54;
        } else if (biome === 'sunstone') {
          this.targetWeather = 'desert_breeze';
          this.cycleTimer = 50;
        } else if (biome === 'skybound') {
          this.targetWeather = 'clear';
          this.cycleTimer = 60;
        } else if (this.targetWeather === 'frost_snow' || this.targetWeather === 'desert_breeze') {
          this.targetWeather = 'coastal_mist';
          this.cycleTimer = 42;
        }
      }

      this.cycleTimer -= dt;
      if (this.cycleTimer <= 0) {
        this.cycleTimer = 48 + Math.random() * 24;
        if (biome === 'emerald') {
          this.targetWeather = this.targetWeather === 'clear' ? 'coastal_mist' : 'clear';
        } else if (biome === 'sunstone') {
          this.targetWeather = this.targetWeather === 'clear' ? 'desert_breeze' : 'clear';
        } else if (biome === 'skybound') {
          this.targetWeather = 'clear';
        } else {
          this.targetWeather = this.targetWeather === 'frost_snow' ? 'clear' : 'frost_snow';
        }
      }
    }

    this.currentWeather = this.targetWeather;
    const p = WEATHER_PROFILES[this.targetWeather];
    const blend = 1 - Math.exp(-0.35 * dt);

    this.fogDensityMult += (p.fogDensityMult - this.fogDensityMult) * blend;
    this.windStrength += (p.windStrength - this.windStrength) * blend;
    this.cloudCover += (p.cloudCover - this.cloudCover) * blend;
    this.particleSpeed += (p.particleSpeed - this.particleSpeed) * blend;
    this.particleOpacityBoost += (p.particleOpacityBoost - this.particleOpacityBoost) * blend;
    this.fogTintStrength += (p.fogTintStrength - this.fogTintStrength) * blend;

    this.targetTintColor.setHex(p.fogTintHex);
    this.fogTintColor.lerp(this.targetTintColor, blend);
  }
}

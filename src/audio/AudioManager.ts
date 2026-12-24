export type SurfaceType = 'grass' | 'sand' | 'stone' | 'water';

/**
 * Lightweight procedural Web Audio synthesizer (zero external audio files).
 * - Unlocks cleanly on first user gesture (touch/click/keydown)
 * - Soft ambient wind scaling with elevation & gliding
 * - Surface-aware footsteps (grass/dirt, sand/stone, water splash)
 * - Jump whoosh, dash burst, glider unfold snap + airy glide loop, tower updraft shimmer
 * - Warm pentatonic chime arpeggio on Wind Shard pickup + full completion chord
 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private glideGain: GainNode | null = null;
  private glideFilter: BiquadFilterNode | null = null;

  private muted = false;
  private initialized = false;
  private toggleBtn: HTMLButtonElement | null = null;

  constructor() {
    this.toggleBtn = document.getElementById('audio-toggle') as HTMLButtonElement | null;
    if (this.toggleBtn) {
      this.toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.ensureUnlocked();
        this.toggleMute();
      });
    }

    const unlock = (): void => {
      this.ensureUnlocked();
      if (this.ctx && this.ctx.state === 'running') {
        window.removeEventListener('touchstart', unlock);
        window.removeEventListener('mousedown', unlock);
        window.removeEventListener('keydown', unlock);
      }
    };
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('mousedown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): void {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.72, this.ctx.currentTime, 0.06);
    }
    if (this.toggleBtn) {
      this.toggleBtn.classList.toggle('is-muted', this.muted);
      this.toggleBtn.setAttribute('aria-pressed', String(this.muted));
      this.toggleBtn.setAttribute('aria-label', this.muted ? 'Unmute audio' : 'Mute audio');
    }
  }

  public ensureUnlocked(): void {
    if (!this.initialized) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.72;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Shared 2-second filtered noise buffer for wind, footsteps, splashes, and whooshes
      const sampleRate = ctx.sampleRate;
      const length = sampleRate * 2;
      const buffer = ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      let b0 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.88 * b0 + white * 0.12;
        data[i] = b0 * 2.2 + white * 0.35;
      }
      this.noiseBuffer = buffer;

      // Continuous soft ambient wind loop
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = buffer;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 1.6;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.05;
      windSrc.connect(windFilter).connect(windGain).connect(master);
      windSrc.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      // Airy gliding rush loop
      const glideSrc = ctx.createBufferSource();
      glideSrc.buffer = buffer;
      glideSrc.loop = true;
      const glideFilter = ctx.createBiquadFilter();
      glideFilter.type = 'bandpass';
      glideFilter.frequency.value = 620;
      glideFilter.Q.value = 0.9;
      const glideGain = ctx.createGain();
      glideGain.gain.value = 0.0;
      glideSrc.connect(glideFilter).connect(glideGain).connect(master);
      glideSrc.start();
      this.glideFilter = glideFilter;
      this.glideGain = glideGain;

      this.initialized = true;
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  /**
   * Smoothly modulates ambient wind & glide rush based on altitude, gliding state,
   * and proximity to the Watchtower beacon.
   */
  public updateAmbience(
    elevation: number,
    isGliding: boolean,
    nearTowerFactor: number,
    elapsedTime: number,
    biomeFreqOffset = 0
  ): void {
    if (!this.ctx || !this.windGain || !this.windFilter || !this.glideGain || !this.glideFilter) return;
    const now = this.ctx.currentTime;

    const altFactor = Math.max(0, Math.min(1, (elevation - 2) / 22));
    const gust = 0.85 + 0.15 * Math.sin(elapsedTime * 0.45);
    const targetWindGain = (0.045 + altFactor * 0.075 + nearTowerFactor * 0.05) * gust;
    const targetWindFreq = Math.max(
      140,
      260 + altFactor * 260 + nearTowerFactor * 220 + biomeFreqOffset + Math.sin(elapsedTime * 0.3) * 45
    );

    this.windGain.gain.setTargetAtTime(targetWindGain, now, 0.15);
    this.windFilter.frequency.setTargetAtTime(targetWindFreq, now, 0.18);

    const targetGlideGain = isGliding ? 0.13 : 0.0;
    const targetGlideFreq = isGliding ? 680 + Math.sin(elapsedTime * 2.2) * 85 : 500;
    this.glideGain.gain.setTargetAtTime(targetGlideGain, now, 0.12);
    this.glideFilter.frequency.setTargetAtTime(targetGlideFreq, now, 0.12);
  }

  public playFootstep(surface: SurfaceType, sprinting: boolean): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const vol = sprinting ? 0.14 : 0.085;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    if (surface === 'water') {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1050 + Math.random() * 280, now);
      filter.Q.value = 1.4;
      gain.gain.setValueAtTime(vol * 1.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      src.connect(filter).connect(gain).connect(this.masterGain);
      src.start(now, Math.random() * 1.5, 0.16);
      return;
    }

    if (surface === 'stone') {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1350 + Math.random() * 320, now);
      filter.Q.value = 2.6;
      gain.gain.setValueAtTime(vol * 0.9, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      src.connect(filter).connect(gain).connect(this.masterGain);
      src.start(now, Math.random() * 1.5, 0.08);
      return;
    }

    if (surface === 'sand') {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(880 + Math.random() * 200, now);
      filter.Q.value = 1.1;
      gain.gain.setValueAtTime(vol * 0.95, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      src.connect(filter).connect(gain).connect(this.masterGain);
      src.start(now, Math.random() * 1.5, 0.1);
      return;
    }

    // Soft muffled grass/dirt thud
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(320 + Math.random() * 100, now);
    gain.gain.setValueAtTime(vol * 0.95, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.5, 0.09);
  }

  public playJump(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(340, now);
    filter.frequency.exponentialRampToValueAtTime(980, now + 0.14);
    filter.Q.value = 1.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.18);
  }

  public playDash(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1150, now);
    filter.frequency.exponentialRampToValueAtTime(320, now + 0.22);
    filter.Q.value = 1.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.25);
  }

  public playGliderOpen(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(1400, now + 0.12);
    filter.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.2);
  }

  public playWaterSplash(strength = 1.0): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1350, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + 0.28);
    filter.Q.value = 0.9;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(Math.min(0.28, 0.18 * strength), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);

    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.1, 0.32);
  }

  /**
   * Warm rising pentatonic chime arpeggio on Wind Shard pickup,
   * plus a richer completion chord when collecting the final 12th shard.
   */
  public playShardPickup(collectedCount: number, total: number): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const notes =
      collectedCount >= total
        ? [523.25, 659.25, 783.99, 1046.5, 1318.51] // Radiant C major completion fanfare
        : [523.25, 587.33, 659.25, 783.99]; // Warm rising pentatonic chime

    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.068;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = i === notes.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.16, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + (collectedCount >= total ? 1.15 : 0.62));

      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + (collectedCount >= total ? 1.2 : 0.66));
    }
  }

  public playDialogueBlip(confirm = false): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(confirm ? 660 : 480, now);
    osc.frequency.exponentialRampToValueAtTime(confirm ? 880 : 540, now + 0.08);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.09, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  public playFastTravel(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.06;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.11, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.6);
    }
  }
}

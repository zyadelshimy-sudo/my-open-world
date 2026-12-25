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

  /**
   * Crisp flame-whoosh audio cue when igniting a Sunstone Brazier.
   */
  public playFlameWhoosh(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Warm low-mid flame ignition sweep
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.exponentialRampToValueAtTime(1280, now + 0.16);
    filter.frequency.exponentialRampToValueAtTime(420, now + 0.44);
    filter.Q.value = 1.1;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.0, 0.5);

    // Subtle warm ember chime confirmation
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(392, now + 0.04);
    osc.frequency.exponentialRampToValueAtTime(587.33, now + 0.22);
    oscGain.gain.setValueAtTime(0.001, now + 0.04);
    oscGain.gain.linearRampToValueAtTime(0.1, now + 0.07);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(oscGain).connect(this.masterGain);
    osc.start(now + 0.04);
    osc.stop(now + 0.45);
  }

  /**
   * Rising golden chime fanfare when all 3 Sunstone Braziers raise the Solar Crown Shard.
   */
  public playSolarCrownChime(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [392.0, 493.88, 587.33, 783.99, 987.77, 1174.66]; // Warm radiant G major 9 rising chime
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.095;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = i % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.15, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 1.35);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 1.4);
    }
  }

  /**
   * Clear crystalline ice chime when activating an individual Frostpeak Resonance Stone.
   */
  public playResonanceChime(stoneIndex: number): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const baseFreqs = [587.33, 739.99, 880.0]; // D5, F#5, A5
    const freq = baseFreqs[stoneIndex % baseFreqs.length];

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const g1 = this.ctx.createGain();
    const g2 = this.ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);
    g1.gain.setValueAtTime(0.001, now);
    g1.gain.linearRampToValueAtTime(0.16, now + 0.015);
    g1.gain.exponentialRampToValueAtTime(0.001, now + 1.15);

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2.0, now);
    g2.gain.setValueAtTime(0.001, now);
    g2.gain.linearRampToValueAtTime(0.06, now + 0.012);
    g2.gain.exponentialRampToValueAtTime(0.001, now + 0.72);

    osc1.connect(g1).connect(this.masterGain);
    osc2.connect(g2).connect(this.masterGain);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 1.2);
    osc2.stop(now + 0.76);
  }

  /**
   * Echoing alpine chord played when all 3 Frostpeak Resonance Stones are attuned.
   */
  public playAlpineChord(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const chord = [293.66, 440.0, 587.33, 739.99, 1174.66]; // Resonant D major alpine shimmer
    const echoes = [0, 0.34, 0.68];

    for (let e = 0; e < echoes.length; e++) {
      const amp = e === 0 ? 0.11 : e === 1 ? 0.055 : 0.028;
      for (let i = 0; i < chord.length; i++) {
        const start = now + echoes[e] + i * 0.045;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(chord[i], start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(amp, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 1.5);
        osc.connect(gain).connect(this.masterGain);
        osc.start(start);
        osc.stop(start + 1.55);
      }
    }
  }

  /**
   * Crisp wind-blade melee swoosh that rises in pitch across the 3-hit combo.
   */
  public playSwordSwing(comboStep: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const step = Math.max(0, Math.min(2, comboStep));

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    const startFreq = 720 + step * 210;
    const endFreq = 260 + step * 70;
    filter.frequency.setValueAtTime(startFreq, now);
    filter.frequency.exponentialRampToValueAtTime(endFreq, now + 0.14);
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(step === 2 ? 0.24 : 0.18, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (step === 2 ? 0.2 : 0.15));
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.22);

    // Subtle airy wind-blade harmonic shimmer
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420 + step * 115, now);
    osc.frequency.exponentialRampToValueAtTime(190 + step * 40, now + 0.11);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.075, now + 0.015);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  /**
   * Punchy melee / Gust Blast impact sound on enemy strike.
   */
  public playHitImpact(heavy = false): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(heavy ? 220 : 280, now);
    osc.frequency.exponentialRampToValueAtTime(heavy ? 58 : 84, now + (heavy ? 0.14 : 0.1));
    g.gain.setValueAtTime(heavy ? 0.26 : 0.2, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (heavy ? 0.16 : 0.11));
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.18);

    // Crisp transient crack
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(heavy ? 1100 : 1500, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(heavy ? 0.18 : 0.13, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.08);
  }

  /**
   * Fast luminous wind-bolt launch for Gust Blast ability.
   */
  public playGustBlast(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(480, now);
    filter.frequency.exponentialRampToValueAtTime(1850, now + 0.14);
    filter.frequency.exponentialRampToValueAtTime(640, now + 0.28);
    filter.Q.value = 2.0;

    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.24, now + 0.03);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 1.1, 0.32);

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.12);
    osc.frequency.exponentialRampToValueAtTime(440, now + 0.25);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.11, now + 0.02);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  /**
   * Low resonant impact when the player takes damage.
   */
  public playPlayerHurt(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(175, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.22);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(620, now);

    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(filter).connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  /**
   * Distinct readable audio telegraph before an enemy lunges, slams, or fires an ice bolt.
   */
  public playEnemyTelegraph(kind: 'lunge' | 'slam' | 'ice'): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();

    if (kind === 'slam') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(150, now);
      osc.frequency.exponentialRampToValueAtTime(92, now + 0.28);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.14, now + 0.05);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(g).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.32);
    } else if (kind === 'ice') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1320, now + 0.16);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.09, now + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.connect(g).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.22);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(420, now + 0.14);
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(840, now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.09, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(filter).connect(g).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.18);
    }
  }

  /**
   * Heavy stone bass boom when a Sandstone Golem unleashes its shockwave ring.
   */
  public playShockwaveSlam(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.36);
    g.gain.setValueAtTime(0.3, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.4);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(440, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.2, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 1.0, 0.34);
  }

  /**
   * Satisfying crystalline shatter when an enemy is defeated.
   */
  public playEnemyDefeat(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const freqs = [330, 495, 660];
    for (let i = 0; i < freqs.length; i++) {
      const start = now + i * 0.04;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freqs[i], start);
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 1.18, start + 0.2);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.11, start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.26);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.28);
    }
  }

  /**
   * Bright magnetic orb chime on Aether Essence pickup.
   */
  public playEssencePickup(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const base = 740 + Math.random() * 140;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.35, now + 0.14);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.1, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  /**
   * Warm hearth chime arpeggio when resting and healing at a campfire.
   */
  public playCampfireRest(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [392.0, 493.88, 587.33, 783.99]; // Warm G major hearth chord
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.08;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i === notes.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.14, start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.95);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 1.0);
    }
  }

  /**
   * Triumphant golden treasure chest opening fanfare.
   */
  public playChestOpen(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51]; // Radiant C major sparkle arpeggio
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.075;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i >= 3 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.15, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + (i === notes.length - 1 ? 1.15 : 0.65));
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 1.2);
    }
  }

  /**
   * Crisp anvil ring + runic harmonic shimmer when upgrading at Warden Elowen's Forge.
   */
  public playForgeUpgrade(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Bright metallic anvil strike
    const strikeFreqs = [880, 1320, 2112];
    for (let i = 0; i < strikeFreqs.length; i++) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(strikeFreqs[i], now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.13 / (i + 1), now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      osc.connect(g).connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.48);
    }

    // Rising runic blessing chord
    const notes = [440, 554.37, 659.25, 880, 1108.73];
    for (let i = 0; i < notes.length; i++) {
      const start = now + 0.09 + i * 0.055;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.11, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.85);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.9);
    }
  }

  /**
   * Heroic brass/chime chord when completing a Main Story Act or awakening the Storm Citadel Seal.
   */
  public playStoryFanfare(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [392.0, 493.88, 587.33, 783.99, 987.77, 1174.66, 1567.98];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.085;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.15, start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, start + 1.45);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 1.5);
    }
  }

  /**
   * Deep storm-construct awakening roar & thunder rumble when the Ancient Storm Guardian appears or shifts phase.
   */
  public playBossRoar(phase = 1): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const baseFreq = phase === 3 ? 82 : phase === 2 ? 92 : 74;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc2.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq * 1.35, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.65, now + 0.85);
    osc2.frequency.setValueAtTime(baseFreq * 2.02, now);
    osc2.frequency.exponentialRampToValueAtTime(baseFreq * 1.15, now + 0.85);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(520 + phase * 180, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.9);

    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.95);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(g).connect(this.masterGain);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 1.0);
    osc2.stop(now + 1.0);

    // Filtered thunder crackle
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const nFilter = this.ctx.createBiquadFilter();
    nFilter.type = 'lowpass';
    nFilter.frequency.setValueAtTime(680, now);
    nFilter.frequency.exponentialRampToValueAtTime(180, now + 0.85);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.26, now + 0.05);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.9);
    src.connect(nFilter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 0.8, 0.95);
  }

  /**
   * Electric crackle discharge when the Storm Guardian launches a lightning orb volley.
   */
  public playBossLightningVolley(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(920, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.2);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.Q.value = 1.8;

    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.16, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(filter).connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  /**
   * High-impact crystalline explosion when a Phase 2 Storm Shield Crystal shatters.
   */
  public playBossCrystalShatter(staggeredBoss = false): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = staggeredBoss ? [1046.5, 1318.51, 1567.98, 2093.0] : [880, 1174.66, 1479.98];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.035;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], start);
      osc.frequency.exponentialRampToValueAtTime(notes[i] * 0.72, start + 0.34);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.16, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.38);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.42);
    }

    if (staggeredBoss) {
      this.playShockwaveSlam();
    }
  }

  /**
   * Tense rising harmonic telegraph right before Phase 3's sweeping storm beam.
   */
  public playBossBeamCharge(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(860, now + 0.78);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(2200, now + 0.78);
    filter.Q.value = 2.6;

    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.15, now + 0.55);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.82);

    osc.connect(filter).connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.85);
  }

  /**
   * Sweeping electric plasma roar during Phase 3's beam sweep.
   */
  public playBossBeamFire(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1250, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + 1.25);
    filter.Q.value = 1.4;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.24, now + 0.08);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 1.3);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 0.5, 1.35);

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.linearRampToValueAtTime(112, now + 1.25);
    const lpf = this.ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(560, now);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.3);
    osc.connect(lpf).connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 1.32);
  }

  /**
   * Radiant triumphant sunrise fanfare when defeating the Ancient Storm Guardian.
   */
  public playBossVictoryFanfare(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const chord = [261.63, 329.63, 392.0, 523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98];
    for (let i = 0; i < chord.length; i++) {
      const start = now + i * 0.09;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(chord[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(i >= 6 ? 0.14 : 0.12, start + 0.035);
      g.gain.exponentialRampToValueAtTime(0.001, start + 2.1);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 2.2);
    }
  }

  /**
   * Rising pentatonic chime played each time the player flies through a Sky-Ring during a Glide Trial.
   */
  public playTrialRingChime(ringIndex: number, totalRings: number): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    // C major pentatonic climbing across 2 octaves
    const scale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98, 1760.0];
    const idx = Math.max(0, Math.min(scale.length - 1, ringIndex));
    const freq = scale[idx];

    const osc = this.ctx.createOscillator();
    const over = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const g2 = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.17, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

    over.type = 'triangle';
    over.frequency.setValueAtTime(freq * 1.5, now + 0.025);
    g2.gain.setValueAtTime(0.001, now + 0.025);
    g2.gain.linearRampToValueAtTime(ringIndex >= totalRings - 1 ? 0.14 : 0.08, now + 0.045);
    g2.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

    osc.connect(g).connect(this.masterGain);
    over.connect(g2).connect(this.masterGain);
    osc.start(now);
    over.start(now + 0.025);
    osc.stop(now + 0.6);
    over.stop(now + 0.54);
  }

  /**
   * Celebratory chime chord on finishing a Sky-Ring Glide Trial (brighter for Silver & Gold medals).
   */
  public playTrialComplete(medal: 'gold' | 'silver' | 'bronze'): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes =
      medal === 'gold'
        ? [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98]
        : medal === 'silver'
          ? [440.0, 554.37, 659.25, 880.0, 1108.73]
          : [392.0, 493.88, 587.33, 783.99];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.068;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i >= notes.length - 2 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.15, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + 1.05);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 1.1);
    }
  }
}

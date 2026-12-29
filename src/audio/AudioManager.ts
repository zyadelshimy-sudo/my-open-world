export type SurfaceType = 'grass' | 'dirt' | 'sand' | 'stone' | 'snow' | 'water';
export type MusicMood = 'emerald' | 'sunstone' | 'frostpeak' | 'skybound' | 'boss';

const PAD_CHORDS: Record<MusicMood, ReadonlyArray<readonly [number, number]>> = {
  // Warm open Cmaj9 / Gmaj / Am7 / Fmaj7 fifths & ninths
  emerald: [
    [130.81, 196.0],  // C3 + G3
    [146.83, 220.0],  // D3 + A3
    [164.81, 246.94], // E3 + B3
    [174.61, 261.63], // F3 + C4
  ],
  // Sunstone Canyon warm D Dorian / open desert fifths
  sunstone: [
    [146.83, 220.0],  // D3 + A3
    [130.81, 196.0],  // C3 + G3
    [116.54, 174.61], // Bb2 + F3
    [146.83, 220.0],  // D3 + A3
  ],
  // Frostpeak Summit ethereal high alpine D / A / G shimmer
  frostpeak: [
    [146.83, 293.66], // D3 + D4
    [164.81, 329.63], // E3 + E4
    [196.0, 293.66],  // G3 + D4
    [220.0, 329.63],  // A3 + E4
  ],
  // Skybound Archipelago soaring airy Lydian celestial chords
  skybound: [
    [196.0, 293.66],  // G3 + D4
    [220.0, 329.63],  // A3 + E4
    [246.94, 369.99], // B3 + F#4
    [196.0, 329.63],  // G3 + E4
  ],
  // Ancient Storm Guardian dramatic D minor tension
  boss: [
    [73.42, 110.0],   // D2 + A2
    [65.41, 98.0],    // C2 + G2
    [58.27, 87.31],   // Bb1 + F2
    [69.3, 110.0],    // C#2/A2 dim tension
  ],
};

const HARP_SCALES: Record<MusicMood, readonly number[]> = {
  // C major pentatonic (airy BotW meadow harp)
  emerald: [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99],
  // D Dorian / desert pentatonic
  sunstone: [293.66, 329.63, 349.23, 440.0, 523.25, 587.33, 659.25, 698.46],
  // High crystalline alpine D major pentatonic
  frostpeak: [587.33, 659.25, 739.99, 880.0, 987.77, 1174.66, 1318.51, 1479.98],
  // Luminous G Lydian celestial harp chimes
  skybound: [587.33, 659.25, 739.99, 783.99, 987.77, 1174.66, 1318.51, 1567.98],
  // Dramatic D minor storm arpeggio
  boss: [293.66, 349.23, 440.0, 466.16, 523.25, 587.33, 698.46, 880.0],
};

/**
 * Lightweight procedural Web Audio synthesizer (zero external audio files).
 * - Unlocks cleanly on first user gesture (touch/click/keydown)
 * - Separate SFX and Music toggles (both muted by HUD Mute button)
 * - Biome-aware procedural soundtrack (warm synth pad + sparse pentatonic harp/chime phrases
 *   that shift mood per biome and intensify during the Storm Guardian boss fight)
 * - Soft ambient wind scaling with elevation & gliding
 * - Surface-aware footsteps, hoverboard hum, owl chimes, combat SFX, and fanfares
 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private outGain: GainNode | null = null;
  private masterGain: GainNode | null = null; // SFX bus -> outGain
  private musicGain: GainNode | null = null;  // Music bus -> outGain
  private noiseBuffer: AudioBuffer | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private glideGain: GainNode | null = null;
  private glideFilter: BiquadFilterNode | null = null;

  // Continuous soft Wind-Hoverboard hum (zero per-frame audio node allocations)
  private hoverOscA: OscillatorNode | null = null;
  private hoverOscB: OscillatorNode | null = null;
  private hoverFilter: BiquadFilterNode | null = null;
  private hoverGain: GainNode | null = null;

  // Procedural soundtrack persistent pad nodes
  private padOscA: OscillatorNode | null = null;
  private padOscB: OscillatorNode | null = null;
  private padFilter: BiquadFilterNode | null = null;
  private padGain: GainNode | null = null;

  private muted = false;
  private musicEnabled = true;
  private sfxEnabled = true;
  private initialized = false;
  private toggleBtn: HTMLButtonElement | null = null;

  // Soundtrack scheduler state (zero per-frame allocations)
  private currentMood: MusicMood = 'emerald';
  private chordIndex = 0;
  private chordTimer = 0;
  private noteTimer = 1.1;
  private bossPulseTimer = 0.25;
  private lastNoteIdx = 2;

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

  public isMusicEnabled(): boolean {
    return this.musicEnabled;
  }

  public isSfxEnabled(): boolean {
    return this.sfxEnabled;
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(enabled ? 0.52 : 0.0, this.ctx.currentTime, 0.14);
    }
  }

  public setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? 1.0 : 0.0, this.ctx.currentTime, 0.06);
    }
  }

  public toggleMute(): void {
    this.muted = !this.muted;
    if (this.outGain && this.ctx) {
      this.outGain.gain.setTargetAtTime(this.muted ? 0 : 0.72, this.ctx.currentTime, 0.06);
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

      const out = ctx.createGain();
      out.gain.value = this.muted ? 0 : 0.72;
      out.connect(ctx.destination);
      this.outGain = out;

      // SFX bus
      const sfxBus = ctx.createGain();
      sfxBus.gain.value = this.sfxEnabled ? 1.0 : 0.0;
      sfxBus.connect(out);
      this.masterGain = sfxBus;

      // Procedural Soundtrack Music bus
      const musicBus = ctx.createGain();
      musicBus.gain.value = this.musicEnabled ? 0.52 : 0.0;
      musicBus.connect(out);
      this.musicGain = musicBus;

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

      // Continuous soft ambient wind loop (routed through SFX bus)
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = buffer;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 1.6;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.05;
      windSrc.connect(windFilter).connect(windGain).connect(sfxBus);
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
      glideSrc.connect(glideFilter).connect(glideGain).connect(sfxBus);
      glideSrc.start();
      this.glideFilter = glideFilter;
      this.glideGain = glideGain;

      // Persistent soft detuned ambient synth pad (routed through Music bus)
      const padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 620;
      padFilter.Q.value = 0.7;

      const padGain = ctx.createGain();
      padGain.gain.value = 0.0;

      const padOscA = ctx.createOscillator();
      padOscA.type = 'triangle';
      padOscA.frequency.value = 130.81;

      const padOscB = ctx.createOscillator();
      padOscB.type = 'sine';
      padOscB.frequency.value = 196.0;
      padOscB.detune.value = 5;

      padOscA.connect(padFilter);
      padOscB.connect(padFilter);
      padFilter.connect(padGain).connect(musicBus);
      padOscA.start();
      padOscB.start();

      this.padOscA = padOscA;
      this.padOscB = padOscB;
      this.padFilter = padFilter;
      this.padGain = padGain;

      // Persistent soft Wind-Hoverboard energy hum (zero per-frame allocations)
      const hoverFilter = ctx.createBiquadFilter();
      hoverFilter.type = 'lowpass';
      hoverFilter.frequency.value = 340;
      hoverFilter.Q.value = 1.8;

      const hoverGain = ctx.createGain();
      hoverGain.gain.value = 0.0;

      const hoverOscA = ctx.createOscillator();
      hoverOscA.type = 'triangle';
      hoverOscA.frequency.value = 118;

      const hoverOscB = ctx.createOscillator();
      hoverOscB.type = 'sine';
      hoverOscB.frequency.value = 236;
      hoverOscB.detune.value = 7;

      hoverOscA.connect(hoverFilter);
      hoverOscB.connect(hoverFilter);
      hoverFilter.connect(hoverGain).connect(sfxBus);
      hoverOscA.start();
      hoverOscB.start();

      this.hoverOscA = hoverOscA;
      this.hoverOscB = hoverOscB;
      this.hoverFilter = hoverFilter;
      this.hoverGain = hoverGain;

      this.initialized = true;
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private backgroundPaused = false;

  /** Suspends AudioContext cleanly when app is minimized (never recreates tracks/oscillators). */
  public suspendForBackground(): void {
    if (this.backgroundPaused) return;
    this.backgroundPaused = true;
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  /** Resumes AudioContext cleanly on foreground return and resets music scheduler timers. */
  public resumeFromBackground(): void {
    if (!this.backgroundPaused) return;
    this.backgroundPaused = false;
    this.chordTimer = 0;
    this.noteTimer = 0.8;
    this.bossPulseTimer = 0.25;
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  /**
   * Drives the warm biome-aware procedural soundtrack (soft synth pad + sparse pentatonic
   * harp/chime phrases that shift mood per biome and intensify during the Storm Guardian boss fight).
   */
  public updateMusic(
    dt: number,
    biome: 'emerald' | 'sunstone' | 'frostpeak' | 'skybound',
    isBossFight: boolean,
    isTitleScreen: boolean,
    nightFactor: number
  ): void {
    if (!this.ctx || !this.musicGain || !this.padOscA || !this.padOscB || !this.padFilter || !this.padGain) {
      return;
    }
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const targetMood: MusicMood = isBossFight ? 'boss' : isTitleScreen ? 'emerald' : biome;
    if (targetMood !== this.currentMood) {
      this.currentMood = targetMood;
      this.chordIndex = 0;
      this.chordTimer = 0;
      this.noteTimer = isBossFight ? 0.3 : 1.0;
    }

    const chords = PAD_CHORDS[this.currentMood];
    const chordDuration = isBossFight ? 4.2 : 8.5;
    this.chordTimer -= dt;
    if (this.chordTimer <= 0) {
      this.chordTimer = chordDuration;
      const pair = chords[this.chordIndex % chords.length];
      this.chordIndex = (this.chordIndex + 1) % chords.length;
      const glide = isBossFight ? 0.22 : 1.25;
      this.padOscA.frequency.setTargetAtTime(pair[0], now, glide);
      this.padOscB.frequency.setTargetAtTime(pair[1], now, glide);
    }

    // Smooth pad volume & warmth cutoff (softer at night, richer during boss fight)
    const activeVol = this.musicEnabled && !this.muted
      ? (isBossFight ? 0.13 : isTitleScreen ? 0.085 : 0.075 * (1 - nightFactor * 0.22))
      : 0.0;
    const cutoff = isBossFight
      ? 920
      : this.currentMood === 'frostpeak' || this.currentMood === 'skybound'
        ? 880 - nightFactor * 200
        : this.currentMood === 'sunstone'
          ? 560 - nightFactor * 140
          : 680 - nightFactor * 200;

    this.padGain.gain.setTargetAtTime(activeVol, now, 0.4);
    this.padFilter.frequency.setTargetAtTime(cutoff, now, 0.45);

    if (!this.musicEnabled || this.muted) return;

    // Dramatic rhythmic storm pulse during the Ancient Storm Guardian boss fight
    if (isBossFight) {
      this.bossPulseTimer -= dt;
      if (this.bossPulseTimer <= 0) {
        this.bossPulseTimer = 0.48;
        this.playBossPulseNote(now);
      }
    }

    // Sparse pentatonic harp / chime phrases
    this.noteTimer -= dt;
    if (this.noteTimer <= 0) {
      if (isBossFight) {
        this.noteTimer = 0.42 + Math.random() * 0.34;
      } else {
        const baseGap = isTitleScreen ? 1.5 : 1.85 + nightFactor * 0.85;
        this.noteTimer = baseGap + Math.random() * 1.9;
      }
      this.playProceduralPhraseNote(now, isBossFight);
    }
  }

  private playBossPulseNote(now: number): void {
    if (!this.ctx || !this.musicGain) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    osc.type = 'sawtooth';
    const root = PAD_CHORDS.boss[this.chordIndex % PAD_CHORDS.boss.length][0];
    osc.frequency.setValueAtTime(root * 2.0, now);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(340, now);
    filter.frequency.exponentialRampToValueAtTime(110, now + 0.24);

    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.095, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    osc.connect(filter).connect(g).connect(this.musicGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  private playProceduralPhraseNote(now: number, isBossFight: boolean): void {
    if (!this.ctx || !this.musicGain) return;
    const scale = HARP_SCALES[this.currentMood];
    // Stepwise melodic contour with occasional open fifth leaps
    const step = Math.floor(Math.random() * 5) - 2;
    const nextIdx = Math.max(0, Math.min(scale.length - 1, this.lastNoteIdx + (step === 0 ? 1 : step)));
    this.lastNoteIdx = nextIdx;
    const freq = scale[nextIdx];

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();

    if (this.currentMood === 'frostpeak') {
      osc.type = 'sine';
    } else if (isBossFight) {
      osc.type = 'triangle';
    } else {
      osc.type = Math.random() < 0.6 ? 'triangle' : 'sine';
    }

    const dur = isBossFight ? 0.52 : this.currentMood === 'frostpeak' ? 2.1 : 1.55;
    const amp = isBossFight ? 0.085 : this.currentMood === 'frostpeak' ? 0.055 : 0.068;

    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0008, now);
    g.gain.linearRampToValueAtTime(amp, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.0008, now + dur);

    osc.connect(g).connect(this.musicGain);
    osc.start(now);
    osc.stop(now + dur + 0.04);

    // Occasional gentle grace-note fifth / octave shimmer in peaceful exploration
    if (!isBossFight && Math.random() < 0.34) {
      const graceStart = now + 0.22;
      const graceFreq = scale[Math.min(scale.length - 1, nextIdx + 2)];
      const osc2 = this.ctx.createOscillator();
      const g2 = this.ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(graceFreq, graceStart);
      g2.gain.setValueAtTime(0.0008, graceStart);
      g2.gain.linearRampToValueAtTime(amp * 0.65, graceStart + 0.03);
      g2.gain.exponentialRampToValueAtTime(0.0008, graceStart + dur * 0.95);
      osc2.connect(g2).connect(this.musicGain);
      osc2.start(graceStart);
      osc2.stop(graceStart + dur);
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
    biomeFreqOffset = 0,
    weatherWindMult = 1.0
  ): void {
    if (!this.ctx || !this.windGain || !this.windFilter || !this.glideGain || !this.glideFilter) return;
    const now = this.ctx.currentTime;

    const altFactor = Math.max(0, Math.min(1, (elevation - 2) / 22));
    const gust = 0.85 + 0.15 * Math.sin(elapsedTime * 0.45);
    const targetWindGain = (0.045 + altFactor * 0.075 + nearTowerFactor * 0.05) * gust * weatherWindMult;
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

    if (surface === 'snow') {
      // Crisp powdery crunch + subtle muffled boot compression
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1900 + Math.random() * 480, now);
      filter.Q.value = 1.4;
      gain.gain.setValueAtTime(vol * 0.92, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.125);
      src.connect(filter).connect(gain).connect(this.masterGain);
      src.start(now, Math.random() * 1.5, 0.14);
      return;
    }

    if (surface === 'dirt') {
      // Firm earthy pat with soft mid-low grit
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(580 + Math.random() * 160, now);
      filter.Q.value = 0.9;
      gain.gain.setValueAtTime(vol * 1.0, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
      src.connect(filter).connect(gain).connect(this.masterGain);
      src.start(now, Math.random() * 1.5, 0.095);
      return;
    }

    // Soft muffled grass thud
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(320 + Math.random() * 100, now);
    gain.gain.setValueAtTime(vol * 0.95, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.5, 0.09);
  }

  public playLand(surface: SurfaceType, impactStrength: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const s = Math.max(0.25, Math.min(1.0, impactStrength));
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    if (surface === 'snow') {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1450, now);
      filter.Q.value = 0.9;
      gain.gain.setValueAtTime(0.18 * s, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    } else if (surface === 'stone') {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(980, now);
      filter.Q.value = 2.0;
      gain.gain.setValueAtTime(0.20 * s, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    } else if (surface === 'sand' || surface === 'dirt') {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(620, now);
      filter.Q.value = 0.8;
      gain.gain.setValueAtTime(0.19 * s, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    } else {
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(340, now);
      gain.gain.setValueAtTime(0.21 * s, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    }
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.22);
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

  /**
   * Swirling rushing wind + rising harmonic shimmer when launching up the Watchtower Wind Elevator.
   */
  public playWindElevator(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.8;
    filter.frequency.setValueAtTime(280, now);
    filter.frequency.exponentialRampToValueAtTime(1450, now + 1.15);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.18);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.35);

    src.connect(filter).connect(g).connect(this.masterGain);
    src.start(now);
    src.stop(now + 1.38);

    // Rising airy chime notes
    const chime = [392.0, 523.25, 659.25, 783.99];
    for (let i = 0; i < chime.length; i++) {
      const t = now + i * 0.14;
      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(chime[i], t);
      og.gain.setValueAtTime(0.001, t);
      og.gain.linearRampToValueAtTime(0.09, t + 0.03);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      osc.connect(og).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.6);
    }
  }

  /**
   * Soaring Breath-of-the-Wild style golden resonance fanfare on activating the Watchtower Summit Beacon.
   */
  public playBeaconActivate(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Deep resonant sky-beam hum
    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(130.81, now);
    sub.frequency.exponentialRampToValueAtTime(196.0, now + 1.4);
    subG.gain.setValueAtTime(0.001, now);
    subG.gain.linearRampToValueAtTime(0.18, now + 0.25);
    subG.gain.exponentialRampToValueAtTime(0.001, now + 2.4);
    sub.connect(subG).connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 2.45);

    // Radiant golden Cmaj9 / Lydian arpeggio sweep
    const notes = [261.63, 392.0, 493.88, 587.33, 739.99, 783.99, 1046.5, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.095;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i >= 5 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.14, start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, start + 1.55);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 1.6);
    }
  }

  /**
   * Crisp airy upward whoosh + sparkle tone for mid-air Wind Vault Double Jump.
   */
  public playWindVault(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.1;
    filter.frequency.setValueAtTime(520, now);
    filter.frequency.exponentialRampToValueAtTime(1680, now + 0.22);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.2, now + 0.025);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.26);

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.16);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.11, now + 0.015);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  /**
   * Energetic rushing gravel/grass hiss for Downhill Slope Slide-Dash.
   */
  public playSlopeSlide(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.1;
    filter.frequency.setValueAtTime(980, now);
    filter.frequency.exponentialRampToValueAtTime(420, now + 0.45);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    src.connect(filter).connect(g).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.5);
  }

  /**
   * Soft tactile scuff & step-up chime when mantling over a cliff or boulder ledge.
   */
  public playLedgeMantle(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(720, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.16, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    src.connect(filter).connect(g).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.18);
  }

  /**
   * Heavy booming impact + bright cyan wind shockwave sweep on Mid-Air Plunge Slam landing.
   */
  public playPlungeSlam(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Punchy sub-bass slam
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.28);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.32, now + 0.012);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.36);

    // Radial cyan wind burst hiss
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(1350, now);
    filter.frequency.exponentialRampToValueAtTime(260, now + 0.38);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.28, now + 0.015);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.42);
  }

  /**
   * Modulates the continuous soft Wind-Hoverboard hum in real time with zero per-frame allocations.
   * Shifts into a resonant electric harmonic glide hum while Sky-Bridge Grinding!
   */
  public updateHoverboardHum(
    active: boolean,
    speedNorm: number,
    isBoosting: boolean,
    isGrinding = false
  ): void {
    if (!this.ctx || !this.hoverGain || !this.hoverOscA || !this.hoverOscB || !this.hoverFilter) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const targetVol = active && this.sfxEnabled && !this.muted
      ? 0.055 + speedNorm * 0.045 + (isBoosting ? 0.035 : 0) + (isGrinding ? 0.048 : 0)
      : 0.0;
    const baseFreq = 112 + speedNorm * 68 + (isBoosting ? 42 : 0) + (isGrinding ? 64 : 0);
    const cutoff = 320 + speedNorm * 460 + (isBoosting ? 380 : 0) + (isGrinding ? 720 : 0);
    this.hoverGain.gain.setTargetAtTime(targetVol, now, 0.09);
    this.hoverOscA.frequency.setTargetAtTime(baseFreq, now, 0.08);
    this.hoverOscB.frequency.setTargetAtTime(baseFreq * (isGrinding ? 2.5 : 1.98), now, 0.08);
    this.hoverFilter.frequency.setTargetAtTime(cutoff, now, 0.09);
  }

  /**
   * Crisp cyan energy ripple chime when summoning or dismissing the Wind-Hoverboard.
   */
  public playHoverMount(mounting: boolean): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    if (mounting) {
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.16);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.28);
    } else {
      osc.frequency.setValueAtTime(480, now);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.2);
    }
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.16, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  /**
   * High-speed turbine surge whoosh when triggering Wind-Hoverboard Boost.
   */
  public playHoverBoost(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.24);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.14, now + 0.03);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.34);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(640, now);
    filter.frequency.exponentialRampToValueAtTime(1850, now + 0.26);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.18, now + 0.03);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.38);
  }

  /**
   * Soft bell-like Spirit Owl Treasure Sense chime when a Shard or Chest is within 28m.
   */
  public playOwlChime(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [1046.5, 1318.51, 1567.98]; // C6 - E6 - G6 airy crystal bell
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.095;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.0008, start);
      g.gain.linearRampToValueAtTime(0.11, start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0008, start + 0.58);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.62);
    }
  }

  /**
   * Crisp ethereal Spirit Owl swoop & stun impact chime during Combat Assist.
   */
  public playOwlSwoop(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(1480, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.26);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.16, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  /**
   * Snappy Wind-Hook Grapple tether zip + rising air slingshot whoosh.
   */
  public playGrappleZip(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(1240, now + 0.16);
    osc.frequency.exponentialRampToValueAtTime(820, now + 0.32);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.18, now + 0.018);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.36);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.0;
    filter.frequency.setValueAtTime(920, now);
    filter.frequency.exponentialRampToValueAtTime(2400, now + 0.22);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.2, now + 0.02);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.3);
  }

  /**
   * Punchy stone kick-off + airy vault sweep on Wall-Jump.
   */
  public playWallJump(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.14);
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.18, now + 0.015);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.2);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.6;
    filter.frequency.setValueAtTime(1100, now);
    filter.frequency.exponentialRampToValueAtTime(520, now + 0.12);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.16, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.14);
  }

  /**
   * Celebratory golden arpeggio chime on landing a clean 360° Hoverboard Air Spin (+20% Stamina).
   */
  public playTrickLandChime(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [659.25, 880.0, 1174.66, 1567.98]; // E5 -> A5 -> D6 -> G6 golden shimmer
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.048;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i === notes.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.14, start + 0.014);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.42);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.45);
    }
  }

  /**
   * Tactile elemental audio cue when cycling Wind Blade / Sun Bow / Frost Staff.
   */
  public playWeaponSwap(weapon: 'blade' | 'bow' | 'staff'): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (weapon === 'blade') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(980, now + 0.09);
    } else if (weapon === 'bow') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.11);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1320, now + 0.12);
    }
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.13, now + 0.014);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  /**
   * Snappy Sun Bow string twang + blazing solar arrow whistle (richer harmonic burst when charged).
   */
  public playBowShot(charged: boolean): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(charged ? 580 : 440, now);
    osc.frequency.exponentialRampToValueAtTime(charged ? 1180 : 780, now + 0.08);
    osc.frequency.exponentialRampToValueAtTime(260, now + (charged ? 0.28 : 0.18));
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(charged ? 0.24 : 0.16, now + 0.012);
    og.gain.exponentialRampToValueAtTime(0.001, now + (charged ? 0.3 : 0.2));
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.32);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.8;
    filter.frequency.setValueAtTime(charged ? 1850 : 1400, now);
    filter.frequency.exponentialRampToValueAtTime(620, now + 0.18);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(charged ? 0.2 : 0.13, now + 0.015);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 1.1, 0.22);
  }

  /**
   * Sweeping crystalline ice-wind wave cast by the Frost Staff.
   */
  public playFrostWave(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.5;
    filter.frequency.setValueAtTime(720, now);
    filter.frequency.exponentialRampToValueAtTime(2200, now + 0.14);
    filter.frequency.exponentialRampToValueAtTime(980, now + 0.34);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.24, now + 0.025);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 1.1, 0.4);

    const chimeNotes = [987.77, 1318.51, 1760.0];
    for (let i = 0; i < chimeNotes.length; i++) {
      const start = now + i * 0.038;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(chimeNotes[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.11, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.34);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.36);
    }
  }

  /**
   * High-impact crystalline Frost Shatter burst when smashing a frozen enemy with Wind Blade or Plunge Slam!
   */
  public playFrostShatter(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Punchy kinetic impact thump
    const bass = this.ctx.createOscillator();
    const bg = this.ctx.createGain();
    bass.type = 'sine';
    bass.frequency.setValueAtTime(190, now);
    bass.frequency.exponentialRampToValueAtTime(48, now + 0.22);
    bg.gain.setValueAtTime(0.001, now);
    bg.gain.linearRampToValueAtTime(0.32, now + 0.01);
    bg.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    bass.connect(bg).connect(this.masterGain);
    bass.start(now);
    bass.stop(now + 0.28);

    // High crystalline glass-shatter crackle burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2400, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.28, now + 0.008);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    src.connect(hp).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 1.0, 0.28);

    // Sparkling cascading ice shards chime
    const shards = [1567.98, 2093.0, 1760.0, 2637.02];
    for (let i = 0; i < shards.length; i++) {
      const start = now + i * 0.025;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(shards[i], start);
      osc.frequency.exponentialRampToValueAtTime(shards[i] * 0.78, start + 0.18);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.11, start + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.24);
    }
  }

  /**
   * Low resonant stone-on-stone grinding sound when rotating a Shrine mirror pedestal by 45°.
   */
  public playStoneScrape(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.linearRampToValueAtTime(160, now + 0.24);
    filter.Q.setValueAtTime(2.6, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.24, now + 0.03);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    src.connect(filter).connect(ng).connect(this.masterGain);
    src.start(now, Math.random() * 0.8, 0.28);

    const thud = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(98, now + 0.16);
    thud.frequency.exponentialRampToValueAtTime(52, now + 0.28);
    tg.gain.setValueAtTime(0.001, now + 0.16);
    tg.gain.linearRampToValueAtTime(0.16, now + 0.17);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    thud.connect(tg).connect(this.masterGain);
    thud.start(now + 0.16);
    thud.stop(now + 0.32);
  }

  /**
   * Warm harmonic solar chime when a solar beam locks into a Shrine receiver.
   */
  public playSolarBeamLock(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const chord = [523.25, 659.25, 1046.5];
    for (let i = 0; i < chord.length; i++) {
      const start = now + i * 0.04;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(chord[i], start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.12, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
      osc.connect(g).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.58);
    }
  }

  /**
   * Crisp metallic-crystal ding when a Sun Bow arrow strikes an elevated Sun Switch.
   */
  public playSwitchHit(): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.12);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.2, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.38);
  }
}

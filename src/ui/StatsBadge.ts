import * as THREE from 'three';

const PERF_REFRESH_INTERVAL = 0.5; // 2 Hz refresh
const WORST_FPS_BUCKETS = 20; // 20 × 0.5s = 10s rolling window
const COPY_FEEDBACK_MS = 2000;

export interface PerfReportContext {
  preset: string;
  location: string;
  x: number;
  y: number;
  z: number;
  timeOfDay: number;
  textureLoadMs?: number;
  isNative: boolean;
}

function legacyCopyText(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

/**
 * Toggleable Performance Overlay (off by default) updating at 2 Hz with zero
 * per-frame heap allocations. Tracks average FPS, worst single-frame FPS over
 * the last 10 seconds, full-frame draw calls, triangles, preset, and provides
 * a Copy Report button for phone-only testing.
 */
export class StatsBadge {
  private readonly overlayEl: HTMLElement;
  private readonly presetEl: HTMLElement;
  private readonly avgFpsEl: HTMLElement;
  private readonly minFpsEl: HTMLElement;
  private readonly callsEl: HTMLElement;
  private readonly trisEl: HTMLElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly copyStatusEl: HTMLElement;

  private visible = false;
  private frameCount = 0;
  private accumTime = 0;
  private currentBucketMaxDt = 0;
  private readonly bucketMaxDts = new Float32Array(WORST_FPS_BUCKETS);
  private bucketCursor = 0;

  private lastAvgFps = 0;
  private lastWorstFps = 0;
  private lastCalls = 0;
  private lastTris = 0;
  private lastGeoms = 0;
  private lastTextures = 0;
  private lastDpr = 1;
  private lastPreset = 'balanced';
  private gpuRenderer = 'unknown';
  private copyTimer = 0;
  private lastStatusMessage = '';
  private contextProvider: (() => PerfReportContext) | null = null;

  constructor() {
    this.overlayEl = document.getElementById('perf-overlay')!;
    this.presetEl = document.getElementById('perf-preset')!;
    this.avgFpsEl = document.getElementById('perf-avg-fps')!;
    this.minFpsEl = document.getElementById('perf-min-fps')!;
    this.callsEl = document.getElementById('perf-calls')!;
    this.trisEl = document.getElementById('perf-tris')!;
    this.copyBtn = document.getElementById('perf-copy-btn') as HTMLButtonElement;
    this.copyStatusEl = document.getElementById('perf-copy-status')!;

    this.overlayEl.hidden = true;

    // Prevent touch/pointer listeners underneath from rotating camera when tapping overlay
    this.overlayEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.overlayEl.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    this.copyBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.copyBtn.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });

    this.copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.copyReport();
    });
  }

  public setContextProvider(provider: () => PerfReportContext): void {
    this.contextProvider = provider;
  }

  public setGpuInfo(renderer: THREE.WebGLRenderer): void {
    try {
      const gl = renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        this.gpuRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
      } else {
        this.gpuRenderer = String(gl.getParameter(gl.RENDERER));
      }
    } catch {
      this.gpuRenderer = 'unknown';
    }
  }

  public setVisible(show: boolean): void {
    this.visible = show;
    this.overlayEl.hidden = !show;
    if (show) {
      this.renderDom();
    }
  }

  public setPresetLabel(preset: string): void {
    this.lastPreset = preset;
    this.presetEl.textContent = preset.charAt(0).toUpperCase() + preset.slice(1);
  }

  public resetTiming(): void {
    this.frameCount = 0;
    this.accumTime = 0;
    this.currentBucketMaxDt = 0;
  }

  public update(renderer: THREE.WebGLRenderer, _activeChunks: number, rawDt: number): void {
    // Track rolling 10s worst frame time even while hidden so toggling on shows real data immediately
    const clampedSampleDt = rawDt > 0.0001 && rawDt < 1.0 ? rawDt : 0;
    if (clampedSampleDt > this.currentBucketMaxDt) {
      this.currentBucketMaxDt = clampedSampleDt;
    }

    if (clampedSampleDt > 0) {
      this.frameCount++;
      this.accumTime += clampedSampleDt;
    }

    if (this.accumTime < PERF_REFRESH_INTERVAL) return;

    this.lastAvgFps = this.accumTime > 0 ? Math.round(this.frameCount / this.accumTime) : 0;
    this.bucketMaxDts[this.bucketCursor] = this.currentBucketMaxDt;
    this.bucketCursor = (this.bucketCursor + 1) % WORST_FPS_BUCKETS;
    this.currentBucketMaxDt = 0;

    let worstDt = 0;
    for (let i = 0; i < WORST_FPS_BUCKETS; i++) {
      const d = this.bucketMaxDts[i];
      if (d > worstDt) worstDt = d;
    }
    this.lastWorstFps = worstDt > 0 ? Math.max(1, Math.round(1 / worstDt)) : this.lastAvgFps;

    const info = renderer.info.render;
    this.lastCalls = info.calls;
    this.lastTris = info.triangles;
    this.lastGeoms = renderer.info.memory.geometries;
    this.lastTextures = renderer.info.memory.textures;
    this.lastDpr = renderer.getPixelRatio();

    this.frameCount = 0;
    this.accumTime = 0;

    if (!this.visible) return;
    this.renderDom();
  }

  private renderDom(): void {
    const presetTitle = this.lastPreset.charAt(0).toUpperCase() + this.lastPreset.slice(1);
    this.presetEl.textContent = presetTitle;
    this.avgFpsEl.textContent = this.lastAvgFps > 0 ? `${this.lastAvgFps} FPS` : '-- FPS';
    this.minFpsEl.textContent = this.lastWorstFps > 0 ? `${this.lastWorstFps} FPS` : '-- FPS';
    this.callsEl.textContent = `${this.lastCalls}`;
    this.trisEl.textContent =
      this.lastTris >= 1000 ? `${(this.lastTris / 1000).toFixed(1)}k` : `${this.lastTris}`;
    this.overlayEl.classList.toggle('is-warn', this.lastAvgFps > 0 && this.lastAvgFps < 50);
  }

  public buildReportText(): string {
    const ctx = this.contextProvider?.();
    const lines = [
      'Windcrest v1.4.0-p2 Performance Report',
      `Preset: ${ctx?.preset ?? this.lastPreset}`,
      `Avg FPS: ${this.lastAvgFps}`,
      `Worst FPS (10s): ${this.lastWorstFps}`,
      `Draw Calls: ${this.lastCalls}`,
      `Triangles: ${this.lastTris}`,
      `Geometries: ${this.lastGeoms} | Textures: ${this.lastTextures}`,
      `Viewport: ${window.innerWidth}x${window.innerHeight} @ DPR ${this.lastDpr.toFixed(2)} (screen DPR ${(window.devicePixelRatio || 1).toFixed(2)})`,
    ];
    if (ctx) {
      lines.push(
        `Location: ${ctx.location} (${ctx.x.toFixed(1)}, ${ctx.y.toFixed(1)}, ${ctx.z.toFixed(1)}) ToD ${ctx.timeOfDay.toFixed(2)}`
      );
      if (ctx.textureLoadMs !== undefined) {
        lines.push(`Procedural Tex Load: ${ctx.textureLoadMs.toFixed(1)} ms`);
      }
      lines.push(`Platform: ${ctx.isNative ? 'Android APK (Capacitor)' : 'Web Browser'}`);
    }
    lines.push(`GPU: ${this.gpuRenderer}`);
    lines.push(`UA: ${navigator.userAgent}`);
    return lines.join('\n');
  }

  private async copyReport(): Promise<void> {
    const text = this.buildReportText();
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        ok = true;
      } else {
        ok = legacyCopyText(text);
      }
    } catch {
      ok = legacyCopyText(text);
    }
    this.reportCopyResult(ok);
  }

  private reportCopyResult(ok: boolean): void {
    window.clearTimeout(this.copyTimer);
    this.copyBtn.removeAttribute('data-copied');
    this.copyBtn.removeAttribute('data-failed');
    let message = ok ? 'Copied' : 'Copy failed';
    if (message === this.lastStatusMessage) {
      message += '\u00A0';
    }
    this.lastStatusMessage = message;
    this.copyStatusEl.textContent = message;
    this.copyBtn.setAttribute(ok ? 'data-copied' : 'data-failed', '');
    this.copyTimer = window.setTimeout(() => {
      this.copyBtn.removeAttribute('data-copied');
      this.copyBtn.removeAttribute('data-failed');
      this.copyStatusEl.textContent = '';
    }, COPY_FEEDBACK_MS);
  }
}

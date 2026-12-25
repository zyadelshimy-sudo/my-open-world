import * as THREE from 'three';

/**
 * Small toggleable FPS / draw-call / triangle badge.
 * Updates DOM text at 2 Hz so it adds zero overhead.
 * Tapping cycles between `60 FPS` and `60 FPS · 38 dc · 42k` immediately.
 */
export class StatsBadge {
  private readonly buttonEl: HTMLButtonElement;
  private readonly compactEl: HTMLElement;
  private readonly expandedEl: HTMLElement;

  private expanded = false;
  private visible = true;
  private frameCount = 0;
  private accumTime = 0;

  private lastFps = 60;
  private lastCalls = 0;
  private lastTris = 0;

  constructor() {
    this.buttonEl = document.getElementById('stats-badge') as HTMLButtonElement;
    this.compactEl = document.getElementById('stats-compact')!;
    this.expandedEl = document.getElementById('stats-expanded')!;
    this.expandedEl.hidden = true;

    // Prevent touch/pointer listeners underneath from interfering with taps on the pill
    this.buttonEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.buttonEl.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });

    this.buttonEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.expanded = !this.expanded;
      this.expandedEl.hidden = true;
      this.buttonEl.setAttribute('aria-expanded', String(this.expanded));
      this.renderText();
    });
  }

  public setVisible(show: boolean): void {
    this.visible = show;
    this.buttonEl.hidden = !show;
  }

  private renderText(): void {
    if (this.expanded) {
      const trisLabel =
        this.lastTris >= 1000 ? `${Math.round(this.lastTris / 1000)}k` : `${this.lastTris}`;
      this.compactEl.textContent = `${this.lastFps} FPS · ${this.lastCalls} dc · ${trisLabel}`;
    } else {
      this.compactEl.textContent = `${this.lastFps} FPS`;
    }
  }

  public update(renderer: THREE.WebGLRenderer, _activeChunks: number, dt: number): void {
    if (!this.visible) return;
    const info = renderer.info.render;
    if (this.lastCalls === 0 && info.calls > 0) {
      this.lastCalls = info.calls;
      this.lastTris = info.triangles;
      if (this.expanded) this.renderText();
    }

    this.frameCount++;
    this.accumTime += dt;
    if (this.accumTime < 0.5) return;

    this.lastFps = Math.round(this.frameCount / this.accumTime);
    this.lastCalls = info.calls;
    this.lastTris = info.triangles;
    this.frameCount = 0;
    this.accumTime = 0;

    this.buttonEl.classList.toggle('is-warn', this.lastFps < 45);
    this.renderText();
  }
}

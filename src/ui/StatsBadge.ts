import * as THREE from 'three';

/**
 * Small toggleable FPS / draw-call / triangle / chunk badge.
 * Updates DOM text at 2 Hz so it adds zero overhead.
 * Tapping toggles live draw calls (`60 FPS · 42 dc`) and triangle/chunk breakdown immediately.
 */
export class StatsBadge {
  private readonly buttonEl: HTMLButtonElement;
  private readonly compactEl: HTMLElement;
  private readonly expandedEl: HTMLElement;
  private readonly callsEl: HTMLElement;
  private readonly trisEl: HTMLElement;
  private readonly chunksEl: HTMLElement;

  private expanded = false;
  private visible = true;
  private frameCount = 0;
  private accumTime = 0;

  private lastFps = 60;
  private lastCalls = 0;
  private lastTris = 0;
  private lastChunks = 0;

  constructor() {
    this.buttonEl = document.getElementById('stats-badge') as HTMLButtonElement;
    this.compactEl = document.getElementById('stats-compact')!;
    this.expandedEl = document.getElementById('stats-expanded')!;
    this.callsEl = document.getElementById('stats-calls')!;
    this.trisEl = document.getElementById('stats-tris')!;
    this.chunksEl = document.getElementById('stats-chunks')!;

    this.buttonEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.expanded = !this.expanded;
      this.expandedEl.hidden = !this.expanded;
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
      this.compactEl.textContent = `${this.lastFps} FPS · ${this.lastCalls} dc`;
      this.callsEl.hidden = true;
      this.trisEl.textContent = `${(this.lastTris / 1000).toFixed(1)}k tris`;
      this.chunksEl.textContent = `${this.lastChunks} chunks`;
    } else {
      this.compactEl.textContent = `${this.lastFps} FPS`;
    }
  }

  public update(renderer: THREE.WebGLRenderer, activeChunks: number, dt: number): void {
    if (!this.visible) return;
    this.frameCount++;
    this.accumTime += dt;
    if (this.accumTime < 0.5) return;

    const info = renderer.info.render;
    this.lastFps = Math.round(this.frameCount / this.accumTime);
    this.lastCalls = info.calls;
    this.lastTris = info.triangles;
    this.lastChunks = activeChunks;
    this.frameCount = 0;
    this.accumTime = 0;

    this.buttonEl.classList.toggle('is-warn', this.lastFps < 45);
    this.renderText();
  }
}

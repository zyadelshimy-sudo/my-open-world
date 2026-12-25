import * as THREE from 'three';

/**
 * Small toggleable FPS / draw-call / triangle / chunk badge.
 * Updates DOM text at 2 Hz so it adds zero overhead.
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

  constructor() {
    this.buttonEl = document.getElementById('stats-badge') as HTMLButtonElement;
    this.compactEl = document.getElementById('stats-compact')!;
    this.expandedEl = document.getElementById('stats-expanded')!;
    this.callsEl = document.getElementById('stats-calls')!;
    this.trisEl = document.getElementById('stats-tris')!;
    this.chunksEl = document.getElementById('stats-chunks')!;

    this.buttonEl.addEventListener('click', () => {
      this.expanded = !this.expanded;
      this.expandedEl.hidden = !this.expanded;
      this.buttonEl.setAttribute('aria-expanded', String(this.expanded));
    });
  }

  public setVisible(show: boolean): void {
    this.visible = show;
    this.buttonEl.hidden = !show;
  }

  public update(renderer: THREE.WebGLRenderer, activeChunks: number, dt: number): void {
    if (!this.visible) return;
    this.frameCount++;
    this.accumTime += dt;
    if (this.accumTime < 0.5) return;

    const fps = Math.round(this.frameCount / this.accumTime);
    this.frameCount = 0;
    this.accumTime = 0;

    this.compactEl.textContent = `${fps} FPS`;
    this.buttonEl.classList.toggle('is-warn', fps < 45);

    if (this.expanded) {
      const info = renderer.info.render;
      this.callsEl.textContent = `${info.calls} calls`;
      this.trisEl.textContent = `${(info.triangles / 1000).toFixed(1)}k tris`;
      this.chunksEl.textContent = `${activeChunks} chunks`;
    }
  }
}

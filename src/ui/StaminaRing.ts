const RING_CIRCUMFERENCE = 2 * Math.PI * 18; // r = 18

/**
 * Zelda-style circular SVG Stamina Ring that stays hidden when full,
 * smoothly drains while sprinting/gliding/dashing, and shifts to warm coral when exhausted.
 * Minimal DOM writes (only updates when values actually change).
 */
export class StaminaRing {
  private readonly containerEl: HTMLElement;
  private readonly arcEl: SVGCircleElement;

  private lastRounded = -1;
  private lastExhausted = false;
  private lastVisible = false;

  constructor() {
    this.containerEl = document.getElementById('stamina-ring')!;
    this.arcEl = document.getElementById('stamina-arc') as unknown as SVGCircleElement;
    this.arcEl.style.strokeDasharray = `${RING_CIRCUMFERENCE.toFixed(2)}`;
    this.arcEl.style.strokeDashoffset = '0';
  }

  public update(stamina: number, isExhausted: boolean): void {
    const clamped = stamina < 0 ? 0 : stamina > 1 ? 1 : stamina;
    const shouldShow = clamped < 0.995 || isExhausted;

    if (shouldShow !== this.lastVisible) {
      this.lastVisible = shouldShow;
      this.containerEl.classList.toggle('is-visible', shouldShow);
    }

    if (isExhausted !== this.lastExhausted) {
      this.lastExhausted = isExhausted;
      this.containerEl.classList.toggle('is-exhausted', isExhausted);
    }

    // Quantize to 0.5% steps to prevent unnecessary DOM style writes
    const rounded = Math.round(clamped * 200);
    if (rounded !== this.lastRounded) {
      this.lastRounded = rounded;
      const offset = RING_CIRCUMFERENCE * (1 - clamped);
      this.arcEl.style.strokeDashoffset = offset.toFixed(2);
    }
  }
}

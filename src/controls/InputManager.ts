/**
 * Unified input state combining mobile touch controls and keyboard/mouse fallback.
 * Zero per-frame allocations.
 */
export class InputManager {
  // Normalized movement vector in [-1, 1] (x = right, y = forward)
  public moveX = 0;
  public moveY = 0;
  public sprinting = false;

  // Accumulated camera orbit deltas (radians), consumed each frame
  public lookDeltaX = 0;
  public lookDeltaY = 0;

  // Edge-triggered action flags
  private jumpQueued = false;
  private glideDashQueued = false;

  // Touch inputs written by TouchControls
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchSprint = false;

  // Keyboard state
  private readonly keys = new Set<string>();
  private isMouseDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;

  constructor(canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);

    // Mouse-drag orbit fallback for desktop browsers
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
  }

  public setTouchMove(x: number, y: number, sprint: boolean): void {
    this.touchMoveX = x;
    this.touchMoveY = y;
    this.touchSprint = sprint;
  }

  public addLookDelta(dx: number, dy: number): void {
    this.lookDeltaX += dx;
    this.lookDeltaY += dy;
  }

  public triggerJump(): void {
    this.jumpQueued = true;
  }

  public triggerGlideOrDash(): void {
    this.glideDashQueued = true;
  }

  public consumeJump(): boolean {
    const val = this.jumpQueued;
    this.jumpQueued = false;
    return val;
  }

  public consumeGlideOrDash(): boolean {
    const val = this.glideDashQueued;
    this.glideDashQueued = false;
    return val;
  }

  public consumeLookDelta(out: { x: number; y: number }): void {
    out.x = this.lookDeltaX;
    out.y = this.lookDeltaY;
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
  }

  public update(): void {
    let kx = 0;
    let ky = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ky += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) ky -= 1;

    if (kx !== 0 || ky !== 0) {
      const len = Math.hypot(kx, ky);
      this.moveX = kx / len;
      this.moveY = ky / len;
      this.sprinting = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    } else {
      this.moveX = this.touchMoveX;
      this.moveY = this.touchMoveY;
      this.sprinting = this.touchSprint;
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.closest('dialog[open]') || target.tagName === 'INPUT' || target.tagName === 'BUTTON')) {
      return;
    }
    this.keys.add(e.code);
    if (e.code === 'Space') {
      e.preventDefault();
      this.jumpQueued = true;
    } else if (e.code === 'KeyE' || e.code === 'KeyF') {
      this.glideDashQueued = true;
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.isMouseDragging = false;
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    this.isMouseDragging = true;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.isMouseDragging) return;
    const dx = e.clientX - this.lastMouseX;
    const dy = e.clientY - this.lastMouseY;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;
    this.lookDeltaX += dx * 0.0055;
    this.lookDeltaY += dy * 0.0045;
  };

  private readonly onMouseUp = (): void => {
    this.isMouseDragging = false;
  };
}

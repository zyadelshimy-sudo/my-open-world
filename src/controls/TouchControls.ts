import { InputManager } from './InputManager';

const MAX_STICK_RADIUS = 52;
const SPRINT_THRESHOLD = 0.82;

/**
 * Mobile touch control layer:
 * - Left-screen floating virtual thumbstick (walk + auto-sprint at full tilt)
 * - Right-screen touch-drag orbit camera
 * - Bottom-right Jump and Glide/Dash buttons
 * Uses Pointer/Touch IDs cleanly so simultaneous move + look + jump never conflict.
 */
export class TouchControls {
  private readonly input: InputManager;
  private readonly joystickZone: HTMLElement;
  private readonly joystickBase: HTMLElement;
  private readonly joystickKnob: HTMLElement;
  private readonly sprintRing: HTMLElement;
  private readonly lookZone: HTMLElement;
  private readonly btnJump: HTMLButtonElement;
  private readonly btnGlide: HTMLButtonElement;
  private readonly btnGlideLabel: HTMLElement;

  private stickTouchId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;

  private lookTouchId: number | null = null;
  private lastLookX = 0;
  private lastLookY = 0;

  private lastIsAirborne = false;
  private lastIsGliding = false;

  constructor(input: InputManager) {
    this.input = input;

    this.joystickZone = document.getElementById('joystick-zone')!;
    this.joystickBase = document.getElementById('joystick-base')!;
    this.joystickKnob = document.getElementById('joystick-knob')!;
    this.sprintRing = document.getElementById('sprint-ring')!;
    this.lookZone = document.getElementById('look-zone')!;
    this.btnJump = document.getElementById('btn-jump') as HTMLButtonElement;
    this.btnGlide = document.getElementById('btn-glide') as HTMLButtonElement;
    this.btnGlideLabel = document.getElementById('btn-glide-label')!;

    this.bindJoystickEvents();
    this.bindLookEvents();
    this.bindActionButtons();
  }

  private bindJoystickEvents(): void {
    this.joystickZone.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        if (this.stickTouchId !== null) return;
        const t = e.changedTouches[0];
        if (!t) return;
        this.stickTouchId = t.identifier;
        this.stickOriginX = t.clientX;
        this.stickOriginY = t.clientY;

        this.joystickBase.style.left = `${t.clientX}px`;
        this.joystickBase.style.top = `${t.clientY}px`;
        this.joystickBase.classList.add('is-active');
        this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0px)';
        this.sprintRing.classList.remove('is-sprinting');
      },
      { passive: false }
    );

    this.joystickZone.addEventListener(
      'touchmove',
      (e) => {
        if (this.stickTouchId === null) return;
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier !== this.stickTouchId) continue;

          const dx = t.clientX - this.stickOriginX;
          const dy = t.clientY - this.stickOriginY;
          const dist = Math.hypot(dx, dy);
          const clamped = Math.min(dist, MAX_STICK_RADIUS);
          const angle = Math.atan2(dy, dx);
          const kx = Math.cos(angle) * clamped;
          const ky = Math.sin(angle) * clamped;

          this.joystickKnob.style.transform = `translate3d(${kx}px, ${ky}px, 0px)`;

          const norm = clamped / MAX_STICK_RADIUS;
          if (norm < 0.1) {
            this.input.setTouchMove(0, 0, false);
            this.sprintRing.classList.remove('is-sprinting');
          } else {
            const sprint = norm >= SPRINT_THRESHOLD;
            this.input.setTouchMove(kx / MAX_STICK_RADIUS, -ky / MAX_STICK_RADIUS, sprint);
            this.sprintRing.classList.toggle('is-sprinting', sprint);
          }
          break;
        }
      },
      { passive: false }
    );

    const endStick = (e: TouchEvent): void => {
      if (this.stickTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.stickTouchId) {
          this.stickTouchId = null;
          this.joystickBase.classList.remove('is-active');
          this.joystickBase.style.left = '';
          this.joystickBase.style.top = '';
          this.sprintRing.classList.remove('is-sprinting');
          this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0px)';
          this.input.setTouchMove(0, 0, false);
          break;
        }
      }
    };

    this.joystickZone.addEventListener('touchend', endStick, { passive: true });
    this.joystickZone.addEventListener('touchcancel', endStick, { passive: true });
  }

  private bindLookEvents(): void {
    this.lookZone.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        if (this.lookTouchId !== null) return;
        const t = e.changedTouches[0];
        if (!t) return;
        this.lookTouchId = t.identifier;
        this.lastLookX = t.clientX;
        this.lastLookY = t.clientY;
      },
      { passive: false }
    );

    this.lookZone.addEventListener(
      'touchmove',
      (e) => {
        if (this.lookTouchId === null) return;
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier !== this.lookTouchId) continue;
          const dx = t.clientX - this.lastLookX;
          const dy = t.clientY - this.lastLookY;
          this.lastLookX = t.clientX;
          this.lastLookY = t.clientY;
          this.input.addLookDelta(dx * 0.0068, dy * 0.0052);
          break;
        }
      },
      { passive: false }
    );

    const endLook = (e: TouchEvent): void => {
      if (this.lookTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.lookTouchId) {
          this.lookTouchId = null;
          break;
        }
      }
    };

    this.lookZone.addEventListener('touchend', endLook, { passive: true });
    this.lookZone.addEventListener('touchcancel', endLook, { passive: true });
  }

  private bindActionButtons(): void {
    const pressJump = (e: Event): void => {
      e.preventDefault();
      this.btnJump.classList.add('is-pressed');
      this.input.triggerJump();
    };
    const releaseJump = (): void => {
      this.btnJump.classList.remove('is-pressed');
    };

    this.btnJump.addEventListener('touchstart', pressJump, { passive: false });
    this.btnJump.addEventListener('touchend', releaseJump, { passive: true });
    this.btnJump.addEventListener('touchcancel', releaseJump, { passive: true });
    this.btnJump.addEventListener('mousedown', pressJump);
    this.btnJump.addEventListener('mouseup', releaseJump);
    this.btnJump.addEventListener('mouseleave', releaseJump);

    const pressGlide = (e: Event): void => {
      e.preventDefault();
      this.btnGlide.classList.add('is-pressed');
      this.input.triggerGlideOrDash();
    };
    const releaseGlide = (): void => {
      this.btnGlide.classList.remove('is-pressed');
    };

    this.btnGlide.addEventListener('touchstart', pressGlide, { passive: false });
    this.btnGlide.addEventListener('touchend', releaseGlide, { passive: true });
    this.btnGlide.addEventListener('touchcancel', releaseGlide, { passive: true });
    this.btnGlide.addEventListener('mousedown', pressGlide);
    this.btnGlide.addEventListener('mouseup', releaseGlide);
    this.btnGlide.addEventListener('mouseleave', releaseGlide);
  }

  /**
   * Updates the secondary button label only when airborne/gliding state changes (zero DOM thrash).
   */
  public syncActionState(isAirborne: boolean, isGliding: boolean): void {
    if (isAirborne === this.lastIsAirborne && isGliding === this.lastIsGliding) return;
    this.lastIsAirborne = isAirborne;
    this.lastIsGliding = isGliding;
    this.btnGlideLabel.textContent = isAirborne ? (isGliding ? 'DROP' : 'GLIDE') : 'DASH';
    this.btnGlide.classList.toggle('is-gliding', isGliding);
  }
}

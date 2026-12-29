import { InputManager } from './InputManager';
import { type WeaponId } from '../player/CharacterMesh';

const MAX_STICK_RADIUS = 52;
const SPRINT_THRESHOLD = 0.82;
const GUST_RING_CIRCUMFERENCE = 2 * Math.PI * 25;
const ATTACK_RING_CIRCUMFERENCE = 2 * Math.PI * 33;

/**
 * Mobile touch control layer:
 * - Left-screen floating virtual thumbstick (walk + auto-sprint at full tilt)
 * - Right-screen touch-drag orbit camera
 * - Bottom-right ergonomic combat & traversal cluster:
 *   Attack (Blade / Bow hold-charge / Staff 2.5s CD), Weapon Swap, Wind-Hook Grapple,
 *   Gust Blast (4s CD), Dodge Roll / 360° Air Spin / Boost / Glide, Hoverboard Mount, Jump.
 * Uses Pointer/Touch IDs cleanly so simultaneous move + look + combat never conflict.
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
  private readonly btnAttack: HTMLButtonElement;
  private readonly btnAttackLabel: HTMLElement | null;
  private readonly attackCdArc: SVGCircleElement | null;
  private readonly btnWeaponSwap: HTMLButtonElement | null;
  private readonly btnWeaponSwapLabel: HTMLElement | null;
  private readonly btnGrapple: HTMLButtonElement | null;
  private readonly btnGust: HTMLButtonElement;
  private readonly btnGustLabel: HTMLElement;
  private readonly btnMount: HTMLButtonElement | null;
  private readonly btnMountLabel: HTMLElement | null;
  private readonly gustCdArc: SVGCircleElement | null;

  private stickTouchId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;

  private lookTouchId: number | null = null;
  private lastLookX = 0;
  private lastLookY = 0;

  private lastIsAirborne = false;
  private lastIsGliding = false;
  private lastIsMounted = false;
  private lastIsBoosting = false;
  private lastGustLabel = 'GUST';
  private lastGustOnCooldown = false;
  private lastGustDashOffset = -1;
  private lastGrappleVisible = false;
  private lastWeapon: WeaponId | '' = '';
  private lastAttackLabel = 'BLADE';
  private lastAttackCdActive = false;
  private lastBowCharging = false;
  private lastAttackDashOffset = -1;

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
    this.btnAttack = document.getElementById('btn-attack') as HTMLButtonElement;
    this.btnAttackLabel = document.getElementById('btn-attack-label');
    this.attackCdArc = document.getElementById('attack-cd-arc') as SVGCircleElement | null;
    this.btnWeaponSwap = document.getElementById('btn-weapon-swap') as HTMLButtonElement | null;
    this.btnWeaponSwapLabel = document.getElementById('btn-weapon-swap-label');
    this.btnGrapple = document.getElementById('btn-grapple') as HTMLButtonElement | null;
    this.btnGust = document.getElementById('btn-gust') as HTMLButtonElement;
    this.btnGustLabel = document.getElementById('btn-gust-label')!;
    this.btnMount = document.getElementById('btn-mount') as HTMLButtonElement | null;
    this.btnMountLabel = document.getElementById('btn-mount-label');
    this.gustCdArc = document.getElementById('gust-cd-arc') as SVGCircleElement | null;
    if (this.gustCdArc) {
      this.gustCdArc.style.strokeDasharray = `${GUST_RING_CIRCUMFERENCE.toFixed(1)}`;
      this.gustCdArc.style.strokeDashoffset = '0';
    }
    if (this.attackCdArc) {
      this.attackCdArc.style.strokeDasharray = `${ATTACK_RING_CIRCUMFERENCE.toFixed(1)}`;
      this.attackCdArc.style.strokeDashoffset = `${ATTACK_RING_CIRCUMFERENCE.toFixed(1)}`;
    }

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

  private bindButton(btn: HTMLButtonElement, onPress: () => void, onRelease?: () => void): void {
    const press = (e: Event): void => {
      e.preventDefault();
      e.stopPropagation();
      btn.classList.add('is-pressed');
      onPress();
    };
    const release = (): void => {
      btn.classList.remove('is-pressed');
      onRelease?.();
    };
    btn.addEventListener('touchstart', press, { passive: false });
    btn.addEventListener('touchend', release, { passive: true });
    btn.addEventListener('touchcancel', release, { passive: true });
    btn.addEventListener('mousedown', press);
    btn.addEventListener('mouseup', release);
    btn.addEventListener('mouseleave', release);
  }

  private bindActionButtons(): void {
    this.bindButton(
      this.btnJump,
      () => {
        this.input.setTouchJumpHeld(true);
        this.input.triggerJump();
      },
      () => {
        this.input.setTouchJumpHeld(false);
      }
    );
    this.bindButton(this.btnGlide, () => this.input.triggerGlideOrDash());
    this.bindButton(
      this.btnAttack,
      () => {
        this.input.setTouchAttackHeld(true);
        this.input.triggerAttack();
      },
      () => {
        this.input.setTouchAttackHeld(false);
      }
    );
    this.bindButton(this.btnGust, () => this.input.triggerGustBlast());
    if (this.btnMount) {
      this.bindButton(this.btnMount, () => this.input.triggerMountToggle());
    }
    if (this.btnGrapple) {
      this.bindButton(this.btnGrapple, () => this.input.triggerGrapple());
    }
    if (this.btnWeaponSwap) {
      this.bindButton(this.btnWeaponSwap, () => this.input.triggerWeaponSwap());
    }
  }

  /**
   * Updates action button labels only when state changes (zero DOM thrash).
   */
  public syncActionState(
    isAirborne: boolean,
    isGliding: boolean,
    isMounted = false,
    isBoosting = false
  ): void {
    if (
      isAirborne === this.lastIsAirborne &&
      isGliding === this.lastIsGliding &&
      isMounted === this.lastIsMounted &&
      isBoosting === this.lastIsBoosting
    ) {
      return;
    }
    this.lastIsAirborne = isAirborne;
    this.lastIsGliding = isGliding;
    this.lastIsMounted = isMounted;
    this.lastIsBoosting = isBoosting;

    if (isMounted) {
      this.btnGlideLabel.textContent = isAirborne ? '360°' : 'BOOST';
    } else {
      this.btnGlideLabel.textContent = isAirborne ? (isGliding ? 'DROP' : 'GLIDE') : 'ROLL';
    }
    this.btnGlide.classList.toggle('is-gliding', isGliding);
    this.btnGlide.classList.toggle('is-boosting', isMounted && isBoosting);
    if (this.btnMount) {
      this.btnMount.classList.toggle('is-mounted', isMounted);
      this.btnMount.setAttribute('aria-pressed', String(isMounted));
    }
    if (this.btnMountLabel) {
      this.btnMountLabel.textContent = isMounted ? 'OFF' : 'BOARD';
    }
  }

  /**
   * Shows or hides the glowing cyan Wind-Hook Grapple button when an anchor is locked within 34m.
   */
  public syncGrappleState(hasLockedAnchor: boolean): void {
    if (!this.btnGrapple || hasLockedAnchor === this.lastGrappleVisible) return;
    this.lastGrappleVisible = hasLockedAnchor;
    this.btnGrapple.hidden = !hasLockedAnchor;
  }

  public resetAll(): void {
    this.stickTouchId = null;
    this.lookTouchId = null;
    this.joystickBase.classList.remove('is-active');
    this.joystickBase.style.left = '';
    this.joystickBase.style.top = '';
    this.sprintRing.classList.remove('is-sprinting');
    this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0px)';
    this.btnJump.classList.remove('is-pressed');
    this.btnGlide.classList.remove('is-pressed');
    this.btnAttack.classList.remove('is-pressed');
    this.btnGust.classList.remove('is-pressed');
    this.btnMount?.classList.remove('is-pressed');
    this.btnGrapple?.classList.remove('is-pressed');
    this.btnWeaponSwap?.classList.remove('is-pressed');
    this.input.resetAll();
  }

  /**
   * Syncs the active 3-weapon elemental icon, color tint, Sun Bow charge ring, and Frost Staff 2.5s cooldown ring.
   */
  public syncWeaponState(
    weapon: WeaponId,
    frostCd: number,
    frostTotal: number,
    bowChargeRatio: number
  ): void {
    if (weapon !== this.lastWeapon) {
      this.lastWeapon = weapon;
      this.btnAttack.dataset.weapon = weapon;
      const nextWeapon: WeaponId = weapon === 'blade' ? 'bow' : weapon === 'bow' ? 'staff' : 'blade';
      if (this.btnWeaponSwap) {
        this.btnWeaponSwap.dataset.weapon = weapon;
        this.btnWeaponSwap.dataset.nextWeapon = nextWeapon;
        this.btnWeaponSwap.setAttribute(
          'aria-label',
          nextWeapon === 'bow'
            ? 'Swap to Sun Bow'
            : nextWeapon === 'staff'
              ? 'Swap to Frost Staff'
              : 'Swap to Wind Blade'
        );
      }
      if (this.btnWeaponSwapLabel) {
        this.btnWeaponSwapLabel.textContent = 'SWAP';
      }
      this.btnAttack.setAttribute(
        'aria-label',
        weapon === 'blade'
          ? 'Wind Blade Attack'
          : weapon === 'bow'
            ? 'Sun Bow Shoot or Hold to Charge'
            : 'Frost Staff Freeze Wave'
      );
    }

    const staffOnCd = weapon === 'staff' && frostCd > 0.04;
    const bowCharging = weapon === 'bow' && bowChargeRatio > 0.05;

    if (staffOnCd !== this.lastAttackCdActive) {
      this.lastAttackCdActive = staffOnCd;
      this.btnAttack.classList.toggle('is-cooldown', staffOnCd);
    }
    if (bowCharging !== this.lastBowCharging) {
      this.lastBowCharging = bowCharging;
      this.btnAttack.classList.toggle('is-charging', bowCharging);
    }

    const label = staffOnCd
      ? `${(Math.ceil(frostCd * 10) / 10).toFixed(1)}s`
      : bowCharging && bowChargeRatio >= 0.8
        ? 'FULL!'
        : weapon === 'blade'
          ? 'BLADE'
          : weapon === 'bow'
            ? 'BOW'
            : 'FROST';
    if (label !== this.lastAttackLabel && this.btnAttackLabel) {
      this.lastAttackLabel = label;
      this.btnAttackLabel.textContent = label;
    }

    if (this.attackCdArc) {
      let targetOffset = ATTACK_RING_CIRCUMFERENCE;
      if (staffOnCd) {
        const ratio = Math.max(0, Math.min(1, frostCd / Math.max(0.1, frostTotal)));
        targetOffset = Math.round(ratio * ATTACK_RING_CIRCUMFERENCE * 10) / 10;
      } else if (bowCharging) {
        const ratio = Math.max(0, Math.min(1, 1 - bowChargeRatio));
        targetOffset = Math.round(ratio * ATTACK_RING_CIRCUMFERENCE * 10) / 10;
      } else {
        targetOffset = Math.round(ATTACK_RING_CIRCUMFERENCE * 10) / 10;
      }
      if (targetOffset !== this.lastAttackDashOffset) {
        this.lastAttackDashOffset = targetOffset;
        this.attackCdArc.style.strokeDashoffset = `${targetOffset}`;
      }
    }
  }

  /**
   * Updates Gust Blast cooldown radial ring & countdown text with minimal DOM writes.
   */
  public syncGustCooldown(remaining: number, total: number): void {
    const onCd = remaining > 0.04;
    if (onCd !== this.lastGustOnCooldown) {
      this.lastGustOnCooldown = onCd;
      this.btnGust.classList.toggle('is-cooldown', onCd);
    }

    const label = onCd ? `${Math.ceil(remaining * 10) / 10}s` : 'GUST';
    if (label !== this.lastGustLabel) {
      this.lastGustLabel = label;
      this.btnGustLabel.textContent = label;
    }

    if (this.gustCdArc) {
      const ratio = onCd ? Math.max(0, Math.min(1, remaining / total)) : 0;
      const offset = Math.round(ratio * GUST_RING_CIRCUMFERENCE * 10) / 10;
      if (offset !== this.lastGustDashOffset) {
        this.lastGustDashOffset = offset;
        this.gustCdArc.style.strokeDashoffset = `${offset}`;
      }
    }
  }
}

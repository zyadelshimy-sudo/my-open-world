import * as THREE from 'three';

export type PlayerAnimState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'takeoff'
  | 'rise'
  | 'fall'
  | 'land'
  | 'glide'
  | 'climb'
  | 'mantle'
  | 'wall_run'
  | 'grapple'
  | 'hoverboard'
  | 'slide'
  | 'roll'
  | 'melee_slash'
  | 'melee_dive'
  | 'bow_draw'
  | 'bow_release'
  | 'staff_cast'
  | 'hurt'
  | 'death';

export interface CharacterAnimInput {
  horizSpeed: number;
  velY: number;
  isGrounded: boolean;
  isGliding: boolean;
  isDashing: boolean;
  isSliding: boolean;
  isClimbing: boolean;
  isMantling: boolean;
  climbPhase: number;
  isMounted: boolean;
  isHoverBoosting: boolean;
  isBridgeGrinding: boolean;
  boardPitch: number;
  airSpinProgress: number;
  isGrappling: boolean;
  wallRunSide: number;
  isAttacking: boolean;
  isDiveAttacking: boolean;
  isBowDrawing: boolean;
  bowChargeRatio: number;
  isHurtIframe: boolean;
  isDead: boolean;
  turnBank: number;
  windStrength: number;
  elapsedTime: number;
  /** World-space direction from the player toward the grapple anchor (grapple reach pose) */
  grappleDirX: number;
  grappleDirY: number;
  grappleDirZ: number;
}

export function createDefaultAnimInput(): CharacterAnimInput {
  return {
    horizSpeed: 0,
    velY: 0,
    isGrounded: true,
    isGliding: false,
    isDashing: false,
    isSliding: false,
    isClimbing: false,
    isMantling: false,
    climbPhase: 0,
    isMounted: false,
    isHoverBoosting: false,
    isBridgeGrinding: false,
    boardPitch: 0,
    airSpinProgress: 0,
    isGrappling: false,
    wallRunSide: 0,
    isAttacking: false,
    isDiveAttacking: false,
    isBowDrawing: false,
    bowChargeRatio: 0,
    isHurtIframe: false,
    isDead: false,
    turnBank: 0,
    windStrength: 1.0,
    elapsedTime: 0,
    grappleDirX: 0,
    grappleDirY: 0.6,
    grappleDirZ: 0.8,
  };
}

export interface AnimatorActionSet {
  idle?: THREE.AnimationAction;
  idleNeutral?: THREE.AnimationAction;
  walk?: THREE.AnimationAction;
  run?: THREE.AnimationAction;
  roll?: THREE.AnimationAction;
  slash?: THREE.AnimationAction;
  punch?: THREE.AnimationAction;
  hit?: THREE.AnimationAction;
  hit2?: THREE.AnimationAction;
  death?: THREE.AnimationAction;
  interact?: THREE.AnimationAction;
  bowShoot?: THREE.AnimationAction;
  // Optional retargeted UAL1/UAL2 clips (only enabled when verified distortion-free)
  jumpStart?: THREE.AnimationAction;
  jumpLoop?: THREE.AnimationAction;
  jumpLand?: THREE.AnimationAction;
  spellShoot?: THREE.AnimationAction;
  slideLoop?: THREE.AnimationAction;
  climbUp?: THREE.AnimationAction;
}

export interface AnimatorTimers {
  takeoffTimer: number;
  landTimer: number;
  hurtTimer: number;
  slashTimer: number;
  bowReleaseTimer: number;
  staffCastTimer: number;
  deathPlaying: boolean;
}

/**
 * Clean priority-based animation state machine for Windcrest's explorer.
 * Resolves the exact logical `PlayerAnimState` every frame without ever delaying player input.
 */
export function resolvePlayerAnimState(input: CharacterAnimInput, t: AnimatorTimers): PlayerAnimState {
  if (input.isDead || t.deathPlaying) return 'death';
  if (t.hurtTimer > 0) return 'hurt';
  if (input.isGrappling) return 'grapple';
  if (input.isMantling) return 'mantle';
  if (input.wallRunSide !== 0) return 'wall_run';
  if (input.isClimbing) return 'climb';
  if (input.isDiveAttacking) return 'melee_dive';
  if (input.isBowDrawing) return 'bow_draw';
  if (t.bowReleaseTimer > 0) return 'bow_release';
  if (t.staffCastTimer > 0) return 'staff_cast';
  if (t.slashTimer > 0) return 'melee_slash';
  if (input.isDashing) return 'roll';
  if (input.isMounted) return 'hoverboard';
  if (input.isSliding) return 'slide';
  if (input.isGliding) return 'glide';
  if (!input.isGrounded) {
    if (t.takeoffTimer > 0) return 'takeoff';
    return input.velY > 0.6 ? 'rise' : 'fall';
  }
  if (t.landTimer > 0 && input.horizSpeed < 2.2) return 'land';
  if (input.horizSpeed > 6.0) return 'run';
  if (input.horizSpeed > 0.35) return 'walk';
  return 'idle';
}

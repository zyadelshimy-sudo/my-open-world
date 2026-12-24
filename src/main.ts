import './style.css';
import { Engine } from './core/Engine';
import { ChunkManager } from './world/ChunkManager';
import { Watchtower } from './world/Watchtower';
import { PlayerController } from './player/PlayerController';
import { InputManager } from './controls/InputManager';
import { TouchControls } from './controls/TouchControls';
import { OrbitCamera } from './controls/OrbitCamera';
import { Compass } from './ui/Compass';
import { StatsBadge } from './ui/StatsBadge';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;

// Prevent iOS Safari pinch/gesture zoom on the game surface
document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });

const engine = new Engine(canvas);
const chunkManager = new ChunkManager(engine.scene);
const watchtower = new Watchtower(engine.scene);
const player = new PlayerController(engine.scene);

const input = new InputManager(canvas);
const touchControls = new TouchControls(input);
const orbitCamera = new OrbitCamera();

const compass = new Compass();
const statsBadge = new StatsBadge();

// Pre-warm immediate 3x3 chunks around spawn for an instant playable first frame
chunkManager.prewarmAround(player.position.x, player.position.z);

// Pre-allocated scratch object for camera look delta (zero allocations in animation loop)
const lookDelta = { x: 0, y: 0 };

engine.start((dt, elapsed) => {
  input.update();
  input.consumeLookDelta(lookDelta);
  if (lookDelta.x !== 0 || lookDelta.y !== 0) {
    orbitCamera.applyLookDelta(lookDelta.x, lookDelta.y);
  }

  player.update(input, orbitCamera.yaw, dt, elapsed);
  orbitCamera.update(engine.camera, player.position, player.isGliding, player.isDashing, dt);
  engine.followTarget(player.position);

  chunkManager.update(player.position, elapsed);
  watchtower.update(elapsed);

  touchControls.syncActionState(!player.isGrounded, player.isGliding);
  compass.update(player.position, watchtower.worldPosition, orbitCamera.yaw, dt);
  statsBadge.update(engine.renderer, chunkManager.getActiveChunkCount(), dt);
});

# Performance & Architecture Rules

These rules are permanent constraints for **Windcrest** (`my-open-world`) to guarantee a locked **60 FPS** experience on mid-range smartphones and desktop browsers alike.

## 1. Frame Budget & Rendering Limits
- **Target Frame Rate:** Locked 60 FPS on mid-range mobile GPUs (Snapdragon 7-series / Apple A14+ / equivalent).
- **Draw Calls:** Keep total draw calls strictly **under 100** (`renderer.info.render.calls < 100`).
- **Triangle Budget:** Keep on-screen triangles strictly **under 150,000** (`renderer.info.render.triangles < 150000`).
- **Pixel Ratio Cap:** Always cap device pixel ratio at `Math.min(window.devicePixelRatio, 1.5)`.
- **No Heavy Post-Processing:** Do not add multi-pass post-processing pipelines (SSAO, SSR, heavy bloom, motion blur). Rely on stylized lighting, vertex colors, custom lightweight shaders, and horizon-matched fog.
- **Shadow Map Discipline:** Use a single directional shadow map (`1024×1024`) with a compact frustum (`±52` units) that follows the player snapped to texel increments to prevent shadow swimming.

## 2. Zero Allocations in the Animation Loop
- **Never** instantiate `new THREE.Vector3()`, `new THREE.Matrix4()`, `new THREE.Quaternion()`, `new THREE.Color()`, `new THREE.Euler()`, or any `BufferGeometry` / `Material` inside `requestAnimationFrame` / `update(dt)` / `render()`.
- Pre-allocate all scratch math objects as `private readonly` class fields or module-level constants and reuse them every frame.
- Avoid creating closures, temporary arrays, or formatted strings every frame (throttle HUD text updates to ~5–10 Hz).

## 3. Instancing & Chunk Memory Hygiene
- Use `THREE.InstancedMesh` for **all** repeated environment props: trees (trunks & canopies), boulders, bushes, ruins, and wind-swaying grass.
- Share prop geometries and materials globally; use pooled per-chunk instance slots so all 25 active chunks share a single `InstancedMesh` per prop type (keeping prop draw calls constant regardless of chunk count).
- Stream 64×64-unit chunks in a 5×5 grid around the player with a hard budget of **at most 1 chunk generated per frame** to eliminate frame-time spikes.
- Pool and recycle unloaded chunk `BufferGeometry` objects (or explicitly call `.dispose()` on any non-pooled GPU resources) so GPU and JS heap memory stay flat over arbitrarily long sessions.

## 4. Code Organization
Keep all source code cleanly modularized under `src/`:
- `src/core/` — Renderer, scene, lighting, main loop, and deterministic math/noise utilities.
- `src/shaders/` — Lightweight GLSL shaders (sky dome, wind-swaying grass, stylized water).
- `src/world/` — Deterministic terrain height/biome functions, shared prop geometries, chunk streaming/pooling, and landmarks.
- `src/player/` — Articulated stylized explorer mesh and physics/animation controller.
- `src/controls/` — Unified input state, mobile floating virtual thumbstick + touch-drag orbit, keyboard/mouse fallback, and damped collision-aware camera.
- `src/ui/` — Minimalist compass HUD and toggleable performance badge.

## 5. Mobile UX Rules
- Apply `touch-action: none` and `overscroll-behavior: none` to the viewport and game canvas so mobile browsers never scroll, bounce, or pinch-zoom during play.
- Respect `env(safe-area-inset-*)` and size all touch controls to at least 44×44 CSS pixels.

# @idle-screens/capabilities

## 0.2.3

### Patch Changes

- d899b75: Fix lifecycle races, resource leaks, and hot-loop performance regressions across core, capabilities, and savers:
  - `@idle-screens/core`: `<idle-screen>` no longer gets stuck asleep when it is re-opened during the close fade; overlapping or stale mounts can't dispose a newer one (including a worker whose handshake fails or times out, which now falls back to the main thread); a saver mounted in a hidden tab starts paused; `open()`/`close()` run `untracked()`, so toggling Reduce Motion no longer remounts from `t = 0`; `teardown()` resets the config menu; unmatched capture `ImageBitmap`s are closed; `HTMLElementTagNameMap` knows `'idle-screen'`; browser-extension stacks are not blamed on the saver; the ⌘K/Ctrl+K hotkey leaves text fields alone; `destroy()` removes `window.__idleScreens`; control tracks accept 3-digit hex, wrap negative loop time and ignore non-finite times and negative `dur` consistently in the curve and its integral.
  - `@idle-screens/capabilities`: probed WebGL2 contexts are released (`WEBGL_lose_context`); a software-fallback WebGPU adapter no longer counts as WebGPU, and the adapter probe times out after 2 s. Behaviour change: `backendSupported(caps, 'webgl2')` now requires WebGL2 itself — `webgpu: true` alone no longer satisfies a `webgl2` minimum.
  - `@idle-screens/saver-black-hole`: stop reallocating the canvas backing store every frame and batch victim layout reads before style writes.
  - `@idle-screens/savers-classic`: guard negative `t` in `pipes`, avoid leaking zombie canvases/`GPUDevice` on failed WebGPU init, and fix `messages` description & `hard-rain` phase sign.
  - `@idle-screens/saver-metaquarium`: dispose `InstancedMesh` buffers and the highlight pass's target, guard zero-height camera aspect, cap `lofi-tank` DPR at 2 (backing store and draw transform alike), and remove the `webglcontextlost` listener and pending heal timers on dispose.

## 0.2.2

### Patch Changes

- d897f02: README: note that the package has no runtime dependencies, and which saver uses it. No code change; this release is the first one published through npm Trusted Publishing.

## 0.2.1

### Patch Changes

- 3a4a5bd: v1-ceiling spec surface, perception module, and bug fixes

  **@idle-screens/schema (minor):**

  - **New sprite kinds**: `ring`, `streak`, `rect` with stroke width, gradient tails, and aspect ratios.
  - **New motion types**: `orbit`, `wander`, `warp`, `path` — orbiting parents, Brownian wander, depth-mapped warp stars, waypoint paths.
  - **Ghosting**: frame-persistence smear (`ghosting: 0..0.95`) with deterministic warm-up replay on seeks.
  - **Trails**: afterglow behind moving entities, sampled from past positions with wrap-seam break.
  - **Background drift**: slow sinusoidal gradient oscillation.
  - **Layer lifecycle**: `life: { enter, exit, fade }` for staggered layer fade-in/out.
  - **Links**: inter-entity connections with `nearest`, `chain`, `random` wiring modes.
  - **Pulse wave**: position-derived phase offsets for organic breathing.
  - **Grid layout**: regular grid spawning instead of random scatter.
  - **colorWeights**: weighted random color selection.
  - **Perception module**: `perceiveScene()` — renderer-free analytical scene analysis (luminance grid, braille map, dominance ranking, motion stats) for non-vision LLM agents.
  - **5 new example specs**: aurora, matrix-rain, polygons, night-procession, warp-tunnel.
  - **Bug fixes**: CSS font shorthand ordering, negative speed validation, perceive ring/rect area, cross-platform determinism snapshots.

  **@idle-screens/capabilities (patch):**

  - Test typecheck fix (canvas element casting).

  **@idle-screens/savers-classic (patch):**

  - Test typecheck fix (explicit `this` parameter).

## 0.2.0

### Minor Changes

- 9fa2a68: Add Worker/OffscreenCanvas rendering, new savers (pipes, bsod, flurry, fluid, reaction-diffusion), and schema extensions (static motion, positioning, text alignment, dashboard support)

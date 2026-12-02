# @idle-screens/saver-black-hole

## 3.0.7

### Patch Changes

- d899b75: Fix lifecycle races, resource leaks, and hot-loop performance regressions across core, capabilities, and savers:
  - `@idle-screens/core`: `<idle-screen>` no longer gets stuck asleep when it is re-opened during the close fade; overlapping or stale mounts can't dispose a newer one (including a worker whose handshake fails or times out, which now falls back to the main thread); a saver mounted in a hidden tab starts paused; `open()`/`close()` run `untracked()`, so toggling Reduce Motion no longer remounts from `t = 0`; `teardown()` resets the config menu; unmatched capture `ImageBitmap`s are closed; `HTMLElementTagNameMap` knows `'idle-screen'`; browser-extension stacks are not blamed on the saver; the ⌘K/Ctrl+K hotkey leaves text fields alone; `destroy()` removes `window.__idleScreens`; control tracks accept 3-digit hex, wrap negative loop time and ignore non-finite times and negative `dur` consistently in the curve and its integral.
  - `@idle-screens/capabilities`: probed WebGL2 contexts are released (`WEBGL_lose_context`); a software-fallback WebGPU adapter no longer counts as WebGPU, and the adapter probe times out after 2 s. Behaviour change: `backendSupported(caps, 'webgl2')` now requires WebGL2 itself — `webgpu: true` alone no longer satisfies a `webgl2` minimum.
  - `@idle-screens/saver-black-hole`: stop reallocating the canvas backing store every frame and batch victim layout reads before style writes.
  - `@idle-screens/savers-classic`: guard negative `t` in `pipes`, avoid leaking zombie canvases/`GPUDevice` on failed WebGPU init, and fix `messages` description & `hard-rain` phase sign.
  - `@idle-screens/saver-metaquarium`: dispose `InstancedMesh` buffers and the highlight pass's target, guard zero-height camera aspect, cap `lofi-tank` DPR at 2 (backing store and draw transform alike), and remove the `webglcontextlost` listener and pending heal timers on dispose.
- Updated dependencies [d899b75]
  - @idle-screens/core@0.4.9

## 3.0.6

### Patch Changes

- bc403ec: core `peerDependency` is now `workspace:^` so publishes emit a caret range instead of an exact pin. Mixed-version installs of sibling savers previously failed `npm ci` with ERESOLVE. (`saver-metaquarium` ships the same change in the gateway-resilience changeset.)

## 3.0.5

### Patch Changes

- Updated dependencies [1204859]
  - @idle-screens/core@0.4.5

## 3.0.4

### Patch Changes

- Updated dependencies [374814d]
  - @idle-screens/core@0.4.4

## 3.0.3

### Patch Changes

- Updated dependencies [f0831ef]
  - @idle-screens/core@0.4.3

## 3.0.2

### Patch Changes

- bae7b6b: `SaverManifest.timeModel` (`'closed-form' | 'simulated'`) — a semantic claim
  about how the saver relates to time, so tooling can prefer it over hardcoded
  per-saver capability lists. Catalog savers declare theirs; the playground
  properties panel surfaces the claim.
- Updated dependencies [bae7b6b]
  - @idle-screens/core@0.4.2

## 3.0.1

### Patch Changes

- Updated dependencies [3a10f2c]
  - @idle-screens/core@0.4.1

## 3.0.0

### Patch Changes

- Updated dependencies [072780b]
- Updated dependencies [072780b]
  - @idle-screens/core@0.4.0

## 2.0.0

### Patch Changes

- Updated dependencies [7c68846]
  - @idle-screens/core@0.3.0

## 1.0.0

### Patch Changes

- 9fa2a68: Add Worker/OffscreenCanvas rendering, new savers (pipes, bsod, flurry, fluid, reaction-diffusion), and schema extensions (static motion, positioning, text alignment, dashboard support)
- Updated dependencies [9fa2a68]
  - @idle-screens/core@0.2.0

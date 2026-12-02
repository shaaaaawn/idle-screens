---
"@idle-screens/core": patch
"@idle-screens/capabilities": patch
"@idle-screens/saver-black-hole": patch
"@idle-screens/savers-classic": patch
"@idle-screens/saver-metaquarium": patch
---

Fix lifecycle races, resource leaks, and hot-loop performance regressions across core, capabilities, and savers:
- `@idle-screens/core`: `<idle-screen>` no longer gets stuck asleep when it is re-opened during the close fade; overlapping or stale mounts can't dispose a newer one (including a worker whose handshake fails or times out, which now falls back to the main thread); a saver mounted in a hidden tab starts paused; `open()`/`close()` run `untracked()`, so toggling Reduce Motion no longer remounts from `t = 0`; `teardown()` resets the config menu; unmatched capture `ImageBitmap`s are closed; `HTMLElementTagNameMap` knows `'idle-screen'`; browser-extension stacks are not blamed on the saver; the ⌘K/Ctrl+K hotkey leaves text fields alone; `destroy()` removes `window.__idleScreens`; control tracks accept 3-digit hex, wrap negative loop time and ignore non-finite times and negative `dur` consistently in the curve and its integral.
- `@idle-screens/capabilities`: probed WebGL2 contexts are released (`WEBGL_lose_context`); a software-fallback WebGPU adapter no longer counts as WebGPU, and the adapter probe times out after 2 s. Behaviour change: `backendSupported(caps, 'webgl2')` now requires WebGL2 itself — `webgpu: true` alone no longer satisfies a `webgl2` minimum.
- `@idle-screens/saver-black-hole`: stop reallocating the canvas backing store every frame and batch victim layout reads before style writes.
- `@idle-screens/savers-classic`: guard negative `t` in `pipes`, avoid leaking zombie canvases/`GPUDevice` on failed WebGPU init, and fix `messages` description & `hard-rain` phase sign.
- `@idle-screens/saver-metaquarium`: dispose `InstancedMesh` buffers and the highlight pass's target, guard zero-height camera aspect, cap `lofi-tank` DPR at 2 (backing store and draw transform alike), and remove the `webglcontextlost` listener and pending heal timers on dispose.

---
"@idle-screens/core": patch
"@idle-screens/capabilities": patch
"@idle-screens/saver-black-hole": patch
"@idle-screens/savers-classic": patch
"@idle-screens/saver-metaquarium": patch
---

Fix lifecycle races, resource leaks, and hot-loop performance regressions across core, capabilities, and savers:
- `@idle-screens/core`: fix `<idle-screen>` open/close fade-out race, recheck `mountToken` after `disposeInstance()`, isolate `open()`/`close()` with `untracked()`, pause on hidden tabs, reset menu on `teardown()`, close timed-out capture `ImageBitmap`s, add worker handshake timeout, augment `HTMLElementTagNameMap`, ignore browser-extension rejections and editable-input hotkeys, clean up `window.__idleScreens` on `destroy()`, and harden `control-track` math/hex parsing.
- `@idle-screens/capabilities`: release probed WebGL2 contexts (`WEBGL_lose_context`), reject software fallback WebGPU adapters and add a probe timeout, evaluate DOM globals dynamically, and check `webgl2`/`webgpu` directly in `backendSupported()`.
- `@idle-screens/saver-black-hole`: stop reallocating the canvas backing store every frame and batch victim layout reads before style writes.
- `@idle-screens/savers-classic`: guard negative `t` in `pipes`, avoid leaking zombie canvases/`GPUDevice` on failed WebGPU init, and fix `messages` description & `hard-rain` phase sign.
- `@idle-screens/saver-metaquarium`: dispose `InstancedMesh` buffers and `HighlightPass` `depthTexture`, guard zero-height camera aspect, cap `lofi-tank` DPR, and remove `webglcontextlost` listener / heal timers on dispose.

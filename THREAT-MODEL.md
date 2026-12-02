# Threat Model

What idle-screens trusts, what it doesn't, and where the security boundaries
are. The core claim — "declarative savers are safe by construction" — is only
worth something if it's written down precisely.

## Assets to protect

1. **The embedding page.** A site that adds `<idle-screen>` must not have its
   DOM, cookies, or network trust exposed to saver content.
2. **Viewers of idlescreens.com channels.** A channel viewer renders content
   published by others; that content must not be able to run arbitrary code.
3. **Native app users (macOS, Linux, iOS, tvOS).** The desktop apps auto-update
   their bundled web assets over the network and display remote channels inside
   system webviews; the Apple TV app renders untrusted `SaverSpec` JSON natively.
   None of these paths may become a code-injection or photosensitivity vector.

## Trust levels

| Content | Trust | Why |
|---|---|---|
| `SaverSpec` JSON (schema package) | **Untrusted** | Agent- or user-authored data; validated then compiled |
| Imperative `SaverPlugin`s (classic savers, passthrough savers, Metaquarium) | **Trusted** | First-party reviewed JS shipped in npm packages |
| Control tracks / `setParam` values | **Untrusted** | Steering data from channels/MCP; interpolates validated spec fields only |
| Channel scene messages (WebSocket) | **Untrusted** | Resolved to a spec (validated) or a classic saver **id** (allowlist lookup) — never code |
| Desktop web bundle updates from idlescreens.com | **Verified (TLS + SHA-256)** | SHA-256 per file pinned by the manifest over HTTPS, checked before install |

## Boundary 1 — the declarative format

A `SaverSpec` is pure data. The expressiveness ceiling of the format **is** the
security boundary:

- **No code execution.** No scripting primitive exists; `compileSaver` maps
  fields to a fixed canvas-drawing interpreter.
- **No I/O.** No URL-typed field exists (sprites are emoji/text/shape — no
  image URLs), so a spec cannot trigger network fetches, exfiltration beacons,
  or file access.
- **No DOM access.** Compiled savers draw into a canvas the runtime creates.
- **Bounded resources.** Layer, entity, speed, and vector-path point/ring limits
  are enforced by `validateSpec` (which never throws and rejects before compile).
- **Photosensitivity defenses (WCAG 2.3.1).** `validateSpec` enforces structural
  floors (no full-field strobe primitive, pulse/cycle/rock period floors, and
  200 ms spacing between timeline changes on one path); multi-layer or timeline-driven specs
  should also be gated at publish time via `timelineFlashReport`,
  `patternHazardReport`, and `@idle-screens/validator` (as idlescreens.com does).
  Static floors alone cannot eliminate every adversarial multi-layer contrast
  combination without running the flash and pattern validators.
- Text sprites render via `fillText` — displayed as glyphs, never parsed as
  HTML/JS.

**Residual risk:** content-level abuse (offensive text/emoji in a spec) is not
a code-safety issue and is handled at the channel layer (below).

## Boundary 2 — imperative savers, passthrough, and Metaquarium

Imperative plugins are ordinary JavaScript and are **not** sandboxed; they are
first-party code. Three rules limit blast radius:

- **Passthrough savers** (`manifest.passthrough`: black hole, tide,
  limelight, slipstream, catwalk, spotlight) are handed `ctx.page` when they
  mount on the main thread, so they may read and mutate the live page via
  `ctx.page.victims()` (spotlight draws over the page without touching it). The contract requires saving and restoring inline
  styles on `dispose()`; the e2e suite asserts restoration. Third-party plugin
  authors get the same powers — embedding a plugin you didn't review is
  equivalent to running its code on your page.
- **Worker-ready savers** run in a dedicated Worker with an OffscreenCanvas and
  no DOM; a host stub throws on any `host.*` access, making DOM reads fail
  loudly rather than silently.
- **`@idle-screens/saver-metaquarium`** bundles Three.js and the Apache-2.0
  Google Draco WASM decoder locally (`dist/draco/`) so offline/native hosts
  need no CDN. When optional live-minted fish are enabled, it fetches GLB models
  over HTTPS from the configured Metaquarium farm / IPFS endpoints (no dynamic
  JS execution, geometry/textures only).

## Boundary 3 — channels and MCP (idlescreens.com)

- Publishing resolves to either a validated `SaverSpec` or a classic saver id
  looked up in a fixed registry. Viewers never execute published code.
- **Write authorization: capability tokens.** `createChannel` claims a channel
  and returns an `isk_…` token once; the server stores only its SHA-256. Mutating
  ops (`publishScene`, `setParam`, `applyTrack`, `setSeed`, `sleep`, `wake`,
  `queueScene`) on a claimed channel require a matching `X-Idle-Token`; a wrong
  or missing token is rejected (403), and claiming a taken name is rejected
  (409). The token *is* the authorization — no accounts. Sharing it grants
  co-authoring; losing it is like losing a password (rotation is future work).
- **The demo channels (`default`, `lobby`, `studio`) are intentionally open** —
  no token, anyone may write. Don't point a permanent display at them.
- Channel state and history (including the `protected` flag, never the token)
  are public reads by design.
- **Residual:** no per-token rate limiting yet (abuse of the open demo channels
  or token brute-force — 128-bit tokens make guessing infeasible, but a flood
  is possible). Rate limiting is future work.

## Boundary 4 — native clients (macOS, Linux, iOS, tvOS)

- **Desktop web bundle updates (`apps/mac`, `apps/linux`).** Both desktop apps
  can refresh their offline web bundle from `idlescreens.com` over HTTPS
  (localhost permitted for local dev). `manifest.json` pins a **SHA-256 per
  file**; each app rejects manifest paths that escape the bundle, verifies
  every file's hash before staging/swapping, and blocks fewer-saver
  downgrades. Per-file and per-update download size caps are being added to
  both updaters. Manifest authenticity currently relies on TLS to the first-party
  origin; offline cryptographic manifest signing (e.g. Ed25519) is planned if
  distribution widens.
- **WebView isolation (`apps/mac`, `apps/linux`, `apps/ios`).** Embedded
  webviews enforce a navigation policy allowlist restricted to the bundled web
  root (no universal file-URL cross-origin access on WebKitGTK) and the
  configured server origin (including subframes on iOS). Channel capability keys
  are seeded via document-start scripts scoped strictly to the matching origin
  and channel path, never placed in URLs.
- **Native tvOS/iOS renderer (`apps/ios`).** The Apple TV app renders
  `SaverSpec` JSON natively (SwiftUI Canvas / SpriteKit), without running the
  JavaScript validator. Every spec it draws comes from idlescreens.com, which
  validates it (structural floors plus the flash and pattern reports) at
  publish and on every steer; clamping the same period and amplitude floors in
  the native renderer as defence in depth is in progress.
- **Lock screen boundary.** Desktop overlays never capture credentials: locking
  remains the OS / compositor's responsibility.

## Non-goals

- **DRM / content secrecy** — public specs and channels are readable by design;
  private channels rely on capability tokens (`isk_…`).
- **Sandboxing imperative plugins** — they are trusted first-party code; the
  declarative format is the offering for untrusted authors.
- **Account-based RBAC** — write access is capability-token based per channel
  (holding a channel's token grants steering access to that channel).

## Reporting

Please report security vulnerabilities privately — see [`SECURITY.md`](SECURITY.md)
for GitHub Private Vulnerability Reporting instructions. Do not open public
issues for exploitable bugs or flash-safety bypasses.

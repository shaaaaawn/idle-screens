# IdleScreens iOS

Native iOS client for [idle-screens](https://idlescreens.com) — watch ambient-art
screensaver channels, and VJ them live from your phone.

Two roles:

- **Watch** — browse the public channel gallery with live thumbnails, tap a channel
  to view it full-screen in a WKWebView (`/channel/:id`).
- **VJ** — create/claim a channel, hold its capability token (Keychain), and steer it:
  publish savers, shuffle the seed, sleep/wake, flash overlay text.

## Setup

Requires Xcode 26+ and XcodeGen (ship builds come from Xcode 27).

```bash
brew install xcodegen
cd apps/ios
xcodegen generate
open IdleScreens.xcodeproj
```

`project.yml` is the source of truth — regenerate after touching it. The generated
`.xcodeproj` is committed (only `xcuserdata/` is gitignored).

Build & test from the CLI:

```bash
xcodebuild -project IdleScreens.xcodeproj -scheme IdleScreens \
  -destination 'platform=iOS Simulator,name=iPhone 17' build
xcodebuild -project IdleScreens.xcodeproj -scheme IdleScreens \
  -destination 'platform=iOS Simulator,name=iPhone 17' test
```

## Widgets and Control Center (`IdleScreensWidgets`)

A WidgetKit extension puts channels on the paired screens without opening the
app: a Home Screen widget (small 2×2, medium 4, large 3×3 tiles — tap one to
send it to every screen, or to the one picked in the widget's settings), a
Control Center / Lock Screen control (a configured channel, or "next channel"),
and `SendChannelIntent` for Siri, Shortcuts and the Action button.

- **Shared state is the Keychain, not an App Group.** The app writes
  `RemoteSnapshot` (screens, quick channels, server URL) device-only into its
  own access group, which both targets list in `keychain-access-groups`; the
  screens' `isp_` push tokens are read from the same group at send time.
  An App Group would need a new identifier and new profiles for no gain.
- **Private channels go through the app.** Their viewer key is minted and
  sealed per screen in the app, so their tiles are links
  (`idlescreens://send/<id>`), never widget buttons.
- **Widget buttons take plain ids** (`SendTileIntent`). An `AppEntity` set on a
  `Button(intent:)` reached `perform()` as nil, so every tile sent "the next
  channel"; `SendChannelIntent`'s entities are for the Shortcuts/Siri UI only.
- **Testing:** pair the tvOS and iPhone simulators against a lane server
  (`SIMCTL_CHILD_IDLE_SCREENS_BASE_URL`), add the widget through the Home
  Screen editor, tap tiles and watch the TV. Widget taps arrive late on a busy
  Mac; wait ~15 s before judging a screenshot.

## Apple TV (`IdleScreensTV`)

The same project builds an Apple TV app: a 10-foot channel gallery that renders
scenes **natively** (no WebView) through a capability ladder — SwiftUI Canvas at
60fps on A12+ (`t3`), a SpriteKit sprite renderer at 30fps down to the pre-4K
boxes (`t2`), then the thumbnail stream (`t1`), then an analytic perception
view (`t0`).

Which renderer a box gets and how much work it may be asked to do are separate
decisions (`IdleScreens/Render/CapabilityTier.swift`). `CapabilityTier` picks
the renderer from `hw.machine`; `RenderClass` (`legacy` A8/A10X, `standard`
A12–A15, `high` A17+, including the A19 Apple TV 4K) sizes the budgets that decide when a scene is too heavy
for the Canvas tier. Left fused, the ceilings tuned on A12 silicon would kick a
rich scene down to sprites on hardware that could drive it comfortably.

```bash
xcodebuild -project IdleScreens.xcodeproj -scheme IdleScreensTV \
  -destination 'platform=tvOS Simulator,name=Apple TV 4K (3rd generation)' test
```

**Test it in the native Simulator app, driven by `xcrun simctl`.** IDE and agent
"live simulator preview" integrations are iOS-only — they cannot attach to an
Apple TV simulator, so screenshots and input have to go through `simctl`:

```bash
open -a Simulator
UDID=$(xcrun simctl list devices booted | grep -m1 'Apple TV' | grep -oE '[0-9A-F-]{36}')
xcrun simctl install "$UDID" "$APP"
# Terminate and sleep before launching: --terminate-running-process races, and
# a lost race screenshots the home screen and reads as a crash.
xcrun simctl terminate "$UDID" com.hermosalabs.idlescreens; sleep 2
xcrun simctl launch "$UDID" com.hermosalabs.idlescreens -channel lobby
xcrun simctl io "$UDID" screenshot /tmp/shot.png    # output is in pixels, not points
```

Debug launch arguments (Debug builds only; a Release build ignores them, and
`IDLE_SCREENS_BASE_URL` too) jump straight to one surface instead of walking there
with the remote: `-channel <id>` (add `-past <n>` to step n scenes into its history),
`-classic <warp|rainstorm|metaquarium>`, `-poster <id>`, `-pair`, `-settings`,
`-search [-q <query>]`, `-fallback`; with `-channel`, `-options` / `-report`
open the player's Report-or-Hide dialog (Play/Pause on a real remote).
`-perf-meter` prints one `[perf]` line of main-thread frame gaps after
`-perf-seconds` (default 8), skipping the first `-perf-delay` seconds
(default 3) so launch paint is not mixed into playback. `-scroll-meter` prints what each scroll cost;
`-scroll-feed` pages the iPhone feed so that meter can run without a thumb
(`-scroll-hops <n>`). `apps/ios/scripts/perf-clients.sh` runs the iPhone,
tvOS and Mac passes and writes one JSON file. Simulator frame times are the
Mac's: compare two builds on one machine, never with a phone.

**In the player the remote is a dial.** Up/Down surf channels in the iPhone
feed's order (most recently steered first, sleeping channels skipped);
Left/Right step through the channel's own past scenes and back to live — the
phone's two feed axes. Settings → Ambient adds an auto-rotate interval and
"start where I left off".

**What guards the TV build.** `RenderSmokeTests` draws real frames headlessly
through every renderer (Canvas, SpriteKit, the classic ports) and asserts ink
landed, so a crash or a blank frame in paint code fails the suite instead of
being found on a television. `.github/workflows/apple-ci.yml` builds and tests
both targets on every `apps/ios/**` change — the targets share `API/`,
`Render/` and `Theme/` wholesale, so an iPhone-only file dropped in one of them
breaks the TV; list such files under the TV target's `excludes:` in
`project.yml`. `make app tvos ship` runs the suite as a gate before archiving.

**Parity with the web engine is tested, not eyeballed.** The native renderer
re-implements the SaverSpec format, so each ported rule is pinned to the
engine's own output: `StreamParityTests` (entity placement and motion —
`createRng` + `buildEntities`, then position, size, alpha, rotation, heading
and cycled variant at four times, over every shipped example: the same seed
seats the same scene as the web), `FieldTests` (the `field` background and
the `finish` tiles), `MorphTests` (sequence morph `lerpSpec`, structural
twins, text cross-fade), `TextParityTests` (line breaking under the
proportional, mono and full-width tables; `revealState` with `glyphFade`),
`MotionVocabTests` (glide eases, draw-on trims, counters, `life.stagger`),
`SpecTimelineTests` (keyframes — `timeline.ts`, against
live specs), `PaintTests` (`position.dx/dy`, layer `opacity`/`transform`,
`groups` — `paint.ts`), `ShapeParityTests` (stroke outlines, trail echoes,
feather — `shapes.ts`/`trail.ts`), `FishMixTests` (`parseFishMix`) and
`TankParityTests` (the 2D aquarium against the metaquarium package's `lofi`
backend, its browser mirror) and `PathDrawingTests` (`polygon.path` / `parts`:
the path parser, flattening, hole and overlap rules — `shapes.ts` `flattenPath`,
point for point; regenerate with `node scripts/paths-golden.mjs` after building
the schema). The goldens live in `IdleScreensTVTests/Fixtures`
or inline; regenerate them from the TypeScript when a rule changes on purpose.
Path drawings (fills, gradients, strokes, span/origin) are rasterised once per
drawing, colour and size by `PathRaster` and placed per entity on both native
tiers, the web engine's render-once cache.
The 2D aquarium's unminted-breed icons are rendered from the breed models by
`packages/saver-metaquarium/breeds/icons/` and ship to both sides.

**The Top Shelf leaves out hidden channels.** The app copies its hidden list
to a device-only Keychain item (`HiddenShelf`) in the access group both targets
list, as the iPhone's widgets do. No App Group, so no new identifier. The
two tvOS App Store profiles must allow that Keychain group; regenerate them if
signing refuses it.

**The Top Shelf banner is cropped.** tvOS 26 draws the static Top Shelf
full-bleed behind the app row: the wide banner is scaled to ~1.31× the screen
width and centred, so only the middle 77% of it is ever seen (an earlier
banner read "e screens"). The app icons and banners are generated by
`brand/generate.py` at the repo root, which refuses to write a banner whose
content leaves that band. Look at
the home screen after changing them: `simctl terminate` leaves focus on the
app's icon, so a screenshot then shows its shelf — but a reinstall moves the
icon to the end of the row, so install over the top instead.

**Platforms and deadlines.** Builds come from Xcode 27 (tvOS 27 SDK); from
April 2027 App Store uploads require it. Keep the deployment target at tvOS
17: tvOS 27 drops the Apple TV HD (A8) and 4K 1st gen (A10X), which stay on
tvOS 26 — they are the `legacy` render class and the sprite tier, the lowest
hardware we support. Test both ends: the tvOS 26.5 and 27 simulator runtimes.
New Apple TV models need no code change — an unknown `hw.machine` defaults
up to the `high` class.

## Architecture

- SwiftUI, iOS 17, Swift 6 with complete strict concurrency. Zero third-party
  dependencies (Foundation + SwiftUI + WebKit + Security only).
- Single `@MainActor @Observable final class AppState` injected via `.environment()`.
  Feature slices live in `AppState+Gallery.swift` (Watch) and `AppState+VJ.swift` (VJ).
- Networking actors over URLSession async/await, all behind an `HTTPTransport`
  protocol so tests can mock:
  - `GalleryClient` — `GET /api/channels`, `GET /api/categories`, `GET /c/:id/state`,
    `POST /c/:id/verify`, thumb/viewer URLs. Channel and category lists cache to
    disk per host.
  - `MCPClient` — stateless JSON-RPC `POST /mcp` (`tools/call`) for `createChannel`,
    `remixChannel`, `listSavers`, `publishScene` / `publishSpec`, `setSeed`,
    `sleep`, `wake`, `recall`, `savePreset`, `overlay`.
- Channel credentials: metadata (`channelId`, `label`, `createdAt`) as JSON in
  UserDefaults; capability tokens (`isk_…`) in the Keychain, keyed by channelId.
- Backend base URL defaults to `https://idlescreens.com`; override via the
  `IDLE_SCREENS_BASE_URL` environment variable (wired into the scheme).

## Manual smoke path

1. Launch on a simulator. The Watch tab lists public channels with thumbnails.
2. Tap a channel — the hosted viewer page loads full-screen.
3. VJ tab → **+** → **New channel** → enter a label → **Create**. The capability
   token is shown once; copy it somewhere safe (it is also stored in the Keychain).
4. Tap the new channel → the deck loads the saver list. Tap a saver to publish it,
   **Shuffle seed** to re-roll, **Sleep/Wake** to toggle, and send overlay text to
   flash it on every viewer.
5. Open `https://idlescreens.com/channel/<your-channel-id>` in a browser to watch
   your steering live.

# idle-screens for macOS

A zero-dependency Swift menu-bar app that shows the idle-screens web engine as a
screensaver. Not a `.saver` bundle — a standalone app that avoids the abandoned,
sandboxed `legacyScreenSaver` substrate.

## Requirements

**macOS 13+**, on **Apple silicon or Intel** — release builds are universal
(`arm64` + `x86_64`) in one DMG. There is nothing else to install: the app is a
self-contained bundle with its web app, rendered by macOS's built-in WebKit.

## Install

> **Nothing is published yet.** No `mac-v*` tag has ever been cut, so the DMG
> and the Homebrew cask below have nothing to download. Until then, build it
> yourself — see [Build & run (dev)](#build--run-dev), which produces a working
> `.app` in one command.

Once a release exists, either of:

```bash
# Homebrew cask (needs the tap)
brew install --cask shaaaaawn/tap/idle-screens

# or the notarized DMG from GitHub Releases (tag mac-v*), then drag to /Applications
```

The DMG is signed and notarized, so it opens without the Gatekeeper prompt that
a locally-built (ad-hoc signed) app triggers — see
[Launch & troubleshooting](#launch--troubleshooting).

## How it works

- **Menu-bar only** (`LSUIElement`) — no Dock icon.
- **Idle detection** via `CGEventSource.secondsSinceLastEventType` (no permissions).
- **Overlay**: one borderless `NSWindow` per display at `.screenSaver` level,
  each hosting a `WKWebView`. Fades in/out; the same saver + seed render on every
  display in sync.
- **Content**: the bundled web build (offline) or an `idlescreens.com/channel/<id>`
  (live, MCP-steerable, with automatic fallback to bundled when offline).
- **Wake** on any local input — no Accessibility/Input Monitoring prompt.
- **Power**: holds a display-sleep assertion while active; optional "Only on Power".
- **Launch at login** via `SMAppService`.

## Layout

```
apps/mac/
  Package.swift              SPM executable (macOS 13+)
  Info.plist                 LSUIElement app metadata
  Sources/IdleScreens/       (`ls` is the truth; the load-bearing ones:)
    main.swift               entry point
    AppDelegate.swift        menu bar UI + settings + conflict warnings
    IdleMonitor.swift        CGEventSource idle poll
    SaverController.swift    overlay windows, fade, cycling, channel mode
    SaverSelection.swift     favorites, hidden, pinned — what the cycle draws from
    Trigger.swift            global hotkey (⌃⌥⌘S) to start the saver on demand
    BundleManager.swift      which web bundle to load — cached update vs shipped
                             (offline-first: the shipped one always works)
    ChannelClient.swift      "Cast this Mac" — one stateless JSON-RPC POST to /mcp
    ChannelCatalog.swift     /api/channels, cached in defaults so the menu opens full
    ChannelToken.swift       capability tokens in the Keychain
    PairDevice.swift         this Mac's identity for phone pairing; mints codes
    PairLink.swift           keeps the Mac reachable for phone pushes when idle
    AccessWindow.swift       Pairing & Access window
    QRCode.swift             pairing QR rendering
    Onboarding.swift         first-run welcome window
    Diagnostics.swift        the Diagnostics… report (why the saver didn't start)
    SystemActivity.swift     containers / MCP servers / dev servers snapshot
    SystemInfo.swift         battery + display-sleep introspection
    ThumbnailRenderer.swift  offscreen WKWebView previews, PNG-cached on the saver set
    ServerEndpoint.swift     where the app talks to (prod, or the `serverBaseURL` default)
    BuildInfo.swift          build provenance — local dev build or deployed release
    SaverCatalog.swift       GENERATED from web/src/savers.ts
  web/                       host page bundling @idle-screens/* savers
    src/savers.ts            single source of truth for the saver list
    build.mjs / gen-catalog.mjs
  scripts/
    build-app.sh             assemble + ad-hoc sign IdleScreens.app
    lib.sh                   shared env + signing helpers
    check-signing.sh         verify Keychain, .env, notary profile
    generate-csr.sh          one-time Developer ID CSR
    setup-notary.sh          store notarytool creds from .env
    setup-gh-secrets.sh      push signing secrets to GitHub
    release-local.sh         full local sign + notarize + staple
    notarize.sh              sign + notarize + staple (lower level)
    staple-dmg.sh            staple after async notarization
    tag-release.sh           push mac-v* tag for CI release
    audit-no-secrets.sh      grep scripts for hardcoded credentials
  packaging/idle-screens.rb Homebrew cask
```

## Build & run (dev)

```bash
# from repo root, once:
pnpm install && pnpm build          # build the @idle-screens/* packages

# then:
cd apps/mac
./scripts/build-app.sh              # web bundle + swift build + assemble .app
open dist/IdleScreens.app           # menu-bar icon appears

swift test                          # unit tests; CI (mac-ci.yml) runs them on changes to
                                    # apps/mac/** or the packages its web bundle imports
```

Dev builds are **host-architecture only** — the second slice doubles compile
time and buys nothing locally. `--release` builds **universal** (arm64 +
x86_64), which is what the DMG ships; the script prints the architectures it
produced. Force either way with `UNIVERSAL=1` / `UNIVERSAL=0`.

Debug flags on the binary: `--show` (start the saver immediately), `--hold`
(don't dismiss on input, for inspection), `--diagnostics` (print the diagnostics
report and exit), `--check-updates` (run a bundle refresh and exit), `--probe`
(show the saver, then print the webview's rendered state), `--activity` (print
the system-activity snapshot and exit), `--display <id>` (limit `--show` to one
display, the same targeting the menu's "Play on" rows use), `--access` (open the
Pairing & Access window at launch, which also exercises the pair endpoint).

**System Activity.** The menu's **System Activity…** shows what's running in
the background: Docker containers, Apple `container` containers, MCP server
processes (grouped, since agent sessions spawn duplicates), and listening dev
servers. Toggle **Show System Activity** to also render it as a quiet HUD in
the corner of the saver, refreshed every 30s. Off by default — the saver shows
while the machine is unattended, so surfacing process names is opt-in. Every
detector degrades to empty when its CLI is missing or its daemon is down.

**Overlay keys** while the saver is showing: **← / →** browse savers, **F**
favorite, **⌫** hide from cycle, **Return** pin the one you're viewing. Keys and
clicks dismiss immediately; small pointer drift does **not** (only a deliberate
move of >8pt within a moment wakes it), so the saver won't vanish on a trackpad
twitch.

## Launch & troubleshooting

**It's a menu-bar app — there is no window and no Dock icon.** After launch, look
for the **display icon in the menu bar** (top-right). On first run a one-time
welcome window appears; after that it's silent. If you don't see the icon, the
app isn't running — relaunch with `open dist/IdleScreens.app`.

- **"Nothing happens" when I open it** → that's expected; check the menu bar. To
  confirm it's alive: `pgrep -x IdleScreens`.
- **Gatekeeper blocks it** ("unidentified developer") → the app is only ad-hoc
  signed. Right-click the app → **Open** (once), or
  `xattr -dr com.apple.quarantine dist/IdleScreens.app`. A notarized DMG (see
  Release, below) avoids this for end users.
- **The saver flashes and vanishes** → fixed: pointer drift no longer dismisses
  it. Rebuild if you're on an older build. Keys/clicks still dismiss (that's the
  point).
- **The saver shows a black screen** → the webview failed to load. Run
  `.../IdleScreens --probe` to print the rendered state, and check Console for
  `[idle-screens] webview didFail`. A bad cached bundle now self-heals to the
  built-in one; you can also force it via the menu's **Reset to Built-in Savers**.
- **It never starts on idle** → the display may sleep before the saver's "Start
  After" time (the app warns about this on launch), or a gate is active
  (Only on Power / Pause During Fullscreen / Active Hours). See **Diagnostics…**.
- **See what's going on**: `log stream --predicate 'process == "IdleScreens"'`.

**If a saver runs badly.** A frame watchdog watches real frame times and steps
down to a cheaper saver when they stay worse than 30fps, rather than leaving a
slideshow on screen; it logs what it did and why. No Mac hardware is penalised
up front — every Mac running macOS 13 drives Canvas2D comfortably — but if you
have a machine that struggles, you can cap what the page will attempt:

```bash
defaults write com.idlescreens.mac web.maxBackend canvas2d   # or css
defaults delete com.idlescreens.mac web.maxBackend           # back to automatic
```

The same mechanism is what keeps a Raspberry Pi from being offered WebGL savers
in the Linux app; there it is detected rather than configured.

**Saver updates.** "Check for Saver Updates" pulls a newer bundle from
`idlescreens.com/mac/` (served by idle-server — see below) and caches it under
Application Support; the shipped bundle is the offline fallback.

The saver list in the menu is generated from `web/src/savers.ts` into
`Sources/IdleScreens/SaverCatalog.swift` by `gen-catalog.mjs` (run automatically
by `scripts/build-app.sh`). Edit the TS list, not the Swift file.

## Release (sign + notarize)

Requires an Apple Developer account (Developer ID Application cert).

### One-time setup

1. Copy `.env.example` to `.env` and fill in signing fields:

   ```
   APPLE_ID=you@example.com
   APPLE_TEAM_ID=TEAMID
   APPLE_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
   ASC_KEY_ID=XXXXXXXXXX
   ASC_ISSUER=00000000-0000-0000-0000-000000000000
   P12_PASSWORD=strong-export-password
   CSR_ORG=Your Org, LLC
   ```

   The App Store Connect API key (`ASC_KEY_ID` + `ASC_ISSUER`, key file at
   `~/.appstoreconnect/private_keys/AuthKey_<id>.p8`, or `ASC_KEY_PATH`) is the
   preferred notary auth; `APPLE_APP_PASSWORD` is only the fallback when neither
   is set. With the API key the Keychain profile is `idle-notary-asc-<id>`
   instead of `idle-notary`, so a stale app-specific-password profile cannot
   shadow it and rotating the key id gets fresh credentials. A key id without
   its `.p8` on disk always fails `setup-gh-secrets.sh` and `check-signing.sh`;
   `setup-notary.sh` fails only when credentials still have to be stored,
   rather than silently storing a password instead. A key id without its
   issuer fails everywhere.

2. Generate a CSR and create the cert at [developer.apple.com](https://developer.apple.com/account/resources/certificates/add) (**Developer ID Application**, not Apple Distribution):

   ```bash
   cd apps/mac
   ./scripts/generate-csr.sh
   # upload .secrets/developer-id.csr, download .cer, double-click to install
   ```

3. Store notary credentials + push GitHub secrets:

   ```bash
   ./scripts/setup-notary.sh
   ./scripts/setup-gh-secrets.sh
   ```

4. Verify everything:

   ```bash
   ./scripts/check-signing.sh
   ```

### Every release (local)

```bash
cd apps/mac
./scripts/release-local.sh          # → dist/IdleScreens.dmg (stapled)
```

Options:

- `./scripts/notarize.sh --skip-build` — re-sign/notarize without rebuilding
- `./scripts/staple-dmg.sh` — staple after a notarization that finished async

### CI release

```bash
./scripts/tag-release.sh            # tags mac-v{version} from Info.plist and pushes
```

Or push a `mac-v*` tag manually to trigger `.github/workflows/mac-release.yml`.
GitHub needs these repo secrets (`./scripts/setup-gh-secrets.sh` sets all of
them, the `ASC_*` trio only when `ASC_KEY_ID`/`ASC_ISSUER` are in `.env`; when
they are not, it deletes any stale `ASC_*` so CI stops using an old key):

| Secret | What |
|--------|------|
| `MACOS_CERTIFICATE` | base64 of the Developer ID `.p12` |
| `MACOS_CERTIFICATE_PWD` | password for the `.p12` |
| `MACOS_DEVELOPER_ID` | the `Developer ID Application: … (TEAMID)` string |
| `APPLE_ID` | Apple ID email for notarytool |
| `APPLE_TEAM_ID` | 10-char team id |
| `APPLE_APP_PASSWORD` | app-specific password for notarytool (fallback) |
| `ASC_KEY` | the App Store Connect `.p8` private key (preferred notary auth) |
| `ASC_KEY_ID` | API key id |
| `ASC_ISSUER` | API issuer id |

The release workflow validates the `mac-v*` tag against
`Info.plist`'s `CFBundleShortVersionString` and refuses to publish a DMG whose
version disagrees with its tag, then verifies the DMG's binary really is
universal before uploading.

After a release, update `version` + `sha256` in `packaging/idle-screens.rb`
(the notarize script prints the DMG SHA-256) and push it to the Homebrew tap.

## Server side (idle-server)

Two features talk to `~/code/idle-server`:

- **Cast to Channel** — `ChannelClient` POSTs a JSON-RPC `publishScene` to
  `idlescreens.com/mcp` (the existing MCP endpoint). No server change needed.
- **Saver updates** — idle-server hosts a parity Mac bundle at `/mac/`
  (`site/mac/` → `dist/site/mac/` with `manifest.json`), built from its own
  `@idle-screens` deps. Redeploy idle-server (`npm run deploy`) to publish new
  savers; the app pulls them via "Check for Saver Updates". Cloudflare Assets
  serves `/mac/*` directly, so no worker routing change was required.

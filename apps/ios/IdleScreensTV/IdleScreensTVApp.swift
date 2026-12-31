import SwiftUI
import UIKit

@main
struct IdleScreensTVApp: App {
    @State private var appState = TVAppState()
    @State private var showingSplash = true
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ZStack {
                Group {
                    // Debug affordance: `-pair` renders the pairing QR screen
                    // directly (CLI screenshots — tvOS has no UI scripting).
                    if LaunchOptions.has("-pair") {
                        PairView()
                    } else if LaunchOptions.has("-settings") {
                        SettingsView()
                    } else if LaunchOptions.has("-search") {
                        // Debug: the search surface, optionally pre-filled with
                        // `-q <query>` — screenshotting results otherwise means
                        // spelling them out on the on-screen keyboard.
                        SearchView(initialQuery: LaunchOptions.value("-q") ?? "")
                    } else if LaunchOptions.has("-fallback") {
                        // Debug: the always-renderable ambient stand-in.
                        FallbackSceneView(channelId: "debug-preview")
                    } else if let kind = LaunchOptions.value("-classic").flatMap({ ClassicSaverKind.supported(id: $0) }) {
                        // Debug: render a native classic-saver port in isolation
                        // (bisects renderer bugs from channel-routing bugs).
                        // -env / -mix exercise the aquarium's interpreters.
                        ClassicSaverView(kind: kind, seed: 7, params: {
                            var p: [String: String] = [:]
                            if let environment = LaunchOptions.value("-env") { p["environment"] = environment }
                            if let mix = LaunchOptions.value("-mix") { p["fishMix"] = mix }
                            return p
                        }())
                    } else if let channel = LaunchOptions.value("-poster") {
                        // Debug: render one channel's poster tile in isolation
                        // (bisects card-composition bugs from preview bugs).
                        PosterDebugView(channelId: channel)
                    } else {
                        MainTabView()
                    }
                }

                if showingSplash {
                    BootSplashView()
                        .transition(.opacity)
                }
            }
            .environment(appState)
            .preferredColorScheme(.dark)
            .task {
                // Crash capture: tvOS has no MetricKit, so the previous
                // run's pending exception, signal, or unclean-exit report
                // is read from disk at launch.
                CrashReporter.shared.start()
                if LaunchOptions.has("-print-diagnostics") {
                    CrashReporter.shared.printReports()
                }
                #if DEBUG
                PerfMeter.shared.startIfNeeded()
                #endif
                appState.startGalleryRefresh()
                TVIntentRouter.shared.attach(appState)
                // Debug affordance: `xcrun simctl launch booted <id> -channel lobby`
                // jumps straight into a channel, bypassing the grid (CLI testing).
                if let channel = LaunchOptions.value("-channel") {
                    // Let the tab/navigation hierarchy install its
                    // navigationDestination first — a binding that is already
                    // true at install time never pushes (cold-start quirk).
                    try? await Task.sleep(for: .milliseconds(300))
                    appState.selectChannel(channel)
                    // Debug: `-past <n>` steps n scenes into the channel's
                    // history — the Left key, for a remote-less simulator.
                    if let steps = LaunchOptions.value("-past").flatMap(Int.init) {
                        for _ in 0..<max(0, steps) {
                            try? await Task.sleep(for: .seconds(2.5))
                            appState.stepTimeline(older: true)
                        }
                    }
                } else if let resume = appState.resumeChannelId {
                    // "Start where I left off" — same settle delay as -channel.
                    try? await Task.sleep(for: .milliseconds(300))
                    // A voice request that launched the app wins over resume,
                    // and the TV stays reachable for a paired phone (a no-op
                    // when the request already opened a channel's socket).
                    if TVIntentRouter.shared.handledRequest {
                        appState.startControlSocket()
                    } else {
                        appState.selectChannel(resume)
                    }
                } else {
                    // Idle on the grid, but reachable: a paired phone can
                    // push a switch through this control socket.
                    appState.startControlSocket()
                }
                // Hold the splash just long enough to cover the first grid
                // paint (cache-first, so content is ready almost immediately).
                try? await Task.sleep(for: .milliseconds(600))
                withAnimation(.easeOut(duration: 0.5)) { showingSplash = false }
                // Debug: `-surf-every <seconds>` walks channels without a
                // remote, so a memory soak can cover scene transitions.
                // After the splash: this loop never returns.
                if let every = LaunchOptions.value("-surf-every").flatMap(Double.init), every > 0 {
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(every))
                        guard !Task.isCancelled else { return }
                        appState.surf(1)
                    }
                }
            }
            .onChange(of: scenePhase) {
                appState.scenePhaseChanged(active: scenePhase == .active)
            }
            // The path raster cache drops itself on a warning; the field
            // backgrounds' latest rasters do not.
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
                CrashReporter.shared.noteMemory()
                FieldRaster.purge()
            }
            // Top Shelf deep links: idlescreens://channel/<id> from the home
            // screen goes straight into that channel fullscreen.
            .onOpenURL { url in
                if let id = DeepLink.channelId(from: url) {
                    appState.selectChannel(id)
                }
            }
        }
    }
}

/// Parses app deep links. Canonical form is `idlescreens://channel/<id>`
/// (what the Top Shelf provider emits); the bare `idlescreens://<id>`
/// shorthand also resolves so hand-typed links behave.
enum DeepLink {
    static func channelId(from url: URL) -> String? {
        guard url.scheme == "idlescreens" else { return nil }
        let id: String? = switch url.host() {
        case "channel": url.pathComponents.dropFirst().first
        default: url.host()
        }
        guard let id, !id.isEmpty, id.count <= 64, !id.hasPrefix("-"),
              id.unicodeScalars.allSatisfy({ s in
                  (s.value >= 48 && s.value <= 57) || (s.value >= 65 && s.value <= 90)
                      || (s.value >= 97 && s.value <= 122) || s == "-" || s == "_"
              })
        else { return nil }
        return id
    }
}

/// Debug-only card gallery (`-poster <channelId>`): the real `ChannelCard`,
/// one focused and one not, so a design pass can inspect the poster, the
/// caption ramp and the focus treatment without walking the remote there.
private struct PosterDebugView: View {
    let channelId: String
    @Environment(TVAppState.self) private var app

    var body: some View {
        ZStack {
            Color.appBackground.ignoresSafeArea()
            if app.channels.isEmpty {
                ProgressView()
            } else {
                HStack(alignment: .top, spacing: TV.columnGap) {
                    ForEach(cards) { channel in
                        ChannelCard(channel: channel)
                            .frame(width: 500)
                    }
                }
                .padding(TV.gutter)
            }
        }
        .task {
            // The first card takes focus by default, so focused and
            // unfocused captions are both on screen in one capture.
            if app.channels.isEmpty { await app.loadGallery() }
        }
    }

    /// The requested channel first, then whatever follows it in the gallery.
    private var cards: [PublicChannel] {
        guard let i = app.channels.firstIndex(where: { $0.id == channelId }) else {
            return Array(app.channels.prefix(3))
        }
        return Array(app.channels[i...].prefix(3))
    }
}

/// Top tab bar — the tvOS-native way to reach secondary surfaces: swipe up
/// from anywhere, no walking focus to a corner button. Content pushes
/// (fullscreen channels) hide the bar automatically.
private struct MainTabView: View {
    @Environment(TVAppState.self) private var app
    @State private var selection: Tab = .channels

    enum Tab: Hashable { case channels, search, settings }

    /// A tab's label with its symbol in one flat colour. `tv` is drawn in
    /// layers, and when the selected tab took focus its screen stayed white —
    /// a white icon on the white focus pill. Monochrome makes every layer
    /// follow the label's colour, as the other tabs' symbols already did.
    static func label(_ title: String, _ symbol: String) -> some View {
        Label {
            Text(title)
        } icon: {
            Image(systemName: symbol)
                .environment(\.symbolVariants, .none)
                .symbolRenderingMode(.monochrome)
        }
    }

    var body: some View {
        TabView(selection: $selection) {
            ChannelGridView()
                .tabItem { Self.label("Channels", "tv") }
                .tag(Tab.channels)
            SearchView()
                .tabItem { Self.label("Search", "magnifyingglass") }
                .tag(Tab.search)
            SettingsView()
                .tabItem { Self.label("Settings", "gearshape") }
                .tag(Tab.settings)
        }
        // A paired phone can push a channel while another tab is up — jump to
        // the gallery so the saver is actually visible. Only for pushes: a
        // channel opened from Search stays in Search, or backing out would
        // land somewhere the viewer never chose.
        .onChange(of: app.selectedChannelId) {
            if app.selectedChannelId != nil, app.presentingSurface == .grid {
                selection = .channels
            }
        }
        // "Search idle screens for …": straight to the Search tab.
        .onChange(of: app.pendingSearch) { _, term in
            if term != nil { selection = .search }
        }
    }
}

/// Branded boot moment: wordmark over the launch-screen color, so the system
/// launch screen dissolves into an identical frame instead of flashing to the
/// grid mid-load.
private struct BootSplashView: View {
    @State private var glow = false

    var body: some View {
        ZStack {
            Color.appBackground.ignoresSafeArea()
            HStack(spacing: 20) {
                ColorBars()
                    .frame(width: 84, height: 56)
                    .opacity(glow ? 1 : 0.35)
                    .animation(.easeInOut(duration: 0.7).repeatForever(autoreverses: true),
                               value: glow)
                Text("idle screens")
                    .font(.tvDisplay)
                    .foregroundStyle(Color.textPrimary)
            }
        }
        .onAppear { glow = true }
    }
}

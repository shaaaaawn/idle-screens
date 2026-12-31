import SwiftUI
import UIKit

struct ContentView: View {
    @Environment(\.colorScheme) private var systemScheme
    /// The launch screen, held a beat and lifted: the scene and its chrome rise
    /// out of the launch colour together instead of snapping in under it.
    @State private var curtainUp = false
    /// QA / store-shot affordance, like `-channel`: `-tab channels` opens on
    /// that tab (watch, channels, agents, settings) so a capture script can
    /// reach it without driving taps.
    @State private var tab: String = {
        guard let tab = LaunchOptions.value("-tab"),
              ["watch", "channels", "agents", "settings"].contains(tab) else { return "watch" }
        return tab
    }()

    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = Appearance.defaultValue

    var body: some View {
        // Measured once, here: every screen sizes its chrome from it.
        GeometryReader { window in
            let scale = DeviceScale.forSize(window.size)
            tabs
                .environment(\.deviceScale, scale)
                .dynamicTypeSize(typeSize.stepped(DeviceScale.typeSteps(scale)))
                // A foldable folding or unfolding swaps the screen under us:
                // which ways it may turn changes with it.
                .onChange(of: min(window.size.width, window.size.height) >= OrientationPolicy.roomyShortSide) {
                    OrientationPolicy.refresh()
                }
        }
        .overlay {
            Color("LaunchBackground")
                .ignoresSafeArea()
                .opacity(curtainUp ? 0 : 1)
                .allowsHitTesting(false)
        }
        .onChange(of: tab, initial: true) {
            if tab != "watch" { OrientationPolicy.openedElsewhere() }
        }
        .task {
            // One frame for the first page to lay out and draw its still.
            try? await Task.sleep(for: .milliseconds(120))
            withAnimation(.easeOut(duration: 0.7)) { curtainUp = true }
        }
    }

    /// The chrome follows Settings → Appearance; a feed on screen is artwork
    /// and turns the whole window dark. It has to be the window: the status
    /// bar takes its colour from here, not from the feed's own environment,
    /// and would draw black on black. Decided once, at the root, so two
    /// views never compete for it.
    private var scheme: ColorScheme? {
        tab == "watch" || PreviewBudget.shared.fullscreenDepth > 0 ? .dark : appearance.colorScheme
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            WatchFeedView().tint(.appPrimary)
                .tabItem { Label("Watch", systemImage: "play.tv") }
                .tag("watch")
            GalleryView().tint(.appPrimary)
                .tabItem { Label("Channels", systemImage: "square.grid.2x2") }
                .tag("channels")
            AgentsView().tint(.appPrimary)
                .tabItem { Label("Agents", systemImage: "sparkles") }
                .tag("agents")
            SettingsView().tint(.appPrimary)
                .tabItem { Label("Settings", systemImage: "gearshape") }
                .tag("settings")
        }
        .preferredColorScheme(scheme)
        // Light appearance leaves the bar its system tint. Its glass turns
        // dark over dark posters, and only the system's own colour turns with
        // it: `appPrimary` stayed near-black there and the selected tab
        // disappeared. The pages keep `appPrimary` either way.
        .tint((scheme ?? systemScheme) == .light ? nil : Color.appPrimary)
        .background(Color.appBackground.ignoresSafeArea())
    }
}

/// What to call the device in copy: "this iPad" reads wrong as "this phone".
enum ThisDevice {
    static var noun: String {
        UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "phone"
    }
}


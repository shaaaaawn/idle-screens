import SwiftUI
import UIKit

@main
struct IdleScreensApp: App {
    /// Only for `supportedInterfaceOrientationsFor:` — see `OrientationPolicy`.
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var appState = AppState()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        Self.setTitleFace()
    }

    /// The page titles in the display face. The text only: a whole
    /// UINavigationBarAppearance would replace the system's glass bar. A font
    /// set this way is measured once, so it is set again, on the bars already
    /// showing too, when the reader changes the text size.
    private static func setTitleFace() {
        guard let face = UIFont(name: Brand.Face.semibold.rawValue, size: 34) else { return }
        let title: [NSAttributedString.Key: Any] = [
            .font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: face),
        ]
        UINavigationBar.appearance().largeTitleTextAttributes = title
        func update(_ view: UIView) {
            if let bar = view as? UINavigationBar { bar.largeTitleTextAttributes = title }
            view.subviews.forEach(update)
        }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            scene.windows.forEach(update)
        }
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                // Inside the environment modifier: the gate reads AppState.
                .termsGate()
                .environment(appState)
                .onReceive(NotificationCenter.default.publisher(for: UIContentSizeCategory.didChangeNotification)) { _ in
                    Self.setTitleFace()
                }
                .onOpenURL { url in
                    // A widget tile for a channel only the app can send.
                    if appState.handleRemoteLink(url) { return }
                    // A handoff link carries BOTH a channel and a token, so it
                    // is checked first — a pair code never has a token, and
                    // silently treating a grant of control as a pairing
                    // attempt would drop the token on the floor.
                    if let grant = ChannelTokenFormat.handoff(from: url) {
                        Task {
                            try? await appState.addExistingChannel(
                                channelId: grant.channelId, token: grant.token)
                        }
                        return
                    }
                    // Universal link https://idlescreens.com/pair/<code> or
                    // custom scheme idlescreens://pair/<code>. A link asks
                    // before it pairs; a code entered in the app does not.
                    if let code = AppState.pairCode(from: url) {
                        Task {
                            if await appState.openPairLink(code) {
                                UINotificationFeedbackGenerator().notificationOccurred(.success)
                            }
                        }
                    }
                }
                .task {
                    // Crash/hang capture: MetricKit delivers the previous
                    // run's diagnostics shortly after launch.
                    CrashReporter.shared.start()
                    if LaunchOptions.has("-print-diagnostics") {
                        CrashReporter.shared.printReports()
                    }

                    // Debug affordance (CLI testing, mirrors the TV's -channel):
                    // `simctl launch booted <id> -pair <code>` claims a pair
                    // code headlessly; `-push <channel>` pushes to the TV.
                    if let code = LaunchOptions.value("-pair") {
                        await appState.claimPairCode(code)
                    }
                    if let channel = LaunchOptions.value("-push") {
                        await appState.pushToAllScreens(channelId: channel)
                    }
                    // `-seed-screens` fakes one paired screen per platform so
                    // the Screens tab can be reviewed before the pairing
                    // service is reachable. Debug/QA only — no tokens, so
                    // pushes from these will fail loudly rather than silently.
                    #if DEBUG
                    if LaunchOptions.has("-seed-screens") {
                        appState.seedDemoScreens()
                    }
                    // `-orientation landscape` turns an iPhone sim sideways
                    // headlessly (simctl has no rotate). iPhone only: iPadOS
                    // refuses programmatic turns for multitasking apps.
                    if let turn = LaunchOptions.value("-orientation") {
                        try? await Task.sleep(for: .seconds(1.5))   // after the feed has appeared
                        let mask: UIInterfaceOrientationMask = turn == "landscape" ? .landscapeRight : .portrait
                        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
                            scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { error in
                                print("[orientation] \(error.localizedDescription)")
                            }
                        }
                    }
                    PerfMeter.shared.startIfNeeded()
                    #endif
                }
        }
        .onChange(of: scenePhase) {
            // Back in front: refresh the wall only if it is stale. Every
            // return used to refetch it, re-rendering the page you came back to.
            // Leaving the app: the widgets pick up follows and keys changed here.
            if scenePhase != .active { appState.refreshRemoteSnapshot() }
            if scenePhase == .active,
               appState.galleryLoadedAt.map({ Date().timeIntervalSince($0) > 60 }) ?? true {
                Task { await appState.loadGallery() }
            }
        }
    }
}

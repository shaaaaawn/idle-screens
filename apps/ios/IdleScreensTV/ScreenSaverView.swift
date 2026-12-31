import SwiftUI
import UIKit

/// Full-screen host for the active channel. Picks the renderer from the
/// effective capability tier; dims to black while the channel sleeps.
/// Chrome-free while watching, but self-explaining: an overlay with the
/// channel name and the way out shows on entry and on any click, then fades.
struct ScreenSaverView: View {
    @Environment(TVAppState.self) private var app
    /// What is drawn over the picture, Apple-player style: nothing; the
    /// controls (Select, swipe up); or the Info · Scenes · Channels panel
    /// (swipe down). Back peels them off one at a time, then leaves.
    enum Chrome: Equatable { case hidden, controls, panel }
    @State private var chrome: Chrome = .hidden
    @State private var panelTab: PlayerPanelTab = .scenes
    @FocusState private var focus: PlayerFocus?
    /// The last thing that had focus. An open Menu takes focus out of this
    /// view (`focus` goes nil), and the hide timer must know it was a menu.
    @State private var lastFocus: PlayerFocus?
    @State private var hideTask: Task<Void, Never>?
    /// The corner banner while the controls are hidden.
    @State private var banner: Banner?
    @State private var bannerTask: Task<Void, Never>?
    /// The "not broadcasting" screen is up in place of an invisible scene.
    @State private var notBroadcasting = false
    struct Banner: Equatable { let kicker: String; let title: String; let symbol: String }
    /// `-options` opens the Info tab (Report / Hide) on arrival and `-report`
    /// the report flow: QA and store shots — simctl cannot press the remote.
    @State private var showReport = LaunchOptions.has("-report")
    /// The channel the Report flow is about, pinned when it opens: the
    /// "hide it too?" alert must not follow an auto-rotate to the next one.
    @State private var reportTarget: String?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            if let gate = app.privateGate {
                // A private channel this TV cannot open. Before this, a
                // spinner that never ended.
                PrivateGateView(gate: gate, channelId: app.selectedChannelId ?? "")
            } else if app.channelMissing {
                ChannelNotFoundView(channelId: app.selectedChannelId ?? "")
            } else if app.sleeping {
                // Sleeping is intentional darkness — but say so quietly, or a
                // sleeping channel is indistinguishable from a broken one.
                ZStack {
                    Color.black.ignoresSafeArea()
                    VStack(spacing: 16) {
                        Image(systemName: "moon.zzz")
                            .font(.system(.title2))
                            .foregroundStyle(Color.textSecondary.opacity(0.55))
                        Text("This channel is sleeping")
                            .font(.tvBody)
                            .foregroundStyle(Color.textSecondary.opacity(0.5))
                    }
                }
            } else if app.isClassicSpec {
                // Classic savers with a native port render locally at 60fps
                // on canvas-capable hardware; the rest use the thumb stream,
                // and on repeated thumb failure a designed ambient fallback.
                if let kind = ClassicSaverKind.supported(id: app.classicSaverId),
                   app.classicRenderTier != nil {
                    ClassicSaverView(kind: kind, seed: app.classicSeed,
                                     tier: app.classicRenderTier ?? .t3,
                                     params: app.classicParams)
                } else if app.thumbFailed {
                    // Never an error message: a seeded ambient scene we can
                    // always render internally, with an honest caption.
                    FallbackSceneView(channelId: app.selectedChannelId ?? "")
                } else {
                    ThumbStreamView(channelId: app.selectedChannelId ?? "")
                }
            } else if app.compiledScene.isEmpty, !app.hasBed {
                ProgressView()
                    .scaleEffect(2)
            } else if app.activeSequence == nil,
                      SceneVisibility.verdict(layers: app.compiledScene,
                                              background: app.specBackground) == .invisible {
                // Sequence segments skip this gate: a near-black "curtain"
                // act is authored darkness with the next act on a timer,
                // not a channel that stopped broadcasting.
                // The scene would render as a black screen — indistinguishable
                // from a broken app. Show a designed state instead.
                NotBroadcastingView(channelId: app.selectedChannelId ?? "",
                                    label: channelLabel)
                    .onAppear { notBroadcasting = true }
                    .onDisappear { notBroadcasting = false }
            } else {
                // A sequence's bed sits under every segment on its own clock:
                // keyed by channel and timeline only, so a segment change
                // never remounts (rewinds) it — the continuous ground the
                // format promises.
                if app.hasBed, app.effectiveTier == .t3 || app.effectiveTier == .t2 {
                    bedRenderer
                        .id("\(app.selectedChannelId ?? "")|bed|\(timelineKey)")
                        .transition(.opacity)
                }
                // The scene being replaced keeps drawing (over the bed, under
                // the incoming scene) for the length of the dissolve
                // (TVAppState.OutgoingScene).
                if let out = app.outgoing {
                    outgoingRenderer(out)
                        .opacity(app.sequenceWipe == nil ? app.outgoingOpacity : 1)
                        // A wipe sweeps the outgoing away rather than dissolving it.
                        .mask {
                            if let wipe = app.sequenceWipe {
                                WipeMask(wipe: wipe, start: app.sequenceWipeStart,
                                         duration: app.sequenceWipeDuration, inverted: true)
                            } else {
                                Color.white
                            }
                        }
                        .id("outgoing|\(out.id)")
                        .transition(.identity)
                }
                Group {
                    switch app.effectiveTier {
                    case .t3:
                        NativeSceneView(
                            layers: app.compiledScene,
                            background: app.specBackground,
                            ghosting: app.specGhosting,
                            renderClass: app.renderClass,
                            tier: .t3,
                            watchdog: app.watchdog,
                            onDowngrade: { app.watchdogDidTrigger() },
                            transparentGround: app.hasBed,
                            clockOffset: app.sceneClockOffset,
                            seed: app.specSeed,
                            clock: app.sceneClock
                        )
                    case .t2:
                        // GPU sprite renderer — no watchdog; SpriteKit maintains
                        // its own frame pacing and this tier IS the fallback.
                        SpriteSceneView(
                            layers: app.compiledScene,
                            background: app.specBackground,
                            transparentGround: app.hasBed,
                            clockOffset: app.sceneClockOffset,
                            seed: app.specSeed,
                            clock: app.sceneClock
                        )
                    case .t1:
                        ThumbStreamView(channelId: app.selectedChannelId ?? "")
                    case .t0:
                        PerceptionView(
                            specJSON: app.currentSpecJSON,
                            backgroundColor: app.specBackground?.primaryColor
                        )
                    }
                }
                // Sequence segments rebuild the renderer identity and fade
                // per the segment's transition (cut = instant, morph = timed
                // crossfade — true spec-lerp morph is a follow-up).
                // …and a channel change dissolves too, so surfing reads as
                // turning a dial rather than a hard reload.
                // A wipe reveals the incoming through its moving edge instead
                // of fading it up.
                .mask {
                    if let wipe = app.sequenceWipe {
                        WipeMask(wipe: wipe, start: app.sequenceWipeStart, duration: app.sequenceWipeDuration)
                    } else {
                        Color.white
                    }
                }
                .id("\(app.selectedChannelId ?? "")|\(app.sequenceSegmentKey ?? "")|\(timelineKey)|\(app.sceneRevision)")
                // In: fade up over the outgoing scene. Out: gone at once — a
                // renderer being removed stops drawing, so the outgoing copy
                // underneath carries the old picture instead.
                .transition(.asymmetric(insertion: app.sequenceWipe == nil ? .opacity : .identity, removal: .identity))
                // The print finish, last of all, over the composed frame (bed,
                // dissolve and scene together), as the web presents it.
                if let finish = app.specFinish, finish.isVisible,
                   app.effectiveTier == .t3 || app.effectiveTier == .t2 {
                    FinishOverlay(finish: finish, seed: normalizedRenderSeed(app.finishSeed),
                                  animateAllowed: app.effectiveTier == .t3)
                }
            }

            if let overlay = app.overlayText {
                Text(overlay)
                    .font(.system(.largeTitle, weight: .semibold))
                    .foregroundStyle(.white)
                    .shadow(color: .black.opacity(0.8), radius: 16)
                    .padding(48)
                    .transition(.opacity)
            }

            switch chrome {
            case .hidden:
                // Invisible, full screen, and focused: Select lands here.
                Button { showControls() } label: {
                    Color.clear.contentShape(Rectangle())
                }
                .buttonStyle(CatcherButtonStyle())
                .focused($focus, equals: .catcher)
                .onMoveCommand(perform: hiddenMove)
                .accessibilityLabel(channelLabel)
                .accessibilityIdentifier("player-catcher")
                if let banner {
                    PlayerBanner(kicker: banner.kicker, title: banner.title, symbol: banner.symbol)
                        .padding(.top, 60)
                        .padding(.trailing, TV.gutter)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                        .transition(.move(edge: .top).combined(with: .opacity))
                        .allowsHitTesting(false)
                }
            case .controls:
                PlayerControlsView(title: channelLabel, subtitle: controlsSubtitle, focus: $focus,
                                   onScrubberMove: scrubberMove,
                                   onReport: { showReport = true },
                                   onHide: hideCurrent)
                    .transition(.opacity)
            case .panel:
                VStack {
                    Spacer()
                    PlayerPanelView(tab: $panelTab, focus: $focus,
                                    onPlayStop: { i in app.replayFrom(stop: i); hideAll() },
                                    onLive: { app.setPlayMode(.live); hideAll() },
                                    onChannel: { id in app.selectChannel(id, from: app.presentingSurface); hideAll() },
                                    onReport: { showReport = true },
                                    onHide: hideCurrent,
                                    onCloseUp: { showControls() })
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.4), value: app.overlayText)
        .animation(.easeInOut(duration: max(0.001, app.sequenceCrossfade)),
                   value: app.sequenceSegmentKey)
        .animation(.easeInOut(duration: 0.45), value: app.selectedChannelId)
        // A new scene on the same channel dissolves too (sceneRevision is in the
        // renderer id above), over the agent's transition, default 0.8 s.
        .animation(app.sceneCrossfade > 0 ? .easeInOut(duration: app.sceneCrossfade) : nil,
                   value: app.sceneRevision)
        .animation(.easeInOut(duration: 0.45), value: app.timeline)
        .animation(.easeInOut(duration: 0.8), value: app.sleeping)
        .animation(.easeInOut(duration: 0.3), value: chrome)
        .animation(.easeInOut(duration: 0.35), value: banner)
        .ignoresSafeArea()
        // Back peels one layer at a time — panel, then controls, then the
        // player — and must never feel dead.
        .onExitCommand(perform: back)
        // Play/Pause is playback, as everywhere on Apple TV: pause Replay and
        // Shuffle, or hold a live scene still.
        .onPlayPauseCommand {
            app.togglePause()
            if chrome == .hidden { showBanner(pauseBanner) } else { armHide() }
        }
        // A scene change while nothing is up gets the corner banner.
        .onChange(of: app.timeline) { _, _ in
            if chrome == .hidden, app.playMode != .live || app.timeline != .live { showBanner(sceneBanner) }
        }
        .onChange(of: app.playMode) { _, mode in
            if chrome == .hidden, mode == .live { showBanner(sceneBanner) }
        }
        .onChange(of: focus) { _, new in
            if let new { lastFocus = new }
            armHide()
        }
        .onChange(of: showReport, initial: true) { _, open in
            if open { reportTarget = app.selectedChannelId }
        }
        .reportChannelFlow(isPresented: $showReport, channelLabel: reportLabel,
                           report: { reason in
                               guard let id = reportTarget else { return }
                               try await app.reportChannel(id, reason: reason)
                           },
                           hide: { if let id = reportTarget { app.hideChannel(id) } })
        .onAppear {
            // Gallery tiles and the focus backdrop have no business
            // animating behind a fullscreen scene.
            PreviewBudget.shared.enterFullscreen(keepAwake: false)
            if LaunchOptions.has("-options") {
                openPanel(.info)
            } else {
                // Say what this is on the way in, as the TV app does.
                showControls()
            }
        }
        .onDisappear {
            hideTask?.cancel()
            bannerTask?.cancel()
            PreviewBudget.shared.exitFullscreen()
        }
        // The TV stays awake while something plays, and only then: over a
        // static screen its own screensaver should still come on.
        // `exitFullscreen` releases the hold on the way out.
        .onChange(of: app.isPlaying && !notBroadcasting, initial: true) { _, playing in
            UIApplication.shared.isIdleTimerDisabled = playing
        }
        // A jetsam kill leaves no trace, so note how much memory is in use
        // while a scene plays: the next launch's report carries the last value.
        .task {
            while !Task.isCancelled {
                CrashReporter.shared.noteMemory()
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }

    // MARK: Remote

    /// Arrows with nothing on screen. Up and Down bring the controls (never a
    /// channel change); Left and Right are the previous and next scene.
    private func hiddenMove(_ direction: MoveCommandDirection) {
        switch direction {
        case .up: showControls()
        case .down: openPanel(.scenes)
        case .left: app.skipScene(forward: false)
        case .right:
            app.skipScene(forward: true)
            if app.playMode == .live, app.timeline == .live { showBanner(sceneBanner) }
        @unknown default: return
        }
    }

    /// Arrows on the bar: Left/Right step scenes, Down opens the panel. Up is
    /// left to the focus engine (it moves to the round buttons).
    private func scrubberMove(_ direction: MoveCommandDirection) {
        switch direction {
        case .left: app.skipScene(forward: false)
        case .right: app.skipScene(forward: true)
        case .down: openPanel(.scenes)
        default: break
        }
        armHide()
    }

    private func back() {
        switch chrome {
        case .panel: showControls()
        case .controls: hideAll()
        case .hidden: app.exitChannel()
        }
    }

    private func showControls() {
        chrome = .controls
        bannerTask?.cancel()
        banner = nil
        Task { @MainActor in
            await Task.yield()
            focus = .scrubber
            armHide()
        }
    }

    private func openPanel(_ tab: PlayerPanelTab) {
        hideTask?.cancel()
        panelTab = tab
        chrome = .panel
        bannerTask?.cancel()
        banner = nil
        Task { @MainActor in
            await Task.yield()
            focus = .tab(tab)
        }
    }

    private func hideAll() {
        hideTask?.cancel()
        chrome = .hidden
        Task { @MainActor in
            await Task.yield()
            focus = .catcher
        }
    }

    /// The controls fade after a while untouched — but only from the bar: a
    /// menu open on a round button must not vanish under the viewer.
    private func armHide() {
        hideTask?.cancel()
        guard chrome == .controls else { return }
        hideTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(6))
            // nil focus after a round button is its menu being open: stay.
            let holder = focus ?? lastFocus
            guard !Task.isCancelled, chrome == .controls, holder == .scrubber || holder == nil else { return }
            hideAll()
        }
    }

    private func hideCurrent() {
        if let id = app.selectedChannelId { app.hideChannel(id) }
    }

    private func showBanner(_ next: Banner?) {
        bannerTask?.cancel()
        banner = next
        guard next != nil else { return }
        bannerTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            // A held or paused scene keeps saying so.
            if app.timeline == .held || app.modePaused { return }
            banner = nil
        }
    }

    private var sceneBanner: Banner? {
        let channel = channelLabel.uppercased()
        switch app.playMode {
        case .live:
            if app.timeline == .held { return pauseBanner }
            return Banner(kicker: "LIVE · \(channel)", title: liveTitle, symbol: "dot.radiowaves.left.and.right")
        case .replay, .shuffle:
            return Banner(kicker: "\(app.playMode.title.uppercased()) · \(channel)", title: pastTitle,
                          symbol: app.playMode.symbol)
        }
    }

    private var pauseBanner: Banner? {
        let channel = channelLabel.uppercased()
        switch app.playMode {
        case .live:
            return app.timeline == .held
                ? Banner(kicker: "HOLDING · \(channel)", title: "Play/Pause to follow live", symbol: "pause.fill")
                : Banner(kicker: "LIVE · \(channel)", title: liveTitle, symbol: "play.fill")
        case .replay, .shuffle:
            return app.modePaused
                ? Banner(kicker: "PAUSED · \(channel)", title: pastTitle, symbol: "pause.fill")
                : Banner(kicker: "\(app.playMode.title.uppercased()) · \(channel)", title: pastTitle, symbol: "play.fill")
        }
    }

    private var currentChannel: PublicChannel? {
        app.channels.first { $0.id == app.selectedChannelId }
    }

    private var liveTitle: String {
        currentChannel?.posterTitle ?? channelLabel
    }

    private var pastTitle: String {
        if let label = app.pastScene?.label, !label.isEmpty { return label }
        if case .past(let i) = app.timeline, app.historyStops.indices.contains(i) {
            return PlayerChrome.sceneTitle(app.historyStops[i].event)
        }
        return "Earlier"
    }

    /// The line under the title: the scene on screen.
    private var controlsSubtitle: String {
        // Just the scene's name. Who made it and when live in the Info tab.
        // Nothing when it would repeat the channel's own name.
        let scene: String?
        switch app.timeline {
        case .live, .held: scene = liveTitle
        // A phone's push names itself or says nothing; "Earlier" is no name.
        case .pinned: scene = app.pastScene?.label
        case .past: scene = pastTitle
        }
        return SteerLine.distinct(scene, from: channelLabel) ?? ""
    }

    /// The scene being replaced, drawn under the incoming one for the dissolve.
    @ViewBuilder private func outgoingRenderer(_ out: TVAppState.OutgoingScene) -> some View {
        ZStack {
            // The old sequence's bed goes with it: the incoming scene replaces
            // or clears the live bed at once, which would pull the ground out
            // from under the dissolve.
            if let bed = out.bed {
                if app.effectiveTier == .t3 {
                    NativeSceneView(layers: bed.layers, background: bed.background, ghosting: bed.ghosting,
                                    renderClass: app.renderClass, tier: .t3, clockOffset: bed.elapsed, seed: bed.seed)
                } else {
                    SpriteSceneView(layers: bed.layers, background: bed.background, clockOffset: bed.elapsed,
                                    seed: bed.seed)
                }
            }
            if app.effectiveTier == .t3 {
                NativeSceneView(layers: out.layers, background: out.background, ghosting: out.ghosting,
                                renderClass: app.renderClass, tier: .t3, transparentGround: out.transparent,
                                clockOffset: out.elapsed, seed: out.seed)
            } else {
                SpriteSceneView(layers: out.layers, background: out.background,
                                transparentGround: out.transparent, clockOffset: out.elapsed, seed: out.seed)
            }
        }
    }

    /// The bed's renderer: the same tier ladder as a scene, opaque ground,
    /// its own ghosting, and no watchdog — the segment over it reports.
    @ViewBuilder private var bedRenderer: some View {
        if app.effectiveTier == .t3 {
            NativeSceneView(layers: app.bedScene, background: app.bedBackground,
                            ghosting: app.bedGhosting, renderClass: app.renderClass, tier: .t3,
                            clockOffset: app.bedClockOffset, seed: app.bedSeed, clock: app.bedClock)
        } else {
            SpriteSceneView(layers: app.bedScene, background: app.bedBackground,
                            clockOffset: app.bedClockOffset, seed: app.bedSeed, clock: app.bedClock)
        }
    }

    private var timelineKey: String { PlayerChrome.timelineKey(app.timeline) }

    private var reportLabel: String {
        guard let id = reportTarget else { return channelLabel }
        return app.channels.first(where: { $0.id == id })?.displayLabel ?? id
    }

    private var channelLabel: String {
        let id = app.selectedChannelId ?? ""
        return app.channels.first(where: { $0.id == id })?.displayLabel ?? id
    }

}

/// Focusable, invisible, no platter: the catcher only has to receive Select.
private struct CatcherButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
    }
}

/// A channel id that names nothing: a typo in Settings, or a channel that was
/// deleted after the link was made. Said plainly, not as "sleeping".
private struct ChannelNotFoundView: View {
    let channelId: String

    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "questionmark.square.dashed")
                .font(.system(size: 56))
                .foregroundStyle(.white.opacity(0.7))
            Text("Channel not found")
                .font(.tvScreenTitle)
                .foregroundStyle(.white)
            Text("There's no channel called “\(channelId)”. It may have been deleted. Press Back to pick another.")
                .font(.tvBody)
                .foregroundStyle(.white.opacity(0.65))
                .multilineTextAlignment(.center)
                .frame(maxWidth: 900)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("channel-not-found")
    }
}

/// A private channel without a key that opens it. A TV cannot type a key
/// (the 10-foot rule PairView states), so the copy names the device that can
/// hand it one: the paired iPhone, sending the channel from its app.
private struct PrivateGateView: View {
    let gate: TVAppState.PrivateGate
    let channelId: String

    var body: some View {
        ZStack {
            ProceduralChannelArt(channelId: channelId)
                .opacity(0.35)
                .ignoresSafeArea()
            VStack(spacing: 20) {
                Image(systemName: gate == .refused ? "lock.trianglebadge.exclamationmark" : "lock.fill")
                    .font(.system(size: 56))
                    .foregroundStyle(.white.opacity(0.8))
                Text("PRIVATE CHANNEL")
                    .font(.tvKicker)
                    .kerning(2.2)
                    .foregroundStyle(Color.appSuccess)
                Text(gate == .refused
                     ? "This TV's key no longer opens it"
                     : "This TV needs a key to show it")
                    .font(.tvScreenTitle)
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                Text(gate == .refused
                     ? "Ask the channel's owner for a new key, then send the channel to this TV from the idle screens app on your iPhone."
                     : "Send it to this TV from the idle screens app on an iPhone that holds a key for it.")
                    .font(.tvBody)
                    .foregroundStyle(.white.opacity(0.65))
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 900)
            }
            .shadow(color: .black.opacity(0.6), radius: 20)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("private-gate")
    }
}

/// Designed stand-in for scenes that would render invisibly (sub-pixel
/// sprites, dark-on-dark): the channel's generative art, dimmed, with an
/// honest one-liner — never an unexplained black screen.
private struct NotBroadcastingView: View {
    let channelId: String
    let label: String

    var body: some View {
        ZStack {
            ProceduralChannelArt(channelId: channelId)
                .opacity(0.45)
                .ignoresSafeArea()
            VStack(spacing: 18) {
                Text(label)
                    .font(.tvScreenTitle)
                    .foregroundStyle(.white)
                Text("This channel isn't broadcasting visuals right now")
                    .font(.tvBody)
                    .foregroundStyle(.white.opacity(0.65))
            }
            .shadow(color: .black.opacity(0.6), radius: 20)
        }
    }
}


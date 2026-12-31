import Observation
import SwiftUI
import UIKit

/// One channel in the feed: live first, its past to the right.
///
/// The scene layer scrolls sideways; the chrome does not. It sits above the
/// pager and re-describes whichever moment is showing, so paging through
/// history reads as the picture changing under a steady frame rather than as a
/// stack of separate screens sliding by.
struct FeedPage: View {
    let channel: PublicChannel
    /// False for a page the feed has built but you haven't flipped to. Only
    /// the page you are looking at holds a web view and a socket.
    let isActive: Bool
    var showsBack: Bool = false

    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.viewerChromeInsets) private var insets
    @Environment(\.deviceScale) private var scale

    @State private var session = ChannelSession()
    @State private var stops: [ChannelFeed.Stop] = []
    /// The event that put the CURRENT scene on air — history's newest
    /// scene-backed entry. It is what `stops` drops, and exactly the
    /// attribution the live caption wants.
    @State private var liveEvent: ChannelEvent?
    @State private var showOverview = false
    /// How far between two moments the pager is. Held in an object only the
    /// caption reads: as plain state here, every step of a swipe re-evaluated
    /// this whole page, stills, glass and all.
    @State private var swipe = SwipeProgress()
    /// Flipped false→true whenever there is new text to present, which replays
    /// the staggered entrance.
    @State private var captionEntered = false
    /// `"live"`, or a stop's key. Optional only because `scrollPosition` binds one.
    @State private var moment: String? = FeedPage.liveKey
    /// `moment` once the pager has come to rest (`moment` flips the instant a
    /// swipe crosses halfway). See `engineMoment` for who uses which.
    @State private var settledMoment: String? = FeedPage.liveKey
    @State private var scrolling = false
    /// The page's size, from the feed. A change is the phone turning.
    var pageSize: CGSize = .zero
    /// The size the pager was last anchored at (see `ChannelFeedView`, which
    /// does the same for the other axis).
    @State private var anchoredSize: CGSize?
    @State private var turn: Task<Void, Never>?
    /// Changes when the feed was pulled to refresh.
    var refreshToken: Int = 0
    @Binding var chromeHidden: Bool
    @FocusState private var keyFocus: Bool
    @State private var showComposer = false
    @State private var showCast = false
    /// The Report flow (reason → filed → offer to hide).
    @State private var showReport = false
    /// The caption opened up into the scene's full credits.
    @State private var captionExpanded = false
    @State private var history: [ChannelEvent] = []
    @State private var historyHasMore = false
    @State private var loadingOlder = false
    @State private var liveTank = TankLoadState()
    @State private var liveTankLoading = false
    /// The 3D tank is in: show the real thing.
    @State private var liveTankRevealed = false
    /// The 3D tank has finished fading in over the lo-fi one.
    @State private var liveTankStandInGone = false
    /// This web view (not merely the session) has painted. Coming back from a
    /// history page reloads it, and the session is still "live" from before —
    /// gating on that showed the site's bare black page for ~1 s.
    @State private var liveWebPainted = false
    @State private var liveStillGone = false
    /// The live web view is on screen, and how many times it has come back.
    /// Swiping into a past scene native draws keeps it mounted one page away,
    /// so a return builds nothing: the count is what has it re-reveal.
    @State private var liveOnScreen = false
    @State private var liveReturns = 0
    /// Last session's picture of this channel, chosen once on appearing and
    /// held until the live scene paints over it. Re-checking it against each
    /// refresh pulled it mid-launch whenever the channel had been steered
    /// since — a flat backdrop for ~2 s between two pictures (2026-10-20).
    @State private var launchPicture: UIImage?
    @State private var toast: String?
    @State private var waking = false
    @State private var recalling = false
    @State private var reloadCount = 0
    /// The private gate's "Add a key" sheet.
    @State private var showAddKey = false
    /// Bumped when the gate's sheet closes with a key held, so the live page
    /// is rebuilt even when a NEW key replaced a refused one (the key's mere
    /// presence does not change then, and the page seeds its storage once).
    @State private var keyEpoch = 0
    /// Which key was held when the gate's sheet opened (its hash, never the
    /// key), so closing the sheet without a new one does not rebuild a page
    /// that would only be refused again.
    @State private var keyAtGate: Int?
    /// `sceneKnown` stopped waiting for a scene that has not come.
    @State private var sceneWaitOver = false

    static let liveKey = "live"
    private static func key(_ stop: ChannelFeed.Stop) -> String { "s\(stop.sceneId)" }

    private var channelId: String { channel.id }

    /// The channel as the wall has it now. The listing is slim and a scene
    /// lands after the page is built — and a shelf's feed holds the copy it
    /// was opened with — so every read of the scene goes through this.
    private var live: PublicChannel { app.current(channel) }

    /// The live web view is not built until the scene is known (or a beat has
    /// passed): whether it is a 3D tank decides how it is built (`poolable`,
    /// the tank loader). A channel seen before already knows; one never seen
    /// waits for its `/state`, ~0.2 s.
    private var sceneKnown: Bool { live.detailLoaded || sceneWaitOver }
    /// Steering needs an editor or owner key. A viewer key opens a private
    /// channel and must not light up controls that would then be refused.
    private var canSteer: Bool { app.canEdit(channelId) }
    /// One web engine at a time. While the moment on screen is a past scene
    /// drawn by the web (a 3D tank), the live page gives its WebView up — two
    /// three.js contexts is how a 13 Pro gets jettisoned. Coming back to live
    /// pays a reload; that is the right side of the trade.
    ///
    /// Only once the swipe has left the live page: giving it up as the swipe
    /// crossed halfway swapped the live scene for its still in plain view.
    private var historyHoldsTheEngine: Bool {
        guard let settledMoment, settledMoment != Self.liveKey else { return false }
        guard let stop = stops.first(where: { Self.key($0) == engineMoment }) else { return false }
        return app.scenes.scene(channelId: channelId, sceneId: stop.sceneId)?.needsWebEngine == true
    }

    private var isLive: Bool { moment == Self.liveKey || moment == nil }

    /// Warm the page one swipe older than here — if it is a scene the web
    /// engine draws (native ones are already instant) and not a 3D tank.
    private func prewarmNextOlder() {
        let next = (currentIndex ?? -1) + 1
        guard stops.indices.contains(next) else { return }
        let sceneId = stops[next].sceneId
        guard let scene = app.scenes.scene(channelId: channelId, sceneId: sceneId),
              scene.needsWebEngine, !scene.isTank else { return }
        WebScenePool.shared.prewarm(channelId: channelId, sceneId: sceneId,
                                    token: app.token(for: channelId),
                                    baseURL: URL(string: Config.baseURL)!)
    }
    /// Which page gets the web engine. Normally the page a swipe is crossing
    /// into (`moment`), so a warm page is already live as it lands. With a 3D
    /// tank on either side it waits for the pager to rest: one 3D engine at a
    /// time, and handing over mid-slide swapped the bright 3D tank for its
    /// dark 2D stand-in in full view (2026-10-17).
    private var engineMoment: String? {
        let tankInvolved = isTank || isTankMoment(moment) || isTankMoment(settledMoment)
        return tankInvolved ? settledMoment : moment
    }

    /// A past scene stays lit until the swipe away from it has landed, and the
    /// next one lights as it comes in.
    private func isLit(_ key: String) -> Bool { engineMoment == key || settledMoment == key }

    private func isTankMoment(_ key: String?) -> Bool {
        guard let stop = stops.first(where: { Self.key($0) == key }) else { return false }
        return app.scenes.scene(channelId: channelId, sceneId: stop.sceneId)?.isTank == true
    }

    /// One step through history: +1 older, −1 newer (−1 from the oldest
    /// loaded moment back toward live).
    private func stepMoment(_ delta: Int) {
        let next = (currentIndex ?? -1) + delta
        guard next >= -1, next < stops.count else { return }
        withAnimation(.easeInOut(duration: 0.35)) {
            moment = next == -1 ? Self.liveKey : Self.key(stops[next])
        }
    }

    private var currentStop: ChannelFeed.Stop? { stops.first { Self.key($0) == moment } }
    private var currentIndex: Int? { stops.firstIndex { Self.key($0) == moment } }

    var body: some View {
        let _ = RenderProbe.hit("feed.page")
        ZStack {
            // Behind the cards while they travel: the channel's own colour,
            // darkened. Pure black here read as a black bar flicking past on
            // every swipe (2026-10-09); a deep tint of the scene still frames
            // the rounded cards without the flash.
            Color(hex: backdropHex).ignoresSafeArea()
            Color.black.opacity(0.55).ignoresSafeArea()
            // Turning, the page takes its new size before the window has: what
            // it does not cover yet is the scene's own colour, not a gap.
            Color(hex: heldBackdropHex)
                .padding(-max(pageSize.width, pageSize.height))
                .animation(nil) { $0.opacity(isTurning ? 1 : 0) }
                .allowsHitTesting(false)

            ScrollViewReader { reader in
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    livePage
                        .containerRelativeFrame([.horizontal, .vertical])
                        .momentCard(still: isTurning)
                        .heldThroughTurn(isTurning, axis: .horizontal, isCurrent: heldMoment == Self.liveKey)
                        .id(Self.liveKey)
                    ForEach(stops) { stop in
                        HistoryMomentPage(channelId: channelId, stop: stop,
                                          isShowing: isActive && isLit(Self.key(stop)),
                                          holdingColor: backdropHex)
                            .containerRelativeFrame([.horizontal, .vertical])
                            .momentCard(still: isTurning)
                            .heldThroughTurn(isTurning, axis: .horizontal, isCurrent: heldMoment == Self.key(stop))
                            .id(Self.key(stop))
                    }
                }
                .scrollTargetLayout()
            }
            .modifier(SwipeProgressReader(progress: swipe))
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: Binding(get: { moment },
                                        set: { if !isTurning { moment = $0 } }))
            .onChange(of: pageSize, initial: true) { _, _ in anchor(reader) }
            .reportsScrolling()
            .modifier(SettleReader(moment: moment, settled: $settledMoment, scrolling: $scrolling))
            .scrollIndicators(.hidden)
            .ignoresSafeArea()
            // A still page is not a dead page: the past is a scroll away.
            .scrollDisabled(!isActive)
            .onTapGesture {
                if captionExpanded {
                    withAnimation(.spring(duration: 0.35, bounce: 0.12)) { captionExpanded = false }
                } else {
                    withAnimation(.easeInOut(duration: 0.25)) { chromeHidden.toggle() }
                }
            }
            // Pinch in to zoom out — the same thing the channel name does, for
            // people who reach for the gesture first.
            .simultaneousGesture(
                MagnifyGesture().onEnded { value in
                    if value.magnification < 0.82 { showOverview = true }
                }
            )
            // A keyboard on iPad: ← → walk the channel's history (→ is older,
            // as a swipe left is), space hides the chrome. ↑ ↓ fall through
            // to the feed, which flips channel.
            .focusable(isActive)
            .focused($keyFocus)
            .focusEffectDisabled()
            .onChange(of: isActive, initial: true) { _, active in keyFocus = active }
            .onKeyPress(.rightArrow) { stepMoment(+1); return .handled }
            .onKeyPress(.leftArrow) { stepMoment(-1); return .handled }
            .onKeyPress(.space) {
                withAnimation(.easeInOut(duration: 0.25)) { chromeHidden.toggle() }
                return .handled
            }
            .task(id: moment) {
                // Stayed put a moment (not flicking through): load the page a
                // left swipe lands on, so it arrives already drawn.
                try? await Task.sleep(for: .seconds(0.9))
                // Building a web view stalls the main thread for a beat.
                await ScrollActivity.shared.settled()
                guard !Task.isCancelled, isActive else { return }
                prewarmNextOlder()
            }
            .onChange(of: moment) { _, newMoment in
                SwipeTiming.start("settled on \(newMoment ?? "live")")
                captionExpanded = false
                prefetchAroundCurrent()
                Task { await loadOlderIfNeeded() }
                replayCaptionEntrance()
            }
            }

            if !chromeHidden {
                // The status bar is white and SwiftUI offers no per-view way to
                // flip it. Over a pale scene it would vanish, so the top gets
                // the scrim every photo app uses — only while chrome shows.
                if topScheme == .light {
                    LinearGradient(colors: [.black.opacity(0.34), .black.opacity(0)],
                                   startPoint: .top, endPoint: .bottom)
                        .frame(height: insets.top + 34)
                        .frame(maxHeight: .infinity, alignment: .top)
                        .ignoresSafeArea()
                        .allowsHitTesting(false)
                        .transition(.opacity)
                }
                chrome.transition(.opacity)
            }
            toastLayer
        }
        .reportChannelFlow(isPresented: $showReport, channelLabel: channel.displayLabel,
                           report: { reason in
                               try await app.gallery.reportChannel(channelId: channelId, reason: reason)
                           },
                           hide: { app.hideChannel(channelId) })
        .sheet(isPresented: $showAddKey, onDismiss: {
            // A key just landed: the page is rebuilt with it (`.id` on the
            // web view) and the session listens again. Bumped for a key that
            // replaced a refused one too: the page holding that one was told
            // 4401 and will not reconnect on its own.
            if let now = app.token(for: channelId), now.hashValue != keyAtGate {
                keyEpoch += 1
                session.retry()
            }
        }) {
            AddExistingChannelSheet(channelId: channelId)
        }
        .sheet(isPresented: $showCast) {
            CastSheet(channelId: channelId, channelLabel: channel.displayLabel,
                      sceneId: currentStop?.sceneId,
                      sceneTitle: currentStop == nil ? nil : sceneTitle) { flash($0) }
                // Full height: at half, Keep in sync sat under the Send button.
                .presentationDetents([.large])
        }
        // Sync: when this is the page on screen and it settles somewhere new
        // (another channel, another moment), the following screens go too.
        .onChange(of: syncKey, initial: true) { _, _ in
            guard isActive else { return }
            let stop = stops.first { Self.key($0) == settledMoment }
            app.syncFollow(channelId: channelId, sceneId: stop?.sceneId)
        }
        .sheet(isPresented: $showComposer) {
            ComposerSheet(channelId: channelId, session: session)
                // A phone peeks at 150 pt so the scene stays in view; on an
                // iPad that clipped the controls to a sliver, and there is
                // room to open at half height with the scene still beside it.
                .presentationDetents(scale > 1 ? [.medium, .large] : [.height(150), .medium, .large])
                .presentationBackgroundInteraction(.enabled(upThrough: .medium))
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showOverview) {
            ChannelOverviewSheet(channel: live, stops: stops, liveEvent: liveEvent,
                                 liveLabel: session.sceneLabel ?? channel.saverLabel,
                                 current: moment,
                                 onRefresh: { await loadHistory() }) { key in
                withAnimation(.easeInOut(duration: 0.4)) { moment = key }
            }
        }
        .task(id: channelId) {
            // Its scene, if the one known is missing or older than the row.
            app.wantDetail(live)
            guard !live.detailLoaded else { return }
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { sceneWaitOver = true }
        }
        .onAppear {
            if launchPicture == nil {
                launchPicture = WebScenePool.shared.launchStill(channelId: channelId, signature: channel.lastEventAt)
            }
            // A page on its way in brings its words with it; only the one the
            // feed opens on has them rise.
            if isActive { replayCaptionEntrance(); activate() } else { captionEntered = true }
            // QA / store shots: `-channel <id> -report` opens the Report
            // dialog on that one page, once.
            if Self.launchReportChannel == channelId {
                Self.launchReportChannel = nil
                showReport = true
            }
        }
        .onChange(of: refreshToken) { _, _ in
            if isActive { Task { await loadHistory() } }
        }
        .onChange(of: isActive) { _, nowActive in
            if nowActive { activate() } else { deactivate() }
        }
        .onDisappear {
            // A page swiped past before its read started drops out of the queue.
            app.unwantDetail(channelId)
            deactivate()
        }
    }

    // MARK: Lifecycle

    private var isTurning: Bool { FeedSelection.isTurning(anchored: anchoredSize, to: pageSize) }

    /// The moment a turn keeps on screen.
    private var heldMoment: String { settledMoment ?? moment ?? Self.liveKey }

    /// The backdrop of the scene a turn keeps on screen.
    private var heldBackdropHex: String {
        guard let stop = stops.first(where: { Self.key($0) == heldMoment }) else { return backdropHex }
        return app.scenes.scene(channelId: channelId, sceneId: stop.sceneId)?
            .spec?.background?.primaryColor ?? backdropHex
    }

    /// Keep the moment on screen through a turn, as the feed keeps the channel.
    private func anchor(_ reader: ScrollViewProxy) {
        turn?.cancel()
        turn = nil
        guard isTurning else { anchoredSize = pageSize; return }
        anchoredSize = FeedSelection.midTurn
        let key = heldMoment
        let size = pageSize
        moment = key
        reader.scrollTo(key, anchor: .leading)
        turn = Task { @MainActor in
            for pause in [16, 120, 300] {
                try? await Task.sleep(for: .milliseconds(pause))
                guard !Task.isCancelled else { return }
                reader.scrollTo(key, anchor: .leading)
            }
            anchoredSize = size
            turn = nil
        }
    }

    private func activate() {
        let store = app.store, id = channelId
        session.start(channelId: channelId, seedSpec: live.spec, source: .host,
                      key: { store.token(for: id) })
        guard stops.isEmpty else { return }
        Task { await loadHistory() }
    }

    /// Also the overview sheet's pull-to-refresh, and the feed's.
    /// Near the end of the strip? Fetch the next older page so the swipe never
    /// hits a wall while the channel has more to show — like the web's scrubber.
    private func loadOlderIfNeeded() async {
        guard historyHasMore, !loadingOlder,
              let here = currentIndex, here >= stops.count - 4,
              let oldest = history.map(\.id).min() else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        guard let page = try? await app.gallery.fetchHistoryPage(channelId: channelId, limit: 200,
                                                                before: oldest) else { return }
        historyHasMore = page.hasMore ?? false
        guard !page.events.isEmpty else { return }
        history += page.events
        stops = ChannelFeed.stops(from: history, limit: nil)
        prefetchAroundCurrent()
    }

    private func loadHistory() async {
        do {
            // History is an enhancement. If it fails the channel still plays,
            // and the page simply has nothing to its right.
            // Deep enough to reach the first publish of scenes the curator
            // re-airs nightly — that is where the real credit lives.
            let page = try? await app.gallery.fetchHistoryPage(channelId: channelId, limit: 200)
            let events = page?.events ?? []
            // A failed refresh must not wipe a timeline that was already there.
            if events.isEmpty && !stops.isEmpty { return }
            history = events
            historyHasMore = page?.hasMore ?? false
            liveEvent = events.filter { $0.sceneId != nil }.max { $0.at < $1.at }
            stops = ChannelFeed.stops(from: events, limit: nil)
            prefetchAroundCurrent()
        }
    }

    /// The colour under the top bar / under the caption, for whichever moment
    /// is showing. It is the scene's declared background, not sampled pixels —
    /// a bright subject on a dark ground will still read as dark. That is the
    /// right call far more often than not, and it costs nothing per frame.
    private var topHex: String? {
        if let stop = currentStop,
           let bg = app.scenes.scene(channelId: channelId, sceneId: stop.sceneId)?.spec?.background {
            return bg.headColor
        }
        return session.backdrop ?? live.spec?.background?.headColor
    }

    private var footHex: String? {
        if let stop = currentStop,
           let bg = app.scenes.scene(channelId: channelId, sceneId: stop.sceneId)?.spec?.background {
            return bg.footColor
        }
        return session.backdropBottom ?? live.spec?.background?.footColor ?? topHex
    }

    private var topScheme: ColorScheme { Color.isLight(hex: topHex) ? .light : .dark }
    private var footScheme: ColorScheme { Color.isLight(hex: footHex) ? .light : .dark }

    private var backdropHex: String {
        session.backdrop ?? live.spec?.background?.primaryColor ?? "111114"
    }

    /// Paint the pages either side BEFORE the swipe reaches them. A page that
    /// fetches only once it is current arrives as an empty dark slab sliding
    /// in from the edge — the single worst moment in the old transition.
    private func prefetchAroundCurrent() {
        let here = currentIndex ?? -1          // -1 = the live page
        let wanted = [here - 1, here + 1, here + 2].filter { stops.indices.contains($0) }
        app.scenes.prefetch(channelId: channelId, sceneIds: wanted.map { stops[$0].sceneId },
                            from: app.gallery)
    }

    private func deactivate() {
        // Warm pages are for the channel you are on; leaving it frees them.
        WebScenePool.shared.drain(channelId: channelId, keepLiveSnapshot: true)
        session.stop()
        // Flip back to a channel and it is live again — returning to a feed
        // page parked on last Tuesday would be disorienting.
        moment = Self.liveKey
        settledMoment = Self.liveKey
    }

    // MARK: Live page

    @ViewBuilder
    private var livePage: some View {
        ZStack {
            Color(hex: backdropHex).ignoresSafeArea()
            // A 3D tank mounts empty and fills over many seconds. Until its
            // cast is in, the 2D tank swims here — the loading scene is the
            // lo-fi tank itself, with no message on top of it.
            // Also whenever the 3D engine is away — lent to a history page, or
            // this page is a neighbour mid-swipe. Without it the page went
            // black the instant a swipe crossed halfway (2026-10-17).
            // It stays under the 3D view until that has FINISHED fading in:
            // dropping both at once let the dark backdrop through mid-fade.
            if isTank && !(isActive && !historyHoldsTheEngine && liveTankStandInGone) {
                ClassicSaverView(kind: .metaquarium, seed: ClassicSaverKind.seed(forChannel: channelId),
                                 params: tankParams, paused: !isActive, restsWhileScrolling: true)
                    .ignoresSafeArea()
                    .transition(.opacity)
            }
            // Coming back to live reloads the web view (only one engine runs
            // at a time). Until its first frame, show the scene's own still
            // under it — not a bare backdrop, which flashed black for ~1 s.
            // Stays until the web view has FINISHED fading in over it; dropping
            // it as the fade began showed a frame of bare backdrop.
            //
            // ONE still for every state — a neighbour mid-flip, a page whose
            // engine is on loan to history, and live while its web view loads.
            // These used to be two separately built stills swapped at the
            // moment a swipe crossed the page boundary, and the new one took a
            // frame to draw: a dark frame on every return to live.
            if !isTank && !(isActive && !historyHoldsTheEngine && liveStillGone) {
                liveHoldingStill
            }
            if isActive && !historyHoldsTheEngine && sceneKnown {
                // The web engine draws; nothing in it can be touched.
                WebSceneView(
                    channelId: channelId,
                    baseURL: URL(string: Config.baseURL)!,
                    token: app.token(for: channelId),
                    reloadCount: reloadCount,
                    onFrame: { frame in
                        session.ingest(frame)
                        // The socket's first frame comes a beat before the canvas
                        // has painted; reveal just after, never on the bare page.
                        guard !liveWebPainted else { return }
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(0.35))
                            liveWebPainted = true
                        }
                    },
                    onClose: { session.hostClosed(code: $0) },
                    onAssets: { liveTank.report($0) },
                    onFish: { liveTank.reportFish($0, want: $1) },
                    // Never off screen: a reveal that lands after a swipe away
                    // would come back already revealed (see onDisappear).
                    onReused: { if liveOnScreen { liveWebPainted = true } },
                    returnCount: liveReturns,
                    poolable: !isTank,
                    onFailure: { session.hostFailed() }
                )
                // A key added from the private gate has to reach the page's
                // storage, which is seeded once, when the page is built.
                .id("\(app.token(for: channelId) != nil)#\(keyEpoch)")
                .ignoresSafeArea()
                // Hidden until the first frame proves the page is live, so a
                // slow load shows the channel's colour, not a blank sheet.
                .onAppear {
                    liveWebPainted = false; liveStillGone = false
                    liveOnScreen = true; liveReturns &+= 1
                }
                // Reset on the way OUT too. Left set, the next return mounted
                // the web view already "revealed" with the still removed, and a
                // re-attached web view draws black for a frame before onAppear
                // runs — the dark frame on every swipe back to live.
                .onDisappear {
                    var quiet = Transaction(); quiet.disablesAnimations = true
                    withTransaction(quiet) { liveOnScreen = false; liveWebPainted = false; liveStillGone = false; liveTankRevealed = false; liveTankStandInGone = false }
                }
                .onChange(of: liveWebPainted) { _, painted in
                    guard painted else { liveStillGone = false; return }
                    SwipeTiming.mark("live revealing")
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(0.5))
                        if liveWebPainted { liveStillGone = true }
                    }
                }
                .opacity(session.phase == .live && liveWebPainted && !session.sleeping && (!isTank || liveTankRevealed) ? 1 : 0)
                .animation(.easeInOut(duration: 0.4), value: liveWebPainted)
                .animation(.easeInOut(duration: 0.5), value: liveTankRevealed)
                .animation(.easeInOut(duration: 0.5), value: session.phase)
                .animation(.easeInOut(duration: 0.6), value: session.sleeping)
            }
            liveStateLayer
        }
        .task(id: "\(isActive && !historyHoldsTheEngine && isTank)-\(reloadCount)") {
            guard isActive, !historyHoldsTheEngine, isTank else { return }
            liveTank = TankLoadState()
            liveTankLoading = true
            liveTankRevealed = false
            liveTankStandInGone = false
            await TankLoadState.watch(state: { liveTank }, settle: { liveTank.markSettled() }) { loading in
                liveTankLoading = loading
            }
            // In: a beat for the cast's first frame to draw, then fade up.
            try? await Task.sleep(for: .seconds(0.15))
            if !Task.isCancelled { withAnimation(.easeInOut(duration: 0.5)) { liveTankRevealed = true } }
            try? await Task.sleep(for: .seconds(0.6))
            if !Task.isCancelled { liveTankStandInGone = true }
        }
    }

    /// What sits under the live web view until it paints. A scene native can
    /// draw faithfully shows its own still; one it can't (a sequence, a
    /// timeline) shows its background colour — its native still is often black.
    @ViewBuilder
    private var liveHoldingStill: some View {
        if let picture = WebScenePool.shared.snapshot(channelId: channelId, sceneId: nil)
            ?? launchPicture
            ?? WebScenePool.shared.launchStill(channelId: channelId, signature: channel.lastEventAt) {
            // How the web engine last drew it, this visit — closer than any
            // native still, and what a sequence has instead of black.
            Image(uiImage: picture).resizable().scaledToFill().ignoresSafeArea()
        } else if let spec = live.spec, NativeSupport.isFaithful(live.rawSpec) {
            ScenePreviewView(spec: spec, fallbackSeed: channelId, live: false)
                .ignoresSafeArea()
        } else {
            // The server's picture, as on the wall: a channel never opened
            // yet, whose scene native cannot draw, slid in as a flat colour.
            ChannelPicture(channel: live, placeholder: Color(hex: backdropHex),
                           fallbackRedraws: false) { Color(hex: backdropHex) }
                .ignoresSafeArea()
        }
    }

    /// The tank's look, as the 2D stand-in reads it. Prod's resolved spec is
    /// the bare `{"id":"metaquarium"}`; the look lives in the scene's track
    /// (`classicParams`). A spec that inlines `params` still wins.
    private var tankParams: [String: String] {
        var out = live.classicParams
        if case .object(let root)? = live.rawSpec,
           case .object(let params)? = root["params"] {
            for (key, value) in params {
                if let string = value.string { out[key] = string }
            }
        }
        return out
    }

    /// The channel is playing a scene only the web engine can draw in full.
    private var isTank: Bool {
        live.classicSaverId.map(RecordedScene.webOnlySavers.contains) ?? false
    }

    /// Connecting, unreachable, sleeping — all native. A web error card inside
    /// a native app is exactly the seam this design exists to remove.
    private var liveStateLayer: some View {
        liveStateContent.environment(\.colorScheme, topScheme)
    }

    @ViewBuilder
    private var liveStateContent: some View {
        if !isActive {
            EmptyView()
        } else if session.phase == .deleted {
            deletedCard
        } else if session.sleeping {
            VStack(spacing: 14) {
                Image(systemName: "moon.zzz")
                    .font(.system(size: 34))
                    .foregroundStyle(Color.secondary)
                Text("sleeping")
                    .font(.headline)
                    .foregroundStyle(Color.primary)
                if canSteer {
                    Button(action: wake) {
                        Group {
                            if waking {
                                ProgressView().tint(Color(uiColor: .systemBackground))
                            } else {
                                Label("Wake it", systemImage: "sun.max.fill")
                                    .font(.subheadline.weight(.semibold))
                            }
                        }
                        .frame(minWidth: 132, minHeight: 22)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 12)
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .background(Color.primary, in: Capsule())
                    }
                    .disabled(waking)
                } else {
                    Text("It'll come back when its owner wakes it.")
                        .font(.footnote)
                        .foregroundStyle(Color.secondary)
                }
            }
            .padding(28)
            .glassPanel(shape: RoundedRectangle(cornerRadius: 22))
        } else if case .locked(let refused) = session.phase {
            privateGate(refused: refused)
        } else if session.phase == .unreachable {
            VStack(spacing: 14) {
                Image(systemName: "wifi.exclamationmark")
                    .font(.system(size: 32))
                    .foregroundStyle(Color.secondary)
                Text("can't reach this channel")
                    .font(.headline)
                    .foregroundStyle(Color.primary)
                Button("Try again") {
                    session.retry()
                    reloadCount += 1
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Color(uiColor: .systemBackground))
                .padding(.horizontal, 18)
                .padding(.vertical, 9)
                .background(Color.primary, in: Capsule())
            }
            .padding(28)
            .glassPanel(shape: RoundedRectangle(cornerRadius: 22))
        } else if session.phase == .connecting {
            if isActive { ConnectingDot() }
        }
    }

    /// A deleted channel (4410). Final, so no retry. Ahead of every other
    /// state: a channel deleted while asleep is gone, not sleeping.
    private var deletedCard: some View {
        VStack(spacing: 14) {
            Image(systemName: "xmark.circle")
                .font(.system(size: 32))
                .foregroundStyle(Color.secondary)
            Text("this channel was deleted")
                .font(.headline)
                .foregroundStyle(Color.primary)
        }
        .padding(28)
        .glassPanel(shape: RoundedRectangle(cornerRadius: 22))
    }

    /// A private channel this phone cannot open. The web gate is hidden in
    /// the app (its advice is a link, which is the wrong thing to tell
    /// someone already holding the app), so this is the only word on it.
    private func privateGate(refused: Bool) -> some View {
        VStack(spacing: 14) {
            Image(systemName: refused ? "lock.trianglebadge.exclamationmark" : "lock.fill")
                .font(.system(size: 32))
                .foregroundStyle(Color.secondary)
            Text("private channel")
                .font(.headline)
                .foregroundStyle(Color.primary)
            Text(refused
                 ? "The key on this phone no longer opens it. Ask its owner for a new one."
                 : "It needs a key to watch. Ask its owner for one.")
                .font(.footnote)
                .foregroundStyle(Color.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 260)
            Button(refused ? "Add a new key" : "Add a key") {
                keyAtGate = app.token(for: channelId)?.hashValue
                showAddKey = true
            }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Color(uiColor: .systemBackground))
                .padding(.horizontal, 18)
                .padding(.vertical, 9)
                .background(Color.primary, in: Capsule())
        }
        .padding(28)
        .glassPanel(shape: RoundedRectangle(cornerRadius: 22))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("private-gate")
    }

    // MARK: Chrome

    private var chrome: some View {
        VStack(spacing: 0) {
            // A third of the wall has a LIGHT background, where white labels
            // vanish. Each region takes the colour scheme of what it sits on,
            // so text, icons and the glass itself flip together — the system's
            // own light/dark machinery, pointed at the artwork.
            topBar
                .environment(\.colorScheme, topScheme)
            Spacer()
            HStack(alignment: .bottom, spacing: 12) {
                caption
                Spacer(minLength: 0)
                actionRail
            }
            .environment(\.colorScheme, footScheme)
        }
        .animation(.easeInOut(duration: 0.35), value: topScheme)
        .animation(.easeInOut(duration: 0.35), value: footScheme)
        // Flipping channels: the chrome belongs to its page, so it leaves and
        // arrives with it — but faded while in flight, so two channels' names
        // are never legible at once. No blur: over this much glass it cost
        // more than a frame, every frame of the flip.
        .scrollTransition(.interactive, axis: .vertical) { content, phase in
            content.opacity(phase.isIdentity ? 1 : 0)
        }
        // Sideways the Dynamic Island and the corners are on the left and
        // right: clear them as well as the margin.
        .padding(.leading, insets.leading + DeviceScale.margin(scale))
        .padding(.trailing, insets.trailing + DeviceScale.margin(scale))
        .padding(.top, insets.top + 6 * scale)
        .padding(.bottom, insets.bottom + 14 * scale)
    }

    /// The channel, the way a video app shows one: a face, a name, a Follow
    /// button. No status words — live is a green ring on the avatar, and the
    /// channel's past is the row of story segments above.
    private var topBar: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Always holds its line, so the bar does not drop when the history
            // lands a moment after the page does.
            momentSegments
                .opacity(stops.isEmpty ? 0 : 1)
                .animation(.easeInOut(duration: 0.25), value: stops.isEmpty)
                .accessibilityHidden(stops.isEmpty)

            HStack(spacing: 10) {
                if showsBack {
                    Button { dismiss() } label: {
                        Image(systemName: "chevron.left")
                            .font(.headline)
                            .foregroundStyle(Color.primary)
                            .frame(width: 38 * scale, height: 38 * scale)
                            .glassCapsule(shape: Circle())
                    }
                    .accessibilityLabel("Back")
                }

                Button { showOverview = true } label: {
                    HStack(spacing: 9) {
                        avatar
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(spacing: 4) {
                                if channel.isProtected == true {
                                    Image(systemName: "lock.fill").font(.system(size: 9))
                                }
                                Text(channel.displayLabel)
                                    .font(.subheadline.weight(.semibold))
                                    .lineLimit(1)
                            }
                        }
                    }
                    .foregroundStyle(Color.primary)
                    .shadow(color: (topScheme == .light ? Color.white : Color.black).opacity(0.5), radius: 5, y: 1)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(channel.displayLabel), show timeline")
                .accessibilityHint("Zooms out to everything this channel has shown")

                followPill
                Spacer(minLength: 6)

                // One badge, and only when it is true: a green dot with the
                // audience beside it. On a past scene it simply is not there —
                // the avatar's ring and the segments already say "not live".
                if isLive && !session.sleeping {
                    liveBadge.transition(.opacity)
                }
            }
            .animation(.easeInOut(duration: 0.25), value: isLive)
        }
    }

    private var liveBadge: some View {
        let viewers = session.viewers ?? 0
        return HStack(spacing: 6) {
            Circle().fill(Color.appSuccess).frame(width: 7 * scale, height: 7 * scale)
            if viewers > 0 {
                Text("\(viewers)")
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
                    .contentTransition(.numericText())
            }
        }
        .foregroundStyle(Color.primary)
        .padding(.horizontal, (viewers > 0 ? 10 : 8) * scale)
        .padding(.vertical, 8 * scale)
        .glassCapsule(shape: Capsule())
        .animation(.easeInOut(duration: 0.2), value: viewers)
        .accessibilityElement()
        .accessibilityLabel(viewers > 0 ? "Live, \(viewers) watching" : "Live")
    }

    /// The channel's face: its deterministic generative art, so every channel
    /// has one without anyone uploading anything. A green ring while live.
    private var avatar: some View {
        ProceduralChannelArt(channelId: channelId)
            .frame(width: 36 * scale, height: 36 * scale)
            .clipShape(Circle())
            .overlay {
                Circle().strokeBorder(
                    isLive && !session.sleeping ? Color.appSuccess : Color.primary.opacity(0.35),
                    lineWidth: 2)
            }
            .animation(.easeInOut(duration: 0.25), value: isLive)
    }

    /// Story segments: one per moment, live first. Says "there is a past, and
    /// you are here in it" with no words at all.
    private var momentSegments: some View {
        let count = stops.count + 1
        let here = (currentIndex ?? -1) + 1
        // History pages in as you swipe, so it can run to hundreds: show a
        // window of segments that slides with you instead of slivers.
        let window = ChannelFeed.segmentWindow(count: count, here: here, size: 20)
        return HStack(spacing: 3) {
            ForEach(window, id: \.self) { index in
                Capsule()
                    .fill(Color.primary.opacity(index == here ? 0.95 : 0.3))
                    .frame(height: 2.5)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: here)
        .accessibilityElement()
        .accessibilityLabel(here == 0 ? "Live. \(stops.count) earlier scenes" : "Scene \(here) of \(stops.count) earlier")
    }

    private var followPill: some View {
        let following = app.follows.isFollowing(channelId)
        return Button {
            let now = app.follows.toggle(channelId)
            UIImpactFeedbackGenerator(style: now ? .medium : .light).impactOccurred()
        } label: {
            Text(following ? "Following" : "Follow")
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                // Filled when it is an invitation, glass once accepted — the
                // same visual grammar every video app uses.
                .foregroundStyle(following ? Color.primary : Color(uiColor: .systemBackground))
                .background {
                    if following { Color.clear } else { Capsule().fill(Color.primary) }
                }
                .modifier(GlassIf(active: following))
                .contentTransition(.opacity)
        }
        .buttonStyle(.plain)
        .animation(.easeInOut(duration: 0.2), value: following)
        .accessibilityLabel(following ? "Following \(channel.displayLabel). Unfollow" : "Follow \(channel.displayLabel)")
    }

    /// Bottom-left: the scene's name largest, then who made it and on what.
    ///
    /// Leaving is tied to the FINGER: by a quarter of the way into a swipe the
    /// text has dissolved (a fade and a slight lift),
    /// so the words never ride across the screen attached to the wrong picture.
    /// The content swaps while it is invisible. Arriving is a fast staggered
    /// rise — title, then artist, then the small print — replayed for each new
    /// moment and each new channel.
    private var caption: some View {
        let event = currentStop?.event ?? liveEvent
        return VStack(alignment: .leading, spacing: 8) {
            Text(sceneTitle)
                .font(.brand(26, relativeTo: .title2))
                .lineLimit(captionExpanded ? 4 : 2)
                .minimumScaleFactor(0.8)
                .captionEntrance(captionEntered, order: 0)

            credits(for: event)
                .captionEntrance(captionEntered, order: 1)

            // The prompt behind the change: the one thing here a picture of
            // the same scene could not tell you. One line until asked for.
            if let intent = event?.intent, !intent.isEmpty {
                Text(intent)
                    .font(captionExpanded ? .footnote : .caption)
                    .opacity(captionExpanded ? 0.95 : 0.8)
                    .lineLimit(captionExpanded ? 12 : 1)
                    .captionEntrance(captionEntered, order: 2)
            }

            if captionExpanded {
                sceneFacts(for: event)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
        }
        .padding(captionExpanded ? 16 * scale : 0)
        // Expanded, the card fills a phone's width; on an iPad it stops at a
        // panel's width rather than spanning a 13-inch screen.
        .frame(maxWidth: captionExpanded ? (scale > 1 ? 540 * scale : .infinity) : 280 * scale,
               alignment: .leading)
        .background {
            if captionExpanded {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(.ultraThinMaterial)
                    .transition(.opacity)
            }
        }
        .contentShape(Rectangle())
        .onTapGesture {
            withAnimation(.spring(duration: 0.35, bounce: 0.12)) { captionExpanded.toggle() }
        }
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(captionExpanded ? "Collapses the scene details" : "Shows the scene details")
        .foregroundStyle(Color.primary)
        .multilineTextAlignment(.leading)
        // Scenes are arbitrary art, so the text carries its own halo — in the
        // OPPOSITE tone to the text, or it just smudges it.
        .shadow(color: (footScheme == .light ? Color.white : Color.black).opacity(captionExpanded ? 0 : 0.6),
                radius: 6, y: 1)
        // The credit lands with the history: grow into it, don't jump.
        .animation(.easeInOut(duration: 0.25), value: liveEvent?.id)
        .modifier(CaptionPresence(swipe: swipe))
    }

    /// What the info sheet used to hold, now one tap on the caption: the rest
    /// of the credit, and the scene's vital statistics.
    @ViewBuilder
    private func sceneFacts(for event: ChannelEvent?) -> some View {
        let recorded = currentStop.flatMap { app.scenes.scene(channelId: channelId, sceneId: $0.sceneId) }
        let spec = recorded?.spec ?? (isLive ? live.spec : nil)
        // Resolved once and typed explicitly: left inline, this literal takes
        // the type checker past its time limit on CI's slower runners.
        let original: ChannelEvent? = event.flatMap { SceneCredit.original(for: $0, in: history) }
        let author: ChannelEvent? = original ?? event
        let airedBy: String? = original == nil ? nil : event?.actor
        let aired: String? = event.map { $0.date.formatted(date: .abbreviated, time: .shortened) }
        let layerCount: String? = spec.map { "\($0.layers.count)" }
        let seed: String? = recorded?.seed.map { String($0) }
        let candidates: [(String, String?)] = [
            ("model", author?.model),
            ("via", author?.harness),
            ("aired by", airedBy),
            ("aired", aired),
            ("layers", layerCount),
            ("seed", seed),
        ]
        let rows: [(String, String)] = candidates.compactMap { label, value in
            guard let value, !value.isEmpty else { return nil }
            return (label, value)
        }
        if !rows.isEmpty {
            VStack(spacing: 7) {
                Divider().opacity(0.4)
                ForEach(rows, id: \.0) { row in
                    HStack {
                        Text(row.0).opacity(0.65)
                        Spacer()
                        Text(row.1).fontWeight(.medium).lineLimit(1)
                    }
                    .font(.caption)
                }
            }
        }
    }

    /// Reset without animation, then animate in — so the stagger replays even
    /// when the text changed while the caption was already on screen.
    private func replayCaptionEntrance() {
        var instant = Transaction()
        instant.disablesAnimations = true
        withTransaction(instant) { captionEntered = false }
        DispatchQueue.main.async { captionEntered = true }
    }

    /// Changes when sync should look again: this page activating, or settling
    /// on another moment.
    private var syncKey: String { "\(isActive)|\(settledMoment ?? "live")" }

    private var sceneTitle: String {
        if let stop = currentStop {
            return app.scenes.scene(channelId: channelId, sceneId: stop.sceneId)?.label
                ?? stop.event.summary ?? "an earlier scene"
        }
        return PosterWords.title(scene: session.sceneLabel ?? channel.saverLabel, channel: channel.displayLabel)
    }

    /// The artist, then the small print.
    ///
    /// One credit, signed with a brush: whoever made this scene is its artist,
    /// whether that is a named agent or — when nobody signed it — the model
    /// itself. Everything else (model, harness, when) is one quiet line under
    /// it. Four chips of equal weight read as a settings panel, not a credit.
    @ViewBuilder
    private func credits(for event: ChannelEvent?) -> some View {
        // A relay (curator, scheduler) aired this but did not make it. When the
        // log still holds the original publish, the artist is whoever signed
        // that — and the relay drops to the small print as "aired by".
        let origin = event.flatMap { SceneCredit.original(for: $0, in: history) }
        let credited = origin ?? event
        let relay = origin == nil ? nil : event?.actor
        let actor = SteerLine.namedActor(credited?.actor ?? channel.lastSteer?.actor)
        let model = SteerLine.distinct(credited?.model ?? channel.lastSteer?.model, from: actor)
            .map(PosterWords.modelName)
        let harness = SteerLine.distinct(credited?.harness ?? channel.lastSteer?.harness, from: actor, model)
        let when: String? = {
            if let event { return SteerLine.ago(Int(event.at)) }
            return channel.lastEventAt.map { SteerLine.ago($0) }
        }()
        let artist = actor ?? model
        // The model sits BESIDE the artist, in the same row, rather than in
        // the small print where it was the first thing to be truncated. The
        // row was already there; it just had one chip in it.
        let modelChip = actor == nil ? nil : model
        // What is left is short enough to never truncate: who aired it, how,
        // and when. With a relay to name, the harness waits in the expansion.
        let small = [relay.map { "aired by \($0)" }, relay == nil ? harness.map { "via \($0)" } : nil,
                     when].compactMap { $0 }

        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                if let artist {
                    // A brush for a named artist; a chip for a model signing
                    // its own work.
                    creditChip(artist, icon: actor == nil ? "cpu" : "paintbrush.pointed.fill", strong: true)
                        .accessibilityLabel("Made by \(artist)")
                        .layoutPriority(1)
                }
                if let modelChip {
                    creditChip(modelChip, icon: "cpu", strong: false)
                        .accessibilityLabel("Model \(modelChip)")
                }
            }
            if !small.isEmpty {
                Text(small.joined(separator: " · "))
                    .font(.caption)
                    .opacity(0.78)
                    .lineLimit(1)
            }
            // What is on its way, while this page is showing what is on now.
            if isLive, live.timeCard != nil {
                TimelineView(.everyMinute) { context in
                    if let next = PosterWords.comingUp(live.timeCard, lastEventAt: nil, now: context.date) {
                        Text("\(next.when): \(next.what)")
                            .font(.caption)
                            .opacity(0.78)
                            .lineLimit(captionExpanded ? 2 : 1)
                    }
                }
            }
        }
    }

    private func creditChip(_ text: String, icon: String, strong: Bool) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon).font(.caption2.weight(.semibold))
            Text(text)
                .font(strong ? .subheadline.weight(.semibold) : .footnote.weight(.medium))
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .opacity(strong ? 1 : 0.9)
        .padding(.horizontal, strong ? 11 : 9)
        .padding(.vertical, 6)
        .glassPanel(shape: Capsule())
    }

    /// Right-hand rail, under the thumb.
    private var actionRail: some View {
        VStack(spacing: 12) {
            if let stop = currentStop {
                if canSteer {
                    railButton(recalling ? "hourglass" : "arrow.uturn.backward", label: "Bring back") {
                        bringBack(stop)
                    }
                    .disabled(recalling)
                }
            } else {
                railButton("slider.horizontal.3", label: "Compose") { showComposer = true }
                    .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
            if !app.pairedScreens.isEmpty {
                // Which screens, live or this scene, and Sync — not a blind
                // push of the live channel to everything.
                railButton(app.isSyncing ? "play.tv.fill" : "play.tv",
                           label: app.isSyncing ? "Synced to your screens" : "Send to your screens") {
                    showCast = true
                }
            }
            ShareLink(item: app.gallery.viewerURL(for: channelId)) {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: 17 * scale, weight: .medium))
                    .foregroundStyle(Color.primary)
                    .frame(width: 46 * scale, height: 46 * scale)
                    .glassCapsule(shape: Circle())
            }
            .accessibilityLabel("Share channel")
            moreMenu
        }
    }

    private static var launchReportChannel: String? =
        LaunchOptions.has("-report") ? LaunchOptions.value("-channel") : nil

    /// Report and Hide: rare, so behind one ⋯ rather than two rail buttons.
    private var moreMenu: some View {
        Menu {
            Button { showReport = true } label: {
                Label("Report channel…", systemImage: "flag")
            }
            Button(role: .destructive) { app.hideChannel(channelId) } label: {
                Label("Hide this channel", systemImage: "eye.slash")
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 17 * scale, weight: .medium))
                .foregroundStyle(Color.primary)
                .frame(width: 46 * scale, height: 46 * scale)
                .glassCapsule(shape: Circle())
        }
        .accessibilityLabel("More")
    }

    private func railButton(_ icon: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 17 * scale, weight: .medium))
                .foregroundStyle(Color.primary)
                .frame(width: 46 * scale, height: 46 * scale)
                .glassCapsule(shape: Circle())
        }
        .accessibilityLabel(label)
    }

    @ViewBuilder
    private var toastLayer: some View {
        if let toast {
            VStack {
                Spacer()
                Text(toast)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Color(white: 1))
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.black.opacity(0.7), in: Capsule())
                    .padding(.bottom, insets.bottom + 150)
            }
            .transition(.opacity)
            .allowsHitTesting(false)
        }
    }

    // MARK: Actions

    private func flash(_ message: String) {
        withAnimation { toast = message }
        Task {
            try? await Task.sleep(for: .seconds(2.2))
            withAnimation { if toast == message { toast = nil } }
        }
    }

    private func wake() {
        guard let token = app.token(for: channelId), !waking else { return }
        waking = true
        Task {
            defer { waking = false }
            do {
                try await app.mcp.wakeChannel(channelId: channelId, token: token)
                session.optimisticallyAwake()
            } catch where error.isMCPCancellation {
                // Said no to the server's question: nothing happened.
            } catch {
                flash("couldn't wake it — \(error.mcpDisplayText)")
            }
        }
    }

    private func bringBack(_ stop: ChannelFeed.Stop) {
        guard let token = app.token(for: channelId), !recalling else { return }
        recalling = true
        Task {
            defer { recalling = false }
            do {
                try await app.mcp.recallScene(channelId: channelId, token: token, sceneId: stop.sceneId)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                flash("it's on air again")
                withAnimation(.easeInOut(duration: 0.35)) { moment = Self.liveKey }
            } catch where error.isMCPCancellation {
            } catch {
                UINotificationFeedbackGenerator().notificationOccurred(.error)
                flash("couldn't bring that one back — \(error.mcpDisplayText)")
            }
        }
    }
}

/// One past scene. Its spec comes from the shared store — usually already
/// there, because the page before it prefetched it — so it slides in as a
/// picture, not as a blank. It only ANIMATES while it is the page on screen.
private struct HistoryMomentPage: View {
    /// One crossfade from placeholder to the real scene.
    static let revealSeconds = 0.3
    let channelId: String
    let stop: ChannelFeed.Stop
    let isShowing: Bool
    /// Held while the scene loads: the channel's own colour, never bare black.
    let holdingColor: String
    @Environment(AppState.self) private var app
    /// Granted a moment after the page settles, so flicking THROUGH a run of
    /// tanks never boots an engine per page.
    @State private var engineGranted = false
    @State private var webReady = false
    @State private var tank = TankLoadState()
    @State private var tankLoading = true
    /// Released and scattered: the 3D tank can take over.
    @State private var tankRevealed = false
    /// True once the web view is fully faded in over the placeholder.
    @State private var placeholderGone = false
    /// Booted AND filled: the moment the 3D tank is worth showing.
    private var tankIsIn: Bool { webReady && !tankLoading && tankRevealed }

    private var scene: RecordedScene? {
        app.scenes.scene(channelId: channelId, sceneId: stop.sceneId)
    }

    var body: some View {
        ZStack {
            Color(hex: scene?.spec?.background?.primaryColor ?? holdingColor).ignoresSafeArea()
            if let scene, scene.needsWebEngine {
                // Neighbours stay a cheap native still; only the page you are
                // ON gets the engine, and only once the swipe has settled.
                // Placeholder until the real engine has painted.
                // A tank's 2D stand-in is itself the loading scene: it swims,
                // and its fish circle until the 3D cast is in. Any other scene's native
                // frame may be the WRONG layout (that is why it is going to the
                // web), so it holds still rather than animating a version that
                // is about to be replaced.
                //
                // It stays UNDER the web view until the web view has finished
                // fading in. Removing it the moment the scene was ready showed
                // the bare background colour for a few frames between the two
                // — the "flash before it plays" (seen at 30fps, 2026-10-09).
                // It used to be dimmed to 0.55 too, which read as a grey slab.
                //
                // Only a tank gets a drawn placeholder (its 2D aquarium swims as
                // the loading scene). Any other scene is going to the web BECAUSE
                // native can't draw it, and its native still is often just black
                // (a sequence's opening, a timeline's base) — so it holds on the
                // scene's own background colour, which the real thing fades over.
                if scene.isTank && (!isShowing || !placeholderGone) {
                    RecordedSceneView(scene: scene, channelId: channelId, animating: isShowing)
                        .ignoresSafeArea()
                } else if !scene.isTank && (!isShowing || !placeholderGone),
                          let picture = WebScenePool.shared.snapshot(channelId: channelId, sceneId: stop.sceneId) {
                    // Seen already this visit: slide in as it last looked.
                    Image(uiImage: picture).resizable().scaledToFill().ignoresSafeArea()
                }
                if isShowing && engineGranted {
                    WebSceneView(
                        channelId: channelId,
                        baseURL: URL(string: Config.baseURL)!,
                        token: app.token(for: channelId),
                        sceneId: stop.sceneId,
                        // The page's first socket frame is the proof it booted;
                        // the stored scene mounts a beat after.
                        // Ready when the page reports the pinned scene has
                        // mounted and drawn. A guessed 0.8 s after the
                        // socket's first frame stays only as the fallback for
                        // a page that never reports (older site build).
                        onFrame: { _ in
                            guard !webReady else { return }
                            Task { @MainActor in
                                try? await Task.sleep(for: .seconds(0.8))
                                if !webReady { webReady = true; SwipeTiming.mark("webReady (fallback)") }
                            }
                        },
                        onAssets: { tank.report($0) },
                        onFish: { tank.reportFish($0, want: $1) },
                        onPinned: {
                            if !webReady { webReady = true; SwipeTiming.mark("webReady (pinned painted)") }
                        },
                        onReused: { webReady = true },
                        poolable: !scene.isTank,
                        onFailure: { engineGranted = false }
                    )
                    .ignoresSafeArea()
                    .opacity(tankIsIn ? 1 : 0)
                    .animation(.easeInOut(duration: Self.revealSeconds), value: tankIsIn)
                    .onChange(of: tankIsIn) { _, isIn in
                        guard isIn else { placeholderGone = false; return }
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(Self.revealSeconds + 0.1))
                            if tankIsIn { placeholderGone = true; SwipeTiming.mark("fully revealed") }
                        }
                    }
                }
            } else if let scene {
                RecordedSceneView(scene: scene, channelId: channelId, animating: isShowing)
                    .ignoresSafeArea()
                    .transition(.opacity)
            } else if app.scenes.didFail(channelId: channelId, sceneId: stop.sceneId) {
                VStack(spacing: 12) {
                    Image(systemName: "clock.badge.exclamationmark")
                        .font(.system(size: 30))
                        .foregroundStyle(Color.secondary)
                    Text("couldn't load this moment")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Color.primary)
                    Button("Try again") {
                        Task { await app.scenes.load(channelId: channelId, sceneId: stop.sceneId,
                                                     from: app.gallery, retry: true) }
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.primary)
                }
                .padding(24)
                .glassPanel(shape: RoundedRectangle(cornerRadius: 20))
            } else if isShowing {
                ProgressView().tint(.white.opacity(0.7))
            }
        }
        .animation(.easeInOut(duration: 0.3), value: scene != nil)
        .task(id: isShowing) {
            guard isShowing else {
                engineGranted = false
                webReady = false
                return
            }
            tank = TankLoadState()
            tankLoading = true
            tankRevealed = false
            placeholderGone = false
            // A page the pool already holds (visited a moment ago, or warmed
            // ahead of this swipe) costs nothing to show: no wait. Otherwise
            // wait long enough that flicking THROUGH pages boots nothing. A
            // tank needs no wait: it is only shown once the pager is at rest.
            let warm = scene.map { !$0.isTank } == true
                && WebScenePool.shared.has(channelId: channelId, sceneId: stop.sceneId)
            if !warm && scene?.isTank != true {
                try? await Task.sleep(for: .seconds(0.2))
                // Building one stalls the main thread: not under a glide.
                await ScrollActivity.shared.settled()
                if Task.isCancelled { return }
            }
            engineGranted = true
            SwipeTiming.mark("engine granted")
            // Only a tank waits for its models. Anything else is in the moment
            // its first frame is (see onFrame) — no download rule, no grace.
            guard scene?.isTank == true else {
                tankLoading = false
                tankRevealed = true
                return
            }
            await TankLoadState.watch(state: { tank }, settle: { tank.markSettled() }) { loading in
                tankLoading = loading
                SwipeTiming.mark("tank loading=\(loading)")
            }
            // A beat for the cast's first frame to draw before the fade.
            try? await Task.sleep(for: .seconds(0.15))
            if !Task.isCancelled { tankRevealed = true; SwipeTiming.mark("tank revealed") }
        }
        // The safety net under the prefetch: a page that somehow arrives
        // without its scene still asks for it.
        .task { await app.scenes.load(channelId: channelId, sceneId: stop.sceneId, from: app.gallery) }
    }
}

private extension View {
    /// Moments travel as cards: mid-swipe a page pulls back slightly and
    /// rounds its corners, so you see two frames of a timeline passing rather
    /// than one slab pushing another off the edge. At rest it is full-bleed.
    /// Also while `still`: a turn moves pages about, and is not a swipe.
    func momentCard(still: Bool) -> some View {
        scrollTransition(.interactive, axis: .horizontal) { content, phase in
            content
                .scaleEffect(still || phase.isIdentity ? 1 : 0.93)
                .opacity(still || phase.isIdentity ? 1 : 0.72)
        }
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
    }
}

extension SpecSubset.Background {
    /// Colour at the top of the background — under the status pill.
    var headColor: String? { stops?.first?.color ?? color ?? primaryColor }
    /// Colour at the bottom — under the caption. Differs for a gradient.
    var footColor: String? { stops?.last?.color ?? color ?? primaryColor }
}

/// How far between two pages a horizontal pager is: 0 at rest, 0.5 halfway.
///
/// iOS 18 can read a scroll view's offset directly. iOS 17 cannot do it
/// reliably from inside a lazy paging stack, so there the caption skips the
/// finger-tied dissolve and only plays its entrance — still correct, less lush.
/// Copies `moment` into `settled` once the scroll is idle. A change made while
/// nothing is scrolling (a tap, a reset) lands at once. Before iOS 18 there is
/// no scroll phase to read, so it simply follows `moment`.
private struct SettleReader: ViewModifier {
    let moment: String?
    @Binding var settled: String?
    @Binding var scrolling: Bool

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
                .onScrollPhaseChange { _, phase in
                    scrolling = phase != .idle
                    if phase == .idle, settled != moment { settled = moment }
                }
                .onChange(of: moment) { _, now in
                    if !scrolling { settled = now }
                }
        } else {
            content.onChange(of: moment) { _, now in settled = now }
        }
    }
}

/// 0 at rest, rising to 0.5 halfway between two moments.
@MainActor @Observable
private final class SwipeProgress {
    var value: CGFloat = 0
}

/// The caption's dissolve, tied to the finger rather than to a timer. Its own
/// modifier so a swipe re-evaluates this and nothing else.
private struct CaptionPresence: ViewModifier {
    let swipe: SwipeProgress

    func body(content: Content) -> some View {
        // 0 (gone) … 1 (fully present), from how far between pages we are.
        let presence = 1 - min(1, swipe.value / 0.24)
        content
            .opacity(presence)
            .offset(y: (1 - presence) * -10)
            .scaleEffect(0.97 + 0.03 * presence, anchor: .bottomLeading)
    }
}

/// Still connecting. Says nothing at first: a quick page showed a dot that
/// blinked out again on every flip.
private struct ConnectingDot: View {
    @State private var shown = false
    @State private var pulse = false

    var body: some View {
        Circle()
            .fill(Color.primary.opacity(0.18))
            .frame(width: 10, height: 10)
            .scaleEffect(pulse ? 1.6 : 0.8)
            .animation(.easeInOut(duration: 1).repeatForever(autoreverses: true), value: pulse)
            .opacity(shown ? 1 : 0)
            .task {
                try? await Task.sleep(for: .seconds(1.2))
                guard !Task.isCancelled else { return }
                pulse = true
                withAnimation(.easeIn(duration: 0.3)) { shown = true }
            }
    }
}

private struct SwipeProgressReader: ViewModifier {
    let progress: SwipeProgress

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollGeometryChange(for: CGFloat.self) { geo in
                let width = max(1, geo.containerSize.width)
                let pages = geo.contentOffset.x / width
                // Fine enough that a slow drag fades without steps; nothing
                // reported past the point where the caption has gone.
                return min(0.24, (abs(pages - pages.rounded()) * 200).rounded() / 200)
            } action: { _, now in
                progress.value = now
            }
        } else {
            content
        }
    }
}

/// Glass only when asked — `glassCapsule` can't sit behind an `if` inside a
/// modifier chain without changing the view's identity mid-animation.
private struct GlassIf: ViewModifier {
    let active: Bool
    func body(content: Content) -> some View {
        if active { content.glassCapsule(shape: Capsule()) } else { content }
    }
}

private extension View {
    /// One line of the caption rising into place. `order` staggers the lines
    /// by 55ms so the block reads top-down instead of popping in as a slab.
    func captionEntrance(_ entered: Bool, order: Int) -> some View {
        self
            .opacity(entered ? 1 : 0)
            .offset(y: entered ? 0 : 14)
            .animation(.spring(duration: 0.38, bounce: 0.18).delay(Double(order) * 0.055), value: entered)
    }
}

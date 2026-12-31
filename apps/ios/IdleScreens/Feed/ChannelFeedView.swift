import SwiftUI

/// The feed: flip vertically through channels, sideways through one channel's
/// past.
///
/// Two axes, one meaning each, everywhere this appears:
///
/// - **Vertical is which channel.** Up and down, one full page at a time — the
///   gesture a thumb already knows.
/// - **Horizontal is when.** The first page of every channel is live; each
///   swipe left goes one scene further back.
///
/// It is the Watch tab's root (every channel, latest update first) and also
/// what a card on the Channels tab opens (that shelf, starting on the card you
/// tapped) — so the gestures never change meaning between the two.
///
/// Built from nested paging `ScrollView`s. UIKit direction-locks nested scroll
/// views natively, which is what makes a diagonal drag resolve to one axis
/// instead of fighting — no gesture arbitration of our own.
struct ChannelFeedView: View {
    let channels: [PublicChannel]
    var showsBack: Bool = false
    /// Pull down on the first page. nil = this feed has nothing to refetch.
    var onRefresh: (() async -> Void)? = nil
    @State private var selection: String?
    /// Bumped after a refresh so the page on screen refetches its history too.
    @State private var refreshToken = 0
    /// A feed that is not on screen must hold nothing. `TabView` keeps every
    /// tab's view tree alive, so without this the Watch tab's page kept its web
    /// view and socket running behind the Channels tab — the viewer count read
    /// 2 for one phone, and a hidden scene burned CPU.
    @State private var isOnScreen = false
    /// One switch for the whole feed: hide the chrome on one channel and it
    /// stays hidden as you flip, and the status bar goes with it.
    @State private var chromeHidden = false
    /// A phone turned sideways (compact height): the player's full-screen
    /// mode. No tab bar, and the controls fade on their own like a video
    /// player's, back on a tap.
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    private var sideways: Bool { verticalSizeClass == .compact }
    @State private var autoHide: Task<Void, Never>?
    /// The order the pages are laid out in, by channel id. Held still while
    /// you watch: the caller's list is re-sorted "latest update first" on
    /// every gallery load (cold start swaps the disk cache for fresh data a
    /// second after mount; every return to foreground reloads), and a list
    /// that reorders under a paging scroll view leaves one channel ON SCREEN
    /// while another is SELECTED — the one on screen then never activates
    /// and sits there frozen. Re-sorted only on pull-to-refresh or reopening.
    @State private var order: [String] = []
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    /// Away long enough that the page should let go of its web view and
    /// socket. A glance at another app, the app switcher or Control Center is
    /// not that: the page used to be torn down on any of them, and coming
    /// back reloaded the scene from nothing.
    @State private var parked = false
    @State private var parkTask: Task<Void, Never>?
    /// How long a backgrounded page keeps its scene alive.
    static let backgroundGrace: Duration = .seconds(120)
    /// The page that fills the screen, measured from layout rather than taken
    /// from `scrollPosition`. nil while anything is moving: a swipe, a pull, a
    /// programmatic scroll. What `selection` is checked against once both
    /// have held still for `settleGrace`.
    @State private var settledPage: String?
    @State private var settleCheck: Task<Void, Never>?
    /// Longer than a programmatic page scroll takes to start moving, so a
    /// `select` on its way to its page is never mistaken for a mismatch.
    static let settleGrace: Duration = .milliseconds(500)
    /// The one page that runs: the page selected AND come to rest. `selection`
    /// names the next page as soon as a swipe crosses halfway, with both pages
    /// still in view; starting one and stopping the other there swapped the
    /// picture under the finger and stalled the glide.
    @State private var activePage: String?
    /// The size the pages were last anchored at. Different from the size being
    /// laid out = the phone is turning (or a window resizing): the scroll view
    /// keeps its offset in points, which in the new page height is some other
    /// page, or the seam between two. What it reports then is not a swipe.
    @State private var anchoredSize: CGSize?
    @State private var turn: Task<Void, Never>?
    /// The page to put back when this feed returns: the last one that filled
    /// the screen, or the selection if a swipe never landed.
    @State private var restoreId: String?
    @State private var restoreTask: Task<Void, Never>?
    /// Bumped when the pager must snap without animation (tab return,
    /// foreground, a seam after scrolling stopped).
    @State private var snapTick = 0
    @State private var lastSnapAt = Date.distantPast
    #if DEBUG
    /// Held across a `-scroll-feed` hop. Programmatic paging can end
    /// `onScrollPhaseChange` before the display link ticks twice.
    @State private var debugScrollId = UUID()
    #endif

    /// The caller's channels, in the held order, minus any this person hid —
    /// a shelf opened from the Channels tab holds its own copy of the list,
    /// so hiding has to be applied here and not only to `app.channels`.
    private var pages: [PublicChannel] { FeedOrder.arrange(app.hidden.visible(channels), by: order) }

    init(channels: [PublicChannel], start: String? = nil, showsBack: Bool = false,
         onRefresh: (() async -> Void)? = nil) {
        self.channels = channels
        self.showsBack = showsBack
        self.onRefresh = onRefresh
        _selection = State(initialValue: start ?? channels.first?.id)
        _activePage = State(initialValue: start ?? channels.first?.id)
    }

    var body: some View {
        // Read the insets BEFORE discarding them: the feed ignores the safe
        // area so scenes run edge to edge, which also strips the insets from
        // everything inside it. Each page's chrome pads by these instead.
        GeometryReader { proxy in
            let insets = proxy.safeAreaInsets
            // The whole window, whatever bars come and go; rounded, so only a
            // real change of size counts as one.
            let size = CGSize(width: (proxy.size.width + insets.leading + insets.trailing).rounded(),
                              height: (proxy.size.height + insets.top + insets.bottom).rounded())
            ScrollViewReader { reader in
            ScrollView(.vertical) {
                LazyVStack(spacing: 0) {
                    ForEach(pages) { channel in
                        FeedPage(channel: channel,
                                 // Exactly one page holds a web view and a socket.
                                 isActive: isOnScreen && !parked
                                     && channel.id == activePage,
                                 showsBack: showsBack,
                                 pageSize: size,
                                 refreshToken: refreshToken,
                                 chromeHidden: $chromeHidden)
                            .environment(\.viewerChromeInsets, insets)
                            .containerRelativeFrame([.horizontal, .vertical])
                            .heldThroughTurn(isTurning(to: size), axis: .vertical,
                                             isCurrent: channel.id == (activePage ?? selection))
                            .onGeometryChange(for: Bool.self) { proxy in
                                FeedSelection.fills(proxy.frame(in: .scrollView))
                            } action: { fills in
                                if fills { settledPage = channel.id }
                                else if settledPage == channel.id { settledPage = nil }
                            }
                            .id(channel.id)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            // The scroll view reports nil while a pull to refresh drags the
            // first page off its slot. That is not a new page: taken as one,
            // every pull deactivated the page you were on (closing its socket)
            // and started it again as the content sprang back.
            .scrollPosition(id: Binding(get: { selection },
                                        set: {
                                            guard !isTurning(to: size) else { return }
                                            selection = FeedSelection.reported($0, keeping: selection)
                                        }))
            .onChange(of: size, initial: true) { _, now in anchor(at: now, reader: reader) }
            .scrollIndicators(.hidden)
            .reportsScrolling()
            #if DEBUG
            // Headless stand-in for a thumb: `-scroll-feed` pages the feed so
            // `-scroll-meter` can print what each hop cost. simctl has no swipe.
            .task {
                guard LaunchOptions.has("-scroll-feed") else { return }
                for _ in 0..<40 {
                    if pages.count > 1 { break }
                    try? await Task.sleep(for: .milliseconds(250))
                }
                try? await Task.sleep(for: .seconds(5))
                let hops = LaunchOptions.value("-scroll-hops").flatMap(Int.init).flatMap { $0 > 0 ? $0 : nil } ?? 3
                for _ in 0..<hops {
                    ScrollActivity.shared.set(debugScrollId, moving: true)
                    debugStep(+1, reader: reader)
                    try? await Task.sleep(for: .milliseconds(1200))
                    ScrollActivity.shared.set(debugScrollId, moving: false)
                    await ScrollActivity.shared.settled(within: .seconds(3))
                    try? await Task.sleep(for: .seconds(2))
                }
                ScrollActivity.shared.set(debugScrollId, moving: false)
                ScrollMeter.shared.stop()
                print("[scroll-feed] done hops=\(hops)")
            }
            #endif
            // ↑ ↓ on an iPad keyboard flip channel (the page on screen has
            // focus and passes these up; it keeps ← → for its history).
            .onKeyPress(.downArrow) { step(+1, reader: reader); return .handled }
            .onKeyPress(.upArrow) { step(-1, reader: reader); return .handled }
            // Pulling down past the newest channel asks for newer ones — the
            // gesture every feed has taught. After it, you land on whatever is
            // now first, because that is what you pulled for.
            .refreshable {
                guard let onRefresh else { return }
                await onRefresh()
                // The re-sort waits for `onChange(of: refreshToken)`. This
                // closure still holds the `channels` it was built with — the
                // list from BEFORE the refresh — so sorting here landed one
                // refresh behind: the newest channel the pull had just fetched
                // was filed at the bottom, and only the next pull found it.
                refreshToken += 1
            }
            // Runs in the update that follows the refresh, when `channels` is
            // the list it fetched. The one moment a re-sort is wanted: it is
            // what you pulled for.
            .onChange(of: refreshToken) { _, _ in
                order = channels.map(\.id)
                select(pages.first?.id, reader: reader, animated: true)
            }
            .ignoresSafeArea()
            // Whatever changed the list, make the page on screen and the
            // selected page the same page again. `scrollPosition(id:)` alone
            // does not: an id set before its row is laid out is dropped.
            .onChange(of: order) { _, _ in resync(reader) }
            .onChange(of: selection) { _, id in
                SwipeTiming.start("channel \(id ?? "-")")
                updateActivePage()
                checkSettled()
            }
            .onChange(of: selection, initial: true) { _, id in prefetchScenes(around: id) }
            .onChange(of: settledPage) { _, page in
                if page != nil { restoreId = nil }
                updateActivePage()
                checkSettled()
            }
            // A pending check holds the page list from the view it was started
            // in. A refresh, reorder or hide that drops a page must restart it,
            // or it could select a page that is no longer in the feed.
            .onChange(of: pages.map(\.id)) { _, _ in
                updateActivePage()
                checkSettled()
            }
            // Hid the channel on screen: move on to the next one (else the
            // one before), or leave a shelf that has nothing left to show.
            .onChange(of: app.hidden.ids) { _, hidden in
                guard let here = selection, hidden.contains(here) else { return }
                guard let next = FeedOrder.successor(of: here, in: order, among: pages.map(\.id)) else {
                    if showsBack { dismiss() }
                    return
                }
                select(next, reader: reader, animated: true)
            }
            // On the ids, not the rows: a channel's scene lands in its row
            // after the page is built (the listing is slim), and re-scrolling
            // to the selection for that would yank a swipe in progress.
            .onChange(of: channels.map(\.id)) { _, refreshed in
                if order.isEmpty { order = refreshed }
                let visible = pages.map(\.id)
                if selection == nil || !visible.contains(where: { $0 == selection }) {
                    // The watched channel left, or is hidden. Land on the next
                    // visible page, not the first one and not a hidden id —
                    // and do it here, because this can run before `onAppear`.
                    selection = FeedSelection.afterListChange(selection: selection, among: visible,
                                                              order: order)
                }
                resync(reader)
            }
            .onAppear {
                // Hold the order while watching. Re-sorting on every tab
                // return left the pager between two channels.
                if order.isEmpty { order = channels.map(\.id) }
                let target = FeedSelection.restore(saved: restoreId, selected: selection,
                                                   among: pages.map(\.id), order: order)
                selection = target
                restore(reader)
            }
            .onChange(of: snapTick) { _, _ in
                // A feed kept alive behind another tab must not snap, or it
                // clears the page saved for the return.
                guard isOnScreen else { return }
                restore(reader)
            }
            }
        }
        // Behind the pages, so it is only ever seen while the first page is
        // pulled down — the one moment it means something.
        .background(alignment: .top) {
            ZStack(alignment: .top) {
                Color.black.ignoresSafeArea()
                if onRefresh != nil {
                    Label("Newest channels", systemImage: "arrow.clockwise")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.7))
                        .padding(.top, 64)
                }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                parkTask?.cancel()
                parkTask = nil
                parked = false
                snapTick += 1
            case .background:
                // Warm neighbours go now; the page on screen stays, so a quick
                // return is the scene still playing (WebKit suspends it while
                // we are away). Gone long enough, it is let go — its picture
                // is kept, so even then it comes back as itself.
                WebScenePool.shared.drain(keepSnapshots: true)
                WebScenePool.shared.persistLaunchStills { id in
                    channels.first { $0.id == id }?.lastEventAt
                }
                parkTask?.cancel()
                parkTask = Task { @MainActor in
                    try? await Task.sleep(for: Self.backgroundGrace)
                    if !Task.isCancelled { parked = true }
                }
            default:
                break
            }
        }
        .statusBarHidden(chromeHidden || sideways)
        // Tap-to-hide is "just the scene": the tab bar goes with the rest of
        // the chrome, on the same animation (the tap wraps it in withAnimation).
        .toolbar(chromeHidden || sideways ? .hidden : .visible, for: .tabBar)
        // Artwork, not chrome: dark in either appearance (the window goes
        // dark with it — see ContentView.scheme).
        .environment(\.colorScheme, .dark)
        // Turning sideways shows the controls for a moment, then gets out of
        // the way; any time they come back while sideways, they fade again.
        .onChange(of: sideways) { _, now in
            if now { withAnimation(.easeInOut(duration: 0.25)) { chromeHidden = false } }
            scheduleAutoHide()
        }
        .onChange(of: chromeHidden) { _, _ in scheduleAutoHide() }
        .navigationBarBackButtonHidden()
        .toolbar(.hidden, for: .navigationBar)
        .onAppear {
            isOnScreen = true
            // One full-screen canvas deserves the device; gallery tiles alive
            // on another tab have no business animating behind it. This also
            // disables the idle timer for as long as any feed is fullscreen
            // (see `PreviewBudget.enterFullscreen`), refcounted the same way
            // so an interleaved transition can't wake the device mid-viewing.
            PreviewBudget.shared.enterFullscreen()
            OrientationPolicy.feedAppeared()
        }
        .onDisappear {
            isOnScreen = false
            WebScenePool.shared.drain()
            PreviewBudget.shared.exitFullscreen()
            OrientationPolicy.feedDisappeared()
            autoHide?.cancel()
            settleCheck?.cancel()
            restoreTask?.cancel()
            restoreId = FeedSelection.restore(saved: settledPage, selected: selection,
                                              among: pages.map(\.id), order: order)
            // `anchoredSize` stays, and a turn under way finishes: on the way
            // back the size may be the same, and nothing would set it again.
        }
    }

    private func step(_ delta: Int, reader: ScrollViewProxy) {
        guard let here = pages.firstIndex(where: { $0.id == selection }),
              pages.indices.contains(here + delta) else { return }
        select(pages[here + delta].id, reader: reader, animated: true)
    }

    #if DEBUG
    /// A slower page turn than a thumb's flick, so `-scroll-meter` has enough
    /// frames to count. Production paging stays on `step`.
    private func debugStep(_ delta: Int, reader: ScrollViewProxy) {
        guard let here = pages.firstIndex(where: { $0.id == selection }),
              pages.indices.contains(here + delta) else { return }
        let id = pages[here + delta].id
        withAnimation(.linear(duration: 0.9)) { selection = id }
        resync(reader)
    }
    #endif

    /// Sideways with the controls showing: fade them in 4 s. Anything else
    /// cancels a pending fade.
    private func scheduleAutoHide() {
        autoHide?.cancel()
        guard sideways, !chromeHidden else { return }
        autoHide = Task { @MainActor in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled, sideways else { return }
            withAnimation(.easeInOut(duration: 0.4)) { chromeHidden = true }
        }
    }

    private func select(_ id: String?, reader: ScrollViewProxy, animated: Bool) {
        guard let id else { return }
        if animated { withAnimation { selection = id } } else { selection = id }
        resync(reader)
    }

    private func isTurning(to size: CGSize) -> Bool {
        FeedSelection.isTurning(anchored: anchoredSize, to: size)
    }

    /// Keep the page you were watching on screen through a turn. Once as the
    /// new size is laid out, so the turn animates one page and not two halves,
    /// and again when it is over, for a lazy stack that had not placed the
    /// page yet. Only then do reported positions count again. Until then no
    /// size is the anchored one, so turning straight back starts over instead
    /// of leaving the first turn to finish on a size that is gone.
    private func anchor(at size: CGSize, reader: ScrollViewProxy) {
        turn?.cancel()
        turn = nil
        guard isTurning(to: size), let page = activePage ?? selection else { anchoredSize = size; return }
        anchoredSize = FeedSelection.midTurn
        selection = page
        reader.scrollTo(page, anchor: .top)
        turn = Task { @MainActor in
            for pause in [16, 120, 300] {
                try? await Task.sleep(for: .milliseconds(pause))
                guard !Task.isCancelled else { return }
                reader.scrollTo(page, anchor: .top)
            }
            anchoredSize = size
            turn = nil
            checkSettled()
        }
    }

    private func updateActivePage() {
        activePage = FeedSelection.active(activePage, selected: selection, settled: settledPage,
                                          among: pages.map(\.id))
    }

    /// The scenes of the pages a swipe reaches next, before it reaches them:
    /// a page waits for its scene before it builds its web view
    /// (`FeedPage.sceneKnown`), so one fetched ahead never waits.
    private func prefetchScenes(around id: String?) {
        let pages = self.pages
        guard let id, let here = pages.firstIndex(where: { $0.id == id }) else { return }
        // Least wanted first: the most recently wanted is fetched first.
        for i in [here + 2, here - 1, here + 1, here] where pages.indices.contains(i) {
            app.wantDetail(app.current(pages[i]))
        }
    }

    /// Scroll the selected page into place after layout has caught up.
    private func resync(_ reader: ScrollViewProxy) {
        // Read the selection when the scroll runs, not when it was asked for:
        // a refresh moves it in between, and a scroll queued with the old id
        // ran after the new selection, aiming the screen at a page that was
        // no longer selected.
        DispatchQueue.main.async {
            guard let id = selection else { return }
            reader.scrollTo(id, anchor: .top)
        }
    }

    /// Returning to the tab, rotating, or coming back from the background:
    /// land on a whole page. One `scrollTo` is dropped if the lazy row is
    /// not laid out yet, so this retries the way a turn does.
    private func restore(_ reader: ScrollViewProxy) {
        restoreTask?.cancel()
        restoreTask = Task { @MainActor in
            for pause in [0, 16, 120, 300] {
                if pause > 0 { try? await Task.sleep(for: .milliseconds(pause)) }
                guard !Task.isCancelled else { return }
                guard let id = selection else { return }
                reader.scrollTo(id, anchor: .top)
            }
            checkSettled()
        }
    }

    /// The safety net under every path above. Once the scroll has held still
    /// on a page for `settleGrace`, that page is the one you are watching: if
    /// the selection names another, the selection is wrong, and the page on
    /// screen sat black — chrome but no scene, its web view never started —
    /// until you swiped away and back. A reorder under a paging scroll view
    /// can leave them apart in ways no single call site sees.
    private func checkSettled() {
        settleCheck?.cancel()
        settleCheck = Task { @MainActor in
            try? await Task.sleep(for: Self.settleGrace)
            guard !Task.isCancelled, isOnScreen else { return }
            // Still under a finger: the end of the swipe asks again.
            await ScrollActivity.shared.settled(within: .seconds(30))
            guard !Task.isCancelled, isOnScreen, turn == nil else { return }
            // Settled somewhere layout never confirmed: run what is selected
            // rather than nothing.
            if settledPage == nil, let selection { activePage = selection }
            if let onScreen = FeedSelection.correction(selected: selection, settled: settledPage,
                                                       among: pages.map(\.id)) {
                SwipeTiming.mark("on screen \(onScreen) but selected \(selection ?? "-"): selecting it")
                selection = onScreen
                return
            }
            // Idle, and no page fills the screen: snap to the page this
            // feed is on now, never to a channel left on an earlier visit.
            if settledPage == nil,
               Date().timeIntervalSince(lastSnapAt) > 1.2,
               let snap = FeedSelection.restore(saved: nil, selected: selection,
                                                among: pages.map(\.id), order: order) {
                lastSnapAt = Date()
                selection = snap
                snapTick += 1
            }
        }
    }
}

/// Which page the feed treats as the one you are watching.
enum FeedSelection {
    /// The size a page is anchored to while it turns: no size is this one.
    static let midTurn = CGSize(width: -1, height: -1)

    /// Whether positions reported at `size` are of a layout still turning.
    static func isTurning(anchored: CGSize?, to size: CGSize) -> Bool {
        anchored.map { $0 != size } ?? false
    }

    /// What a position the scroll view reports means. nil is the content
    /// sitting between pages (a pull to refresh drags the first page down off
    /// its slot), not a new page: keep the one you are on.
    static func reported(_ id: String?, keeping current: String?) -> String? {
        id ?? current
    }

    /// The page with this frame (in the scroll view's space) fills the
    /// viewport: the scroll is at rest on it.
    static func fills(_ frame: CGRect) -> Bool {
        frame.height > 1 && abs(frame.minY) < 1
    }

    /// The page that runs. It changes only once the selected page has come to
    /// rest filling the screen; until then the one being left keeps running,
    /// unless it is no longer in the feed.
    static func active(_ current: String?, selected: String?, settled: String?,
                       among pages: [String]) -> String? {
        if let settled, settled == selected, pages.contains(settled) { return settled }
        if let current, pages.contains(current) { return current }
        return selected
    }

    /// The page to select instead, when the page filling the screen is not the
    /// selected one; nil when there is nothing to fix. Nothing is settled
    /// mid-scroll, and a page that has left the feed is never chosen.
    static func correction(selected: String?, settled: String?, among pages: [String]) -> String? {
        guard let settled, settled != selected, pages.contains(settled) else { return nil }
        return settled
    }

    /// The page to land on: the one last watched if it is still in the feed,
    /// else the selection if that is still there, else the first page.
    static func restore(saved: String?, selected: String?, among pages: [String],
                        order: [String] = []) -> String? {
        if let saved, pages.contains(saved) { return saved }
        if let selected, pages.contains(selected) { return selected }
        if let saved { return FeedOrder.successor(of: saved, in: order.isEmpty ? pages : order, among: pages) }
        return pages.first
    }

    /// The selection after the feed's channels change. A channel that left
    /// is replaced by the next one in the held order, else the one before.
    static func afterListChange(selection: String?, among pages: [String], order: [String]) -> String? {
        if let selection, pages.contains(selection) { return selection }
        if let selection {
            return FeedOrder.successor(of: selection, in: order.isEmpty ? pages : order, among: pages)
        }
        return pages.first
    }
}

/// The feed's page order, held still while the caller's list is re-sorted.
enum FeedOrder {
    /// `channels` in the order of `ids`. Channels the order does not know yet
    /// go at the end (never above what you are watching); ids that have gone
    /// are dropped. An empty order means "take the list as it comes".
    static func arrange(_ channels: [PublicChannel], by ids: [String]) -> [PublicChannel] {
        guard !ids.isEmpty else { return channels }
        let byId = Dictionary(channels.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let known = Set(ids)
        return ids.compactMap { byId[$0] } + channels.filter { !known.contains($0.id) }
    }

    /// Where to land when `id` leaves the feed: the next remaining page after
    /// it in `order`, else the nearest one before it, else nil.
    static func successor(of id: String, in order: [String], among remaining: [String]) -> String? {
        let left = Set(remaining)
        guard let at = order.firstIndex(of: id) else { return remaining.first }
        return order[(at + 1)...].first(where: left.contains)
            ?? order[..<at].last(where: left.contains)
    }
}

extension View {
    /// One page of a pager while the phone turns. The pager's offset and its
    /// pages' places move to the new size separately, and the neighbours slid
    /// through the picture between the two. So for the turn the current page is
    /// pinned to the viewport, wherever the offset is, and no other is drawn.
    func heldThroughTurn(_ turning: Bool, axis: Axis, isCurrent: Bool) -> some View {
        visualEffect { content, proxy in
            let frame = proxy.frame(in: .scrollView)
            let held = turning && isCurrent
            return content.offset(x: held && axis == .horizontal ? -frame.minX : 0,
                                  y: held && axis == .vertical ? -frame.minY : 0)
        }
        // At once: the turn's own animation would fade the neighbours out
        // while they cross.
        .animation(nil) { $0.opacity(turning && !isCurrent ? 0 : 1) }
    }
}

/// The safe area a page's chrome should respect when the feed has thrown the
/// real one away to run edge to edge.
private struct ViewerChromeInsetsKey: EnvironmentKey {
    static let defaultValue = EdgeInsets()
}

extension EnvironmentValues {
    var viewerChromeInsets: EdgeInsets {
        get { self[ViewerChromeInsetsKey.self] }
        set { self[ViewerChromeInsetsKey.self] = newValue }
    }
}

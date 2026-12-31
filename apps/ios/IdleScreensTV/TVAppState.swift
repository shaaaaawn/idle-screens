import Foundation
import Observation
import QuartzCore
import SwiftUI
import TVServices

/// Root state for the tvOS viewer: gallery, channel selection, WS lifecycle,
/// capability tier, and the latest scene data.
@MainActor @Observable
final class TVAppState {
    let gallery: GalleryClient
    let mcp: MCPClient
    let ws: ChannelWSClient
    let pair: PairClient
    let watchdog = FrameWatchdog()

    // MARK: Device identity / pairing

    static let deviceIdKey = "tv.device_id"
    static let lastChannelKey = "tv.last_channel"

    /// Stable identity for this TV, minted once and persisted. A paired
    /// phone addresses switch pushes to this id.
    let deviceId: String

    var pairCode: PairCode?
    var isRequestingPairCode = false
    var pairError: String?
    /// Wall-clock of the most recent switch push from a paired phone.
    var phonePushAt: Date?

    // MARK: Gallery

    var channels: [PublicChannel] = []
    /// The scenes the slim listing leaves out, fetched per channel as posters
    /// show (`wantDetail`) and merged into `channels` as they land.
    @ObservationIgnored let details: ChannelDetails
    /// Channels this viewer hid (Report → Hide), filtered out of `channels`
    /// at every load. Injected so tests never touch the real list.
    let hidden: HiddenChannels
    var categories: [ChannelCategory] = []
    var isLoadingGallery = false
    var galleryError: String?

    // MARK: Channel / scene

    var selectedChannelId: String?
    /// Why the channel on screen shows nothing: it is private and this TV
    /// holds no key for it, or its key was refused. nil otherwise.
    var privateGate: PrivateGate?
    enum PrivateGate: Equatable { case needsKey, refused }
    /// The keys this TV holds, one per channel (`channel.token.<id>`). tvOS
    /// does not sync the Keychain, so nothing arrives here from the phone's
    /// iCloud Keychain: a key has to be handed to this TV.
    let keys: CredentialStore
    /// Which surface opened the current channel. Two tabs can each push the
    /// fullscreen player, so the binding has to name one — without this both
    /// stacks present the same destination and backing out lands you on a
    /// screen you never chose.
    var presentingSurface: ChannelSurface = .grid

    enum ChannelSurface { case grid, search }
    var sleeping = false
    /// The channel id names nothing on the server (a typo, a deleted
    /// channel). The socket can't say so — its snapshot of a never-written id
    /// looks like an empty sleeping channel — so `/state` is asked.
    var channelMissing = false
    var viewers: Int?
    var overlayText: String?
    var currentSpecJSON: JSONValue?
    /// Last breadcrumb sample. Morphs assign `compiledScene` every frame;
    /// the channel and entity count rarely change, so the scan waits.
    private var breadcrumbChannel: String?
    private var breadcrumbAt: TimeInterval = 0
    var compiledScene: [CompiledLayer] = [] {
        didSet {
            let now = CACurrentMediaTime()
            let channelChanged = selectedChannelId != breadcrumbChannel
            // A crash report only needs the channel and a recent load.
            // Scanning every entity on every morph frame does not.
            guard channelChanged || now - breadcrumbAt >= 1 else { return }
            breadcrumbChannel = selectedChannelId
            breadcrumbAt = now
            CrashReporter.shared.noteRendering(
                channelId: selectedChannelId,
                entityCount: compiledScene.reduce(0) { $0 + $1.entities.count })
        }
    }
    var specBackground: SpecSubset.Background?
    /// 0…1 frame persistence declared by the scene (motion smear).
    var specGhosting: Double = 0
    /// The on-screen scene's render seed (a `field` background and the
    /// `finish` grain hash it) and its print finish — a sequence's own
    /// finish wins over its segment's (FORMAT.md `finish`).
    var specSeed: Int = 0
    var specFinish: SpecSubset.Finish?
    /// True when the channel runs a non-schema spec (e.g. classic saver
    /// `{"id":"warp"}`) — no native render possible, route to the thumb stream.
    var isClassicSpec = false
    /// Saver id of a classic (non-schema) spec — e.g. "warp". Drives the
    /// native classic renderer when the saver has a port.
    var classicSaverId: String?
    /// Steered params from the channel scene's control track (classic scenes
    /// only) — the native aquarium interprets `environment` and `fishMix`.
    var classicParams: [String: String] = [:]
    /// Seed for the native classic renderer (channel epoch when present).
    var classicSeed = 0

    /// Minimal probe for classic saver documents: `{"id": "warp"}`.
    private struct ClassicIdProbe: Decodable {
        let id: String?
    }

    // MARK: Capability tier

    static let tierOverrideKey = "tv.tier_override"

    let machine: String
    let detectedTier: CapabilityTier
    /// How hard this box may be pushed at whatever tier it renders on.
    let renderClass: RenderClass

    /// The gallery on a box that rasterises on its CPU (the sprite tier, or a
    /// pre-4K Apple TV): thinner posters, no second canvas behind each one,
    /// and a flat tint instead of a 90 pt blurred backdrop — remote swipes on
    /// the home screen lagged there.
    var lightweightGallery: Bool { effectiveTier != .t3 || renderClass == .legacy }
    /// Set by ThumbStreamView after repeated thumb failures — forces the t0 floor.
    var thumbFailed = false
    private(set) var watchdogDowngraded = false
    /// Learned per-channel caps ("this scene proved too heavy at tier X on
    /// this box") — persisted, applied on every future open of that channel.
    let tierCaps = TierCapStore()
    /// Pre-render complexity cap for the CURRENT scene (transient); set from
    /// SceneComplexity when a schema compiles obviously heavy.
    private(set) var complexityCap: CapabilityTier?


    var tierOverride: CapabilityTier? {
        didSet {
            UserDefaults.standard.set(tierOverride?.rawValue, forKey: Self.tierOverrideKey)
        }
    }

    var effectiveTier: CapabilityTier {
        if thumbFailed { return .t0 }
        var tier = tierOverride ?? detectedTier
        if watchdogDowngraded { tier = tier.downgraded() }
        // Adaptive downscaling for this schema: upfront complexity guess,
        // then anything the watchdog taught us about this channel before.
        if let cap = complexityCap { tier = CapabilityTier.lower(of: tier, cap) }
        if let id = selectedChannelId, let learned = tierCaps.cap(for: id) {
            tier = CapabilityTier.lower(of: tier, learned)
        }
        return tier
    }

    /// Compile ceiling for a fullscreen scene on this box.
    var sceneBudget: (layers: Int, entities: Int) {
        (layers: SpecSubset.Budget.fullscreen.layers,
         entities: renderClass.fullscreenEntityBudget)
    }

    /// Raw hardware capability, ignoring the per-channel adaptive ladder.
    /// The classic-saver ports gate on THIS: thumbFailed / learned caps are
    /// thumb-stream and schema-scene verdicts, and a broken server thumb
    /// must not veto a fully local renderer.
    var hardwareTier: CapabilityTier {
        tierOverride ?? detectedTier
    }

    /// Tier to draw a ported classic saver at, or nil when this box should
    /// stay on the thumb stream. Unlike the schema renderer, these savers
    /// only stroke lines, so the pre-4K boxes (t2) get a thinner field at
    /// 30fps rather than nothing. A watchdog downgrade drops them out.
    var classicRenderTier: CapabilityTier? {
        guard !watchdogDowngraded else { return nil }
        let tier = hardwareTier
        return tier == .t3 || tier == .t2 ? tier : nil
    }

    // MARK: Lifecycle

    private var baseURL: URL
    private var wsTask: Task<Void, Never>?

    init(gallery: GalleryClient, mcp: MCPClient, ws: ChannelWSClient, pair: PairClient, baseURL: URL,
         hidden: HiddenChannels = HiddenChannels(storage: .inMemory),
         keys: CredentialStore = CredentialStore()) {
        self.hidden = hidden
        self.keys = keys
        self.gallery = gallery
        self.details = ChannelDetails(gallery: gallery)
        self.mcp = mcp
        self.ws = ws
        self.pair = pair
        self.baseURL = baseURL
        self.machine = CapabilityDetector.machine
        self.detectedTier = CapabilityDetector.tier(forMachine: machine)
        self.renderClass = CapabilityDetector.renderClass(forMachine: machine)
        // An older build let Settings pin Light or Minimal, which turned the
        // player into stills or a text map; those are now fallbacks only, so
        // a saved one reads as Automatic.
        self.tierOverride = UserDefaults.standard
            .string(forKey: Self.tierOverrideKey)
            .flatMap(CapabilityTier.init(rawValue:))
            .flatMap { $0 == .t3 || $0 == .t2 ? $0 : nil }
        if let existing = UserDefaults.standard.string(forKey: Self.deviceIdKey) {
            self.deviceId = existing
        } else {
            let minted = UUID().uuidString
            UserDefaults.standard.set(minted, forKey: Self.deviceIdKey)
            self.deviceId = minted
        }
        details.onArrive = { [weak self] batch in self?.mergeDetails(batch) }
    }

    convenience init() {
        let baseURL = URL(string: TVConfig.baseURL)!
        let transport = URLSessionTransport()
        let keys = CredentialStore()
        self.init(
            // A private channel's reads (history, scenes) need its key.
            gallery: GalleryClient(baseURL: baseURL, transport: transport,
                                   key: { keys.token(for: $0) }),
            mcp: MCPClient(baseURL: baseURL, transport: transport, confirmer: MCPConfirmPrompt.confirmer),
            ws: ChannelWSClient(),
            pair: PairClient(baseURL: baseURL, transport: transport),
            baseURL: baseURL,
            // The Top Shelf leaves out what is hidden here.
            hidden: HiddenChannels(storage: .userDefaults.mirrored { ids in
                if HiddenShelf.publish(ids) { TVTopShelfContentProvider.topShelfContentDidChange() }
            }),
            keys: keys
        )
    }

    /// Words a voice search asked for; Search takes them and clears this.
    var pendingSearch: String?

    /// Open Search with `term` typed in, leaving any channel that is up.
    func requestSearch(_ term: String) {
        if selectedChannelId != nil { exitChannel() }
        pendingSearch = term
    }

    /// When the listing last came back from the network.
    private(set) var galleryLoadedAt: Date?
    private var galleryRefreshTask: Task<Void, Never>?
    private var savedSceneTask: Task<Void, Never>?

    /// Keep the wall current while the app stays open: a TV left on the grid
    /// for days used to show the list it launched with. Refreshes every
    /// `minutes` while no channel is fullscreen.
    func startGalleryRefresh(every minutes: Double = 15) {
        galleryRefreshTask?.cancel()
        galleryRefreshTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(minutes * 60))
                guard !Task.isCancelled, let self else { return }
                if self.selectedChannelId == nil { await self.loadGallery() }
            }
        }
    }

    /// Back on the grid: refresh unless the list is under a minute old.
    func refreshGalleryIfStale(olderThan seconds: TimeInterval = 60) {
        if let at = galleryLoadedAt, Date().timeIntervalSince(at) < seconds { return }
        Task { await self.loadGallery() }
    }

    func loadGallery() async {
        isLoadingGallery = true
        defer { isLoadingGallery = false }
        // Cache-first: paint the last known channel list instantly (with the
        // scenes fetched before, it is renderable offline), then let the
        // network refresh replace it. A cold boot shows real content in one
        // frame.
        if channels.isEmpty, let cached = await gallery.cachedChannels() {
            let visible = hidden.visible(cached)
            // The first launch after the update reads the full list an
            // earlier build cached, scenes inline: keep them.
            details.absorb(visible)
            channels = details.apply(to: visible)
        }
        if categories.isEmpty, let cached = await gallery.cachedCategories() {
            categories = cached
        }
        do {
            channels = details.apply(to: hidden.visible(try await gallery.fetchChannels()))
            details.refresh(channels)
            galleryError = nil
            galleryLoadedAt = Date()
        } catch {
            // Keep showing cached content on refresh failure; only surface
            // the error when there is nothing to show at all.
            if channels.isEmpty { galleryError = error.mcpDisplayText }
        }
        // Shelves are enrichment: a failure here just means the grid falls
        // back to id-derived shelf titles, never an error state.
        if let fetched = try? await gallery.fetchCategories() {
            categories = fetched
        }
    }

    // MARK: Scene lifecycle

    /// Foreground/background edges from the app. Background: drop the socket
    /// cleanly (suspended apps shouldn't hold one). Foreground: refresh the
    /// gallery (viewer counts go stale) and re-open the right socket.
    func scenePhaseChanged(active: Bool) {
        if active {
            // Cold boot is handled by the launch .task paths; only act when
            // resuming from a real background (socket was torn down below).
            guard wsTask == nil else { return }
            if let current = selectedChannelId {
                openSocket(channelId: current, watching: true)
            } else {
                openSocket(channelId: lastChannelId, watching: false)
                Task { await self.loadGallery() }
            }
        } else {
            wsTask?.cancel()
            wsTask = nil
        }
    }

    // MARK: WS lifecycle

    func selectChannel(_ channelId: String, from surface: ChannelSurface = .grid) {
        // Surfing dissolves channel into channel (0.45 s, the selectedChannelId
        // animation): keep the one you're leaving drawing under the next.
        if selectedChannelId != nil, selectedChannelId != channelId {
            beginCrossfade(seconds: renderClass == .legacy ? 0.3 : 0.45)
        } else {
            // Opened from the grid: nothing to dissolve from, and a copy left
            // over from the last visit must not draw over this channel.
            endCrossfade()
        }
        rendererMountedAt = Date()
        bedMountedAt = rendererMountedAt
        presentingSurface = surface
        selectedChannelId = channelId
        privateGate = nil
        channelMissing = false
        sleeping = false
        sleepBeganAt = nil
        channelPause = ChannelPause()
        viewers = nil
        overlayText = nil
        currentSpecJSON = nil
        compiledScene = []
        specBackground = nil
        specGhosting = 0
        specFinish = nil
        isClassicSpec = false
        classicSaverId = nil
        thumbFailed = false
        watchdogDowngraded = false
        complexityCap = nil
        stopSequence()
        stopKeyframes()
        resetTimeline()
        scheduleRotation()
        UserDefaults.standard.set(channelId, forKey: Self.lastChannelKey)
        // Instant first frame: render the scene the row already carries, else
        // the one saved on disk, instead of holding a spinner through the WS
        // handshake. A resume or a deep link can come before the row (or its
        // scene) has loaded, and offline the disk copy is all there is. The WS
        // snapshot replaces it on arrival (and classic channels have no
        // decodable spec, so they keep the spinner until the snapshot routes
        // them to the thumb stream).
        let row = channels.first(where: { $0.id == channelId })
        savedSceneTask?.cancel()
        if row?.access != "private" {
            if let spec = row?.spec {
                showSaved(spec)
            } else if row?.detailLoaded != true {
                // A row whose scene is known and has none (a classic saver, an
                // empty channel) must not show the one it had before.
                showSavedFromDisk(channelId)
            }
        }
        openSocket(channelId: channelId, watching: true)
        // The channels Up and Down land on next, so their first frame is
        // instant too: the listing is slim, and a scene is fetched per channel.
        for step in [-1, 1] {
            if let id = Self.surfTarget(from: channelId, step: step, in: channels),
               let row = channels.first(where: { $0.id == id }) {
                details.want(row)
            }
        }
    }

    private func showSaved(_ spec: SpecSubset) {
        compiledScene = spec.compile(seed: spec.seed ?? 42, budget: sceneBudget)
        setGround(spec, seed: spec.seed ?? 42)
        complexityCap = SceneComplexity.precap(for: compiledScene, renderClass: renderClass)
    }

    /// The disk copy can take half a second to decode, so it is read off the
    /// main actor and drawn only if nothing newer got there first: another
    /// channel, the socket's scene, or an answer that this one is gated or
    /// gone.
    private func showSavedFromDisk(_ channelId: String) {
        let gallery = self.gallery
        savedSceneTask = Task { [weak self] in
            let spec = await gallery.cachedDetail(channelId)?.spec
            guard let self, let spec, !Task.isCancelled,
                  self.selectedChannelId == channelId, self.timeline == .live,
                  self.currentSpecJSON == nil, self.compiledScene.isEmpty,
                  self.privateGate == nil, !self.channelMissing else { return }
            self.showSaved(spec)
        }
    }

    // MARK: Scenes for the slim listing

    /// A poster showing `channel` is on screen: fetch its scene if the one
    /// known is missing or older than the listing's row.
    func wantDetail(_ channel: PublicChannel) {
        details.want(channel)
    }

    /// The poster left the screen before its scene was asked for.
    func unwantDetail(_ channelId: String) {
        details.unwant(channelId)
    }

    /// Scenes that landed, into the rows that show them — one write for the
    /// batch, since every write re-evaluates the whole wall.
    func mergeDetails(_ batch: [String: ChannelDetail]) {
        guard channels.contains(where: { batch[$0.id] != nil }) else { return }
        channels = ChannelDetails.merge(batch, into: channels)
    }

    // MARK: Channel surfing

    /// The channel `step` places along the feed from `current`, wrapping at
    /// both ends — Up/Down on the remote, the oldest convention a TV has.
    ///
    /// Order is the iPhone feed's (`ChannelFeed.latestFirst`), so the two
    /// devices flip through the same channels in the same order. Sleeping
    /// channels are skipped: when you are surfing, a moon and a sentence is a
    /// dud page. The current channel is kept in the ring even if it sleeps,
    /// so there is always somewhere to step FROM.
    static func surfTarget(from current: String?, step: Int,
                           in channels: [PublicChannel]) -> String? {
        let ring = ChannelFeed.latestFirst(channels)
            .filter { $0.sleeping != true || $0.id == current }
        guard ring.count > 1, step != 0 else { return nil }
        guard let current, let i = ring.firstIndex(where: { $0.id == current }) else {
            return ring.first?.id
        }
        let n = ring.count
        return ring[((i + step) % n + n) % n].id
    }

    /// Where the current channel sits in the surf ring, for "3 of 61".
    var surfPosition: (index: Int, count: Int)? {
        let ring = ChannelFeed.latestFirst(channels)
            .filter { $0.sleeping != true || $0.id == selectedChannelId }
        guard let i = ring.firstIndex(where: { $0.id == selectedChannelId }) else { return nil }
        return (i + 1, ring.count)
    }

    /// Take a channel off this TV, now and on every reload. Hidden while it
    /// is playing: on to the next channel, or back to the grid if none.
    func hideChannel(_ channelId: String) {
        let next = selectedChannelId == channelId
            ? Self.surfTarget(from: channelId, step: 1, in: channels) : nil
        hidden.hide(channelId)
        channels.removeAll { $0.id == channelId }
        guard selectedChannelId == channelId else { return }
        if let next, next != channelId {
            selectChannel(next, from: presentingSurface)
        } else {
            exitChannel()
        }
    }

    /// File a viewer's report on a channel (see `ContentReport`).
    func reportChannel(_ channelId: String, reason: ContentReport.Reason) async throws {
        try await gallery.reportChannel(channelId: channelId, reason: reason)
    }

    func surf(_ step: Int) {
        guard let next = Self.surfTarget(from: selectedChannelId, step: step, in: channels)
        else { return }
        // Stay on whichever surface opened the player, so Back still returns there.
        selectChannel(next, from: presentingSurface)
    }

    // MARK: Timeline — the channel's past (Left / Right)

    /// Where the player is on the current channel's timeline.
    enum Timeline: Equatable {
        case live
        /// Index into `historyStops`, 0 = the scene before the live one.
        case past(Int)
        /// A stored scene a paired phone sent, not (yet) placed among the
        /// loaded `historyStops`.
        case pinned(sceneId: Int)
        /// Live, held still (Play/Pause): the scene on screen stays and the
        /// agents' changes wait in `liveScene` until Play/Pause again.
        case held
    }

    private(set) var timeline: Timeline = .live
    /// Past scenes of the current channel, newest first (the live one dropped).
    private(set) var historyStops: [ChannelFeed.Stop] = []
    /// The scene on screen when `timeline` is `.past`.
    private(set) var pastScene: RecordedScene?
    private var liveScene: (json: JSONValue, seed: Int?)?
    private var liveClassicParams: [String: String] = [:]
    private var historyTask: Task<Void, Never>?

    /// One step along the timeline. Left goes older and stops at the oldest
    /// known scene; Right comes back toward live and stops there. Pure, so
    /// the edges are testable: the remote must never wrap from the oldest
    /// scene back to live, or "keep pressing left" becomes a loop.
    static func timelineStep(from current: Timeline, older: Bool, stops: Int) -> Timeline {
        switch (current, older) {
        case (.live, true): return stops > 0 ? .past(0) : .live
        case (.live, false): return .live
        case (.past(let i), true): return .past(Swift.min(i + 1, Swift.max(0, stops - 1)))
        case (.past(let i), false): return i <= 0 ? .live : .past(i - 1)
        // From a scene the phone sent: Left starts the history, Right is live.
        case (.pinned, true): return stops > 0 ? .past(0) : .live
        case (.pinned, false): return .live
        case (.held, true): return stops > 0 ? .past(0) : .held
        case (.held, false): return .live
        }
    }

    /// Show one stored scene of the current channel, as a paired phone asked.
    /// Placed on the remote's timeline when the loaded history already holds
    /// it, so Left/Right step on from there.
    func pinScene(_ sceneId: Int) {
        guard let channelId = selectedChannelId else { return }
        historyTask?.cancel()
        historyTask = Task { [weak self] in
            guard let self,
                  let scene = try? await self.gallery.fetchScene(channelId: channelId, sceneId: sceneId),
                  !Task.isCancelled, self.selectedChannelId == channelId else { return }
            // A phone's push wins over Replay/Shuffle: it is someone choosing.
            self.stopMode()
            self.timeline = self.historyStops.firstIndex { $0.sceneId == sceneId }
                .map { .past($0) } ?? .pinned(sceneId: sceneId)
            self.pastScene = scene
            self.show(scene)
        }
    }

    /// Step into the past (or back). The first step fetches the channel's
    /// history; every scene is fetched once and rendered by the same native
    /// renderers as live — the format is deterministic, so a past scene is
    /// reproduced, not replayed from a recording.
    func stepTimeline(older: Bool) {
        guard let channelId = selectedChannelId else { return }
        historyTask?.cancel()
        historyTask = Task { [weak self] in
            guard let self else { return }
            // Let a Replay/Shuffle/panel load finish first, so both never ask
            // for the same `before:` page and append it twice.
            if let running = self.historyLoad, running.channelId == channelId {
                _ = await running.task.value
                guard !Task.isCancelled, self.selectedChannelId == channelId else { return }
            }
            if older, self.historyEvents.isEmpty || self.atOldestLoadedStop, self.historyHasMore {
                // First Left fetches a page; reaching its oldest stop fetches
                // the next, so the past keeps going instead of hitting a wall
                // at one page (the phone pages the same way).
                guard let page = try? await self.gallery.fetchHistoryPage(
                    channelId: channelId, limit: 40, before: self.historyEvents.map(\.id).min()),
                      !Task.isCancelled, self.selectedChannelId == channelId else { return }
                self.historyEvents += page.events
                self.historyHasMore = (page.hasMore ?? false) && !page.events.isEmpty
                self.historyStops = Self.collapseRepeats(ChannelFeed.stops(from: self.historyEvents, limit: nil))
            }
            let target = Self.timelineStep(from: self.timeline, older: older,
                                           stops: self.historyStops.count)
            guard target != self.timeline else { return }
            switch target {
            case .live:
                self.returnToLive()
            case .past(let i):
                let stop = self.historyStops[i]
                guard let scene = try? await self.gallery.fetchScene(
                    channelId: channelId, sceneId: stop.sceneId),
                      !Task.isCancelled, self.selectedChannelId == channelId else { return }
                self.timeline = target
                self.pastScene = scene
                self.show(scene)
            case .pinned, .held:
                break   // a phone's push pins and Play/Pause holds; stepping never lands here
            }
        }
    }

    /// Ask `/state` whether an empty, asleep channel exists at all.
    /// Bumped by every probe and every arriving scene, so a probe answer
    /// that lands after the channel came alive (same id, now written) is
    /// dropped instead of marking a live channel missing.
    private var existsProbe = 0

    private func checkChannelExists(_ channelId: String) {
        existsProbe += 1
        let probe = existsProbe
        Task { [weak self] in
            guard let self,
                  let state = try? await self.gallery.fetchState(channelId: channelId),
                  self.selectedChannelId == channelId, self.existsProbe == probe else { return }
            self.channelMissing = state.exists == false
        }
    }

    func returnToLive() {
        guard timeline != .live else { return }
        timeline = .live
        pastScene = nil
        classicParams = liveClassicParams
        if let live = liveScene { render(live.json, fallbackSeed: live.seed) }
    }

    // MARK: Watch modes — Live, Replay, Shuffle (the player's mode menu)

    /// How the player moves through the current channel. Live follows the
    /// agents; Replay plays the channel's past scenes oldest first and comes
    /// back to live; Shuffle plays them in any order, round after round.
    /// Both of those stay on the channel you opened.
    enum PlayMode: String, CaseIterable, Sendable { case live, replay, shuffle }

    private(set) var playMode: PlayMode = .live
    /// Replay/Shuffle: the scene timer is stopped (Play/Pause).
    private(set) var modePaused = false
    /// When the next scene comes up in Replay/Shuffle; nil in Live or paused.
    private(set) var nextSceneAt: Date?
    /// True while Replay/Shuffle is fetching the channel's history.
    private(set) var modeLoading = false
    private var pausedRemaining: TimeInterval?
    private var modeTask: Task<Void, Never>?
    /// Shuffle: scene ids still to play this round, and the ones played (Left).
    private var shuffleBag: [Int] = []
    private var shuffleTrail: [Int] = []

    /// How long Replay and Shuffle hold each scene. `-hold <seconds>` shortens
    /// it so a test can watch an advance without waiting two minutes.
    static let sceneHoldSeconds: TimeInterval = {
        if let seconds = LaunchOptions.value("-hold").flatMap(Double.init), seconds > 0 { return seconds }
        return 120
    }()

    /// Replay's next stop, as an index into `historyStops` (newest first, so
    /// newer is a smaller index). `first`: entering Replay — keep the scene on
    /// screen if it is a past one, else start from the oldest loaded. nil
    /// means Replay has caught up with live.
    nonisolated static func replayNext(from timeline: Timeline, stops: Int, first: Bool) -> Int? {
        if case .past(let i) = timeline {
            if first { return i }
            return i > 0 ? i - 1 : nil
        }
        guard first else { return nil }
        return stops > 0 ? stops - 1 : nil
    }

    /// Back-to-back publishes of the same scene play once. Only where the
    /// history proves they are the same — an identical summary that names a
    /// seed ("published Aurora (seed 66)"): same spec, same seed, same frames.
    /// A summary with no seed ("scheduled metaquarium went live") can hide
    /// different scenes behind one line, so those all stay.
    nonisolated static func collapseRepeats(_ stops: [ChannelFeed.Stop]) -> [ChannelFeed.Stop] {
        var out: [ChannelFeed.Stop] = []
        for stop in stops {
            if let last = out.last, let summary = stop.event.summary,
               summary == last.event.summary,
               summary.range(of: #"\(seed \d+\)"#, options: .regularExpression) != nil {
                continue
            }
            out.append(stop)
        }
        return out
    }

    /// One shuffled round of scene ids. The scene on screen never comes up
    /// first, so a new round doesn't open on a repeat.
    nonisolated static func shuffleRound(_ ids: [Int], avoidingFirst current: Int?,
                                         using rng: inout some RandomNumberGenerator) -> [Int] {
        var round = ids.shuffled(using: &rng)
        if round.count > 1, round.first == current { round.swapAt(0, round.count - 1) }
        return round
    }

    /// Switch mode from the player's mode menu.
    func setPlayMode(_ mode: PlayMode) {
        guard let channelId = selectedChannelId else { return }
        stopMode()
        playMode = mode
        switch mode {
        case .live:
            returnToLive()
        case .replay, .shuffle:
            shuffleBag = []
            shuffleTrail = []
            modeTask = Task { [weak self] in
                guard let self else { return }
                await self.runMode(first: true, channelId: channelId)
            }
        }
    }

    /// Left in Live: start Replay one scene back, so watching carries on
    /// forward from there and arrives back at live.
    func replayFromOneBack() {
        guard let channelId = selectedChannelId else { return }
        stopMode()
        playMode = .replay
        modeTask = Task { [weak self] in
            guard let self else { return }
            let loaded = await self.loadHistory(channelId: channelId)
            guard !Task.isCancelled, self.selectedChannelId == channelId else { return }
            guard loaded else { self.fallBackToLive(); return }
            await self.showStop(0, channelId: channelId)
            self.scheduleAdvance(after: Self.sceneHoldSeconds, channelId: channelId)
        }
    }

    /// Left / Right with the controls hidden: the previous or next scene in
    /// the current mode. Live has no next; its previous is Replay one back.
    func skipScene(forward: Bool) {
        guard let channelId = selectedChannelId else { return }
        // A new scene while paused gets a full hold on resume, not what was
        // left of the one before.
        if modePaused { pausedRemaining = nil }
        switch playMode {
        case .live:
            if !forward { replayFromOneBack() } else if timeline != .live { returnToLive() }
        case .replay:
            modeTask?.cancel()
            modeTask = Task { [weak self] in
                guard let self else { return }
                if forward {
                    await self.runMode(first: false, channelId: channelId)
                } else {
                    let i: Int = { if case .past(let i) = self.timeline { return i }; return -1 }()
                    let older = Swift.min(i + 1, self.historyStops.count - 1)
                    if older >= 0 { await self.showStop(older, channelId: channelId) }
                    self.scheduleAdvance(after: Self.sceneHoldSeconds, channelId: channelId)
                }
            }
        case .shuffle:
            modeTask?.cancel()
            modeTask = Task { [weak self] in
                guard let self else { return }
                if forward || self.shuffleTrail.isEmpty {
                    await self.runMode(first: false, channelId: channelId)
                } else if self.shuffleTrail.count == 1 {
                    // Nothing earlier this run: Left restarts this scene's
                    // hold rather than moving on to a new one.
                    self.scheduleAdvance(after: Self.sceneHoldSeconds, channelId: channelId)
                } else {
                    // The scene backed away from goes to the front of the
                    // round, so Right comes back to it, as a playlist would.
                    self.shuffleBag.insert(self.shuffleTrail.removeLast(), at: 0)
                    if let id = self.shuffleTrail.last,
                       let i = self.historyStops.firstIndex(where: { $0.sceneId == id }) {
                        await self.showStop(i, channelId: channelId)
                    }
                    self.scheduleAdvance(after: Self.sceneHoldSeconds, channelId: channelId)
                }
            }
        }
    }

    /// Whether the player has a scene up, as opposed to a gate, a sleeping or
    /// missing channel, or the loading spinner. Play/Pause does not count: it
    /// holds which scene is shown, and that scene keeps moving.
    var isPlaying: Bool {
        guard selectedChannelId != nil, privateGate == nil, !channelMissing, !sleeping else { return false }
        return isClassicSpec || hasBed || !compiledScene.isEmpty
    }

    /// Play/Pause. Replay and Shuffle stop or restart their scene timer. Live
    /// holds the scene on screen while the agents keep steering underneath;
    /// pressing again catches up with them.
    func togglePause() {
        guard let channelId = selectedChannelId else { return }
        switch playMode {
        case .live:
            if timeline == .live { timeline = .held } else { returnToLive() }
        case .replay, .shuffle:
            if modePaused {
                modePaused = false
                scheduleAdvance(after: pausedRemaining ?? Self.sceneHoldSeconds, channelId: channelId)
                pausedRemaining = nil
            } else {
                modePaused = true
                pausedRemaining = Swift.max(1, nextSceneAt?.timeIntervalSinceNow ?? Self.sceneHoldSeconds)
                nextSceneAt = nil
                modeTask?.cancel()
            }
        }
    }

    /// Back to plain Live bookkeeping without touching the scene on screen.
    func stopMode() {
        modeTask?.cancel()
        modeTask = nil
        playMode = .live
        modePaused = false
        modeLoading = false
        pausedRemaining = nil
        nextSceneAt = nil
    }

    private func fallBackToLive() {
        stopMode()
        returnToLive()
    }

    /// Show the next scene for the current mode, then arm the timer for the
    /// one after. Catching up with live ends Replay.
    private func runMode(first: Bool, channelId: String) async {
        let loaded = await loadHistory(channelId: channelId)
        guard !Task.isCancelled, selectedChannelId == channelId else { return }
        guard loaded else { fallBackToLive(); return }
        let index: Int?
        switch playMode {
        case .live: return
        case .replay:
            // Not on a past scene yet (paused, or a scene failed, before the
            // first one showed): this is still the start, not "caught up".
            let started: Bool = { if case .past = timeline { return true }; return false }()
            index = Self.replayNext(from: timeline, stops: historyStops.count, first: first || !started)
        case .shuffle:
            index = nextShuffleIndex()
        }
        guard let index else { fallBackToLive(); return }
        let shown = await showStop(index, channelId: channelId)
        guard !Task.isCancelled, selectedChannelId == channelId else { return }
        if shown, playMode == .shuffle { shuffleTrail.append(historyStops[index].sceneId) }
        // A scene that failed to load moves on soon rather than leaving the
        // old picture up for a whole hold.
        scheduleAdvance(after: shown ? Self.sceneHoldSeconds : Swift.min(5, Self.sceneHoldSeconds),
                        channelId: channelId)
    }

    private func scheduleAdvance(after seconds: TimeInterval, channelId: String) {
        guard playMode != .live, !modePaused else { return }
        modeTask?.cancel()
        nextSceneAt = Date().addingTimeInterval(seconds)
        modeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, !self.modePaused else { return }
            await self.runMode(first: false, channelId: channelId)
        }
    }

    private func nextShuffleIndex() -> Int? {
        guard !historyStops.isEmpty else { return nil }
        let current: Int? = {
            if case .past(let i) = timeline, historyStops.indices.contains(i) { return historyStops[i].sceneId }
            return nil
        }()
        let known = Set(historyStops.map(\.sceneId))
        shuffleBag.removeAll { !known.contains($0) }
        if shuffleBag.isEmpty {
            var rng = SystemRandomNumberGenerator()
            shuffleBag = Self.shuffleRound(historyStops.map(\.sceneId), avoidingFirst: current, using: &rng)
        }
        let id = shuffleBag.removeFirst()
        return historyStops.firstIndex { $0.sceneId == id }
    }

    /// The first history pages, enough for a round of Replay or Shuffle:
    /// at most two pages of 40 events, so a long history isn't walked whole.
    private var historyLoad: (channelId: String, task: Task<Bool, Never>)?

    /// One load at a time: the panel and a mode can both ask, and two
    /// overlapping page walks would append the same page twice.
    private func loadHistory(channelId: String) async -> Bool {
        if let running = historyLoad, running.channelId == channelId { return await running.task.value }
        let task = Task { await self.fetchHistoryPages(channelId: channelId) }
        historyLoad = (channelId, task)
        let loaded = await task.value
        // Only clear our own entry: a reset may have started a newer load.
        if historyLoad?.task == task { historyLoad = nil }
        return loaded
    }

    /// The panel's Scenes row needs the history even in Live.
    func loadHistoryForPanel() async {
        guard let channelId = selectedChannelId else { return }
        _ = await loadHistory(channelId: channelId)
    }

    /// A scene picked in the panel: Replay carries on forward from it.
    func replayFrom(stop index: Int) {
        guard let channelId = selectedChannelId, historyStops.indices.contains(index) else { return }
        stopMode()
        playMode = .replay
        modeTask = Task { [weak self] in
            guard let self else { return }
            await self.showStop(index, channelId: channelId)
            guard !Task.isCancelled else { return }
            self.scheduleAdvance(after: Self.sceneHoldSeconds, channelId: channelId)
        }
    }

    private func fetchHistoryPages(channelId: String) async -> Bool {
        var pages = 0
        while historyHasMore, pages < 2, historyEvents.isEmpty || historyStops.count < 12 {
            modeLoading = true
            defer { modeLoading = false }
            guard let page = try? await gallery.fetchHistoryPage(
                channelId: channelId, limit: 40, before: historyEvents.map(\.id).min()),
                  !Task.isCancelled, selectedChannelId == channelId else { break }
            historyEvents += page.events
            historyHasMore = (page.hasMore ?? false) && !page.events.isEmpty
            historyStops = Self.collapseRepeats(ChannelFeed.stops(from: historyEvents, limit: nil))
            pages += 1
        }
        return !historyStops.isEmpty
    }

    /// True when the scene is now on screen.
    @discardableResult
    private func showStop(_ i: Int, channelId: String) async -> Bool {
        guard historyStops.indices.contains(i),
              let scene = try? await gallery.fetchScene(channelId: channelId,
                                                         sceneId: historyStops[i].sceneId),
              !Task.isCancelled, selectedChannelId == channelId else { return false }
        timeline = .past(i)
        pastScene = scene
        show(scene)
        return true
    }

    /// Every event fetched so far, newest pages first, and whether the server
    /// has older ones.
    private var historyEvents: [ChannelEvent] = []
    private var historyHasMore = true

    private var atOldestLoadedStop: Bool {
        if case .past(let i) = timeline { return i >= historyStops.count - 1 }
        return historyStops.isEmpty
    }

    private func resetTimeline() {
        historyTask?.cancel()
        stopMode()
        // Cancel, not just forget: a page still in flight would otherwise
        // land in the next visit's history if the same channel reopens.
        historyLoad?.task.cancel()
        historyLoad = nil
        shuffleBag = []
        shuffleTrail = []
        timeline = .live
        historyStops = []
        historyEvents = []
        historyHasMore = true
        pastScene = nil
        liveScene = nil
        liveClassicParams = [:]
    }

    private func show(_ scene: RecordedScene) {
        stopSequence()
        stopKeyframes()
        if let spec = scene.spec {
            isClassicSpec = false
            classicSaverId = nil
            let seed = spec.seed ?? scene.seed ?? 42
            compiledScene = spec.compile(seed: seed, budget: sceneBudget)
            setGround(spec, seed: seed)
            complexityCap = SceneComplexity.precap(for: compiledScene, renderClass: renderClass)
            // A timed piece in the past plays its keyframes too, not its base.
            if let raw = scene.rawSpec { startKeyframes(raw, seed: seed) }
        } else {
            isClassicSpec = true
            classicSaverId = scene.classicSaverId
            // The live scene's steering does not belong to a past one.
            classicParams = [:]
            classicSeed = ClassicSaverKind.seed(forChannel: selectedChannelId ?? "")
            compiledScene = []
            setGround(nil, seed: 0)
        }
    }

    // MARK: Auto-rotate — an ambient display that changes on its own

    static let rotateMinutesKey = "tv.rotate_minutes"
    static let resumeOnLaunchKey = "tv.resume_on_launch"

    /// Minutes between automatic channel changes; 0 = off.
    var rotateMinutes: Int = UserDefaults.standard.integer(forKey: TVAppState.rotateMinutesKey) {
        didSet {
            UserDefaults.standard.set(rotateMinutes, forKey: Self.rotateMinutesKey)
            scheduleRotation()
        }
    }

    /// Reopen the last channel at launch instead of landing on the grid.
    var resumeOnLaunch: Bool = UserDefaults.standard.bool(forKey: TVAppState.resumeOnLaunchKey) {
        didSet { UserDefaults.standard.set(resumeOnLaunch, forKey: Self.resumeOnLaunchKey) }
    }

    /// The channel to reopen at launch, if the viewer asked for that and there
    /// is one. nil on a first run — "default" is a socket fallback, not
    /// somewhere the viewer chose to be.
    var resumeChannelId: String? {
        guard resumeOnLaunch else { return nil }
        return UserDefaults.standard.string(forKey: Self.lastChannelKey)
    }

    private var rotationTask: Task<Void, Never>?

    /// Rotation only fires on a live, selected channel. Someone who stepped
    /// into a channel's past is looking at something on purpose; rotating
    /// them away from it would be the app interrupting its own viewer.
    static func shouldRotate(minutes: Int, selected: String?, timeline: Timeline) -> Bool {
        minutes > 0 && selected != nil && timeline == .live
    }

    /// Re-armed on every channel change, so the interval always counts from
    /// when THIS channel came up — surfing by hand resets the clock.
    private func scheduleRotation() {
        rotationTask?.cancel()
        guard rotateMinutes > 0 else { return }
        let interval = Double(rotateMinutes) * 60
        rotationTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(interval))
            guard !Task.isCancelled, let self else { return }
            if Self.shouldRotate(minutes: self.rotateMinutes,
                                 selected: self.selectedChannelId,
                                 timeline: self.timeline) {
                self.surf(1)          // selectChannel re-arms the timer
            } else {
                self.scheduleRotation()
            }
        }
    }

    func exitChannel() {
        endCrossfade()
        selectedChannelId = nil
        overlayText = nil
        stopKeyframes()
        resetTimeline()
        rotationTask?.cancel()
        // Stay reachable: keep a socket on the last channel so a paired phone
        // can still push a switch while this TV sits on the grid.
        openSocket(channelId: lastChannelId, watching: false)
        // The wall the viewer comes back to should be today's, not launch's.
        refreshGalleryIfStale()
    }

    /// The channel whose socket carries pushes while nothing is fullscreen.
    var lastChannelId: String {
        UserDefaults.standard.string(forKey: Self.lastChannelKey) ?? "default"
    }

    /// For the Settings connection panel — where this TV is pointed.
    var serverHost: String { baseURL.host ?? baseURL.absoluteString }

    /// Open (or replace) the single channel socket. `watching: false` is
    /// control-only — scene traffic is ignored, but "switch" pushes still land.
    ///
    /// On a private channel the socket answers the handshake with the key
    /// this TV holds for it. With no key it stays open and silent (the server
    /// keeps a pending socket and still delivers pushes to it). A refused key
    /// or a deleted channel ends the stream, and this TV would then be deaf
    /// to its phone — so it parks a control socket on an open channel.
    private func openSocket(channelId: String, watching: Bool) {
        wsTask?.cancel()
        let keys = self.keys
        wsTask = Task { [weak self] in
            guard let self else { return }
            var ended = false
            do {
                for try await event in await ws.events(
                    baseURL: baseURL,
                    channelId: channelId,
                    deviceId: deviceId,
                    token: { keys.token(for: channelId) }
                ) {
                    guard !Task.isCancelled else { break }
                    switch event {
                    case .refused, .deleted:
                        ended = true
                    default:
                        break
                    }
                    if watching {
                        self.handle(event)
                    } else if case .switchChannel = event {
                        self.handle(event)
                    }
                }
            } catch {
                // Stream ended with an error — the next openSocket reconnects.
            }
            guard ended, !Task.isCancelled else { return }
            if let fallback = Self.controlFallback(after: channelId) {
                self.openSocket(channelId: fallback, watching: false)
            }
        }
    }

    /// Where to park the control socket once a channel has shut this TV out:
    /// an open demo channel, which no key gates and no one can delete. nil
    /// when that is where it already was.
    nonisolated static func controlFallback(after channelId: String) -> String? {
        channelId == "default" ? nil : "default"
    }

    /// Call once at launch: makes an idle TV reachable for pushes.
    func startControlSocket() {
        guard wsTask == nil else { return }
        openSocket(channelId: lastChannelId, watching: false)
    }

    // MARK: Events

    func handle(_ event: ChannelWSEvent) {
        switch event {
        case .snapshot(let snapshot):
            sleeping = snapshot.sleeping ?? sleeping
            // JSON `null` arrives as `.null`, not Swift nil.
            if snapshot.sleeping == true,
               snapshot.scene == nil || snapshot.scene == .null,
               snapshot.spec == nil || snapshot.spec == .null,
               let channelId = selectedChannelId {
                checkChannelExists(channelId)
            }
            // A screen that opens asleep mounts at the frozen clock: all its
            // time until the wake is time asleep.
            if !sleeping { sleepBeganAt = nil } else if sleepBeganAt == nil { sleepBeganAt = Date() }
            viewers = snapshot.viewers
            // The scene object carries the control track; resolvedSpec is the
            // bare saver ref. Harvest steered params BEFORE routing so a
            // classic scene's environment/fishMix reach the native renderer.
            // Live steering is kept apart from what is on screen, so a
            // snapshot arriving while the viewer is in the past neither
            // restyles the past scene nor gets lost for the return.
            liveClassicParams = Self.trackParams(from: snapshot.scene)
            if timeline == .live { classicParams = liveClassicParams }
            if let epoch = snapshot.epoch { channelEpochMs = epoch }
            // The snapshot states the whole pause; absent fields = none.
            channelPause = ChannelPause(pausedMs: snapshot.pausedMs,
                                        sleptAt: (snapshot.sleeping ?? false) ? snapshot.sleptAt : nil,
                                        playhead: snapshot.playhead)
            if let now = snapshot.now { serverSkew = Double(now) / 1000 - Date().timeIntervalSince1970 }
            // The web seeds a scene with the spec's seed, else the scene's, else 42.
            let sceneSeed: Int? = { if case .object(let o)? = snapshot.scene { return o["seed"]?.intValue } else { return nil } }()
            let track: JSONValue? = { if case .object(let o)? = snapshot.scene { return o["track"] } else { return nil } }()
            if let base = Self.publishMount(snapshot.scene, track: track) {
                // A publish's own glide plays from this screen's mount (F85).
                applySpec(base, fallbackSeed: sceneSeed ?? 42)
                if timeline == .live { applyLiveTrack(track) }
            } else if let spec = snapshot.resolvedSpec ?? snapshot.scene ?? snapshot.spec {
                applySpec(spec, fallbackSeed: sceneSeed ?? 42)
                // A sequence mounts on its kept clicker cue, as the web does.
                if timeline == .live, activeSequence != nil { applySegmentCue(track) }
            }
        case .reseed(let seed, let epoch):
            rebaseEpoch(epoch)
            // The saved live scene takes the new seed too, so returning from
            // history (or a reseed received while browsing it) keeps it.
            if let live = liveScene { liveScene = (live.json, seed ?? 42) }
            guard timeline == .live, let json = currentSpecJSON else { break }
            // A new arrangement: the steered scene remounts on the new seed.
            let shown = steeredJSON ?? json
            stopSteer(); stopKeyframes(); stopSequence()
            steeredJSON = nil; steerShown = nil; currentSpecJSON = nil
            sceneRevision &+= 1
            render(shown, fallbackSeed: seed ?? 42)
        case .scene(let spec, let seed, let transition, let epoch, let track, let sceneSleeping, let sleptAt,
                    let scenePausedMs, let scenePlayhead):
            // A publish wakes the channel without a `wake` message; only a
            // reseed's scene keeps it asleep, and says so (as the web reads it).
            sleeping = sceneSleeping ?? false
            if !sleeping {
                sleepBeganAt = nil
                // Awake, the clock no longer stands at a sleep, even when
                // this scene carries no epoch to rebase on.
                channelPause.sleptAt = nil
            } else {
                if sleepBeganAt == nil { sleepBeganAt = Date() }
                // Asleep with no new epoch: the clock stands at the server's
                // sleep start, as on `.sleep` (a new epoch is handled below).
                if epoch == nil, channelPause.sleptAt == nil { channelPause.sleptAt = sleptAt }
            }
            if let epoch {
                // A new scene starts its clock with no pause behind it.
                channelEpochMs = epoch
                channelPause = ChannelPause(sleptAt: sleeping ? (sleptAt ?? epoch) : nil)
            }
            // The program handed back after a scene window comes on its own clock
            // (channel time, phase 3b): its time asleep and its playhead ride along.
            if let scenePausedMs { channelPause.pausedMs = scenePausedMs }
            if let scenePlayhead { channelPause.playhead = scenePlayhead }
            if let spec {
                // A publish replaces the scene, and the steers made on the old one.
                if timeline == .live {
                    stopSteer()
                    steeredJSON = nil
                    steerShown = nil
                    currentSpecJSON = nil
                }
                // A new scene on the channel: the renderer identity changes, so
                // the player dissolves old into new instead of swapping layers
                // in place at the old clock (a hard cut).
                if timeline == .live {
                    sceneCrossfade = Self.crossfadeSeconds(transition, renderClass: renderClass)
                    beginCrossfade(seconds: sceneCrossfade)
                    sceneRevision &+= 1
                }
                // Kept and recalled steers are in force from the first frame;
                // a publish's own glide (`fromPublish`) plays from here.
                let mount = Self.mountDeltas(track).map { SpecTimeline.applyDeltas(spec, $0) } ?? spec
                applySpec(mount, fallbackSeed: seed ?? 42)
                if timeline == .live, track != nil { applyLiveTrack(track) }
            }
        case .clock(let epoch, let playhead, let pausedMs):
            // The playhead moved (channel time, phase 8b): the same scene, its clock re-anchored.
            guard epoch == nil || epoch == channelEpochMs else { break }
            // Every clock frame carries a playhead (the server drops one only with a new
            // epoch, which comes as a scene): one that fails to decode is ignored, not obeyed.
            guard let playhead else { break }
            channelPause.playhead = playhead
            if let pausedMs { channelPause.pausedMs = pausedMs }
            if timeline == .live { followPlayhead() }
        case .sleep(let sleptAt):
            // The shared clock stands at the sleep's start until the wake.
            if !sleeping { sleepBeganAt = Date() }
            sleeping = true
            if channelPause.sleptAt == nil { channelPause.sleptAt = sleptAt }
            // Steered by a playhead, the frame holds through the sleep on the shared clock.
            if channelPause.playhead != nil, timeline == .live { followPlayhead() }
        case .wake(let pausedMs):
            let wasSleeping = sleeping
            let prevPausedMs = max(0, channelPause.pausedMs ?? 0)
            sleeping = false
            channelPause.sleptAt = nil
            if let pausedMs { channelPause.pausedMs = pausedMs }
            // An open screen resumes where it paused, as the web's do — but
            // only against a server that keeps the pause (`pausedMs` present
            // and valid). An older one counts the sleep, so a TV opened after
            // the wake would count it too: the open one must not hold back.
            if channelPause.playhead != nil {
                // Steered, the shared clock already left the sleep out: just follow it.
                if timeline == .live { followPlayhead() }
            } else if wasSleeping, let began = sleepBeganAt, let pausedMs, pausedMs >= 0 {
                let local = Date().timeIntervalSince(began)
                // The server's own pause delta is the authority; the device's
                // receipt-to-receipt time only caps it when this sequence
                // mounted partway through the sleep (or rebased under it).
                let serverDelta = Double(pausedMs - prevPausedMs) / 1000
                resumeSequence(after: serverDelta > 0 ? min(local, serverDelta) : local)
            }
            sleepBeganAt = nil
        case .overlay(let text, let ttl):
            overlayText = text
            let ttlMs = ttl ?? 4000
            Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(ttlMs))
                guard !Task.isCancelled else { return }
                self?.overlayText = nil
            }
        case .authRequired(let answered):
            // Answered: the scene follows `auth-ok`. Not: nothing will come
            // until a key does, so say so instead of spinning.
            if !answered { privateGate = .needsKey }
        case .authOK:
            privateGate = nil
        case .refused:
            privateGate = .refused
        case .deleted:
            // Gone for good. Off the grid now (not on the next reload), and
            // not where the control socket parks: `exitChannel` reopens it on
            // the last channel, which would be this one.
            if let gone = selectedChannelId {
                channels.removeAll { $0.id == gone }
                // Its key opens nothing now (a channel claimed fresh under
                // the same id has new keys).
                keys.removeToken(for: gone)
                if UserDefaults.standard.string(forKey: Self.lastChannelKey) == gone {
                    UserDefaults.standard.removeObject(forKey: Self.lastChannelKey)
                }
            }
            exitChannel()
        case .delta:
            break
        case .track(let track, let epoch):
            // A reseed sends this with the new epoch before its `seed`.
            rebaseEpoch(epoch)
            applyLiveTrack(track)
        case .switchChannel(let channelId, let sceneId, let sealedKey):
            // Any switch push proves a paired phone is steering this TV —
            // the pairing screen uses it as its "✓ Paired" cue (the phone
            // sends a same-channel ack right after claiming).
            phonePushAt = Date()
            guard let channelId, !channelId.isEmpty else { break }
            // A private channel's key, sealed to this TV. Stored BEFORE the
            // channel opens, so its first `auth-required` already has an
            // answer. One that does not open (another device's, another
            // channel's, not a viewer key) is dropped without a word.
            let keyArrived = sealedKey.map { acceptSealedKey($0, for: channelId) } ?? false
            if channelId == selectedChannelId, keyArrived, privateGate != nil {
                // The gate was up for want of this key: open the channel again.
                selectChannel(channelId, from: presentingSurface)
                if let sceneId { pinScene(sceneId) }
            } else if channelId != selectedChannelId {
                selectChannel(channelId, from: .grid)
                // After the switch: selecting resets the timeline.
                if let sceneId { pinScene(sceneId) }
            } else if let sceneId {
                pinScene(sceneId)
            } else {
                // Same channel, no scene: the phone wants it live (sync mode
                // following the phone back to live, or "send live"). A
                // stored scene still downloading from an earlier push would
                // land after this and pin over live, so it goes first, even
                // when the timeline already reads live.
                historyTask?.cancel()
                historyTask = nil
                // Replay/Shuffle's timer would otherwise pull the viewer
                // back into the past on its next tick.
                stopMode()
                returnToLive()
            }
        }
    }

    // MARK: Pairing

    /// Open a sealed key a phone pushed and keep it for `channelId`. True
    /// when a viewer key for this TV and that channel was stored.
    @discardableResult
    func acceptSealedKey(_ sealed: String, for channelId: String) -> Bool {
        guard let privateKey = ScreenKey.privateKey(),
              let token = PairKeySeal.open(sealed, with: privateKey, deviceId: deviceId, channelId: channelId) else {
            return false
        }
        return keys.setToken(token, for: channelId)
    }

    /// Mint (or re-mint) a pair code for the QR screen. It carries this TV's
    /// public key, so the phone that claims it can seal private channels'
    /// keys to it (`PairKeySeal`).
    func requestPairCode() async {
        isRequestingPairCode = true
        defer { isRequestingPairCode = false }
        do {
            pairCode = try await pair.createCode(deviceId: deviceId, channelId: selectedChannelId ?? lastChannelId,
                                                 publicKey: ScreenKey.publicKey())
            pairError = nil
        } catch {
            pairError = error.mcpDisplayText
        }
    }

    /// Flatten a classic scene's track into last-write-wins string params
    /// (shared with the phone's posters: `PublicChannel.classicParams`).
    static func trackParams(from scene: JSONValue?) -> [String: String] {
        PublicChannel.trackParams(from: scene)
    }

    private func applySpec(_ json: JSONValue, fallbackSeed: Int?) {
        // The channel keeps living while someone is looking at its past: keep
        // the newest live scene on hand, but don't yank the viewer out of the
        // scene they deliberately stepped back to.
        liveScene = (json, fallbackSeed)
        existsProbe += 1
        channelMissing = false
        guard timeline == .live else { return }
        render(json, fallbackSeed: fallbackSeed)
    }

    private func render(_ json: JSONValue, fallbackSeed: Int?) {
        sceneClockOffset = 0
        // A new document replaces whatever the steers had made of the old one.
        if json != currentSpecJSON {
            stopSteer()
            steeredJSON = nil
            steerShown = nil
        }
        currentSpecJSON = json
        guard let data = try? JSONEncoder().encode(json) else { return }
        // Sequence envelope? Route to the timeline player — it carries no
        // top-level layers, so without this check it would misroute to the
        // classic/thumb path (which is why sequence channels used to break).
        if let seq = try? JSONDecoder().decode(SequenceSubset.self, from: data),
           SequenceSubset.isSequenceDocument(format: seq.format),
           !seq.segments.isEmpty {
            isClassicSpec = false
            startSequence(seq, fallbackSeed: fallbackSeed)
            return
        }
        stopSequence()
        guard let spec = try? JSONDecoder().decode(SpecSubset.self, from: data) else {
            stopKeyframes()
            // Not a schema spec (e.g. classic saver {"id":"warp"}). Savers
            // with a native port render locally; the rest stay on thumbs.
            isClassicSpec = true
            classicSaverId = (try? JSONDecoder().decode(ClassicIdProbe.self, from: data))?.id
            // Seed from the channel id, not the publish epoch: the field
            // survives re-publishes and matches the grid poster exactly.
            classicSeed = ClassicSaverKind.seed(forChannel: selectedChannelId ?? "")
            compiledScene = []
            setGround(nil, seed: 0)
            return
        }
        // A valid schema spec clears the classic flag (re-publish scenario).
        isClassicSpec = false
        classicSaverId = nil
        let seed = spec.seed ?? fallbackSeed ?? 0
        // Snapshots repeat the document. A timed scene already being driven
        // keeps its clock and its current frame: recompiling the base here
        // would flash the un-keyed scene, and restarting would rewind it.
        liveSeed = seed
        if isDrivingKeyframes(json, seed: seed) { return }
        if steeredJSON != nil { return }   // a steered scene keeps its steers on a repeat
        compiledScene = spec.compile(seed: seed, budget: sceneBudget)
        setGround(spec, seed: seed)
        complexityCap = SceneComplexity.precap(for: compiledScene, renderClass: renderClass)
        startKeyframes(json, seed: seed)
    }

    // MARK: Sequence playback

    /// The active idle-sequence, when the channel publishes one. Segments
    /// advance on a wall-clock timeline; each segment compiles into the same
    /// compiledScene the tier renderers already draw.
    private(set) var activeSequence: SequenceSubset?
    private var sequenceEpoch: Date?
    /// The clicker (compile.ts SequenceInstance): a `sequence.segment` steer
    /// to segment n moves the clock to n's start (by moving `sequenceEpoch`)
    /// and releases every `advance: 'input'` hold before n.
    private(set) var sequenceReleasedBelow = 0
    /// The cue last acted on. The server re-sends the whole track with every
    /// steer, so an unchanged cue must not rewind the segment again.
    private var lastSegmentCue: JSONValue?
    /// The host seed the sequence mounted with, for a cue's re-render.
    private var sequenceFallbackSeed: Int?
    private var sequenceTask: Task<Void, Never>?
    /// Bumps on every live scene message (publish, recall, scheduled entry):
    /// part of the renderer identity, so a new scene dissolves in.
    private(set) var sceneRevision = 0
    /// How long that dissolve takes (0 = a cut).
    private(set) var sceneCrossfade: TimeInterval = SceneTransition.defaultSeconds

    /// The scene being replaced, still drawing (and animating) UNDER the
    /// incoming one until the dissolve ends. A renderer SwiftUI is removing
    /// stops drawing at once, so a plain `.transition(.opacity)` dissolved
    /// through black (measured on the simulator: the old scene went to black
    /// in one frame, the new one rose from it). Native tiers only.
    struct OutgoingScene {
        let id: Int
        let layers: [CompiledLayer]
        let background: SpecSubset.Background?
        let ghosting: Double
        let seed: Int
        /// Seconds it had been running, so the copy carries on from there.
        let elapsed: TimeInterval
        /// Drawn over a bed, so see-through, as the live renderer paints it.
        let transparent: Bool
        /// The bed itself, kept only when the whole sequence is being replaced
        /// (within one sequence the live bed carries on underneath).
        let bed: Bed?

        struct Bed {
            let layers: [CompiledLayer]
            let background: SpecSubset.Background?
            let ghosting: Double
            let seed: Int
            let elapsed: TimeInterval
        }
    }
    private(set) var outgoing: OutgoingScene?
    private(set) var outgoingOpacity: Double = 1
    private var outgoingTask: Task<Void, Never>?
    private var outgoingSerial = 0
    /// When the on-screen scene renderer, and the bed under it, last mounted:
    /// their clocks start there.
    private var rendererMountedAt = Date()
    private var bedMountedAt = Date()

    private func endCrossfade() {
        outgoingTask?.cancel()
        outgoingTask = nil
        outgoing = nil
    }

    /// Keep what is on screen drawing under whatever replaces it, for `seconds`.
    private func beginCrossfade(seconds: TimeInterval, withBed: Bool = true) {
        endCrossfade()
        let now = Date()
        // Whatever replaces this scene mounts a fresh renderer: its clock starts now.
        defer { rendererMountedAt = now }
        guard seconds > 0, !compiledScene.isEmpty, !isClassicSpec,
              effectiveTier == .t3 || effectiveTier == .t2 else { return }
        outgoingSerial &+= 1
        let bed = hasBed && withBed ? OutgoingScene.Bed(layers: bedScene, background: bedBackground, ghosting: bedGhosting,
                                            seed: bedSeed, elapsed: now.timeIntervalSince(bedMountedAt) + bedClockOffset) : nil
        outgoing = OutgoingScene(id: outgoingSerial, layers: compiledScene, background: specBackground,
                                 ghosting: specGhosting, seed: specSeed, elapsed: now.timeIntervalSince(rendererMountedAt) + sceneClockOffset,
                                 transparent: hasBed, bed: bed)
        outgoingOpacity = 1
        let serial = outgoingSerial
        outgoingTask = Task { @MainActor [weak self] in
            // Opaque and replaced by an opaque scene, the copy holds at full
            // opacity under it: a true crossfade. When the incoming scene is
            // see-through (over a bed) it must fade out too, or it would pop
            // off at the end. The incoming state is settled by now.
            if self?.hasBed == true {
                try? await Task.sleep(for: .milliseconds(30))
                guard !Task.isCancelled else { return }
                withAnimation(.easeInOut(duration: seconds)) { self?.outgoingOpacity = 0 }
            }
            try? await Task.sleep(for: .seconds(seconds + 0.15))
            guard !Task.isCancelled, self?.outgoingSerial == serial else { return }
            self?.outgoing = nil
        }
    }

    /// Two renderers are alive while one dissolves into the other: keep it
    /// short on the oldest hardware we support.
    nonisolated static func crossfadeSeconds(_ transition: SceneTransition?, renderClass: RenderClass) -> TimeInterval {
        let want = SceneTransition.seconds(for: transition)
        return renderClass == .legacy ? min(want, 0.4) : want
    }

    /// Key of the on-screen segment — the player crossfades on change.
    private(set) var sequenceSegmentKey: String?
    /// Crossfade duration entering the current segment (0 = hard cut).
    private(set) var sequenceCrossfade: TimeInterval = 0
    /// The sequence's bed, compiled once: drawn under every segment on its
    /// own clock, which never resets at a segment boundary. Empty = no bed.
    private(set) var bedScene: [CompiledLayer] = []
    private(set) var bedBackground: SpecSubset.Background?
    private(set) var bedGhosting: Double = 0
    private(set) var bedSeed: Int = 0
    /// Seconds the on-screen scene's own clock had run when its renderer
    /// mounted (a segment entered mid-way), and the bed's.
    private(set) var sceneClockOffset: TimeInterval = 0
    private(set) var bedClockOffset: TimeInterval = 0
    /// The grain seed: a sequence-level finish keeps the sequence's seed
    /// across segments (compile.ts `frameFinishSeed`).
    private(set) var finishSeed: Int = 0
    /// The live scene's publish time (ms), the origin of the channel's shared
    /// clock — what `sync: 'epoch'` sequences anchor to.
    private(set) var channelEpochMs: Int?
    /// Server clock − device clock (s), from the snapshot's `now`.
    private var serverSkew: TimeInterval = 0
    /// Time asleep, kept beside the epoch (idle-server channel-clock.ts): a
    /// sleep keeps its place on the shared clock instead of moving the epoch.
    private(set) var channelPause = ChannelPause()
    /// When this screen saw the channel fall asleep (device clock).
    private var sleepBeganAt: Date?

    /// The pause fields beside the channel epoch. Missing = no pause.
    struct ChannelPause: Equatable, Sendable {
        /// Total time asleep since the epoch (ms).
        var pausedMs: Int?
        /// While asleep: when the sleep began (server ms).
        var sleptAt: Int?
        /// The playhead (channel time, phase 8b). A new epoch drops it, as `rebased` does.
        var playhead: Playhead?

        init(pausedMs: Int? = nil, sleptAt: Int? = nil, playhead: Playhead? = nil) {
            self.pausedMs = pausedMs
            self.sleptAt = sleptAt
            self.playhead = playhead
        }

        /// The pause after a message that may carry a new epoch (the site's
        /// `rebaseEpoch`): a new epoch has no pause behind it, and asleep its
        /// clock stands frozen at the epoch itself. Same or no epoch: unchanged.
        func rebased(from prevEpoch: Int?, to epoch: Int?, sleeping: Bool) -> ChannelPause {
            guard let epoch, epoch != prevEpoch else { return self }
            return ChannelPause(sleptAt: sleeping ? epoch : nil)
        }
    }

    private func rebaseEpoch(_ epoch: Int?) {
        channelPause = channelPause.rebased(from: channelEpochMs, to: epoch, sleeping: sleeping)
        if let epoch { channelEpochMs = epoch }
    }

    /// After a wake, an epoch-synced sequence that played on behind the
    /// sleeping card picks up where it paused: its clock moves on by the time
    /// asleep, which is off the channel's shared clock.
    private func resumeSequence(after asleep: TimeInterval) {
        guard asleep > 0, let seq = activeSequence, seq.sync == "epoch",
              let epoch = sequenceEpoch else { return }
        let resumed = epoch.addingTimeInterval(asleep)
        sequenceEpoch = resumed
        if hasBed { bedMountedAt = bedMountedAt.addingTimeInterval(asleep) }
        sequenceTask?.cancel()
        applySegment(seq, at: Date().timeIntervalSince(resumed), fallbackSeed: sequenceFallbackSeed, advancing: false)
        scheduleSequenceAdvance(fallbackSeed: sequenceFallbackSeed)
    }
    /// True while the active sequence has a bed (even one with no layers —
    /// its ground alone still replaces every segment's background).
    private(set) var hasBed = false

    private func startSequence(_ seq: SequenceSubset, fallbackSeed: Int?) {
        // WS snapshots repeat the document — restart only on real change.
        guard seq != activeSequence else { return }
        sequenceTask?.cancel()
        activeSequence = seq
        sequenceReleasedBelow = 0
        lastSegmentCue = nil
        sequenceFallbackSeed = fallbackSeed
        // `sync: 'epoch'` starts the clock where the channel's shared clock
        // is (every screen in the room on one segment); `mount` at 0.
        let baseT = Self.sequenceBaseT(seq, epochMs: channelEpochMs, now: Date().addingTimeInterval(serverSkew),
                                       pause: channelPause)
        sequenceEpoch = Date().addingTimeInterval(-baseT)
        // Mounted asleep, at the frozen clock: only the time from here to the
        // wake is time this sequence must give back.
        if sleeping { sleepBeganAt = Date() }
        if let bed = seq.bed {
            bedSeed = seq.bedSeed(fallback: fallbackSeed ?? 42)
            bedClockOffset = baseT
            bedScene = bed.compile(seed: bedSeed, budget: sceneBudget)
            bedBackground = bed.background
            bedGhosting = bed.ghosting ?? 0
            if !hasBed { bedMountedAt = sequenceEpoch ?? Date() }
            hasBed = true
        } else {
            clearBed()
        }
        sceneClock = nil
        bedClock = nil
        applySegment(seq, at: baseT, fallbackSeed: fallbackSeed, advancing: false)
        scheduleSequenceAdvance(fallbackSeed: fallbackSeed)
        // Opened on a paused or slowed clock: follow it from the first frame.
        if channelPause.playhead != nil { followPlayhead() }
    }

    /// Seconds already elapsed on a `sync: 'epoch'` sequence's shared clock
    /// (the site's `sequenceBaseT`): `now − epoch − pausedMs`, standing at
    /// `sleptAt` while asleep, wrapped into the lap when it loops, never
    /// negative; 0 for `mount` or without an epoch. Time asleep is not on the
    /// shared clock (idle-server channel-clock.ts), so a screen opened during
    /// or after a sleep lands where the open ones paused and resumed.
    nonisolated static func sequenceBaseT(_ seq: SequenceSubset, epochMs: Int?, now: Date,
                                          pause: ChannelPause = ChannelPause()) -> TimeInterval {
        guard seq.sync == "epoch", let epochMs else { return 0 }
        var elapsed = channelElapsedMs(epochMs: epochMs, nowMs: now.timeIntervalSince1970 * 1000, pause: pause) / 1000
        if seq.loop == true {
            var lap: TimeInterval = 0
            for seg in seq.segments { guard let d = seg.duration else { break }; lap += d / 1000 }
            if lap > 0 { elapsed = elapsed.truncatingRemainder(dividingBy: lap) }
        }
        return elapsed
    }

    /// Ms of channel time since the epoch, as the server reckons it (idle-server
    /// `src/channel-clock.ts` `channelElapsed`, ported exactly and held to its
    /// output by `ChannelClockParityTests`): wall time minus the time asleep,
    /// standing at `sleptAt` while asleep, and from the playhead's anchor at its
    /// rate once one is set.
    nonisolated static func channelElapsedMs(epochMs: Int, nowMs: Double, pause: ChannelPause) -> Double {
        let done = Double(max(0, pause.pausedMs ?? 0))
        let current = pause.sleptAt.map { max(0, nowMs - Double($0)) } ?? 0
        let pausedTotal = done + current
        guard let p = pause.playhead else { return max(0, nowMs - Double(epochMs) - pausedTotal) }
        let awake = max(0, nowMs - p.at - (pausedTotal - p.paused))
        return max(0, p.t + p.rate * awake)
    }

    // MARK: The playhead (channel time, phase 8b)

    /// The playhead's clocks for the renderers on screen: nil = their own
    /// clocks from mount (no playhead, exactly as before).
    private(set) var sceneClock: SceneClock?
    private(set) var bedClock: SceneClock?

    /// The rate the shared clock runs at now: 0 asleep or paused.
    var playheadRate: Double { sleeping ? 0 : (channelPause.playhead?.rate ?? 1) }

    /// Where the active sequence is on the shared clock now.
    private func sharedSequenceT(_ seq: SequenceSubset, at now: Date = Date()) -> TimeInterval {
        Self.sequenceBaseT(seq, epochMs: channelEpochMs, now: now.addingTimeInterval(serverSkew), pause: channelPause)
    }

    /// Put the sequence where the shared clock says and run its renderers at
    /// the clock's rate: a seek lands on its segment, a pause holds the frame
    /// (no segment advance, no keyframe or morph drivers), a rate scales the
    /// renderers and the segment timing. Called when the playhead moves, and
    /// on sleep and wake while one is set.
    private func followPlayhead() {
        guard channelPause.playhead != nil, let seq = activeSequence, seq.sync == "epoch",
              channelEpochMs != nil else {
            sceneClock = nil
            bedClock = nil
            return
        }
        let now = Date()
        let T = sharedSequenceT(seq, at: now)
        let rate = playheadRate
        sequenceTask?.cancel()
        applySegment(seq, at: T, fallbackSeed: sequenceFallbackSeed, advancing: false)
        sceneClock = SceneClock(anchor: now, t: sceneClockOffset, rate: rate)
        bedClock = hasBed ? SceneClock(anchor: now, t: T, rate: rate) : nil
        if rate > 0 {
            scheduleSequenceAdvance(fallbackSeed: sequenceFallbackSeed)
        } else {
            // Held: nothing on the segment's own wall-clock drivers moves either.
            stopKeyframes()
            stopMorph()
        }
    }

    private func stopSequence() {
        sequenceTask?.cancel()
        sequenceTask = nil
        stopMorph()
        activeSequence = nil
        sequenceEpoch = nil
        sequenceReleasedBelow = 0
        lastSegmentCue = nil
        sequenceSegmentKey = nil
        sequenceCrossfade = 0
        sequenceWipe = nil
        // The playhead's clocks belong to the sequence: the scene that replaces it runs on its own.
        sceneClock = nil
        bedClock = nil
        clearBed()
    }

    private func clearBed() {
        bedScene = []
        bedBackground = nil
        bedGhosting = 0
        hasBed = false
    }

    /// The wipe in flight entering the current segment, if that is how it
    /// arrived (nil for every other crossing).
    private(set) var sequenceWipe: SequenceSubset.Wipe?
    /// When that wipe began and how long it runs (the authored `dur`).
    private(set) var sequenceWipeStart = Date()
    private(set) var sequenceWipeDuration: TimeInterval = 0

    /// `advancing` is a step to the next segment of the sequence already on
    /// screen; the first segment of a new sequence is dissolved in by the scene
    /// message (or the channel change) that started it.
    private func applySegment(_ seq: SequenceSubset, at T: TimeInterval, fallbackSeed: Int?,
                              advancing: Bool = true, wrapped forceWrap: Bool = false) {
        stopKeyframes()
        stopMorph()
        let resolved = seq.resolve(at: T, releasedBelow: sequenceReleasedBelow)
        let index = resolved.index
        let segment = seq.segments[index]
        // The crossing is the OUTGOING segment's transition (web parity).
        let crossing = seq.crossing(into: index, wrapped: index == 0 && (forceWrap || seq.hasWrapped(at: T)))
        var dissolve: TimeInterval = 0
        var wipe: SequenceSubset.Wipe?
        switch crossing {
        case .fade(let seconds): dissolve = seconds
        case .wipe(let w, let seconds): dissolve = seconds; wipe = w
        case .cut, .morph: break
        }
        // Two renderers overlap during a dissolve: same cap as a scene message.
        let remaining = max(0, dissolve - resolved.localT)
        sequenceCrossfade = renderClass == .legacy ? min(remaining, 0.4) : remaining
        sequenceWipe = remaining > 0 ? wipe : nil
        sequenceWipeStart = Date().addingTimeInterval(-resolved.localT)
        sequenceWipeDuration = renderClass == .legacy ? min(dissolve, 0.4) : dissolve
        if sequenceWipe != nil {
            // Done sweeping: drop the mask so it stops animating.
            let key = segment.key ?? "segment-\(index)"
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(remaining + 0.2))
                if self?.sequenceSegmentKey == key { self?.sequenceWipe = nil }
            }
        }
        let nextKey = segment.key ?? "segment-\(index)"
        if advancing, sequenceSegmentKey != nil, sequenceSegmentKey != nextKey, sequenceCrossfade > 0 {
            beginCrossfade(seconds: sequenceCrossfade, withBed: false)
        }
        sequenceSegmentKey = nextKey
        // Entities render with the morph chain root's seed (sequence.ts
        // `segmentRenderSeed`), so a chain of twins never re-seats.
        let seed = seq.renderSeed(index, fallback: fallbackSeed ?? 0)
        let scene = segment.scene
        let entered = Date().addingTimeInterval(-resolved.localT)
        // Entered mid-segment (an epoch joiner, a reconnect): the renderer's
        // clock starts at the segment's local time, as the web's child does.
        sceneClockOffset = resolved.localT
        if case .morph(let from, let seconds, let text) = crossing, resolved.localT < seconds,
           seq.rawScenes.indices.contains(from), seq.rawScenes.indices.contains(index) {
            setGround(scene, seed: seed)
            if hasBed { specBackground = nil; specGhosting = 0 }
            specFinish = seq.finish ?? scene.finish
            if seq.finish != nil { finishSeed = seq.seed ?? fallbackSeed ?? 42 }
            startMorph(seq, from: from, into: index, seconds: seconds, text: text, seed: seed, entered: entered)
            complexityCap = SceneComplexity.precap(for: compiledScene + bedScene, renderClass: renderClass)
            return
        }
        compiledScene = scene.compile(seed: seed, budget: sceneBudget)
        // Over a bed, a segment paints transparently: the bed owns the
        // ground, and a smear needs an opaque ground to decay into.
        setGround(scene, seed: seed)
        if hasBed { specBackground = nil; specGhosting = 0 }
        specFinish = seq.finish ?? scene.finish
        if seq.finish != nil { finishSeed = seq.seed ?? fallbackSeed ?? 42 }
        complexityCap = SceneComplexity.precap(for: compiledScene + bedScene, renderClass: renderClass)
        // A segment's own keyframes run on its local clock (from 0 at entry).
        if seq.rawScenes.indices.contains(index) {
            startKeyframes(seq.rawScenes[index], seed: seed, epoch: entered)
        }
    }

    // MARK: Morph — a lerp between structural twins

    private var morphTask: Task<Void, Never>?

    private func stopMorph() {
        morphTask?.cancel()
        morphTask = nil
    }

    /// Drive a morph into `index` (compile.ts SequenceInstance): each tick the
    /// outgoing scene (resolved on its own clock, `duration + localT`) and
    /// the incoming one (at `localT`) are lerped at `easeSmooth(localT / dur)`
    /// and compiled with the chain root's seed, so every entity keeps its
    /// place; `text: crossfade | dip` paints differing words twice. When the
    /// window closes the incoming segment takes over, keyframes and all.
    private func startMorph(_ seq: SequenceSubset, from: Int, into index: Int, seconds: TimeInterval,
                            text: String, seed: Int, entered: Date) {
        let outDur = (seq.segments[from].duration ?? 0) / 1000
        let rawA = seq.rawScenes[from], rawB = seq.rawScenes[index]
        let twoPass = text == "crossfade" || text == "dip"
        let frame = { [weak self] (localT: TimeInterval) -> Bool in
            guard let self else { return false }
            let k = SpecTimeline.easeSmooth(localT / seconds)
            let a = SpecTimeline.resolve(rawA, at: (outDur + localT) * 1000)
            let b = SpecTimeline.resolve(rawB, at: localT * 1000)
            let lerped = SpecTimeline.lerpSpec(SpecTimeline.withoutTimeline(a), SpecTimeline.withoutTimeline(b), k)
            guard var layers = Self.compileJSON(lerped, seed: seed, budget: self.sceneBudget) else { return false }
            if twoPass { MorphText.applyCrossfade(&layers, from: a, to: b, lerped: lerped, k: k, dip: text == "dip") }
            self.compiledScene = layers
            // The ground glides with the foreground (no bed owns it).
            if !self.hasBed, let spec = Self.decodeSpec(lerped) { self.specBackground = spec.background }
            return true
        }
        _ = frame(Date().timeIntervalSince(entered))
        morphTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let localT = Date().timeIntervalSince(entered)
                if localT >= seconds {
                    // The window closed: the incoming segment, on its own clock.
                    self.compiledScene = seq.segments[index].scene.compile(seed: seed, budget: self.sceneBudget)
                    self.morphTask = nil
                    self.startKeyframes(rawB, seed: seed, epoch: entered)
                    return
                }
                guard frame(localT) else { return }
                try? await Task.sleep(for: .seconds(self.keyframeInterval))
            }
        }
    }

    /// A raw scene compiled the way a decoded one is; nil when it no longer decodes.
    nonisolated static func compileJSON(_ json: JSONValue, seed: Int,
                                        budget: (layers: Int, entities: Int)) -> [CompiledLayer]? {
        decodeSpec(json)?.compile(seed: seed, budget: budget)
    }

    nonisolated static func decodeSpec(_ json: JSONValue) -> SpecSubset? {
        guard let data = try? JSONEncoder().encode(json) else { return nil }
        return try? JSONDecoder().decode(SpecSubset.self, from: data)
    }

    private func scheduleSequenceAdvance(fallbackSeed: Int?) {
        sequenceTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let seq = self.activeSequence,
                      let epoch = self.sequenceEpoch else { return }
                // With a playhead the sequence runs on the shared clock, at its rate (phase 8b).
                let steered = self.channelPause.playhead != nil && seq.sync == "epoch"
                let rate = steered ? self.playheadRate : 1
                guard rate > 0 else { return }
                let now = steered ? self.sharedSequenceT(seq) : Date().timeIntervalSince(epoch)
                // A durationless tail with no loop holds forever; an
                // `advance: 'input'` hold waits for the clicker.
                guard let wait = seq.nextBoundary(after: now, releasedBelow: self.sequenceReleasedBelow) else { return }
                try? await Task.sleep(for: .seconds(wait / rate + 0.02))
                guard !Task.isCancelled else { return }
                self.applySegment(seq, at: steered ? self.sharedSequenceT(seq) : Date().timeIntervalSince(epoch),
                                  fallbackSeed: fallbackSeed)
                if steered {
                    // The new segment's renderer starts at its own local time, on the shared clock's rate.
                    self.sceneClock = SceneClock(anchor: Date(), t: self.sceneClockOffset, rate: rate)
                }
            }
        }
    }

    /// The deltas a scene MOUNTS with (live-track.ts `mountDeltas`): every
    /// delta but a publish's own (`fromPublish`), which glides in after.
    nonisolated static func mountDeltas(_ track: JSONValue?) -> [(path: String, value: JSONValue)]? {
        guard case .object(let t)? = track, let raw = t["deltas"]?.array, !raw.isEmpty else { return nil }
        return raw.compactMap { item in
            guard case .object(let d) = item, let path = d["path"]?.string, let value = d["value"],
                  d["fromPublish"] != .bool(true) else { return nil }
            return (path, value)
        }
    }

    /// A snapshot whose track still carries a publish's glide mounts at the
    /// spec plus the other deltas, not at the resolved end state; nil otherwise.
    nonisolated static func publishMount(_ scene: JSONValue?, track: JSONValue?) -> JSONValue? {
        guard case .object(let s)? = scene, let spec = s["spec"]?.normalizedSpec(),
              case .object(let root) = spec, root["layers"] != nil,
              case .object(let t)? = track, let raw = t["deltas"]?.array,
              raw.contains(where: { if case .object(let d) = $0 { return d["fromPublish"] == .bool(true) } else { return false } }),
              let mount = mountDeltas(track) else { return nil }
        return SpecTimeline.applyDeltas(spec, mount)
    }

    /// The track's `sequence.segment` cue, if it has one.
    nonisolated static func segmentCue(_ track: JSONValue?) -> JSONValue? {
        guard case .object(let t)? = track, let raw = t["deltas"]?.array else { return nil }
        return raw.last { item in
            if case .object(let d) = item { return d["path"]?.string == "sequence.segment" && d["value"]?.number != nil }
            return false
        }
    }

    /// The clicker (compile.ts SequenceInstance `applyTrack`): land the
    /// sequence at the cued segment's start — its `life.enter` build replays —
    /// and keep running on the timer from there, every hold before it
    /// released. Holds at and after it stay armed, so a step back re-arms
    /// the ones in between. A mount carrying a kept cue lands the same way.
    private func applySegmentCue(_ track: JSONValue?) {
        guard let seq = activeSequence, let cue = Self.segmentCue(track), cue != lastSegmentCue,
              case .object(let d) = cue, let value = d["value"]?.number else { return }
        lastSegmentCue = cue
        let index = max(0, min(seq.segments.count - 1, Int(min(Double(seq.segments.count - 1), max(0, value.rounded())))))
        let start = seq.segmentStart(index)
        sequenceReleasedBelow = index
        sequenceEpoch = Date().addingTimeInterval(-start)
        if sleeping { sleepBeganAt = Date() }
        sequenceTask?.cancel()
        // A cue back to 0 under loop is the jump a lap wrap makes: it plays
        // the last segment's transition, as the wrap does.
        applySegment(seq, at: start, fallbackSeed: sequenceFallbackSeed, advancing: true,
                     wrapped: seq.loop == true && index == 0 && seq.segments.count > 1)
        scheduleSequenceAdvance(fallbackSeed: sequenceFallbackSeed)
    }

    // MARK: Live steering (`track`)

    /// The live scene as steering has left it (JSON), and the frame on screen
    /// while a glide runs toward it. Nil until the first steer.
    private var steeredJSON: JSONValue?
    private var steerShown: JSONValue?
    private var steerTask: Task<Void, Never>?
    private var liveSeed = 0

    private func stopSteer() {
        steerTask?.cancel()
        steerTask = nil
    }

    /// A steer reached the channel (compile.ts `applyTrack`): the whole track's
    /// deltas applied to what is on screen, glided to over the longest delta's
    /// `dur` with the ease of that delta when it is a steer ease (`in` / `out`
    /// / `spring`), else smooth. A timeline scene takes the steer into its
    /// base and keeps its clock. Sequences and classic savers steer elsewhere.
    func applyLiveTrack(_ track: JSONValue?) {
        if isClassicSpec {
            liveClassicParams = Self.trackParams(from: track.map { .object(["track": $0]) })
            if timeline == .live { classicParams = liveClassicParams }
            return
        }
        if activeSequence != nil {
            if timeline == .live { applySegmentCue(track) }
            return
        }
        guard timeline == .live, activeSequence == nil, let base = steeredJSON ?? currentSpecJSON,
              case .object(let t)? = track, let raw = t["deltas"]?.array else { return }
        if SpecTimeline.hasTimeline(base) { armTimelineSteers(raw, on: base); return }
        var deltas: [(path: String, value: JSONValue)] = []
        var glide = 0.0, ease: String?
        for item in raw {
            guard case .object(let d) = item, let path = d["path"]?.string, let value = d["value"] else { continue }
            deltas.append((path, value))
            let dur = d["dur"]?.number ?? 1000
            if dur > glide || deltas.count == 1 {
                glide = max(glide, dur)
                ease = d["ease"]?.string.flatMap { SpecTimeline.steerEases.contains($0) ? $0 : nil }
            }
        }
        guard !deltas.isEmpty else { return }
        let target = SpecTimeline.applyDeltas(base, deltas)
        guard target != base else { return }
        steeredJSON = target
        let seed = liveSeed
        stopSteer()
        let from = steerShown ?? base
        let began = Date()
        let frame = { [weak self] (k: Double) -> Bool in
            guard let self else { return false }
            let shown = k >= 1 ? target : SpecTimeline.lerpSpec(from, target, SpecTimeline.easeGlide(ease, k))
            guard let data = try? JSONEncoder().encode(shown),
                  let spec = try? JSONDecoder().decode(SpecSubset.self, from: data) else { return false }
            self.steerShown = shown
            self.compiledScene = spec.compile(seed: seed, budget: self.sceneBudget)
            self.setGround(spec, seed: seed)
            return true
        }
        guard glide > 0 else { _ = frame(1); return }
        _ = frame(0)
        steerTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let k = Date().timeIntervalSince(began) * 1000 / glide
                guard frame(min(1, k)), k < 1 else { self.steerTask = nil; return }
                try? await Task.sleep(for: .seconds(self.keyframeInterval))
            }
        }
    }

    /// Steers on a timeline scene follow the steering rule (compile.ts
    /// `overrideAuthored`): one steer per field (the last delta for it), each
    /// armed once — a re-sent track does not re-arm a hold the timeline has
    /// already taken back — gliding in from the value on screen.
    private func armTimelineSteers(_ raw: [JSONValue], on authored: JSONValue) {
        guard let epoch = keyframeEpoch else { return }
        let now = Date().timeIntervalSince(epoch) * 1000
        let shown = keyframeShown ?? authored
        var latest: [(path: String, id: String, value: JSONValue, dur: Double, ease: String?)] = []
        for item in raw {
            guard case .object(let d) = item, let p = d["path"]?.string, let value = d["value"],
                  let path = SpecTimeline.canonicalPath(SpecTimeline.withoutTimeline(authored), p) else { continue }
            latest.removeAll { $0.path == path }
            let id = "\(d["t"]?.number ?? 0)|\((try? String(data: JSONEncoder().encode(value), encoding: .utf8)) ?? "")"
            latest.append((path, id, value, d["dur"]?.number ?? 1000,
                           d["ease"]?.string.flatMap { SpecTimeline.steerEases.contains($0) ? $0 : nil }))
        }
        // The batch glides on one curve, the longest delta's.
        let glide = latest.map(\.dur).max() ?? 1000
        let batchEase = latest.first { $0.dur == glide }?.ease
        for s in latest where seenSteers[s.path] != s.id {
            seenSteers[s.path] = s.id
            keyframeOverrides[s.path] = SpecTimeline.Override(
                spec: authored, path: s.path, from: glide > 0 ? SpecTimeline.read(shown, s.path) : s.value,
                to: s.value, now: now, glide: glide, ease: batchEase)
        }
        keyframeWake?()
    }

    // MARK: Keyframes (`timeline`)

    /// Drives a scene's `timeline`: re-resolves the authored JSON on the
    /// scene's own clock and recompiles when the resolved scene changes.
    /// Compiling is deterministic per seed, so every entity keeps its place
    /// across recompiles — the web's rebuild-on-structural-change, in effect.
    /// Ticks at the tier's rate only while a glide is in flight, and sleeps
    /// through holds until the next key.
    private var keyframeTask: Task<Void, Never>?
    /// What the driver is playing: the authored JSON and its seed.
    private var keyframeSource: (json: JSONValue, seed: Int)?
    /// Live steers held on the driven timeline, by index-form path, and which
    /// server steer each path last armed (`t|value`).
    private var keyframeOverrides: [String: SpecTimeline.Override] = [:]
    private var seenSteers: [String: String] = [:]
    /// The frame the driver last put on screen, and a nudge for its sleep.
    private var keyframeShown: JSONValue?
    private var keyframeWake: (() -> Void)?
    /// When the driven timeline's clock read 0.
    private var keyframeEpoch: Date?

    private func isDrivingKeyframes(_ json: JSONValue, seed: Int) -> Bool {
        guard keyframeTask != nil, let src = keyframeSource else { return false }
        return src.seed == seed && src.json == json
    }

    /// How often a glide is re-resolved: every frame on Canvas; the sprite
    /// tier rebinds its nodes in place (cached, tinted textures), at 12 Hz.
    var keyframeInterval: TimeInterval { effectiveTier == .t3 ? 1.0 / 60 : 1.0 / 12 }

    private func stopKeyframes() {
        keyframeTask?.cancel()
        keyframeTask = nil
        keyframeSource = nil
        keyframeWake?()
        keyframeWake = nil
        keyframeShown = nil
        keyframeOverrides = [:]
    }

    /// `epoch`: when the scene's clock read 0 (a segment entered earlier
    /// resumes its timeline where it is, not from the top).
    private func startKeyframes(_ source: JSONValue, seed: Int, epoch: Date = Date()) {
        if isDrivingKeyframes(source, seed: seed) { return }
        stopKeyframes()
        guard SpecTimeline.hasTimeline(source) else { return }
        keyframeSource = (source, seed)
        keyframeEpoch = epoch
        keyframeOverrides = [:]
        seenSteers = [:]
        keyframeTask = Task { [weak self] in
            var last: JSONValue?
            var slow = 0
            while !Task.isCancelled {
                guard let self else { return }
                let interval = self.keyframeInterval
                let t = Date().timeIntervalSince(epoch) * 1000
                var resolved = SpecTimeline.resolve(source, at: t)
                if !self.keyframeOverrides.isEmpty {
                    (resolved, self.keyframeOverrides) = SpecTimeline.applyOverrides(resolved, self.keyframeOverrides, at: t)
                }
                self.keyframeShown = resolved
                if resolved != last {
                    let began = Date()
                    guard self.applyKeyframe(resolved, seed: seed) else { return }
                    last = resolved
                    // A box that can't recompile inside one tick holds the
                    // scene where it is rather than falling behind its clock.
                    slow = Date().timeIntervalSince(began) > interval ? slow + 1 : 0
                    if slow >= 3 { return }
                }
                // A held steer animates on its own; otherwise sleep to the next key
                // (a new steer wakes the loop early).
                let next = self.keyframeOverrides.isEmpty ? SpecTimeline.nextChange(source, after: t) : t
                let wait = next.map { $0 <= t ? interval : Swift.max(interval, ($0 - t) / 1000) } ?? 3600
                await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                    let once = OnceFlag()
                    let fire = { if once.claim() { done.resume() } }
                    self.keyframeWake = fire
                    Task { try? await Task.sleep(for: .seconds(wait)); fire() }
                }
                self.keyframeWake = nil
            }
        }
    }

    /// The ground, smear, seed and finish of the scene now on screen.
    private func setGround(_ spec: SpecSubset?, seed: Int) {
        specBackground = spec?.background
        specGhosting = spec?.ghosting ?? 0
        specSeed = seed
        finishSeed = seed
        specFinish = spec?.finish
    }

    /// One resolved keyframe state on screen. False when it no longer decodes.
    private func applyKeyframe(_ json: JSONValue, seed: Int) -> Bool {
        guard let data = try? JSONEncoder().encode(json),
              let spec = try? JSONDecoder().decode(SpecSubset.self, from: data) else { return false }
        compiledScene = spec.compile(seed: seed, budget: sceneBudget)
        if !hasBed {
            specBackground = spec.background
            specGhosting = spec.ghosting ?? 0
        }
        if activeSequence?.finish == nil { specFinish = spec.finish }
        return true
    }

    // MARK: Tier reporting

    func watchdogDidTrigger() {
        guard !watchdogDowngraded else { return }
        watchdogDowngraded = true
        // Learn: this channel's scene was too heavy at the tier we just ran.
        // Next open starts at the downgraded tier instead of re-janking.
        if let id = selectedChannelId {
            tierCaps.record(effectiveTier, for: id)
        }
    }

    func reportThumbFailure() {
        thumbFailed = true
    }
}

// MARK: - Configuration

enum TVConfig {
    static let baseURL: String = {
        LaunchOptions.baseURL
    }()
}

/// A latch that lets exactly one of several racers resume a continuation.
private final class OnceFlag: @unchecked Sendable {
    private var used = false
    private let lock = NSLock()
    func claim() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if used { return false }
        used = true
        return true
    }
}

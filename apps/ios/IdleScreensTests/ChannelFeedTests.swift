import XCTest
@testable import IdleScreens

/// The feed's two judgement calls: which channel comes first, and which moments
/// of a channel's past are worth a swipe.
final class ChannelFeedOrderTests: XCTestCase {
    private func channel(_ id: String, steeredAt: Int?, sleeping: Bool = false,
                         access: String? = nil) -> PublicChannel {
        PublicChannel(channelId: id, label: nil, tags: nil, viewers: nil,
                      sleeping: sleeping, lastEventAt: steeredAt, access: access)
    }

    func testLatestUpdateComesFirst() {
        let feed = ChannelFeed.latestFirst([
            channel("old", steeredAt: 100), channel("new", steeredAt: 300), channel("mid", steeredAt: 200),
        ])
        XCTAssertEqual(feed.map(\.id), ["new", "mid", "old"])
    }

    /// A sleeping channel is a moon and a sentence. However recently it was
    /// touched, it must not be the first thing someone opening the app sees.
    func testSleepingChannelsGoToTheBack() {
        let feed = ChannelFeed.latestFirst([
            channel("asleep", steeredAt: 999, sleeping: true), channel("awake", steeredAt: 1),
        ])
        XCTAssertEqual(feed.map(\.id), ["awake", "asleep"])
    }

    /// A private channel gates every read. Without its token the page could
    /// only ever show a failure, so it is not offered at all.
    func testPrivateChannelsNeedAToken() {
        let channels = [channel("mine", steeredAt: 2, access: "private"),
                        channel("theirs", steeredAt: 3, access: "private"),
                        channel("open", steeredAt: 1, access: "public")]
        let feed = ChannelFeed.latestFirst(channels) { $0.id == "mine" }
        XCTAssertEqual(feed.map(\.id), ["mine", "open"])
    }

    /// The API's order is not guaranteed. A feed that reshuffles equal entries
    /// between refreshes loses your place.
    func testTiesAreStable() {
        let a = ChannelFeed.latestFirst([channel("b", steeredAt: 5), channel("a", steeredAt: 5)])
        let b = ChannelFeed.latestFirst([channel("a", steeredAt: 5), channel("b", steeredAt: 5)])
        XCTAssertEqual(a.map(\.id), ["a", "b"])
        XCTAssertEqual(a.map(\.id), b.map(\.id))
    }

    func testNeverSteeredSortsLast() {
        let feed = ChannelFeed.latestFirst([channel("never", steeredAt: nil), channel("once", steeredAt: 1)])
        XCTAssertEqual(feed.map(\.id), ["once", "never"])
    }
}

final class ChannelFeedStopsTests: XCTestCase {
    private func events(_ rows: [(id: Int, at: Double, sceneId: Int?)]) throws -> [ChannelEvent] {
        let body = rows.map {
            #"{"id":\#($0.id),"at":\#($0.at),"kind":"publish","sceneId":\#($0.sceneId.map(String.init) ?? "null")}"#
        }.joined(separator: ",")
        let data = #"{"events":[\#(body)],"hasMore":false}"#.data(using: .utf8)!
        return try JSONDecoder().decode(ChannelHistoryPage.self, from: data).events
    }

    /// The newest scene IS the live page. Meeting it again one swipe later
    /// reads as a bug, so history starts at the one before.
    func testTheLiveSceneIsNotAlsoAHistoryStop() throws {
        let stops = ChannelFeed.stops(from: try events([(1, 100, 10), (2, 200, 20), (3, 300, 30)]))
        XCTAssertEqual(stops.map(\.sceneId), [20, 10])
    }

    /// An overlay or a setParam has no frame to return to.
    func testOnlySceneBackedEventsBecomeStops() throws {
        let stops = ChannelFeed.stops(from: try events([(1, 100, 10), (2, 150, nil), (3, 200, 20), (4, 250, nil)]))
        XCTAssertEqual(stops.map(\.sceneId), [10])
    }

    /// A scene recalled or re-scheduled airs twice. The strip is a list of
    /// pictures, not of log lines — it appears once, at its latest airing.
    func testARepeatedSceneAppearsOnceAtItsLatestAiring() throws {
        let stops = ChannelFeed.stops(from: try events([(1, 100, 10), (2, 200, 20), (3, 300, 10), (4, 400, 30)]))
        XCTAssertEqual(stops.map(\.sceneId), [10, 20])
        XCTAssertEqual(stops.first?.event.at, 300)
    }

    func testOrderDoesNotDependOnTheServersOrder() throws {
        let stops = ChannelFeed.stops(from: try events([(3, 300, 30), (1, 100, 10), (2, 200, 20)]))
        XCTAssertEqual(stops.map(\.sceneId), [20, 10])
    }

    func testAChannelWithOneSceneHasNoPast() throws {
        XCTAssertTrue(ChannelFeed.stops(from: try events([(1, 100, 10)])).isEmpty)
        XCTAssertTrue(ChannelFeed.stops(from: []).isEmpty)
    }

    func testStopsAreCapped() throws {
        let many = (1...60).map { (id: $0, at: Double($0), sceneId: Optional($0)) }
        XCTAssertEqual(ChannelFeed.stops(from: try events(many), limit: 24).count, 24)
    }
}

/// Shapes captured from `GET /c/lobby/scene/182` on 2026-09-19.
final class RecordedSceneTests: XCTestCase {
    private func decode(_ json: String) throws -> RecordedScene {
        try JSONDecoder().decode(RecordedScene.self, from: json.data(using: .utf8)!)
    }

    func testSchemaSceneDecodesWithItsSeed() throws {
        let scene = try decode("""
        {"id":182,"seed":1980,"label":"Mandelbrot Engine III","publishedAt":1788000000000,"author":"curator",
         "spec":{"schemaVersion":1,"id":"mandelbrot","label":"Mandelbrot Engine III",
                 "layers":[{"count":10,"sprite":{"kind":"circle"}}]}}
        """)
        XCTAssertEqual(scene.seed, 1980)
        XCTAssertEqual(scene.label, "Mandelbrot Engine III")
        XCTAssertNotNil(scene.spec)
        XCTAssertNil(scene.classicSaverId)
    }

    /// `{"id":"warp"}` has no layers. It must surface as a classic saver, not
    /// as an empty schema scene that draws a black page.
    func testClassicSaverIsRecognised() throws {
        let scene = try decode(#"{"id":7,"seed":3,"spec":{"id":"warp"}}"#)
        XCTAssertNil(scene.spec)
        XCTAssertEqual(scene.classicSaverId, "warp")
        XCTAssertEqual(scene.label, "warp")
    }

    /// A sequence's still is the segment it spends longest in (ties go to the
    /// later one), not its opening — an ident opens dark and rests on its card.
    /// It is drawn natively only as a placeholder: the sequence itself goes to
    /// the web engine (NativeSupport).
    func testSequencePostersItsLongestSegment() throws {
        let scene = try decode("""
        {"id":9,"seed":1,"spec":{"format":"idle-sequence","id":"triptych","segments":[
          {"key":"dawn","duration":4,"scene":{"id":"dawn","label":"Dawn","layers":[{"count":3,"sprite":{"kind":"circle"}}]}},
          {"key":"noon","duration":9,"scene":{"id":"noon","layers":[{"count":3,"sprite":{"kind":"circle"}}]}},
          {"key":"dusk","duration":4,"scene":{"id":"dusk","layers":[{"count":3,"sprite":{"kind":"circle"}}]}}]}}
        """)
        XCTAssertEqual(scene.spec?.id, "noon")
        XCTAssertNil(scene.classicSaverId)
        XCTAssertTrue(scene.needsWebEngine)
    }
}

/// Which past scenes get the web engine. Only what the phone can merely
/// impersonate (the 3D aquarium): schema scenes re-render natively and match
/// the site, and a WebView per history page is the expensive path.
final class WebEngineHistoryTests: XCTestCase {
    private func decode(_ json: String) throws -> RecordedScene {
        try JSONDecoder().decode(RecordedScene.self, from: json.data(using: .utf8)!)
    }

    func testOnlyTheTankGoesToTheWebEngine() throws {
        let tank = try decode(#"{"id":1,"seed":1,"spec":{"id":"metaquarium","params":{"fishCount":3}}}"#)
        XCTAssertTrue(tank.needsWebEngine)
        XCTAssertTrue(tank.isTank)
        XCTAssertFalse(try decode(#"{"id":2,"seed":1,"spec":{"id":"warp"}}"#).needsWebEngine)
        let schema = try decode("""
        {"id":3,"seed":1,"spec":{"schemaVersion":1,"id":"x","label":"x","layers":[{"count":1,"sprite":{"kind":"circle"}}]}}
        """)
        XCTAssertFalse(schema.needsWebEngine, "a plain schema scene the native renderer draws faithfully")
        XCTAssertFalse(schema.isTank)
    }

    func testPinnedSceneRidesTheURLAndNothingElseDoes() {
        let base = URL(string: "https://idlescreens.com")!
        XCTAssertEqual(WebSceneView.sceneURL(baseURL: base, channelId: "fishtank", sceneId: 412).absoluteString,
                       "https://idlescreens.com/channel/fishtank?chrome=off&scene=412")
        XCTAssertEqual(WebSceneView.sceneURL(baseURL: base, channelId: "fishtank").absoluteString,
                       "https://idlescreens.com/channel/fishtank?chrome=off")
        XCTAssertEqual(WebSceneView.sceneURL(baseURL: base, channelId: "fishtank", sceneId: 0).absoluteString,
                       "https://idlescreens.com/channel/fishtank?chrome=off")
    }
}

/// The feed holds its page order still while the caller's list re-sorts under
/// it. A reorder under a paging scroll view left one channel on screen and a
/// different one selected — the visible one never started and sat frozen.
final class FeedOrderTests: XCTestCase {
    private func ch(_ id: String) -> PublicChannel {
        PublicChannel(channelId: id, label: nil, tags: nil, viewers: nil)
    }

    func testAReSortedListKeepsTheHeldOrder() {
        let resorted = [ch("c"), ch("a"), ch("b")]
        XCTAssertEqual(FeedOrder.arrange(resorted, by: ["a", "b", "c"]).map(\.id), ["a", "b", "c"])
    }

    func testNewChannelsJoinAtTheEndAndGoneOnesDrop() {
        let refreshed = [ch("new"), ch("b"), ch("a")]
        XCTAssertEqual(FeedOrder.arrange(refreshed, by: ["a", "gone", "b"]).map(\.id), ["a", "b", "new"])
    }

    func testAnEmptyOrderTakesTheListAsItComes() {
        XCTAssertEqual(FeedOrder.arrange([ch("x"), ch("y")], by: []).map(\.id), ["x", "y"])
    }
}

/// Which page the feed treats as the one you are watching. A pull to refresh
/// that put a new channel above the page you were on left that new channel on
/// screen and the old one selected: chrome over a black scene, no web view,
/// until you swiped away and back.
final class FeedSelectionTests: XCTestCase {
    func testThePageRunningChangesOnlyOnceTheNextHasLanded() {
        let pages = ["a", "b", "c"]
        XCTAssertEqual(FeedSelection.active("a", selected: "b", settled: nil, among: pages), "a",
                       "past halfway, still moving: the page being left keeps running")
        XCTAssertEqual(FeedSelection.active("a", selected: "b", settled: "a", among: pages), "a")
        XCTAssertEqual(FeedSelection.active("a", selected: "b", settled: "b", among: pages), "b")
    }

    func testAPageThatLeftTheFeedStopsRunningAtOnce() {
        XCTAssertEqual(FeedSelection.active("gone", selected: "b", settled: nil, among: ["b"]), "b")
        XCTAssertNil(FeedSelection.active("gone", selected: nil, settled: nil, among: []))
        XCTAssertEqual(FeedSelection.active("a", selected: "gone", settled: "gone", among: ["a"]), "a",
                       "settled on a page that has since left")
    }

    func testThePageOnScreenWinsOnceTheScrollIsAtRest() {
        XCTAssertEqual(FeedSelection.correction(selected: "old", settled: "new", among: ["new", "old"]), "new")
    }

    func testNothingToFixWhenTheyAgree() {
        XCTAssertNil(FeedSelection.correction(selected: "a", settled: "a", among: ["a", "b"]))
    }

    /// Mid-swipe, mid-pull or mid-scroll no page fills the screen, and a
    /// `select` on its way to its page must be left to land.
    func testNothingSettledMeansNoCorrection() {
        XCTAssertNil(FeedSelection.correction(selected: "a", settled: nil, among: ["a", "b"]))
    }

    /// A page that left the feed (hidden, dropped by a refresh) can still be
    /// the last one measured. Selecting it would make no page active at all.
    func testAPageThatLeftTheFeedIsNeverChosen() {
        XCTAssertNil(FeedSelection.correction(selected: "b", settled: "gone", among: ["a", "b"]))
    }

    func testANilSelectionTakesThePageOnScreen() {
        XCTAssertEqual(FeedSelection.correction(selected: nil, settled: "a", among: ["a"]), "a")
    }

    /// The scroll view reports nil while a pull drags the first page down.
    /// Taken as a position, every pull switched the page you were on off and on.
    func testAPullsNilPositionKeepsThePageYouAreOn() {
        XCTAssertEqual(FeedSelection.reported(nil, keeping: "here"), "here")
        XCTAssertEqual(FeedSelection.reported("next", keeping: "here"), "next")
    }

    func testAPageFillsTheViewportOnlyAtRest() {
        XCTAssertTrue(FeedSelection.fills(CGRect(x: 0, y: 0, width: 402, height: 874)))
        XCTAssertTrue(FeedSelection.fills(CGRect(x: 0, y: -0.33, width: 402, height: 874)))
        // Pulled down under the refresh spinner, or halfway through a swipe.
        XCTAssertFalse(FeedSelection.fills(CGRect(x: 0, y: 60, width: 402, height: 874)))
        XCTAssertFalse(FeedSelection.fills(CGRect(x: 0, y: -437, width: 402, height: 874)))
        // Not laid out yet.
        XCTAssertFalse(FeedSelection.fills(.zero))
    }

    func testRestoreKeepsTheWatchedChannelWhenItStillExists() {
        XCTAssertEqual(FeedSelection.restore(saved: "b", selected: "a", among: ["a", "b", "c"]), "b")
    }

    func testRestoreFallsBackWhenTheWatchedChannelLeft() {
        XCTAssertEqual(FeedSelection.restore(saved: "gone", selected: "c", among: ["a", "c"]), "c")
        XCTAssertEqual(FeedSelection.restore(saved: "b", selected: "gone", among: ["a", "c"],
                                             order: ["a", "b", "c"]), "c",
                       "the watched channel left: land on the next one")
        XCTAssertEqual(FeedSelection.restore(saved: "gone", selected: "gone", among: ["a", "c"]), "a")
        XCTAssertNil(FeedSelection.restore(saved: nil, selected: nil, among: []))
    }

    func testAListChangeLandsOnTheNextChannelWhenTheWatchedOneLeft() {
        XCTAssertEqual(FeedSelection.afterListChange(selection: "b", among: ["a", "c"],
                                                     order: ["a", "b", "c"]), "c")
        XCTAssertEqual(FeedSelection.afterListChange(selection: "c", among: ["a", "b"],
                                                     order: ["a", "b", "c"]), "b")
        XCTAssertEqual(FeedSelection.afterListChange(selection: "b", among: ["a", "b", "c"],
                                                     order: ["a", "b", "c"]), "b")
    }
}

/// The "On now" rail under "Your channels": it must never show a card the row
/// above already showed, which a key for the curated `default` channel made
/// happen on every Channels tab open.
final class ChannelFeedOnNowTests: XCTestCase {
    private func channel(_ id: String, sleeping: Bool = false) -> PublicChannel {
        PublicChannel(channelId: id, label: nil, tags: nil, viewers: nil,
                      sleeping: sleeping, lastEventAt: nil, access: nil)
    }

    func testOwnedDefaultIsExcludedFromOnNow() {
        let defaultChannel = channel("default")
        let rail = ChannelFeed.onNow(lead: [defaultChannel], following: [],
                                     watchedNow: [channel("math")], latest: [defaultChannel, channel("aurora")],
                                     owned: ["default", "aurora"])
        XCTAssertEqual(rail.map(\.id), ["math"])
    }

    func testLeadComesFirstWhenNotOwned() {
        let rail = ChannelFeed.onNow(lead: [channel("default")], following: [channel("f")],
                                     watchedNow: [channel("w")], latest: [channel("l")], owned: [])
        XCTAssertEqual(rail.map(\.id), ["default", "f", "w", "l"])
    }

    func testEachIdAppearsOnce() {
        let rail = ChannelFeed.onNow(lead: [channel("a")], following: [channel("a"), channel("b")],
                                     watchedNow: [channel("b")], latest: [channel("c")], owned: [])
        XCTAssertEqual(rail.map(\.id), ["a", "b", "c"])
    }

    func testSleepingChannelsAreDropped() {
        let rail = ChannelFeed.onNow(lead: [], following: [], watchedNow: [channel("asleep", sleeping: true)],
                                     latest: [channel("awake")], owned: [])
        XCTAssertEqual(rail.map(\.id), ["awake"])
    }

    func testRailIsCappedAtLimit() {
        let latest = (0..<20).map { channel("c\($0)") }
        let rail = ChannelFeed.onNow(lead: [], following: [], watchedNow: [], latest: latest, owned: [], limit: 14)
        XCTAssertEqual(rail.count, 14)
    }
}

final class ClockHoldTests: XCTestCase {
    func testMotionCarriesOnFromTheFrameItStoppedOn() {
        let t0 = Date(timeIntervalSince1970: 1_000)
        var hold = ClockHold()
        XCTAssertEqual(hold.date(t0), t0)
        hold.set(true, now: t0 + 5)
        XCTAssertEqual(hold.date(t0 + 9), t0 + 5, "held")
        hold.set(true, now: t0 + 9)
        hold.set(false, now: t0 + 15)
        XCTAssertEqual(hold.date(t0 + 15), t0 + 5, "no jump on release")
        XCTAssertEqual(hold.date(t0 + 18), t0 + 8)
    }
}

@MainActor
final class ScrollActivityTests: XCTestCase {
    func testMovingUntilTheLastScrollViewStops() {
        let activity = ScrollActivity(), outer = UUID(), inner = UUID()
        activity.set(outer, moving: true)
        activity.set(inner, moving: true)
        activity.set(outer, moving: false)
        XCTAssertTrue(activity.isScrolling)
        activity.set(inner, moving: false)
        XCTAssertFalse(activity.isScrolling)
    }

    func testAWaitIsBoundedForSomeoneWhoNeverStops() async {
        let activity = ScrollActivity()
        activity.set(UUID(), moving: true)
        let start = ContinuousClock.now
        await activity.settled(within: .milliseconds(120))
        XCTAssertTrue(activity.isScrolling)
        // The default limit is 4 s: under that, the one given was used.
        XCTAssertLessThan(ContinuousClock.now - start, .seconds(3))
    }
}

final class FeedTurnTests: XCTestCase {
    /// Turned and turned straight back: the size is the first one again, and
    /// the turn is still not over.
    func testNoSizeIsSettledMidTurn() {
        let upright = CGSize(width: 393, height: 852)
        XCTAssertFalse(FeedSelection.isTurning(anchored: nil, to: upright))
        XCTAssertFalse(FeedSelection.isTurning(anchored: upright, to: upright))
        XCTAssertTrue(FeedSelection.isTurning(anchored: FeedSelection.midTurn, to: upright))
    }
}

@MainActor
final class PictureStoreTests: XCTestCase {
    private func row(access: String? = nil, saver: String? = nil) -> PublicChannel {
        PublicChannel(channelId: "a", label: nil, tags: nil, viewers: nil, saverLabel: saver, access: access)
    }

    func testStillsAreHeldForPublicAndPrivateChannels() {
        XCTAssertTrue(PictureStore.holds(row(access: "private")))
        XCTAssertTrue(PictureStore.holds(row(access: "public")))
        XCTAssertTrue(PictureStore.holds(row()), "a stand-in still shows a cached picture")
        XCTAssertTrue(PictureStore.isPrivate(row(access: "private")))
        XCTAssertTrue(PictureStore.isPrivate(row()), "unknown access is stored as private")
        XCTAssertFalse(PictureStore.isPrivate(row(access: "public")))
    }

    /// The slim listing has no scene, only the saver's name.
    func testATankIsKnownByItsNameInTheSlimListing() {
        XCTAssertEqual(PictureStore.shape(of: row(saver: "metaquarium")), .upright)
        XCTAssertEqual(PictureStore.shape(of: row(saver: "Aurora")), .card)
    }

    func testAPictureIsAskedForAgainOnlyWhenTheChannelChanged() {
        XCTAssertTrue(PictureStore.isFresh(held: "10", isCurrent: true, age: 9_999, wanted: "10"))
        XCTAssertFalse(PictureStore.isFresh(held: "10", isCurrent: true, age: 0, wanted: "11"))
        XCTAssertTrue(PictureStore.isFresh(held: "10", isCurrent: false, age: 10, wanted: "10"))
        XCTAssertFalse(PictureStore.isFresh(held: "10", isCurrent: false, age: 301, wanted: "10"))
        XCTAssertTrue(PictureStore.isFresh(held: "a1b2c3d4.1.2", isCurrent: true, age: 0,
                                           wanted: "a1b2c3d4.1.2"))
        XCTAssertFalse(PictureStore.isFresh(held: "a1b2c3d4.1.2", isCurrent: true, age: 0,
                                            wanted: "a1b2c3d4.1.3"))
        XCTAssertFalse(PictureStore.stampCovers("9.1", wanted: "8.1"),
                       "a still version matches only when it is the same")
    }

    func testTheServerSaysWhichSceneAPictureIsOf() {
        XCTAssertTrue(PictureStore.isCurrent(card: "current", at: nil, wanted: 5))
        XCTAssertFalse(PictureStore.isCurrent(card: "previous", at: nil, wanted: 5))
        XCTAssertTrue(PictureStore.isCurrent(card: nil, at: nil, wanted: 5))
        XCTAssertTrue(PictureStore.isCurrent(card: "stored", at: "6", wanted: 5))
        XCTAssertFalse(PictureStore.isCurrent(card: "stored", at: "4", wanted: 5))
    }
}

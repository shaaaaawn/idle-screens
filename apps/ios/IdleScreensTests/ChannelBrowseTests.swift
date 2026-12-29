import XCTest
@testable import IdleScreens

final class ChannelBrowseTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 2_000_000_000)
    private var nowMs: Int { Int(now.timeIntervalSince1970 * 1000) }

    private func channel(_ id: String, label: String? = nil, tags: [String]? = nil, viewers: Int? = nil,
                         sleeping: Bool? = nil, lastEventAt: Int? = nil, saver: String? = nil,
                         steer: PublicChannel.Steer? = nil, protected: Bool? = nil) -> PublicChannel {
        PublicChannel(channelId: id, label: label, tags: tags, viewers: viewers, sleeping: sleeping,
                      lastEventAt: lastEventAt, saverLabel: saver, lastSteer: steer, isProtected: protected)
    }

    func testLiveMeansWatchedAndAwakeMostWatchedFirst() {
        let all = [channel("quiet"), channel("busy", viewers: 9), channel("some", viewers: 2),
                   channel("asleep", viewers: 5, sleeping: true)]
        XCTAssertEqual(ChannelBrowse.apply(.live, to: all, following: [], now: now).map(\.id), ["busy", "some"])
    }

    func testFreshIsTheLastWeekNewestFirst() {
        let day = 24 * 3600 * 1000
        let all = [channel("old", lastEventAt: nowMs - 8 * day), channel("yesterday", lastEventAt: nowMs - day),
                   channel("today", lastEventAt: nowMs - 1000), channel("never")]
        XCTAssertEqual(ChannelBrowse.apply(.fresh, to: all, following: [], now: now).map(\.id), ["today", "yesterday"])
    }

    func testFollowingOpenAndTagFilters() {
        let all = [channel("a", tags: ["ocean"], protected: true), channel("b", tags: ["ocean", "calm"]), channel("c")]
        XCTAssertEqual(ChannelBrowse.apply(.following, to: all, following: ["c", "gone"]).map(\.id), ["c"])
        XCTAssertEqual(ChannelBrowse.apply(.remixable, to: all, following: []).map(\.id), ["b", "c"])
        XCTAssertEqual(ChannelBrowse.apply(.tag("ocean"), to: all, following: []).map(\.id), ["a", "b"])
    }

    func testSearchNeedsEveryWordAndLooksAtArtistAndTags() {
        let claude = PublicChannel.Steer(actor: "Spin", harness: "pi", model: "claude-opus", summary: nil)
        let all = [channel("tides", label: "Low Tide", tags: ["ocean"], steer: claude),
                   channel("reef", tags: ["ocean"]), channel("warp", saver: "Starfield")]
        func ids(_ query: String) -> [String] { ChannelSearch.results(query: query, channels: all).map(\.id) }
        XCTAssertEqual(ids("ocean"), ["reef", "tides"], "equal matches go by id")
        XCTAssertEqual(ids("claude OCEAN"), ["tides"])
        XCTAssertEqual(ids("#ocean spin"), ["tides"])
        XCTAssertEqual(ids("starfield"), ["warp"])
        XCTAssertTrue(ids("nothing-here").isEmpty)
    }

    func testSearchFoldsAccentsAndHyphensAndReadsWhatIsNext() {
        let next = TimeCard(next: .init(label: "The Last Shell", at: Date().timeIntervalSince1970 * 1000, quiet: nil))
        let past = TimeCard(next: .init(label: "The Last Shell", at: 0, quiet: nil))
        let all = [channel("field-lines", label: "Magnets"), channel("cafe", label: "Café Noir"),
                   PublicChannel(channelId: "pyro", label: "Pyro", tags: nil, viewers: nil, timeCard: next),
                   PublicChannel(channelId: "over", label: "Over", tags: nil, viewers: nil, timeCard: past)]
        XCTAssertEqual(ChannelSearch.results(query: "field lines", channels: all).map(\.id), ["field-lines"])
        XCTAssertEqual(ChannelSearch.results(query: "CAFE", channels: all).map(\.id), ["cafe"])
        XCTAssertEqual(ChannelSearch.results(query: "last shell", channels: all).map(\.id), ["pyro"], "a card long past names nothing")
    }

    func testSortOrders() {
        func row(_ id: String, _ label: String, viewers: Int, created: Int, steered: Int) -> PublicChannel {
            PublicChannel(channelId: id, label: label, tags: nil, viewers: viewers, createdAt: created, lastEventAt: steered)
        }
        let all = [row("a", "Take 10", viewers: 0, created: 3, steered: 1),
                   row("b", "Take 2", viewers: 5, created: 1, steered: 2),
                   row("c", "aurora", viewers: 0, created: 2, steered: 2)]
        func ids(_ order: ChannelBrowse.Order) -> [String] { ChannelBrowse.sorted(all, by: order).map(\.id) }
        XCTAssertEqual(ids(.curated), ["a", "b", "c"])
        XCTAssertEqual(ids(.recent), ["b", "c", "a"], "a tie keeps one order")
        XCTAssertEqual(ids(.new), ["a", "c", "b"])
        XCTAssertEqual(ids(.name), ["c", "b", "a"], "numbers in names count up")
        XCTAssertEqual(ids(.watching), ["b", "a", "c"])
    }

    func testTagCountsPutTheCommonOnesFirst() {
        let all = [channel("a", tags: ["ocean", "calm"]), channel("b", tags: ["ocean", "ocean"]), channel("c", tags: ["art"])]
        let counts = ChannelBrowse.tagCounts(in: all)
        XCTAssertEqual(counts.map(\.tag), ["ocean", "art", "calm"])
        XCTAssertEqual(counts.map(\.count), [2, 1, 1])
    }

    func testTopTagsNeedTwoChannelsAndSkipHousekeeping() {
        let all = [channel("a", tags: ["ocean", "featured", "solo"]), channel("b", tags: ["ocean", "calm", "featured"]),
                   channel("c", tags: ["calm", "ocean"])]
        XCTAssertEqual(ChannelBrowse.topTags(in: all), ["ocean", "calm"])
        XCTAssertEqual(ChannelBrowse.topTags(in: all, limit: 1), ["ocean"])
    }
}

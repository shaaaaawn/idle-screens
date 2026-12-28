import XCTest
@testable import IdleScreensTV

/// The Top Shelf carousel's picks (`IdleScreensTVTopShelf/TopShelfCatalog.swift`,
/// compiled into this target): which channels, in what order, with what words,
/// and which ones ask the server for a motion clip.
final class TopShelfCatalogTests: XCTestCase {

    private let base = URL(string: "https://idlescreens.com")!

    private func channel(_ id: String, label: String? = nil, tags: [String]? = nil, viewers: Int? = nil,
                         sleeping: Bool? = nil, saver: String? = nil, rank: Int? = nil) -> TopShelfCatalog.Channel {
        TopShelfCatalog.Channel(id: id, label: label, tags: tags, viewers: viewers, sleeping: sleeping, saver: saver,
                                featuredRank: rank)
    }

    func testFeaturedFirstThenMostWatchedAndNeverAsleep() {
        let entries = TopShelfCatalog.entries(from: [
            channel("quiet", viewers: 1),
            channel("lobby", tags: ["featured"]),
            channel("busy", viewers: 9),
            channel("napping", tags: ["featured"], sleeping: true),
            channel("math", tags: ["featured", "math"], viewers: 2),
            channel(""),
        ], baseURL: base)
        XCTAssertEqual(entries.map(\.id), ["lobby", "math", "busy", "quiet"])
        XCTAssertEqual(entries.map(\.context), ["Featured", "Featured", "Live now", "Live now"])
    }

    /// Hidden means hidden on the home screen too, featured or not, and the
    /// shelf still fills: the next channel takes the place.
    func testHiddenChannelsStayOffTheShelfAndTheNextOneFillsIn() {
        let wall = [channel("lobby", tags: ["featured"], rank: 1), channel("math", tags: ["featured"], rank: 2)]
            + (0..<10).map { channel("c\($0)", viewers: 100 - $0) }
        let entries = TopShelfCatalog.entries(from: wall, hidden: ["lobby", "c0"], baseURL: base)
        XCTAssertEqual(entries.count, TopShelfCatalog.maxItems)
        XCTAssertEqual(entries.map(\.id).prefix(2), ["math", "c1"])
        XCTAssertFalse(entries.contains { ["lobby", "c0"].contains($0.id) })
        XCTAssertEqual(TopShelfCatalog.entries(from: [channel("lobby")], hidden: ["lobby"], baseURL: base), [])
    }

    /// The app's half of the hand-off, through the real Keychain.
    @MainActor func testHidingAndShowingReachesTheListTheShelfReads() {
        let key = "test.topshelf.hidden"
        KeychainHelper.delete(key: key)
        defer { KeychainHelper.delete(key: key) }
        // Hidden by a build that had no shared list: launching catches it up.
        let stored = HiddenChannels.Storage.inMemory
        stored.save(["old"])
        let hidden = HiddenChannels(storage: stored.mirrored { HiddenShelf.publish($0, key: key) })
        XCTAssertEqual(HiddenShelf.load(key: key), ["old"])
        hidden.hide("new")
        XCTAssertEqual(HiddenShelf.load(key: key), ["old", "new"])
        hidden.unhide("old")
        XCTAssertEqual(HiddenShelf.load(key: key), ["new"])
        XCTAssertFalse(HiddenShelf.publish(["new"], key: key), "nothing changed: no shelf refresh")
        hidden.unhide("new")
        XCTAssertEqual(HiddenShelf.load(key: key), [])
        KeychainHelper.saveLocal(key: key, data: Data("not a list".utf8))
        XCTAssertNil(HiddenShelf.load(key: key), "unreadable is not the same as nothing hidden")
    }

    func testRankedFeaturedLeadThenTheRestAsListed() {
        let entries = TopShelfCatalog.entries(from: [
            channel("listed-1", tags: ["featured"]),
            channel("second", tags: ["featured"], rank: 3),
            channel("busy", viewers: 9, rank: 1),
            channel("listed-2", tags: ["featured"]),
            channel("first", tags: ["featured"], rank: 1),
        ], baseURL: base)
        // "busy" is not featured, so its rank counts for nothing.
        XCTAssertEqual(entries.map(\.id), ["first", "second", "listed-1", "listed-2", "busy"])
    }

    func testCapsAtTheCarouselsEight() {
        let many = (0..<20).map { channel("c\($0)", tags: ["featured"]) }
        // Eight is the contract with the server (`PREVIEW_MAX_CHANNELS`), not just the constant.
        XCTAssertEqual(TopShelfCatalog.maxItems, 8)
        XCTAssertEqual(TopShelfCatalog.entries(from: many, baseURL: base).count, 8)
    }

    func testOnlyFeaturedChannelsAskForAClip() {
        let entries = TopShelfCatalog.entries(from: [channel("fishtank", tags: ["featured"]), channel("other", viewers: 3)], baseURL: base)
        XCTAssertEqual(entries[0].previewVideoURL?.absoluteString, "https://idlescreens.com/c/fishtank/preview.mp4")
        XCTAssertNil(entries[1].previewVideoURL)
        XCTAssertEqual(entries[0].imageURL.absoluteString, "https://idlescreens.com/c/fishtank/og.jpg")
        XCTAssertEqual(entries[0].link.absoluteString, "idlescreens://channel/fishtank")
    }

    func testWordsReadAsTitles() {
        let e = TopShelfCatalog.entries(from: [
            channel("lobby", label: "lobby", tags: ["featured"], viewers: 1, saver: "Cloudbank, Golden Hour"),
            channel("ipad", label: "iPad wall", tags: ["featured", "deep-sea"], saver: "metaquarium"),
            channel("bare", tags: ["featured"]),
        ], baseURL: base)
        XCTAssertEqual(e.map(\.title), ["Lobby", "iPad wall", "Bare"])
        XCTAssertEqual(e[0].summary, "Now showing Cloudbank, Golden Hour")
        XCTAssertEqual(e[1].summary, "Now showing Metaquarium")
        XCTAssertNil(e[2].summary)
        XCTAssertNil(e[0].genre, "featured alone is no genre")
        XCTAssertEqual(e[1].genre, "Deep sea")
        XCTAssertEqual(TopShelfCatalog.watchingText(e[0].watching), "1 screen")
        XCTAssertEqual(TopShelfCatalog.watchingText(10), "10 screens")
        XCTAssertNil(TopShelfCatalog.watchingText(0))
    }

    func testDecodesTheFeaturedRankWhenThereIsOne() throws {
        let json = #"[{"id":"a","featuredRank":2},{"id":"b","featuredRank":null},{"id":"c"}]"#
        let channels = try JSONDecoder().decode([TopShelfCatalog.Channel].self, from: Data(json.utf8))
        XCTAssertEqual(channels.map(\.featuredRank), [2, nil, nil])
    }

    func testDecodesTheSlimListing() throws {
        let json = #"[{"id":"math","label":"Math","tags":["featured","math"],"sleeping":false,"viewers":10,"saver":"Cut Into Loops","lastEvent":{"at":1}}]"#
        let channels = try JSONDecoder().decode([TopShelfCatalog.Channel].self, from: Data(json.utf8))
        XCTAssertEqual(channels.first?.saver, "Cut Into Loops")
        XCTAssertEqual(TopShelfCatalog.channelsURL(baseURL: base).absoluteString, "https://idlescreens.com/api/channels?slim=1")
    }
}

import XCTest
@testable import IdleScreensTV

/// The Siri Remote's "play X" / "search for X": which channel a spoken name
/// lands on, and that no intent text names an Apple product (ITMS-90626 —
/// the rule AppIntentsMetadataTests enforces on the iPhone app).
@MainActor final class TVIntentsTests: XCTestCase {
    private func channel(_ id: String, label: String, tags: [String] = []) -> PublicChannel {
        PublicChannel(channelId: id, label: label, tags: tags, viewers: nil, lastEventAt: 0)
    }

    private var channels: [PublicChannel] {
        [channel("fishtank", label: "Fishtank", tags: ["aquarium"]),
         channel("reef-at-noon", label: "Reef at Noon", tags: ["aquarium"]),
         channel("symmetry", label: "Symmetry", tags: ["math"])]
    }

    func testExactNameOrIdWins() {
        XCTAssertEqual(TVIntentRouter.bestChannel(for: "Fishtank", in: channels, categories: []), "fishtank")
        XCTAssertEqual(TVIntentRouter.bestChannel(for: "reef at noon", in: channels, categories: []), "reef-at-noon")
        XCTAssertEqual(TVIntentRouter.bestChannel(for: " SYMMETRY ", in: channels, categories: []), "symmetry")
    }

    func testFallsBackToSearchThenToNothing() {
        XCTAssertNotNil(TVIntentRouter.bestChannel(for: "reef", in: channels, categories: []))
        XCTAssertNil(TVIntentRouter.bestChannel(for: "zzqx", in: channels, categories: []))
        XCTAssertNil(TVIntentRouter.bestChannel(for: "  ", in: channels, categories: []))
    }

    func testNoIntentTextNamesAnApplePlatform() throws {
        // Same list as AppIntentsMetadataTests.reserved on the iPhone target.
        let reserved: Set<String> = ["apple", "mac", "macos", "macbook", "imac", "iphone", "ipad", "ipados", "ipod",
                                     "siri", "ios", "tvos", "watchos", "visionos", "airpods", "airplay", "homepod",
                                     "carplay", "facetime", "icloud"]
        let url = try XCTUnwrap(Bundle.main.url(forResource: "extract", withExtension: "actionsdata",
                                                subdirectory: "Metadata.appintents"))
        var offenders: [String] = []
        func walk(_ value: Any) {
            if let dict = value as? [String: Any] { dict.values.forEach(walk) }
            else if let list = value as? [Any] { list.forEach(walk) }
            else if let text = value as? String {
                if text.hasPrefix("com.apple."), text.wholeMatch(of: /[A-Za-z0-9_.-]+/) != nil { return }
                let words = Set(text.lowercased().split { !$0.isLetter }.map(String.init))
                if !words.isDisjoint(with: reserved) { offenders.append(text) }
            }
        }
        walk(try JSONSerialization.jsonObject(with: Data(contentsOf: url)))
        XCTAssertEqual(offenders, [])
    }
}

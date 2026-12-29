import SwiftUI
import XCTest
#if os(tvOS)
@testable import IdleScreensTV
#else
@testable import IdleScreens
#endif

/// The website's own cases for a poster's words
/// (`site/src/features/gallery/PosterCaption.test.tsx`), so the apps and the
/// site cannot drift apart unnoticed. Both apps' test targets compile this file.
final class PosterWordsTests: XCTestCase {
    /// 2026-12-28 20:00 UTC, 3 pm in New York.
    private let nowMs = 1_798_488_000_000.0
    private let minute = 60_000.0
    private var now: Date { Date(timeIntervalSince1970: nowMs / 1000) }
    private let scene = "Red Lacquer, One Day"

    private func steer(_ summary: String = "scheduled Red Lacquer, One Day went live", actor: String? = "Spin",
                       model: String? = "claude-opus-5-6") -> PublicChannel.Steer {
        PublicChannel.Steer(actor: actor, harness: "claude-code", model: model, summary: summary)
    }

    private func up(_ card: TimeCard?, last: Bool = true) -> PosterWords.Pair? {
        PosterWords.comingUp(card, lastEventAt: last ? Int(nowMs - 180 * minute) : nil, now: now,
                             timeZone: TimeZone(identifier: "America/New_York")!)
    }

    private func pair(_ when: String, _ what: String) -> PosterWords.Pair { .init(when: when, what: what) }

    func testModelNames() {
        XCTAssertEqual(PosterWords.modelName("claude-opus-5-6"), "Claude Opus 5.6")
        XCTAssertEqual(PosterWords.modelName("claude-sonnet-4.5"), "Claude Sonnet 4.5")
        XCTAssertEqual(PosterWords.modelName("claude-haiku-5-20260101"), "Claude Haiku 5")
        XCTAssertEqual(PosterWords.modelName("zai/glm-5.2"), "glm-5.2")
    }

    func testCreditNamesTheAuthorAndTheModel() {
        let by = "Made by Spin with Claude Opus 5.6"
        XCTAssertEqual(PosterWords.credit(steer(), scene: scene), by)
        XCTAssertEqual(PosterWords.credit(steer("published Aurora (seed 7)", model: nil), scene: "Aurora"), "Made by Spin")
        XCTAssertEqual(PosterWords.credit(steer("published Aurora as a window until 2026-12-28T21:00:00.000Z"), scene: "Aurora"), by)
        XCTAssertEqual(PosterWords.credit(steer(actor: "agent"), scene: scene), "Made with Claude Opus 5.6")
        XCTAssertEqual(PosterWords.credit(steer(actor: "claude-code"), scene: scene), "Made with Claude Opus 5.6")
    }

    func testNobodyIsCreditedForWhatTheyDidNotMake() {
        for summary in ["time zone set to UTC", "recalled Red Lacquer, One Day from history",
                        "published Visitor as a window until 2026-12-28T21:00:00.000Z"] {
            XCTAssertNil(PosterWords.credit(steer(summary, actor: "Other"), scene: scene), summary)
        }
        XCTAssertNil(PosterWords.credit(steer(actor: "agent", model: nil), scene: scene))
        XCTAssertNil(PosterWords.credit(nil, scene: scene))
    }

    func testTitleIsTheSceneUnlessItHasNoNameOfItsOwn() {
        XCTAssertEqual(PosterWords.title(scene: scene, channel: "Coloured Glass"), scene)
        XCTAssertEqual(PosterWords.title(scene: "metaquarium", channel: "Snail Garden"), "Snail Garden")
        XCTAssertEqual(PosterWords.title(scene: nil, channel: "Lobby"), "Lobby")
    }

    func testWhatIsNextIsOnTheViewersClock() {
        XCTAssertEqual(up(TimeCard(next: .init(label: "Low Water", at: nowMs + 14 * minute, quiet: nil))),
                       pair("Next at 3:14 pm", "Low Water"))
        XCTAssertEqual(up(TimeCard(next: .init(label: "Dawn", at: nowMs + 14 * 60 * minute, quiet: nil))),
                       pair("Next at 5:00 am tomorrow", "Dawn"))
        XCTAssertEqual(up(TimeCard(next: .init(label: "q", at: nowMs + 3 * 1440 * minute, quiet: true))),
                       pair("Next at 3:00 pm in 3 days", "Quiet hours"))
    }

    func testAHeldChannelSaysSoFirst() {
        let next = TimeCard.Next(label: "Dawn", at: nowMs + 60 * minute, quiet: nil)
        XCTAssertEqual(up(TimeCard(on: .init(kind: "quiet", label: "q", endsAt: nowMs + 30 * minute), next: next)),
                       pair("Quiet hours", "Back at 3:30 pm"))
        XCTAssertEqual(up(TimeCard(paused: true, next: next)), pair("Paused", "Back later"))
        XCTAssertEqual(up(TimeCard(on: .init(kind: "overlay", label: "hi", endsAt: nil), paused: true, next: next)),
                       pair("Paused", "Back later"))
        XCTAssertEqual(up(TimeCard(on: .init(kind: "pause", label: nil, endsAt: nowMs - 1), next: next)),
                       pair("Next at 4:00 pm", "Dawn"), "a hold that has ended holds nothing")
    }

    func testAPassedTimeIsDueNotNext() {
        XCTAssertEqual(up(TimeCard(next: .init(label: "Dawn", at: nowMs - minute, quiet: nil))), pair("Due at 2:59 pm", "Dawn"))
        XCTAssertEqual(up(TimeCard(next: .init(label: "Dawn", at: nowMs - 1200 * minute, quiet: nil))),
                       pair("Last active", "3 hours ago"))
    }

    func testACueWaitsUntilItLapses() {
        XCTAssertEqual(up(TimeCard(cue: .init(label: "Finale", expiresAt: nil))), pair("Next, on cue", "Finale"))
        XCTAssertEqual(up(TimeCard(cue: .init(label: "Finale", expiresAt: nowMs - 1))), pair("Last active", "3 hours ago"))
        XCTAssertNil(up(nil, last: false))
    }

    func testAgoCountsInWholeWords() {
        XCTAssertEqual(PosterWords.ago(nowMs - 5_000, now: now), "Just now")
        XCTAssertEqual(PosterWords.ago(nowMs - minute, now: now), "1 minute ago")
        XCTAssertEqual(PosterWords.ago(nowMs - 2880 * minute, now: now), "2 days ago")
    }

    /// The card is read from the listing, and survives the scene landing in
    /// the row: every rebuild of a channel names its fields by hand.
    func testTheTimeCardSurvivesDecodingAndEveryRebuild() throws {
        let json = #"""
        [{"id":"pyro","label":"Pyro","saver":"Sparkler Writing",
          "timeCard":{"tz":"America/Los_Angeles","on":{"kind":"something-new"},
                      "next":{"label":"The Last Shell","at":1798488840000,"repeat":"daily"}}}]
        """#
        let row = try XCTUnwrap(JSONDecoder().decode([PublicChannel].self, from: Data(json.utf8)).first)
        let wanted = TimeCard.Next(label: "The Last Shell", at: 1_798_488_840_000, quiet: nil)
        XCTAssertEqual(row.timeCard?.next, wanted)
        XCTAssertEqual(row.asListed.timeCard?.next, wanted)
        XCTAssertEqual(row.with(ChannelDetail(row: row)).timeCard?.next, wanted)
        XCTAssertEqual(row.posterKicker, "Pyro")
        XCTAssertEqual(row.posterTitle, "Sparkler Writing")
    }

    /// A custom font that is not in the bundle falls back without a word.
    func testTheDisplayFaceIsInTheApp() {
        for face in Brand.Face.allCases {
            XCTAssertNotNil(UIFont(name: face.rawValue, size: 20), face.rawValue)
        }
    }

    /// The server answers a channel with no card with somebody else's, and a
    /// schema scene's thumb with an SVG UIKit cannot draw.
    func testOnlyARasterOfTheChannelAskedForIsAStill() {
        let asked = URL(string: "https://example.com/c/a/og.jpg")!
        let other = URL(string: "https://example.com/c/b/og.jpg")!
        typealias Still = ThumbImage<EmptyView>
        XCTAssertTrue(Still.isStill(status: 200, requested: asked, answered: asked, type: "image/jpeg"))
        XCTAssertFalse(Still.isStill(status: 200, requested: asked, answered: other, type: "image/jpeg"))
        XCTAssertFalse(Still.isStill(status: 200, requested: asked, answered: asked, type: "image/svg+xml; charset=utf-8"))
        XCTAssertFalse(Still.isStill(status: 404, requested: asked, answered: asked, type: "image/jpeg"))
        XCTAssertFalse(Still.isStill(status: 200, requested: asked, answered: asked, type: nil))
    }

    func testOnlyANotNowAnswerIsAskedAgain() {
        typealias Still = ThumbImage<EmptyView>
        for status in [408, 429, 500, 503] { XCTAssertTrue(Still.isTransient(status: status), "\(status)") }
        for status in [200, 304, 403, 404] { XCTAssertFalse(Still.isTransient(status: status), "\(status)") }
    }

    /// Near-black is judged by brightness as an eye sees it, so the channels
    /// have to be read in the right order: this blue is dark, this red is not.
    func testABlackStillIsToldFromADimOne() {
        func still(_ color: UIColor) -> UIImage {
            UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { context in
                color.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
            }
        }
        typealias Still = ThumbImage<EmptyView>
        XCTAssertFalse(Still.hasVisibleContent(still(.black)))
        XCTAssertTrue(Still.hasVisibleContent(still(UIColor(red: 40 / 255, green: 0, blue: 0, alpha: 1))))
        XCTAssertFalse(Still.hasVisibleContent(still(UIColor(red: 0, green: 0, blue: 40 / 255, alpha: 1))))
    }

    func testTheSpokenWordsIncludeTheCreditOnlyWhereItIsShown() {
        let steer = PublicChannel.Steer(actor: "Spin", harness: "pi", model: "claude-opus-5-6",
                                        summary: "published Tidepool (seed 4)")
        let row = PublicChannel(channelId: "a", label: "Shore", tags: nil, viewers: nil,
                                saverLabel: "Tidepool", lastSteer: steer)
        XCTAssertEqual(row.posterSpoken(credited: true), "Shore, Tidepool, Made by Spin with Claude Opus 5.6")
        XCTAssertEqual(row.posterSpoken(), "Shore, Tidepool")
    }

    func testASteerLineNeverSaysTheModelTwice() {
        let steer = PublicChannel.Steer(actor: "Spin", harness: "Claude Opus 5.6", model: "claude-opus-5-6", summary: nil)
        let row = PublicChannel(channelId: "a", label: "Shore", tags: nil, viewers: nil, lastEventAt: 1000, lastSteer: steer)
        XCTAssertEqual(SteerLine.text(for: row, now: Date(timeIntervalSince1970: 1)), "steered just now · Claude Opus 5.6")
    }
}

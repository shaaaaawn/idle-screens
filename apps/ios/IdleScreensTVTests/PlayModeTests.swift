import XCTest
@testable import IdleScreensTV

/// The player's watch modes (Live / Replay / Shuffle / hold) as pure
/// functions: where Replay goes next, what a Shuffle round looks like, which
/// repeats collapse, and the words the bar prints.
@MainActor final class PlayModeTests: XCTestCase {
    typealias T = TVAppState.Timeline

    private func stop(_ sceneId: Int, _ summary: String?, label: String? = nil) -> ChannelFeed.Stop {
        ChannelFeed.Stop(sceneId: sceneId,
                         event: ChannelEvent(id: sceneId, at: 0, kind: "publish", actor: "Spin",
                                             summary: summary, sceneId: sceneId, label: label))
    }

    // MARK: Replay

    func testReplayFromLiveStartsAtTheOldestLoadedScene() {
        XCTAssertEqual(TVAppState.replayNext(from: .live, stops: 5, first: true), 4)
        XCTAssertEqual(TVAppState.replayNext(from: .held, stops: 5, first: true), 4)
        XCTAssertNil(TVAppState.replayNext(from: .live, stops: 0, first: true))
    }

    func testReplayFromAPastSceneCarriesOnFromIt() {
        XCTAssertEqual(TVAppState.replayNext(from: .past(2), stops: 5, first: true), 2)
    }

    func testReplayWalksNewerAndEndsAtLive() {
        XCTAssertEqual(TVAppState.replayNext(from: .past(2), stops: 5, first: false), 1)
        XCTAssertEqual(TVAppState.replayNext(from: .past(1), stops: 5, first: false), 0)
        XCTAssertNil(TVAppState.replayNext(from: .past(0), stops: 5, first: false), "newest past scene → live")
    }

    // MARK: Shuffle

    func testShuffleRoundIsAPermutationThatAvoidsTheCurrentSceneFirst() {
        var rng = SystemRandomNumberGenerator()
        let ids = [1, 2, 3, 4, 5]
        for _ in 0..<50 {
            let round = TVAppState.shuffleRound(ids, avoidingFirst: 3, using: &rng)
            XCTAssertEqual(round.sorted(), ids)
            XCTAssertNotEqual(round.first, 3)
        }
    }

    func testShuffleRoundOfOneStillPlays() {
        var rng = SystemRandomNumberGenerator()
        XCTAssertEqual(TVAppState.shuffleRound([7], avoidingFirst: 7, using: &rng), [7])
    }

    // MARK: Hold

    func testHoldStepsLikeLive() {
        XCTAssertEqual(TVAppState.timelineStep(from: .held, older: true, stops: 3), T.past(0))
        XCTAssertEqual(TVAppState.timelineStep(from: .held, older: false, stops: 3), T.live)
        XCTAssertEqual(TVAppState.timelineStep(from: .held, older: true, stops: 0), T.held)
    }

    func testHoldNeverRotatesAndKeepsTheRendererMounted() {
        XCTAssertFalse(TVAppState.shouldRotate(minutes: 5, selected: "c", timeline: .held))
        // Holding must not remount the scene on screen.
        XCTAssertEqual(PlayerChrome.timelineKey(.held), PlayerChrome.timelineKey(.live))
    }

    // MARK: Repeats

    func testIdenticalSeededRepeatsCollapse() {
        let stops = [stop(10, "published Aurora (seed 66)"),
                     stop(9, "published Aurora (seed 66)"),
                     stop(8, "published Aurora (seed 67)"),
                     stop(7, "published Aurora (seed 66)")]
        XCTAssertEqual(TVAppState.collapseRepeats(stops).map(\.sceneId), [10, 8, 7])
    }

    func testSeedlessRepeatsStay() {
        // Fishtank's rotation: one line, different scenes behind it.
        let stops = [stop(3, "scheduled metaquarium went live"),
                     stop(2, "scheduled metaquarium went live"),
                     stop(1, "scheduled metaquarium went live")]
        XCTAssertEqual(TVAppState.collapseRepeats(stops).count, 3)
    }

    // MARK: Words

    func testSceneTitlePrefersTheLabelThenCleansTheSummary() {
        XCTAssertEqual(PlayerChrome.sceneTitle(stop(1, "published X (seed 1)", label: "Tidal Drift").event), "Tidal Drift")
        XCTAssertEqual(PlayerChrome.sceneTitle(stop(1, "published Aurora (seed 66)").event), "Aurora")
        XCTAssertEqual(PlayerChrome.sceneTitle(stop(1, "scheduled metaquarium went live").event), "metaquarium")
        XCTAssertEqual(PlayerChrome.sceneTitle(stop(1, "recalled The Great Wave from preset “great-wave”").event),
                       "The Great Wave")
        XCTAssertEqual(PlayerChrome.sceneTitle(stop(42, nil).event), "Scene 42")
    }

    func testCountdown() {
        XCTAssertEqual(PlayerChrome.countdown(102), "1:42")
        XCTAssertEqual(PlayerChrome.countdown(0.2), "0:01")
        XCTAssertEqual(PlayerChrome.countdown(-5), "0:00")
    }

    func testModeLine() {
        XCTAssertEqual(PlayerChrome.modeLine(mode: .live, timeline: .live, stops: 0, paused: false,
                                             loading: false, viewers: 2),
                       "Following the agents as they steer · 2 watching")
        XCTAssertEqual(PlayerChrome.modeLine(mode: .live, timeline: .held, stops: 0, paused: false,
                                             loading: false, viewers: nil),
                       "Holding this scene · Play/Pause to follow live")
        XCTAssertEqual(PlayerChrome.modeLine(mode: .replay, timeline: .past(9), stops: 12, paused: false,
                                             loading: false, viewers: nil),
                       "Replay · scene 3 of 12")
        XCTAssertEqual(PlayerChrome.modeLine(mode: .shuffle, timeline: .past(0), stops: 12, paused: true,
                                             loading: false, viewers: nil),
                       "Shuffle · 12 scenes · paused")
        XCTAssertEqual(PlayerChrome.modeLine(mode: .shuffle, timeline: .past(0), stops: 1, paused: false,
                                             loading: false, viewers: nil),
                       "Shuffle · 1 scene")
        // A phone's push already in the history: Live, but not following.
        XCTAssertEqual(PlayerChrome.modeLine(mode: .live, timeline: .past(2), stops: 5, paused: false,
                                             loading: false, viewers: 3),
                       "An earlier scene")
    }

    func testHeldPositionLine() {
        XCTAssertEqual(PlayerChrome.positionLine(timeline: .held, stops: 3, surf: nil),
                       "Holding this scene · Play/Pause for live")
    }
}

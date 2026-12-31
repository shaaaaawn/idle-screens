import XCTest
@testable import IdleScreens

final class FrameSampleSummaryTests: XCTestCase {
    func testEmptyRunIsZero() {
        let result = FrameSampleSummary.summarize(gaps: [], target: 1.0 / 60.0, elapsed: 8)
        XCTAssertEqual(result.frames, 0)
        XCTAssertEqual(result.fps, 0)
        XCTAssertEqual(FrameSampleSummary.line(result, seconds: 8, counts: [:]),
                       "[perf] seconds=8 frames=0 late=0 longest=0ms p50=0ms p95=0ms fps=0.0")
    }

    func testSteadySixtyHertzIsNotLate() {
        let gaps = Array(repeating: 1.0 / 60.0, count: 60)
        let result = FrameSampleSummary.summarize(gaps: gaps, target: 1.0 / 60.0, elapsed: 1)
        XCTAssertEqual(result.frames, 60)
        XCTAssertEqual(result.late, 0)
        XCTAssertEqual(result.longestMs, 17)
        XCTAssertEqual(result.p50Ms, 17)
        XCTAssertEqual(result.fps, 60.0)
    }

    func testAStallCountsAsLateAndShowsInP95() {
        var gaps = Array(repeating: 1.0 / 60.0, count: 19)
        gaps.append(0.080)
        let result = FrameSampleSummary.summarize(gaps: gaps, target: 1.0 / 60.0, elapsed: 1)
        XCTAssertEqual(result.late, 1)
        XCTAssertEqual(result.longestMs, 80)
        XCTAssertGreaterThanOrEqual(result.p95Ms, 17)
        let line = FrameSampleSummary.line(result, seconds: 1, counts: ["scene.live": 20, "scene.static": 2])
        XCTAssertTrue(line.hasPrefix("[perf] seconds=1 frames=20 late=1 longest=80ms"))
        XCTAssertTrue(line.contains("scene.live=20"))
        XCTAssertTrue(line.contains("scene.static=2"))
    }
}

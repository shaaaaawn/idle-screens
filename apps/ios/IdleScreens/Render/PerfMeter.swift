import Foundation
import QuartzCore

/// Summarises a run of main-thread frame gaps. Pure, so a unit test can
/// hold the percentiles without a display link.
enum FrameSampleSummary {
    struct Result: Equatable {
        var frames: Int
        var late: Int
        var longestMs: Int
        var p50Ms: Int
        var p95Ms: Int
        var fps: Double
    }

    /// `gaps` are wall times between callbacks, in seconds. `target` is the
    /// display link's own frame duration; a gap past 1.5× that is late.
    static func summarize(gaps: [CFTimeInterval], target: CFTimeInterval, elapsed: CFTimeInterval) -> Result {
        guard !gaps.isEmpty else {
            return Result(frames: 0, late: 0, longestMs: 0, p50Ms: 0, p95Ms: 0, fps: 0)
        }
        let sorted = gaps.sorted()
        let late = gaps.filter { $0 > target * 1.5 }.count
        let longest = sorted.last ?? 0
        let fps = elapsed > 0 ? Double(gaps.count) / elapsed : 0
        return Result(
            frames: gaps.count,
            late: late,
            longestMs: Int((longest * 1000).rounded()),
            p50Ms: Int((percentile(sorted, 0.50) * 1000).rounded()),
            p95Ms: Int((percentile(sorted, 0.95) * 1000).rounded()),
            fps: (fps * 10).rounded() / 10
        )
    }

    static func line(_ result: Result, seconds: Int, counts: [String: Int]) -> String {
        let probes = counts.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
        let body = "seconds=\(seconds) frames=\(result.frames) late=\(result.late) longest=\(result.longestMs)ms p50=\(result.p50Ms)ms p95=\(result.p95Ms)ms fps=\(result.fps)"
        return probes.isEmpty ? "[perf] \(body)" : "[perf] \(body) \(probes)"
    }

    private static func percentile(_ sorted: [CFTimeInterval], _ p: Double) -> CFTimeInterval {
        guard !sorted.isEmpty else { return 0 }
        let i = min(sorted.count - 1, max(0, Int((Double(sorted.count - 1) * p).rounded())))
        return sorted[i]
    }
}

#if DEBUG
/// What playback cost on the main thread, printed once when launched with
/// `-perf-meter`. `-perf-seconds <n>` sets the window (default 8);
/// `-perf-delay <n>` skips the first n seconds (default 3). A simulator's
/// frame times are the Mac's, so compare two builds on one machine, never
/// with a phone.
@MainActor
final class PerfMeter: NSObject {
    static let shared = PerfMeter()
    private let enabled = LaunchOptions.has("-perf-meter")
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var started: CFTimeInterval = 0
    private var gaps: [CFTimeInterval] = []
    private var target: CFTimeInterval = 1.0 / 60.0
    private var stopTask: Task<Void, Never>?

    func startIfNeeded() {
        guard enabled, link == nil, stopTask == nil else { return }
        let seconds = LaunchOptions.value("-perf-seconds").flatMap(Int.init).flatMap { $0 > 0 ? $0 : nil } ?? 8
        // Skip the launch hitch so the window is playback, not first paint.
        let delay = LaunchOptions.value("-perf-delay").flatMap(Int.init).flatMap { $0 >= 0 ? $0 : nil } ?? 3
        gaps = []
        last = 0
        stopTask = Task { @MainActor in
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            guard !Task.isCancelled else { return }
            self.beginSampling()
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self.finish(seconds: seconds)
        }
    }

    private func beginSampling() {
        started = CACurrentMediaTime()
        last = 0
        _ = RenderProbe.drain()
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// Wall time between callbacks, not the link's own timestamps: a blocked
    /// main thread shows as a late callback.
    @objc private func tick(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        target = link.duration > 0 ? link.duration : target
        if last > 0 { gaps.append(now - last) }
        last = now
    }

    private func finish(seconds: Int) {
        guard let link else { return }
        link.invalidate()
        self.link = nil
        stopTask = nil
        let elapsed = max(CACurrentMediaTime() - started, 0.001)
        let result = FrameSampleSummary.summarize(gaps: gaps, target: target, elapsed: elapsed)
        print(FrameSampleSummary.line(result, seconds: seconds, counts: RenderProbe.drain()))
        print("[perf-done]")
    }
}
#endif

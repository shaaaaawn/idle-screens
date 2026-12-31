import Foundation
import Observation
import QuartzCore
import SwiftUI

/// Whether a finger (or its glide) is moving something right now, app-wide.
///
/// A scroll is only smooth while the main thread is free, so whatever can wait
/// waits for it: previews hold their frame, scenes that land are merged after,
/// web views are built after. Everything that waits reads this one place.
@MainActor @Observable
final class ScrollActivity {
    static let shared = ScrollActivity()

    private(set) var isScrolling = false
    @ObservationIgnored private var moving: Set<UUID> = []

    /// One scroll view started or stopped. By id, because scroll views nest
    /// and overlap, and one that leaves the screen mid-glide never says it
    /// stopped (`reportsScrolling` says it for it).
    func set(_ id: UUID, moving isMoving: Bool) {
        if isMoving { moving.insert(id) } else { moving.remove(id) }
        // Written only on a change: every write re-evaluates each reader.
        guard isScrolling == moving.isEmpty else { return }
        isScrolling = !moving.isEmpty
        #if DEBUG
        if isScrolling { ScrollMeter.shared.start() } else { ScrollMeter.shared.stop() }
        #endif
    }

    /// Returns once nothing is moving. Bounded, so someone who never stops
    /// scrolling still gets their posters.
    func settled(within limit: Duration = .seconds(4)) async {
        let deadline = ContinuousClock.now + limit
        while isScrolling, !Task.isCancelled, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }
}

extension View {
    /// Tell `ScrollActivity` while this scroll view moves. Before iOS 18 there
    /// is no phase to read, and nothing waits.
    func reportsScrolling() -> some View { modifier(ScrollReporter()) }
}

private struct ScrollReporter: ViewModifier {
    @State private var id = UUID()

    func body(content: Content) -> some View {
        if #available(iOS 18.0, tvOS 18.0, *) {
            content
                .onScrollPhaseChange { _, phase in
                    // `.tracking` is a finger resting, which every tap does.
                    let moving = phase == .interacting || phase == .decelerating || phase == .animating
                    ScrollActivity.shared.set(id, moving: moving)
                }
                .onDisappear { ScrollActivity.shared.set(id, moving: false) }
        } else {
            content
        }
    }
}

#if DEBUG
/// What each scroll cost, printed as it ends when launched with
/// `-scroll-meter`: frames the main thread was late for, the longest wait, and
/// how many canvases and pages were redrawn on the way. A simulator's frame
/// times are the Mac's, so compare two builds on one machine, never with a phone.
@MainActor
final class ScrollMeter: NSObject {
    static let shared = ScrollMeter()
    private let enabled = LaunchOptions.has("-scroll-meter")
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var frames = 0, late = 0
    private var longest: CFTimeInterval = 0

    func start() {
        guard enabled, link == nil else { return }
        frames = 0; late = 0; longest = 0; last = 0
        _ = RenderProbe.drain()
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() {
        guard let link else { return }
        link.invalidate()
        self.link = nil
        let counts = RenderProbe.drain().sorted { $0.key < $1.key }
            .map { "\($0.key)=\($0.value)" }.joined(separator: " ")
        print("[scroll] frames=\(frames) late=\(late) longest=\(Int(longest * 1000))ms \(counts)")
    }

    /// Wall time between callbacks, not the link's own timestamps: a blocked
    /// main thread shows as a late callback.
    @objc private func tick(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        if last > 0 {
            let gap = now - last
            frames += 1
            longest = max(longest, gap)
            if gap > link.duration * 1.5 { late += 1 }
        }
        last = now
    }
}
#endif

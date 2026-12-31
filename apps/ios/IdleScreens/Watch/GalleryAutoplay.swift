import Foundation
import Observation
import UIKit

/// At most one Channels card may animate, and only the one nearest the
/// middle of the screen after scrolling has stopped.
///
/// Smoothness is the first requirement: stills fill every card, and live
/// preview is optional. Low Power Mode, thermal pressure and a memory
/// warning keep even that one card still.
@MainActor @Observable
final class GalleryAutoplay {
    static let shared = GalleryAutoplay()

    /// The channel allowed to animate, if any.
    private(set) var focusedId: String?

    private struct Candidate {
        var distance: CGFloat
        var seen: Date
    }

    private var candidates: [String: Candidate] = [:]
    private var settle: Task<Void, Never>?

    /// A tile reports how far its centre is from the screen's centre.
    func report(id: String, distance: CGFloat, visible: Bool) {
        if visible {
            candidates[id] = Candidate(distance: distance, seen: Date())
        } else {
            candidates[id] = nil
        }
        schedule()
    }

    func leave(_ id: String) {
        candidates[id] = nil
        if focusedId == id { focusedId = nil }
        schedule()
    }

    /// Scrolling started: drop the live card at once.
    func scrolling() {
        settle?.cancel()
        focusedId = nil
    }

    static func allowsMotion() -> Bool {
        if ProcessInfo.processInfo.isLowPowerModeEnabled { return false }
        switch ProcessInfo.processInfo.thermalState {
        case .serious, .critical: return false
        default: break
        }
        if PreviewBudget.shared.allowance == 0 { return false }
        return true
    }

    /// The visible card whose centre is closest to the screen's.
    static func pick(among distances: [String: CGFloat]) -> String? {
        distances.min { a, b in
            a.value == b.value ? a.key < b.key : a.value < b.value
        }?.key
    }

    private func schedule() {
        settle?.cancel()
        settle = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(350))
            await ScrollActivity.shared.settled(within: .seconds(60))
            guard !Task.isCancelled else { return }
            guard Self.allowsMotion(), !ScrollActivity.shared.isScrolling else {
                focusedId = nil
                return
            }
            let now = Date()
            let live = candidates.filter { now.timeIntervalSince($0.value.seen) < 2 }
            focusedId = Self.pick(among: live.mapValues(\.distance))
        }
    }
}

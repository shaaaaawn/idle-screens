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

    /// The tile allowed to animate, if any. A tile id, not a channel id:
    /// the same channel can sit in "Your channels" and on a shelf.
    private(set) var focusedTile: String?
    /// The channel that tile is showing, for callers that only have the id.
    private(set) var focusedId: String?

    private struct Candidate {
        var channelId: String
        var distance: CGFloat
        var seen: Date
    }

    private var candidates: [String: Candidate] = [:]
    private var settle: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []

    private init() {
        let center = NotificationCenter.default
        for name in [Notification.Name.NSProcessInfoPowerStateDidChange,
                     ProcessInfo.thermalStateDidChangeNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    if !Self.allowsMotion() { self.scrolling() }
                    else { self.schedule() }
                }
            })
        }
    }

    /// A tile reports how far its centre is from the screen's centre.
    func report(tile: String, channelId: String, distance: CGFloat, visible: Bool) {
        if visible {
            candidates[tile] = Candidate(channelId: channelId, distance: distance, seen: Date())
        } else {
            candidates[tile] = nil
        }
        schedule()
    }

    func leave(_ tile: String) {
        candidates[tile] = nil
        if focusedTile == tile {
            focusedTile = nil
            focusedId = nil
        }
        schedule()
    }

    /// Scrolling started: drop the live card at once.
    func scrolling() {
        settle?.cancel()
        focusedTile = nil
        focusedId = nil
    }

    /// Scrolling stopped: pick again from the tiles still on screen.
    func stopped() {
        schedule()
    }

    static func allowsMotion() -> Bool {
        if ProcessInfo.processInfo.isLowPowerModeEnabled { return false }
        switch ProcessInfo.processInfo.thermalState {
        case .serious, .critical: return false
        default: break
        }
        if PreviewBudget.shared.throttleReason != nil { return false }
        return true
    }

    /// The visible tile whose centre is closest to the screen's.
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
                focusedTile = nil
                focusedId = nil
                return
            }
            let now = Date()
            let live = candidates.filter { now.timeIntervalSince($0.value.seen) < 2 }
            let tile = Self.pick(among: live.mapValues(\.distance))
            focusedTile = tile
            focusedId = tile.flatMap { live[$0]?.channelId }
        }
    }
}

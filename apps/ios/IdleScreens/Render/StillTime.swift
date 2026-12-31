import Foundation

/// The scene time a still is sampled at — the same rule the server uses for
/// `/c/:id/thumb` (`idle-server/src/thumb-time.ts`).
///
/// A timeline scene often opens on an empty stage. Drawn at t = 0 it is a
/// bare background. Sample once the opening has played (20 s), but no later
/// than the middle of a short loop. Scenes without a timeline keep t = 0
/// unless a layer stages its entrance with `life`.
enum StillTime {
    static let timelineSampleMs: Double = 20_000

    /// Seconds, for `NativeSceneView.staticTime`.
    static func seconds(spec: SpecSubset, raw: JSONValue?) -> TimeInterval {
        milliseconds(spec: spec, raw: raw) / 1000
    }

    static func milliseconds(spec: SpecSubset, raw: JSONValue?) -> Double {
        if let raw, let timeline = SpecTimeline.timeline(of: raw) {
            if let duration = timeline.duration, duration.isFinite, duration > 0 {
                return min(timelineSampleMs, (duration / 2).rounded())
            }
            return timelineSampleMs
        }
        return lifeStagedMs(spec)
    }

    /// Once the last staged layer has fully entered (`enter + fade` plus each
    /// entity's `stagger` share), capped at 20 s. No `enter` ⇒ 0.
    static func lifeStagedMs(_ spec: SpecSubset) -> Double {
        var t = 0.0
        for layer in spec.layers {
            guard let life = layer.life, let enter = life.enter, enter.isFinite, enter > 0 else { continue }
            let fade = (life.fade?.isFinite == true && (life.fade ?? 0) >= 0) ? (life.fade ?? 1000) : 1000
            let stagger: Double
            if let s = life.stagger, s.isFinite, s > 0 {
                stagger = s * Double(max(0, layer.count - 1))
            } else {
                stagger = 0
            }
            t = max(t, enter + fade + stagger)
        }
        return min(timelineSampleMs, t.rounded(.up))
    }

    /// The spec as it looks at `ms`. Timeline keyframes are applied first so
    /// a still is the settled picture, not the opening frame.
    static func posed(spec: SpecSubset, raw: JSONValue?, at ms: Double) -> SpecSubset {
        guard let raw, SpecTimeline.hasTimeline(raw) else { return spec }
        let resolved = SpecTimeline.resolve(raw, at: ms)
        guard let data = try? JSONEncoder().encode(resolved),
              let posed = try? JSONDecoder().decode(SpecSubset.self, from: data) else { return spec }
        return posed
    }
}

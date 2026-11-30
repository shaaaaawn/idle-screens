import Foundation

/// Every word the player's chrome prints, as pure functions of app state.
/// The view only lays these out — so what the TV says about a scene ("who
/// made this", "you are in the past", "3 of 61") is testable without a
/// television, and cannot drift from the phone's wording unnoticed.
enum PlayerChrome {

    /// "Warp Tunnel · steered 36m ago · pi · glm-5.3" — scene first, then the
    /// shared SteerLine so the TV credits a scene the way the phone and the
    /// website do.
    static func creditLine(for channel: PublicChannel?, now: Date = Date()) -> String? {
        guard let channel else { return nil }
        let parts = [channel.saverLabel, SteerLine.text(for: channel, now: now)]
            .compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// "Earlier · Tidal Drift · 3d ago · spin" — the past scene's own name,
    /// when it aired, and who made it. A relay (the nightly curator, a
    /// schedule) put the scene on air without making it, so it is not
    /// credited as the author.
    static func pastLine(stop: ChannelFeed.Stop?, sceneLabel: String?, now: Date = Date()) -> String {
        guard let event = stop?.event else { return "Earlier" }
        let author = SteerLine.namedActor(event.actor)
        let label = [sceneLabel, event.label].compactMap { $0 }.first { !$0.isEmpty }
        let parts: [String?] = ["Earlier", label, SteerLine.ago(Int(event.at), now: now),
                                SceneCredit.isRelay(author) ? nil : author]
        return parts.compactMap { $0 }.joined(separator: " · ")
    }

    /// The right-hand hint: where you are, and the one key that matters.
    /// nil when there is nothing to say (a lone channel, live).
    static func positionLine(timeline: TVAppState.Timeline, stops: Int,
                             surf: (index: Int, count: Int)?) -> String? {
        switch timeline {
        case .past(let i):
            return "\(i + 1) of \(max(stops, i + 1)) back · Right for live"
        case .pinned:
            return "Sent from your phone · Right for live"
        case .held:
            return "Holding this scene · Play/Pause for live"
        case .live:
            guard let surf, surf.count > 1 else { return nil }
            return "\(surf.index) of \(surf.count)"
        }
    }

    /// A past scene's name for a card or a title: the scene's own label when
    /// the event carries one, else the summary with its verb and seed taken
    /// off ("published Aurora (seed 66)" → "Aurora").
    static func sceneTitle(_ event: ChannelEvent) -> String {
        if let label = event.label?.trimmingCharacters(in: .whitespaces), !label.isEmpty { return label }
        var text = event.summary ?? ""
        for verb in ["published ", "scheduled ", "recalled ", "queued "] where text.hasPrefix(verb) {
            text.removeFirst(verb.count)
            break
        }
        for pattern in [#" \(seed \d+\)$"#, #" from preset .*$"#, #" went live$"#] {
            if let range = text.range(of: pattern, options: .regularExpression) {
                text.removeSubrange(range)
            }
        }
        text = text.trimmingCharacters(in: .whitespaces)
        return text.isEmpty ? "Scene \(event.sceneId ?? event.id)" : text
    }

    /// "1:42" — what's left before Replay or Shuffle moves on.
    static func countdown(_ seconds: TimeInterval) -> String {
        let s = Swift.max(0, Int(seconds.rounded(.up)))
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    /// The line under the scrubber, left side: what the player is doing.
    static func modeLine(mode: TVAppState.PlayMode, timeline: TVAppState.Timeline,
                         stops: Int, paused: Bool, loading: Bool, viewers: Int?) -> String {
        if loading { return mode == .shuffle ? "Shuffling this channel's scenes…" : "Loading this channel's scenes…" }
        switch mode {
        case .live:
            if timeline == .held { return "Holding this scene · Play/Pause to follow live" }
            if case .pinned = timeline { return "Sent from your phone" }
            // A phone's push that is already in the history lands on `.past`.
            if case .past = timeline { return "An earlier scene" }
            let watching = (viewers ?? 0) > 0 ? " · \(viewers ?? 0) watching" : ""
            return "Following the agents as they steer" + watching
        case .replay:
            let position: String = {
                guard case .past(let i) = timeline, stops > 0 else { return "" }
                return " · scene \(stops - i) of \(stops)"
            }()
            return "Replay" + position + (paused ? " · paused" : "")
        case .shuffle:
            return "Shuffle · \(stops) scene\(stops == 1 ? "" : "s")" + (paused ? " · paused" : "")
        }
    }

    /// The shelf the current channel sits on (the grid's own running order),
    /// for the panel's Channels row: its title and the other channels on it.
    static func shelf(for channelId: String?, channels: [PublicChannel],
                      categories: [ChannelCategory]) -> (title: String, channels: [PublicChannel]) {
        let sections = HomeSections.build(channels: channels, categories: categories)
        if let channelId,
           let section = sections.first(where: { $0.channels.contains { $0.id == channelId } }) {
            let others = section.channels.filter { $0.id != channelId }
            if !others.isEmpty { return (section.title, others) }
        }
        let rest = ChannelFeed.latestFirst(channels).filter { $0.id != channelId }
        return ("Latest", Array(rest.prefix(12)))
    }

    /// Renderer identity per timeline position, so stepping crossfades.
    static func timelineKey(_ timeline: TVAppState.Timeline) -> String {
        if case .past(let i) = timeline { return "past-\(i)" }
        if case .pinned(let id) = timeline { return "pinned-\(id)" }
        return "live"
    }
}

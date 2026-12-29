import Foundation

/// Ranked channel search, as a pure function so the ordering is testable
/// without a keyboard.
///
/// Typing on a Siri Remote is expensive, so short queries have to be worth
/// the effort: every token must match somewhere (AND, not OR), and matches
/// are ranked by how directly they hit — a channel literally called "lobby"
/// outranks one that merely carries a "lobby" tag.
enum ChannelSearch {

    static func results(query: String,
                        channels: [PublicChannel],
                        categories: [ChannelCategory] = []) -> [PublicChannel] {
        let tokens = normalize(query)
        guard !tokens.isEmpty else { return [] }

        // Category titles are searchable too: "style" should find the
        // channels on the Style studies shelf even though none of them say
        // the word themselves.
        var categoryTitles: [String: [String]] = [:]
        for category in categories {
            let title = fold(category.displayTitle)
            for id in category.channelIds {
                categoryTitles[id, default: []].append(title)
            }
        }

        let scored: [(channel: PublicChannel, score: Double)] = channels.compactMap { channel in
            var total = 0.0
            for token in tokens {
                let best = score(channel: channel, token: token,
                                 categoryTitles: categoryTitles[channel.id] ?? [])
                // One miss disqualifies: with two words the reader means both.
                guard best > 0 else { return nil }
                total += best
            }
            return (channel, total)
        }

        return scored
            .sorted { a, b in
                if a.score != b.score { return a.score > b.score }
                if a.channel.isFeatured != b.channel.isFeatured { return a.channel.isFeatured }
                let la = a.channel.lastEventAt ?? 0, lb = b.channel.lastEventAt ?? 0
                if la != lb { return la > lb }
                return a.channel.id < b.channel.id
            }
            .map(\.channel)
    }

    // MARK: - Internals

    static func normalize(_ query: String) -> [String] {
        fold(query)
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map(String.init)
            .filter { !$0.isEmpty }
    }

    /// Lower case, accents off, hyphens as spaces, as the website's search
    /// folds: "field lines" finds `field-lines`, "cafe" finds "Café".
    static func fold(_ text: String) -> String {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
            .replacingOccurrences(of: "-", with: " ")
            .replacingOccurrences(of: "_", with: " ")
    }

    private static func score(channel: PublicChannel, token: String,
                              categoryTitles: [String]) -> Double {
        let label = fold(channel.displayLabel)
        let id = fold(channel.id)
        var best = 0.0

        if label == token { best = max(best, 100) }
        else if label.hasPrefix(token) { best = max(best, 60) }
        else if label.contains(token) { best = max(best, 40) }

        if id == token { best = max(best, 80) }
        else if id.contains(token) { best = max(best, 25) }

        for tag in channel.tags ?? [] {
            let tag = fold(tag)
            if tag == token { best = max(best, 50) }
            else if tag.contains(token) { best = max(best, 20) }
        }

        if categoryTitles.contains(where: { $0.contains(token) }) {
            best = max(best, 15)
        }
        // The saver id is how someone finds every warp channel at once.
        if let saver = channel.classicSaverId.map(fold) {
            if saver == token { best = max(best, 45) }
            else if saver.contains(token) { best = max(best, 18) }
        }
        // The scene's own name is what is actually on screen — someone who
        // saw "Warp Tunnel" searches for that, not for the channel that
        // happened to be showing it.
        if let scene = channel.saverLabel.map(fold) {
            if scene == token { best = max(best, 70) }
            else if scene.hasPrefix(token) { best = max(best, 45) }
            else if scene.contains(token) { best = max(best, 30) }
        }
        // Who made it. The iPhone's insight: "claude ocean" is a real query,
        // because people browse this catalog by the agent and model behind a
        // scene as much as by its name.
        for credit in [channel.lastSteer?.actor, channel.lastSteer?.model,
                       channel.lastSteer?.harness].compactMap({ $0.map(fold) })
        where credit != "agent" {
            if credit == token { best = max(best, 35) }
            else if credit.contains(token) { best = max(best, 22) }
        }
        // What it plays next: the weakest claim, but a real one.
        if let next = PosterWords.upcoming(channel.timeCard), fold(next).contains(token) {
            best = max(best, 10)
        }
        return best
    }
}

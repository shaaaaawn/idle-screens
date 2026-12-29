import Foundation

/// What the listing says about a channel's time: what is holding it now and
/// what comes next (`timeCard` on a row of `/api/channels`, written by the
/// server's `src/time-card.ts`). Times are absolute epoch ms, so a card does
/// not go stale as the clock moves; a reader drops what has passed.
struct TimeCard: Decodable, Equatable, Sendable {
    /// On top right now: a scene window, an overlay, a pause, slow motion, quiet hours.
    struct On: Decodable, Equatable, Sendable {
        let kind: String
        let label: String?
        /// nil: until someone ends it.
        let endsAt: Double?
    }

    struct Next: Decodable, Equatable, Sendable {
        let label: String
        let at: Double
        let quiet: Bool?
    }

    struct Cue: Decodable, Equatable, Sendable {
        let label: String
        let expiresAt: Double?
    }

    let on: On?
    let paused: Bool?
    let next: Next?
    let cue: Cue?

    init(on: On? = nil, paused: Bool? = nil, next: Next? = nil, cue: Cue? = nil) {
        self.on = on
        self.paused = paused
        self.next = next
        self.cue = cue
    }

    private enum CodingKeys: String, CodingKey { case on, paused, next, cue }

    /// Each part on its own: a kind of window this build has never heard of
    /// must not take the "next" line down with it.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        on = (try? c.decodeIfPresent(On.self, forKey: .on)) ?? nil
        paused = (try? c.decodeIfPresent(Bool.self, forKey: .paused)) ?? nil
        next = (try? c.decodeIfPresent(Next.self, forKey: .next)) ?? nil
        cue = (try? c.decodeIfPresent(Cue.self, forKey: .cue)) ?? nil
    }
}

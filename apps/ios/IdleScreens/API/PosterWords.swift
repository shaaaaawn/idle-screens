import Foundation

/// The words on a channel's poster, for someone who has never steered one: no
/// ids, no "steered", no harness.
///
/// A port of the website's `site/src/features/gallery/posterWords.ts`, so a
/// card reads the same on the phone, the TV and the web. `PosterWordsTests`
/// carries that file's own cases; change both together.
enum PosterWords {
    struct Pair: Equatable {
        let when: String
        let what: String
    }

    /// The built-in savers' ids. A channel playing one has no scene name to
    /// give: thirty fish tanks are all "metaquarium", and what tells them
    /// apart is what their channels are called.
    static let classicSavers: Set<String> = [
        "toasters", "dvd", "warp", "fish", "rainstorm", "hard-rain", "globe", "spotlight",
        "fade-out", "bouncing-ball", "messages", "pipes", "bsod", "flurry", "fluid",
        "reaction-diffusion", "mystify", "metaquarium", "black-hole", "catwalk",
    ]

    /// The big line: the scene that is on, or the channel when the scene has
    /// no name of its own.
    static func title(scene: String?, channel: String) -> String {
        guard let scene, !scene.isEmpty, !classicSavers.contains(scene) else { return channel }
        return scene
    }

    /// `claude-opus-5-6` → "Claude Opus 5.6". A model with no name here keeps
    /// its own id, without the vendor path.
    static func modelName(_ model: String) -> String {
        let id = model.split(separator: "/").last.map(String.init) ?? model
        guard let m = id.wholeMatch(of: /claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{8})?/) else { return id }
        let family = m.1.prefix(1).uppercased() + m.1.dropFirst()
        return "Claude \(family) \(m.2)" + (m.3.map { ".\($0)" } ?? "")
    }

    /// The scene an event put on the channel, by its label; nil for any other
    /// event (a time zone set, a preset saved).
    static func sceneMade(_ summary: String) -> String? {
        if let m = summary.wholeMatch(of: /published (.*) (?:\(seed [^)]*\)|as a window until \S+)/) { return String(m.1) }
        if let m = summary.wholeMatch(of: /scheduled (.*) went live(?: \(.*\))?/) { return String(m.1) }
        return nil
    }

    /// "Made by Spin with Claude Opus 5.6", or as much of it as is known, and
    /// only when the listing's last event is this scene's own: whoever set a
    /// time zone or recalled an old scene did not make it.
    static func credit(_ steer: PublicChannel.Steer?, scene: String) -> String? {
        guard let steer, let summary = steer.summary, sceneMade(summary) == scene else { return nil }
        // An agent that gave no name is recorded under its harness: a tool, not a who.
        let who = SteerLine.namedActor(steer.actor).flatMap { $0 == steer.harness ? nil : $0 }
        let model = steer.model.flatMap { $0.isEmpty ? nil : modelName($0) }
        if let who { return "Made by \(who)" + (model.map { " with \($0)" } ?? "") }
        return model.map { "Made with \($0)" }
    }

    static func ago(_ atMs: Double, now: Date) -> String {
        let s = max(0, Int((now.timeIntervalSince1970 * 1000 - atMs) / 1000))
        func n(_ v: Int, _ unit: String) -> String { "\(v) \(unit)\(v == 1 ? "" : "s") ago" }
        if s < 60 { return "Just now" }
        if s < 3600 { return n(s / 60, "minute") }
        if s < 86_400 { return n(s / 3600, "hour") }
        return n(s / 86_400, "day")
    }

    /// How long "Due at" stands on a page left open.
    private static let dueFor: Double = 6 * 3_600_000

    private static func label(_ next: TimeCard.Next) -> String { next.quiet == true ? "Quiet hours" : next.label }

    private static func stands(_ next: TimeCard.Next, _ nowMs: Double) -> Bool { nowMs - next.at < dueFor }

    /// What a poster may still name as coming: nil once it is long past.
    static func upcoming(_ card: TimeCard?, now: Date = Date()) -> String? {
        guard let next = card?.next, stands(next, now.timeIntervalSince1970 * 1000) else { return nil }
        return label(next)
    }

    /// When something happens there, and what: what the channel is held on
    /// first, then what is next, then when anyone last did anything. Times are
    /// on the viewer's own clock; a bare time on a wall of channels can only
    /// be read as theirs.
    static func comingUp(_ card: TimeCard?, lastEventAt: Int?, now: Date = Date(),
                         timeZone: TimeZone = .current) -> Pair? {
        let nowMs = now.timeIntervalSince1970 * 1000
        func at(_ ms: Double) -> String {
            clock(ms, timeZone) + dayWord(ms, from: nowMs, timeZone)
        }
        func back(_ end: Double?) -> String { end.map { "Back at \(at($0))" } ?? "Back later" }
        if let on = card?.on, on.endsAt.map({ $0 > nowMs }) ?? true {
            if on.kind == "quiet" { return Pair(when: "Quiet hours", what: back(on.endsAt)) }
            if on.kind == "pause" { return Pair(when: "Paused", what: back(on.endsAt)) }
        }
        if card?.paused == true { return Pair(when: "Paused", what: "Back later") }
        let next = card?.next
        let what = next.map(label) ?? ""
        if let next, next.at > nowMs { return Pair(when: "Next at \(at(next.at))", what: what) }
        if let cue = card?.cue, cue.expiresAt.map({ $0 > nowMs }) ?? true {
            return Pair(when: "Next, on cue", what: cue.label)
        }
        // The listing is as old as the page: this was booked, and may have been cancelled since.
        if let next, stands(next, nowMs) { return Pair(when: "Due at \(at(next.at))", what: what) }
        if let lastEventAt, lastEventAt > 0 { return Pair(when: "Last active", what: ago(Double(lastEventAt), now: now)) }
        return nil
    }

    /// "3:14 pm".
    private static func clock(_ ms: Double, _ zone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let t = calendar.dateComponents([.hour, .minute], from: Date(timeIntervalSince1970: ms / 1000))
        let hour = t.hour ?? 0, minute = t.minute ?? 0
        return "\(hour % 12 == 0 ? 12 : hour % 12):\(minute < 10 ? "0" : "")\(minute) \(hour < 12 ? "am" : "pm")"
    }

    /// " tomorrow" or " in 3 days" when `ms` falls on a later day.
    private static func dayWord(_ ms: Double, from nowMs: Double, _ zone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        func day(_ ms: Double) -> Date { calendar.startOfDay(for: Date(timeIntervalSince1970: ms / 1000)) }
        let d = calendar.dateComponents([.day], from: day(nowMs), to: day(ms)).day ?? 0
        return d == 1 ? " tomorrow" : d > 1 ? " in \(d) days" : ""
    }
}

extension PublicChannel {
    /// The poster's big line (`PosterWords.title`).
    var posterTitle: String { PosterWords.title(scene: saverLabel, channel: displayLabel) }

    /// The channel's own name, when the title is not already saying it.
    var posterKicker: String? { posterTitle == displayLabel ? nil : displayLabel }

    var posterCredit: String? {
        guard let saverLabel, !saverLabel.isEmpty else { return nil }
        return PosterWords.credit(lastSteer, scene: saverLabel)
    }

    func posterNext(now: Date = Date()) -> PosterWords.Pair? {
        PosterWords.comingUp(timeCard, lastEventAt: lastEventAt, now: now)
    }

    /// What VoiceOver says for a card: the words on it, in order. `credited`
    /// for the tall posters, the only ones with room for who made it.
    func posterSpoken(credited: Bool = false, now: Date = Date()) -> String {
        [posterKicker, posterTitle, credited ? posterCredit : nil, posterNext(now: now).map { "\($0.when): \($0.what)" }]
            .compactMap { $0 }.joined(separator: ", ")
    }
}

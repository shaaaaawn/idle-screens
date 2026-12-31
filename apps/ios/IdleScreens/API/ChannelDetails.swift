import Foundation

/// The half of a channel row the slim listing leaves out: what its poster
/// draws and what a mix republishes. Read from the channel's own
/// `GET /c/:id/state` by the same `PublicChannel` decoder that read the full
/// listing, so a poster is the one the full listing gave.
struct ChannelDetail: Equatable, Sendable {
    let spec: SpecSubset?
    let rawSpec: JSONValue?
    let classicSaverId: String?
    let classicParams: [String: String]
    /// `lastEvent.at` of the `/state` this came from. The listing carries the
    /// same field, and a publish or a steer moves both (checked on all 56
    /// prod channels, 2026-11-16), so it is the freshness key.
    let lastEventAt: Int?

    init(spec: SpecSubset?, rawSpec: JSONValue?, classicSaverId: String?,
         classicParams: [String: String], lastEventAt: Int?) {
        self.spec = spec
        self.rawSpec = rawSpec
        self.classicSaverId = classicSaverId
        self.classicParams = classicParams
        self.lastEventAt = lastEventAt
    }

    /// The scene half of a row decoded from a full shape (`/state`, the
    /// reduced copy on disk, or a full listing row).
    init(row: PublicChannel) {
        self.init(spec: row.spec, rawSpec: row.rawSpec, classicSaverId: row.classicSaverId,
                  classicParams: row.classicParams, lastEventAt: row.lastEventAt)
    }

    /// Decode reduced bytes (`Reduced.bytes`) — what is kept on disk.
    init?(reduced bytes: Data) {
        guard let row = try? JSONDecoder().decode(PublicChannel.self, from: bytes) else { return nil }
        self.init(row: row)
    }

    /// Exactly the keys `PublicChannel`'s decoder reads for the scene half,
    /// from a `/state` or a full listing row. A Screen Test reel's `/state` is
    /// up to 800 KB: the spec twice (`scene.spec` and `resolvedSpec` are the
    /// same document on every unsteered channel) and its steerable paths per
    /// segment. This keeps the spec once and the scene's track, which is where
    /// a tank's look lives (`classicParams`).
    struct Reduced: Codable {
        var resolvedSpec: JSONValue?
        var scene: Scene?
        var lastEvent: LastEvent?
        var access: String?

        struct Scene: Codable {
            /// Kept only when there is no `resolvedSpec`: the decoder reads it
            /// as the fallback, and `resolvedSpec` is it with the deltas applied.
            var spec: JSONValue?
            var track: JSONValue?
        }

        struct LastEvent: Codable {
            var at: Int?
        }

        /// The reduced form of a `/state` (or full listing row) body.
        static func from(_ data: Data) -> Reduced? {
            guard let reduced = try? JSONDecoder().decode(Reduced.self, from: data) else { return nil }
            guard reduced.resolvedSpec != nil, reduced.scene?.spec != nil else { return reduced }
            // The decoder falls back to `scene.spec` when `resolvedSpec` does
            // not read as a spec, so drop it only if the poster comes out the
            // same without it.
            var slim = reduced
            slim.scene?.spec = nil
            if let want = try? JSONDecoder().decode(PublicChannel.self, from: data),
               let bytes = slim.bytes, let got = ChannelDetail(reduced: bytes),
               got == ChannelDetail(row: want) {
                return slim
            }
            return reduced
        }

        /// Always names `resolvedSpec` and `scene`, null or not, so the bytes
        /// read back as a row whose scene half is known.
        var bytes: Data? {
            var object: [String: JSONValue] = [
                "resolvedSpec": resolvedSpec ?? .null,
                "scene": scene.map { scene in
                    var s: [String: JSONValue] = [:]
                    if let spec = scene.spec { s["spec"] = spec }
                    if let track = scene.track { s["track"] = track }
                    return .object(s)
                } ?? .null,
            ]
            if let at = lastEvent?.at { object["lastEvent"] = .object(["at": .int(at)]) }
            if let access { object["access"] = .string(access) }
            return try? JSONEncoder().encode(JSONValue.object(object))
        }
    }
}

/// Fills in the scene half of the slim listing's rows, a channel at a time,
/// when something on screen needs it.
///
/// - `want` is called by a tile as it appears. Up to `maxRunning` reads run
///   at once, the most recently wanted first: after a fast scroll the tiles
///   now on screen go before the ones that already scrolled past (`unwant`
///   drops those that never started).
/// - A detail is kept by `lastEvent.at`. One that is at least as new as the
///   listing's row is never fetched again, on this launch or the next: the
///   reduced `/state` is on disk (`GalleryClient.fetchDetail`).
/// - A scene kept on disk is read when its tile first asks, not at launch:
///   reading all of them there held the first frame for seconds, longer with
///   every channel ever seen. It is shown at once, and the network is asked
///   only when the listing says it is out of date.
/// - Arrivals are handed over in batches (`onArrive`), not one by one: each
///   write to the app's `channels` re-evaluates the whole wall, and the
///   lowest Apple TV this ships to feels every one.
/// - Never everything at once: all 56 prod `/state`s come to 3.7 MB (325 KB
///   brotli), more than the full listing this replaces. Only what is seen.
@MainActor
final class ChannelDetails {
    private let gallery: GalleryClient
    private(set) var known: [String: ChannelDetail]
    /// Most recently wanted last.
    private var queue: [String] = []
    private var running: Set<String> = []
    private var failedAt: [String: Date] = [:]
    /// The listing's time for each queued channel, to judge a disk copy by.
    private var wantedAt: [String: Int] = [:]
    private var readFromDisk: Set<String> = []
    /// Rows that are private now. The disk only holds scenes read while a
    /// channel was public, and one that has since closed must not show its
    /// old scene to a phone whose key is refused.
    private var gated: Set<String> = []
    /// Wanted and not since let go, counted per asker: a channel on screen
    /// twice, or prefetched while a page shows it, stays until the last one
    /// lets go. What `refresh` re-asks for.
    private var shown: [String: Int] = [:]
    /// Asked for while its read was already in flight, with the newest
    /// listing time seen: the read that lands may be older than that, so it
    /// is queued again once it has landed.
    private var again: [String: Int] = [:]
    private var arrived: [String: ChannelDetail] = [:]
    private var flush: Task<Void, Never>?
    /// Every detail that landed in one beat, on the main actor.
    var onArrive: ([String: ChannelDetail]) -> Void = { _ in }

    static let maxRunning = 4
    /// A read that failed is not retried by every tile redraw.
    static let retryAfter: TimeInterval = 30
    static let coalesce: Duration = .milliseconds(120)

    init(gallery: GalleryClient, cached: [String: ChannelDetail] = [:]) {
        self.gallery = gallery
        self.known = cached
    }

    /// Whether a still drawn from the scene on the row may be filed under
    /// the listing's `lastEventAt`. A fresh listing is filled with the scene
    /// already known (`apply`), so the row can carry the new time and the
    /// previous scene until `/state` lands. Filing that drawing under the
    /// new time would mark it current and the card would never redraw.
    nonisolated static func mayFileLocalStill(detailLoaded: Bool, knowsDetail: Bool, fresh: Bool) -> Bool {
        if knowsDetail { return fresh }
        return detailLoaded
    }

    /// Whether what is known for `id` is at least as new as a listing row
    /// last changed at `lastEventAt`.
    func isFresh(_ id: String, lastEventAt: Int?) -> Bool {
        guard let have = known[id] else { return false }
        guard let lastEventAt else { return true }
        guard let haveAt = have.lastEventAt else { return false }
        return haveAt >= lastEventAt
    }

    /// Whether `id`'s last read failed and is still inside `retryAfter`: the
    /// backoff a tile redraw waits out.
    func isBackingOff(_ id: String) -> Bool {
        guard let failed = failedAt[id] else { return false }
        return Date().timeIntervalSince(failed) < Self.retryAfter
    }

    /// A tile showing `channel` is on screen: fetch its scene unless what is
    /// known is current.
    func want(_ channel: PublicChannel) {
        let id = channel.id
        shown[id, default: 0] += 1
        if channel.access == "private" { gated.insert(id) } else { gated.remove(id) }
        guard !isFresh(id, lastEventAt: channel.lastEventAt) else { return }
        if running.contains(id) {
            if let at = channel.lastEventAt { again[id] = max(again[id] ?? 0, at) }
            return
        }
        guard !isBackingOff(id) else { return }
        wantedAt[id] = channel.lastEventAt
        queue.removeAll { $0 == id }
        queue.append(id)
        pump()
    }

    /// The tile went off screen: a read that has not started is dropped.
    func unwant(_ id: String) {
        if let n = shown[id], n > 1 { shown[id] = n - 1 } else { shown[id] = nil }
        queue.removeAll { $0 == id }
    }

    /// A fresh listing landed. A tile already on screen will not appear again
    /// to ask, so the ones whose channel changed since their scene was read
    /// are asked for here; until it lands the old poster stays.
    func refresh(_ rows: [PublicChannel]) {
        for row in rows where shown[row.id] != nil {
            // One ask per listing, so a failed read's backoff does not hold
            // a tile on a poster the listing already says is old.
            failedAt[row.id] = nil
            let asks = shown[row.id] ?? 0
            want(row)
            // `want` counts as an asker; a refresh is not one.
            shown[row.id] = asks
        }
    }

    /// `rows` with the scenes that landed in `batch`. An older scene never
    /// replaces one a row already shows: an arrival older than the listing's
    /// `lastEventAt` is held back (a read in flight while the listing
    /// advanced; `refresh` has asked again for the newer one). The row carries
    /// the listing's time, not its scene's, so this can also hold back an
    /// arrival newer than the scene shown but older than the listing — the
    /// re-ask replaces it. A row with no scene yet takes anything, since an
    /// old poster beats none.
    static func merge(_ batch: [String: ChannelDetail], into rows: [PublicChannel]) -> [PublicChannel] {
        rows.map { row in
            guard let detail = batch[row.id] else { return row }
            if row.detailLoaded, let at = row.lastEventAt, let have = detail.lastEventAt, have < at { return row }
            return row.with(detail)
        }
    }

    /// Learn the scene half of rows decoded whole (a channel's `/state`, the
    /// full-listing cache an earlier build wrote), so the slim rows that
    /// replace them keep their posters. Only rows decoded straight from a full
    /// shape: a row this class filled carries the listing's `lastEventAt`, not
    /// its detail's.
    func absorb(_ rows: [PublicChannel]) {
        for row in rows where row.detailLoaded {
            let detail = ChannelDetail(row: row)
            if let have = known[row.id], (have.lastEventAt ?? 0) > (detail.lastEventAt ?? 0) { continue }
            known[row.id] = detail
        }
    }

    /// `rows` with every known scene filled in — stale ones included: an old
    /// poster beats none while `want` fetches the new one.
    func apply(to rows: [PublicChannel]) -> [PublicChannel] {
        rows.map { row in
            guard !row.detailLoaded, let detail = known[row.id] else { return row }
            return row.with(detail)
        }
    }

    /// Read a channel's scene now, past the queue — for a mix, which must
    /// republish what the source shows at the moment of the tap.
    func fetchNow(_ id: String) async throws -> ChannelDetail {
        let detail = try await gallery.fetchDetail(channelId: id)
        landed(id, detail, wasRunning: false)
        return detail
    }

    private func pump() {
        while running.count < Self.maxRunning, let id = queue.popLast() {
            running.insert(id)
            let gallery = self.gallery
            let tryDisk = known[id] == nil && !gated.contains(id) && readFromDisk.insert(id).inserted
            Task { [weak self] in
                if tryDisk, let kept = await gallery.cachedDetail(id), self?.keep(id, kept) == true { return }
                let detail = try? await gallery.fetchDetail(channelId: id)
                self?.landed(id, detail, wasRunning: true)
            }
        }
    }

    /// Show the scene read from disk. True when it is current, so there is
    /// nothing to fetch.
    private func keep(_ id: String, _ detail: ChannelDetail) -> Bool {
        // Something newer landed meanwhile (`fetchNow`, a row read whole).
        if known[id] == nil {
            known[id] = detail
            arrived[id] = detail
            scheduleFlush()
        }
        guard isFresh(id, lastEventAt: again[id] ?? wantedAt[id]) else { return false }
        again[id] = nil
        running.remove(id)
        pump()
        return true
    }

    private func landed(_ id: String, _ detail: ChannelDetail?, wasRunning: Bool) {
        if wasRunning { running.remove(id) }
        if let detail {
            // A read that started earlier can land after a newer one (a mix's
            // `fetchNow` racing a tile's): never replace newer with older.
            if let have = known[id]?.lastEventAt, let at = detail.lastEventAt, at < have { pump(); return }
            known[id] = detail
            failedAt[id] = nil
            arrived[id] = detail
            scheduleFlush()
            if wasRunning, let at = again.removeValue(forKey: id), shown[id] != nil,
               !isFresh(id, lastEventAt: at), !queue.contains(id) {
                queue.append(id)
            }
        } else {
            failedAt[id] = Date()
            again[id] = nil
        }
        pump()
    }

    private func scheduleFlush() {
        guard flush == nil else { return }
        flush = Task { [weak self] in
            try? await Task.sleep(for: Self.coalesce)
            // A write to `channels` re-evaluates the whole wall. Mid-scroll
            // that is a visible hitch, once per handful of tiles; the tiles
            // show the server's picture until then.
            await ScrollActivity.shared.settled()
            guard let self else { return }
            let batch = arrived
            arrived = [:]
            flush = nil
            if !batch.isEmpty { onArrive(batch) }
        }
    }
}

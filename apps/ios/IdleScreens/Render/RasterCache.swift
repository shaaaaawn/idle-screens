import UIKit

/// The rasters `PathRaster` has drawn, bounded by bytes.
///
/// Unbounded, a scroll down the wall kept 6 GB. A plain cost limit that
/// evicted whatever a playing scene still needed made 4K frames redraw every
/// shape. The soft `limit` therefore prefers to drop rasters nothing has
/// drawn for `keepFor`. Morphs and path keyframes mint a new raster every
/// tick, though, and those one-shot frames used to sit until the cache hit
/// 512 MB — enough, with the rest of the renderer, to jetsam the tvOS app.
/// Idle entries now leave even when the cache is under `limit`, and
/// `hardLimit` is a ceiling the cache never crosses: a memory warning or a
/// morph storm drops the least-recently drawn rasters rather than growing.
final class RasterCache: @unchecked Sendable {
    private struct Entry {
        let raster: PathRaster.Raster
        let cost: Int
        var lastUsed: TimeInterval
    }

    static let keepFor: TimeInterval = 2

    private let limit: Int
    private let hardLimit: Int
    private let keepFor: TimeInterval
    private let now: @Sendable () -> TimeInterval
    // Everything below is guarded by `lock`: Canvas may draw off the main thread.
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]
    private var total = 0
    private var lastSweep: TimeInterval = -.infinity
    private var sweepQueued = false

    init(limit: Int, hardLimit: Int? = nil, keepFor: TimeInterval = RasterCache.keepFor,
         now: @escaping @Sendable () -> TimeInterval = { CACurrentMediaTime() }) {
        self.limit = limit
        // Soft limit may be exceeded by a scene that is on screen; the hard
        // ceiling may not. Defaulting to 4× keeps existing "scene bigger than
        // the limit" behaviour while still bounding a morph storm.
        self.hardLimit = max(limit, hardLimit ?? limit * 4)
        self.keepFor = keepFor
        self.now = now
        // NSCache did this by itself. The cache lives as long as the app, so
        // the observer is never removed.
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification,
                                               object: nil, queue: nil) { [weak self] _ in
            // A warning on tvOS is the last chance before jetsam: drop every
            // raster, including the ones drawn this frame. The next frame
            // redraws what is still on screen.
            self?.trim(to: 0, force: true)
        }
    }

    var bytes: Int { lock.withLock { total } }

    func raster(for key: String) -> PathRaster.Raster? {
        lock.withLock {
            guard let index = entries.index(forKey: key) else { return nil }
            entries.values[index].lastUsed = now()
            return entries.values[index].raster
        }
    }

    func store(_ raster: PathRaster.Raster, for key: String, cost: Int) {
        lock.withLock {
            if let old = entries[key] { total -= old.cost }
            let t = now()
            entries[key] = Entry(raster: raster, cost: cost, lastUsed: t)
            total += cost
            // Morph leftovers are idle within a frame or two. Drop them even
            // when the cache is still under `limit`, or a looping timeline
            // fills the budget and never gives it back.
            if t - lastSweep > 0.25 {
                lastSweep = t
                sweepIdle(at: t)
            }
            if total > limit {
                sweepIdle(at: t)
            }
            if total > hardLimit {
                evictOldest(to: hardLimit)
            }
            queueSweep()
        }
    }

    func trim(to bytes: Int, force: Bool = false) {
        lock.withLock {
            if force {
                evictOldest(to: bytes)
            } else {
                sweepIdle(at: now(), to: bytes)
            }
        }
        // What was on screen just now may be gone in a moment, and under the
        // limit nothing else would come back for it.
        guard !force, self.bytes > bytes else { return }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + keepFor + 0.5) { [weak self] in
            guard let self else { return }
            lock.withLock { self.sweepIdle(at: self.now(), to: bytes) }
        }
    }

    /// Call with `lock` held. Sprites bake their shapes once and never ask
    /// again, so waiting for the next `store` would keep them for the whole
    /// scene. Looks again until idle rasters are gone.
    private func queueSweep() {
        // Schedule while anything remains: a scene that bakes once and never
        // stores again would otherwise keep idle rasters under the soft limit.
        guard !sweepQueued, !entries.isEmpty else { return }
        sweepQueued = true
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + keepFor + 0.5) { [weak self] in
            guard let self else { return }
            lock.withLock {
                self.sweepQueued = false
                self.sweepIdle(at: self.now())
                if self.total > self.hardLimit { self.evictOldest(to: self.hardLimit) }
                self.queueSweep()
            }
        }
    }

    /// Oldest idle first. `to` defaults to 0 so unused rasters leave even
    /// when the cache is under its soft limit.
    private func sweepIdle(at t: TimeInterval, to bytes: Int = 0) {
        let idle = entries.filter { t - $0.value.lastUsed > keepFor }
            .sorted { $0.value.lastUsed < $1.value.lastUsed }
        for (key, entry) in idle {
            guard total > bytes else { return }
            entries[key] = nil
            total -= entry.cost
        }
    }

    /// Drop least-recently drawn rasters until `bytes`, including ones still
    /// on screen. Used for the hard ceiling and for memory warnings.
    private func evictOldest(to bytes: Int) {
        let ordered = entries.sorted { $0.value.lastUsed < $1.value.lastUsed }
        for (key, entry) in ordered {
            guard total > bytes else { return }
            entries[key] = nil
            total -= entry.cost
        }
    }
}

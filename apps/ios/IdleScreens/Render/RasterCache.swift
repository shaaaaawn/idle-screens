import UIKit

/// The rasters `PathRaster` has drawn, bounded by bytes, but never at the
/// expense of what is on screen.
///
/// Unbounded, a scroll down the wall kept 6 GB. A plain cost limit was worse
/// in its own way: a 4K scene can need more than any sensible limit, so each
/// frame evicted what the next one drew and half the main thread went on
/// redrawing. So the limit only takes rasters nothing has drawn for
/// `keepFor`; a scene bigger than the limit goes over it while it plays.
final class RasterCache: @unchecked Sendable {
    private struct Entry {
        let raster: PathRaster.Raster
        let cost: Int
        var lastUsed: TimeInterval
    }

    static let keepFor: TimeInterval = 2

    private let limit: Int
    private let now: @Sendable () -> TimeInterval
    // Everything below is guarded by `lock`: Canvas may draw off the main thread.
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]
    private var total = 0
    private var lastSweep: TimeInterval = -.infinity
    private var sweepQueued = false

    init(limit: Int, now: @escaping @Sendable () -> TimeInterval = { CACurrentMediaTime() }) {
        self.limit = limit
        self.now = now
        // NSCache did this by itself. The cache lives as long as the app, so
        // the observer is never removed.
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification,
                                               object: nil, queue: nil) { [weak self] _ in
            self?.trim(to: 0)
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
            // A sweep that could free nothing is not worth repeating for every
            // shape of a scene that is over the limit on its own.
            guard total > limit else { return }
            if t - lastSweep > 0.25 {
                lastSweep = t
                sweep(to: limit, at: t)
            }
            queueSweep()
        }
    }

    func trim(to bytes: Int) {
        lock.withLock { sweep(to: bytes, at: now()) }
        // What was on screen just now may be gone in a moment, and under the
        // limit nothing else would come back for it.
        guard self.bytes > bytes else { return }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + Self.keepFor + 0.5) { [weak self] in
            guard let self else { return }
            lock.withLock { self.sweep(to: bytes, at: self.now()) }
        }
    }

    /// Call with `lock` held. Sprites bake their shapes once and never ask
    /// again, so waiting for the next `store` would keep them for the whole
    /// scene. Looks again until the cache is back under its limit.
    private func queueSweep() {
        guard total > limit, !sweepQueued else { return }
        sweepQueued = true
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + Self.keepFor + 0.5) { [weak self] in
            guard let self else { return }
            lock.withLock {
                self.sweepQueued = false
                self.sweep(to: self.limit, at: self.now())
                self.queueSweep()
            }
        }
    }

    /// Oldest first, leaving whatever was drawn within `keepFor`.
    private func sweep(to bytes: Int, at t: TimeInterval) {
        let idle = entries.filter { t - $0.value.lastUsed > Self.keepFor }
            .sorted { $0.value.lastUsed < $1.value.lastUsed }
        for (key, entry) in idle {
            guard total > bytes else { return }
            entries[key] = nil
            total -= entry.cost
        }
    }
}

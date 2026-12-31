import SwiftUI
import UIKit

/// Every channel's still picture, kept once: in memory while the app runs, on
/// disk between runs.
///
/// The wall used to ask the network for a card each time its tile scrolled
/// back in, and a card the edge has not served lately takes a second or two
/// to arrive (measured 2026-12-31: 1.1 s in the middle, 0.2 s when it has).
/// So a picture seen before shows at once, and is replaced only when the
/// channel has changed since.
@MainActor
final class PictureStore {
    static let shared = PictureStore()

    enum Shape: String, Sendable {
        /// The 1200 x 630 link card, nearly every channel's.
        case card
        /// The upright poster a 3D tank gets, composed for a tall card.
        case upright
    }

    /// Newest-wanted first: what is on screen goes before what was scrolled
    /// past, and both before what is only being fetched ahead.
    static let maxRunning = 6
    /// A picture the server says is of an older scene is asked for again, but
    /// not by every tile that comes back into view.
    static let recheckAfter: TimeInterval = 300

    private final class Kept {
        let image: UIImage
        let version: Int
        let isCurrent: Bool
        let at = Date()
        init(_ image: UIImage, version: Int, isCurrent: Bool) {
            self.image = image; self.version = version; self.isCurrent = isCurrent
        }
    }

    private struct Job {
        let key: String
        let version: Int
        let urls: [URL]
    }

    private let memory: NSCache<NSString, Kept> = {
        let cache = NSCache<NSString, Kept>()
        cache.totalCostLimit = 96 * 1024 * 1024
        return cache
    }()
    private let directory: URL
    /// What is on disk, by key: the version each file was saved for.
    private lazy var onDisk: [String: Int] = Self.index(of: directory)
    private var queue: [Job] = []
    private var running: Set<String> = []
    /// Being fetched when the channel closed: the answer is thrown away.
    private var revoked: Set<String> = []
    private var waiting: [String: [UUID: CheckedContinuation<Void, Never>]] = [:]
    /// Answered with no picture, so nothing to ask again for that version.
    private var without: [String: Int] = [:]

    init(directory: URL? = nil) {
        self.directory = directory
            ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("channel-pictures-v1-\(URL(string: Config.baseURL)?.host ?? "unknown")", isDirectory: true)
    }

    static func key(_ channelId: String, _ shape: Shape) -> String { "\(channelId)~\(shape.rawValue)" }

    /// Whether this channel's pictures may be held or shown at all. They are
    /// asked for with no key, so any there is of a private channel is from
    /// when it was public. A row that does not say (a key's stand-in, its
    /// read failed) is not known to be public; every listed row is.
    static func holds(_ channel: PublicChannel) -> Bool { channel.access == "public" }

    /// The channel closed: nothing from when it was open is shown again.
    func forget(_ channelId: String) {
        for shape in [Shape.card, .upright] {
            let key = Self.key(channelId, shape)
            memory.removeObject(forKey: key as NSString)
            queue.removeAll { $0.key == key && waiting[key] == nil }
            if running.contains(key) { revoked.insert(key) }
            guard let version = onDisk.removeValue(forKey: key) else { continue }
            try? FileManager.default.removeItem(at: Self.file(key, version, in: directory))
        }
    }

    /// Drawn before, this run. What a tile starts with, so scrolling back
    /// never flashes an empty card.
    func remembered(_ channelId: String, _ shape: Shape) -> UIImage? {
        memory.object(forKey: Self.key(channelId, shape) as NSString)?.image
    }

    /// The picture from the last run, decoded off the main thread.
    func fromDisk(_ channelId: String, _ shape: Shape) async -> UIImage? {
        let key = Self.key(channelId, shape)
        guard let version = onDisk[key] else { return nil }
        let file = Self.file(key, version, in: directory)
        guard let image = await Self.read(file) else {
            // Never written, or cleared by the system: forgotten, so that
            // `refresh` fetches it.
            if onDisk[key] == version { onDisk[key] = nil }
            return nil
        }
        if memory.object(forKey: key as NSString) == nil {
            // Version 0 was of an older scene when it was saved.
            remember(image, key: key, version: version, isCurrent: version > 0)
        }
        return image
    }

    /// Fetch the picture unless the one held is of this very version. Returns
    /// when there is an answer; the fetch itself is shared, and carries on for
    /// the next tile if this one leaves.
    func refresh(_ channel: PublicChannel, _ shape: Shape, from gallery: GalleryClient) async {
        guard let job = job(for: channel, shape, from: gallery) else { return }
        queue.removeAll { $0.key == job.key }
        let joined = running.contains(job.key)
        if !joined { queue.append(job) }
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { done in
                waiting[job.key, default: [:]][id] = done
                pump()
            }
        } onCancel: {
            Task { @MainActor in self.leave(job.key, id) }
        }
        // The fetch it joined may have been for the scene before this one.
        if joined, !Task.isCancelled { await refresh(channel, shape, from: gallery) }
    }

    /// A tile that scrolled away stops waiting. Its picture, if not started,
    /// is then only one fetched ahead, and goes first when there are too many.
    private func leave(_ key: String, _ id: UUID) {
        guard let done = waiting[key]?.removeValue(forKey: id) else { return }
        if waiting[key]?.isEmpty == true { waiting[key] = nil }
        done.resume()
        if waiting[key] == nil, let at = queue.firstIndex(where: { $0.key == key }) {
            let ahead = queue.remove(at: at)
            queue.insert(ahead, at: 0)
        }
    }

    /// Ahead of the scroll: behind everything a tile is waiting for, before
    /// what an earlier part of the scroll asked for.
    func prefetch(_ channels: some Sequence<PublicChannel>, from gallery: GalleryClient) {
        for channel in channels {
            let shape = Self.shape(of: channel)
            guard let job = job(for: channel, shape, from: gallery), !running.contains(job.key),
                  !queue.contains(where: { $0.key == job.key }) else { continue }
            queue.insert(job, at: queue.firstIndex { waiting[$0.key] != nil } ?? queue.endIndex)
        }
        // A long fling leaves a trail; the oldest of it is long gone.
        while queue.count > 60, let ahead = queue.firstIndex(where: { waiting[$0.key] == nil }) {
            queue.remove(at: ahead)
        }
        pump()
    }

    /// The next few after `channel` in the grid it sits in.
    func prefetch(after channel: PublicChannel, in grid: [PublicChannel], count: Int = 10, from gallery: GalleryClient) {
        guard let here = grid.firstIndex(where: { $0.id == channel.id }) else { return }
        prefetch(grid[(here + 1)...].prefix(count), from: gallery)
    }

    /// The slim listing has no scene, but names a classic saver by its id.
    static func shape(of channel: PublicChannel) -> Shape {
        ClassicSaverKind.supported(id: channel.classicSaverId ?? channel.saverLabel)?.prefersServerThumb == true ? .upright : .card
    }

    /// Whether what is held answers for `version`.
    static func isFresh(held: Int, isCurrent: Bool, age: TimeInterval, wanted: Int) -> Bool {
        held >= wanted && (isCurrent || age < recheckAfter)
    }

    private func job(for channel: PublicChannel, _ shape: Shape, from gallery: GalleryClient) -> Job? {
        guard Self.holds(channel) else { return nil }
        let key = Self.key(channel.id, shape), version = channel.lastEventAt ?? 0
        if let missing = without[key], missing >= version { return nil }
        if let kept = memory.object(forKey: key as NSString) {
            if Self.isFresh(held: kept.version, isCurrent: kept.isCurrent,
                            age: Date().timeIntervalSince(kept.at), wanted: version) { return nil }
        } else if let saved = onDisk[key], saved >= version {
            // On disk and current: the tile reads it from there.
            return nil
        }
        let urls = shape == .upright ? [gallery.thumbURL(for: channel.id, portrait: true)]
                                     : gallery.stillURLs(for: channel.id)
        return Job(key: key, version: version, urls: urls)
    }

    private func pump() {
        while running.count < Self.maxRunning, let job = queue.popLast() {
            running.insert(job.key)
            Task {
                let answer = await Self.fetch(job.urls, wanted: job.version)
                await finish(job, answer)
            }
        }
    }

    private func finish(_ job: Job, _ answer: Answer) async {
        switch answer {
        case _ where revoked.contains(job.key): break
        case .picture(let image, let data, let isCurrent):
            remember(image, key: job.key, version: job.version, isCurrent: isCurrent)
            if WebScenePool.isSafeFileName(String(job.key.prefix(while: { $0 != "~" }))) {
                // One of an older scene is kept as version 0: shown at the
                // next launch, and asked for again then.
                let old = onDisk[job.key], version = isCurrent ? job.version : 0
                onDisk[job.key] = version
                await Self.write(data, key: job.key, version: version, replacing: old, in: directory)
                // Closed while it was being written.
                if revoked.contains(job.key) {
                    try? FileManager.default.removeItem(at: Self.file(job.key, version, in: directory))
                }
            }
        case .nothing: without[job.key] = job.version
        case .unreachable: break
        }
        running.remove(job.key)
        revoked.remove(job.key)
        waiting.removeValue(forKey: job.key)?.values.forEach { $0.resume() }
        pump()
    }

    private func remember(_ image: UIImage, key: String, version: Int, isCurrent: Bool) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        memory.setObject(Kept(image, version: version, isCurrent: isCurrent), forKey: key as NSString, cost: cost)
    }

    /// Channels that left the listing take their pictures with them.
    func prune(keeping ids: Set<String>) {
        for (key, version) in onDisk where !ids.contains(String(key.prefix(while: { $0 != "~" }))) {
            onDisk[key] = nil
            try? FileManager.default.removeItem(at: Self.file(key, version, in: directory))
        }
    }

    // MARK: Off the main thread

    private enum Answer: Sendable {
        case picture(UIImage, Data, isCurrent: Bool)
        /// The server answered, with nothing to show.
        case nothing
        case unreachable
    }

    private typealias Still = ThumbImage<EmptyView>

    private nonisolated static func fetch(_ urls: [URL], wanted: Int) async -> Answer {
        var unreachable = false
        for url in urls {
            // This store decides what is stale; the system's cache would hand
            // back a card for hours after its scene had changed.
            let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  let http = response as? HTTPURLResponse,
                  !Still.isTransient(status: http.statusCode) else { unreachable = true; continue }
            guard Still.isStill(status: http.statusCode, requested: url, answered: http.url,
                                type: http.value(forHTTPHeaderField: "Content-Type")),
                  let image = Still.decoded(data, maxPixels: 800),
                  Still.hasVisibleContent(image) else { continue }
            return .picture(image, data, isCurrent: isCurrent(card: http.value(forHTTPHeaderField: "X-Og-Card"),
                                                              at: http.value(forHTTPHeaderField: "X-Og-At"),
                                                              wanted: wanted))
        }
        return unreachable ? .unreachable : .nothing
    }

    /// Whether the server says this picture is of the scene on now: outright
    /// (`X-Og-Card`), or by when it was made (`X-Og-At`, ms). A picture with
    /// neither is drawn from the scene as it is asked for.
    nonisolated static func isCurrent(card: String?, at: String?, wanted: Int) -> Bool {
        if let at = at.flatMap({ Int($0) }) { return at >= wanted }
        return card == nil || card == "current"
    }

    private nonisolated static func read(_ file: URL) async -> UIImage? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return Still.decoded(data, maxPixels: 800)
    }

    private nonisolated static func write(_ data: Data, key: String, version: Int, replacing old: Int?, in directory: URL) async {
        let files = FileManager.default
        try? files.createDirectory(at: directory, withIntermediateDirectories: true)
        try? data.write(to: file(key, version, in: directory), options: .atomic)
        if let old, old != version { try? files.removeItem(at: file(key, old, in: directory)) }
    }

    private nonisolated static func file(_ key: String, _ version: Int, in directory: URL) -> URL {
        directory.appendingPathComponent("\(key)~\(version).jpg")
    }

    private static func index(of directory: URL) -> [String: Int] {
        var out: [String: Int] = [:]
        for name in (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [] where name.hasSuffix(".jpg") {
            let stem = name.dropLast(4)
            guard let cut = stem.lastIndex(of: "~"), let version = Int(stem[stem.index(after: cut)...]) else { continue }
            let key = String(stem[..<cut])
            out[key] = max(out[key] ?? .min, version)
        }
        return out
    }
}

/// A channel's still picture: the one held, at once, then the current one.
/// `fallback` is built only for a channel the server has no picture of.
struct ChannelPicture<Fallback: View>: View {
    let channel: PublicChannel
    var shape: PictureStore.Shape = .card
    let placeholder: Color
    @ViewBuilder let fallback: Fallback

    @Environment(AppState.self) private var app
    @State private var image: UIImage?
    @State private var missing = false

    init(channel: PublicChannel, shape: PictureStore.Shape = .card, placeholder: Color,
         @ViewBuilder fallback: () -> Fallback) {
        self.channel = channel
        self.shape = shape
        self.placeholder = placeholder
        self.fallback = fallback()
        _image = State(initialValue: PictureStore.holds(channel) ? PictureStore.shared.remembered(channel.id, shape) : nil)
    }

    private struct Wanted: Equatable { let id: String, shape: PictureStore.Shape, version: Int?, held: Bool }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else if missing {
                    fallback
                } else {
                    placeholder
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
            .clipped()
        }
        .task(id: Wanted(id: channel.id, shape: shape, version: channel.lastEventAt,
                          held: PictureStore.holds(channel))) {
            let store = PictureStore.shared
            guard PictureStore.holds(channel) else {
                // Not known yet (the key's read is still out): hidden, but
                // kept for when it turns out to be public.
                if channel.access == "private" { store.forget(channel.id) }
                image = nil
                missing = true
                return
            }
            if let held = store.remembered(channel.id, shape) {
                image = held
            } else if let saved = await store.fromDisk(channel.id, shape) {
                image = saved
            }
            await store.refresh(channel, shape, from: app.gallery)
            guard !Task.isCancelled else { return }
            if let now = store.remembered(channel.id, shape) {
                if now !== image { image = now }
            } else if image == nil {
                missing = true
            }
        }
    }
}

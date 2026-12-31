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
///
/// Public stills live in the caches directory. Private ones are kept apart,
/// with file protection, and deleted when the key is removed.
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
        let version: String
        let isCurrent: Bool
        let isLocal: Bool
        let at = Date()
        init(_ image: UIImage, version: String, isCurrent: Bool, isLocal: Bool) {
            self.image = image; self.version = version; self.isCurrent = isCurrent
            self.isLocal = isLocal
        }
    }

    private struct Job {
        let key: String
        let channelId: String
        let version: String
        let lastEventAt: Int
        let ready: Bool?
        let urls: [URL]
        let isPrivate: Bool
    }

    private let memory: NSCache<NSString, Kept> = {
        let cache = NSCache<NSString, Kept>()
        cache.totalCostLimit = 96 * 1024 * 1024
        return cache
    }()
    private let directory: URL
    private let privateDirectory: URL
    /// What is on disk, by key: the version each file was saved for.
    private lazy var onDisk: [String: String] = Self.index(of: directory).versions
    private lazy var privateOnDisk: [String: String] = Self.index(of: privateDirectory).versions
    /// Keys whose file in the public cache is an on-device drawing.
    private lazy var localKeys: Set<String> = Self.index(of: directory).local
    /// The same, for the private cache. Kept apart: a channel that changes
    /// visibility can have a local drawing in one directory and a server
    /// still in the other, and one set would make the reader look for the
    /// wrong file.
    private lazy var privateLocalKeys: Set<String> = Self.index(of: privateDirectory).local
    /// Bumped by `forget`, so a capture that finishes afterwards cannot
    /// write the picture back.
    private var epoch: [String: Int] = [:]
    private var queue: [Job] = []
    private var running: Set<String> = []
    /// Being fetched when the channel closed: the answer is thrown away.
    private var revoked: Set<String> = []
    private var waiting: [String: [UUID: CheckedContinuation<Void, Never>]] = [:]
    /// Answered with no picture, so nothing to ask again for that version.
    private var without: [String: String] = [:]
    /// Last client a tile asked with: `finish` starts the next job with it.
    private var gallery: GalleryClient?

    init(directory: URL? = nil, privateDirectory: URL? = nil) {
        let host = URL(string: Config.baseURL)?.host ?? "unknown"
        self.directory = directory
            ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("channel-pictures-v1-\(host)", isDirectory: true)
        self.privateDirectory = privateDirectory
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("channel-pictures-private-v1-\(host)", isDirectory: true)
    }

    static func key(_ channelId: String, _ shape: Shape) -> String { "\(channelId)~\(shape.rawValue)" }

    /// Whether this channel's pictures may be held or shown. Public cards
    /// are fetched with no key. Private ones are fetched with this device's
    /// key and kept in the private cache. A stand-in whose access is not
    /// known yet still shows whatever is already held.
    static func holds(_ channel: PublicChannel) -> Bool {
        channel.access != "denied"
    }

    /// Anything not known to be public is stored as private: a stand-in
    /// whose keyring read has not finished still fetches with the key.
    static func isPrivate(_ channel: PublicChannel) -> Bool { channel.access != "public" }

    /// The version of the picture held in memory, if any.
    func heldVersion(_ channelId: String, _ shape: Shape) -> String? {
        memory.object(forKey: Self.key(channelId, shape) as NSString)?.version
    }

    func heldIsCurrent(_ channelId: String, _ shape: Shape) -> Bool {
        memory.object(forKey: Self.key(channelId, shape) as NSString)?.isCurrent ?? false
    }

    func isLocal(_ channelId: String, _ shape: Shape) -> Bool {
        let key = Self.key(channelId, shape)
        if let kept = memory.object(forKey: key as NSString) { return kept.isLocal }
        return localKeys.contains(key) || privateLocalKeys.contains(key)
    }

    /// Whether a held picture should be redrawn on this device. A server
    /// still stays on screen even when it is a little old; a local drawing
    /// is redrawn only when the scene has moved on.
    func needsLocalRedraw(_ channelId: String, _ shape: Shape, wanted: String) -> Bool {
        guard isLocal(channelId, shape) else { return false }
        return (heldVersion(channelId, shape) ?? "") != wanted
    }

    /// The channel closed: nothing from when it was open is shown again.
    func forget(_ channelId: String) {
        for shape in [Shape.card, .upright] {
            let key = Self.key(channelId, shape)
            memory.removeObject(forKey: key as NSString)
            queue.removeAll { $0.key == key && waiting[key] == nil }
            if running.contains(key) { revoked.insert(key) }
            drop(key, from: &onDisk, in: directory)
            drop(key, from: &privateOnDisk, in: privateDirectory)
            localKeys.remove(key)
            privateLocalKeys.remove(key)
            without[key] = nil
        }
        epoch[channelId, default: 0] += 1
    }

    /// Drawn before, this run. What a tile starts with, so scrolling back
    /// never flashes an empty card.
    func remembered(_ channelId: String, _ shape: Shape) -> UIImage? {
        memory.object(forKey: Self.key(channelId, shape) as NSString)?.image
    }

    /// The picture from the last run, decoded off the main thread.
    func fromDisk(_ channelId: String, _ shape: Shape, isPrivate: Bool = false) async -> UIImage? {
        let key = Self.key(channelId, shape)
        if isPrivate, let image = await readDisk(key, index: privateOnDisk, locals: privateLocalKeys,
                                                 in: privateDirectory, forget: {
            if self.privateOnDisk[key] == $0 { self.privateOnDisk[key] = nil }
        }) { return image }
        return await readDisk(key, index: onDisk, locals: localKeys, in: directory, forget: {
            if self.onDisk[key] == $0 { self.onDisk[key] = nil }
        })
    }

    private func readDisk(_ key: String, index: [String: String], locals: Set<String>, in directory: URL,
                          forget: (String) -> Void) async -> UIImage? {
        guard let held = index[key] else { return nil }
        let local = locals.contains(key)
        guard let image = await Self.read(Self.file(key, held, in: directory, local: local)) else {
            forget(held)
            return nil
        }
        if memory.object(forKey: key as NSString) == nil {
            // A local drawing is shown at once and the server is still asked.
            // A server picture of an older scene is the same: version 0.
            remember(image, key: key, version: held, isCurrent: !local && held != "0", isLocal: local)
        }
        return image
    }

    /// Fetch the picture unless the one held is of this very version. Returns
    /// when there is an answer; the fetch itself is shared, and carries on for
    /// the next tile if this one leaves.
    func refresh(_ channel: PublicChannel, _ shape: Shape, from gallery: GalleryClient) async {
        self.gallery = gallery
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
        if joined, !Task.isCancelled { await refresh(channel, shape, from: gallery) }
    }

    /// Keep a still drawn on this device, filed under the scene it was
    /// drawn from. It is provisional: the next visit shows it at once, and
    /// the server is still asked for a real thumbnail. A capture that
    /// finishes after `forget` is dropped.
    func keepLocal(_ image: UIImage, data: Data, channel: PublicChannel, shape: Shape) async {
        let started = epoch[channel.id, default: 0]
        let key = Self.key(channel.id, shape)
        let version = channel.pictureStamp
        remember(image, key: key, version: version, isCurrent: false, isLocal: true)
        without[key] = nil
        let isPrivate = Self.isPrivate(channel)
        let dir = isPrivate ? privateDirectory : directory
        let old = isPrivate ? privateOnDisk[key] : onDisk[key]
        if isPrivate {
            privateOnDisk[key] = version
            privateLocalKeys.insert(key)
        } else {
            onDisk[key] = version
            localKeys.insert(key)
        }
        await Self.write(data, key: key, version: version, replacing: old, in: dir,
                         protect: isPrivate, local: true)
        dropOtherCache(key, wrotePrivate: isPrivate)
        if epoch[channel.id, default: 0] != started {
            forget(channel.id)
        }
    }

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
        self.gallery = gallery
        for channel in channels {
            let shape = Self.shape(of: channel)
            guard let job = job(for: channel, shape, from: gallery), !running.contains(job.key),
                  !queue.contains(where: { $0.key == job.key }) else { continue }
            queue.insert(job, at: queue.firstIndex { waiting[$0.key] != nil } ?? queue.endIndex)
        }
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
    static func isFresh(held: String, isCurrent: Bool, age: TimeInterval, wanted: String) -> Bool {
        stampCovers(held, wanted: wanted) && (isCurrent || age < recheckAfter)
    }

    /// A decimal stamp is the old `lastEventAt` key and stays ordered. A
    /// still `version` is opaque — the contract version contains dots — so
    /// it matches only when it is the same.
    static func stampCovers(_ held: String, wanted: String) -> Bool {
        if held.contains(".") || wanted.contains(".") { return held == wanted }
        if let heldAt = Int(held), let wantedAt = Int(wanted) { return heldAt >= wantedAt }
        return held == wanted
    }

    private func job(for channel: PublicChannel, _ shape: Shape, from gallery: GalleryClient) -> Job? {
        guard Self.holds(channel) else { return nil }
        // Not ready: the server is still drawing. Do not record that as
        // "no picture", or the same version is never fetched when ready
        // flips true.
        guard channel.thumbReady != false else { return nil }
        let key = Self.key(channel.id, shape), version = channel.pictureStamp
        if let missing = without[key], Self.stampCovers(missing, wanted: version) { return nil }
        if let kept = memory.object(forKey: key as NSString) {
            if Self.isFresh(held: kept.version, isCurrent: kept.isCurrent,
                            age: Date().timeIntervalSince(kept.at), wanted: version) { return nil }
        } else if Self.isPrivate(channel), !privateLocalKeys.contains(key),
                  let saved = privateOnDisk[key], Self.stampCovers(saved, wanted: version), saved != "0" {
            return nil
        } else if !Self.isPrivate(channel), !localKeys.contains(key),
                  let saved = onDisk[key], Self.stampCovers(saved, wanted: version), saved != "0" {
            return nil
        }
        let urls = gallery.stillURLs(for: channel, portrait: shape == .upright)
        return Job(key: key, channelId: channel.id, version: version,
                   lastEventAt: channel.lastEventAt ?? 0, ready: channel.thumbReady,
                   urls: urls, isPrivate: Self.isPrivate(channel))
    }

    private func pump() {
        guard let gallery else { return }
        while running.count < Self.maxRunning, let job = queue.popLast() {
            running.insert(job.key)
            Task {
                let answer = await Self.fetch(job, from: gallery)
                await finish(job, answer)
            }
        }
    }

    private func finish(_ job: Job, _ answer: Answer) async {
        switch answer {
        case _ where revoked.contains(job.key): break
        case .picture(let image, let data, let isCurrent, let keyed):
            remember(image, key: job.key, version: job.version, isCurrent: isCurrent, isLocal: false)
            if WebScenePool.isSafeFileName(job.channelId) {
                let version = isCurrent ? job.version : "0"
                let priv = job.isPrivate || keyed
                let dir = priv ? privateDirectory : directory
                let old = priv ? privateOnDisk[job.key] : onDisk[job.key]
                if priv {
                    privateOnDisk[job.key] = version
                    privateLocalKeys.remove(job.key)
                } else {
                    onDisk[job.key] = version
                    localKeys.remove(job.key)
                }
                await Self.write(data, key: job.key, version: version, replacing: old, in: dir,
                                 protect: priv, local: false)
                dropOtherCache(job.key, wrotePrivate: priv)
                if revoked.contains(job.key) {
                    try? FileManager.default.removeItem(at: Self.file(job.key, version, in: dir, local: false))
                }
            }
        case .nothing: without[job.key] = job.version
        case .refused:
            forget(job.channelId)
        case .unreachable: break
        }
        running.remove(job.key)
        revoked.remove(job.key)
        waiting.removeValue(forKey: job.key)?.values.forEach { $0.resume() }
        pump()
    }

    private func remember(_ image: UIImage, key: String, version: String, isCurrent: Bool, isLocal: Bool) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        memory.setObject(Kept(image, version: version, isCurrent: isCurrent, isLocal: isLocal),
                         forKey: key as NSString, cost: cost)
    }

    /// A channel lives in one cache. The other directory's copy is from
    /// before it changed visibility, and leaving it there makes the next
    /// launch treat the new file as the old kind.
    private func dropOtherCache(_ key: String, wrotePrivate: Bool) {
        if wrotePrivate {
            drop(key, from: &onDisk, in: directory)
            localKeys.remove(key)
        } else {
            drop(key, from: &privateOnDisk, in: privateDirectory)
            privateLocalKeys.remove(key)
        }
    }

    /// Channels that left the listing take their pictures with them.
    func prune(keeping ids: Set<String>) {
        prune(&onDisk, in: directory, keeping: ids)
        prune(&privateOnDisk, in: privateDirectory, keeping: ids)
        localKeys = localKeys.filter { ids.contains(String($0.prefix(while: { $0 != "~" }))) }
        privateLocalKeys = privateLocalKeys.filter { ids.contains(String($0.prefix(while: { $0 != "~" }))) }
    }

    private func prune(_ index: inout [String: String], in directory: URL, keeping ids: Set<String>) {
        for (key, version) in index where !ids.contains(String(key.prefix(while: { $0 != "~" }))) {
            index[key] = nil
            try? FileManager.default.removeItem(at: Self.file(key, version, in: directory, local: false))
            try? FileManager.default.removeItem(at: Self.file(key, version, in: directory, local: true))
        }
    }

    private func drop(_ key: String, from index: inout [String: String], in directory: URL) {
        guard let version = index.removeValue(forKey: key) else { return }
        try? FileManager.default.removeItem(at: Self.file(key, version, in: directory, local: false))
        try? FileManager.default.removeItem(at: Self.file(key, version, in: directory, local: true))
    }

    // MARK: Off the main thread

    enum Answer: Sendable {
        case picture(UIImage, Data, isCurrent: Bool, keyed: Bool)
        case nothing
        case refused
        case unreachable
    }

    private typealias Still = ThumbImage<EmptyView>

    private nonisolated static func fetch(_ job: Job, from gallery: GalleryClient) async -> Answer {
        var unreachable = false
        for url in job.urls {
            guard let fetched = await gallery.fetchStill(url, channelId: job.channelId) else {
                unreachable = true
                continue
            }
            if fetched.refused { return .refused }
            let data = fetched.data, http = fetched.http
            if Still.isTransient(status: http.statusCode) { unreachable = true; continue }
            // No scene, so no still. Try the next URL; this is not a retry.
            if Still.isMissing(status: http.statusCode) { continue }
            guard Still.isStill(status: http.statusCode, requested: url, answered: http.url,
                                type: http.value(forHTTPHeaderField: "Content-Type")),
                  let image = Still.decoded(data, maxPixels: 800),
                  Still.hasVisibleContent(image) else { continue }
            let current = job.ready ?? isCurrent(card: http.value(forHTTPHeaderField: "X-Og-Card"),
                                                 at: http.value(forHTTPHeaderField: "X-Og-At"),
                                                 wanted: job.lastEventAt)
            return .picture(image, data, isCurrent: current, keyed: fetched.keyed)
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

    private nonisolated static func write(_ data: Data, key: String, version: String, replacing old: String?,
                                          in directory: URL, protect: Bool, local: Bool) async {
        let files = FileManager.default
        try? files.createDirectory(at: directory, withIntermediateDirectories: true)
        let dest = file(key, version, in: directory, local: local)
        if protect {
            try? data.write(to: dest, options: [.atomic, .completeFileProtection])
        } else {
            try? data.write(to: dest, options: .atomic)
        }
        // One picture per key: drop the other kind, and any older version.
        try? files.removeItem(at: file(key, version, in: directory, local: !local))
        if let old, old != version {
            try? files.removeItem(at: file(key, old, in: directory, local: true))
            try? files.removeItem(at: file(key, old, in: directory, local: false))
        }
    }

    private nonisolated static func file(_ key: String, _ version: String, in directory: URL, local: Bool = false) -> URL {
        let name = local ? "\(key)~\(version)~local.jpg" : "\(key)~\(version).jpg"
        return directory.appendingPathComponent(name)
    }

    private static func index(of directory: URL) -> (versions: [String: String], local: Set<String>) {
        var versions: [String: String] = [:]
        var local: Set<String> = []
        for name in (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [] where name.hasSuffix(".jpg") {
            var stem = String(name.dropLast(4))
            let isLocal = stem.hasSuffix("~local")
            if isLocal { stem = String(stem.dropLast("~local".count)) }
            guard let cut = stem.lastIndex(of: "~") else { continue }
            let version = String(stem[stem.index(after: cut)...])
            guard !version.isEmpty else { continue }
            let key = String(stem[..<cut])
            let newer: Bool
            if let held = versions[key], let heldAt = Int(held), let versionAt = Int(version) {
                newer = versionAt >= heldAt
            } else {
                newer = true
            }
            if newer {
                versions[key] = version
                if isLocal { local.insert(key) } else { local.remove(key) }
            }
        }
        return (versions, local)
    }
}

/// A channel's still picture: the one held, at once, then the current one.
/// `fallback` is built only for a channel the server has no picture of.
struct ChannelPicture<Fallback: View>: View {
    let channel: PublicChannel
    var shape: PictureStore.Shape = .card
    let placeholder: Color
    /// False when `fallback` is a flat colour. Drawing that over an older
    /// local still hides the picture; the held image stays until a new one
    /// lands.
    var fallbackRedraws: Bool = true
    @ViewBuilder let fallback: Fallback

    @Environment(AppState.self) private var app
    @State private var image: UIImage?
    @State private var missing = false

    init(channel: PublicChannel, shape: PictureStore.Shape = .card, placeholder: Color,
         fallbackRedraws: Bool = true,
         @ViewBuilder fallback: () -> Fallback) {
        self.channel = channel
        self.shape = shape
        self.placeholder = placeholder
        self.fallbackRedraws = fallbackRedraws
        self.fallback = fallback()
        _image = State(initialValue: PictureStore.shared.remembered(channel.id, shape))
    }

    private struct Wanted: Equatable {
        let id: String, shape: PictureStore.Shape, version: String, ready: Bool?, access: String?
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else if missing {
                    fallback
                } else {
                    placeholderView
                }
                // A local drawing of an older scene is redrawn, with the
                // previous picture still underneath until the new one lands.
                if missing, image != nil, fallbackRedraws {
                    fallback
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
            .clipped()
        }
        .task(id: Wanted(id: channel.id, shape: shape, version: channel.pictureStamp,
                          ready: channel.thumbReady, access: channel.access)) {
            let store = PictureStore.shared
            let priv = PictureStore.isPrivate(channel)
            if let held = store.remembered(channel.id, shape) {
                image = held
            } else if let saved = await store.fromDisk(channel.id, shape, isPrivate: priv) {
                image = saved
            }
            await store.refresh(channel, shape, from: app.gallery)
            guard !Task.isCancelled else { return }
            let wanted = channel.pictureStamp
            if let now = store.remembered(channel.id, shape) {
                image = now
                missing = store.needsLocalRedraw(channel.id, shape, wanted: wanted)
            } else {
                image = nil
                missing = true
            }
        }
    }

    @ViewBuilder
    private var placeholderView: some View {
        ChannelPlaceholder(channel: channel)
    }
}

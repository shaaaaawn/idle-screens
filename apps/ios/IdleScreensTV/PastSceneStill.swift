import SwiftUI
import UIKit

/// One past scene's picture, for the player's Scenes row.
///
/// The server keeps no picture of a scene that has left the air, but it keeps
/// the scene, and the format is deterministic: this is the scene itself, as
/// it aired. (Choosing a past sequence still plays its poster segment only,
/// without the timeline this poses: `TVAppState.show`.) Drawn once into an image, because a scene is
/// already playing behind the panel and a canvas per card would redraw beside
/// it. Nothing stands in for a scene that cannot be drawn: invented art under
/// a real title reads as that scene.
struct PastSceneStill: View {
    @Environment(TVAppState.self) private var app
    @Environment(\.displayScale) private var displayScale
    let channelId: String
    let sceneId: Int

    static let size = CGSize(width: 400, height: 225)

    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            Color.appSurface
            if let image {
                Image(uiImage: image).resizable().scaledToFill().transition(.opacity)
            } else if failed {
                Image(systemName: "photo")
                    .font(.system(.title3))
                    .foregroundStyle(.white.opacity(0.35))
            }
        }
        .animation(.easeOut(duration: 0.25), value: image != nil)
        .task(id: "\(channelId)#\(sceneId)") {
            image = nil
            failed = false
            // A request that failed may be a blip: ask twice more before
            // saying there is no picture.
            for wait in [3, 10, 0] {
                let answer = await PastSceneStills.still(channelId: channelId, sceneId: sceneId,
                                                         gallery: app.gallery, scale: displayScale,
                                                         entities: app.lightweightGallery
                                                            ? app.renderClass.previewEntityBudget
                                                            : SpecSubset.Budget.preview.entities)
                // Scrolled away mid-load: coming back asks again.
                guard !Task.isCancelled else { return }
                switch answer {
                case .picture(let drawn): image = drawn; return
                case .undrawable: failed = true; return
                case .unreachable:
                    if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
                    guard !Task.isCancelled else { return }
                }
            }
            failed = true
        }
        // The cache is bounded; cards scrolled out of sight must not hold
        // their pictures outside it.
        .onDisappear { image = nil }
    }
}

@MainActor
enum PastSceneStills {
    /// A still is about 1.4 MB on a 4K screen, and gives way under pressure.
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 32 << 20
        return cache
    }()

    enum Answer {
        case picture(UIImage)
        /// The scene arrived, and this TV has nothing to show for it.
        case undrawable
        /// The scene did not arrive.
        case unreachable
    }

    /// Scenes load side by side, and are posed and drawn one at a time.
    private static var chain: Task<UIImage?, Never>?

    static func still(channelId: String, sceneId: Int, gallery: GalleryClient, scale: CGFloat,
                      entities: Int = SpecSubset.Budget.preview.entities) async -> Answer {
        let key = "\(gallery.baseURL.absoluteString)|\(channelId)#\(sceneId)@\(scale)" as NSString
        if let hit = cache.object(forKey: key) { return .picture(hit) }
        guard let scene = try? await gallery.fetchScene(channelId: channelId, sceneId: sceneId),
              !Task.isCancelled else { return .unreachable }
        let previous = chain
        let task = Task { @MainActor () -> UIImage? in
            _ = await previous?.value
            guard !Task.isCancelled else { return nil }
            // Drawn on the main thread: leave the playing scene frames of its
            // own between two cards, and wait while the row moves.
            try? await Task.sleep(for: .milliseconds(150))
            await ScrollActivity.shared.settled()
            guard !Task.isCancelled else { return nil }
            let posed = await pose(of: scene, entities: entities)
            guard !Task.isCancelled else { return nil }
            return draw(scene, pose: posed, channelId: channelId, scale: scale)
        }
        chain = task
        let image = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        guard let image else { return .undrawable }
        let pixels = image.size.width * image.scale * image.size.height * image.scale
        cache.setObject(image, forKey: key, cost: Int(pixels) * 4)
        return .picture(image)
    }

    /// One scene posed for a still: a plain scene is one of these, a sequence
    /// with a bed is two, the bed first.
    struct Moment: Sendable {
        var spec: SpecSubset
        var ms: Double
        var seed: Int
    }

    struct Pose: Sendable {
        struct Part: Sendable {
            let moment: Moment
            let drawable: DrawableScene
        }
        let parts: [Part]
    }

    /// nil for a classic saver, which has no spec. Off the main actor: a
    /// drawn scene runs to 100 KB of paths.
    nonisolated static func pose(of scene: RecordedScene,
                                 entities: Int = SpecSubset.Budget.preview.entities) async -> Pose? {
        guard let posed = moments(of: scene) else { return nil }
        var parts: [Pose.Part] = []
        for moment in posed {
            let drawable = await DrawableScene.compiled(moment.spec, seed: moment.seed,
                                                        budget: (SpecSubset.Budget.preview.layers, entities))
            parts.append(Pose.Part(moment: moment, drawable: drawable))
        }
        return Pose(parts: parts)
    }

    /// The spec posed at its still time: what the server's thumbnails use, so
    /// a piece that opens on an empty stage is not a blank card. A sequence is
    /// its poster segment, posed on that segment's own timeline and seed, over
    /// the bed at the same instant of the sequence's clock.
    nonisolated static func moments(of scene: RecordedScene) -> [Moment]? {
        guard let spec = scene.spec else { return nil }
        // The player's own order for a plain scene (`TVAppState.show`).
        let plainSeed = spec.seed ?? scene.seed ?? 42
        guard let raw = scene.rawSpec, let sequence = envelope(raw),
              let index = sequence.posterIndex, sequence.rawScenes.indices.contains(index) else {
            let ms = StillTime.milliseconds(spec: spec, raw: scene.rawSpec)
            return [Moment(spec: StillTime.posed(spec: spec, raw: scene.rawSpec, at: ms), ms: ms, seed: plainSeed)]
        }
        let poster = sequence.segments[index], rawScene = sequence.rawScenes[index]
        let hostSeed = scene.seed ?? 42
        var ms = StillTime.milliseconds(spec: poster.scene, raw: rawScene)
        if let duration = poster.duration, duration > 0 { ms = min(ms, duration / 2) }
        var segment = Moment(spec: StillTime.posed(spec: poster.scene, raw: rawScene, at: ms), ms: ms,
                             seed: sequence.renderSeed(index, fallback: hostSeed))
        guard let bed = sequence.bed else { return [segment] }
        let bedMs = sequence.segmentStart(index) * 1000 + ms
        let rawBed: JSONValue? = if case .object(let root) = raw { root["bed"] } else { nil }
        let ground = Moment(spec: StillTime.posed(spec: bed, raw: rawBed, at: bedMs), ms: bedMs,
                            seed: sequence.bedSeed(fallback: hostSeed))
        // Over a bed a segment's own ground is not painted; the bed's is what
        // its marks show up against (`SceneVisibility`).
        segment.spec.background = ground.spec.background
        return [ground, segment]
    }

    private nonisolated static func envelope(_ raw: JSONValue) -> SequenceSubset? {
        guard case .object(let root) = raw,
              SequenceSubset.isSequenceDocument(format: root["format"]?.string),
              let data = try? JSONEncoder().encode(raw) else { return nil }
        return try? JSONDecoder().decode(SequenceSubset.self, from: data)
    }

    /// nil when the scene would show nothing, or this TV has no renderer for it.
    static func draw(_ scene: RecordedScene, pose: Pose?, channelId: String, scale: CGFloat) -> UIImage? {
        let size = PastSceneStill.size
        if let pose {
            guard pose.parts.contains(where: \.drawable.isVisible) else { return nil }
            return image(of: ZStack {
                ForEach(Array(pose.parts.enumerated()), id: \.offset) { i, part in
                    NativeSceneView(layers: part.drawable.layers, background: part.moment.spec.background,
                                    // One frame, so the full renderer: below
                                    // t3 a multiply layer covers the picture
                                    // instead of shading it.
                                    tier: .t3,
                                    referenceSize: CGSize(width: 1920, height: 1080),
                                    staticFrame: true, staticTime: part.moment.ms / 1000,
                                    transparentGround: i > 0, seed: part.moment.seed)
                }
            }
            .frame(width: size.width, height: size.height), scale: scale)
        }
        guard let kind = ClassicSaverKind.supported(id: scene.classicSaverId) else { return nil }
        return image(of: ClassicSaverView(kind: kind, seed: ClassicSaverKind.seed(forChannel: channelId),
                                          tier: .t2, live: false)
            .frame(width: size.width, height: size.height), scale: scale)
    }

    private static func image(of view: some View, scale: CGFloat) -> UIImage? {
        let renderer = ImageRenderer(content: view)
        renderer.scale = scale
        return renderer.uiImage
    }
}

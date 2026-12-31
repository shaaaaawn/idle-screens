import SwiftUI
import UIKit

/// One on-device still of a channel's scene, captured once and reused.
///
/// Cards that have no server picture used to keep a live Canvas per tile.
/// A still is a bitmap: scrolling stays cheap, and the next visit shows it
/// without compiling the scene again.
@MainActor
enum SceneStill {
    /// Poster-sized, not tile-sized: one capture serves every card of that
    /// channel until the scene changes.
    static let size = CGSize(width: 400, height: 600)

    /// Serial: one capture at a time, and never while the wall is moving.
    private static var chain: Task<UIImage?, Never>?

    static func capture(channel: PublicChannel) async -> UIImage? {
        let previous = chain
        let task = Task { @MainActor in
            _ = await previous?.value
            guard !Task.isCancelled else { return nil as UIImage? }
            return await render(channel)
        }
        chain = task
        return await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    private static func render(_ channel: PublicChannel) async -> UIImage? {
        await ScrollActivity.shared.settled(within: .seconds(60))
        guard !Task.isCancelled, !ScrollActivity.shared.isScrolling else { return nil }

        if let spec = channel.spec {
            let ms = StillTime.milliseconds(spec: spec, raw: channel.rawSpec)
            let posed = StillTime.posed(spec: spec, raw: channel.rawSpec, at: ms)
            let seed = posed.seed ?? stableSeed(channel.id)
            let drawable = await DrawableScene.compiled(posed, seed: seed,
                                                        budget: SpecSubset.Budget.preview)
            guard !Task.isCancelled else { return nil }
            if drawable.isVisible {
                let view = NativeSceneView(
                    layers: drawable.layers,
                    background: posed.background,
                    tier: .t2,
                    referenceSize: CGSize(width: 1920, height: 1080),
                    staticFrame: true,
                    staticTime: ms / 1000,
                    seed: seed
                )
                .frame(width: size.width, height: size.height)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 2
                if let image = renderer.uiImage, ThumbImage<EmptyView>.hasVisibleContent(image) {
                    return image
                }
            }
        }

        if let kind = ClassicSaverKind.supported(id: channel.classicSaverId ?? channel.saverLabel) {
            let view = ClassicSaverView(kind: kind,
                                        seed: ClassicSaverKind.seed(forChannel: channel.id),
                                        live: false, params: channel.classicParams)
                .frame(width: size.width, height: size.height)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            if let image = renderer.uiImage { return image }
        }

        let art = ProceduralChannelArt(channelId: channel.id)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: art)
        renderer.scale = 2
        return renderer.uiImage
    }

    /// FNV-1a over the id — same as `ScenePreviewView`.
    private static func stableSeed(_ s: String) -> Int {
        var hash: UInt32 = 2_166_136_261
        for byte in s.utf8 {
            hash ^= UInt32(byte)
            hash = hash &* 16_777_619
        }
        return Int(hash)
    }
}

/// The card before a still lands: a tinted ground and the channel's name,
/// never a near-black empty box.
struct ChannelPlaceholder: View {
    let channel: PublicChannel

    var body: some View {
        let colors = channel.placeholderColors
        ZStack {
            LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing)
            Text(channel.displayLabel)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.white.opacity(0.85))
                .multilineTextAlignment(.center)
                .padding(10)
                .lineLimit(3)
        }
    }
}

extension PublicChannel {
    /// Two colours for the placeholder: the server's, when it sends them,
    /// otherwise a pair hashed from the channel id so a card is never blank.
    var placeholderColors: [Color] {
        if let hexes = thumbColors, hexes.count >= 2 {
            return hexes.prefix(2).map { Color(hex: $0) }
        }
        let seed = ProceduralChannelArt.seed(for: id)
        let palette = ["1A1A2E", "16213E", "0F3460", "1B3A4B", "2C1810", "1F1A24"]
        let a = palette[Int(seed % UInt32(palette.count))]
        let b = palette[Int((seed / 7) % UInt32(palette.count))]
        return [Color(hex: a), Color(hex: b == a ? "3A2440" : b)]
    }
}

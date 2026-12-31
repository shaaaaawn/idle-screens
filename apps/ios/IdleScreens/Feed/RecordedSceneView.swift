import SwiftUI

/// A past scene, drawn natively from its recorded spec.
///
/// The live page is drawn by the web engine, but the site's bare page cannot be
/// told "show scene 182" — its scrubber is internal state with no host hook. So
/// history is drawn here, from the spec the server kept. It is a faithful
/// re-render rather than a screenshot: the format is deterministic, so spec +
/// seed is the moment itself.
struct RecordedSceneView: View {
    let scene: RecordedScene
    let channelId: String
    /// A neighbour holds its first frame; only the page on screen moves. The
    /// SAME view does both (paused, not swapped) so a page doesn't jump when
    /// it goes from "next" to "current".
    var animating: Bool = true
    /// Tiles in the zoomed-out timeline: fewer entities, never animated.
    var thumbnail: Bool = false
    @State private var drawable: DrawableScene?

    /// Under a finger the picture holds: redrawing a full-screen canvas while
    /// it slides is what the slide stuttered on.
    private var paused: Bool { !animating || ScrollActivity.shared.isScrolling }

    var body: some View {
        ZStack {
            if let spec = scene.spec {
                Color(hex: spec.background?.primaryColor ?? "111114")
                if let drawable {
                    if !drawable.isVisible {
                        // This scene would render as a black/blank tile or
                        // page — deterministic generative art beats
                        // broken-looking, same guard as ScenePreviewView.
                        ProceduralChannelArt(channelId: channelId)
                    } else {
                        NativeSceneView(layers: drawable.layers, background: spec.background,
                                        tier: thumbnail ? .t2 : .t3,
                                        paused: paused,
                                        holdsClock: true,
                                        staticFrame: thumbnail)
                            .transition(.opacity)
                    }
                }
            } else if let kind = ClassicSaverKind.supported(id: scene.classicSaverId) {
                ClassicSaverView(kind: kind,
                                 seed: scene.seed ?? ClassicSaverKind.seed(forChannel: channelId),
                                 tier: thumbnail ? .t2 : .t3,
                                 live: !thumbnail,
                                 paused: paused)
            } else {
                // A classic saver with no native port. Say so rather than
                // show a black page that looks like a failure.
                ProceduralChannelArt(channelId: channelId)
                if !thumbnail {
                    VStack(spacing: 6) {
                        Text(scene.label ?? "a past scene")
                            .font(.headline)
                            .foregroundStyle(Color.textPrimary)
                        Text("This one only plays live.")
                            .font(.footnote)
                            .foregroundStyle(Color.textSecondary)
                    }
                    .padding(22)
                    .glassPanel(shape: RoundedRectangle(cornerRadius: 20))
                }
            }
        }
        .animation(.easeInOut(duration: 0.3), value: drawable != nil)
        .task(id: scene.id) {
            guard let spec = scene.spec else { return }
            let made = await DrawableScene.compiled(spec, seed: scene.seed ?? spec.seed ?? 0,
                                                    budget: thumbnail ? SpecSubset.Budget.preview
                                                                      : SpecSubset.Budget.fullscreen)
            if !Task.isCancelled { drawable = made }
        }
    }
}

import SwiftUI

/// A scene ready to draw, and whether drawing it would show anything. Made off
/// the main thread: a wall being scrolled needs one per tile coming in, and
/// the visibility check used to run again on every redraw.
struct DrawableScene: Sendable {
    let layers: [CompiledLayer]
    let isVisible: Bool

    nonisolated static func compiled(_ spec: SpecSubset, seed: Int,
                                     budget: (layers: Int, entities: Int)) async -> DrawableScene {
        // Swiped or scrolled past before its turn came: the caller drops a
        // cancelled scene, so don't spend the time making it.
        if Task.isCancelled { return DrawableScene(layers: [], isVisible: false) }
        let layers = spec.compile(seed: seed, budget: budget)
        if Task.isCancelled { return DrawableScene(layers: [], isVisible: false) }
        return DrawableScene(layers: layers,
                             isVisible: SceneVisibility.verdict(layers: layers, background: spec.background) == .visible)
    }
}

/// Live, animated native preview of a channel's scene spec — used for
/// gallery tiles and poster cards. Compiles the spec once per appearance
/// and renders at the 30fps tier; no watchdog (previews never downgrade,
/// they're small and clipped).
struct ScenePreviewView: View {
    let spec: SpecSubset
    /// Stable fallback seed when the spec doesn't carry one (per-channel,
    /// so two channels with the same spec still differ).
    var fallbackSeed: String = ""
    /// Live animation vs a static first frame. A grid of tiles MUST use
    /// static: ~10 concurrent live Canvas layers exhausts the render-layer
    /// budget and the system silently drops one — a black tile. Keep live
    /// surfaces to one or two per screen (hero, backdrop).
    var live: Bool = true
    /// Entity ceiling for the compiled preview (gallery default).
    var entityBudget: Int = SpecSubset.Budget.preview.entities

    /// Draw only what moves: nothing until there is an animating scene to show,
    /// for a tile that already has the channel's picture under it.
    var overPicture: Bool = false
    /// The slot its tile already holds. The tile gives it back, not this view.
    var lentSlot: Int? = nil

    @State private var drawable: DrawableScene?

    /// Which animation slot this tile holds, if any. Tiles without one still
    /// draw — a single static frame — so the gallery looks the same at rest.
    @State private var slot: Int?

    /// Re-checked every render: a slot can be revoked (fullscreen viewing,
    /// memory pressure) while the tile is still on screen.
    private var animates: Bool {
        guard live, let slot = slot ?? lentSlot else { return false }
        return PreviewBudget.shared.permits(slot: slot)
    }

    var body: some View {
        ZStack {
            if let drawable {
                if overPicture, (slot ?? lentSlot) == nil || !drawable.isVisible {
                    Color.clear
                } else if !drawable.isVisible {
                    // This scene would render as a black/blank tile —
                    // deterministic generative art beats broken-looking.
                    ProceduralChannelArt(channelId: fallbackSeed)
                } else {
                    // referenceSize keeps 1920x1080 composition semantics while
                    // the view itself stays tile-sized. Laying the view out at
                    // 1920x1080pt cost a backing store of that size per tile
                    // (~75 MB at 3x) and jetsam-killed the gallery mid-scroll.
                    NativeSceneView(
                        layers: drawable.layers,
                        background: spec.background,
                        tier: .t2,
                        // Tiles hold their frame while the wall moves under a
                        // finger, and carry on from it: each one animating is
                        // a canvas redrawn on the thread that has to scroll.
                        paused: animates && ScrollActivity.shared.isScrolling,
                        holdsClock: true,
                        referenceSize: CGSize(width: 1920, height: 1080),
                        // Two independent gates, both required to animate:
                        // `live` is the caller's intent (grids pass false), and
                        // the budget is the device's answer under real pressure.
                        staticFrame: !animates
                    )
                }
            } else if !overPicture {
                // One frame of background color while the compile task runs.
                Color(hex: spec.background?.primaryColor ?? "111114")
            }
        }
        .clipped()
        .opacity(overPicture && drawable == nil ? 0 : 1)
        .animation(overPicture ? .easeInOut(duration: 0.4) : nil, value: drawable != nil)
        .task(id: spec) {
            if overPicture, (slot ?? lentSlot) == nil { return }
            let made = await DrawableScene.compiled(spec, seed: spec.seed ?? Self.stableSeed(fallbackSeed),
                                                    budget: (SpecSubset.Budget.preview.layers, entityBudget))
            if !Task.isCancelled { drawable = made }
        }
        #if DEBUG
        // Proves the @Observable read in `animates` actually re-invokes body
        // when the budget moves — a revocation that silently never fires would
        // look exactly like a working one.
        .onChange(of: animates) { _, now in
            print("[budget] tile slot \((slot ?? lentSlot).map(String.init) ?? "-") animates=\(now)")
        }
        #endif
        .onAppear {
            // Only contend for a slot if the caller even wants animation.
            if live, slot == nil, lentSlot == nil { slot = PreviewBudget.shared.claimSlot() }
        }
        .onDisappear {
            if let slot {
                PreviewBudget.shared.releaseSlot(slot)
                self.slot = nil
            }
        }
    }

    /// FNV-1a over the id — deterministic across launches (hashValue isn't).
    private static func stableSeed(_ s: String) -> Int {
        var hash: UInt32 = 2_166_136_261
        for byte in s.utf8 {
            hash ^= UInt32(byte)
            hash = hash &* 16_777_619
        }
        return Int(hash)
    }
}

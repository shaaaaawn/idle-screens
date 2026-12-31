import SwiftUI

// MARK: - Native ports of classic savers
//
// Classic savers ({"id":"warp"}) have no schema layers, so historically the
// TV could only show their thumb stream. The ones live channels actually use
// are ported here as closed-form Canvas renderers: state is a pure function
// of (seed, t), matching the web's renderFrame purity — no accumulation, so
// pause/resume/seek can never drift.

/// Classic savers with a native tvOS renderer. Everything else stays on the
/// thumb stream.
enum ClassicSaverKind: String, CaseIterable, Sendable {
    case warp
    case rainstorm
    case metaquarium

    static func supported(id: String?) -> ClassicSaverKind? {
        id.flatMap(ClassicSaverKind.init(rawValue:))
    }

    /// The native port is a stand-in, not the saver: the 3D tank needs WebGL,
    /// so a server-rendered thumb of the real tank beats the 2D still when
    /// one exists. Posters show the still first and swap the thumb in.
    var prefersServerThumb: Bool { self == .metaquarium }

    /// Seed a classic saver from its channel id (FNV-1a), not the publish
    /// epoch: the field then stays put across re-publishes AND the grid
    /// poster shows the same field the viewer will open into.
    static func seed(forChannel channelId: String) -> Int {
        var hash: UInt32 = 2_166_136_261
        for byte in channelId.utf8 {
            hash = (hash ^ UInt32(byte)) &* 16_777_619
        }
        return Int(hash)
    }
}

/// Native renderer for a supported classic saver.
///
/// These savers stroke lines rather than rasterizing per-entity gradients,
/// so unlike the schema renderer they stay affordable below t3: the older
/// (pre-4K) boxes get a thinner field at 30fps instead of the thumb stream.
/// `live: false` draws one fixed frame — for poster tiles, where a wall of
/// animating canvases would exhaust the render-layer budget.
struct ClassicSaverView: View {
    let kind: ClassicSaverKind
    let seed: Int
    var tier: CapabilityTier = .t3
    var live: Bool = true
    /// Steered scene params (classic track) — the aquarium reads
    /// `environment` and `fishMix`; the line-field savers ignore them.
    var params: [String: String] = [:]
    /// Hold the current frame, and carry on from it.
    var paused: Bool = false
    /// Also hold it while anything scrolls.
    var restsWhileScrolling: Bool = false
    @State private var hold = ClockHold()

    private var isHeld: Bool { paused || (restsWhileScrolling && ScrollActivity.shared.isScrolling) }

    /// Poster frame time: far enough in that the field looks populated
    /// rather than caught mid-spawn.
    private static let posterT: Double = 3000

    var body: some View {
        Group {
            if live {
                // t2 halves the frame rate as well as the field: 30fps is the
                // same budget the GPU sprite tier targets.
                TimelineView(.animation(minimumInterval: tier == .t3 ? SceneFrameRate.full : 1.0 / 30.0,
                                        paused: isHeld)) { timeline in
                    Canvas { ctx, size in
                        // Bounded so the ms clock keeps double precision over
                        // a screensaver's (indefinite) run.
                        let t = hold.date(timeline.date).timeIntervalSinceReferenceDate
                            .truncatingRemainder(dividingBy: 100_000) * 1000
                        draw(&ctx, size, t)
                    }
                }
                .onChange(of: isHeld, initial: true) { _, held in hold.set(held, now: Date()) }
            } else {
                Canvas { ctx, size in draw(&ctx, size, Self.posterT) }
            }
        }
    }

    private func draw(_ ctx: inout GraphicsContext, _ size: CGSize, _ t: Double) {
        RenderProbe.hit(live ? "classic.live" : "classic.static")
        let seed32 = UInt32(truncatingIfNeeded: seed)
        switch kind {
        case .warp:
            WarpField.shared(seed: seed32, count: WarpField.starCount(for: tier))
                .draw(in: &ctx, size: size, t: t, streak: WarpField.streak(for: tier))
        case .rainstorm:
            RainField.shared(seed: seed32, scale: RainField.scale(for: tier))
                .draw(in: &ctx, size: size, t: t)
        case .metaquarium:
            // The 2D tank: the collection's own transparent-icon art swimming
            // an After Dark aquarium. The 3D tank needs WebGL the TV lacks;
            // this is the scaled-down native answer. The scene's environment
            // and fishMix are interpreted, so a vent channel reads ember and
            // the cast follows the mix.
            AquariumField.shared(seed: seed32, tier: tier,
                                 environment: params["environment"],
                                 fishMix: params["fishMix"],
                                 params: AquariumParams(params))
                .draw(in: &ctx, size: size, t: t, tier: tier)
        }
    }
}

// MARK: - Poster stills

/// A classic saver's poster, drawn ONCE into an image and cached.
///
/// A wall of tanks as `ClassicSaverView(live: false)` keeps one Canvas layer
/// per card alive, and the aquarium's field cache holds only a handful of
/// looks, so ~30 distinct tanks rebuilt their fields on every redraw. An
/// image per (look, size) costs one draw per card, ever.
struct ClassicPosterImage: View {
    let kind: ClassicSaverKind
    let seed: Int
    var params: [String: String] = [:]
    var tier: CapabilityTier = .t3

    @Environment(\.displayScale) private var displayScale
    @State private var image: UIImage?

    var body: some View {
        GeometryReader { geo in
            ZStack {
                if let image {
                    Image(uiImage: image).resizable()
                } else {
                    // Deep water for the frame before the still lands.
                    Color(hex: "08131F")
                }
            }
            .task(id: key(for: geo.size)) {
                if let drawn = Self.cache.object(forKey: key(for: geo.size) as NSString) { image = drawn; return }
                // Drawn on the main thread: not while the wall is moving.
                await ScrollActivity.shared.settled()
                guard !Task.isCancelled else { return }
                image = render(size: geo.size)
            }
        }
    }

    private func key(for size: CGSize) -> String {
        let look = params.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: "&")
        return "\(kind.rawValue)|\(seed)|\(tier.rawValue)|\(look)|\(Int(size.width))x\(Int(size.height))@\(displayScale)"
    }

    @MainActor private func render(size: CGSize) -> UIImage? {
        guard size.width >= 1, size.height >= 1 else { return nil }
        let key = key(for: size) as NSString
        if let hit = Self.cache.object(forKey: key) { return hit }
        let renderer = ImageRenderer(content:
            ClassicSaverView(kind: kind, seed: seed, tier: tier, live: false, params: params)
                .frame(width: size.width, height: size.height))
        renderer.scale = displayScale
        guard let still = renderer.uiImage else { return nil }
        Self.cache.setObject(still, forKey: key)
        return still
    }

    /// NSCache is thread-safe and gives memory back under pressure.
    nonisolated(unsafe) private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 120
        return cache
    }()
}

// MARK: - Warp (port of savers-classic/src/warp.ts)

/// The starfield's fixed identity plus its pure closed-form draw. Star i's
/// stream is forked exactly like the web engine (`seed ^ imul(i+1, phi)`),
/// so the same channel seed shows the same field on every platform.
struct WarpField: Sendable {
    struct Star: Sendable, Equatable {
        var x: Double      // -1..1 field direction
        var y: Double
        var phase: Double  // 0..1 travel offset
        var twinklePhase: Double
        var twinklePeriod: Double // ms, >= 800
    }

    let stars: [Star]

    /// Progress per ms at speed 1 — a full traversal takes ~1.4s (web parity).
    static let baseRate = 0.000727
    static let fadeInEnd = 0.15
    static let fadeOutStart = 0.94
    /// The web engine's default star count.
    static let density = 520

    /// Stars to draw per frame. Below t3 the field thins to roughly the
    /// same per-frame budget the schema renderer uses at t2; the stars that
    /// survive are the same ones (identity is per-index, not per-count).
    static func starCount(for tier: CapabilityTier) -> Int {
        tier == .t3 ? density : 220
    }

    /// Streak elongation. A thinned field reads as an empty sky at the
    /// web's default, so t2 trades length for count — a longer line costs
    /// the same one stroke, and the warp reads full again.
    static func streak(for tier: CapabilityTier) -> Double {
        tier == .t3 ? 0.4 : 0.75
    }

    init(seed: UInt32, count: Int = WarpField.density) {
        stars = (0..<count).map { i in
            // Web: fork(salt) = mulberry32(seed ^ imul(salt+1, 0x9e3779b9))
            var rng = Mulberry32(seed: seed ^ (UInt32(truncatingIfNeeded: i + 1) &* 0x9E37_79B9))
            let x = rng.next() * 2 - 1
            let y = rng.next() * 2 - 1
            let phase = rng.next()
            let twinklePhase = rng.next() * 2 * .pi
            let twinklePeriod = 800 + rng.next() * 1000
            return Star(x: x, y: y, phase: phase,
                        twinklePhase: twinklePhase, twinklePeriod: twinklePeriod)
        }
    }

    /// Building hundreds of forked streams is cheap but not per-frame cheap;
    /// one field per (seed, count) is plenty (the view outlives the channel).
    private static let cache = Locked<[String: WarpField]>([:])
    static func shared(seed: UInt32, count: Int = WarpField.density) -> WarpField {
        cache.withLock { store in
            let key = "\(seed)|\(count)"
            if let field = store[key] { return field }
            let field = WarpField(seed: seed, count: count)
            // The saver shows one seed at a time; keep the cache tiny.
            if store.count > 4 { store.removeAll() }
            store[key] = field
            return field
        }
    }

    static func smoothstep01(_ x: Double) -> Double {
        let c = min(1, max(0, x))
        return c * c * (3 - 2 * c)
    }

    /// Opacity envelope over travel progress: fade in over the first 15%,
    /// out over the last 6%, so spawning and recycling are invisible.
    static func fadeEnvelope(_ p: Double) -> Double {
        var e = 1.0
        if p < fadeInEnd { e *= smoothstep01(p / fadeInEnd) }
        if p > fadeOutStart { e *= smoothstep01((1 - p) / (1 - fadeOutStart)) }
        return e
    }

    /// A star's travel progress at time t (ms) — pure, no accumulation.
    static func progress(phase: Double, t: Double, rate: Double) -> Double {
        let v = phase + t * rate
        return v - v.rounded(.down)
    }

    func draw(in ctx: inout GraphicsContext, size: CGSize, t: Double,
              speed: Double = 1, streak: Double = 0.4, twinkle: Double = 0.3) {
        let w = size.width, h = size.height
        let cx = w / 2, cy = h / 2
        let focal = min(w, h) * 0.9
        let rate = Self.baseRate * speed
        let streakDt = 16 * (1 + streak * 5)

        ctx.fill(Path(CGRect(origin: .zero, size: size)),
                 with: .color(Color(.sRGB, red: 17 / 255, green: 17 / 255, blue: 17 / 255)))

        for s in stars {
            let prog = Self.progress(phase: s.phase, t: t, rate: rate)
            let z = 1 - prog * 0.99
            let sx = cx + (s.x / z) * focal
            let sy = cy + (s.y / z) * focal

            var progPrev = Self.progress(phase: s.phase, t: t - streakDt, rate: rate)
            if progPrev > prog { progPrev = prog } // wrapped mid-interval
            let zPrev = 1 - progPrev * 0.99
            let px = cx + (s.x / zPrev) * focal
            let py = cy + (s.y / zPrev) * focal

            // Cull only when BOTH streak ends are off-screen — a long streak
            // can have its head out while the tail is still visible.
            let headOut = sx < -50 || sx > w + 50 || sy < -50 || sy > h + 50
            let tailOut = px < -50 || px > w + 50 || py < -50 || py > h + 50
            if headOut && tailOut { continue }

            let envelope = Self.fadeEnvelope(prog)
            let shimmer = 1 + twinkle * 0.4 * sin(2 * .pi * t / s.twinklePeriod + s.twinklePhase)
            let alpha = min(1, max(0, (0.15 + prog * 1.1) * envelope * shimmer))
            if alpha <= 0.002 { continue }
            let lineWidth = max(0.4, prog * 2.6)

            var path = Path()
            path.move(to: CGPoint(x: px, y: py))
            path.addLine(to: CGPoint(x: sx, y: sy))
            ctx.stroke(path, with: .color(.white.opacity(alpha)),
                       style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
        }
    }
}

// MARK: - Rainstorm (port of savers-classic/src/rainstorm.ts)

/// Three parallax depths of angled rain over a near-black sky with a gentle
/// 8s lightning pulse. The web version accumulates positions per frame; this
/// port is closed-form — each drop's position is a pure function of t — so
/// it can never drift from a dropped frame.
struct RainField: Sendable {
    struct Drop: Sendable {
        var x0: Double
        var y0: Double
        var len: Double
        var speed: Double  // px/s vertical
        var width: Double
        var alpha: Double
    }

    struct Layer: Sendable {
        var drops: [Drop]
        var slant: Double
    }

    let layers: [Layer]

    static let flashPeriod = 8000.0 // ms

    /// Drop-count multiplier for a tier — below t3 the storm thins instead
    /// of falling back to a broken thumb.
    static func scale(for tier: CapabilityTier) -> Double {
        tier == .t3 ? 1 : 0.4
    }

    /// Depth specs mirror the web's r1/r2, r3/r4, r5/r6 tiers, built for a
    /// 1920×1080 canvas (the TV never resizes mid-flight).
    init(seed: UInt32, scale: Double = 1, width w: Double = 1920, height h: Double = 1080) {
        var rng = Mulberry32(seed: seed)
        let area = (w * h) / (1280 * 800)
        let specs: [(count: Double, minLen: Double, maxLen: Double,
                     minSpd: Double, maxSpd: Double, width: Double,
                     alpha: Double, slant: Double)] = [
            (220, 26, 46, 900, 1150, 1.6, 0.5, 0.19),
            (160, 16, 30, 520, 700, 1.2, 0.34, 0.19),
            (120, 10, 20, 300, 420, 0.9, 0.22, 0.19),
        ]
        layers = specs.map { s in
            // Cap the area scale: the web grows counts unbounded with canvas
            // size; ~1000 strokes/frame is past the TV Canvas budget.
            let n = max(8, Int((s.count * min(area, 1.35) * scale).rounded()))
            let drops = (0..<n).map { _ -> Drop in
                Drop(x0: rng.next() * (w + 80) - 40,
                     y0: rng.next() * (2 * h) - h,
                     len: s.minLen + rng.next() * (s.maxLen - s.minLen),
                     speed: s.minSpd + rng.next() * (s.maxSpd - s.minSpd),
                     width: s.width,
                     alpha: s.alpha * (0.7 + rng.next() * 0.3))
            }
            return Layer(drops: drops, slant: s.slant)
        }
    }

    private static let cache = Locked<[String: RainField]>([:])
    static func shared(seed: UInt32, scale: Double = 1) -> RainField {
        cache.withLock { store in
            let key = "\(seed)|\(scale)"
            if let field = store[key] { return field }
            let field = RainField(seed: seed, scale: scale)
            if store.count > 4 { store.removeAll() }
            store[key] = field
            return field
        }
    }

    /// 0..1 lightning intensity at time t — a ~140ms pulse at the top of each
    /// 8s period (fast ramp, slower decay). Web parity, pure.
    static func flashLevel(at t: Double) -> Double {
        let p = t.truncatingRemainder(dividingBy: flashPeriod)
        let start = flashPeriod - 140
        guard p >= start else { return 0 }
        let k = (p - start) / 140
        return k < 0.4 ? k / 0.4 : max(0, 1 - (k - 0.4) / 0.6)
    }

    /// Drop position at t (ms) — closed-form wrap over the fall span.
    static func position(of d: Drop, slant: Double, t: Double,
                         width w: Double, height h: Double) -> CGPoint {
        let tSec = t / 1000
        let span = h + d.len * 2 + h * 0.2
        var y = (d.y0 + d.speed * tSec).truncatingRemainder(dividingBy: span)
        if y < 0 { y += span }
        y -= d.len // enter above the top edge
        let xSpan = w + 80
        var x = (d.x0 + d.speed * slant * tSec).truncatingRemainder(dividingBy: xSpan)
        if x < 0 { x += xSpan }
        x -= 40
        return CGPoint(x: x, y: y)
    }

    func draw(in ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let w = size.width, h = size.height
        let flash = Self.flashLevel(at: t)
        let base = (8 + flash * 235) / 255
        ctx.fill(Path(CGRect(origin: .zero, size: size)),
                 with: .color(Color(.sRGB, red: base, green: base + 2 / 255,
                                    blue: base + 8 / 255)))

        let rain = Color(.sRGB, red: 200 / 255, green: 215 / 255, blue: 235 / 255)
        for layer in layers {
            let dx = -layer.slant
            for d in layer.drops {
                let p = Self.position(of: d, slant: layer.slant, t: t, width: w, height: h)
                var path = Path()
                path.move(to: p)
                path.addLine(to: CGPoint(x: p.x + dx * d.len, y: p.y - d.len))
                ctx.stroke(path, with: .color(rain.opacity(d.alpha)),
                           style: StrokeStyle(lineWidth: d.width, lineCap: .round))
            }
        }
    }
}

// MARK: - Small lock (fields are built off the main render path)

/// Minimal Sendable lock box — `os_unfair_lock` semantics via NSLock, enough
/// for the tiny per-seed field caches above.
final class Locked<Value>: @unchecked Sendable {
    private var value: Value
    private let lock = NSLock()

    init(_ value: Value) { self.value = value }

    func withLock<R>(_ body: (inout Value) -> R) -> R {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}

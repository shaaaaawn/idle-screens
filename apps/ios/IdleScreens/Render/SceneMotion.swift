import Foundation
import CoreGraphics

/// Analytic entity kinematics, shared by every renderer (SwiftUI Canvas and
/// SpriteKit). Pure functions of (entity, t) — port of the web engine's
/// simulate.ts (positionAt / sizeAt / rotationAt). Keeping the math in one
/// place is what guarantees the renderers agree with each other and the web.
enum SceneMotion {

    /// The schema validator's flash-safety limits (packages/schema/src/types.ts
    /// `LIMITS`, and the clock rule in validate.ts). The server validates a
    /// spec before any screen sees it; these clamps hold if one slips past.
    enum FlashLimits {
        static let minPulsePeriod = 500.0   // pulse and grow
        static let minCyclePeriod = 500.0
        static let minRockPeriod = 1000.0
        static let minClockedPeriod = 1000.0
        static let minClockRate = 0.1
        static let maxClockRate = 4.0
        static let maxPulseAmp = 0.5
        static let maxGrowAmp = 0.8
        static let maxRockAmp = 45.0
    }

    /// The layer clock's rate, held to the schema's 0.1…4 (1 on an unclocked layer).
    static func clockRate(of e: CompiledEntity) -> Double {
        Swift.min(FlashLimits.maxClockRate, Swift.max(FlashLimits.minClockRate, e.clockRate))
    }

    /// A pulse / grow / rock / cycle period (ms) held to its own floor and, on a
    /// clocked layer (any rate, 1 included), to `period / rate >=
    /// minClockedPeriod`: every entity there moves in unison, so the per-entity
    /// phase spread no longer softens the flash.
    static func flashSafePeriod(_ period: Double, floor: Double, of e: CompiledEntity) -> Double {
        Swift.max(floor, e.clocked ? FlashLimits.minClockedPeriod * clockRate(of: e) : 0, period)
    }

    /// Position in view pixels at time `t` (seconds). `dim` is the
    /// units-scale (1 for px specs, min(w,h) for viewport specs).
    /// `parent` is the entity a parented orbit rides (see CompiledLayer's
    /// `orbitParentKey`): the child's own position is an offset from (0,0),
    /// so the two move as one body.
    static func position(of entity: CompiledEntity, at t: TimeInterval,
                         in size: CGSize, dim: CGFloat, wrap: Bool,
                         parent: CompiledEntity? = nil) -> CGPoint {
        if entity.orbitParented, let parent {
            let offset = position(of: entity, at: t, in: size, dim: dim, wrap: wrap)
            let anchor = position(of: parent, at: t, in: size, dim: dim, wrap: wrap)
            return CGPoint(x: offset.x + anchor.x, y: offset.y + anchor.y)
        }
        return basePosition(of: entity, at: t, in: size, dim: dim, wrap: wrap)
    }

    private static func basePosition(of entity: CompiledEntity, at t: TimeInterval,
                                     in size: CGSize, dim: CGFloat, wrap: Bool) -> CGPoint {
        let x0 = entity.x * size.width + entity.offDX * dim
        let y0 = entity.y * size.height + entity.offDY * dim
        // The web's e.size (a circle's diameter) is the wrap margin.
        let m = (entity.extent > 0 ? entity.extent : entity.size) * dim
        let tms = t * 1000
        // Travel time: identity, or eased (settle / buoyant).
        let dt = motionSeconds(entity, t)

        switch entity.motionType {
        case "static":
            return CGPoint(x: x0, y: y0)

        case "warp" where entity.warp != nil:
            // Flying at the viewer: depth wraps far→near, and screen offset
            // from the vanishing point scales by the same 1/z as the sprite.
            let w = entity.warp!
            let persp = 1 / warpDepth(w, at: t)
            let halfMin = Swift.min(size.width, size.height) / 2
            return CGPoint(x: w.cx * size.width + w.ux * halfMin * persp,
                           y: w.cy * size.height + w.uy * halfMin * persp)

        case "path" where entity.path != nil:
            let p = entity.path!
            let pt = pathPoint(p, at: t, in: size, emit: entity.emit)
            return CGPoint(x: pt.x + p.offX * dim, y: pt.y + p.offY * dim)

        case "orbit":
            // vx carries angular speed in deg/sec; phase seeds the start angle.
            let angle = entity.phase + entity.vx * .pi / 180 * t
            return CGPoint(
                x: entity.orbitCx * size.width + entity.orbitR * dim * cos(angle),
                y: entity.orbitCy * size.height + entity.orbitR * dim * sin(angle))

        case "bounce":
            return CGPoint(
                x: reflect(x0 + entity.vx * dim * dt, m / 2, size.width - m / 2),
                y: reflect(y0 + entity.vy * dim * dt, m / 2, size.height - m / 2))

        case "rise":
            let sway = entity.bob != 0 ? entity.bob * dim * sin(tms / 700 + entity.phase) : 0
            let ry = y0 + entity.vy * dim * dt
            return CGPoint(x: x0 + sway, y: wrap ? wrapValue(ry, -m, size.height + m) : ry)

        case "wander" where entity.wander != nil:
            let w = entity.wander!
            let c = w.coherence
            var hx = 0.0, hy = 0.0
            for i in 0..<3 {
                if c < 1 {
                    hx += (1 - c) * w.ax[i] * dim * sin(w.fx[i] * tms + w.phx[i])
                    hy += (1 - c) * w.ay[i] * dim * sin(w.fy[i] * tms + w.phy[i])
                }
                if c > 0 {
                    hx += c * w.sharedAx[i] * dim * sin(w.sharedFx[i] * tms + w.sharedPhx[i])
                    hy += c * w.sharedAy[i] * dim * sin(w.sharedFy[i] * tms + w.sharedPhy[i])
                }
            }
            let margin = m + w.margin * dim
            let wx = x0 + entity.vx * dim * dt + hx, wy = y0 + entity.vy * dim * dt + hy
            return wrap
                ? CGPoint(x: wrapValue(wx, -margin, size.width + margin), y: wrapValue(wy, -margin, size.height + margin))
                : CGPoint(x: wx, y: wy)

        default:  // drift + unknown
            // Web parity, corrected on four counts (simulate.ts, end of
            // positionAt): the wrap range is the viewport plus a one-sprite
            // MARGIN, so a sprite glides off the edge and returns instead of
            // popping at x=0; y only wraps when the entity actually has
            // vertical velocity; `bob` offsets Y (not X) on a 500ms period —
            // rise is the one that sways horizontally, on 700; and a layer
            // with wrapping disabled simply leaves, rather than being clamped
            // to the border where sprites pile up in a line.
            let rawX = x0 + entity.vx * dim * dt
            let px = wrap ? wrapValue(rawX, -m, size.width + m) : rawX
            let rawY = y0 + entity.vy * dim * dt
            var py = (wrap && entity.vy != 0)
                ? wrapValue(rawY, -m, size.height + m)
                : rawY
            if entity.bob != 0 {
                py += entity.bob * dim * sin(tms / 500 + entity.phase)
            }
            return CGPoint(x: px, y: py)
        }
    }

    /// simulate.ts `motionSeconds`, in seconds.
    static func motionSeconds(_ e: CompiledEntity, _ t: TimeInterval) -> TimeInterval {
        guard let ease = e.ease else { return t }
        var tl = t * 1000
        if let emit = e.emit, emit.every > 0 {
            tl = ((tl - emit.phase).truncatingRemainder(dividingBy: emit.every) + emit.every)
                .truncatingRemainder(dividingBy: emit.every)
        }
        let k = 1 - exp(-tl / ease.tau)
        return (ease.settle ? ease.tau * k : tl - ease.tau * k) / 1000
    }

    /// simulate.ts `headingAt`: the direction of travel (radians, y down) from
    /// a 32 ms finite difference of the real path, or nil across a wrap seam
    /// or at rest — what a streak and an oriented stroke point along.
    static func heading(of entity: CompiledEntity, at t: TimeInterval, in size: CGSize, dim: CGFloat,
                        wrap: Bool, parent: CompiledEntity? = nil) -> Double? {
        let step = 0.032
        var t0: TimeInterval, t1: TimeInterval
        if let p = entity.path, let stop = p.stop,
           case let tl = pathPassMs(at: t, emit: entity.emit),
           case let tStop = (stop - p.phase) * p.duration, tl > tStop {
            // At rest the difference is zero: keep the heading it arrived with,
            // sampled one-sided over the last step of the pass.
            if tStop <= 0 { return nil }
            let base = t - tl / 1000
            t1 = base + tStop / 1000
            t0 = base + Swift.max(0, tStop / 1000 - step)
        } else {
            // Under `emit` a stopping path restarts every event: look forward, not
            // back across the restart jump, for the first step of each pass.
            let lead = entity.path?.stop != nil ? pathPassMs(at: t, emit: entity.emit) / 1000 : t
            t1 = lead < step ? t + step : t
            t0 = t1 - step
        }
        let a = position(of: entity, at: t0, in: size, dim: dim, wrap: wrap, parent: parent)
        let b = position(of: entity, at: t1, in: size, dim: dim, wrap: wrap, parent: parent)
        let dx = b.x - a.x, dy = b.y - a.y
        if abs(dx) > size.width / 2 || abs(dy) > size.height / 2 { return nil }
        if dx == 0, dy == 0 { return nil }
        return atan2(dy, dx)
    }

    /// simulate.ts `spriteIndexAt`: an emoji / text layer's variant at `t`,
    /// cycling every `cycle.period` (in step, as a marquee, under a data layout).
    static func variantIndex(of e: CompiledEntity, at t: TimeInterval, variants: Int) -> Int {
        guard e.cyclePeriod > 0, variants > 1 else { return e.glyphIndex }
        let period = flashSafePeriod(e.cyclePeriod, floor: FlashLimits.minCyclePeriod, of: e)
        let ct = t * 1000 * clockRate(of: e)
        if e.ordered { return (e.glyphIndex + Int((ct / period).rounded(.down))) % variants }
        let k = Int((ct / period + (e.cyclePhase ?? e.phase) / (2 * .pi)).rounded(.down))
        return ((k % variants) + variants) % variants
    }

    /// The glyph an emoji / text entity paints at `t` (its cycled variant).
    static func glyph(of e: CompiledEntity, sprite: SpecSubset.Sprite, at t: TimeInterval) -> String? {
        guard e.cyclePeriod > 0 else { return e.glyph }
        switch sprite {
        case .emoji(let g) where !g.isEmpty: return g[variantIndex(of: e, at: t, variants: g.count)]
        case .text(let s, _) where !s.isEmpty: return s[variantIndex(of: e, at: t, variants: s.count)]
        default: return e.glyph
        }
    }

    /// Near plane for warp depth; z lives in [warpNear, 1] and screen scale
    /// is 1/z (web parity: simulate.ts WARP_NEAR).
    static let warpNear = 0.08
    private static let warpMaxScale = 8.0

    /// Depth of a warp entity at `t` (seconds): wraps from far (1) to near.
    static func warpDepth(_ w: WarpParams, at t: TimeInterval) -> Double {
        wrapValue(w.z0 - w.vz * t, warpNear, 1)
    }

    /// Position along a path loop at `t` (seconds), in view pixels. Closed
    /// loops cycle; open ones ping-pong so they reverse instead of teleporting.
    static func pathPoint(_ p: PathParams, at t: TimeInterval, in size: CGSize,
                          emit: EmitParams? = nil) -> CGPoint {
        let n = p.points.count
        guard n >= 2 else {
            let only = p.points.first ?? (x: 0.5, y: 0.5)
            return CGPoint(x: only.x * size.width, y: only.y * size.height)
        }
        var s: Double
        if let stop = p.stop {
            // once / hold: the loop's own lap progress, stopped at `stop`.
            s = Swift.min(p.phase + pathPassMs(at: t, emit: emit) / p.duration, stop)
                .truncatingRemainder(dividingBy: 1)
        } else {
            s = (t * 1000 / p.duration + p.phase).truncatingRemainder(dividingBy: 1)
            if s < 0 { s += 1 }
        }
        if !p.closed {
            let pp = s * 2
            s = pp < 1 ? pp : 2 - pp
        }
        let segs = Double(p.closed ? n : n - 1)
        let u = Swift.min(s * segs, segs - 1e-9)
        let i = Int(u.rounded(.down))
        let local = u - Double(i)
        func at(_ k: Int) -> (x: Double, y: Double) {
            p.closed ? p.points[((k % n) + n) % n]
                     : p.points[Swift.max(0, Swift.min(n - 1, k))]
        }
        let p1 = at(i), p2 = at(i + 1)
        let fx: Double, fy: Double
        if p.smooth {
            let p0 = at(i - 1), p3 = at(i + 2)
            fx = catmullRom(p0.x, p1.x, p2.x, p3.x, local)
            fy = catmullRom(p0.y, p1.y, p2.y, p3.y, local)
        } else {
            fx = p1.x + (p2.x - p1.x) * local
            fy = p1.y + (p2.y - p1.y) * local
        }
        return CGPoint(x: fx * size.width, y: fy * size.height)
    }

    /// simulate.ts `trailSince` (seconds): under `emit` a once / hold path
    /// replays its pass every event, jumping back to `phase`, so its trail
    /// starts at the event; every other entity's at the clock's start, 0.
    static func trailSince(of e: CompiledEntity, at t: TimeInterval) -> TimeInterval {
        guard let p = e.path, p.stop != nil, let emit = e.emit, emit.every > 0 else { return 0 }
        return t - pathPassMs(at: t, emit: emit) / 1000
    }

    /// simulate.ts `pathPassTime`: ms into a once / hold pass — scene time,
    /// or with `emit` the time into the current event (each event replays
    /// the pass). Never negative.
    static func pathPassMs(at t: TimeInterval, emit: EmitParams?) -> Double {
        var tl = t * 1000
        if let emit, emit.every > 0 {
            tl = ((tl - emit.phase).truncatingRemainder(dividingBy: emit.every) + emit.every)
                .truncatingRemainder(dividingBy: emit.every)
        }
        return tl > 0 ? tl : 0
    }

    static func catmullRom(_ p0: Double, _ p1: Double, _ p2: Double,
                           _ p3: Double, _ u: Double) -> Double {
        let u2 = u * u, u3 = u2 * u
        return 0.5 * (2 * p1 + (-p0 + p2) * u
                      + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2
                      + (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
    }

    /// Size multiplier for grow (size breathing) at time `t` (seconds).
    /// 1 when the layer declares no grow. Clamped positive like sizeAt().
    /// Warp entities also scale by 1/z as they approach the viewer.
    static func growScale(of entity: CompiledEntity, at t: TimeInterval) -> Double {
        var s = 1.0
        if entity.growAmp != 0, entity.growPeriod > 0 {
            let period = flashSafePeriod(entity.growPeriod, floor: FlashLimits.minPulsePeriod, of: entity)
            let amp = Swift.min(FlashLimits.maxGrowAmp, Swift.max(0, entity.growAmp))
            s = 1 + amp * sin(t * 1000 * clockRate(of: entity) * 2 * .pi / period
                              + entity.growPhase)
        }
        if let w = entity.warp {
            s *= Swift.min(1 / warpDepth(w, at: t), warpMaxScale)
        }
        if let emit = entity.emit, emit.growFrom != 1 || emit.growTo != 1,
           let u = emit.window(at: t) {
            s *= emit.growFrom + (emit.growTo - emit.growFrom) * u
        }
        return max(s, 0.01)
    }

    /// Rotation in degrees at time `t` (seconds). 0 for non-spinning entities.
    static func rotationDegrees(of entity: CompiledEntity, at t: TimeInterval) -> Double {
        // Static `rotate` holds even when nothing spins.
        var base = entity.rotate
        if entity.rockAmp != 0, entity.rockPeriod > 0 {
            // `rock`: a swing about the resting angle, on the layer's clock.
            let period = flashSafePeriod(entity.rockPeriod, floor: FlashLimits.minRockPeriod, of: entity)
            let amp = Swift.min(FlashLimits.maxRockAmp, Swift.max(0, entity.rockAmp))
            base += amp * sin(t * 1000 * clockRate(of: entity) * 2 * .pi / period + entity.rockPhase)
        }
        guard entity.spinSpeed != 0 else { return base }
        return base + entity.spinAngle + entity.spinSpeed * t
    }

    /// Pulse alpha at time `t` (seconds), matching the Canvas renderer.
    static func pulsedAlpha(of entity: CompiledEntity, layer: CompiledLayer,
                            at t: TimeInterval) -> Double {
        // Pulse is ADDITIVE in the web engine (`alpha + amp·sin`), not a
        // percentage of the base alpha. Multiplying shrank every pulse to a
        // fraction of its authored swing — at alpha 0.5, amp 0.4 the web
        // breathes 0.1…0.9 where this used to manage 0.3…0.7.
        var alpha = entity.alpha
        if let pulse = layer.pulse, pulse.amp != 0, pulse.period > 0 {
            let period = flashSafePeriod(pulse.period, floor: FlashLimits.minPulsePeriod, of: entity)
            let amp = Swift.min(FlashLimits.maxPulseAmp, Swift.max(0, pulse.amp))
            // A clocked layer pulses in step (shared phase) at its own rate.
            alpha += amp * sin(2 * .pi * (t * 1000 * clockRate(of: entity) / period)
                               + (entity.pulsePhase ?? entity.phase))
        }
        if let w = entity.warp {
            // Fade in over the first 20% of depth after respawning at the far
            // plane, so a recycled entity doesn't pop into view.
            let z = warpDepth(w, at: t)
            alpha *= Swift.min(1, Swift.max(0, (1 - z) / 0.2))
        }
        if let emit = entity.emit {
            // Sparse events: absent between appearances, and shaped by an
            // attack/decay envelope while present.
            guard let u = emit.window(at: t) else { return 0 }
            alpha *= EmitParams.envelope(u)
        }
        return Swift.min(1, Swift.max(0, alpha))
    }

    /// Web engine's wrap(): cyclic wrap of v into [lo, hi).
    static func wrapValue(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
        let range = hi - lo
        guard range > 0 else { return lo }
        return (((v - lo).truncatingRemainder(dividingBy: range)) + range)
            .truncatingRemainder(dividingBy: range) + lo
    }

    /// Web engine's reflect(): ping-pong of v between lo and hi.
    static func reflect(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
        let range = hi - lo
        guard range > 0 else { return lo }
        let period = range * 2
        var p = (v - lo).truncatingRemainder(dividingBy: period)
        if p < 0 { p += period }
        return p < range ? lo + p : hi - (p - range)
    }
}

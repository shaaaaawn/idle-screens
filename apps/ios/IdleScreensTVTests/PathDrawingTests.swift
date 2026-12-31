import SwiftUI
import XCTest
@testable import IdleScreensTV

/// Path drawings on the native tiers (schema PR #294): `polygon.path` /
/// `parts` with fill rules, gradients, strokes and span/origin.
/// Fixtures/paths-golden.json is the schema's own `flattenPath` output.
@MainActor
final class PathDrawingTests: XCTestCase {

    private struct Golden: Decodable {
        struct L: Decodable { let points: [[Double]]; let closed: Bool }
        let name: String
        let d: String
        let rule: String
        let subpaths: Int
        let points: [[Double]]
        let lines: [L]
        let error: String?
    }

    private static let golden: [Golden] = {
        let url = Bundle(for: PathDrawingTests.self).url(forResource: "paths-golden", withExtension: "json")!
        return try! JSONDecoder().decode([Golden].self, from: Data(contentsOf: url))
    }()

    // MARK: - Geometry parity

    func testFlattenMatchesTheSchemaPointForPoint() {
        XCTAssertGreaterThanOrEqual(Self.golden.count, 13)
        for g in Self.golden {
            let f = PathGeometry.flatten(g.d, rule: PathGeometry.FillRule(rawValue: g.rule)!)
            XCTAssertNil(f.error, g.name)
            XCTAssertEqual(f.subpaths, g.subpaths, "\(g.name): subpaths")
            XCTAssertEqual(f.points.count, g.points.count, "\(g.name): points")
            for (p, q) in zip(f.points, g.points) {
                XCTAssertEqual(p.0, q[0], accuracy: 1e-9, g.name)
                XCTAssertEqual(p.1, q[1], accuracy: 1e-9, g.name)
            }
            XCTAssertEqual(f.lines.count, g.lines.count, "\(g.name): lines")
            for (l, m) in zip(f.lines, g.lines) {
                XCTAssertEqual(l.closed, m.closed, g.name)
                XCTAssertEqual(l.points.count, m.points.count, "\(g.name): line points")
                for (p, q) in zip(l.points, m.points) {
                    XCTAssertEqual(p.0, q[0], accuracy: 1e-9, g.name)
                    XCTAssertEqual(p.1, q[1], accuracy: 1e-9, g.name)
                }
            }
        }
    }

    func testExponentNumbersParse() {
        let f = PathGeometry.flatten("M -0.6 3.6739403974420595e-17 L 0 1e-17 L 0 0.5 Z")
        XCTAssertNil(f.error)
        XCTAssertEqual(f.points.count, 3)
    }

    /// Audit 2026-11-18 #6: the validator accepted (until 2026-11; scenes stored
    /// before that may still carry one) an arc radius near 1e13, where
    /// `1 - tolerance / r` is exactly 1, acos 0 and the segment count +inf —
    /// and `Int(+inf)` trapped every iPhone and Apple TV that decoded the
    /// scene. shapes.ts clamps to 96 first. (The `1e400` and overflow cases
    /// are goldens above: their result is exact.) The points here are
    /// differences of numbers near 1e13, an ulp ≈ 2e-3, so libm and V8 need
    /// not agree to the last place: assert the shape, not the digits.
    func testAHugeArcRadiusClampsInsteadOfTrapping() {
        for d in ["M0 0 A1e13 1e13 0 0 1 0.5 0 L0.5 0.5 Z",
                  "M0 0 A2e13 2e13 0 0 1 0.5 0 L0.5 0.5 Z"] {
            let f = PathGeometry.flatten(d)
            XCTAssertNil(f.error, d)
            XCTAssertGreaterThanOrEqual(f.points.count, 3, d)
            XCTAssertLessThanOrEqual(f.points.count, 8, d)
            for p in f.points {
                XCTAssertLessThanOrEqual(abs(p.0), 1.0001, d)
                XCTAssertLessThanOrEqual(abs(p.1), 1.0001, d)
            }
        }
    }

    func testSegmentCountsClampBeforeConverting() {
        XCTAssertEqual(PathGeometry.segmentCount(.infinity, cap: 96), 96)
        XCTAssertEqual(PathGeometry.segmentCount(1e300, cap: 64), 64)
        XCTAssertEqual(PathGeometry.segmentCount(.nan, cap: 96), 0, "TS draws no segment for NaN")
        XCTAssertEqual(PathGeometry.segmentCount(0.2, cap: 96), 2)
        XCTAssertEqual(PathGeometry.segmentCount(7.1, cap: 96), 8)
    }

    // MARK: - Decoding

    private func layers(_ sprite: String, extra: String = "") throws -> [CompiledLayer] {
        let json = ##"{"layers":[{"count":1,"position":{"x":0.5,"y":0.5},"alpha":[1,1],"sprite":"## + sprite
            + ##","motion":{"type":"static"}"## + extra + "}]}"
        return try JSONDecoder().decode(SpecSubset.self, from: Data(json.utf8)).compile(seed: 1)
    }

    func testPathAndPartsDecodeToADrawing() throws {
        let single = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ff0000","path":"M 0 -1 L 1 1 L -1 1 Z","stroke":{"color":"#000000","width":0.02},"gradient":{"type":"linear","from":[0,-1],"to":[0,1],"stops":[{"at":0,"color":"#000000"},{"at":1,"color":"#ffffff","opacity":0.5}]}}"##)
        guard case .polygon(_, _, _, _, _, _, let d1) = single[0].sprite, let d1 else { return XCTFail("no drawing") }
        XCTAssertEqual(d1.parts.count, 1)
        XCTAssertNotNil(d1.parts[0].gradient)
        XCTAssertEqual(d1.parts[0].stroke?.width, 0.02)
        XCTAssertNil(d1.parts[0].color, "a single path takes the entity's colour")

        let multi = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","span":"width","origin":[0,1],"parts":[{"path":"M -1 0 L 1 0 L 1 1 L -1 1 Z","color":"#336633"},{"path":"M -0.5 0.5 L 0.5 0.5","fill":false,"stroke":{"color":"#000000","width":0.01},"opacity":0.5}]}"##)
        guard case .polygon(_, _, _, _, _, _, let d2) = multi[0].sprite, let d2 else { return XCTFail("no drawing") }
        XCTAssertEqual(d2.parts.count, 2)
        XCTAssertEqual(d2.parts[0].color, "#336633")
        XCTAssertFalse(d2.parts[1].fill)
        XCTAssertEqual(d2.parts[1].opacity, 0.5)
        XCTAssertEqual(d2.span, "width")
        XCTAssertEqual(d2.origin.1, 1)
        let fr = d2.frame(r: 100, width: 1920, height: 1080)
        XCTAssertEqual(fr.sx, 960); XCTAssertEqual(fr.sy, 100)

        // A plain polygon has no drawing (and keeps its n-gon).
        let plain = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"sides":5,"color":"#ffffff"}"##)
        guard case .polygon(_, _, _, let sides, _, _, let d3) = plain[0].sprite else { return XCTFail() }
        XCTAssertNil(d3); XCTAssertEqual(sides, 5)
    }

    // MARK: - Pixels

    private func render(_ layers: [CompiledLayer], tier: CapabilityTier = .t3, w: CGFloat = 320, h: CGFloat = 180,
                        background: String = "#000000") throws -> (px: [UInt8], w: Int, h: Int) {
        let view = NativeSceneView(layers: layers, background: .init(color: background), tier: tier, staticFrame: true)
        let r = ImageRenderer(content: view.frame(width: w, height: h))
        r.scale = 1
        let image = try XCTUnwrap(r.cgImage)
        let iw = image.width, ih = image.height
        var px = [UInt8](repeating: 0, count: iw * ih * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: iw, height: ih, bitsPerComponent: 8, bytesPerRow: iw * 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: iw, height: ih))
        return (px, iw, ih)
    }

    /// Red channel at (x, y) in top-left image coordinates (CG bitmap rows are bottom-up).
    private func red(_ r: (px: [UInt8], w: Int, h: Int), _ x: Int, _ y: Int) -> Int {
        Int(r.px[((r.h - 1 - y) * r.w + x) * 4])
    }

    func testAHoleIsEmptyAndTheRingIsLit() throws {
        // A ring: outer disc with an inner hole (auto rule) at the centre of a 320×180 frame.
        let ring = "M -1 0 A 1 1 0 1 1 1 0 A 1 1 0 1 1 -1 0 Z M -0.5 0 A 0.5 0.5 0 1 1 0.5 0 A 0.5 0.5 0 1 1 -0.5 0 Z"
        let r = try render(try layers(##"{"kind":"polygon","radius":[0.45,0.45],"color":"#ffffff","path":""## + ring + ##""}"##))
        XCTAssertLessThan(red(r, 160, 90), 20, "the hole is empty (not a filled hexagon)")
        XCTAssertGreaterThan(red(r, 160 + 60, 90), 200, "the ring is lit")
        XCTAssertLessThan(red(r, 160 + 78, 90 + 70), 20, "outside the disc is empty")
    }

    func testATrianglePathIsNotAHexagon() throws {
        let r = try render(try layers(##"{"kind":"polygon","radius":[0.45,0.45],"color":"#ffffff","path":"M 0 -1 L 1 1 L -1 1 Z"}"##))
        // Upper-left, inside a hexagon's body but outside the triangle.
        XCTAssertLessThan(red(r, 160 - 60, 90 - 30), 20)
        XCTAssertGreaterThan(red(r, 160, 90 + 40), 200)
    }

    func testALinearGradientRunsDarkToLight() throws {
        let r = try render(try layers(##"{"kind":"polygon","radius":[0.45,0.45],"color":"#ff0000","path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z","gradient":{"type":"linear","from":[-1,0],"to":[1,0],"stops":[{"at":0,"color":"#000000"},{"at":1,"color":"#ffffff"}]}}"##))
        let left = red(r, 160 - 70, 90), right = red(r, 160 + 70, 90)
        XCTAssertLessThan(left, 60)
        XCTAssertGreaterThan(right, 190)
    }

    /// A polygon needs no `color` when nothing paints it (schema: `polygonColorUse`):
    /// a gradient fill, stroke-only line art, parts that each carry their own
    /// paint. The decoder's stand-in for the missing colour (`#ffffff`) must
    /// then never reach a pixel: each draws exactly as with a colour nothing paints.
    func testAPolygonWithNoColourDrawsAsOneWithAnUnusedColour() throws {
        let cases = [
            ##""path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z","gradient":{"type":"linear","from":[-1,0],"to":[1,0],"stops":[{"at":0,"color":"#203040"},{"at":1,"color":"#c8501e","opacity":0.6}]}"##,
            ##""path":"M -1 0 L 1 0 M 0 -1 L 0 1","fill":false,"stroke":{"color":"#7ab070","width":0.06}"##,
            ##""points":[[-1,1],[0,-1],[1,1]],"gradient":{"type":"radial","center":[0,0],"radius":1,"stops":[{"at":0,"color":"#ffd9a0"},{"at":1,"color":"#2c6a3a"}]}"##,
            ##""parts":[{"path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z","color":"#336633"},{"path":"M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.5 L -0.5 0.5 Z","gradient":{"type":"linear","from":[0,-1],"to":[0,1],"stops":[{"at":0,"color":"#000000"},{"at":1,"color":"#8080ff"}]},"stroke":{"color":"#101010","width":0.03}},{"path":"M -0.8 0 L 0.8 0","fill":false,"stroke":{"color":"#f4e8c8","width":0.05}}]"##,
        ]
        for (i, paint) in cases.enumerated() {
            let head = ##"{"kind":"polygon","radius":[0.45,0.45],"##
            let bareLayers = try layers(head + paint + "}")
            guard case .polygon(_, _, _, _, _, _, let d) = bareLayers[0].sprite, d != nil else { return XCTFail("case \(i): no drawing") }
            for tier in [CapabilityTier.t3, .t2] {
                let bare = try render(bareLayers, tier: tier, background: "#0a1424")
                let dressed = try render(try layers(head + ##""color":"#12ab34","## + paint + "}"), tier: tier, background: "#0a1424")
                XCTAssertEqual(bare.px, dressed.px, "case \(i) \(tier)")
                let empty = try render([], tier: tier, background: "#0a1424")
                XCTAssertNotEqual(bare.px, empty.px, "case \(i) \(tier): something is drawn")
            }
        }
        // The control: where the colour IS painted (a flat fill), it shows — so
        // the equalities above are not a renderer that ignores colour.
        let flat = ##"{"kind":"polygon","radius":[0.45,0.45],"path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z""##
        let white = try render(try layers(flat + "}"), background: "#0a1424")
        let green = try render(try layers(flat + ##","color":"#12ab34"}"##), background: "#0a1424")
        XCTAssertNotEqual(white.px, green.px)
    }

    func testSpanScreenCoversTheFrameOnEveryAspect() throws {
        for (w, h) in [(CGFloat(320), CGFloat(180)), (180, 320)] {
            let r = try render(try layers(##"{"kind":"polygon","radius":[0.1,0.1],"color":"#ffffff","span":"screen","path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z"}"##), w: w, h: h)
            XCTAssertGreaterThan(red(r, 2, 2), 200, "top-left corner")
            XCTAssertGreaterThan(red(r, r.w - 3, r.h - 3), 200, "bottom-right corner")
        }
    }

    func testStrokeOnlyLineArtDrawsInk() throws {
        let r = try render(try layers(##"{"kind":"polygon","radius":[0.45,0.45],"color":"#000000","path":"M -1 0 L 1 0","fill":false,"stroke":{"color":"#ffffff","width":0.06}}"##))
        XCTAssertGreaterThan(red(r, 160, 90), 200, "the line")
        XCTAssertLessThan(red(r, 160, 90 + 30), 20, "nothing filled")
    }

    /// X711: a `points` polygon with `fill: false` + `stroke` is line art —
    /// the closed path through its points (shapes.ts `isPointsPath`).
    func testPointsWithAStrokeDrawAsLineArt() throws {
        let stick = ##"{"kind":"polygon","radius":[0.45,0.45],"color":"#000000","points":[[0,0],[0.3,0.6],[0,0],[-0.3,0.6],[0,0],[0,-0.6]],"fill":false,"stroke":{"color":"#ffffff","width":0.06}}"##
        let decoded = try layers(stick)
        guard case .polygon(_, _, _, _, let pts, _, let d) = decoded[0].sprite, let d else { return XCTFail("no drawing") }
        XCTAssertEqual(pts?.count, 6)
        XCTAssertEqual(d.parts.count, 1)
        XCTAssertFalse(d.parts[0].fill)
        XCTAssertEqual(d.parts[0].flat.lines.count, 1)
        XCTAssertTrue(d.parts[0].flat.lines[0].closed)
        XCTAssertEqual(d.parts[0].flat.lines[0].points.count, 6, "every joint of the out-and-back tour survives")
        XCTAssertNotNil(d.parts[0].stroke)
        let r = try render(decoded)
        // Read either way up (the spine and the legs sit on opposite sides of
        // the hip): what matters is that the limbs are inked, not filled.
        XCTAssertGreaterThan(max(red(r, 160, 90 - 25), red(r, 160, 90 + 25)), 200, "the spine")
        XCTAssertGreaterThan(max(red(r, 160 + 12, 90 + 24), red(r, 160 + 12, 90 - 24)), 200, "a leg")
        // It draws exactly what the same outline as a `path` draws.
        let viaPath = try render(try layers(##"{"kind":"polygon","radius":[0.45,0.45],"color":"#000000","path":"M 0 0 L 0.3 0.6 L 0 0 L -0.3 0.6 L 0 0 L 0 -0.6 Z","fill":false,"stroke":{"color":"#ffffff","width":0.06}}"##))
        XCTAssertEqual(r.px, viaPath.px)
        XCTAssertLessThan(red(r, 160 - 30, 90 - 30), 20, "nothing filled")

        // A plain points polygon keeps its own fill path: no drawing.
        let plain = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","points":[[-1,0.9],[0.2,-1],[1,0.4]]}"##)
        guard case .polygon(_, _, _, _, _, _, let d2) = plain[0].sprite else { return XCTFail() }
        XCTAssertNil(d2)
    }

    func testSpriteTierRasterAnchorsAtTheOrigin() throws {
        let decoded = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","origin":[0,1],"path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 64, width: 1920, height: 1080, scale: 1))
        // origin [0, 1]: the anchor is the square's bottom edge, horizontally centred.
        XCTAssertEqual(Double(ras.anchor.x) / Double(ras.image.width), 0.5, accuracy: 0.02)
        XCTAssertGreaterThan(Double(ras.anchor.y) / Double(ras.image.height), 0.9)
    }

    /// A tile rasters its shapes for the size it shows, not the 1920-wide
    /// scene it composes; a full-size view is unchanged.
    func testTvOSCapsPathRasterSideForMemory() throws {
        XCTAssertEqual(PathRaster.maxSide, 2048)
        // A box this large wants well over 2048 px on a side at scale 2.
        // The clamp has to shrink the bitmap, not only the named constant.
        let decoded = try layers(##"{"kind":"polygon","radius":[0.9,0.9],"color":"#ffffff","span":"box","path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 1800, width: 1920, height: 1080, scale: 2))
        XCTAssertLessThanOrEqual(ras.image.width, Int(PathRaster.maxSide) + 1)
        XCTAssertLessThanOrEqual(ras.image.height, Int(PathRaster.maxSide) + 1)
        XCTAssertGreaterThan(max(ras.image.width, ras.image.height), Int(PathRaster.maxSide) - 2)
    }

    func testATileRastersForTheSizeItShows() {
        XCTAssertEqual(NativeSceneView.rasterScale(shownAt: 1), 2)
        XCTAssertEqual(NativeSceneView.rasterScale(shownAt: .nan), 2)
        for fit in [0.1, 0.19, 0.25, 0.4] as [CGFloat] {
            let scale = NativeSceneView.rasterScale(shownAt: fit)
            XCTAssertGreaterThanOrEqual(scale, 3 * fit - 0.0001, "sharp at 3x")
            XCTAssertLessThanOrEqual(scale, max(0.25, 3 * fit * 1.2), "and no more than a step over")
        }
        // A small move inside a step reuses the raster.
        XCTAssertEqual(NativeSceneView.rasterScale(shownAt: 0.21), NativeSceneView.rasterScale(shownAt: 0.23))
    }

    /// Over its limit the cache drops what has not been drawn lately, and
    /// never what a playing scene is drawing: evicting that redrew it per frame.
    func testTheRasterCacheKeepsWhatIsOnScreenAndDropsTheRest() throws {
        final class Clock: @unchecked Sendable { var t: TimeInterval = 0 }
        let clock = Clock()
        let cache = RasterCache(limit: 100, now: { clock.t })
        let decoded = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","path":"M -1 -1 L 1 -1 L 1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 8, width: 100, height: 100, scale: 1))

        for n in 0..<5 { cache.store(ras, for: "scene\(n)", cost: 60); clock.t += 0.3 }
        XCTAssertEqual(cache.bytes, 300, "a scene three times the limit keeps every shape")

        clock.t += 10
        XCTAssertNotNil(cache.raster(for: "scene0"))
        cache.store(ras, for: "tile", cost: 40)
        XCTAssertEqual(cache.bytes, 100, "back to the limit once the rest went unused")
        XCTAssertNotNil(cache.raster(for: "scene0"), "still drawn")
        XCTAssertNil(cache.raster(for: "scene1"))

        clock.t += 10
        cache.trim(to: 0)
        XCTAssertEqual(cache.bytes, 0, "a memory warning takes everything idle")
    }

    /// Morphs mint a new raster every tick. Those one-shot frames must leave
    /// even when the cache is still under its soft limit, or a looping
    /// timeline fills the budget and never gives it back.
    func testIdleRastersLeaveEvenWhenTheCacheIsUnderItsLimit() throws {
        final class Clock: @unchecked Sendable { var t: TimeInterval = 0 }
        let clock = Clock()
        let cache = RasterCache(limit: 10_000, now: { clock.t })
        let decoded = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","path":"M -1 -1 L 1 -1 L 1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 8, width: 100, height: 100, scale: 1))
        for n in 0..<8 { cache.store(ras, for: "morph\(n)", cost: 60); clock.t += 0.05 }
        XCTAssertEqual(cache.bytes, 480)
        clock.t += 10
        cache.store(ras, for: "live", cost: 60)
        XCTAssertEqual(cache.bytes, 60, "idle morph frames leave under the limit")
        XCTAssertNotNil(cache.raster(for: "live"))
    }

    /// A scene that bakes once and never stores again must still drop idle
    /// rasters: the sweep timer has to run even when nothing is over the limit.
    func testIdleRastersLeaveWithoutAnotherStore() async throws {
        let cache = RasterCache(limit: 10_000, keepFor: 0.2)
        let decoded = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","path":"M -1 -1 L 1 -1 L 1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 8, width: 100, height: 100, scale: 1))
        for n in 0..<4 { cache.store(ras, for: "once\(n)", cost: 60) }
        XCTAssertEqual(cache.bytes, 240)
        for _ in 0..<40 where cache.bytes > 0 { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertEqual(cache.bytes, 0, "idle rasters leave without a later store")
    }

    /// The hard ceiling is never crossed, even when every raster was drawn
    /// just now: a morph storm cannot jetsam the box.
    func testTheRasterCacheNeverCrossesItsHardLimit() throws {
        final class Clock: @unchecked Sendable { var t: TimeInterval = 0 }
        let clock = Clock()
        let cache = RasterCache(limit: 100, hardLimit: 150, now: { clock.t })
        let decoded = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","path":"M -1 -1 L 1 -1 L 1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 8, width: 100, height: 100, scale: 1))
        for n in 0..<8 {
            cache.store(ras, for: "storm\(n)", cost: 60)
            XCTAssertLessThanOrEqual(cache.bytes, 150, "store \(n) crossed the hard limit")
            clock.t += 0.01
        }
        XCTAssertGreaterThan(cache.bytes, 0)
    }

    /// A scene that bakes its shapes once stops asking; the cache must come
    /// back under its limit without another store to prompt it.
    func testTheRasterCacheTrimsItselfOnceNothingIsDrawn() async throws {
        let cache = RasterCache(limit: 100)
        let decoded = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","path":"M -1 -1 L 1 -1 L 1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 8, width: 100, height: 100, scale: 1))
        for n in 0..<5 { cache.store(ras, for: "baked\(n)", cost: 60) }
        XCTAssertEqual(cache.bytes, 300)
        for _ in 0..<60 where cache.bytes > 100 { try await Task.sleep(for: .milliseconds(200)) }
        XCTAssertLessThanOrEqual(cache.bytes, 100)
    }

    /// A memory warning while a scene is up: what was on screen then goes too,
    /// once nothing draws it, though the cache is under its limit.
    func testAMemoryWarningComesBackForWhatWasOnScreen() async throws {
        let cache = RasterCache(limit: 1000)
        let decoded = try layers(##"{"kind":"polygon","radius":[0.3,0.3],"color":"#ffffff","path":"M -1 -1 L 1 -1 L 1 1 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = decoded[0].sprite, let d else { return XCTFail() }
        let ras = try XCTUnwrap(PathRaster.raster(d, color: "#ffffff", r: 8, width: 100, height: 100, scale: 1))
        cache.store(ras, for: "shown", cost: 60)
        cache.trim(to: 0)
        XCTAssertEqual(cache.bytes, 60, "still on screen")
        for _ in 0..<60 where cache.bytes > 0 { try await Task.sleep(for: .milliseconds(200)) }
        XCTAssertEqual(cache.bytes, 0)

        cache.store(ras, for: "shown", cost: 60)
        cache.trim(to: 0, force: true)
        XCTAssertEqual(cache.bytes, 0, "a forced trim drops what is on screen too")
    }

    func testVisibilityCountsTheDrawingNotAHexagon() throws {
        // A thin path line: tiny real area — a hexagon of the same radius would read as lots of ink.
        let line = try layers(##"{"kind":"polygon","radius":[0.4,0.4],"color":"#ffffff","path":"M -1 -0.01 L 1 -0.01 L 1 0.01 L -1 0.01 Z"}"##)
        guard case .polygon(_, _, _, _, _, _, let d) = line[0].sprite, let d else { return XCTFail() }
        let a = d.area(r: 0.4 * 1080, width: 1920, height: 1080)
        XCTAssertLessThan(a, 0.05 * pow(0.4 * 1080, 2))
    }

    // MARK: - Snapshots (opt-in)

    /// Renders the round-1…4 demo specs to PNGs for a visual check:
    /// TEST_RUNNER_PATH_SNAPSHOT_SPECS=<dir with *.json> TEST_RUNNER_PATH_SNAPSHOT_OUT=<dir>.
    func testSnapshotDemoScenes() throws {
        let env = ProcessInfo.processInfo.environment
        guard let specDir = env["PATH_SNAPSHOT_SPECS"], let outDir = env["PATH_SNAPSHOT_OUT"] else {
            throw XCTSkip("set TEST_RUNNER_PATH_SNAPSHOT_SPECS / _OUT to render demo snapshots")
        }
        let names = (env["PATH_SNAPSHOT_NAMES"] ?? "peacock-parts,moth-styled,balloons-after,anchor-after,rose-after,city-after")
            .split(separator: ",").map(String.init)
        for name in names {
            let data = try Data(contentsOf: URL(fileURLWithPath: "\(specDir)/\(name).json"))
            let spec = try JSONDecoder().decode(SpecSubset.self, from: data)
            let layers = spec.compile(seed: 7)
            for (tier, tag) in [(CapabilityTier.t3, "canvas")] {
                let view = NativeSceneView(layers: layers, background: spec.background, tier: tier, staticFrame: true, staticTime: 4)
                let r = ImageRenderer(content: view.frame(width: 960, height: 540))
                r.scale = 1
                let img = try XCTUnwrap(r.uiImage)
                try XCTUnwrap(img.pngData()).write(to: URL(fileURLWithPath: "\(outDir)/tvos-\(name)-\(tag).png"))
            }
        }
    }
}

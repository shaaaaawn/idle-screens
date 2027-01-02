import SpriteKit
import XCTest
@testable import IdleScreensTV

/// The sprite tier (pre-4K boxes) against the Canvas tier's rules.
@MainActor
final class SpriteTierParityTests: XCTestCase {

    private func present(_ json: String) throws -> CompiledSpriteScene {
        let spec = try JSONDecoder().decode(SpecSubset.self, from: Data(json.utf8))
        let view = SKView(frame: CGRect(x: 0, y: 0, width: 1920, height: 1080))
        let scene = CompiledSpriteScene(layers: spec.compile(seed: 1), background: spec.background)
        scene.size = view.frame.size
        view.presentScene(scene)
        objc_setAssociatedObject(scene, "host", view, .OBJC_ASSOCIATION_RETAIN)
        return scene
    }

    func testACentreAnchoredCaptionCentresOnItsPosition() throws {
        // `default`'s era caption: anchor centre, align centre.
        let scene = try present(##"{"layers":[{"count":1,"position":{"x":0.5,"y":0.5},"motion":{"type":"static"},"sprite":{"kind":"textBlock","text":"1999 · digital rain","maxWidth":1.2,"fontSize":0.026,"lineHeight":1.2,"align":"center","anchor":"center","color":"#ffffff"}}]}"##)
        let node = try XCTUnwrap(scene.children.compactMap { $0 as? SKSpriteNode }.first { $0.zPosition == 0 })
        XCTAssertEqual(node.anchorPoint.x, 0.5, accuracy: 0.01, "centred ink on a centred box")
        XCTAssertEqual(node.anchorPoint.y, 0.5, accuracy: 0.01)
    }

    func testAnUnanchoredTextBlockStaysTopLeft() throws {
        let scene = try present(##"{"layers":[{"count":1,"position":{"x":0.1,"y":0.1},"motion":{"type":"static"},"sprite":{"kind":"textBlock","text":"title","maxWidth":0.8,"fontSize":0.03,"color":"#ffffff"}}]}"##)
        let node = try XCTUnwrap(scene.children.compactMap { $0 as? SKSpriteNode }.first { $0.zPosition == 0 })
        XCTAssertEqual(node.anchorPoint, CGPoint(x: 0, y: 1))
    }

    func testSharedPathTexturesKeepEachEntityRadius() throws {
        // Both radii snap to the same 1/8-octave step, so they share one
        // raster. Each node still has to take its own r / rKey.
        let scene = try present(##"{"layers":[{"count":1,"position":{"x":0.3,"y":0.5},"motion":{"type":"static"},"sprite":{"kind":"polygon","radius":[0.100,0.100],"color":"#ffffff","span":"box","path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z"}},{"count":1,"position":{"x":0.7,"y":0.5},"motion":{"type":"static"},"sprite":{"kind":"polygon","radius":[0.104,0.104],"color":"#ffffff","span":"box","path":"M -1 -1 L 1 -1 L 1 1 L -1 1 Z"}}]}"##)
        let nodes = scene.children.compactMap { $0 as? SKSpriteNode }.filter { $0.zPosition >= 0 }
        XCTAssertEqual(nodes.count, 2)
        guard nodes.count == 2 else { return }
        let widths = nodes.map(\.size.width).sorted()
        XCTAssertGreaterThan(widths[1], widths[0] + 1, "the larger radius draws larger")
        XCTAssertEqual(widths[1] / widths[0], 0.104 / 0.100, accuracy: 0.02)
    }

    func testATypingRevealDropsTexturesItIsNoLongerShowing() throws {
        let text = String(repeating: "reveal ", count: 30)
        let scene = try present("""
        {"layers":[{"count":1,"position":{"x":0.1,"y":0.1},"motion":{"type":"static"},"sprite":{"kind":"textBlock","text":"\(text)","maxWidth":0.8,"fontSize":0.03,"color":"#ffffff","reveal":{"mode":"typewriter","speed":80}}}]}
        """)
        // Each step shows a longer prefix and bakes a new canvas. Unused
        // canvases must leave once the cache grows, or a long reveal keeps
        // every state it has shown.
        for step in 0..<400 {
            scene.update(TimeInterval(step) * 0.02)
        }
        XCTAssertLessThanOrEqual(scene.cachedTextureCount, 129, "unused reveal states leave")
        XCTAssertGreaterThan(scene.cachedTextureCount, 0)
        XCTAssertLessThanOrEqual(scene.cachedTextureBytes, 48 << 20, "tvOS texture budget")
    }

    func testAFieldGroundIsItsKeyBandNotBlack() throws {
        let scene = try present(##"{"background":{"type":"field","bands":["#030010","#0a0326","#3a0b5c","#3a0b5c","#14062e"]},"layers":[{"count":1,"sprite":{"kind":"circle","radius":[0.01,0.01],"color":"#fff"},"motion":{"type":"static"}}]}"##)
        let ground = try XCTUnwrap(scene.children.compactMap { $0 as? SKSpriteNode }.first { $0.zPosition == -1 })
        let image = try XCTUnwrap(ground.texture?.cgImage())
        var px = [UInt8](repeating: 0, count: 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        XCTAssertGreaterThan(Int(px[0]) + Int(px[2]), 60, "the middle band (#3a0b5c), not black")
    }

    /// A multiply layer shades what is under its shape, by its alpha, and
    /// leaves the box around the shape alone.
    func testAMultiplyLayerShadesOnlyItsShape() throws {
        for (alpha, middle) in [(1.0, (128.0, 64.0)), (0.5, (191.0, 96.0))] {
            let scene = try present("""
            {"background":{"type":"solid","color":"#ff8080"},"layers":[{"count":1,"position":{"x":0.5,"y":0.5},"alpha":[\(alpha),\(alpha)],"blend":"multiply","motion":{"type":"static"},"sprite":{"kind":"polygon","radius":[0.3,0.3],"color":"#8080ff","span":"box","path":"M 0 -1 L 1 0 L 0 1 L -1 0 Z"}}]}
            """)
            scene.update(0)
            let frame = try XCTUnwrap(scene.view?.texture(from: scene)?.cgImage())
            let inside = try pixel(frame, x: 0.5, y: 0.5)
            XCTAssertEqual(inside.red, middle.0, accuracy: 12, "alpha \(alpha)")
            XCTAssertEqual(inside.green, middle.1, accuracy: 12, "alpha \(alpha)")
            // The diamond's box spans 0.33...0.67 by 0.2...0.8.
            let corner = try pixel(frame, x: 0.36, y: 0.25)
            XCTAssertEqual(corner.red, 255, accuracy: 12, "the box stays the ground's colour")
            XCTAssertEqual(corner.green, 128, accuracy: 12, "the box stays the ground's colour")
        }
    }

    private func pixel(_ image: CGImage, x: Double, y: Double) throws -> (red: Double, green: Double) {
        let spot = CGRect(x: Int(Double(image.width) * x), y: Int(Double(image.height) * y), width: 1, height: 1)
        let crop = try XCTUnwrap(image.cropping(to: spot))
        var px = [UInt8](repeating: 0, count: 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(crop, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return (Double(px[0]), Double(px[1]))
    }
}

import XCTest
@testable import IdleScreensTV

/// A sequence morph on the TV is the web's: `lerpSpec` (steer.ts) frame for
/// frame — paint fields present on one end glide from identity, a group's
/// paint too, SVG paths with matching commands morph point by point — and
/// `structuralSignature` agrees on which segments are twins. Goldens from the
/// TypeScript (see the README's parity section).
final class MorphTests: XCTestCase {

    private struct Pair: Decodable {
        struct Frame: Decodable { let k: Double; let spec: JSONValue }
        let a: JSONValue, b: JSONValue
        let twins: Bool
        let frames: [Frame]
    }

    private func pairs() throws -> [Pair] {
        let url = try XCTUnwrap(Bundle(for: MorphTests.self).url(forResource: "morph-golden", withExtension: "json"))
        return try JSONDecoder().decode([Pair].self, from: Data(contentsOf: url))
    }

    /// Structural equality with numbers compared by value.
    private func assertClose(_ x: JSONValue, _ y: JSONValue, _ path: String = "$") {
        switch (x, y) {
        case (.object(let a), .object(let b)):
            XCTAssertEqual(Set(a.keys), Set(b.keys), "keys at \(path)")
            for (k, v) in b { if let u = a[k] { assertClose(u, v, "\(path).\(k)") } }
        case (.array(let a), .array(let b)):
            XCTAssertEqual(a.count, b.count, "length at \(path)")
            for (i, (u, v)) in zip(a, b).enumerated() { assertClose(u, v, "\(path)[\(i)]") }
        default:
            if let a = x.number, let b = y.number, x.isNumber, y.isNumber {
                XCTAssertEqual(a, b, accuracy: 1e-9, path)
            } else {
                XCTAssertEqual(x, y, path)
            }
        }
    }

    func testLerpSpecMatchesTheWebFrameForFrame() throws {
        for (i, pair) in try pairs().enumerated() {
            for f in pair.frames {
                assertClose(SpecTimeline.lerpSpec(pair.a, pair.b, f.k), f.spec, "pair \(i) k \(f.k)")
            }
        }
    }

    /// A polygon may go without a `color` when nothing paints it. Morphing a
    /// drawing with an inheriting part into one whose parts paint themselves
    /// (and back), k = 0 keeps the outgoing colour, as steer.ts does. Frames
    /// from the TypeScript `lerpSpec` (schema 3.19).
    func testAColourlessPolygonMorphsAsTheWebDoes() throws {
        let golden = ##"[{"a":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"color":"#40a060","parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#c8501e"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z"}]},"motion":{"type":"static"}}]},"b":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#203040"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z","color":"#f4e8c8"}]},"motion":{"type":"static"}}]},"twins":true,"frames":[{"k":0,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#c8501e"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z"}],"color":"#40a060"},"motion":{"type":"static"}}]}},{"k":0.001,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#c8501e"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z","color":"#f4e8c8"}]},"motion":{"type":"static"}}]}},{"k":0.5,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#74402f"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z","color":"#f4e8c8"}]},"motion":{"type":"static"}}]}},{"k":1,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#203040"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z","color":"#f4e8c8"}]},"motion":{"type":"static"}}]}}]},{"a":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#203040"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z","color":"#f4e8c8"}]},"motion":{"type":"static"}}]},"b":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"color":"#40a060","parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#c8501e"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z"}]},"motion":{"type":"static"}}]},"twins":true,"frames":[{"k":0,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#203040"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z","color":"#f4e8c8"}]},"motion":{"type":"static"}}]}},{"k":0.001,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"color":"#40a060","parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#203040"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z"}]},"motion":{"type":"static"}}]}},{"k":0.5,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"color":"#40a060","parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#74402f"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z"}]},"motion":{"type":"static"}}]}},{"k":1,"spec":{"schemaVersion":1,"id":"c","label":"c","background":{"type":"solid","color":"#101820"},"layers":[{"count":3,"sprite":{"kind":"polygon","radius":[0.2,0.2],"color":"#40a060","parts":[{"path":"M -0.9 -0.9 H 0.9 V 0.9 H -0.9 Z","color":"#c8501e"},{"path":"M -0.3 -0.3 H 0.3 V 0.3 H -0.3 Z"}]},"motion":{"type":"static"}}]}}]}]"##
        for (i, pair) in try JSONDecoder().decode([Pair].self, from: Data(golden.utf8)).enumerated() {
            for f in pair.frames {
                assertClose(SpecTimeline.lerpSpec(pair.a, pair.b, f.k), f.spec, "pair \(i) k \(f.k)")
            }
        }
    }

    func testStructuralTwinsAgreeWithTheWeb() throws {
        for (i, pair) in try pairs().enumerated() {
            XCTAssertEqual(SequenceSubset.structuralSignature(pair.a) == SequenceSubset.structuralSignature(pair.b),
                           pair.twins, "pair \(i)")
        }
    }

    func testTextCrossfadePaintsTheOutgoingWordsUnderTheIncoming() throws {
        let p = try pairs()[0]
        let lerped = SpecTimeline.lerpSpec(p.a, p.b, 0.25)
        var layers = try XCTUnwrap(TVAppState.compileJSON(lerped, seed: 3, budget: SpecSubset.Budget.fullscreen))
        MorphText.applyCrossfade(&layers, from: p.a, to: p.b, lerped: lerped, k: 0.25, dip: false)
        XCTAssertNil(layers[0].textCrossfade, "circles have no words")
        let xf = try XCTUnwrap(layers[1].textCrossfade)
        guard case .textBlock(let text, _, _, _, _, _, _) = xf.outgoing else { return XCTFail("not a textBlock") }
        XCTAssertEqual(text, "hello there")
        XCTAssertEqual(xf.aOut, 0.75, accuracy: 1e-12)
        XCTAssertEqual(xf.aIn, 0.25, accuracy: 1e-12)
        // dip: out over the first half, in over the second.
        XCTAssertEqual(MorphText.alphas(k: 0.25, dip: true).0, 0.5, accuracy: 1e-12)
        XCTAssertEqual(MorphText.alphas(k: 0.25, dip: true).1, 0, accuracy: 1e-12)
        XCTAssertEqual(MorphText.alphas(k: 0.75, dip: true).1, 0.5, accuracy: 1e-12)
    }
}

import SwiftUI
import XCTest
@testable import IdleScreensTV

/// The player, composed and rendered in every state it can be in. These do
/// not judge pixels — they prove that each branch of the view builds and
/// draws without trapping, which is what a state nobody walked to on a real
/// remote would otherwise do in front of a viewer.
@MainActor
final class PlayerViewSmokeTests: XCTestCase {

    private func makeApp() -> TVAppState {
        let base = URL(string: "https://player-stub.test")!
        let transport = StubTransport(routes: [
            "/c/tide/history": ##"{"events":[{"id":9,"at":9000,"kind":"publish","actor":"spin","sceneId":3},{"id":7,"at":7000,"kind":"publish","actor":"curator","sceneId":2,"detail":{"label":"Tidal Drift"}}],"hasMore":false}"##,
            "/c/tide/scene/2": ##"{"id":2,"label":"Tidal Drift","seed":5,"spec":{"seed":5,"layers":[{"count":7,"sprite":{"kind":"circle","radius":[0.02,0.04],"color":"#fff"},"motion":{"type":"static"}}]}}"##,
        ])
        return TVAppState(gallery: GalleryClient(baseURL: base, transport: transport),
                          mcp: MCPClient(baseURL: base, transport: transport),
                          ws: ChannelWSClient(),
                          pair: PairClient(baseURL: base, transport: transport),
                          baseURL: base)
    }

    private func json(_ text: String) -> JSONValue {
        try! JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    private func render(_ app: TVAppState, file: StaticString = #filePath, line: UInt = #line) {
        let renderer = ImageRenderer(content: ScreenSaverView().environment(app)
            .frame(width: 960, height: 540))
        renderer.scale = 1
        XCTAssertNotNil(renderer.cgImage, "player produced no frame", file: file, line: line)
    }

    private let bright = ##"{"seed":1,"layers":[{"count":40,"sprite":{"kind":"circle","radius":[0.03,0.06],"color":"#ffffff"},"motion":{"type":"drift","speed":[0.01,0.02]}}]}"##

    func testLoadingBeforeAnySceneArrives() {
        let app = makeApp()
        app.selectChannel("tide")
        render(app)
    }

    func testASchemaSceneOnEveryTier() {
        // tierOverride persists. Left behind in the simulator it silently
        // pins every later launch to the last tier tried — put it back.
        let key = TVAppState.tierOverrideKey
        let saved = UserDefaults.standard.string(forKey: key)
        defer {
            if let saved { UserDefaults.standard.set(saved, forKey: key) }
            else { UserDefaults.standard.removeObject(forKey: key) }
        }
        for tier in [CapabilityTier.t3, .t2, .t1, .t0] {
            let app = makeApp()
            app.tierOverride = tier
            app.selectChannel("tide")
            app.handle(.scene(spec: json(bright), seed: 1))
            app.handle(.overlay(text: "hello from a phone", ttl: 60_000))
            render(app)
        }
    }

    func testSleepingClassicAndInvisibleScenes() {
        let app = makeApp()
        app.selectChannel("tide")
        app.handle(.sleep())
        render(app)
        app.handle(.wake())
        for id in ["warp", "rainstorm", "metaquarium", "flying-toasters"] {
            app.handle(.scene(spec: json("{\"id\":\"\(id)\"}"), seed: 2))
            render(app)
        }
        app.reportThumbFailure()
        render(app)
        // Dark-on-dark, sub-pixel: the designed "not broadcasting" state.
        app.handle(.scene(spec: json(##"{"seed":1,"layers":[{"units":"px","count":3,"sprite":{"kind":"circle","radius":[0.2,0.3],"color":"#010101"},"motion":{"type":"static"}}]}"##), seed: 1))
        render(app)
    }

    /// What keeps the TV awake: a scene, never a loading, sleeping or
    /// not-found screen.
    func testOnlyASceneOnScreenCountsAsPlaying() {
        let app = makeApp()
        XCTAssertFalse(app.isPlaying)
        app.selectChannel("tide")
        XCTAssertFalse(app.isPlaying, "still loading")
        app.handle(.scene(spec: json(bright), seed: 1))
        XCTAssertTrue(app.isPlaying)
        app.channelMissing = true
        XCTAssertFalse(app.isPlaying)
        app.channelMissing = false
        app.handle(.sleep())
        XCTAssertFalse(app.isPlaying)
        app.handle(.wake())
        XCTAssertTrue(app.isPlaying)
        app.exitChannel()
        XCTAssertFalse(app.isPlaying)
    }

    func testABeddedSequenceOnBothGPUTiers() {
        let key = TVAppState.tierOverrideKey
        let saved = UserDefaults.standard.string(forKey: key)
        defer {
            if let saved { UserDefaults.standard.set(saved, forKey: key) }
            else { UserDefaults.standard.removeObject(forKey: key) }
        }
        for tier in [CapabilityTier.t3, .t2] {
            let app = makeApp()
            app.tierOverride = tier
            app.selectChannel("tide")
            app.handle(.scene(spec: json(BedTests.bedded), seed: 7))
            XCTAssertTrue(app.hasBed)
            render(app)
        }
    }

    func testThePastWithARelayedScene() async {
        let app = makeApp()
        app.selectChannel("tide")
        app.handle(.scene(spec: json(bright), seed: 1))
        app.stepTimeline(older: true)
        for _ in 0..<200 where app.timeline == .live { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(app.timeline, .past(0))
        render(app)
        app.returnToLive()
        render(app)
    }

    // MARK: - The Scenes row's pictures

    private func recorded(_ text: String) throws -> RecordedScene {
        try JSONDecoder().decode(RecordedScene.self, from: Data(text.utf8))
    }

    /// The centre pixel of a still, 0…255 RGB.
    private func centre(_ image: UIImage) throws -> [UInt8] {
        let cg = try XCTUnwrap(image.cgImage)
        var px = [UInt8](repeating: 0, count: 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: -cg.width / 2, y: -cg.height / 2, width: cg.width, height: cg.height))
        return px
    }

    /// A red disc that fades in over the first second of a 10 s loop.
    private let opensEmpty = ##"{"seed":1,"background":{"type":"solid","color":"#101010"},"layers":[{"key":"d","count":1,"position":{"x":0.5,"y":0.5},"opacity":0,"sprite":{"kind":"circle","radius":[0.3,0.3],"color":"#ff0000"},"motion":{"type":"static"}}],"timeline":{"duration":10000,"keys":[{"t":1000,"path":"layers.0.opacity","value":1,"dur":1000}]}}"##

    func testAPastSceneIsItsOwnPicturePastAnEmptyOpening() async throws {
        let scene = try recorded(##"{"id":2,"label":"Disc","seed":1,"spec":\##(opensEmpty)}"##)
        let pose = await PastSceneStills.pose(of: scene)
        XCTAssertEqual(pose?.parts.map(\.moment.ms), [5000], "the middle of the loop, not its empty first frame")
        let still = try XCTUnwrap(PastSceneStills.draw(scene, pose: pose, channelId: "tide", scale: 1))
        XCTAssertEqual(still.size, PastSceneStill.size)
        let px = try centre(still)
        XCTAssertGreaterThan(px[0], 200)
        XCTAssertLessThan(px[1], 60)
    }

    func testAPastSequenceIsItsLongestSegmentPosed() async throws {
        let scene = try recorded(##"{"id":2,"seed":1,"spec":{"format":"idle-sequence","segments":[{"key":"a","duration":1000,"scene":{"layers":[]}},{"key":"b","duration":8000,"scene":\##(opensEmpty)}]}}"##)
        let pose = await PastSceneStills.pose(of: scene)
        XCTAssertEqual(pose?.parts.map(\.moment.ms), [4000], "never later than the middle of the segment")
        let still = try XCTUnwrap(PastSceneStills.draw(scene, pose: pose, channelId: "tide", scale: 1))
        XCTAssertGreaterThan(try centre(still)[0], 200)
    }

    /// The bed keeps its own seed, units and clock under the segment.
    func testAPastSequenceOverABedKeepsEachScenesSettings() async throws {
        let scene = try recorded(##"{"id":2,"seed":7,"spec":{"format":"idle-sequence","seed":100,"bed":{"units":"px","background":{"type":"solid","color":"#0000ff"},"layers":[]},"segments":[{"key":"a","duration":1000,"scene":{"layers":[]}},{"key":"b","duration":8000,"scene":{"background":{"type":"solid","color":"#00ff00"},"layers":[{"count":1,"position":{"x":0.5,"y":0.5},"sprite":{"kind":"circle","radius":[0.1,0.1],"color":"#ff0000"},"motion":{"type":"static"}}]}}]}}"##)
        let made = await PastSceneStills.pose(of: scene)
        let pose = try XCTUnwrap(made)
        XCTAssertEqual(pose.parts.map(\.moment.seed), [124, 101])
        XCTAssertEqual(pose.parts.map(\.moment.ms), [1000, 0], "the bed is on the sequence's clock")
        XCTAssertEqual(pose.parts.first?.moment.spec.units, .px)
        let still = try XCTUnwrap(PastSceneStills.draw(scene, pose: pose, channelId: "tide", scale: 1))
        XCTAssertGreaterThan(try centre(still)[0], 200, "the segment's disc")
        let corner = try XCTUnwrap(still.cgImage?.cropping(to: CGRect(x: 0, y: 0, width: 4, height: 4)))
        let px = try centre(UIImage(cgImage: corner))
        XCTAssertGreaterThan(px[2], 200, "the bed's ground, not the segment's")
        XCTAssertLessThan(px[1], 60)
    }

    func testDarkMarksOverABedAreAPicture() async throws {
        let scene = try recorded(##"{"id":2,"spec":{"format":"idle-sequence","bed":{"background":{"type":"solid","color":"#505050"},"layers":[]},"segments":[{"key":"a","duration":8000,"scene":{"layers":[{"count":1,"position":{"x":0.5,"y":0.5},"sprite":{"kind":"circle","radius":[0.2,0.2],"color":"#000000"},"motion":{"type":"static"}}]}}]}}"##)
        let pose = await PastSceneStills.pose(of: scene)
        XCTAssertNotNil(PastSceneStills.draw(scene, pose: pose, channelId: "tide", scale: 1))
    }

    /// A multiply layer shades what is under its shape, and nothing else:
    /// its bounding box around a diamond stays the ground's colour.
    func testAMultiplyLayerShadesTheCardInsteadOfCoveringIt() async throws {
        let scene = try recorded(##"{"id":2,"spec":{"background":{"type":"solid","color":"#ff8080"},"layers":[{"count":1,"position":{"x":0.5,"y":0.5},"blend":"multiply","sprite":{"kind":"polygon","radius":[0.3,0.3],"color":"#8080ff","parts":[{"path":"M 0 -1 L 1 0 L 0 1 L -1 0 Z"}]},"motion":{"type":"static"}}]}}"##)
        let pose = await PastSceneStills.pose(of: scene)
        let still = try XCTUnwrap(PastSceneStills.draw(scene, pose: pose, channelId: "tide", scale: 1))
        let middle = try centre(still)
        XCTAssertEqual(Double(middle[0]), 128, accuracy: 12)
        XCTAssertEqual(Double(middle[1]), 64, accuracy: 12)
        // 400 x 225: the diamond's box spans 132...268 by 45...180.
        let inBox = try XCTUnwrap(still.cgImage?.cropping(to: CGRect(x: 140, y: 52, width: 4, height: 4)))
        let ground = try centre(UIImage(cgImage: inBox))
        XCTAssertEqual(Double(ground[0]), 255, accuracy: 12)
        XCTAssertEqual(Double(ground[1]), 128, accuracy: 12)
    }

    func testAPastSceneThisTVCannotDrawHasNoPicture() async throws {
        let unknown = try recorded(##"{"id":3,"spec":{"id":"flying-toasters"}}"##)
        let pose = await PastSceneStills.pose(of: unknown)
        XCTAssertNil(pose)
        XCTAssertNil(PastSceneStills.draw(unknown, pose: pose, channelId: "tide", scale: 1))
        let warp = try recorded(##"{"id":1,"spec":{"id":"warp"}}"##)
        XCTAssertNotNil(PastSceneStills.draw(warp, pose: nil, channelId: "tide", scale: 1))
    }

    func testTheRowLoadsAStillFromTheServersSceneAndNoneForAMissingOne() async {
        let app = makeApp()
        let drawn = await PastSceneStills.still(channelId: "tide", sceneId: 2, gallery: app.gallery, scale: 1)
        guard case .picture = drawn else { return XCTFail("no picture: \(drawn)") }
        let missing = await PastSceneStills.still(channelId: "tide", sceneId: 99, gallery: app.gallery, scale: 1)
        guard case .unreachable = missing else { return XCTFail("answered: \(missing)") }
    }
}

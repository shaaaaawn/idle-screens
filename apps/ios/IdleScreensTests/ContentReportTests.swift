import XCTest
@testable import IdleScreens

/// App Review guideline 1.2 surfaces: posters for the curated tanks, the
/// Report request, and Hide.
@MainActor
final class ContentReportTests: XCTestCase {

    // MARK: Classic posters

    /// A prod row verbatim (2026-10-26): the resolved spec is the bare saver
    /// ref, and the tank's look lives only in the scene's track. Reading
    /// `rawSpec.params` (the old path) found nothing, so every tank was
    /// the default reef — and the grid never asked for a tank at all.
    private let pyramidsRow = #"""
    {"id": "pyramids", "label": "Pyramids", "tags": ["metaquarium", "pyramids", "light-show", "showcase", "aquarium"], "resolvedSpec": {"id": "metaquarium"}, "scene": {"spec": {"id": "metaquarium"}, "seed": 21, "track": {"deltas": [{"t": 0, "path": "environment", "value": "abyss", "ease": "step"}, {"t": 0, "path": "pyramids", "value": 1, "ease": "step"}, {"t": 0, "path": "pyramidMix", "value": "giza:2,frame,step,mayan,obsidian:3,crystal:2,gold:0.5", "ease": "step"}, {"t": 0, "path": "fishMix", "value": "7,23,42,88,130,201", "ease": "step"}, {"t": 0, "path": "fishGlow", "value": 0.8, "ease": "step"}, {"t": 0, "path": "floorKind", "value": "flat", "ease": "step"}, {"t": 0, "path": "autoRotate", "value": 1.5, "ease": "step"}, {"t": 0, "path": "fogFar", "value": 1000, "ease": "step"}, {"t": 0, "path": "cameraElevation", "value": 24, "ease": "step"}]}, "schemaAt": "3.12.1"}, "protected": true, "saver": "metaquarium"}
    """#

    func testMetaquariumRowCarriesItsSaverAndLook() throws {
        let channel = try JSONDecoder().decode(PublicChannel.self, from: Data(pyramidsRow.utf8))
        XCTAssertNil(channel.spec)
        XCTAssertEqual(channel.classicSaverId, "metaquarium")
        XCTAssertEqual(channel.classicParams["environment"], "abyss")
        XCTAssertEqual(channel.classicParams["fishMix"], "7,23,42,88,130,201")
        XCTAssertEqual(channel.classicParams["pyramids"], "1")
        XCTAssertEqual(channel.classicParams["fishGlow"], "0.8")
    }

    func testSchemaChannelsSkipTheTrackRead() throws {
        let json = #"{"id":"aurora","resolvedSpec":{"schemaVersion":1,"id":"aurora","layers":[]},"scene":{"track":{"deltas":[{"t":0,"path":"environment","value":"reef"}]}}}"#
        let channel = try JSONDecoder().decode(PublicChannel.self, from: Data(json.utf8))
        XCTAssertNil(channel.classicSaverId)
        XCTAssertEqual(channel.classicParams, [:])
    }

    // MARK: Report

    private func client(_ transport: MockTransport) -> GalleryClient {
        GalleryClient(baseURL: URL(string: "https://example.com")!, transport: transport)
    }

    /// The private route, and nothing in the body but the id, the reason and
    /// the app: the server refuses unknown reasons, and a label is
    /// agent-written text that has no business in a report.
    func testReportGoesToThePrivateRoute() async throws {
        let transport = MockTransport()
        transport.handler = { _ in (Data(#"{"ok":true,"id":"R12","count":3}"#.utf8), 200) }
        try await client(transport).reportChannel(channelId: "fishtank", reason: .sexual)

        XCTAssertEqual(transport.requests.count, 1)
        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(request.url?.absoluteString, "https://example.com/api/report")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: String]
        XCTAssertEqual(body, ["channelId": "fishtank", "reason": "sexual", "surface": "ios"])
    }

    /// The server's list (`REPORT_REASONS` in idle-server's content-report.ts):
    /// a reason it doesn't know is refused, and the report lost.
    func testReasonsAreTheServers() {
        XCTAssertEqual(ContentReport.Reason.allCases.map(\.rawValue),
                       ["sexual", "violent", "hateful", "harassment", "infringement", "misleading", "other"])
    }

    func testRefusedReportThrowsWithoutTheServersWords() async {
        for (status, body) in [(429, #"{"error":"Rate limit: too many writes","code":"rate_limited"}"#),
                               (404, #"{"error":"No such channel"}"#),
                               (503, "<html>upstream</html>"),
                               (200, #"{"ok":false}"#)] {
            let transport = MockTransport()
            transport.handler = { _ in (Data(body.utf8), status) }
            do {
                try await client(transport).reportChannel(channelId: "fishtank", reason: .other)
                XCTFail("a refused report must not read as sent (\(status))")
            } catch {
                XCTAssertFalse(error.mcpDisplayText.contains("Rate limit:"), error.mcpDisplayText)
                XCTAssertFalse(error.mcpDisplayText.contains("No such"), error.mcpDisplayText)
                XCTAssertFalse(error.mcpDisplayText.contains("html"), error.mcpDisplayText)
            }
        }
    }

    // MARK: Hide

    func testHiddenChannelsFilterAndPersist() {
        final class Box: @unchecked Sendable { var saved: [String]? }
        let box = Box()
        let storage = HiddenChannels.Storage(load: { box.saved }, save: { box.saved = $0 })
        let hidden = HiddenChannels(storage: storage)
        let wall = ["a", "b", "c"].map { PublicChannel(channelId: $0, label: nil, tags: nil, viewers: nil) }

        hidden.hide("b")
        hidden.hide("b")
        XCTAssertEqual(hidden.visible(wall).map(\.id), ["a", "c"])
        XCTAssertEqual(box.saved, ["b"])

        let relaunched = HiddenChannels(storage: storage)
        XCTAssertTrue(relaunched.isHidden("b"))
        relaunched.unhide("b")
        XCTAssertEqual(relaunched.visible(wall).map(\.id), ["a", "b", "c"])
        XCTAssertEqual(box.saved, [])
    }

    /// Hiding the page on screen lands on the next one, else the one before,
    /// else nowhere (the shelf closes).
    func testFeedMovesOnFromAHiddenPage() {
        let order = ["a", "b", "c", "d"]
        XCTAssertEqual(FeedOrder.successor(of: "b", in: order, among: ["a", "c", "d"]), "c")
        XCTAssertEqual(FeedOrder.successor(of: "d", in: order, among: ["a", "b", "c"]), "c")
        XCTAssertEqual(FeedOrder.successor(of: "b", in: order, among: ["a", "d"]), "d")
        XCTAssertNil(FeedOrder.successor(of: "a", in: ["a"], among: []))
    }
}

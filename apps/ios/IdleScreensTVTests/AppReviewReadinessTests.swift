import XCTest
@testable import IdleScreensTV

/// Settings only offers looks that draw the scene: Light (streamed stills
/// the TV can't decode for schema scenes) and Minimal (a text map) read as a
/// broken player to anyone who picks them.
@MainActor final class AppReviewReadinessTests: XCTestCase {
    func testQualityOffersOnlyRealRenderers() {
        XCTAssertEqual(SettingsView.pickableTiers, [.t3, .t2])
    }

    /// The TV mints a device id and sends it to the server, so the privacy
    /// manifest it ships has to say so.
    func testThePrivacyManifestDeclaresTheDeviceId() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let manifest = try XCTUnwrap(PropertyListSerialization.propertyList(
            from: Data(contentsOf: url), format: nil) as? [String: Any])
        let collected = try XCTUnwrap(manifest["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
        let deviceId = try XCTUnwrap(collected.first {
            $0["NSPrivacyCollectedDataType"] as? String == "NSPrivacyCollectedDataTypeDeviceID"
        })
        XCTAssertEqual(deviceId["NSPrivacyCollectedDataTypeLinked"] as? Bool, false)
        XCTAssertEqual(deviceId["NSPrivacyCollectedDataTypeTracking"] as? Bool, false)
        XCTAssertEqual(manifest["NSPrivacyTracking"] as? Bool, false)
    }

    func testReportsSayTheyCameFromTheTV() {
        XCTAssertEqual(ContentReport.surface, "tvos")
    }
}

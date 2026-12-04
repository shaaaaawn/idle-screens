import XCTest
@testable import IdleScreensTV

/// Settings only offers looks that draw the scene: Light (streamed stills
/// the TV can't decode for schema scenes) and Minimal (a text map) read as a
/// broken player to anyone who picks them.
@MainActor final class AppReviewReadinessTests: XCTestCase {
    func testQualityOffersOnlyRealRenderers() {
        XCTAssertEqual(SettingsView.pickableTiers, [.t3, .t2])
    }
}

import XCTest

@testable import IdleScreens

final class SecurityHardeningTests: XCTestCase {
  func testManifestPathRejectsTraversalAndAbsolutePaths() {
    XCTAssertTrue(BundleManager.isSafeManifestPath("index.html"))
    XCTAssertTrue(BundleManager.isSafeManifestPath("assets/app.js"))
    XCTAssertFalse(BundleManager.isSafeManifestPath(""))
    XCTAssertFalse(BundleManager.isSafeManifestPath("/etc/passwd"))
    XCTAssertFalse(BundleManager.isSafeManifestPath("../escape.js"))
    XCTAssertFalse(BundleManager.isSafeManifestPath("assets/../../escape.js"))
    XCTAssertFalse(BundleManager.isSafeManifestPath("assets/./app.js"))
    XCTAssertFalse(BundleManager.isSafeManifestPath("assets\\app.js"))
    XCTAssertFalse(BundleManager.isSafeManifestPath("assets//app.js"))
  }

  func testPairLinkChannelIdValidation() {
    XCTAssertTrue(PairLink.isValidChannelId("ballet_1"))
    XCTAssertTrue(PairLink.isValidChannelId("lobby-2"))
    XCTAssertFalse(PairLink.isValidChannelId(""))
    XCTAssertFalse(PairLink.isValidChannelId("-flag"))
    XCTAssertFalse(PairLink.isValidChannelId("../admin"))
    XCTAssertFalse(PairLink.isValidChannelId("https://evil.example/x"))
    XCTAssertFalse(PairLink.isValidChannelId(String(repeating: "a", count: 65)))
  }

  func testNavigationPolicyAllowlist() {
    let webRoot = URL(fileURLWithPath: "/tmp/idle-web-root", isDirectory: true)
    let server = URL(string: "https://idlescreens.com")!

    XCTAssertTrue(
      SaverController.isNavigationAllowed(
        URL(fileURLWithPath: "/tmp/idle-web-root/index.html"), webRoot: webRoot, serverBase: server))
    XCTAssertFalse(
      SaverController.isNavigationAllowed(
        URL(fileURLWithPath: "/tmp/idle-web-root/../secret.txt"), webRoot: webRoot,
        serverBase: server))
    XCTAssertFalse(
      SaverController.isNavigationAllowed(
        URL(fileURLWithPath: "/etc/passwd"), webRoot: webRoot, serverBase: server))

    XCTAssertTrue(
      SaverController.isNavigationAllowed(
        URL(string: "https://idlescreens.com/channel/lobby")!, webRoot: webRoot, serverBase: server))
    XCTAssertFalse(
      SaverController.isNavigationAllowed(
        URL(string: "https://evil.example/channel/lobby")!, webRoot: webRoot, serverBase: server))
    XCTAssertFalse(
      SaverController.isNavigationAllowed(
        URL(string: "javascript:alert(1)")!, webRoot: webRoot, serverBase: server))
    XCTAssertTrue(
      SaverController.isNavigationAllowed(
        URL(string: "about:blank")!, webRoot: webRoot, serverBase: server))
  }
}

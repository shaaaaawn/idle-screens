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

  func testPairLinkSocketRefusesInvalidChannelIds() {
    XCTAssertEqual(PairLink.socketChannel(for: "ballet_1"), "ballet_1")
    XCTAssertEqual(PairLink.socketChannel(for: nil), "default")
    XCTAssertEqual(PairLink.socketChannel(for: ""), "default")
    XCTAssertEqual(PairLink.socketChannel(for: "../admin"), "default")
    XCTAssertEqual(PairLink.socketChannel(for: "-flag"), "default")
    XCTAssertEqual(PairLink.socketChannel(for: "lobby/ws?x="), "default")
  }

  func testUpdateURLPolicy() {
    let allowed = [
      "https://idlescreens.com/mac/", "HTTPS://cdn.example/x", "http://localhost:8787/mac/",
      "http://localhost/mac/", "http://LOCALHOST:5177/", "http://127.0.0.1:8787/",
    ]
    for raw in allowed {
      XCTAssertTrue(BundleManager.isAllowedUpdateURL(URL(string: raw)!), raw)
    }
    let refused = [
      "http://idlescreens.com/mac/", "http://localhost:80@evil.example/",
      "https://user@idlescreens.com/mac/", "https://user:pw@idlescreens.com/mac/",
      "http://localhost.evil.example/", "ftp://idlescreens.com/", "file:///etc/",
    ]
    for raw in refused {
      XCTAssertFalse(BundleManager.isAllowedUpdateURL(URL(string: raw)!), raw)
    }
  }

  func testUpdateRedirectsAreRecheckedAgainstThePolicy() {
    let guardian = UpdateRedirectGuard()
    let source = URL(string: "https://idlescreens.com/mac/manifest.json")!
    let response = HTTPURLResponse(
      url: source, statusCode: 302, httpVersion: "HTTP/1.1", headerFields: nil)!

    func follow(_ destination: String) -> URLRequest? {
      let task = URLSession.shared.dataTask(with: source)  // never resumed
      var followed: URLRequest?
      guardian.urlSession(
        URLSession.shared, task: task, willPerformHTTPRedirection: response,
        newRequest: URLRequest(url: URL(string: destination)!)
      ) { followed = $0 }
      return followed
    }

    XCTAssertNotNil(follow("https://cdn.idlescreens.com/mac/manifest.json"))
    XCTAssertNil(follow("http://idlescreens.com/mac/manifest.json"))
    XCTAssertNil(follow("http://localhost:80@evil.example/manifest.json"))
    XCTAssertNil(follow("file:///etc/passwd"))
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

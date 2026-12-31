import SwiftUI
import XCTest
@testable import IdleScreens

/// The terms are raised by one flag and can be shown from several places: the
/// root, and every sheet or screen that posts. Exactly one of them may answer.
/// When the root answered too, it closed the sheets above it to make room, so
/// on a new device "Create" shut the terms and the New channel form with them.
///
/// These put real sheets on a real window: the bug is in what SwiftUI presents,
/// which no check on `AppState` alone can see.
@MainActor
final class TermsGateTests: XCTestCase {
    private var termsBefore: Any?
    private var window: UIWindow?

    override func setUp() async throws {
        termsBefore = UserDefaults.standard.object(forKey: AppState.termsAcceptedKey)
    }

    override func tearDown() async throws {
        window?.rootViewController?.dismiss(animated: false)
        window?.isHidden = true
        window = nil
        UserDefaults.standard.set(termsBefore, forKey: AppState.termsAcceptedKey)
    }

    /// Agents, then Your channels, then New channel: the path to Create.
    func testTermsStayUpOverTheNewChannelSheet() async throws {
        let app = makeApp()
        let sheets = Sheets()
        try show(app, sheets)
        sheets.list = true
        try await waitForDepth(1)
        sheets.form = true
        try await waitForDepth(2)

        XCTAssertThrowsError(try app.requireTerms())
        try await waitForDepth(3)
        // It used to close by itself after about half a second.
        try await Task.sleep(for: .seconds(2))
        XCTAssertEqual(depth, 3, "the terms, or a sheet under them, closed by themselves")
        XCTAssertTrue(app.termsPromptShown)
        XCTAssertTrue(sheets.list && sheets.form, "the form behind the terms was closed")
    }

    /// Nothing else open: the root shows them, also after a sheet that could
    /// have shown them has come and gone.
    func testTheRootShowsTheTermsWhenNoSheetIsOpen() async throws {
        let app = makeApp()
        let sheets = Sheets()
        try show(app, sheets)
        sheets.list = true
        try await waitForDepth(1)
        sheets.form = true
        try await waitForDepth(2)
        sheets.form = false
        try await waitForDepth(1)
        sheets.list = false
        try await waitForDepth(0)

        XCTAssertThrowsError(try app.requireTerms())
        try await waitForDepth(1)
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(depth, 1)
    }

    // MARK: Helpers

    @Observable final class Sheets {
        var list = false
        var form = false
    }

    private struct Harness: View {
        @Bindable var sheets: Sheets
        var body: some View {
            // The tabs matter: only with them does the root try to present
            // over the open sheets, and close them, as it does in the app.
            TabView {
                Color.black.sheet(isPresented: $sheets.list) {
                    Color.black.sheet(isPresented: $sheets.form) {
                        Color.black.termsGate()
                    }
                }
            }
        }
    }

    private func makeApp() -> AppState {
        let transport = MockTransport()
        transport.handler = { _ in (Data(), 500) }
        let base = URL(string: "https://example.com")!
        let app = AppState(
            mcp: MCPClient(baseURL: base, transport: transport),
            gallery: GalleryClient(baseURL: base, transport: transport),
            store: CredentialStore(userDefaults: UserDefaults(suiteName: "TermsGateTests")!))
        app.termsAccepted = false
        return app
    }

    private func show(_ app: AppState, _ sheets: Sheets) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: Harness(sheets: sheets).termsGate().environment(app))
        window.makeKeyAndVisible()
        self.window = window
    }

    /// How many sheets are stacked on the window.
    private var depth: Int {
        var count = 0
        var top = window?.rootViewController?.presentedViewController
        while let sheet = top, !sheet.isBeingDismissed {
            count += 1
            top = sheet.presentedViewController
        }
        return count
    }

    private func waitForDepth(_ wanted: Int, file: StaticString = #filePath, line: UInt = #line) async throws {
        for _ in 0..<100 where depth != wanted { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(depth, wanted, "sheets on screen", file: file, line: line)
        // Let the presentation finish: SwiftUI drops one begun mid-transition.
        try await Task.sleep(for: .milliseconds(700))
    }
}

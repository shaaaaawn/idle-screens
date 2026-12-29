import XCTest

/// The remote paths that broke on the Channels and Settings tabs, driven with
/// the real Siri Remote (XCUIRemote). They read the live gallery, so run them
/// on demand against a simulator with a network connection:
///
///   xcodebuild test -scheme IdleScreensTVUITests -destination '…Apple TV…' \
///     -only-testing:IdleScreensTVUITests/TVNavigationTests
final class TVNavigationTests: XCTestCase {
    private func focusedLabel(_ app: XCUIApplication) -> String? {
        // firstMatch, not element(matching:): a focused cell and its button can
        // both report hasFocus, and resolving an ambiguous query fails the test.
        // Buttons first: asking about every element on the wall takes seconds.
        let focused = { NSPredicate(format: "hasFocus == true") }
        let button = app.buttons.matching(focused()).firstMatch
        if button.exists { return button.label }
        let cell = app.cells.matching(focused()).firstMatch
        guard cell.exists else { return nil }
        return cell.label.isEmpty ? cell.staticTexts.firstMatch.label : cell.label
    }

    /// The focused label once it differs from `last`. Between cards nothing
    /// reports focus, so one look at a fixed delay misses rows.
    private func nextFocusedLabel(_ app: XCUIApplication, after last: String?) -> String? {
        let deadline = Date().addingTimeInterval(4)
        repeat {
            if let label = focusedLabel(app), label != last { return label }
            usleep(150_000)
        } while Date() < deadline
        return nil
    }

    /// Launch on the Channels wall and wait for the gallery to take focus.
    /// `-tv.resume_on_launch NO` lands in UserDefaults' argument domain, so a
    /// saved "Start where I left off" can't reopen the last channel instead.
    private func launchOnWall() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-tv.resume_on_launch", "NO"]
        app.launch()
        // The tab bar can hold focus before the gallery arrives; wait until
        // focus is on the wall itself (the hero) rather than a fixed sleep.
        // Polled on the test's own thread, not via an NSPredicate block, which
        // XCTWaiter may evaluate off the main actor that XCUIElement lives on.
        func onWall() -> Bool {
            // Made per call: NSPredicate is not Sendable, and Swift 6.3
            // refuses to hand the same one to two queries.
            let hasFocus = { NSPredicate(format: "hasFocus == true") }
            return app.buttons.matching(hasFocus()).firstMatch.exists
                && !app.tabBars.buttons.matching(hasFocus()).firstMatch.exists
        }
        let deadline = Date().addingTimeInterval(30)
        while !onWall(), Date() < deadline { usleep(500_000) }
        XCTAssertTrue(onWall(), "focus never reached the wall — gallery didn't load")
        sleep(1)                                   // let the hero settle
        return app
    }

    /// Down walks the whole wall. Each shelf was its own lazy grid, so the
    /// first shelf below the fold had built no cards and focus stopped on the
    /// last row of Featured — three presses in, every press after it ignored.
    func testDownKeepsScrollingPastTheFirstShelf() {
        let app = launchOnWall()
        var seen = [focusedLabel(app)].compactMap { $0 }
        for _ in 0..<10 {
            XCUIRemote.shared.press(.down)
            if let label = nextFocusedLabel(app, after: seen.last) { seen.append(label) }
        }
        XCTAssertGreaterThanOrEqual(seen.count, 8, "focus stopped moving down the wall: \(seen)")
    }

    /// Settings → Pair iPhone → Back returns to Settings. The pairing screen
    /// had nothing to focus, so focus fell to the tab bar and Back left the
    /// app.
    /// Coming back to Channels from another tab leaves focus on the tab bar;
    /// the launch's own jump to the hero must not fire again from there.
    func testComingBackToChannelsLeavesFocusOnTheTabBar() {
        let app = launchOnWall()
        let remote = XCUIRemote.shared
        for button in [XCUIRemote.Button.up, .right, .left] {
            remote.press(button)
            sleep(2)
        }
        XCTAssertEqual(focusedLabel(app), "Channels")
    }

    func testBackFromPairingReturnsToSettings() {
        let app = launchOnWall()
        let remote = XCUIRemote.shared
        remote.press(.up); usleep(900_000)          // tab bar
        remote.press(.right); usleep(700_000)       // Search
        remote.press(.right); usleep(700_000)       // Settings
        remote.press(.down); usleep(1_200_000)      // into the form
        XCTAssertEqual(focusedLabel(app), "Pair iPhone")
        remote.press(.select); sleep(3)
        XCTAssertFalse(app.buttons["Pair iPhone"].exists, "the pairing screen opened")
        remote.press(.menu); sleep(2)
        XCTAssertEqual(app.state, .runningForeground, "Back left the app")
        XCTAssertEqual(focusedLabel(app), "Pair iPhone", "Back did not return to Settings")
    }
}

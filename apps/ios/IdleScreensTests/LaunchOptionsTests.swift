import XCTest
@testable import IdleScreens

/// Debug launch options stay in one file, whose `#if DEBUG` keeps them out of
/// a shipped build. CI builds Debug only, so what can be held here is that
/// nothing reads the arguments or environment around that file.
final class LaunchOptionsTests: XCTestCase {
    func testValueIsTheWordAfterTheFlag() {
        let args = ["app", "-channel", "lobby", "-tab", "-report", "-past"]
        XCTAssertEqual(LaunchOptions.value("-channel", in: args), "lobby")
        XCTAssertNil(LaunchOptions.value("-past", in: args), "a flag at the end has no value")
        XCTAssertNil(LaunchOptions.value("-tab", in: args), "the next word is a flag, not a value")
        XCTAssertNil(LaunchOptions.value("-q", in: args))
    }

    func testOnlyLaunchOptionsReadsTheArgumentsAndEnvironment() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        var scanned = 0
        var offenders: [String] = []
        for folder in ["IdleScreens", "IdleScreensTV", "IdleScreensTVTopShelf", "IdleScreensWidgets"] {
            let files = FileManager.default.enumerator(at: root.appendingPathComponent(folder),
                                                       includingPropertiesForKeys: nil)
            while let file = files?.nextObject() as? URL {
                guard file.pathExtension == "swift", file.lastPathComponent != "LaunchOptions.swift" else { continue }
                scanned += 1
                let source = try String(contentsOf: file, encoding: .utf8)
                // Any use of ProcessInfo but these device readings, so an
                // alias (`let info = ProcessInfo.processInfo`) is caught too.
                let other = #"ProcessInfo\b(?!\.processInfo\.(physicalMemory|thermalState|isLowPowerModeEnabled)\b|\.thermalState|\.ThermalState)|CommandLine\."#
                if source.range(of: other, options: .regularExpression) != nil {
                    offenders.append(file.lastPathComponent)
                }
            }
        }
        XCTAssertGreaterThan(scanned, 50, "the sources were not found, so nothing was checked")
        XCTAssertEqual(offenders, [], "read launch options through LaunchOptions")
    }
}

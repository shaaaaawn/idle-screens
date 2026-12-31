import Darwin
import Foundation
#if os(iOS)
import MetricKit
#endif

/// Captures crash/hang diagnostics so a device-only failure isn't invisible.
///
/// On iOS, MetricKit hands over the *previous* run's diagnostics shortly after
/// launch (crashes, hangs, CPU-exception kills). tvOS has no MetricKit, so the
/// TV instead records an unclean exit (the process died without a clean
/// background — crash or jetsam) and any uncaught NSException, with the same
/// channel and memory breadcrumbs.
///
/// Inspect with:
/// `xcrun simctl launch <device> com.hermosalabs.idlescreens -print-diagnostics`
@MainActor
final class CrashReporter: NSObject {
    static let shared = CrashReporter()

    private let breadcrumbKey = "diagnostics.lastRenderedChannel"
    private let loadKey = "diagnostics.renderLoadAtExit"
    private let memoryKey = "diagnostics.residentBytesAtExit"
    private let cacheKey = "diagnostics.rasterCacheBytesAtExit"
    private let runStateKey = "diagnostics.runState"

    private var fileURL: URL {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        return dir.appendingPathComponent("diagnostics.json")
    }

    func start() {
        #if os(iOS)
        MXMetricManager.shared.add(self)
        #endif
        #if os(tvOS)
        // Jetsam is SIGKILL: no handler runs. If the last run never marked
        // itself backgrounded, it died in the foreground.
        if UserDefaults.standard.string(forKey: runStateKey) == "running" {
            record(type: "unclean-exit",
                   reason: "previous run ended without a clean shutdown (crash or jetsam)",
                   frames: [])
        }
        NSSetUncaughtExceptionHandler { exception in
            CrashReporter.recordFromHandler(
                type: "exception",
                reason: "\(exception.name.rawValue): \(exception.reason ?? "")",
                frames: exception.callStackSymbols)
        }
        markRunning()
        #endif
    }

    /// Foreground playback: a kill now is a crash, not a suspend.
    func markRunning() {
        UserDefaults.standard.set("running", forKey: runStateKey)
        noteMemory()
    }

    /// The viewer left the app. A later suspend-kill is not a crash.
    func markBackgrounded() {
        UserDefaults.standard.set("background", forKey: runStateKey)
        noteMemory()
    }

    /// Breadcrumb: what's rendering right now. A crash report is far more
    /// actionable when it names the scene and how heavy it was.
    func noteRendering(channelId: String?, entityCount: Int? = nil) {
        UserDefaults.standard.set(channelId, forKey: breadcrumbKey)
        if let entityCount {
            UserDefaults.standard.set(entityCount, forKey: loadKey)
        }
        noteMemory()
    }

    /// Last-seen footprint, so a jetsam kill still names how heavy the
    /// process was.
    func noteMemory() {
        UserDefaults.standard.set(Self.residentBytes(), forKey: memoryKey)
        UserDefaults.standard.set(PathRaster.residentBytes, forKey: cacheKey)
    }

    /// Mach resident size of this process, or 0 if the kernel won't say.
    static func residentBytes() -> Int {
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
            }
        }
        return kr == KERN_SUCCESS ? Int(info.resident_size) : 0
    }

    func storedReports() -> [[String: Any]] {
        guard let data = try? Data(contentsOf: fileURL),
              let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
        else { return [] }
        return list
    }

    func printReports() {
        let reports = storedReports()
        guard !reports.isEmpty else {
            print("diagnostics: none captured yet")
            return
        }
        for report in reports {
            print("—", report["type"] ?? "?", "|", report["reason"] ?? "",
                  "| channel:", report["channel"] ?? "unknown",
                  "| entities:", report["entitiesAtExit"] ?? 0,
                  "| rss:", report["residentBytesAtExit"] ?? 0,
                  "| rasters:", report["rasterCacheBytesAtExit"] ?? 0)
            (report["frames"] as? [String])?.prefix(6).forEach { print("   ", $0) }
        }
    }

    /// Exception handlers cannot hop to the main actor. Writes the same file
    /// `record` does, from whatever thread the runtime is dying on.
    nonisolated static func recordFromHandler(type: String, reason: String, frames: [String]) {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let url = dir.appendingPathComponent("diagnostics.json")
        let defaults = UserDefaults.standard
        let report: [String: Any] = [
            "type": type,
            "reason": reason,
            "at": ISO8601DateFormatter().string(from: Date()),
            "channel": defaults.string(forKey: "diagnostics.lastRenderedChannel") ?? "unknown",
            "entitiesAtExit": defaults.integer(forKey: "diagnostics.renderLoadAtExit"),
            "residentBytesAtExit": defaults.integer(forKey: "diagnostics.residentBytesAtExit"),
            "rasterCacheBytesAtExit": defaults.integer(forKey: "diagnostics.rasterCacheBytesAtExit"),
            "frames": frames,
        ]
        var all: [[String: Any]] = []
        if let data = try? Data(contentsOf: url),
           let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
            all = list
        }
        all.insert(report, at: 0)
        all = Array(all.prefix(20))
        if let data = try? JSONSerialization.data(withJSONObject: all, options: .prettyPrinted) {
            try? data.write(to: url, options: .atomic)
        }
    }

    fileprivate func record(type: String, reason: String, frames: [String]) {
        let report: [String: Any] = [
            "type": type,
            "reason": reason,
            "at": ISO8601DateFormatter().string(from: Date()),
            "channel": UserDefaults.standard.string(forKey: breadcrumbKey) ?? "unknown",
            "entitiesAtExit": UserDefaults.standard.integer(forKey: loadKey),
            "residentBytesAtExit": UserDefaults.standard.integer(forKey: memoryKey),
            "rasterCacheBytesAtExit": UserDefaults.standard.integer(forKey: cacheKey),
            "frames": frames,
        ]
        var all = storedReports()
        all.insert(report, at: 0)
        all = Array(all.prefix(20))
        if let data = try? JSONSerialization.data(withJSONObject: all, options: .prettyPrinted) {
            try? data.write(to: fileURL, options: .atomic)
        }
        NSLog("[idle-screens] diagnostic captured: %@ — %@ (channel %@)",
              type, reason, report["channel"] as? String ?? "unknown")
    }
}

#if os(iOS)
/// Plain, Sendable summary lifted out of MetricKit's non-Sendable payloads
/// before hopping to the main actor.
private struct CapturedDiagnostic: Sendable {
    let type: String
    let reason: String
    let frames: [String]
}

extension CrashReporter: MXMetricManagerSubscriber {
    nonisolated func didReceive(_ payloads: [MXMetricPayload]) {
        // Aggregate performance metrics aren't needed for crash triage.
    }

    nonisolated func didReceive(_ payloads: [MXDiagnosticPayload]) {
        func frames(_ tree: MXCallStackTree?) -> [String] {
            guard let data = tree?.jsonRepresentation(),
                  let text = String(data: data, encoding: .utf8) else { return [] }
            return text.components(separatedBy: "\"binaryName\"")
                .dropFirst()
                .prefix(8)
                .map { String($0.prefix(80)) }
        }

        var captured: [CapturedDiagnostic] = []
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                captured.append(CapturedDiagnostic(
                    type: "crash",
                    reason: crash.terminationReason ?? "signal \(crash.signal?.stringValue ?? "?")",
                    frames: frames(crash.callStackTree)))
            }
            for hang in payload.hangDiagnostics ?? [] {
                captured.append(CapturedDiagnostic(
                    type: "hang",
                    reason: "\(hang.hangDuration.value)\(hang.hangDuration.unit.symbol)",
                    frames: frames(hang.callStackTree)))
            }
            for kill in payload.cpuExceptionDiagnostics ?? [] {
                captured.append(CapturedDiagnostic(
                    type: "cpu-exception",
                    reason: "\(kill.totalCPUTime.value)\(kill.totalCPUTime.unit.symbol)",
                    frames: frames(kill.callStackTree)))
            }
        }

        let snapshot = captured
        Task { @MainActor in
            for item in snapshot {
                CrashReporter.shared.record(
                    type: item.type, reason: item.reason, frames: item.frames)
            }
        }
    }
}
#endif

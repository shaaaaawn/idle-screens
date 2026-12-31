import Foundation
import UIKit
#if os(iOS)
import MetricKit
#else
import Darwin
#endif

/// Captures crash/hang diagnostics so a device-only failure isn't invisible.
///
/// On iOS, MetricKit hands over the *previous* run's diagnostics shortly after
/// launch (crashes, hangs, CPU-exception kills). MetricKit is unavailable on
/// tvOS, so the TV app records uncaught exceptions and fatal signals as they
/// happen, and treats a launch that finds the previous run still marked
/// "running" as an unclean exit — the shape a jetsam kill takes, since SIGKILL
/// cannot be caught.
///
/// We persist a compact summary — type, termination reason, top frames — plus
/// a breadcrumb naming the channel that was on screen, so a repeat crash can
/// be tied to a specific scene instead of guessed at.
///
/// Inspect with:
/// `xcrun simctl launch <device> com.hermosalabs.idlescreens -print-diagnostics`
/// Shared by the iOS and tvOS apps. Nothing is uploaded: the Apple apps ship
/// no analytics SDK, and there is no project key to send one.
@MainActor
final class CrashReporter: NSObject {
    static let shared = CrashReporter()

    private let breadcrumbKey = "diagnostics.lastRenderedChannel"
    private let loadKey = "diagnostics.renderLoadAtExit"
    private let runningKey = "diagnostics.runInProgress"
    private let memoryKey = "diagnostics.residentBytesAtExit"
    private let cacheKey = "diagnostics.rasterCacheBytesAtExit"
    /// Last breadcrumb written. Morphs re-report the same channel every
    /// frame; comparing here avoids a UserDefaults read on that path.
    private var notedChannel: String?
    private var notedCount: Int?
    private var notedOnce = false

    private var fileURL: URL {
        Self.diagnosticsDirectory().appendingPathComponent("diagnostics.json")
    }

    /// Application Support survives a relaunch. Caches can be purged while
    /// the app is not running, which would drop the only crash report.
    nonisolated static func diagnosticsDirectory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("IdleScreensDiagnostics", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    func start() {
        #if os(iOS)
        MXMetricManager.shared.add(self)
        #else
        let ingestedCrash = ingestPendingTVReports()
        installTVHandlers()
        // A signal/exception report already names the death. An unclean-exit
        // on top of that would count the same crash twice.
        if !ingestedCrash, UserDefaults.standard.bool(forKey: runningKey) {
            record(type: "unclean-exit",
                   reason: "previous run ended without a clean shutdown (jetsam, crash, or force-quit)",
                   frames: [])
        }
        markRunInProgress()
        // The last run's reading is in its report now. Take this run's own,
        // or a crash before any scene plays would carry the old one.
        noteMemory()
        // tvOS rarely delivers willTerminate. Backgrounding is the normal
        // exit: mark the run clean there, and running again on foreground,
        // so a later jetsam while suspended is not logged as a crash.
        for name in [UIApplication.willTerminateNotification,
                     UIApplication.didEnterBackgroundNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.markCleanExit() }
            }
        }
        NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.markRunInProgress() }
        }
        #endif
    }

    /// Breadcrumb: what's rendering right now. A crash report is far more
    /// actionable when it names the scene and how heavy it was.
    func noteRendering(channelId: String?, entityCount: Int? = nil) {
        // Leaving a channel clears the selection while a sequence or morph
        // tick can still assign the scene. Keep the last channel so a crash
        // just after exit still names what was on screen.
        let channel = channelId ?? notedChannel
        // Keyframes and morphs reassign the scene up to 60 times a second,
        // usually with the same channel and count. Skip the writes when
        // nothing changed so diagnostics stay off the main-thread hot path.
        if notedOnce, notedChannel == channel, notedCount == entityCount { return }
        notedOnce = true
        notedChannel = channel
        notedCount = entityCount
        if let channel, UserDefaults.standard.string(forKey: breadcrumbKey) != channel {
            UserDefaults.standard.set(channel, forKey: breadcrumbKey)
        }
        if let entityCount, UserDefaults.standard.integer(forKey: loadKey) != entityCount {
            UserDefaults.standard.set(entityCount, forKey: loadKey)
        }
    }

    /// Last-seen footprint, so a jetsam kill still names how heavy the
    /// process was. Called every few seconds, never per frame.
    func noteMemory() {
        UserDefaults.standard.set(Self.residentBytes(), forKey: memoryKey)
        UserDefaults.standard.set(PathRaster.cacheBytes, forKey: cacheKey)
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

    @discardableResult
    fileprivate func record(type: String, reason: String, frames: [String]) -> Bool {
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
        guard let data = try? JSONSerialization.data(withJSONObject: all, options: .prettyPrinted) else { return false }
        do {
            try data.write(to: fileURL, options: .atomic)
        } catch {
            return false
        }
        NSLog("[idle-screens] diagnostic captured: %@ — %@ (channel %@)",
              type, reason, report["channel"] as? String ?? "unknown")
        return true
    }

    #if !os(iOS)
    private func markCleanExit() {
        UserDefaults.standard.set(false, forKey: runningKey)
    }

    private func markRunInProgress() {
        UserDefaults.standard.set(true, forKey: runningKey)
    }

    /// Signal handlers cannot allocate or hop actors. They write a sidecar
    /// file; the next launch turns that into a normal report.
    @discardableResult
    private func ingestPendingTVReports() -> Bool {
        let pending = Self.pendingTVURL
        guard let data = try? Data(contentsOf: pending),
              let text = String(data: data, encoding: .utf8), !text.isEmpty
        else { return false }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let type = lines.first ?? "crash"
        let reason = lines.dropFirst().first ?? "unknown"
        let frames = Array(lines.dropFirst(2).prefix(8))
        // Keep the sidecar until the report is on disk. A failed write must
        // not also suppress the unclean-exit fallback.
        guard record(type: type, reason: reason, frames: frames) else { return false }
        try? FileManager.default.removeItem(at: pending)
        return true
    }

    private func installTVHandlers() {
        CrashReporter.preparePendingPath()
        CrashReporter.prepareSignalHeaders()
        NSSetUncaughtExceptionHandler { exception in
            CrashReporter.writePendingTVReport(
                type: "exception",
                reason: "\(exception.name.rawValue): \(exception.reason ?? "")",
                frames: exception.callStackSymbols)
        }
        for sig in [SIGABRT, SIGILL, SIGSEGV, SIGFPE, SIGBUS, SIGTRAP] {
            signal(sig, tvCrashSignalHandler)
        }
    }

    nonisolated fileprivate static var pendingTVURL: URL {
        diagnosticsDirectory().appendingPathComponent("diagnostics.pending")
    }

    nonisolated fileprivate static func preparePendingPath() {
        if tvCrashPendingPath != nil { return }
        tvCrashPendingPath = strdup(pendingTVURL.path)
        tvCrashStack = UnsafeMutablePointer<UnsafeMutableRawPointer?>.allocate(capacity: 32)
        tvCrashStack?.initialize(repeating: nil, count: 32)
    }

    nonisolated fileprivate static func prepareSignalHeaders() {
        if tvCrashHeaderBySignal != nil { return }
        let table = UnsafeMutablePointer<UnsafePointer<CChar>?>.allocate(capacity: 32)
        table.initialize(repeating: nil, count: 32)
        for sig in [SIGABRT, SIGILL, SIGSEGV, SIGFPE, SIGBUS, SIGTRAP] where sig >= 0 && sig < 32 {
            table[Int(sig)] = UnsafePointer(strdup("signal\nsignal \(sig)\n"))
        }
        tvCrashHeaderBySignal = table
    }

    /// Exception reports win: the runtime aborts after the handler returns,
    /// and that SIGABRT must not overwrite the name, reason and stack.
    nonisolated fileprivate static func writePendingTVReport(type: String, reason: String, frames: [String]) {
        if tvCrashPendingWritten != 0 { return }
        tvCrashPendingWritten = 1
        let body = ([type, reason] + frames.prefix(8)).joined(separator: "\n")
        try? body.data(using: .utf8)?.write(to: pendingTVURL, options: .atomic)
    }
    #endif
}

#if !os(iOS)
/// Raw pointers and a signal flag prepared at launch. The handler must not
/// touch Swift Array or Dictionary storage: those can allocate or lock.
nonisolated(unsafe) private var tvCrashPendingPath: UnsafeMutablePointer<CChar>?
nonisolated(unsafe) private var tvCrashPendingWritten: sig_atomic_t = 0
nonisolated(unsafe) private var tvCrashHeaderBySignal: UnsafeMutablePointer<UnsafePointer<CChar>?>?
nonisolated(unsafe) private var tvCrashStack: UnsafeMutablePointer<UnsafeMutableRawPointer?>?

@_silgen_name("backtrace")
private func tvBacktrace(_ buffer: UnsafeMutablePointer<UnsafeMutableRawPointer?>, _ size: Int32) -> Int32

@_silgen_name("backtrace_symbols_fd")
private func tvBacktraceSymbolsFd(_ buffer: UnsafeMutablePointer<UnsafeMutableRawPointer?>, _ size: Int32, _ fd: Int32)

private func tvCrashSignalHandler(_ received: Int32) {
    if tvCrashPendingWritten == 0 {
        tvCrashPendingWritten = 1
        if let path = tvCrashPendingPath {
            let fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
            if fd >= 0 {
                if received >= 0, received < 32, let header = tvCrashHeaderBySignal?[Int(received)] {
                    _ = write(fd, header, strlen(header))
                }
                if let stack = tvCrashStack {
                    let n = tvBacktrace(stack, 32)
                    tvBacktraceSymbolsFd(stack, n, fd)
                }
                close(fd)
            }
        }
    }
    signal(received, SIG_DFL)
    raise(received)
}
#endif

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

import Foundation

/// The debug launch arguments and environment (`-channel lobby`, `-settings`,
/// `IDLE_SCREENS_BASE_URL`…), for simulators, tests and store shots. A Release
/// build has none: every read answers as if nothing was passed, so a shipped
/// app has one way in and always talks to idlescreens.com.
///
/// The only file that may read `ProcessInfo`'s arguments or environment;
/// `LaunchOptionsTests` holds the rest of the apps to that.
enum LaunchOptions {
    static var arguments: [String] {
        #if DEBUG
        ProcessInfo.processInfo.arguments
        #else
        []
        #endif
    }

    static func has(_ flag: String) -> Bool { arguments.contains(flag) }

    /// The word after `flag`, or nil when the flag or its value is
    /// missing (the next word is another flag).
    static func value(_ flag: String) -> String? { value(flag, in: arguments) }

    static func value(_ flag: String, in arguments: [String]) -> String? {
        guard let i = arguments.firstIndex(of: flag), arguments.indices.contains(i + 1),
              !arguments[i + 1].hasPrefix("-") else { return nil }
        return arguments[i + 1]
    }

    /// The server the app talks to. Debug builds can point at a local one.
    static var baseURL: String {
        #if DEBUG
        if let override = ProcessInfo.processInfo.environment["IDLE_SCREENS_BASE_URL"] { return override }
        #endif
        return "https://idlescreens.com"
    }
}

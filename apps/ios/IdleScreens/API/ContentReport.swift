import Foundation
import Observation

// MARK: - Reporting a channel

/// A viewer flagging a channel's content (App Review guideline 1.2: channels
/// are agent-authored, so the app must let a person report one and get it
/// out of their sight).
///
/// The report goes to the server's private route, `POST /api/report`, which
/// only its operators read. It carries the channel's id, a reason from a fixed
/// list and which app sent it: never the channel's name, never typed words.
enum ContentReport {
    enum Reason: String, CaseIterable, Identifiable, Sendable {
        case sexual
        case violent
        case hateful
        case harassment
        case infringement
        case misleading
        case other

        var id: String { rawValue }

        /// What the viewer picks from.
        var title: String {
            switch self {
            case .sexual: "Sexual or nude content"
            case .violent: "Violent or graphic"
            case .hateful: "Hateful or abusive"
            case .harassment: "Targets a real person"
            case .infringement: "Uses someone else's work or brand"
            case .misleading: "Spam or misleading"
            case .other: "Something else"
            }
        }
    }

    /// The body of `POST /api/report`.
    struct Request: Codable, Equatable {
        let channelId: String
        let reason: String
        /// `ios` or `tvos`.
        let surface: String
    }

    #if os(tvOS)
    static let surface = "tvos"
    #else
    static let surface = "ios"
    #endif
}

extension GalleryClient {
    /// File a viewer's report on a channel. Throws on any refusal, so the UI
    /// never thanks someone for a report that was not recorded.
    func reportChannel(channelId: String, reason: ContentReport.Reason) async throws {
        var request = URLRequest(url: baseURL.appendingPathComponent("api/report"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(ContentReport.Request(
            channelId: channelId, reason: reason.rawValue, surface: ContentReport.surface))
        let (data, http) = try await transport.data(for: request)
        guard (200...299).contains(http.statusCode) else {
            throw GalleryError.httpError(status: http.statusCode, body: String(data: data, encoding: .utf8) ?? "")
        }
        guard (try? JSONDecoder().decode(ReportReceipt.self, from: data))?.ok == true else {
            throw GalleryError.invalidResponse
        }
    }

    private struct ReportReceipt: Decodable { let ok: Bool? }
}

// MARK: - Hiding a channel

/// Channels this viewer never wants to see again, kept on this device.
///
/// Hiding is the immediate half of a report: the server's review takes a
/// person, the viewer's relief should not. Like follows, it is not a server
/// feature — nobody learns what you hid.
@MainActor @Observable
final class HiddenChannels {
    private(set) var ids: Set<String>

    /// Where the list is kept. Injected so tests don't touch UserDefaults.
    struct Storage {
        var load: () -> [String]?
        var save: ([String]) -> Void
    }

    @ObservationIgnored private let storage: Storage

    init(storage: Storage = .userDefaults) {
        self.storage = storage
        ids = Set(storage.load() ?? [])
    }

    func isHidden(_ channelId: String) -> Bool { ids.contains(channelId) }

    func hide(_ channelId: String) {
        guard ids.insert(channelId).inserted else { return }
        storage.save(ids.sorted())
    }

    func unhide(_ channelId: String) {
        guard ids.remove(channelId) != nil else { return }
        storage.save(ids.sorted())
    }

    /// The channels this viewer has not hidden, order kept.
    func visible(_ channels: [PublicChannel]) -> [PublicChannel] {
        ids.isEmpty ? channels : channels.filter { !ids.contains($0.id) }
    }
}

extension HiddenChannels.Storage {
    private static let key = "hiddenChannels.v1"

    static var userDefaults: HiddenChannels.Storage {
        HiddenChannels.Storage(
            load: { UserDefaults.standard.stringArray(forKey: key) },
            save: { UserDefaults.standard.set($0, forKey: key) }
        )
    }

    /// The same storage, also copying the list to `mirror`: on every change,
    /// and on load, which catches up a list saved before the copy existed.
    func mirrored(to mirror: @escaping ([String]) -> Void) -> HiddenChannels.Storage {
        HiddenChannels.Storage(
            load: {
                let ids = load()
                mirror(ids ?? [])
                return ids
            },
            save: { ids in
                save(ids)
                mirror(ids)
            }
        )
    }

    /// For tests and previews.
    static var inMemory: HiddenChannels.Storage {
        let box = Locked<[String]>([])
        return HiddenChannels.Storage(load: { box.withLock { $0 } },
                                      save: { ids in box.withLock { $0 = ids } })
    }
}

import AppIntents
import Foundation

/// Voice on the Siri Remote. tvOS hands third-party apps two system
/// requests: "play X in <app>" (PlayVideoIntent) and "search <app> for X"
/// (ShowInAppSearchResultsIntent). Whether Siri routes a channel name to
/// these can only be confirmed on a real Apple TV — Siri does not run in
/// the simulator.
///
/// No intent text may name an Apple product (ITMS-90626; see
/// AppIntentsMetadataTests on the iPhone target).
@available(tvOS 17.2, *)
struct PlayChannelIntent: PlayVideoIntent {
    static let title: LocalizedStringResource = "Play a Channel"
    static let description = IntentDescription("Opens an idle screens channel full screen.")
    static let supportedCategories: [VideoCategory] = [.tv, .freeform]

    @Parameter(title: "Channel")
    var term: String

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        await TVIntentRouter.shared.play(term)
        return .result()
    }
}

@available(tvOS 17.2, *)
struct SearchChannelsIntent: ShowInAppSearchResultsIntent {
    static let title: LocalizedStringResource = "Search Channels"
    static let description = IntentDescription("Searches idle screens channels by name, style or tag.")
    static let searchScopes: [StringSearchScope] = [.general]

    @Parameter(title: "Search")
    var criteria: StringSearchCriteria

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        TVIntentRouter.shared.search(criteria.term)
        return .result()
    }
}

/// Hands a voice request to the running app. The app registers its state at
/// launch; a request that arrives before then waits for it.
@MainActor
final class TVIntentRouter {
    static let shared = TVIntentRouter()
    private weak var app: TVAppState?
    private var pending: (() -> Void)?
    /// A voice request has come in this launch, so launch routing ("Start
    /// where I left off") must not cover it.
    private(set) var handledRequest = false

    func attach(_ app: TVAppState) {
        self.app = app
        let run = pending
        pending = nil
        run?()
    }

    /// The best channel for what was said, else Search with the words in it.
    func play(_ term: String) async {
        handledRequest = true
        guard let app else { pending = { Task { await self.play(term) } }; return }
        if app.channels.isEmpty { await app.loadGallery() }
        if let id = Self.bestChannel(for: term, in: app.channels, categories: app.categories) {
            app.selectChannel(id)
        } else {
            app.requestSearch(term)
        }
    }

    func search(_ term: String) {
        handledRequest = true
        guard let app else { pending = { self.search(term) }; return }
        app.requestSearch(term)
    }

    /// An exact id or name wins; otherwise the top search hit.
    nonisolated static func bestChannel(for term: String, in channels: [PublicChannel],
                                        categories: [ChannelCategory]) -> String? {
        let wanted = term.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !wanted.isEmpty else { return nil }
        let squashed = wanted.replacingOccurrences(of: " ", with: "-")
        if let exact = channels.first(where: {
            $0.id.lowercased() == wanted || $0.id.lowercased() == squashed
                || $0.displayLabel.lowercased() == wanted
        }) { return exact.id }
        return ChannelSearch.results(query: term, channels: channels, categories: categories).first?.id
    }
}

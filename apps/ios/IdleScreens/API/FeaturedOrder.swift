import Foundation

/// The order within Featured, for the home screens and the Top Shelf alike.
/// On its own, with no channel type in it, because the Top Shelf extension
/// compiles this file without the app's models.
enum FeaturedOrder {
    /// Channels with a `featuredRank` first, lowest rank leading; everything
    /// else (and a tie) stays in the order it came in. With no rank anywhere
    /// the list comes back unchanged.
    static func ranked<Channel>(_ channels: [Channel], rank: (Channel) -> Int?) -> [Channel] {
        let ranks = channels.map(rank)
        return channels.indices.sorted { a, b in
            switch (ranks[a], ranks[b]) {
            case let (ra?, rb?): ra != rb ? ra < rb : a < b
            case (.some, nil): true
            case (nil, .some): false
            case (nil, nil): a < b
            }
        }.map { channels[$0] }
    }
}

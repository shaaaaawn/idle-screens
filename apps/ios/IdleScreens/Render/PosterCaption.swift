import SwiftUI

/// The words on a channel's poster, set on the picture the way the website
/// sets them: the channel small, the scene large, then what comes next.
///
/// Draws its own dark, so it goes straight over the artwork as an overlay.
struct PosterCaption: View {
    enum Size {
        /// A card two to a row on a phone.
        case card
        /// The tall tiles at the top of Channels, with room for a credit.
        case feature
        /// An Apple TV card.
        case tv
    }

    let channel: PublicChannel
    var size: Size = .card

    var body: some View {
        let title = channel.posterTitle
        VStack(spacing: size == .tv ? 6 : 3) {
            if let kicker = channel.posterKicker {
                Text(kicker)
                    .font(kickerFont)
                    .lineLimit(1)
            }
            Text(title)
                .font(titleFont(long: title.count > 26))
                .tracking(-0.4)
                .lineLimit(size == .tv ? 2 : 3)
                .minimumScaleFactor(0.75)
            if size == .feature, let credit = channel.posterCredit {
                Text(credit)
                    .font(lineFont)
                    .foregroundStyle(.white.opacity(0.72))
                    .lineLimit(2)
            }
            // The time words go stale on a page left open, a TV most of all.
            TimelineView(.everyMinute) { context in
                if let next = channel.posterNext(now: context.date) {
                    Text("\(next.when): \(next.what)")
                        .font(lineFont)
                        .foregroundStyle(.white.opacity(0.72))
                        .lineLimit(size == .tv ? 1 : 2)
                }
            }
        }
        .foregroundStyle(.white)
        .multilineTextAlignment(.center)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.horizontal, size == .tv ? 24 : 10)
        .padding(.bottom, size == .tv ? 20 : 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .background { PosterShade() }
        .allowsHitTesting(false)
    }

    private var kickerFont: Font {
        switch size {
        case .card: .caption2.weight(.semibold)
        case .feature: .caption.weight(.semibold)
        case .tv: .system(.caption2, weight: .semibold)
        }
    }

    private func titleFont(long: Bool) -> Font {
        switch size {
        case .card: .brand(long ? 16 : 19, relativeTo: .headline)
        case .feature: .brand(long ? 20 : 24, relativeTo: .title3)
        case .tv: .brand(long ? 32 : 38, relativeTo: .headline)
        }
    }

    private var lineFont: Font { size == .tv ? .system(.caption2) : .caption2 }
}

/// The website's poster gradient: solid under the words, gone by two thirds
/// of the way up.
struct PosterShade: View {
    var body: some View {
        LinearGradient(stops: [
            .init(color: Brand.posterGround, location: 0.21),
            .init(color: Brand.posterGround.opacity(0.92), location: 0.3),
            .init(color: Brand.posterGround.opacity(0.76), location: 0.42),
            .init(color: Brand.posterGround.opacity(0.35), location: 0.54),
            .init(color: Brand.posterGround.opacity(0), location: 0.7),
        ], startPoint: .bottom, endPoint: .top)
    }
}

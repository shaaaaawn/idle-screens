import SwiftUI
import UIKit

/// The website's identity, shared by the iPhone, iPad and Apple TV apps: a
/// near-black wall, neutral controls, one display face, and the test card's
/// seven colours as the only colour in the chrome.
enum Brand {
    /// The bars of a television test card, left to right.
    static let bars: [UInt32] = [
        0xC0C0C0, 0xC0C000, 0x00C0C0, 0x00C000, 0xC000C0, 0xC00000, 0x0000C0,
    ]

    /// The dark a poster's words sit on, in either appearance.
    static let posterGround = Color(hex: "0C0C0F")

    /// Stack Sans Notch (SIL Open Font License; the licence ships beside the
    /// font files). Registered through `UIAppFonts`; `PosterWordsTests` fails if a
    /// target loses it, because a missing custom font falls back silently.
    enum Face: String, CaseIterable {
        case semibold = "StackSansNotch-SemiBold"
        case bold = "StackSansNotch-Bold"
    }
}

extension Font {
    /// The display face at `size`, growing with Dynamic Type as `style` does.
    /// For names and headings; running text stays in the system face.
    static func brand(_ size: CGFloat, _ face: Brand.Face = .semibold,
                      relativeTo style: Font.TextStyle) -> Font {
        .custom(face.rawValue, size: size, relativeTo: style)
    }
}

/// The colour bars: the app's icon in miniature, or a stripe.
struct ColorBars: View {
    /// Corner radius as a share of the height.
    var rounding: CGFloat = 0.18

    var body: some View {
        GeometryReader { geo in
            HStack(spacing: 0) {
                ForEach(Brand.bars, id: \.self) { rgb in
                    Color(red: Double(rgb >> 16 & 0xFF) / 255,
                          green: Double(rgb >> 8 & 0xFF) / 255,
                          blue: Double(rgb & 0xFF) / 255)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: geo.size.height * rounding))
        }
        .accessibilityHidden(true)
    }
}

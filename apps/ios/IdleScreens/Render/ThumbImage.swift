import ImageIO
import SwiftUI
import UIKit

/// A channel's still picture from the server: the first of `urls` that turns
/// out to be one, else the fallback.
///
/// Loaded by hand rather than with AsyncImage, for three answers that would
/// otherwise reach the wall: `/thumb` is an SVG for any channel with a schema
/// scene, which UIKit cannot draw; a channel with no link card is redirected
/// to ANOTHER channel's; and a broken thumb is a valid, pure-black JPEG.
struct ThumbImage<Fallback: View>: View {
    let urls: [URL]
    /// Longest side to decode to. A 1200 x 630 card is 3 MB as a bitmap.
    var maxPixels = 800
    @ViewBuilder let fallback: Fallback

    @State private var image: UIImage?
    @State private var loaded: [URL]?

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                fallback
            }
        }
        .task(id: urls) {
            guard loaded != urls else { return }
            // Another channel's picture is worse than the fallback.
            image = nil
            var found: UIImage?
            var unreachable = false
            for url in urls {
                switch await Self.still(at: url, maxPixels: maxPixels) {
                case .picture(let picture): found = picture
                case .unusable: break
                case .unreachable: unreachable = true
                }
                if found != nil { break }
            }
            // Scrolled away mid-load: say nothing, so coming back tries again.
            guard !Task.isCancelled else { return }
            image = found
            // A request that never got a real answer (offline, timed out,
            // throttled, a server error) is asked again the next time the view
            // appears.
            loaded = found == nil && unreachable ? nil : urls
        }
    }

    private enum Answer: Sendable {
        case picture(UIImage)
        /// The server answered, with nothing this view can show.
        case unusable
        case unreachable
    }

    /// Off the main actor, like the decode and the check it calls: posters
    /// arrive while the wall is scrolling.
    private nonisolated static func still(at url: URL, maxPixels: Int) async -> Answer {
        guard let (data, response) = try? await URLSession.shared.data(from: url),
              let http = response as? HTTPURLResponse,
              !isTransient(status: http.statusCode) else { return .unreachable }
        guard isStill(status: http.statusCode, requested: url, answered: http.url,
                      type: http.value(forHTTPHeaderField: "Content-Type")),
              let image = decoded(data, maxPixels: maxPixels),
              hasVisibleContent(image) else { return .unusable }
        return .picture(image)
    }

    /// An answer that says "not now", not "no picture": the request is worth
    /// asking again. A channel with no scene answers 404, which is no still.
    nonisolated static func isTransient(status: Int) -> Bool {
        status == 202 || status == 408 || status == 429 || status >= 500
    }

    /// The server has no still for this channel.
    nonisolated static func isMissing(status: Int) -> Bool { status == 404 }

    /// A raster picture of the channel that was asked for.
    nonisolated static func isStill(status: Int, requested: URL, answered: URL?, type: String?) -> Bool {
        guard status == 200, answered?.absoluteString == requested.absoluteString, let type else { return false }
        return ["image/jpeg", "image/png", "image/webp"].contains { type.hasPrefix($0) }
    }

    nonisolated static func decoded(_ data: Data, maxPixels: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: maxPixels,
                  kCGImageSourceShouldCacheImmediately: true,
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }

    /// Mean luminance over a 16×16 downsample — rejects black/near-black
    /// frames the same way SceneVisibility rejects invisible specs.
    nonisolated static func hasVisibleContent(_ image: UIImage) -> Bool {
        // Drawn into a layout of our own: the system's default puts blue first.
        let side = 16, count = side * side
        guard let cg = image.cgImage,
              let small = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                    space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return true }
        small.interpolationQuality = .medium
        small.draw(cg, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let bytes = small.data?.assumingMemoryBound(to: UInt8.self) else { return true }
        var total = 0.0
        for i in 0..<count {
            let p = i * 4
            total += 0.2126 * Double(bytes[p]) + 0.7152 * Double(bytes[p + 1])
                + 0.0722 * Double(bytes[p + 2])
        }
        return (total / Double(count)) > 4.0
    }
}

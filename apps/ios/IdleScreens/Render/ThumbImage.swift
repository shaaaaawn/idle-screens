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
            var found: UIImage?
            for url in urls {
                found = await Self.still(at: url, maxPixels: maxPixels)
                if found != nil { break }
            }
            // Scrolled away mid-load: say nothing, so coming back tries again.
            guard !Task.isCancelled else { return }
            image = found
            loaded = urls
        }
    }

    private static func still(at url: URL, maxPixels: Int) async -> UIImage? {
        guard let (data, response) = try? await URLSession.shared.data(from: url),
              let http = response as? HTTPURLResponse,
              isStill(status: http.statusCode, requested: url, answered: http.url,
                      type: http.value(forHTTPHeaderField: "Content-Type")),
              let image = decoded(data, maxPixels: maxPixels),
              hasVisibleContent(image) else { return nil }
        return image
    }

    /// A raster picture of the channel that was asked for.
    static func isStill(status: Int, requested: URL, answered: URL?, type: String?) -> Bool {
        guard status == 200, answered?.absoluteString == requested.absoluteString, let type else { return false }
        return ["image/jpeg", "image/png", "image/webp"].contains { type.hasPrefix($0) }
    }

    private static func decoded(_ data: Data, maxPixels: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceThumbnailMaxPixelSize: maxPixels,
                  kCGImageSourceShouldCacheImmediately: true,
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }

    /// Mean luminance over a 16×16 downsample — rejects black/near-black
    /// frames the same way SceneVisibility rejects invisible specs.
    static func hasVisibleContent(_ image: UIImage) -> Bool {
        let size = CGSize(width: 16, height: 16)
        let renderer = UIGraphicsImageRenderer(size: size)
        let small = renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let cg = small.cgImage,
              let data = cg.dataProvider?.data,
              let bytes = CFDataGetBytePtr(data) else { return true }
        let bytesPerPixel = cg.bitsPerPixel / 8
        let count = CFDataGetLength(data) / bytesPerPixel
        var total = 0.0
        for i in 0..<count {
            let p = i * bytesPerPixel
            total += 0.2126 * Double(bytes[p]) + 0.7152 * Double(bytes[p + 1])
                + 0.0722 * Double(bytes[p + 2])
        }
        return (total / Double(count)) > 4.0
    }
}

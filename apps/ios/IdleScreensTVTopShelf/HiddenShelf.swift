import Foundation

/// The channels this Apple TV's viewer has hidden, as the Top Shelf reads
/// them. The app writes the list whenever it changes and at every launch; the
/// extension reads it before it picks what to show.
///
/// It is a Keychain item in the app's own access group, which both targets
/// list in `keychain-access-groups`: the same way the iPhone's widgets share
/// their snapshot, and for the same reason (an App Group would need a new
/// identifier and new provisioning profiles).
enum HiddenShelf {
    static let keychainKey = "topshelf.hidden"

    /// True when the list changed, so the caller can ask for a fresh shelf.
    @discardableResult
    static func publish(_ ids: [String], key: String = keychainKey) -> Bool {
        guard Set(ids) != load(key: key), let data = try? JSONEncoder().encode(ids) else { return false }
        return KeychainHelper.saveLocal(key: key, data: data)
    }

    /// Empty when nothing is hidden; nil when the list can't be read. The
    /// shelf then shows nothing of its own, rather than a hidden channel.
    static func load(key: String = keychainKey) -> Set<String>? {
        do {
            guard let data = try KeychainHelper.readLocal(key: key) else { return [] }
            return Set(try JSONDecoder().decode([String].self, from: data))
        } catch {
            return nil
        }
    }
}

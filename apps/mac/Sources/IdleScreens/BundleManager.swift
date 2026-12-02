import CryptoKit
import Foundation

/// Resolves which web bundle to load — a locally cached update from the site,
/// or the bundle shipped in Resources. Offline-first: the shipped bundle always
/// works; a cached update is used only when complete and newer.
///
/// The site is expected to host `<baseURL>/manifest.json`:
///   { "version": 3, "files": [{ "path": "index.html", "sha256": "…" }, …] }
/// Files are fetched relative to baseURL and cached verbatim. If the fetch
/// fails, the shipped bundle stays in use.
final class BundleManager {
  static let shared = BundleManager()

  private let defaults = UserDefaults.standard
  private static let versionKey = "cachedBundleVersion"
  /// A manifest version this Mac already refused for a reason that will not
  /// change on a retry (fewer savers, a bad path, an oversized file).
  private static let rejectedVersionKey = "rejectedBundleVersion"
  private static let baseURLKey = "bundleUpdateBaseURL"

  /// Max bytes for the manifest, one bundle file, and one whole bundle.
  static let maxManifestBytes = 1024 * 1024
  static let maxFileBytes = 32 * 1024 * 1024
  static let maxTotalBytes = 256 * 1024 * 1024
  /// Max files one manifest may list (as the Linux updater), and how many of
  /// them download at once.
  static let maxManifestFiles = 2_000
  static let maxConcurrentDownloads = 6

  /// Every update request goes through this session, so each redirect is
  /// checked against the same policy as `baseURL`.
  private let session = URLSession(
    configuration: .default, delegate: UpdateRedirectGuard(), delegateQueue: nil)

  /// Default update source: the site's /mac/ bundle (idlescreens.com/mac/manifest.json).
  var baseURL: URL {
    let fallback = URL(string: "https://idlescreens.com/mac/")!
    guard let raw = defaults.string(forKey: Self.baseURLKey),
      let url = URL(string: raw),
      Self.isAllowedUpdateURL(url)
    else { return fallback }
    return url
  }

  /// The update source policy: `https` anywhere; plain `http` only to this
  /// machine (`localhost` / `127.0.0.1`, for dev). Never with userinfo. Applies
  /// to the configured base URL and to every redirect an update request takes.
  static func isAllowedUpdateURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(),
      !host.isEmpty, url.user == nil, url.password == nil
    else { return false }
    if scheme == "https" { return true }
    return scheme == "http" && (host == "localhost" || host == "127.0.0.1")
  }

  private var cacheRoot: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("idle-screens/web-cache", isDirectory: true)
  }

  private var shippedRoot: URL? {
    guard let resourcePath = Bundle.main.resourcePath else { return nil }
    return URL(fileURLWithPath: resourcePath).appendingPathComponent("web")
  }

  /// True when a valid cached bundle exists and should be used. Requires the
  /// core files AND that the cached saver set is at least as large as the
  /// shipped one — so a server bundle that is behind the app (fewer savers)
  /// never silently downgrades what the user sees.
  var usingCachedBundle: Bool {
    let fm = FileManager.default
    guard fm.fileExists(atPath: cacheRoot.appendingPathComponent("index.html").path),
      fm.fileExists(atPath: cacheRoot.appendingPathComponent("assets/main.js").path)
    else { return false }
    guard let data = try? Data(contentsOf: cacheRoot.appendingPathComponent("savers.json")),
      let cached = SaverCatalogLoader.decodeCatalog(from: data),
      cached.count >= SaverCatalog.all.count
    else { return false }
    return true
  }

  /// The web root to load savers from (cached update or shipped).
  var webRoot: URL? {
    usingCachedBundle ? cacheRoot : shippedRoot
  }

  /// Discard any cached bundle and revert to the shipped one.
  func resetToShipped() {
    try? FileManager.default.removeItem(at: cacheRoot)
    defaults.removeObject(forKey: Self.versionKey)
    defaults.removeObject(forKey: Self.rejectedVersionKey)
  }

  var source: String { usingCachedBundle ? "cached update" : "shipped" }

  /// Contents of savers.json for the active bundle (used for thumbnail keying).
  func saversJSONData() -> Data? {
    guard let root = webRoot else { return nil }
    return try? Data(contentsOf: root.appendingPathComponent("savers.json"))
  }

  /// The saver list from the active bundle's savers.json, or the compiled
  /// catalog as a fallback. This is what lets a refreshed bundle add savers to
  /// the menu + cycle pool without an app update.
  func saverCatalog() -> [SaverEntry] {
    SaverCatalogLoader.resolve(data: saversJSONData(), fallback: SaverCatalog.all)
  }

  struct ManifestFile: Decodable {
    let path: String
    /// Lowercase hex SHA-256 of the file's bytes. Downloads that don't match
    /// are rejected against manifest integrity / transfer corruption.
    let sha256: String
  }

  struct Manifest: Decodable {
    let version: Int
    let files: [ManifestFile]
  }

  /// Fetch the manifest; if newer than the cached version, download all files.
  /// completion is called on the main thread with (updated, message).
  func checkForUpdates(completion: @escaping (Bool, String) -> Void) {
    let base = baseURL
    let manifestURL = base.appendingPathComponent("manifest.json")
    fetch(manifestURL, maxBytes: Self.maxManifestBytes) { [weak self] result in
      guard let self else { return }
      guard case .ok(let data) = result,
        let manifest = try? JSONDecoder().decode(Manifest.self, from: data)
      else {
        DispatchQueue.main.async { completion(false, "No update available.") }
        return
      }
      let cachedVersion = self.defaults.integer(forKey: Self.versionKey)
      guard manifest.version > cachedVersion else {
        DispatchQueue.main.async { completion(false, "Already up to date.") }
        return
      }
      // Refused once for a reason a re-download cannot fix: skip it until the
      // server publishes a different version.
      if (self.defaults.object(forKey: Self.rejectedVersionKey) as? Int) == manifest.version {
        DispatchQueue.main.async { completion(false, "Already up to date.") }
        return
      }
      self.download(manifest, from: base, completion: completion)
    }
  }

  enum FetchResult {
    case ok(Data)
    /// The body was larger than allowed: deterministic, not worth a retry.
    case tooLarge
    case failed
  }

  /// Download `url` to a temporary file, so an oversized body is never held in
  /// memory, refuse it past `maxBytes`, and only then read it. `.failed` covers
  /// transport errors, a refused redirect and any non-2xx status.
  private func fetch(_ url: URL, maxBytes: Int, completion: @escaping (FetchResult) -> Void) {
    session.downloadTask(with: url) { location, response, error in
      guard error == nil, let location,
        let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
        let size = (try? location.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
      else {
        completion(.failed)
        return
      }
      guard size <= maxBytes else {
        completion(.tooLarge)
        return
      }
      // The temporary file is removed when this handler returns: read it now.
      guard let data = try? Data(contentsOf: location) else {
        completion(.failed)
        return
      }
      completion(.ok(data))
    }.resume()
  }

  /// Remember a version that failed for a reason a retry cannot fix.
  private func rememberRejected(_ version: Int) {
    defaults.set(version, forKey: Self.rejectedVersionKey)
  }

  static func isSafeManifestPath(_ path: String) -> Bool {
    guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\\") else { return false }
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    return !parts.contains("..") && !parts.contains(".") && !parts.contains("")
  }

  private func download(
    _ manifest: Manifest, from base: URL, completion: @escaping (Bool, String) -> Void
  ) {
    let fm = FileManager.default
    guard manifest.files.count <= Self.maxManifestFiles else {
      rememberRejected(manifest.version)
      DispatchQueue.main.async {
        completion(false, "Update rejected: the manifest lists too many files.")
      }
      return
    }
    guard manifest.files.allSatisfy({ Self.isSafeManifestPath($0.path) }) else {
      rememberRejected(manifest.version)
      DispatchQueue.main.async {
        completion(false, "Update rejected: invalid file path in manifest.")
      }
      return
    }
    // One staging directory per update, so two overlapping checks can never
    // mix (or delete) each other's files.
    let staging = cacheRoot.deletingLastPathComponent()
      .appendingPathComponent("web-cache-staging-\(UUID().uuidString)", isDirectory: true)
    let stagingPrefix = staging.standardizedFileURL.path + "/"
    try? fm.createDirectory(at: staging, withIntermediateDirectories: true)

    let group = DispatchGroup()
    let lock = NSLock()
    var ok = true
    var oversized = false
    var totalBytes = 0
    let markFailed = {
      lock.lock()
      ok = false
      lock.unlock()
    }
    let markOversized = {
      lock.lock()
      ok = false
      oversized = true
      lock.unlock()
    }
    // Store one downloaded file into staging (or mark the update failed).
    func store(_ file: ManifestFile, _ result: FetchResult) {
      let data: Data
      switch result {
      case .ok(let body): data = body
      case .tooLarge: markOversized(); return
      case .failed: markFailed(); return
      }
      lock.lock()
      totalBytes += data.count
      let overTotal = totalBytes > Self.maxTotalBytes
      lock.unlock()
      guard !overTotal else { markOversized(); return }
      let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
      guard digest == file.sha256.lowercased() else {
        NSLog("[idle-screens] integrity mismatch for \(file.path): got \(digest)")
        markFailed()
        return
      }
      let dest = staging.appendingPathComponent(file.path).standardizedFileURL
      guard dest.path.hasPrefix(stagingPrefix) else {
        markFailed()
        return
      }
      try? fm.createDirectory(
        at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
      do { try data.write(to: dest) } catch { markFailed() }
    }

    // A few download slots, each taking the next file when its last one is
    // stored, so a long manifest never fans out into one request per file at
    // once. Once anything fails, the slots stop taking files.
    let files = manifest.files
    var nextIndex = 0
    func runSlot() {
      lock.lock()
      guard ok, nextIndex < files.count else {
        lock.unlock()
        group.leave()
        return
      }
      let file = files[nextIndex]
      nextIndex += 1
      lock.unlock()
      fetch(base.appendingPathComponent(file.path), maxBytes: Self.maxFileBytes) { result in
        store(file, result)
        runSlot()
      }
    }
    for _ in 0..<min(Self.maxConcurrentDownloads, files.count) {
      group.enter()
      runSlot()
    }

    group.notify(queue: .main) { [weak self] in
      guard let self else { return }
      lock.lock()
      let succeeded = ok
      let tooLarge = oversized
      lock.unlock()
      guard succeeded else {
        try? fm.removeItem(at: staging)
        if tooLarge {
          self.rememberRejected(manifest.version)
          completion(false, "Update rejected: the bundle is larger than allowed.")
        } else {
          completion(false, "Update download failed.")
        }
        return
      }
      // Atomic-ish swap: replace the cache with staging.
      try? fm.removeItem(at: self.cacheRoot)
      do {
        try fm.createDirectory(
          at: self.cacheRoot.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.moveItem(at: staging, to: self.cacheRoot)
        if self.usingCachedBundle {
          self.defaults.set(manifest.version, forKey: Self.versionKey)
          completion(true, "Updated \(manifest.files.count) files (bundle v\(manifest.version)).")
        } else {
          // Downloaded bundle has fewer savers than the built-in set — keep the
          // built-in savers and discard the download so nothing downgrades.
          try? fm.removeItem(at: self.cacheRoot)
          self.rememberRejected(manifest.version)
          completion(false, "Your built-in savers are already up to date.")
        }
      } catch {
        NSLog("[idle-screens] bundle install failed: \(error)")
        try? fm.removeItem(at: staging)
        completion(false, "Update install failed: \(error.localizedDescription)")
      }
    }
  }
}

/// Re-checks every redirect an update request takes against the same policy
/// as the configured base URL, so an `https` source cannot bounce a download
/// to plain `http` (or anywhere else the base URL itself would be refused).
final class UpdateRedirectGuard: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    if let url = request.url, BundleManager.isAllowedUpdateURL(url) {
      completionHandler(request)
      return
    }
    NSLog("[idle-screens] refused update redirect to \(request.url?.absoluteString ?? "nil")")
    // nil alone would deliver the 3xx body as if it were the file: fail the task.
    task.cancel()
    completionHandler(nil)
  }
}

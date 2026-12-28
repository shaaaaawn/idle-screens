import CryptoKit
import Foundation

/// A screen this phone can steer — Apple TV, Mac, or Linux display.
/// Metadata lives in UserDefaults; each screen's `isp_` push token lives in
/// the Keychain, keyed by device id (same split as ChannelCredential).
struct PairedScreen: Codable, Equatable, Identifiable, Sendable {
    let deviceId: String
    /// Last channel this screen was known to be watching.
    var channelId: String?
    let pairedAt: Date
    /// Server's last-seen stamp (epoch ms). Stamped when the screen's socket
    /// CONNECTS and never again — so it says "reached us once", not "is here".
    var lastSeenAt: Int?
    /// When a push last actually landed on this screen (`delivered >= 1`).
    /// The only real proof of presence the pairing API offers.
    var lastDeliveredAt: Date?
    /// When a push last found nobody home (HTTP 409, `delivered: 0`).
    var lastUnansweredAt: Date?
    /// The screen's pairing public key (`PairKeySeal`), from the claim. nil
    /// for a pairing made before screens gave one, or a screen that does not:
    /// it can be sent channels, not a private channel's key.
    var publicKey: String? = nil

    var id: String { deviceId }

    /// Native hosts stamp their platform into the device id (`mac-…`,
    /// `linux-…`); tvOS mints a bare UUID.
    enum Kind: String, Codable, Sendable {
        case appleTV, mac, linux

        var label: String {
            switch self {
            case .appleTV: "Apple TV"
            case .mac: "Mac"
            case .linux: "Linux"
            }
        }

        var icon: String {
            switch self {
            case .appleTV: "appletv"
            case .mac: "menubar.rectangle"
            case .linux: "desktopcomputer"
            }
        }
    }

    var kind: Kind {
        if deviceId.hasPrefix("mac-") { return .mac }
        if deviceId.hasPrefix("linux-") { return .linux }
        return .appleTV
    }

    /// Seconds since the server last saw this screen attach, or nil if never.
    ///
    /// NOTE: the server stamps `lastSeenAt` when a screen's socket *connects*,
    /// not continuously — so a healthy screen holding one stable socket keeps
    /// an old stamp while a flapping one looks fresh. Freshness therefore
    /// can't mean "online"; it means "we know it reached us at least once".
    /// A tighter signal needs the server to report live socket presence.
    var lastSeenAge: TimeInterval? {
        guard let lastSeenAt else { return nil }
        return Date().timeIntervalSince1970 - Double(lastSeenAt) / 1000
    }

    /// Has this screen ever registered? Never-seen means pairing didn't take
    /// (the screen isn't running, or is too old to hold a control socket).
    var hasRegistered: Bool { lastSeenAt != nil }

    /// What we can honestly say about whether the screen is there.
    ///
    /// The card used to show a green dot for any screen that had EVER
    /// connected: `GET /api/pair/status` returns the same body for a screen
    /// that is up and one that was switched off last week (verified against
    /// production — the response is byte-identical before and after the socket
    /// closes). So green now needs evidence, and everything else says only
    /// what is known.
    enum Presence: Equatable {
        /// Never reached the server. Pairing probably didn't take.
        case never
        /// Proof within the window: a push landed, or it has only just connected.
        case connected
        /// We pushed and nobody answered. It is off, asleep, or offline.
        case notAnswering
        /// It connected once, some time ago. It may or may not be on.
        case unknown
    }

    /// How long a proof of presence is believed. A screen that took a push ten
    /// minutes ago is very likely still on; one from yesterday says nothing.
    static let presenceWindow: TimeInterval = 10 * 60
    /// A connect stamp this fresh counts as presence on its own.
    static let freshConnect: TimeInterval = 2 * 60

    func presence(now: Date = Date()) -> Presence {
        guard lastSeenAt != nil else { return .never }
        let delivered = lastDeliveredAt.map { now.timeIntervalSince($0) }
        let unanswered = lastUnansweredAt.map { now.timeIntervalSince($0) }
        // The most recent piece of evidence wins.
        if let unanswered, unanswered < Self.presenceWindow, unanswered < (delivered ?? .infinity) {
            return .notAnswering
        }
        if let delivered, delivered < Self.presenceWindow { return .connected }
        // Measured against the SAME clock as the rest — not `lastSeenAge`, which
        // reads the wall clock and would disagree with an injected `now`. A
        // stamp from the future (clock skew) is not evidence of anything.
        if let lastSeenAt {
            let age = now.timeIntervalSince1970 - Double(lastSeenAt) / 1000
            if age >= 0, age < Self.freshConnect { return .connected }
        }
        return .unknown
    }

    /// Human status line for the card. Never claims more than `presence` knows.
    var statusText: String {
        switch presence() {
        case .never:
            return "not connected yet"
        case .connected:
            if let channelId, !channelId.isEmpty { return "on · \(channelId)" }
            return "connected"
        case .notAnswering:
            return "not answering — is it on?"
        case .unknown:
            let seen = lastSeenAge.map { "last seen \(Self.ago($0))" } ?? "not seen lately"
            return seen
        }
    }

    static func ago(_ seconds: TimeInterval) -> String {
        if seconds < 90 { return "just now" }
        if seconds < 3600 { return "\(Int(seconds / 60))m ago" }
        if seconds < 86_400 { return "\(Int(seconds / 3600))h ago" }
        return "\(Int(seconds / 86_400))d ago"
    }

    var shortId: String { String(deviceId.suffix(6)) }
}

extension AppState {
    static let pairedScreensKey = "paired_screens"
    /// Pre-multi-screen single-TV storage, migrated on first load.
    static let legacyPairedTVKey = "paired_tv"
    static let legacyPairTokenKey = "pair.token"

    static func pairTokenKey(for deviceId: String) -> String { ScreenRemote.tokenKey(for: deviceId) }

    // MARK: Persistence

    static func loadPairedScreens(from defaults: UserDefaults = .standard) -> [PairedScreen] {
        if let data = defaults.data(forKey: pairedScreensKey),
           let screens = try? JSONDecoder().decode([PairedScreen].self, from: data) {
            return screens
        }
        // Migrate the single-TV pairing (token moves to a per-device key).
        if let data = defaults.data(forKey: legacyPairedTVKey),
           let legacy = try? JSONDecoder().decode(PairedScreen.self, from: data) {
            if let token = KeychainHelper.load(key: legacyPairTokenKey) {
                KeychainHelper.save(key: pairTokenKey(for: legacy.deviceId), value: token)
                KeychainHelper.delete(key: legacyPairTokenKey)
            }
            defaults.removeObject(forKey: legacyPairedTVKey)
            defaults.set(try? JSONEncoder().encode([legacy]), forKey: pairedScreensKey)
            return [legacy]
        }
        return []
    }

    func savePairedScreens() {
        UserDefaults.standard.set(try? JSONEncoder().encode(pairedScreens), forKey: Self.pairedScreensKey)
        pruneRememberedCastScreens()
        refreshRemoteSnapshot()
    }

    /// Drop unpaired screens from the remembered send set, so re-pairing one
    /// later doesn't tick it again by surprise. Removing the key when nothing
    /// is left gives the "every screen" default, same as `castTargets`.
    private func pruneRememberedCastScreens() {
        let remembered = UserDefaults.standard.stringArray(forKey: Self.castScreensKey) ?? []
        let kept = Self.prunedCastScreens(remembered: remembered, paired: pairedScreens.map(\.deviceId))
        guard kept != remembered else { return }
        if kept.isEmpty {
            UserDefaults.standard.removeObject(forKey: Self.castScreensKey)
        } else {
            UserDefaults.standard.set(kept, forKey: Self.castScreensKey)
        }
    }

    nonisolated static func prunedCastScreens(remembered: [String], paired: [String]) -> [String] {
        remembered.filter(paired.contains)
    }

    func token(forScreen deviceId: String) -> String? {
        KeychainHelper.load(key: Self.pairTokenKey(for: deviceId))
    }

    // MARK: Claiming

    /// Extract a pair code from a pairing link. Accepts the universal link
    /// (`https://idlescreens.com/pair/<code>`) and the custom scheme
    /// (`idlescreens://pair/<code>`).
    static func pairCode(from url: URL) -> String? {
        PairCodeFormat.pairCode(fromURL: url)
    }

    /// Open a pairing link: ask first, then claim. Cancel sends nothing.
    /// Returns whether a screen was paired.
    ///
    /// Until the code is claimed the server says nothing about the screen, so
    /// the first question names it by the code it is showing. If the screen
    /// turns out to be on a private channel this phone holds a key for, a
    /// second question names the channel and the screen before any key goes.
    @discardableResult
    func openPairLink(_ rawCode: String, prompt: PairLinkPrompt = .alerts) async -> Bool {
        guard let code = PairCodeFormat.normalize(rawCode), PairCodeFormat.isComplete(code) else {
            pairClaimError = nil
            await prompt.failed(Self.notAPairCode)
            return false
        }
        guard openPairLinks.insert(code).inserted else { return false }
        guard await prompt.pair(code) else {
            openPairLinks.remove(code)
            return false
        }
        // A claimed code stays in `openPairLinks`: it works once, so the same
        // link again has nothing to ask.
        if await claimPairCode(code, confirmKey: prompt.shareKey) { return true }
        openPairLinks.remove(code)
        // Said here, so it is not left behind as a stale line under the code
        // field in "Add a screen".
        let message = pairClaimError ?? "Try again."
        pairClaimError = nil
        await prompt.failed(message)
        return false
    }

    nonisolated static let notAPairCode = "That doesn't look like a pairing code."

    /// Claim a scanned/typed pair code, adding (or refreshing) that screen.
    /// Multiple screens can be paired at once — one phone, every display.
    /// `confirmKey` is asked before a private channel's key goes to
    /// the screen; nil (a code entered in the app) sends it without asking.
    @discardableResult
    func claimPairCode(_ rawCode: String, confirmKey: PairLinkPrompt.ShareKey? = nil) async -> Bool {
        // Normalising HERE rather than in the view means every entry point —
        // typed, pasted, scanned, universal link — gets URL unwrapping and
        // alphabet filtering for free.
        guard let code = PairCodeFormat.normalize(rawCode) else {
            pairClaimError = Self.notAPairCode
            return false
        }
        isPairing = true
        defer { isPairing = false }
        do {
            let claimed = try await pairClient.claim(code: code)
            KeychainHelper.save(
                key: Self.pairTokenKey(for: claimed.deviceId), value: claimed.pairToken)
            // lastSeenAt is left nil rather than stamped with "now": it must
            // only ever hold a timestamp the SERVER reported (see the field's
            // doc comment). `refreshScreenStatuses()` below fills in the real
            // value; if that refresh fails, an honest "not seen yet" beats a
            // fabricated freshness that would read as connected for two minutes.
            let screen = PairedScreen(
                deviceId: claimed.deviceId,
                channelId: claimed.channelId,
                pairedAt: Date(),
                lastSeenAt: nil,
                publicKey: claimed.publicKey)
            // Re-pairing the same screen refreshes it rather than duplicating.
            if let index = pairedScreens.firstIndex(where: { $0.deviceId == claimed.deviceId }) {
                pairedScreens[index] = screen
            } else {
                pairedScreens.append(screen)
            }
            savePairedScreens()
            pairClaimError = nil
            pairPushError = nil
            // Ack the pairing on the TV: a same-channel push is a no-op
            // switch, but its arrival over the socket is the TV's cue to
            // show its "✓ Paired" moment. Fire-and-forget — pairing already
            // succeeded even if the TV isn't listening right now.
            if let channelId = claimed.channelId, !channelId.isEmpty {
                let token = claimed.pairToken
                pairAck = Task { [self] in
                    // A TV gated on a private channel this phone holds a key
                    // for gets it with the ack. Best effort: the ack itself
                    // must not fail for want of a key. When the key has to be
                    // asked about, the ack goes first, so the TV does not wait
                    // on the answer, and a yes sends the key after it.
                    if confirmKey != nil { await self.ack(screen, channelId: channelId, token: token, sealedKey: nil) }
                    let sealed = await self.ackKey(channelId: channelId, for: screen, confirmKey: confirmKey)
                    if confirmKey == nil || sealed != nil {
                        await self.ack(screen, channelId: channelId, token: token, sealedKey: sealed)
                    }
                }
            }
            await refreshScreenStatuses()
            return true
        } catch {
            // Claim failures are almost always a wrong/expired code (or the
            // service being unreachable) — say that, not "HTTP 404". Kept in
            // its OWN field: a failed push must not greet the user as a stale
            // error the next time they open "Add a screen".
            if let pairError = error as? PairError, case .httpError = pairError {
                pairClaimError = "That code didn't work. It may have expired — your screen can show a fresh one."
            } else {
                pairClaimError = error.localizedDescription
            }
            return false
        }
    }

    /// One same-channel push to a screen just paired.
    private func ack(_ screen: PairedScreen, channelId: String, token: String, sealedKey: String?) async {
        guard (try? await pairClient.push(pairToken: token, channelId: channelId,
                                          sealedKey: sealedKey)) != nil else { return }
        // A delivered push is the one real proof the screen is there: record
        // it the same way `push(channelId:to:)` does, so the ack isn't
        // invisible to `presence()`.
        if let index = pairedScreens.firstIndex(where: { $0.deviceId == screen.deviceId }) {
            pairedScreens[index].lastDeliveredAt = Date()
            savePairedScreens()
        }
    }

    /// The sealed key that goes with a pairing's ack, or nil for none. With
    /// `confirmKey`, only after a yes, and nothing is minted before it.
    private func ackKey(channelId: String, for screen: PairedScreen,
                        confirmKey: PairLinkPrompt.ShareKey?) async -> String? {
        if let confirmKey {
            guard case .send? = await keyPlan(channelId: channelId, for: screen)?.plan,
                  await confirmKey(screen, channelName(channelId)) else { return nil }
            // The screen may have moved on while the question was up. The key
            // goes with a push of its channel, and that must not switch it back,
            // so no answer about where it is means no key. (No channel in the
            // answer is a screen that has not attached to one yet.)
            guard let token = token(forScreen: screen.deviceId),
                  let status = try? await pairClient.status(pairToken: token),
                  (status.channelId ?? channelId) == channelId else { return nil }
        }
        return try? await sealedViewerKey(channelId: channelId, for: screen)
    }

    /// The wall's name for a channel, else the keyring's, else its id.
    private func channelName(_ channelId: String) -> String {
        channels.first { $0.id == channelId }?.displayLabel
            ?? credentials.first { $0.channelId == channelId }?.label
            ?? channelId
    }

    func unpair(_ screen: PairedScreen) {
        pairedScreens.removeAll { $0.deviceId == screen.deviceId }
        savePairedScreens()
        KeychainHelper.delete(key: Self.pairTokenKey(for: screen.deviceId))
        pairPushError = nil
    }

    func unpairAllScreens() {
        for screen in pairedScreens {
            KeychainHelper.delete(key: Self.pairTokenKey(for: screen.deviceId))
        }
        pairedScreens = []
        savePairedScreens()
        pairPushError = nil
    }

    // MARK: Steering

    /// Push a channel — or one stored scene of it (`sceneId`) — to one screen.
    /// `quiet`: a sync push, sent as the person swipes. A miss there is a
    /// screen mid-reconnect more often than a screen that's gone, so it
    /// neither marks the screen unanswering nor raises the error line.
    @discardableResult
    func push(channelId: String, sceneId: Int? = nil, to screen: PairedScreen, quiet: Bool = false) async -> Bool {
        guard let token = token(forScreen: screen.deviceId) else { return false }
        if !quiet { isPairing = true }
        defer { if !quiet { isPairing = false } }
        do {
            let sealed = try await sealedViewerKey(channelId: channelId, for: screen)
            try await pairClient.push(pairToken: token, channelId: channelId, sceneId: sceneId, sealedKey: sealed)
            if let index = pairedScreens.firstIndex(where: { $0.deviceId == screen.deviceId }) {
                pairedScreens[index].channelId = channelId
                // A delivered push is the one real proof the screen is there.
                pairedScreens[index].lastDeliveredAt = Date()
                savePairedScreens()
            }
            pairPushError = nil
            return true
        } catch {
            // 409 = the pairing is fine but no socket took the push: the screen
            // is off or asleep. Remember that, so the card stops implying it's up.
            if quiet { return false }
            if case PairError.httpError(let status, _) = error, status == 409,
               let index = pairedScreens.firstIndex(where: { $0.deviceId == screen.deviceId }) {
                pairedScreens[index].lastUnansweredAt = Date()
                savePairedScreens()
                pairPushError = "\(screen.kind.label) isn't answering — open idle screens on it and try again."
            } else {
                pairPushError = error.localizedDescription
            }
            return false
        }
    }

    // MARK: A private channel's key, for a screen

    enum ScreenKeyError: LocalizedError, Equatable {
        case needsRepair(String)
        case editorKey
        case notStored

        var errorDescription: String? {
            switch self {
            case .needsRepair(let screen):
                "This \(screen) was paired before it could take a private channel's key. Pair it again, then send."
            case .editorKey:
                "This phone holds an editor key for that channel, and a screen only ever gets a viewer key. Ask its owner for a viewer key to send."
            case .notStored:
                "This phone couldn't keep the key it made for that screen, so it wasn't sent. Try again."
            }
        }
    }

    /// Where the viewer key this phone minted for one screen is kept, so a
    /// re-send reuses it rather than minting another (a channel holds 32).
    nonisolated static func screenViewerKeyKey(deviceId: String, channelId: String) -> String {
        "screen.viewer.\(deviceId).\(channelId)"
    }

    /// The label a screen's minted viewer key carries in the channel's key
    /// list, so its owner can tell which TV it opens.
    nonisolated static func screenKeyLabel(_ screen: PairedScreen) -> String {
        "\(screen.kind.label) \(screen.deviceId.prefix(8))"
    }

    /// A viewer key this phone minted for one screen on one channel: the
    /// grant id `revokeToken` names it by, and the token itself.
    struct ScreenGrant: Codable, Equatable, Sendable {
        /// nil for a slot written before ids were kept, which held the bare
        /// token (see `grantId(ofToken:)`).
        var id: String?
        let token: String
    }

    nonisolated static func encodeScreenGrant(_ grant: ScreenGrant) -> String {
        String(decoding: (try? JSONEncoder().encode(grant)) ?? Data(), as: UTF8.self)
    }

    /// A slot's value: `{id, token}` JSON, or a bare token from before ids
    /// were kept. nil for anything else, so a corrupt slot is never sent.
    nonisolated static func decodeScreenGrant(_ raw: String) -> ScreenGrant? {
        if let grant = try? JSONDecoder().decode(ScreenGrant.self, from: Data(raw.utf8)) {
            return ChannelTokenFormat.isWellFormedToken(grant.token) ? grant : nil
        }
        return ChannelTokenFormat.isWellFormedToken(raw) ? ScreenGrant(id: nil, token: raw) : nil
    }

    nonisolated static func loadScreenGrant(slot: String) -> ScreenGrant? {
        KeychainHelper.load(key: slot).flatMap(decodeScreenGrant)
    }

    /// The grant id the server gives a token: the first 12 hex characters of
    /// its SHA-256 (idle-server `grantIdOf`). Only for a slot kept before ids
    /// were; `revokeScreenKey` checks it against `listTokens` before using it.
    nonisolated static func grantId(ofToken token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined().prefix(12).description
    }

    // MARK: Revoking a screen's keys

    /// A viewer key this phone minted for a screen, on a channel it still owns.
    struct HeldScreenKey: Equatable, Sendable {
        let channelId: String
        /// The channel's name on this phone's keyring.
        let channelLabel: String
        let slot: String
        let grant: ScreenGrant
    }

    /// The viewer keys this phone minted for `screen` that it can revoke:
    /// only an owner mints them, and only an owner can revoke. A slot on a
    /// channel this phone no longer owns stays, and its key is still in that
    /// channel's key list under the screen's label.
    func screenKeys(for screen: PairedScreen) -> [HeldScreenKey] {
        credentials.compactMap { credential in
            guard canAdminister(credential.channelId) else { return nil }
            let slot = Self.screenViewerKeyKey(deviceId: screen.deviceId, channelId: credential.channelId)
            guard let grant = Self.loadScreenGrant(slot: slot) else { return nil }
            // The wall's name for the channel, as the person knows it. The
            // keyring's own label is often just the id (a key added by link).
            let name = channels.first { $0.id == credential.channelId }?.displayLabel ?? credential.label
            return HeldScreenKey(channelId: credential.channelId, channelLabel: name,
                                 slot: slot, grant: grant)
        }
    }

    /// Unpair a screen and, with `revokeKeys`, revoke every viewer key this
    /// phone minted for it, so a TV that is sold or lost no longer opens
    /// those private channels. The person approved the revokes once, in the
    /// unpair dialog that named the channels, so the server's per-key
    /// question is not asked again. Returns the channels whose key is still
    /// valid; `pairPushError` names them.
    @discardableResult
    func unpair(_ screen: PairedScreen, revokeKeys: Bool) async -> [String] {
        let held = revokeKeys ? screenKeys(for: screen) : []
        unpair(screen)
        var failed: [String] = []
        for key in held {
            do {
                try await revokeScreenKey(key, for: screen)
            } catch {
                failed.append(key.channelLabel)
            }
        }
        if !failed.isEmpty {
            pairPushError = "Unpaired, but the \(screen.kind.label)'s key for \(failed.joined(separator: ", ")) "
                + "couldn't be revoked. Revoke “\(Self.screenKeyLabel(screen))” from that channel's keys."
        }
        return failed
    }

    enum RevokeScreenKeyError: Error, Equatable {
        case noOwnerKey
        case unknownGrant
    }

    private func revokeScreenKey(_ key: HeldScreenKey, for screen: PairedScreen) async throws {
        guard let owner = token(for: key.channelId) else { throw RevokeScreenKeyError.noOwnerKey }
        // Already dead (the owner revoked it by hand, or rotated with every
        // grant): nothing left but to forget it. A check that could not be
        // made throws, and the slot is kept for another try.
        guard try await gallery.verdict(channelId: key.channelId, token: key.grant.token).valid else {
            KeychainHelper.delete(key: key.slot)
            return
        }
        let id: String
        if let known = key.grant.id {
            id = known
        } else {
            // A slot from before ids were kept. Revoke the derived id only if
            // the channel lists it; never a guess.
            let derived = Self.grantId(ofToken: key.grant.token)
            let grants = try await mcp.listTokens(channelId: key.channelId, token: owner)
            guard grants.contains(where: { $0.id == derived && $0.role == .viewer }) else {
                throw RevokeScreenKeyError.unknownGrant
            }
            id = derived
        }
        try await mcp.revokeToken(channelId: key.channelId, token: owner, id: id,
                                  label: Self.screenKeyLabel(screen), approved: true)
        KeychainHelper.delete(key: key.slot)
    }

    /// The sealed viewer key to send with a push, or nil when none is needed
    /// (a public channel) or held (no key: the screen shows its gate).
    ///
    /// A screen only ever gets a VIEWER key. A viewer key this phone holds is
    /// sent as is. An owner mints one per screen, labelled with it, so a lost
    /// TV is one revoke away; it is kept, checked before each use, and
    /// re-minted if the owner revoked it. An editor key is never sent.
    func sealedViewerKey(channelId: String, for screen: PairedScreen) async throws -> String? {
        guard let (plan, held) = await keyPlan(channelId: channelId, for: screen) else { return nil }
        let viewerKey: String
        switch plan {
        case .skip:
            return nil
        case .editorKey:
            throw ScreenKeyError.editorKey
        case .needsRepair:
            throw ScreenKeyError.needsRepair(screen.kind.label)
        case .send(.viewer):
            viewerKey = held
        case .send:
            viewerKey = try await screenViewerKey(channelId: channelId, owner: held, for: screen)
        }
        guard let publicKey = screen.publicKey else { throw ScreenKeyError.needsRepair(screen.kind.label) }
        return try PairKeySeal.seal(token: viewerKey, to: publicKey, deviceId: screen.deviceId, channelId: channelId)
    }

    /// What a push of this channel owes this screen, and the key this phone
    /// holds for it. nil when no key could be involved. Mints and sends
    /// nothing.
    private func keyPlan(channelId: String, for screen: PairedScreen) async -> (plan: ScreenKeyPlan, held: String)? {
        // Only a TV is handed a key: a Mac or Linux screen never gives a
        // public key, and uses the key stored on it (its own keyring or key
        // file). Ruled out before any network call.
        guard screen.kind == .appleTV,
              let role = role(for: channelId), let held = self.token(for: channelId) else { return nil }
        // The wall knows a channel's access once it has loaded; before that
        // (a push at launch), the channel's own word on the key does.
        let access: String?
        if let known = channels.first(where: { $0.id == channelId })?.access {
            access = known
        } else {
            access = (try? await gallery.verdict(channelId: channelId, token: held))?.access
        }
        return (Self.screenKeyPlan(kind: screen.kind, isPrivate: access == "private",
                                   held: role, hasPublicKey: screen.publicKey != nil), held)
    }

    /// The viewer key this phone minted for one screen: the kept one while
    /// the server still takes it, else a new one. One check-or-mint per
    /// screen and channel at a time, so two pushes at once share one grant
    /// rather than each minting (a channel holds 32).
    private func screenViewerKey(channelId: String, owner held: String, for screen: PairedScreen) async throws -> String {
        let slot = Self.screenViewerKeyKey(deviceId: screen.deviceId, channelId: channelId)
        if let running = screenKeyMints[slot] { return try await running.value }
        let label = Self.screenKeyLabel(screen)
        let task = Task { [gallery, mcp] () async throws -> String in
            // A check that could not be made (network, 429, 5xx) throws and
            // fails the push; only the server's `valid: false` re-mints.
            if let kept = Self.loadScreenGrant(slot: slot),
               try await gallery.verdict(channelId: channelId, token: kept.token).valid {
                return kept.token
            }
            let minted = try await mcp.createToken(channelId: channelId, token: held, role: .viewer, label: label)
            // An unkept key is not sent: the next push could not find it and
            // would mint yet another. Its id is kept with it, so unpairing
            // the screen can revoke it (`unpair(_:revokeKeys:)`).
            let grant = ScreenGrant(id: minted.id, token: minted.token)
            guard KeychainHelper.save(key: slot, value: Self.encodeScreenGrant(grant)) else {
                throw ScreenKeyError.notStored
            }
            return minted.token
        }
        screenKeyMints[slot] = task
        defer { screenKeyMints[slot] = nil }
        return try await task.value
    }

    /// What a push of a channel owes a screen, keywise. Pure, so the rules are
    /// tested without a Keychain or a server.
    enum ScreenKeyPlan: Equatable {
        /// Send nothing: a public channel, no key held, or not a TV.
        case skip
        /// Seal a viewer key: the one held (`.viewer`), or one minted for
        /// this screen (`.owner`).
        case send(ChannelRole)
        /// The TV was paired before it gave a public key.
        case needsRepair
        /// Only an editor key is held, and a screen never gets one.
        case editorKey
    }

    nonisolated static func screenKeyPlan(kind: PairedScreen.Kind, isPrivate: Bool,
                                          held: ChannelRole?, hasPublicKey: Bool) -> ScreenKeyPlan {
        guard isPrivate, let held, kind == .appleTV else { return .skip }
        if held == .editor { return .editorKey }
        return hasPublicKey ? .send(held) : .needsRepair
    }

    /// Push to every paired screen. Only the `-push` debug launch argument
    /// uses it now: what you tap sends to `castTargets`, the screens you chose
    /// last. Returns how many screens accepted it.
    @discardableResult
    func pushToAllScreens(channelId: String) async -> Int {
        await push(channelId: channelId, sceneId: nil, to: pairedScreens.map(\.deviceId))
    }

    // MARK: The screens you send to

    static let castScreensKey = "cast.lastScreens"

    /// The screens a send goes to unless you pick others: the ones you chose
    /// in "Send to screens" last time, minus any since unpaired. Every paired
    /// screen only when none of those is left — the first send, or after the
    /// remembered ones were all removed. Before this, every sheet opened with
    /// every screen ticked and every one-tap "Play" button lit them all.
    var castTargets: [String] {
        Self.castTargets(remembered: UserDefaults.standard.stringArray(forKey: Self.castScreensKey) ?? [],
                         paired: pairedScreens.map(\.deviceId))
    }

    nonisolated static func castTargets(remembered: [String], paired: [String]) -> [String] {
        RemoteSnapshot.targets(remembered: remembered, paired: paired)
    }

    /// Remember a choice of screens for the next send. An empty choice is not
    /// a choice (the sheet won't send to nobody), so it's ignored.
    func rememberCastScreens(_ deviceIds: [String]) {
        guard !deviceIds.isEmpty else { return }
        UserDefaults.standard.set(deviceIds, forKey: Self.castScreensKey)
        // The widgets and Control Center send to the same screens.
        refreshRemoteSnapshot()
    }

    /// What a one-tap "Play on …" button calls the screens it will light:
    /// the screen's name for one ("Apple TV"), "all screens" when it's every
    /// paired screen, else "2 screens".
    var castTargetsName: String {
        let targets = castTargets
        if targets.count == 1, let screen = pairedScreens.first(where: { $0.deviceId == targets[0] }) {
            return pairedScreens.count == 1 ? "your screen" : screen.kind.label
        }
        return targets.count == pairedScreens.count ? "all screens" : "\(targets.count) screens"
    }

    /// The one-tap send: to the screens you chose last (`castTargets`).
    @discardableResult
    func pushToCastScreens(channelId: String) async -> Int {
        await push(channelId: channelId, sceneId: nil, to: castTargets)
    }

    /// Push to the chosen screens at once. Returns how many accepted.
    @discardableResult
    func push(channelId: String, sceneId: Int?, to deviceIds: [String], quiet: Bool = false) async -> Int {
        let screens = pairedScreens.filter { deviceIds.contains($0.deviceId) }
        var delivered = 0
        await withTaskGroup(of: Bool.self) { group in
            for screen in screens {
                group.addTask { await self.push(channelId: channelId, sceneId: sceneId, to: screen, quiet: quiet) }
            }
            for await ok in group where ok { delivered += 1 }
        }
        return delivered
    }

    // MARK: Sync — screens that follow what this device is watching

    /// Screens that can follow: Linux restarts its viewer process on every
    /// push, so a swipe-by-swipe follow would respawn it each time. It still
    /// takes one-off sends.
    func canSync(_ screen: PairedScreen) -> Bool { screen.kind != .linux }

    /// Start (or retarget) sync: the chosen screens follow the feed from now
    /// on, starting with what is on screen.
    func startSync(_ deviceIds: [String], channelId: String, sceneId: Int?) {
        syncTargets = deviceIds.filter { id in pairedScreens.contains { $0.deviceId == id && canSync($0) } }
        lastSynced = nil
        pendingSync = nil
        syncFollow(channelId: channelId, sceneId: sceneId, immediately: true)
    }

    func stopSync() {
        syncTargets = []
        syncTask?.cancel()
        syncTask = nil
        lastSynced = nil
        pendingSync = nil
    }

    var isSyncing: Bool { !syncTargets.isEmpty }

    /// The feed settled on something new. Coalesced: a burst of swipes sends
    /// only where you stop, and the same thing twice is sent once.
    func syncFollow(channelId: String, sceneId: Int?, immediately: Bool = false) {
        guard isSyncing else { return }
        let target = SyncTarget(channelId: channelId, sceneId: sceneId)
        if target == lastSynced {
            // Back on what the screens already show: drop a send still
            // waiting for a swipe to settle, or they follow the abandoned
            // swipe (A, then B, then A inside 450 ms sent B). A send already
            // under way is the one for this target; leave it to finish.
            if pendingSync != nil {
                syncTask?.cancel()
                syncTask = nil
                pendingSync = nil
            }
            return
        }
        syncTask?.cancel()
        pendingSync = target
        syncTask = Task { @MainActor [weak self] in
            if !immediately { try? await Task.sleep(for: .milliseconds(450)) }
            guard let self, !Task.isCancelled, self.isSyncing else { return }
            self.pendingSync = nil
            self.lastSynced = target
            _ = await self.push(channelId: channelId, sceneId: sceneId, to: self.syncTargets, quiet: true)
        }
    }

    /// Refresh every screen's channel + last-seen stamp, concurrently. The
    /// Screens tab polls this so the online dots stay live while it's open.
    func refreshScreenStatuses() async {
        let screens = pairedScreens
        guard !screens.isEmpty else { return }
        await withTaskGroup(of: (String, PairStatus?).self) { group in
            for screen in screens {
                guard let token = token(forScreen: screen.deviceId) else { continue }
                group.addTask { [pairClient] in
                    (screen.deviceId, try? await pairClient.status(pairToken: token))
                }
            }
            for await (deviceId, status) in group {
                guard let status,
                      let index = pairedScreens.firstIndex(where: { $0.deviceId == deviceId })
                else { continue }
                pairedScreens[index].channelId = status.channelId
                pairedScreens[index].lastSeenAt = status.lastSeenAt
            }
        }
        savePairedScreens()
    }
}

/// The questions a pairing link asks. A value, so tests answer them without
/// an alert on screen.
@MainActor
struct PairLinkPrompt {
    typealias ShareKey = @MainActor (_ screen: PairedScreen, _ channelName: String) async -> Bool

    /// Pair with the screen showing this code?
    var pair: @MainActor (_ code: String) async -> Bool
    /// Give that screen a viewer key for this private channel?
    var shareKey: ShareKey
    /// The link paired nothing, and why.
    var failed: @MainActor (_ message: String) async -> Void

    static let alerts = PairLinkPrompt(
        pair: { code in
            await MCPConfirmPrompt.ask(title: pairTitle(code: code), message: pairMessage, action: "Pair")
        },
        shareKey: { screen, channelName in
            await MCPConfirmPrompt.ask(title: shareTitle(screen, channelName: channelName),
                                       message: shareMessage(screen, channelName: channelName),
                                       action: "Share", cancel: "Don't share")
        },
        failed: { message in
            await MCPConfirmPrompt.tell(title: "Couldn't pair", message: message)
        })

    static func pairTitle(code: String) -> String { "Pair with the screen showing \(code)?" }

    static var pairMessage: String {
        "This \(ThisDevice.noun) will be able to choose what that screen plays. "
            + "Pair only if you can see this code on your screen now. "
            + "If it is set to one of your private channels, you'll be asked before it gets a key."
    }

    static func shareTitle(_ screen: PairedScreen, channelName: String) -> String {
        "Share “\(channelName)” with \(AppState.screenKeyLabel(screen))?"
    }

    static func shareMessage(_ screen: PairedScreen, channelName: String) -> String {
        "The \(screen.kind.label) you just paired is set to your private channel “\(channelName)”. "
            + "Sharing gives it a viewer key: it can watch the channel, not change it."
    }
}

#if DEBUG
extension AppState {
    /// QA affordance for `-seed-screens`: one paired screen per platform,
    /// with the Linux one stale so the offline state is visible too.
    func seedDemoScreens() {
        let now = Int(Date().timeIntervalSince1970 * 1000)
        pairedScreens = [
            PairedScreen(deviceId: "demo-appletv-0001", channelId: "aurora-drift",
                         pairedAt: Date(), lastSeenAt: now),
            PairedScreen(deviceId: "mac-demo-0002", channelId: "lobby",
                         pairedAt: Date(), lastSeenAt: now),
            PairedScreen(deviceId: "linux-demo-0003", channelId: nil,
                         pairedAt: Date(), lastSeenAt: now - 600_000),
        ]
        savePairedScreens()
    }
}
#endif

/// What a syncing screen was last sent: a channel, and a pinned scene or live.
struct SyncTarget: Equatable {
    let channelId: String
    let sceneId: Int?
}


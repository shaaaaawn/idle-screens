import Foundation

enum VJError: LocalizedError {
    case noToken(channelId: String)
    case tokenDeclined(channelId: String)
    case noScene(channelId: String)
    case tokenNotStored
    case lesserKey(held: ChannelRole, offered: ChannelRole)

    var errorDescription: String? {
        switch self {
        case .noToken(let channelId): "No capability token stored for '\(channelId)'"
        case .tokenDeclined(let channelId): "Token declined by '\(channelId)'"
        case .noScene(let channelId): "'\(channelId)' has no scene to mix in yet"
        case .tokenNotStored: "The token was verified but couldn't be saved to your Keychain."
        case .lesserKey(let held, let offered):
            "You're already \(held.label) here. This key is only \(offered.label), so it wasn't swapped in."
        }
    }
}

extension AppState {
    func token(for channelId: String) -> String? {
        store.token(for: channelId)
    }

    /// What this device may do on a channel — from the key it holds for it.
    /// The server-confirmed role wins; the key's prefix covers entries stored
    /// before roles existed. nil means no key: you are just watching.
    func role(for channelId: String) -> ChannelRole? {
        guard let token = store.token(for: channelId) else { return nil }
        return credentials.first { $0.channelId == channelId }?.role
            ?? ChannelRole.hint(fromToken: token)
    }

    /// Holding a key is not the same as being able to steer: a viewer key
    /// opens a private channel and changes nothing on it.
    func canEdit(_ channelId: String) -> Bool { role(for: channelId)?.canEdit == true }
    func canAdminister(_ channelId: String) -> Bool { role(for: channelId)?.canAdminister == true }

    /// Create (claim) a new channel. Returns the capability token so the UI can
    /// show it exactly once — it is also stored in the Keychain immediately.
    /// A starter saver goes on air right away: a freshly created channel must
    /// never be dead air the user is left to figure out.
    @discardableResult
    func createChannel(label: String, tags: [String]) async throws -> String {
        try requireTerms()
        isWorking = true
        defer { isWorking = false }
        let created = try await mcp.createChannel(label: label, tags: tags)
        let credential = ChannelCredential(
            channelId: created.channelId,
            label: label.isEmpty ? created.channelId : label,
            createdAt: Date(),
            role: .owner
        )
        credentials.append(credential)
        store.save(credentials)
        // A discarded failure here is the worst outcome: the channel exists on
        // the server and is listed as yours, but nothing can ever steer it.
        if !store.setToken(created.token, for: created.channelId) {
            vjError = "Couldn't save this channel's token to your Keychain. Copy it now — you'll need it to steer this channel."
        }
        await publishStarter(to: created.channelId)
        return created.token
    }

    /// Best-effort: put something beautiful on air immediately after creation.
    /// Failure is silent — the channel still exists and the deck still works.
    private func publishStarter(to channelId: String) async {
        await loadSavers()
        let preferred = ["warp", "starfield", "aquarium", "toasters"]
        let starter = preferred.compactMap { id in savers.first { $0.id == id } }.first
            ?? savers.randomElement()
        guard let starter else { return }
        try? await publish(saver: starter, to: channelId)
    }

    /// Fork any channel's current scene into a new channel you own. This is
    /// the fastest path from "I like that" to "I can steer it" — the server
    /// does it atomically and hands back the token, so there's no window
    /// where the channel exists but isn't yours.
    @discardableResult
    func remix(_ sourceChannelId: String, label: String? = nil) async throws -> ChannelCredential {
        isWorking = true
        defer { isWorking = false }
        let source = channels.first { $0.id == sourceChannelId }
        let name = label?.isEmpty == false
            ? label!
            : "\(source?.displayLabel ?? sourceChannelId) remix"
        // A viewer key on a private source authorizes the read; a public
        // source needs none, and `token(for:)` is nil when we hold nothing.
        try requireTerms()
        let created = try await mcp.remixChannel(sourceChannelId: sourceChannelId, label: name,
                                                 token: token(for: sourceChannelId))
        let credential = ChannelCredential(
            channelId: created.channelId, label: name, createdAt: Date(), role: .owner)
        credentials.append(credential)
        store.save(credentials)
        if !store.setToken(created.token, for: created.channelId) {
            vjError = "Couldn't save the remix's token to your Keychain."
        }
        await loadGallery()
        return credential
    }

    /// Adopt another channel's current scene onto one you already own —
    /// "mix": keep the channel (and its viewers/screens), change what plays.
    func adoptScene(from sourceChannelId: String, into channelId: String) async throws {
        let token = try requireToken(for: channelId)
        isWorking = true
        defer { isWorking = false }
        guard let spec = await rawSpec(of: sourceChannelId) else {
            throw VJError.noScene(channelId: sourceChannelId)
        }
        try await mcp.publishSpec(
            channelId: channelId, token: token, spec: spec,
            seed: Self.randomSeed(),
            intent: "user mixed in the scene from \(sourceChannelId) on the \(mcp.identity.surface) app")
    }

    /// The source channel's spec verbatim, read from its `/state` at the tap
    /// — what it shows now, not when its tile was drawn — and published as
    /// THAT, not a re-encoded SpecSubset (which would drop every field the
    /// native renderer happens not to read). If the read fails, the copy the
    /// wall already holds.
    private func rawSpec(of channelId: String) async -> JSONValue? {
        guard let fresh = try? await details.fetchNow(channelId) else {
            return channels.first { $0.id == channelId }?.rawSpec
        }
        return fresh.rawSpec
    }

    /// Add a channel created elsewhere. The token is verified against
    /// `/c/:id/verify` before anything is persisted.
    func addExistingChannel(channelId: String, token: String) async throws {
        isWorking = true
        defer { isWorking = false }
        let verdict = try await gallery.verdict(channelId: channelId, token: token)
        guard verdict.valid else { throw VJError.tokenDeclined(channelId: channelId) }
        // The server's word, not the prefix's: the prefix is a hint for logs.
        let role = verdict.role ?? ChannelRole.hint(fromToken: token)
        // A better key for a channel already on the ring replaces the old
        // one; a lesser key must not quietly demote you. Compare against
        // the role actually in effect — for a pre-role entry that's the
        // old token's prefix hint, not the (nil) stored role field.
        // (`self.` is required here: the local `role` below would
        // otherwise shadow the `role(for:)` method of the same name.)
        // A refused key is no key at all: a lesser one that works may
        // replace it (the private gate's "Add a new key"). Checked before
        // `credentials` is indexed, so no suspension sits between the
        // lookup and the write.
        if credentials.contains(where: { $0.channelId == channelId }),
           let held = self.role(for: channelId), let role, role < held {
            var heldWorks = false
            if let current = store.token(for: channelId) {
                heldWorks = try await gallery.verdict(channelId: channelId, token: current).valid
            }
            if heldWorks { throw VJError.lesserKey(held: held, offered: role) }
        }
        // Before `credentials` changes, which redraws "Your channels".
        if verdict.access == "public" { keyringPublicIds.insert(channelId) } else { keyringPublicIds.remove(channelId) }
        if let index = credentials.firstIndex(where: { $0.channelId == channelId }) {
            // Store the replacement token before the role metadata that
            // describes it — a failed Keychain write must not leave the
            // credential list claiming a role for a token we don't hold.
            guard store.setToken(token, for: channelId) else {
                throw VJError.tokenNotStored
            }
            credentials[index].role = role
            store.save(credentials)
        } else {
            guard store.setToken(token, for: channelId) else {
                throw VJError.tokenNotStored
            }
            // Use the channel's public label when the gallery knows it —
            // "velvet-meadow-fc / velvet-meadow-fc" rows read as broken.
            let label = channels.first { $0.id == channelId }?.displayLabel ?? channelId
            credentials.append(ChannelCredential(channelId: channelId, label: label,
                                                 createdAt: Date(), role: role))
            store.save(credentials)
        }
        // A private channel is on no listing: the key is what puts it on the
        // wall, so put it there now rather than on the next refresh.
        if verdict.access == "private", !hidden.isHidden(channelId), !channels.contains(where: { $0.id == channelId }) {
            let label = credentials.first { $0.channelId == channelId }?.label ?? channelId
            if let row = await gallery.fetchPrivateChannel(channelId: channelId, label: label) {
                channels.append(row)
            }
        }
    }

    func removeChannel(_ credential: ChannelCredential) {
        // Added again later, it has to be read again: it may have closed since.
        keyringPublicIds.remove(credential.channelId)
        credentials.removeAll { $0.channelId == credential.channelId }
        store.save(credentials)
        store.removeToken(for: credential.channelId)
        PictureStore.shared.forget(credential.channelId)
    }

    /// Delete a channel on the server — owner key only — then forget it here:
    /// the key (and so every device it synced to), the wall's copy, and any
    /// page still warm. "Remove from this device" leaves the channel running;
    /// this is the one that ends it.
    func deleteChannel(_ credential: ChannelCredential) async throws {
        guard let token = store.token(for: credential.channelId) else {
            throw MissingKeyError(label: credential.label)
        }
        try await mcp.deleteChannel(channelId: credential.channelId, token: token)
        removeChannel(credential)
        channels.removeAll { $0.id == credential.channelId }
        if follows.isFollowing(credential.channelId) { _ = follows.toggle(credential.channelId) }
        WebScenePool.shared.drain(channelId: credential.channelId)
        PictureStore.shared.forget(credential.channelId)
    }

    // MARK: Deck operations

    func loadSavers() async {
        guard savers.isEmpty else { return }
        do {
            savers = try await mcp.listSavers()
        } catch {
            vjError = error.mcpDisplayText
        }
    }

    /// Publish a saver to the channel with a fresh random seed.
    func publish(saver: SaverInfo, to channelId: String) async throws {
        let token = try requireToken(for: channelId)
        try await mcp.publishScene(
            channelId: channelId,
            token: token,
            saverId: saver.id,
            seed: Self.randomSeed()
        )
    }

    /// Re-roll the channel's seed. Returns the new seed.
    @discardableResult
    func shuffleSeed(for channelId: String) async throws -> Int {
        let token = try requireToken(for: channelId)
        let seed = Self.randomSeed()
        try await mcp.setSeed(channelId: channelId, token: token, seed: seed)
        return seed
    }

    func setSleeping(_ sleeping: Bool, for channelId: String) async throws {
        let token = try requireToken(for: channelId)
        if sleeping {
            try await mcp.sleepChannel(channelId: channelId, token: token)
        } else {
            try await mcp.wakeChannel(channelId: channelId, token: token)
        }
    }

    /// Stop and show the terms if this device hasn't agreed to them yet.
    func requireTerms() throws {
        guard termsAccepted else {
            // Chosen once, here: a view that leaves or returns while the terms
            // are up must not move them.
            termsPromptGate = termsGates.last
            termsPromptShown = true
            throw TermsError.notAccepted
        }
    }

    enum TermsError: LocalizedError {
        case notAccepted
        var errorDescription: String? { "Agree to the terms to post — then try again." }
    }

    /// Flash ephemeral text over the channel — tag "vj", 4s on screen.
    func sendOverlay(_ text: String, to channelId: String) async throws {
        try requireTerms()
        let token = try requireToken(for: channelId)
        try await mcp.showOverlay(channelId: channelId, token: token, text: text, tag: "vj", ttl: 4000)
    }

    /// Public read-only state for the deck's status header.
    func fetchState(for channelId: String) async throws -> ChannelState {
        try await gallery.fetchState(channelId: channelId)
    }

    // MARK: Helpers

    private func requireToken(for channelId: String) throws -> String {
        guard let token = store.token(for: channelId) else {
            throw VJError.noToken(channelId: channelId)
        }
        return token
    }

    private static func randomSeed() -> Int {
        Int.random(in: 0...Int(Int32.max))
    }
}

/// Deleting needs the channel's key, and this device doesn't hold it.
struct MissingKeyError: LocalizedError {
    let label: String
    var errorDescription: String? { "The key for \(label) isn't on this device." }
}

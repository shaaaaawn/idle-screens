import SwiftUI

// glassCapsule / glassPanel live in Theme/Glass.swift — shared by the composer
// chrome and the pairing surfaces.

/// The composer: the channel's controls, one drag away from the scene.
///
/// Peeked (150pt) it's a transport strip — what's playing plus the two actions
/// you reach for mid-watch. Dragged up it becomes the full deck: swap the
/// scene, reseed, sleep, flash text. Channels you don't own show the same
/// surface with a single honest CTA — remix it and every control unlocks,
/// because the fork is yours.
struct ComposerSheet: View {
    let channelId: String
    let session: ChannelSession
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss

    @State private var overlayText = ""
    @State private var busy = false
    @State private var note: String?
    @State private var savingPreset = false
    @State private var presetName = ""

    private var canSteer: Bool { app.canEdit(channelId) }

    /// You created this channel, but there is no token behind it — a failed
    /// Keychain write, or a device that restored the list without the
    /// credentials. Without this state the app tells the OWNER of a channel
    /// "watching — remix to steer", which reads as "this was never yours".
    private var ownedButUnlocked: Bool {
        // "No key at all", not "can't steer": a viewer key is on the ring and
        // working, and must not be reported as missing.
        app.token(for: channelId) == nil && app.credentials.contains { $0.channelId == channelId }
    }

    private var steerStatus: String {
        switch app.role(for: channelId) {
        case .owner: return "yours — you can steer this"
        case .editor: return "you can steer this — shared with you"
        // The honest sentence for a viewer key: it is doing its job, and its
        // job is not steering. Not an error, so not red.
        case .viewer: return "view only — this key can't steer"
        case nil:
            return ownedButUnlocked ? "yours — token missing on this device"
                                    : "watching — remix to steer"
        }
    }

    var body: some View { composer.termsGate() }

    @ViewBuilder private var composer: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    transport
                    presetShelf
                    if canSteer {
                        sceneShelf
                        overlayRow
                    } else {
                        unownedCallout
                    }
                    if let note {
                        Text(note)
                            .font(.caption)
                            .foregroundStyle(Color.textSecondary)
                    }
                }
                .padding(20)
            }
            .background(Color.appBackground)
            .navigationTitle("compose")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .alert("Name this preset", isPresented: $savingPreset) {
                TextField("cozy evening", text: $presetName)
                    .textInputAutocapitalization(.never)
                Button("Save") { commitPreset() }
                Button("Cancel", role: .cancel) { }
            } message: {
                Text("The scene on air right now, saved under a name you can bring back.")
            }
        }
    }

    // MARK: Peek — what you see without dragging

    private var transport: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(session.sceneLabel ?? "no scene")
                    .font(.headline)
                    .foregroundStyle(Color.textPrimary)
                    .lineLimit(1)
                Text(steerStatus)
                    .font(.caption)
                    .foregroundStyle(ownedButUnlocked ? Color.appDanger : Color.textSecondary)
            }
            Spacer()
            if canSteer {
                action("shuffle") {
                    await attempt(done: "reseeded") { _ = try await app.shuffleSeed(for: channelId) }
                }
                action(session.sleeping ? "play.fill" : "pause.fill") {
                    let sleeping = !session.sleeping
                    await attempt(done: sleeping ? "paused" : "playing") {
                        try await app.setSleeping(sleeping, for: channelId)
                    }
                }
            }
        }
    }

    /// Run one write and say how it went in `note`. A refusal shows the
    /// server's own sentence (never swallowed); a confirmation the person
    /// declined shows nothing, because nothing happened.
    private func attempt(done: String?, _ op: () async throws -> Void) async {
        do {
            try await op()
            if let done { note = done }
        } catch where error.isMCPCancellation {
        } catch {
            note = error.mcpDisplayText
        }
    }

    private func action(_ icon: String, run: @escaping () async -> Void) -> some View {
        Button {
            busy = true
            Task {
                await run()
                busy = false
            }
        } label: {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(Color.appBackground)
                .frame(width: 42, height: 42)
                .background(Color.textPrimary, in: Circle())
        }
        .disabled(busy)
    }

    // MARK: Expanded

    /// Presets are the user's OWN saved moments, so they come before the
    /// catalogue of everyone else's channels. The server has been sending
    /// these on every state push all along.
    @ViewBuilder
    private var presetShelf: some View {
        if canSteer {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("your presets")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.textPrimary)
                    Spacer()
                    Button {
                        savingPreset = true
                        presetName = ""
                    } label: {
                        Label("Save this", systemImage: "bookmark")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color.textPrimary)
                    }
                    .disabled(!session.hasScene || busy)
                }

                if session.presets.isEmpty {
                    Text("Save a scene you like and it lands here, ready to bring back exactly as it looked.")
                        .font(.caption)
                        .foregroundStyle(Color.textTertiary)
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(session.presets, id: \.self) { name in
                                Button {
                                    recall(name)
                                } label: {
                                    Label(name, systemImage: "bookmark.fill")
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(Color.textPrimary)
                                        .padding(.horizontal, 13)
                                        .padding(.vertical, 9)
                                        .glassCapsule(shape: Capsule())
                                }
                                .disabled(busy)
                            }
                        }
                        .padding(.vertical, 1)
                    }
                }
            }
        }
    }

    private func recall(_ name: String) {
        guard let token = app.token(for: channelId) else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await app.mcp.recallScene(channelId: channelId, token: token, presetName: name)
                note = "recalled “\(name)”"
            } catch where error.isMCPCancellation {
            } catch {
                note = "couldn't recall “\(name)”: \(error.mcpDisplayText)"
            }
        }
    }

    private func commitPreset() {
        let name = presetName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, let token = app.token(for: channelId) else { return }
        savingPreset = false
        busy = true
        Task {
            defer { busy = false }
            do {
                try await app.mcp.savePreset(channelId: channelId, token: token, name: name)
                note = "saved “\(name)”"
            } catch where error.isMCPCancellation {
            } catch {
                note = "couldn't save “\(name)”: \(error.mcpDisplayText)"
            }
        }
    }

    private var sceneShelf: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("swap the scene")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.textPrimary)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 10) {
                    ForEach(app.channels.filter { MixSourcePreview.offered($0) && $0.id != channelId }) { channel in
                        Button {
                            busy = true
                            Task {
                                await attempt(done: "now playing \(channel.displayLabel)") {
                                    try await app.adoptScene(from: channel.id, into: channelId)
                                }
                                busy = false
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                MixSourcePreview(channel: channel)
                                    .frame(width: 96, height: 128)
                                    .clipShape(RoundedRectangle(cornerRadius: 9))
                                    .overlay {
                                        RoundedRectangle(cornerRadius: 9)
                                            .strokeBorder(Color.appBorder.opacity(0.5), lineWidth: 1)
                                    }
                                Text(channel.displayLabel)
                                    .font(.caption2)
                                    .foregroundStyle(Color.textSecondary)
                                    .lineLimit(1)
                                    .frame(width: 96, alignment: .leading)
                            }
                        }
                        .buttonStyle(.plain)
                        // Not until its scene is known: a classic saver was
                        // never offered, and this can't tell yet.
                        .disabled(busy || !channel.detailLoaded)
                    }
                }
            }
        }
    }

    private var overlayRow: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("flash a message")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.textPrimary)
            HStack(spacing: 10) {
                TextField("on every screen watching", text: $overlayText)
                    .autocorrectionDisabled()
                    .padding(11)
                    .background(Color.appSurface, in: RoundedRectangle(cornerRadius: 10))
                    .foregroundStyle(Color.textPrimary)
                Button("Send") {
                    // Cleared only once it sent: a terms prompt keeps the draft.
                    let text = overlayText
                    busy = true
                    Task {
                        await attempt(done: nil) {
                            try await app.sendOverlay(text, to: channelId)
                            if overlayText == text { overlayText = "" }
                        }
                        busy = false
                    }
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.appBackground)
                .padding(.horizontal, 16)
                .padding(.vertical, 11)
                .background(Color.textPrimary, in: Capsule())
                .disabled(overlayText.trimmingCharacters(in: .whitespaces).isEmpty || busy)
            }
        }
    }

    /// Not yours — one honest action rather than disabled controls.
    private var unownedCallout: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Remix to make it yours")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.textPrimary)
            Text("Forks this exact scene into a channel you control, so you can steer it without changing what anyone else is watching.")
                .font(.caption)
                .foregroundStyle(Color.textSecondary)
            Button {
                busy = true
                Task {
                    do {
                        let credential = try await app.remix(channelId)
                        note = "created \(credential.label) — steer it from Create"
                    } catch {
                        note = "couldn't remix: \(error.mcpDisplayText)"
                    }
                    busy = false
                }
            } label: {
                Label(busy ? "Remixing…" : "Remix this scene", systemImage: "arrow.triangle.branch")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.appBackground)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 13)
                    .background(Color.textPrimary, in: Capsule())
            }
            .disabled(busy)
        }
    }
}

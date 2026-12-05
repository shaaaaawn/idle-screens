import SwiftUI

/// 10-foot gallery: a cinematic hero, then the editorial shelves — the same
/// running order the web home page uses (see HomeSections).
struct ChannelGridView: View {
    @Environment(TVAppState.self) private var app
    /// Which card has focus, reported BY the cards. The grid owns no
    /// @FocusState: SwiftUI re-evaluates a focus state's owner on every move,
    /// which re-ran this whole body — every shelf, every card — per swipe.
    @State private var focus = FocusReport()
    /// The hero channel whose Report flow is open (hold Select on the hero).
    /// The channel itself, not "whoever is the hero now": a refresh that
    /// swaps the hero mid-report must not retarget the report or the hide.
    @State private var heroReport: PublicChannel?
    /// The hero's focus alone, so launch can land on it (defaultFocus needs a
    /// focus state). A Bool for one view changes only when focus enters or
    /// leaves the hero — not on every swipe through the shelves.
    @FocusState private var heroFocused: Bool

    /// Cards per row on the home wall.
    static let columnCount = 3

    /// One row of a shelf, identified by its first channel rather than its
    /// position, so a refresh that leaves a shelf's order alone keeps every row
    /// (and the focused card) in place. A refresh that shifts channels between
    /// rows rebuilds the rows it touched, and a focused card in one of them
    /// loses focus — the cost of one lazy stack of rows (see the body).
    struct Row: Identifiable {
        let index: Int
        let channels: [PublicChannel]
        var id: String { channels.first?.id ?? "row-\(index)" }
    }

    static func rows(of channels: [PublicChannel], columns: Int = columnCount) -> [Row] {
        stride(from: 0, to: channels.count, by: columns).enumerated().map { index, start in
            Row(index: index, channels: Array(channels[start..<min(start + columns, channels.count)]))
        }
    }

    /// The home screen's running order, shared with the web gallery.
    /// See HomeSections — the grouping and sort rules live there so the two
    /// surfaces cannot drift apart.
    private var layout: HomeSections.Layout {
        HomeSections.layout(channels: app.channels, categories: app.categories)
    }

    var body: some View {
        let _ = RenderProbe.hit("grid.body")
        // Computed once per body, not per reference: it groups and sorts the
        // whole gallery.
        let layout = self.layout
        // The grid never READS the focused id — only the backdrop and the two
        // cards whose focus changed do — so a remote swipe re-evaluates those,
        // not every shelf on the screen.
        NavigationStack {
            VStack(spacing: 0) {
                // Fixed header — kept out of the ScrollView so focus-driven
                // scrolling can never push it off screen.
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("idle screens")
                            .font(.tvDisplay)
                            .foregroundStyle(Color.textPrimary)
                        Text("ambient channels · \(app.channels.count) live")
                            .font(.tvSubtitle)
                            .foregroundStyle(Color.textSecondary)
                    }
                    Spacer()
                    // Settings lives in the top tab bar — no header chrome,
                    // so the grid is the only focus surface on this screen.
                }
                .padding(.horizontal, TV.gutter)
                .padding(.top, TV.headerTop)
                .padding(.bottom, TV.sectionGap / 2)

                GeometryReader { geo in
                    ScrollView {
                        // One lazy stack whose children are single rows, not a
                        // lazy grid per shelf: a shelf wholly below the fold
                        // had built no cards, so Down found nothing to move to
                        // and the wall stopped scrolling after the first shelf.
                        // A row is small enough that the next one is built
                        // before it is needed.
                        LazyVStack(alignment: .leading, spacing: 0) {
                            if app.channels.isEmpty, !app.isLoadingGallery {
                                ContentUnavailableView(
                                    "No channels",
                                    systemImage: "tv",
                                    description: Text(app.galleryError ?? "")
                                )
                            } else {
                                if let hero = layout.hero {
                                    Button {
                                        app.selectChannel(hero.id)
                                    } label: {
                                        // Cap at ~58% of the space left after the
                                        // tab bar + header so the whole hero —
                                        // scrim, label, pills — stays above the fold.
                                        HeroChannelCard(channel: hero, height: geo.size.height * 0.58)
                                    }
                                    .buttonStyle(.card)
                                    .focused($heroFocused)
                                    .onChange(of: heroFocused) { if heroFocused { focus.id = hero.id } }
                                    // Hold Select, as on every card below: the
                                    // biggest thing on screen must be reportable too.
                                    .contextMenu {
                                        Button { heroReport = hero } label: {
                                            Label("Report this channel…", systemImage: "flag")
                                        }
                                        Button(role: .destructive) { app.hideChannel(hero.id) } label: {
                                            Label("Hide this channel", systemImage: "eye.slash")
                                        }
                                    }
                                    .reportChannelFlow(isPresented: Binding(get: { heroReport != nil },
                                                                            set: { if !$0 { heroReport = nil } }),
                                                       channelLabel: (heroReport ?? hero).displayLabel,
                                                       report: { [target = heroReport ?? hero] in
                                                           try await app.reportChannel(target.id, reason: $0)
                                                       },
                                                       hide: { [target = heroReport ?? hero] in
                                                           app.hideChannel(target.id)
                                                       })
                                }

                                ForEach(layout.sections) { section in
                                    ShelfHeader(title: section.title, subtitle: section.subtitle)
                                        .padding(.top, TV.sectionGap)
                                        .padding(.bottom, TV.headerGap)
                                    ForEach(Self.rows(of: section.channels)) { row in
                                        CardRow(channels: row.channels, focusReport: focus)
                                            .padding(.top, row.index == 0 ? 0 : TV.rowGap)
                                    }
                                }
                            }

                        }
                        .padding(.horizontal, TV.gutter)
                        .padding(.bottom, TV.gutter)
                    }
                    .defaultFocus($heroFocused, true)
                }
            }
            .background(FocusBackdrop(focus: focus))
            .navigationDestination(isPresented: Binding(
                get: { app.selectedChannelId != nil && app.presentingSurface == .grid },
                set: { if !$0 { app.exitChannel() } }
            )) {
                ScreenSaverView()
                    // Fullscreen means fullscreen: no floating tab bar over
                    // the scene while watching.
                    .toolbar(.hidden, for: .tabBar)
                    .toolbar(.hidden, for: .navigationBar)
            }
        }
        .task {
            if app.channels.isEmpty { await app.loadGallery() }
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-probeswipes") { await probeSwipes() }
            #endif
        }
    }

    #if DEBUG
    /// Debug: while a UI test presses the remote, log what each focus change
    /// cost (draws and body evaluations since the previous one).
    private func probeSwipes() async {
        _ = RenderProbe.drain()
        var last = focus.id
        var moves = 0
        while moves < 40 {
            try? await Task.sleep(for: .milliseconds(50))
            guard focus.id != last else { continue }
            try? await Task.sleep(for: .milliseconds(450))    // let the move's work land
            let c = RenderProbe.drain()
            let line = c.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
            RenderProbe.log.notice("swipe \(moves) → \(focus.id ?? "-", privacy: .public) \(line, privacy: .public)")
            last = focus.id
            moves += 1
        }
    }
    #endif
}

// MARK: - Focus

/// The id of the focused card, as the cards report it. A reference the grid
/// hands down unchanged, so passing it never invalidates anything; only the
/// views that read `id` (the backdrop) follow focus.
@MainActor @Observable
final class FocusReport {
    var id: String?
}

// MARK: - Backdrop

/// The focused channel drives an ambient billboard behind the grid — its
/// scene, blurred and dimmed, so browsing feels like previewing. Its own view
/// so that following focus re-evaluates this, not the grid.
///
/// On the sprite tier (pre-4K boxes) it is a flat tint of the channel's key
/// colour instead: a 90 pt full-screen blur, crossfaded on every focus move,
/// is GPU work an A8/A10X cannot do while the grid scrolls — remote swipes
/// lagged on the home screen.
private struct FocusBackdrop: View {
    @Environment(TVAppState.self) private var app
    let focus: FocusReport

    var body: some View {
        let _ = RenderProbe.hit("backdrop.body")
        let focusedId = focus.id
        let focused = app.channels.first { $0.id == focusedId }
        let cheap = app.lightweightGallery
        ZStack {
            Color.appBackground
            if let focused {
                Group {
                    if cheap {
                        LinearGradient(colors: [Self.keyColor(of: focused).opacity(0.22), .clear],
                                       startPoint: .top, endPoint: .bottom)
                    } else {
                        Group {
                            if let spec = focused.spec {
                                ScenePreviewView(spec: spec, fallbackSeed: focused.id)
                            } else if let kind = ClassicSaverKind.supported(id: focused.classicSaverId),
                                      let tier = app.classicRenderTier {
                                // Static frame: the billboard is blurred to 90pt, so
                                // animating it would cost frames nobody can see.
                                ClassicSaverView(kind: kind,
                                                 seed: ClassicSaverKind.seed(forChannel: focused.id),
                                                 tier: tier,
                                                 live: false,
                                                 params: focused.classicParams)
                            } else {
                                ProceduralChannelArt(channelId: focused.id)
                            }
                        }
                        .blur(radius: 90)
                        .opacity(0.26)
                    }
                }
                .id(focused.id)
                .transition(.opacity)
            }
            // Keep legibility: darken toward the reading areas.
            LinearGradient(colors: [.black.opacity(0.42), .black.opacity(0.18)],
                           startPoint: .top, endPoint: .bottom)
        }
        .animation(.easeInOut(duration: cheap ? 0.3 : 0.6), value: focusedId)
        .ignoresSafeArea()
    }

    /// A channel's key colour: its scene's ground, else a classic saver's
    /// signature, else the app's own violet.
    static func keyColor(of channel: PublicChannel) -> Color {
        if let hex = channel.spec?.background?.primaryColor { return Color(hex: hex) }
        switch channel.classicSaverId {
        case "metaquarium": return Color(red: 0.05, green: 0.35, blue: 0.40)
        case "warp": return Color(red: 0.35, green: 0.40, blue: 0.85)
        case "rainstorm": return Color(red: 0.30, green: 0.45, blue: 0.60)
        default: return .appPrimary
        }
    }
}

// MARK: - Sections

private struct ShelfHeader: View {
    let title: String
    var subtitle: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.tvShelfTitle)
                .foregroundStyle(Color.textPrimary)
            if let subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.tvSubtitle)
                    .foregroundStyle(Color.textSecondary)
            }
        }
    }
}

/// One row of up to three cards, each a third of the width — a short last
/// row keeps its cards the same size as the rows above.
private struct CardRow: View {
    let channels: [PublicChannel]
    /// Where the focused card reports itself, to drive the grid's billboard.
    var focusReport: FocusReport?

    var body: some View {
        HStack(alignment: .top, spacing: TV.columnGap) {
            ForEach(channels) { channel in
                ChannelCard(channel: channel,
                            focusReport: focusReport)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ForEach(channels.count..<ChannelGridView.columnCount, id: \.self) { _ in
                Color.clear.frame(maxWidth: .infinity, maxHeight: 0)
            }
        }
    }
}

// MARK: - Card

/// A poster button with its caption BELOW it, deliberately outside the
/// button. `.card` paints its own chrome behind whatever it wraps, so a
/// label containing the text drew a slab of it across the poster's bottom
/// edge — the single worst artifact on the grid. Keeping the button to the
/// artwork also means focus lifts the poster alone, which is the Apple TV
/// lockup: image moves, text stays put.
struct ChannelCard: View {
    @Environment(TVAppState.self) private var app
    let channel: PublicChannel
    /// Told when this card gains focus (the grid's billboard follows it).
    var focusReport: FocusReport? = nil
    /// Which surface is pushing the player, so backing out returns here.
    var surface: TVAppState.ChannelSurface = .grid

    /// This card's own focus. A shared focus state read here made every card
    /// on screen re-evaluate on every remote swipe; this one changes for the
    /// two cards a move actually touches.
    @FocusState private var isFocused: Bool
    @State private var showReport = false

    var body: some View {
        let _ = RenderProbe.hit("card.body")
        VStack(alignment: .leading, spacing: TV.captionGap) {
            Button {
                app.selectChannel(channel.id, from: surface)
            } label: {
                ChannelPoster(channel: channel)
            }
            .buttonStyle(.card)
            .focused($isFocused)
            .onChange(of: isFocused) { if isFocused { focusReport?.id = channel.id } }
            .accessibilityLabel(accessibilityLabel)
            // Hold Select: the remote's long-press, where tvOS keeps the rare
            // actions — the same Report and Hide the player has on Play/Pause.
            .contextMenu {
                Button { showReport = true } label: {
                    Label("Report this channel…", systemImage: "flag")
                }
                Button(role: .destructive) { app.hideChannel(channel.id) } label: {
                    Label("Hide this channel", systemImage: "eye.slash")
                }
            }
            .reportChannelFlow(isPresented: $showReport, channelLabel: channel.displayLabel,
                               report: { try await app.reportChannel(channel.id, reason: $0) },
                               hide: { app.hideChannel(channel.id) })

            caption
        }
    }

    /// Title block. The focused card's caption comes up to full strength and
    /// the rest sit back — the row reads as one selection, not twelve equal
    /// labels competing at 10 feet.
    private var caption: some View {
        // A TV card is a poster and a name. Tags, agent, model and age are web
        // detail; from the couch they are noise. Only a live signal stays.
        VStack(alignment: .leading, spacing: 6) {
            Text(channel.displayLabel)
                .font(.tvCardTitle)
                .foregroundStyle(Color.textPrimary.opacity(isFocused ? 1 : 0.72))
                .lineLimit(1)
            status
        }
        .animation(TV.focusAnimation, value: isFocused)
        // The caption belongs to the poster above it; VoiceOver reads the
        // button's label instead of these fragments.
        .accessibilityHidden(true)
    }

    @ViewBuilder private var status: some View {
        if channel.sleeping ?? false {
            Label("sleeping", systemImage: "moon.zzz.fill")
                .font(.tvMeta)
                .foregroundStyle(Color.textSecondary.opacity(0.8))
        } else if let viewers = channel.viewers, viewers > 0 {
            HStack(spacing: 8) {
                Circle()
                    .fill(Color.appAccent)
                    .frame(width: 10, height: 10)
                Text(viewers == 1 ? "1 watching" : "\(viewers) watching")
            }
            .font(.tvMeta)
            .foregroundStyle(Color.textSecondary)
        } else {
            // No signal still holds the line, so every row in the grid is the
            // same height whether or not any card in it is being watched.
            Text(" ").font(.tvMeta)
        }
    }

    private var accessibilityLabel: String {
        var parts = [channel.displayLabel]
        if channel.sleeping ?? false {
            parts.append("sleeping")
        } else if let viewers = channel.viewers, viewers > 0 {
            parts.append(viewers == 1 ? "1 watching" : "\(viewers) watching")
        }
        return parts.joined(separator: ", ")
    }
}

/// The artwork alone — everything the focus engine lifts, and nothing else.
struct ChannelPoster: View {
    @Environment(TVAppState.self) private var app
    let channel: PublicChannel

    var body: some View {
        ZStack {
            // Priority: live native scene (the product promise; rendered on a
            // virtual 1080p canvas so it's an exact miniature of fullscreen)
            // → native classic port → web thumb → deterministic art.
            if let spec = channel.spec,
               app.effectiveTier == .t3 || app.effectiveTier == .t2 {
                ScenePreviewView(spec: spec, fallbackSeed: channel.id, live: false,
                                 entityBudget: app.lightweightGallery
                                    ? app.renderClass.previewEntityBudget
                                    : SpecSubset.Budget.preview.entities)
                    // Belt-and-suspenders: if the preview's canvas layer ever
                    // drops out (system layer eviction renders it
                    // transparent), designed art shows — never a black tile.
                    // Where every canvas is CPU work, the scene's own ground
                    // colour does that job without a second canvas per tile.
                    .background {
                        if app.lightweightGallery {
                            Color(hex: spec.background?.primaryColor ?? "0A0A0F")
                        } else {
                            ProceduralChannelArt(channelId: channel.id)
                        }
                    }
            } else if let kind = ClassicSaverKind.supported(id: channel.classicSaverId),
                      let tier = app.classicRenderTier {
                // Classic savers have no schema spec — poster them from the
                // native port (one static frame, same seed as the fullscreen
                // view) rather than the server thumb, which is usually black.
                let still = ClassicPosterImage(kind: kind,
                                               seed: ClassicSaverKind.seed(forChannel: channel.id),
                                               params: channel.classicParams,
                                               tier: tier)
                if kind.prefersServerThumb {
                    // The server's render of the real 3D tank once it has one; the
                    // native still meanwhile and on a 404.
                    ThumbImage(url: app.gallery.thumbURL(for: channel.id)) { still }
                } else {
                    still
                }
            } else {
                ThumbImage(url: app.gallery.thumbURL(for: channel.id)) {
                    ProceduralChannelArt(channelId: channel.id)
                }
            }

            if channel.sleeping ?? false {
                // Sleeping is a state worth seeing at a glance, so say it on
                // the artwork rather than only in the caption below.
                Color.black.opacity(0.55)
                Image(systemName: "moon.zzz.fill")
                    .font(.system(.title3))
                    .foregroundStyle(.white.opacity(0.85))
            }
        }
        .frame(maxWidth: .infinity)
        .aspectRatio(16.0 / 9.0, contentMode: .fit)
        // The listing is slim: the scene this draws is fetched as the poster
        // shows, and lands in `channel` when it does.
        .onAppear { app.wantDetail(channel) }
        .onDisappear { app.unwantDetail(channel.id) }
        .clipped()
        .clipShape(RoundedRectangle(cornerRadius: TV.cardRadius))
    }
}

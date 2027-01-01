import SwiftUI

/// What has focus in the player. Hidden controls park focus on an invisible
/// full-screen button (`catcher`) so Select, the arrows and Back always land
/// somewhere — a player with nothing focusable hands Back to the system and
/// the app quits.
enum PlayerFocus: Hashable {
    case catcher, scrubber, mode, more
    case tab(PlayerPanelTab)
    case card(String)
    case report, hide
}

/// The tabs a swipe down opens, as in Apple's own player (Info, Episodes…).
enum PlayerPanelTab: String, CaseIterable, Hashable {
    case info, scenes, channels

    var title: String {
        switch self {
        case .info: "Info"
        case .scenes: "Scenes"
        case .channels: "Channels"
        }
    }
}

extension TVAppState.PlayMode {
    var title: String {
        switch self {
        case .live: "Live"
        case .replay: "Replay"
        case .shuffle: "Shuffle"
        }
    }

    var symbol: String {
        switch self {
        case .live: "dot.radiowaves.left.and.right"
        case .replay: "clock.arrow.circlepath"
        case .shuffle: "shuffle"
        }
    }
}

// MARK: - Controls (Select / swipe up)

/// The transport, laid out the way the TV app lays out its own: title and
/// subtitle over a soft fade, round buttons on the right, the bar along the
/// bottom. Focus starts on the bar, where Left/Right step scenes.
struct PlayerControlsView: View {
    @Environment(TVAppState.self) private var app
    let title: String
    let subtitle: String
    var focus: FocusState<PlayerFocus?>.Binding
    let onScrubberMove: (MoveCommandDirection) -> Void
    let onReport: () -> Void
    let onHide: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            Spacer(minLength: 0)
            HStack(alignment: .bottom, spacing: 40) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(title)
                        .font(.tvScreenTitle)
                        .lineLimit(1)
                    if !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.tvSubtitle)
                            .foregroundStyle(.white.opacity(0.78))
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                HStack(spacing: 24) {
                    modeMenu
                    moreMenu
                }
            }
            scrubber
            // The panel below (Info · Scenes · Channels) needs a cue, not a
            // caption: a bare chevron says "swipe down" without words.
            Image(systemName: "chevron.down")
                .font(.tvMeta)
                .foregroundStyle(.white.opacity(0.5))
                .frame(maxWidth: .infinity)
                .accessibilityLabel("Swipe down for Info, Scenes and Channels")
        }
        .foregroundStyle(.white)
        .padding(.horizontal, TV.gutter)
        .padding(.bottom, 48)
        .background(alignment: .bottom) {
            LinearGradient(colors: [.black.opacity(0), .black.opacity(0.55), .black.opacity(0.82)],
                           startPoint: .top, endPoint: .bottom)
                .frame(height: 480)
                .allowsHitTesting(false)
        }
        .ignoresSafeArea()
    }

    private var modeMenu: some View {
        Menu {
            Picker("Watch", selection: Binding(get: { app.playMode },
                                               set: { app.setPlayMode($0) })) {
                ForEach(TVAppState.PlayMode.allCases, id: \.self) { mode in
                    Label(mode.title, systemImage: mode.symbol).tag(mode)
                }
            }
            .pickerStyle(.inline)
            Text("This channel's scenes, \(Int(TVAppState.sceneHoldSeconds / 60)) min each")
        } label: {
            Image(systemName: app.playMode.symbol)
                .font(.system(.title3, weight: .semibold))
                .frame(width: 56, height: 56)
                .foregroundStyle(focus.wrappedValue == .mode ? .black : .white)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.circle)
        .focused(focus, equals: .mode)
        .accessibilityLabel("Watching: \(app.playMode.title)")
        .accessibilityIdentifier("player-mode")
    }

    private var moreMenu: some View {
        Menu {
            Button(action: onReport) { Label("Report this channel…", systemImage: "flag") }
            Button(role: .destructive, action: onHide) { Label("Hide this channel", systemImage: "eye.slash") }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(.title3, weight: .semibold))
                .frame(width: 56, height: 56)
                .foregroundStyle(focus.wrappedValue == .more ? .black : .white)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.circle)
        .focused(focus, equals: .more)
        .accessibilityLabel("More")
        .accessibilityIdentifier("player-more")
    }

    private var scrubber: some View {
        Button {
            app.togglePause()
        } label: {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                ScrubberBar(mode: app.playMode, timeline: app.timeline,
                            stops: app.historyStops.count, paused: app.modePaused,
                            loading: app.modeLoading,
                            nextSceneAt: app.nextSceneAt, now: context.date)
            }
        }
        .buttonStyle(ScrubberButtonStyle())
        .focused(focus, equals: .scrubber)
        .onMoveCommand(perform: onScrubberMove)
        .accessibilityIdentifier("player-scrubber")
    }
}

/// No platter and no lift: the bar itself thickens when focused, as the
/// system scrubber does.
private struct ScrubberButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
    }
}

private struct ScrubberBar: View {
    @Environment(\.isFocused) private var isFocused
    let mode: TVAppState.PlayMode
    let timeline: TVAppState.Timeline
    let stops: Int
    let paused: Bool
    let loading: Bool
    let nextSceneAt: Date?
    let now: Date

    var body: some View {
        VStack(spacing: 14) {
            bar
                .frame(height: isFocused ? 16 : 10)
                .animation(TV.focusAnimation, value: isFocused)
            HStack {
                Text(PlayerChrome.modeLine(mode: mode, timeline: timeline, stops: stops,
                                           loading: loading))
                    .foregroundStyle(.white.opacity(0.78))
                Spacer()
                trailing
            }
            .font(.tvMeta)
        }
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }

    /// 0…1 through the scene on screen, from the mode's countdown.
    private var fraction: Double {
        guard let nextSceneAt else { return paused ? 0.5 : 0 }
        let left = nextSceneAt.timeIntervalSince(now)
        return Swift.min(1, Swift.max(0, 1 - left / TVAppState.sceneHoldSeconds))
    }

    @ViewBuilder private var bar: some View {
        switch mode {
        case .replay where stops > 1 && stops <= 60:
            // One segment per scene, oldest on the left.
            let current: Int = { if case .past(let i) = timeline { return stops - 1 - i }; return 0 }()
            HStack(spacing: 6) {
                ForEach(0..<stops, id: \.self) { k in
                    Capsule()
                        .fill(.white.opacity(0.28))
                        .overlay(alignment: .leading) {
                            GeometryReader { geo in
                                Capsule()
                                    .fill(.white.opacity(0.92))
                                    .frame(width: k < current ? geo.size.width
                                           : k == current ? geo.size.width * fraction : 0)
                            }
                        }
                }
            }
        case .live:
            Capsule().fill(.white.opacity(timeline == .held ? 0.45 : 0.92))
        default:
            Capsule()
                .fill(.white.opacity(0.28))
                .overlay(alignment: .leading) {
                    GeometryReader { geo in
                        Capsule().fill(.white.opacity(0.92)).frame(width: geo.size.width * fraction)
                    }
                }
        }
    }

    @ViewBuilder private var trailing: some View {
        if mode == .live {
            if timeline == .held {
                Text("HELD")
                    .font(.system(.caption, weight: .bold))
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .background(.white.opacity(0.2), in: RoundedRectangle(cornerRadius: 8))
            } else if timeline == .live {
                // Only while actually following: a phone's push or an earlier
                // scene in Live mode is not live, and the mode line says so.
                Text("LIVE")
                    .font(.system(.caption, weight: .bold))
                    .kerning(1.2)
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .background(Color(red: 0.9, green: 0.28, blue: 0.3), in: RoundedRectangle(cornerRadius: 8))
            }
        } else if paused {
            Label("Paused", systemImage: "pause.fill").foregroundStyle(.white.opacity(0.85))
        } else if let nextSceneAt {
            Text("\(PlayerChrome.countdown(nextSceneAt.timeIntervalSince(now))) left")
                .monospacedDigit()
                .foregroundStyle(.white.opacity(0.78))
        }
    }
}

// MARK: - Panel (swipe down)

/// Info · Scenes · Channels, sliding up over the bottom of the picture.
struct PlayerPanelView: View {
    @Environment(TVAppState.self) private var app
    @Binding var tab: PlayerPanelTab
    var focus: FocusState<PlayerFocus?>.Binding
    let onPlayStop: (Int) -> Void
    let onLive: () -> Void
    let onChannel: (String) -> Void
    let onReport: () -> Void
    let onHide: () -> Void
    let onCloseUp: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 32) {
            HStack(spacing: 16) {
                ForEach(PlayerPanelTab.allCases, id: \.self) { t in
                    Button { tab = t } label: {
                        Text(t.title).foregroundStyle(ink(.tab(t)))
                    }
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .focused(focus, equals: .tab(t))
                        .opacity(tab == t ? 1 : 0.75)
                        .accessibilityIdentifier("panel-tab-\(t.rawValue)")
                }
                Spacer()
                Text(trailingNote)
                    .font(.tvMeta)
                    .foregroundStyle(.white.opacity(0.55))
            }
            .focusSection()
            .onMoveCommand { if $0 == .up { onCloseUp() } }

            Group {
                switch tab {
                case .info: info
                case .scenes: scenes
                case .channels: channels
                }
            }
            .focusSection()
            .frame(height: 330, alignment: .top)
        }
        .foregroundStyle(.white)
        .padding(.horizontal, TV.gutter)
        .padding(.top, 44)
        .padding(.bottom, 40)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            LinearGradient(colors: [.black.opacity(0.35), .black.opacity(0.85), .black.opacity(0.92)],
                           startPoint: .top, endPoint: .bottom)
                .background(.ultraThinMaterial.opacity(0.6))
                .ignoresSafeArea()
        }
        .onChange(of: focus.wrappedValue) {
            if case .tab(let t) = focus.wrappedValue, t != tab { tab = t }
        }
        .task { await app.loadHistoryForPanel() }
    }

    /// A focused button turns near-white, and the panel's white words with it.
    private func ink(_ button: PlayerFocus) -> Color { focus.wrappedValue == button ? .black : .white }

    private var channel: PublicChannel? { app.channels.first { $0.id == app.selectedChannelId } }

    private var trailingNote: String {
        switch tab {
        case .info: return ""
        case .scenes: return app.modeLoading && app.historyStops.isEmpty ? "Loading…" : ""
        case .channels: return "More in \(shelf.title)"
        }
    }

    // Scenes: Live first, then the past, newest to oldest — Left is older,
    // the same way Left steps on the bar.
    private var scenes: some View {
        ScrollView(.horizontal) {
            LazyHStack(alignment: .top, spacing: TV.columnGap) {
                if let channel {
                    lockup(id: "live", title: channel.posterTitle,
                           meta: "Live", accent: true,
                           marker: app.timeline == .live || app.timeline == .held ? "PLAYING" : nil,
                           action: onLive) {
                        ChannelPoster(channel: channel, captioned: false)
                    }
                }
                ForEach(Array(app.historyStops.enumerated()), id: \.element.id) { i, stop in
                    lockup(id: "scene-\(stop.sceneId)", title: PlayerChrome.sceneTitle(stop.event),
                           meta: nil, accent: false,
                           marker: app.timeline == .past(i) ? "PLAYING" : nil,
                           action: { onPlayStop(i) }) {
                        PastSceneStill(channelId: app.selectedChannelId ?? "", sceneId: stop.sceneId)
                    }
                }
            }
            .padding(.vertical, 24)
        }
        .scrollClipDisabled()
        .reportsScrolling()
    }

    private var shelf: (title: String, channels: [PublicChannel]) {
        PlayerChrome.shelf(for: app.selectedChannelId, channels: app.channels, categories: app.categories)
    }

    private var channels: some View {
        ScrollView(.horizontal) {
            LazyHStack(alignment: .top, spacing: TV.columnGap) {
                ForEach(shelf.channels) { other in
                    lockup(id: "channel-\(other.id)", title: other.displayLabel,
                           meta: nil, accent: false, marker: nil,
                           action: { onChannel(other.id) }) {
                        ChannelPoster(channel: other, captioned: false)
                    }
                }
            }
            .padding(.vertical, 24)
        }
        .scrollClipDisabled()
    }

    private var info: some View {
        HStack(alignment: .top, spacing: 64) {
            VStack(alignment: .leading, spacing: 14) {
                Text(infoTitle)
                    .font(.tvShelfTitle)
                    .lineLimit(1)
                if let about = infoAbout {
                    Text(about)
                        .font(.tvBody)
                        .foregroundStyle(.white.opacity(0.8))
                        .lineLimit(3)
                }
                Text(infoCredits)
                    .font(.tvMeta)
                    .foregroundStyle(.white.opacity(0.6))
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(spacing: 16) {
                Button(action: onReport) {
                    Label("Report this channel…", systemImage: "flag").foregroundStyle(ink(.report))
                }
                    .focused(focus, equals: .report)
                Button(role: .destructive, action: onHide) { Label("Hide this channel", systemImage: "eye.slash") }
                    .focused(focus, equals: .hide)
            }
            .frame(width: 520)
        }
        .padding(.top, 12)
    }

    private var pastEvent: ChannelEvent? {
        guard case .past(let i) = app.timeline, app.historyStops.indices.contains(i) else { return nil }
        return app.historyStops[i].event
    }

    private var infoTitle: String {
        if let pastEvent { return app.pastScene?.label ?? PlayerChrome.sceneTitle(pastEvent) }
        return channel?.posterTitle ?? (app.selectedChannelId ?? "")
    }

    /// Why the scene exists, in the agent's own words, when the history has
    /// them. A bare "published X (seed N)" says nothing the title doesn't.
    private var infoAbout: String? {
        guard let text = pastEvent?.intent?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return nil }
        return text
    }

    private var infoCredits: String {
        var parts: [String?] = []
        if let pastEvent {
            parts = [SteerLine.namedActor(pastEvent.actor), pastEvent.model, pastEvent.harness.map { "via \($0)" },
                     "aired " + SteerLine.ago(Int(pastEvent.at))]
        } else if let channel {
            parts = [PlayerChrome.creditLine(for: channel)]
        }
        if let viewers = app.viewers, viewers > 0 { parts.append(viewers == 1 ? "1 watching" : "\(viewers) watching") }
        return parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// An Apple TV lockup: the artwork is the button and lifts; the caption
    /// stays put underneath.
    private func lockup<Art: View>(id: String, title: String, meta: String?, accent: Bool,
                                   marker: String?, action: @escaping () -> Void,
                                   @ViewBuilder art: () -> Art) -> some View {
        VStack(alignment: .leading, spacing: TV.captionGap) {
            Button(action: action) {
                art()
                    .frame(width: 400, height: 225)
                    .clipped()
                    .overlay(alignment: .bottomLeading) {
                        if let marker {
                            Text(marker)
                                .font(.system(.caption2, weight: .bold))
                                .kerning(1.2)
                                .padding(.horizontal, 10).padding(.vertical, 4)
                                .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                                .padding(14)
                        }
                    }
            }
            .buttonStyle(.card)
            .focused(focus, equals: .card(id))
            .accessibilityLabel(title)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.tvCardTitle)
                    .lineLimit(1)
                if let meta {
                    Text(meta)
                        .font(.tvMeta)
                        .foregroundStyle(accent ? Color(red: 1, green: 0.56, blue: 0.58) : .white.opacity(0.6))
                        .lineLimit(1)
                }
            }
            .frame(width: 400, alignment: .leading)
            .accessibilityHidden(true)
        }
    }
}

// MARK: - Banner (controls hidden)

/// What changed, while nothing else is on screen: a scene change in Replay
/// or Shuffle, a pause, a hold. Top right, like a system notification.
struct PlayerBanner: View {
    let kicker: String
    let title: String
    let symbol: String

    var body: some View {
        HStack(spacing: 20) {
            Image(systemName: symbol)
                .font(.system(.title3, weight: .semibold))
                .frame(width: 64, height: 64)
                .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 16))
            VStack(alignment: .leading, spacing: 4) {
                Text(kicker)
                    .font(.tvKicker)
                    .kerning(1.6)
                    .foregroundStyle(.white.opacity(0.65))
                    .lineLimit(1)
                Text(title)
                    .font(.tvCardTitle)
                    .lineLimit(1)
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 26)
        .padding(.vertical, 20)
        .frame(maxWidth: 640, alignment: .leading)
        .glassPanel(shape: RoundedRectangle(cornerRadius: 26))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("player-banner")
    }
}

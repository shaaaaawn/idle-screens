import SwiftUI
import UIKit

/// The Channels tab, built for finding something: search, a chip row of
/// categories and filters, and a tag list; a rail of tall posters; then each
/// category two-by-two, in the web home page's running order (`HomeSections`);
/// then the way into all of them. Every poster is a still of the channel;
/// at most one card animates, and only after scrolling has stopped.
struct GalleryView: View {
    @Environment(\.deviceScale) private var scale
    @Environment(AppState.self) private var app
    @State private var query = ""
    @State private var gridWidth: CGFloat = 390
    @State private var filter: ChannelBrowse.Filter = .all
    /// A category chip. Separate from `filter` because categories come from the
    /// server's shelves, not from a rule over the channel list.
    @State private var sectionId: String?
    @State private var pickingTag = false

    /// Shelves are for wandering; the moment you ask for something specific
    /// — a search, a chip — you get one flat grid of answers instead.
    private var isBrowsingShelves: Bool {
        filter == .all && sectionId == nil && query.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private var results: [PublicChannel] {
        let pool = sectionId.flatMap { id in allSections.first { $0.id == id }?.channels } ?? app.channels
        let filtered = ChannelBrowse.apply(filter, to: pool, following: app.follows.followed)
        guard !query.trimmingCharacters(in: .whitespaces).isEmpty else { return filtered }
        return ChannelSearch.results(query: query, channels: filtered, categories: app.categories)
    }

    private var filters: [ChannelBrowse.Filter] {
        var list: [ChannelBrowse.Filter] = [.live, .fresh]
        if !app.follows.followed.isEmpty { list.append(.following) }
        list.append(.remixable)
        return list
    }

    var body: some View {
        let _ = RenderProbe.hit("wall")
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 28) {
                    if !app.channels.isEmpty { filterBar }
                    if isBrowsingShelves {
                        shelvesContent
                    } else {
                        resultsGrid
                    }
                }
                .padding(.vertical, 8)
                // Measured behind the stack, not in it: a zero-height probe as
                // a row still costs a row's spacing.
                .background {
                    GeometryReader { geo in Color.clear.preference(key: GridWidthKey.self, value: geo.size.width) }
                }
            }
            .reportsScrolling()
            .onChange(of: ScrollActivity.shared.isScrolling) { _, moving in
                if moving { GalleryAutoplay.shared.scrolling() }
                else { GalleryAutoplay.shared.stopped() }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: "Channels, tags, artists, models")
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .background(Color.appBackground)
            .overlay {
                // First run has no cache: never show a bare black screen.
                if app.channels.isEmpty {
                    if app.isLoadingGallery {
                        ProgressView()
                            .tint(.appPrimary)
                            .controlSize(.large)
                    } else {
                        ContentUnavailableView {
                            Label("No channels", systemImage: "tv")
                        } description: {
                            Text(app.galleryError ?? "Pull to refresh.")
                        }
                    }
                }
            }
            .onPreferenceChange(GridWidthKey.self) { gridWidth = $0 }
            .navigationTitle("Channels")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { pickingTag = true } label: { Label("Tags", systemImage: "tag") }
                        .disabled(app.channels.isEmpty)
                }
            }
            .sheet(isPresented: $pickingTag) {
                TagPicker(tags: ChannelBrowse.tagCounts(in: app.channels), selected: selectedTag) { tag in
                    // The whole library, whatever chip was on: the counts in
                    // the list are the library's.
                    sectionId = nil
                    filter = tag.map { .tag($0) } ?? .all
                }
            }
            .refreshable { await app.loadGallery() }
        }
        .task {
            if app.channels.isEmpty { await app.loadGallery() }
        }
    }

    // MARK: Browse

    @ViewBuilder
    private var shelvesContent: some View {
        // Tall, because that is the shape you watch in. The curated channel
        // leads, then what you follow, what is being watched, what is newest —
        // one rail doing the work the banner, "Following" and "Watching now"
        // rows each did a third of.
        // Yours first: the channels you hold a key for, before anything you
        // are merely watching.
        // A slider, not a grid: every channel you own in one swipeable row,
        // so a long keyring doesn't push the rest of the page down.
        if !yours.isEmpty {
            YourChannelsRail(channels: yours, cardWidth: gridCardWidth)
        }
        if !onNow.isEmpty {
            // Untitled at the top of the page; under "Your channels" it needs
            // a name, or it reads as more of yours.
            OnNowRail(channels: onNow, title: yours.isEmpty ? nil : "On now")
        }
        // Four of each category at once, two by two: you can compare them
        // without dragging a strip sideways, and "All N" opens the rest.
        let totals = Dictionary(allSections.map { ($0.id, $0.channels.count) }, uniquingKeysWith: { a, _ in a })
        let shelves = self.shelves
        ForEach(Array(shelves.enumerated()), id: \.element.id) { index, shelf in
            SectionGrid(shelf: shelf, total: totals[shelf.id] ?? shelf.channels.count, columns: gridColumns, cardWidth: gridCardWidth)
                // The pictures of the next two shelves, before the thumb
                // reaches them.
                .onAppear {
                    PictureStore.shared.prefetch(shelves.dropFirst(index + 1).prefix(2)
                        .flatMap { $0.channels.prefix(gridColumns * 2) }, from: app.gallery)
                }
        }
        if !app.channels.isEmpty {
            NavigationLink {
                ShelfGridView(title: "All channels", initial: app.channels)
            } label: {
                Text("All \(app.channels.count) channels")
                    .font(.headline)
                    .foregroundStyle(Color.appBackground)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Color.textPrimary, in: Capsule())
            }
            .buttonStyle(.plain)
            .padding(.horizontal, DeviceScale.margin(scale))
            .padding(.bottom, 16)
            .accessibilityIdentifier("all-channels")
        }
    }

    private var gridColumns: Int { GalleryGrid.columns(width: gridWidth, scale: scale) }
    private var gridCardWidth: CGFloat { GalleryGrid.cardWidth(width: gridWidth, columns: gridColumns, scale: scale) }

    /// Every shelf, hero included — the chips filter the real category, not
    /// the version with the billboard channel taken out.
    private var allSections: [HomeSection] {
        HomeSections.build(channels: app.channels, categories: app.categories)
    }

    /// Every channel this device holds a key for, newest activity first. A
    /// private or unlisted channel is not in the public list, so it gets a
    /// stand-in card (its name, and the server's thumb) rather than vanishing.
    private var yours: [PublicChannel] {
        let byId = Dictionary(app.channels.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let owned = app.credentials.map { credential in
            byId[credential.channelId]
                ?? PublicChannel(channelId: credential.channelId, label: credential.label,
                                 tags: nil, viewers: nil,
                                 access: app.keyringPublicIds.contains(credential.channelId) ? "public" : nil)
        }
        return owned.sorted { ($0.lastEventAt ?? 0) > ($1.lastEventAt ?? 0) }
    }

    /// Never repeats a channel already in "Your channels" just above it (see
    /// `ChannelFeed.onNow`).
    private var onNow: [PublicChannel] {
        ChannelFeed.onNow(lead: [heroChannel].compactMap { $0 }, following: following,
                          watchedNow: watchedNow,
                          latest: ChannelFeed.latestFirst(app.channels) { app.token(for: $0.id) != nil },
                          owned: Set(yours.map(\.id)))
    }


    private var watchedNow: [PublicChannel] {
        Array(ChannelBrowse.apply(.live, to: app.channels, following: []).prefix(12))
    }

    private var selectedTag: String? {
        if case .tag(let tag) = filter { tag } else { nil }
    }

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip("All", selected: filter == .all && sectionId == nil) {
                    filter = .all
                    sectionId = nil
                }
                if let selectedTag {
                    chip("#\(selectedTag)", selected: true) { filter = .all }
                }
                ForEach(allSections) { section in
                    chip(section.title, selected: sectionId == section.id) {
                        sectionId = sectionId == section.id ? nil : section.id
                    }
                }
                ForEach(filters) { item in
                    chip(item.title, selected: item == filter) {
                        filter = item == filter ? .all : item
                    }
                }
            }
            .padding(.horizontal, DeviceScale.margin(scale))
        }
    }

    private func chip(_ title: String, selected: Bool,
                      action: @escaping () -> Void) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.2)) { action() }
        } label: {
            Text(title)
            .font(.footnote.weight(.semibold))
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .foregroundStyle(selected ? Color.appBackground : Color.textPrimary)
            .background(selected ? Color.textPrimary : Color.appSurface, in: Capsule())
            .overlay { Capsule().strokeBorder(Color.appBorder.opacity(selected ? 0 : 0.6), lineWidth: 1) }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder
    private var resultsGrid: some View {
        let found = results
        if found.isEmpty {
            ContentUnavailableView {
                Label("Nothing matches", systemImage: "magnifyingglass")
            } description: {
                Text(query.isEmpty ? "No channels here right now." : "No channel, tag, artist or model matches “\(query)”.")
            } actions: {
                Button("Show everything") { query = ""; filter = .all; sectionId = nil }
            }
            .padding(.top, 40)
        } else {
            VStack(alignment: .leading, spacing: 12) {
                Text(found.count == 1 ? "1 channel" : "\(found.count) channels")
                    .font(.caption)
                    .foregroundStyle(Color.textSecondary)
                    .padding(.horizontal, DeviceScale.margin(scale))
                let columns = gridColumns
                let width = gridCardWidth
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(width), spacing: GalleryGrid.spacing, alignment: .top), count: columns),
                          alignment: .leading, spacing: GalleryGrid.spacing) {
                    ForEach(found) { channel in
                        ChannelCard(channel: channel, width: width, peers: found)
                            .onAppear { PictureStore.shared.prefetch(after: channel, in: found, from: app.gallery) }
                    }
                }
                .padding(.horizontal, DeviceScale.margin(scale))
            }
        }
    }

    // MARK: Curation

    /// `default` is the channel the product curates nightly to represent
    /// itself, so it leads — a billboard that changes identity between visits
    /// teaches nobody what this place is. When `default` isn't in the payload,
    /// the fallback reads listing fields only: scenes load as tiles appear, so
    /// a pick made from them would change mid-scroll.
    private var heroChannel: PublicChannel? {
        if let curated = app.channels.first(where: { $0.id == "default" }) {
            return curated
        }
        let featured = app.channels.filter { $0.tags?.contains("featured") == true }
        let pool = featured.isEmpty ? app.channels : featured
        return pool.max { Self.standing($0) < Self.standing($1) }
    }

    /// Awake first, then watched, then lately steered.
    private static func standing(_ channel: PublicChannel) -> (Int, Int, Int) {
        (channel.sleeping == true ? 0 : 1, channel.viewers ?? 0, channel.lastEventAt ?? 0)
    }

    /// The same running order as the web home and the Apple TV — Featured,
    /// Evals, the curated categories, Latest, then the tail — from the one
    /// shared builder. The phone used to bucket by each channel's first tag,
    /// which produced shelves the website has never had.
    private var following: [PublicChannel] {
        app.follows.channels(in: app.channels) { app.token(for: $0.id) != nil }
    }

    /// `build`'s sections cover every channel, so without this the billboard
    /// channel would also turn up as a card in whichever shelf claims it
    /// (Featured, Latest, Other, …). Drop it there — dropping the section
    /// entirely if it was the shelf's only channel.
    private var shelves: [HomeSection] {
        let built = HomeSections.build(channels: app.channels, categories: app.categories)
        guard let heroId = heroChannel?.id else { return built }
        // Category shelves must keep `HomeSections.build`'s own minimum after
        // the hero is pulled out, or a category that had exactly the minimum
        // stranded 1-2 cards as a shelf. Featured/Evals/Latest/Other are
        // allowed to run thin by design (e.g. a single new arrival), so only
        // drop those when the hero removal empties them entirely.
        let categoryIds = Set(app.categories.map { $0.id })
        return built.compactMap { section in
            let channels = section.channels.filter { $0.id != heroId }
            let minimum = categoryIds.contains(section.id) ? HomeSections.minimumPerShelf : 1
            guard channels.count >= minimum else { return nil }
            return HomeSection(id: section.id, title: section.title, subtitle: section.subtitle,
                               ownedTags: section.ownedTags, channels: channels)
        }
    }
}

// MARK: - On now

/// The top of the page: tall live tiles, the shape of the feed they open.
private struct OnNowRail: View {
    @Environment(\.deviceScale) private var scale
    let channels: [PublicChannel]
    var title: String? = nil
    @Environment(AppState.self) private var app
    /// Kept after the reason dialog closes: the "hide it too?" alert that
    /// follows still needs to know which channel it is about.
    @State private var reportTarget: PublicChannel?
    @State private var showReport = false

    var body: some View {
        let target = reportTarget
        VStack(alignment: .leading, spacing: 12) {
            if let title {
                Text(title)
                    .font(.brand(21, relativeTo: .title3))
                    .foregroundStyle(Color.textPrimary)
                    .padding(.horizontal, DeviceScale.margin(scale))
                    .accessibilityAddTraits(.isHeader)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 10) {
                    ForEach(channels) { channel in
                        NavigationLink(destination: ChannelFeedView(channels: channels, start: channel.id, showsBack: true,
                                              onRefresh: { await app.loadGallery() })) {
                            tile(channel)
                        }
                        .buttonStyle(.plain)
                        .contextMenu { CardMenu(channel: channel) { reportTarget = channel; showReport = true } }
                        .onAppear { PictureStore.shared.prefetch(after: channel, in: channels, count: 3, from: app.gallery) }
                    }
                }
                .padding(.horizontal, DeviceScale.margin(scale))
            }
            .reportsScrolling()
        }
        .reportChannelFlow(isPresented: $showReport,
                           channelLabel: target?.displayLabel ?? "",
                           report: { reason in
                               guard let target else { return }
                               try await app.gallery.reportChannel(channelId: target.id, reason: reason)
                           },
                           hide: { if let target { app.hideChannel(target.id) } })
    }

    private func tile(_ channel: PublicChannel) -> some View {
        Poster(channel: channel, size: .feature)
            .frame(width: 204 * scale, height: 306 * scale)
            .overlay(alignment: .topTrailing) { CardFollowButton(channelId: channel.id) }
    }
}

// MARK: - Your channels

/// The channels this phone holds a key for, as one horizontal row of poster
/// cards. Cards are a little narrower than the grid's so the next one peeks
/// in at the edge and the row reads as something to swipe.
private struct YourChannelsRail: View {
    @Environment(\.deviceScale) private var scale
    @Environment(AppState.self) private var app
    let channels: [PublicChannel]
    let cardWidth: CGFloat

    var body: some View {
        let width = (cardWidth * 0.82).rounded()
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Your channels")
                    .font(.brand(21, relativeTo: .title3))
                    .foregroundStyle(Color.textPrimary)
                Text(channels.count == 1 ? "1 channel" : "\(channels.count) channels")
                    .font(.caption)
                    .foregroundStyle(Color.textSecondary)
            }
            .padding(.horizontal, DeviceScale.margin(scale))
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)

            // Free scrolling, deliberately no snapping: with
            // `.scrollTargetBehavior(.viewAligned)` here, a pull to refresh
            // that started on this row left the whole Channels page stuck
            // ~75–130 pt down after the refresh (reproduced every time in the
            // simulator, 2026-11-17; gone with snapping off).
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: GalleryGrid.spacing) {
                    ForEach(channels) { channel in
                        ChannelCard(channel: channel, width: width, peers: channels)
                            .onAppear { PictureStore.shared.prefetch(after: channel, in: channels, count: 4, from: app.gallery) }
                    }
                }
                .padding(.horizontal, DeviceScale.margin(scale))
            }
            .reportsScrolling()
        }
    }
}

// MARK: - Category, two by two

private struct SectionGrid: View {
    @Environment(\.deviceScale) private var scale
    let shelf: HomeSection
    /// Every channel on the shelf, the one leading the page included: what
    /// "All N" opens.
    let total: Int
    let columns: Int
    let cardWidth: CGFloat

    var body: some View {
        // Whole rows only: a lone card on a row of four read as a mistake
        // on iPad. The rest stay one tap away behind "All N".
        let fit = min(shelf.channels.count, columns * 2)
        let shown = Array(shelf.channels.prefix(fit >= columns ? fit - fit % columns : fit))
        VStack(alignment: .leading, spacing: 12) {
            NavigationLink {
                ShelfGridView(title: shelf.title, subtitle: shelf.subtitle,
                              initial: shelf.channels, sectionId: shelf.id)
            } label: {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(shelf.title)
                            .font(.brand(21, relativeTo: .title3))
                            .foregroundStyle(Color.textPrimary)
                        if let subtitle = shelf.subtitle {
                            Text(subtitle).font(.caption).foregroundStyle(Color.textSecondary).lineLimit(1)
                        }
                    }
                    Spacer()
                    if total > shown.count {
                        HStack(spacing: 3) {
                            Text("All \(total)")
                            Image(systemName: "chevron.right").font(.caption2.weight(.bold))
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Color.textSecondary)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(total <= shown.count)

            LazyVGrid(columns: Array(repeating: GridItem(.fixed(cardWidth), spacing: GalleryGrid.spacing, alignment: .top),
                                     count: columns),
                      alignment: .leading, spacing: GalleryGrid.spacing) {
                ForEach(shown) { channel in
                    ChannelCard(channel: channel, width: cardWidth, peers: shelf.channels)
                }
            }
        }
        .padding(.horizontal, DeviceScale.margin(scale))
    }
}

// MARK: - A whole shelf

/// Everything in one category, or every channel there is, as a grid you can
/// sort and narrow to a tag — the answer to "show me all of these" that a
/// sideways row never gives. The website's All channels page.
private struct ShelfGridView: View {
    @Environment(\.deviceScale) private var scale
    let title: String
    var subtitle: String?
    /// The shelf as it was when you tapped through…
    let initial: [PublicChannel]
    /// …and the id to find it again after a refresh, since the page outlives
    /// the snapshot it was opened with. nil: every channel.
    var sectionId: String?
    @Environment(AppState.self) private var app
    @State private var picked: ChannelBrowse.Order?
    @State private var tag: String?
    @State private var pickingTag = false

    private var channels: [PublicChannel] {
        guard let sectionId else { return app.channels }
        return HomeSections.build(channels: app.channels, categories: app.categories)
            .first { $0.id == sectionId }?.channels ?? initial
    }

    /// Only a shelf has an order somebody chose for it.
    private var orders: [ChannelBrowse.Order] {
        ChannelBrowse.Order.allCases.filter { $0 != .curated || sectionId != nil }
    }

    private var order: Binding<ChannelBrowse.Order> {
        Binding(get: { picked ?? orders[0] }, set: { picked = $0 })
    }

    var body: some View {
        let all = channels
        let shown = ChannelBrowse.sorted(tag.map { ChannelBrowse.apply(.tag($0), to: all, following: []) } ?? all,
                                         by: order.wrappedValue)
        GeometryReader { geo in
            let columns = GalleryGrid.columns(width: geo.size.width, scale: scale)
            let width = GalleryGrid.cardWidth(width: geo.size.width, columns: columns, scale: scale)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let subtitle {
                        Text(subtitle)
                            .font(.subheadline)
                            .foregroundStyle(Color.textSecondary)
                    }
                    HStack(spacing: 10) {
                        Text(shown.count == 1 ? "1 channel" : "\(shown.count) channels")
                            .font(.footnote)
                            .foregroundStyle(Color.textSecondary)
                        if let tag {
                            Button { self.tag = nil } label: {
                                Label("#\(tag)", systemImage: "xmark")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(Color.appBackground)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 6)
                                    .background(Color.textPrimary, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Tagged \(tag). Show all tags")
                        }
                    }
                    LazyVGrid(columns: Array(repeating: GridItem(.fixed(width), spacing: GalleryGrid.spacing, alignment: .top),
                                             count: columns),
                              alignment: .leading, spacing: GalleryGrid.spacing) {
                        ForEach(shown) { channel in
                            ChannelCard(channel: channel, width: width, peers: shown)
                                .onAppear { PictureStore.shared.prefetch(after: channel, in: shown, from: app.gallery) }
                        }
                    }
                }
                .padding(.horizontal, DeviceScale.margin(scale))
                .padding(.vertical, 12)
            }
            .reportsScrolling()
        }
        .background(Color.appBackground.ignoresSafeArea())
        .refreshable { await app.loadGallery() }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { pickingTag = true } label: { Label("Tags", systemImage: "tag") }
                Menu {
                    Picker("Sort", selection: order) {
                        ForEach(orders) { Text($0.rawValue).tag($0) }
                    }
                } label: {
                    Label("Sort", systemImage: "arrow.up.arrow.down")
                }
            }
        }
        .sheet(isPresented: $pickingTag) {
            TagPicker(tags: ChannelBrowse.tagCounts(in: all), selected: tag) { tag = $0 }
        }
    }
}

/// Every tag with how many channels carry it, and a box to find one in.
private struct TagPicker: View {
    let tags: [(tag: String, count: Int)]
    let selected: String?
    /// The tag chosen; nil to stop narrowing.
    let onPick: (String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var shown: [(tag: String, count: Int)] {
        let words = ChannelSearch.normalize(query)
        return tags.filter { item in
            let tag = ChannelSearch.fold(item.tag)
            return words.allSatisfy(tag.contains)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if selected != nil {
                    Button("All tags") { pick(nil) }
                        .foregroundStyle(Color.textPrimary)
                        .houseRow()
                }
                ForEach(shown, id: \.tag) { item in
                    Button { pick(item.tag) } label: {
                        LabeledContent {
                            HStack(spacing: 10) {
                                Text("\(item.count)").monospacedDigit().foregroundStyle(Color.textSecondary)
                                if item.tag == selected {
                                    Image(systemName: "checkmark").foregroundStyle(Color.textPrimary)
                                }
                            }
                        } label: {
                            Text(item.tag).foregroundStyle(Color.textPrimary)
                        }
                    }
                    .accessibilityAddTraits(item.tag == selected ? .isSelected : [])
                    .houseRow()
                }
            }
            .overlay {
                if shown.isEmpty { ContentUnavailableView.search(text: query) }
            }
            .scrollContentBackground(.hidden)
            .background(Color.appBackground.ignoresSafeArea())
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find a tag")
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .navigationTitle("Tags")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func pick(_ tag: String?) {
        onPick(tag)
        dismiss()
    }
}

// MARK: - Poster card

/// A channel's poster, as the website draws it: the picture over the top four
/// fifths of a 2:3 card, and the words on the dark below it. Always dark: it
/// is artwork, in either appearance.
private struct Poster: View {
    let channel: PublicChannel
    var size: PosterCaption.Size = .card

    static let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)

    var body: some View {
        GeometryReader { geo in
            ChannelPreviewTile(channel: channel)
                .frame(width: geo.size.width, height: geo.size.height * 0.8)
                .clipped()
        }
        .background(Brand.posterGround)
        .overlay { PosterCaption(channel: channel, size: size) }
        .overlay(alignment: .topLeading) {
            if let viewers = channel.viewers, viewers > 0 {
                HStack(spacing: 5) {
                    Circle().fill(Color.appSuccess).frame(width: 6, height: 6)
                    Text("\(viewers)").font(.caption2.weight(.semibold)).monospacedDigit()
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(.black.opacity(0.55), in: Capsule())
                .padding(8)
            }
        }
        .clipShape(Self.shape)
        // Clipping hides the scene's overhang but still takes its taps, and a
        // landscape scene overhangs the poster beside it.
        .contentShape(Self.shape)
        .overlay { Self.shape.strokeBorder(.white.opacity(0.09), lineWidth: 1) }
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private var spoken: String {
        let words = channel.posterSpoken(credited: size == .feature)
        guard let viewers = channel.viewers, viewers > 0 else { return words }
        return words + ", \(viewers) watching"
    }
}

private struct ChannelCard: View {
    @Environment(\.deviceScale) private var scale
    @Environment(AppState.self) private var app
    let channel: PublicChannel
    let width: CGFloat
    /// The shelf this card sits in, so the viewer can page sideways through
    /// the row you actually entered from rather than the whole catalogue.
    var peers: [PublicChannel] = []
    @State private var showReport = false

    var body: some View {
        NavigationLink(destination: ChannelFeedView(
            channels: peers.isEmpty ? [channel] : peers, start: channel.id, showsBack: true,
                                          onRefresh: { await app.loadGallery() })) {
            Poster(channel: channel)
                .frame(width: width, height: width * 3 / 2)
                // Follow without leaving the wall: the cheapest "yes" in
                // the app, so it is one tap from every card.
                .overlay(alignment: .topTrailing) { CardFollowButton(channelId: channel.id) }
                // A trackpad pointer on iPad: the card lifts under it.
                .contentShape(.hoverEffect, Poster.shape)
                .hoverEffect(.lift)
        }
        .buttonStyle(.plain)
        .contextMenu {
            CardMenu(channel: channel) { showReport = true }
        }
        .reportChannelFlow(isPresented: $showReport, channelLabel: channel.displayLabel,
                           report: { reason in
                               try await app.gallery.reportChannel(channelId: channel.id, reason: reason)
                           },
                           hide: { app.hideChannel(channel.id) })
    }
}

private struct CardFollowButton: View {
    let channelId: String
    @Environment(AppState.self) private var app

    var body: some View {
        let following = app.follows.isFollowing(channelId)
        Button {
            let now = app.follows.toggle(channelId)
            UIImpactFeedbackGenerator(style: now ? .medium : .light).impactOccurred()
        } label: {
            Image(systemName: following ? "checkmark" : "plus")
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(following ? Color.black : Color.white)
                .frame(width: 26, height: 26)
                .background(following ? Color.white : Color.black.opacity(0.55), in: Circle())
                .contentTransition(.symbolEffect(.replace))
                // A 26pt dot with a 44pt target.
                .padding(9)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(following ? "Following. Unfollow" : "Follow")
    }
}

private struct CardMenu: View {
    let channel: PublicChannel
    let onReport: () -> Void
    @Environment(AppState.self) private var app

    var body: some View {
        let following = app.follows.isFollowing(channel.id)
        Button { _ = app.follows.toggle(channel.id) } label: {
            Label(following ? "Unfollow" : "Follow", systemImage: following ? "star.slash" : "star")
        }
        if !app.pairedScreens.isEmpty {
            Button { Task { await app.pushToCastScreens(channelId: channel.id) } } label: {
                Label("Play on \(app.castTargetsName)", systemImage: "play.tv")
            }
        }
        ShareLink(item: app.gallery.viewerURL(for: channel.id)) {
            Label("Share", systemImage: "square.and.arrow.up")
        }
        Divider()
        Button(action: onReport) {
            Label("Report channel…", systemImage: "flag")
        }
        Button(role: .destructive) { app.hideChannel(channel.id) } label: {
            Label("Hide this channel", systemImage: "eye.slash")
        }
    }
}

/// The wall's grid: two columns on a phone; on an iPad as many cards of
/// about 180 pt × scale as fit, so a 13-inch screen in landscape gets five
/// instead of four stretched ones and an iPad mini gets three.
enum GalleryGrid {
    static let spacing: CGFloat = 12

    static func columns(width: CGFloat, scale: CGFloat) -> Int {
        guard scale > 1 else { return 2 }
        let usable = width - 2 * DeviceScale.margin(scale)
        let fit = (usable + spacing) / (180 * scale + spacing)
        return min(6, max(3, Int(fit.rounded())))
    }

    static func cardWidth(width: CGFloat, columns: Int, scale: CGFloat) -> CGFloat {
        let usable = width - 2 * DeviceScale.margin(scale) - CGFloat(columns - 1) * spacing
        return max(120, usable / CGFloat(columns))
    }
}

private struct GridWidthKey: PreferenceKey {
    static let defaultValue: CGFloat = 390
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

// MARK: - Preview tile (shared)

/// A channel on the wall: its still first. Once the wall has come to rest,
/// the single card nearest the middle of the screen may animate over that
/// still. Every other card stays a bitmap, so scrolling stays smooth.
struct ChannelPreviewTile: View {
    @Environment(AppState.self) private var app
    let channel: PublicChannel
    @State private var slot: Int?
    @State private var tileId = UUID().uuidString

    var body: some View {
        ZStack {
            ChannelPicture(channel: channel, shape: PictureStore.shape(of: channel), placeholder: .appSurface) {
                SceneStandIn(channel: channel)
            }
            if let slot, let spec = app.current(channel).spec ?? channel.spec {
                ScenePreviewView(spec: spec, fallbackSeed: channel.id, overPicture: true, lentSlot: slot)
            }
        }
        .environment(\.colorScheme, .dark)
        .onGeometryChange(for: CGFloat.self) { proxy in
            let frame = proxy.frame(in: .global)
            let screen = UIScreen.main.bounds
            let dx = frame.midX - screen.midX
            let dy = frame.midY - screen.midY
            // Distance ranks the card. Visibility is the part actually on
            // screen: a card scrolled off sideways keeps a small distance
            // and must not win autoplay.
            let visible = frame.intersects(screen) && frame.width > 1 && frame.height > 1
            return visible ? hypot(dx, dy) : .greatestFiniteMagnitude
        } action: { distance in
            GalleryAutoplay.shared.report(tile: tileId, channelId: channel.id,
                                          distance: distance, visible: distance < .greatestFiniteMagnitude)
        }
        .onChange(of: GalleryAutoplay.shared.focusedTile) { _, focused in
            Task { await claimIfFocused(focused) }
        }
        .onChange(of: PreviewBudget.shared.throttleReason) { _, _ in
            if !GalleryAutoplay.allowsMotion() { giveBack() }
            else { Task { await claimIfFocused(GalleryAutoplay.shared.focusedTile) } }
        }
        .onAppear { Task { await claimIfFocused(GalleryAutoplay.shared.focusedTile) } }
        .onDisappear {
            GalleryAutoplay.shared.leave(tileId)
            giveBack()
        }
    }

    private func claimIfFocused(_ focused: String?) async {
        guard focused == tileId, GalleryAutoplay.allowsMotion() else { giveBack(); return }
        guard ClassicSaverKind.supported(id: channel.classicSaverId ?? channel.saverLabel) == nil,
              !Self.hasNoScene(channel) else { return }
        if slot != nil { return }
        guard let free = PreviewBudget.shared.claimSlot() else { return }
        slot = free
        app.wantDetail(channel)
        try? await Task.sleep(for: .seconds(20))
        if !Task.isCancelled, app.current(channel).spec == nil { giveBack() }
    }

    /// Nothing to animate, and nothing coming: a private row is read whole
    /// with its key, so one without a scene is a refused key's placeholder.
    private static func hasNoScene(_ channel: PublicChannel) -> Bool {
        channel.spec == nil && (channel.detailLoaded || channel.access == "private")
    }

    private func giveBack() {
        guard let held = slot else { return }
        slot = nil
        PreviewBudget.shared.releaseSlot(held)
        app.unwantDetail(channel.id)
    }
}

/// For a channel the server has no picture of: one still drawn here, saved
/// to disk, and shown as a bitmap from then on. Never a live canvas, and
/// never a bare near-black card.
struct SceneStandIn: View {
    @Environment(AppState.self) private var app
    let channel: PublicChannel
    @State private var image: UIImage?
    /// Bumped when scrolling stops so a capture that gave up while the wall
    /// was still moving tries again.
    @State private var capturePass = 0

    var body: some View {
        let live = app.current(channel)
        let shape = PictureStore.shape(of: live)
        let sceneReady = ChannelDetails.mayFileLocalStill(
            detailLoaded: live.detailLoaded,
            knowsDetail: app.details.known[live.id] != nil,
            fresh: app.details.isFresh(live.id, lastEventAt: live.lastEventAt))
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else if PictureStore.shared.remembered(live.id, shape) != nil {
                // The older still stays visible underneath until this drawing
                // lands. A placeholder here would cover it.
                Color.clear
            } else {
                ChannelPlaceholder(channel: live)
            }
        }
        .task(id: "\(live.id)-\(live.lastEventAt ?? 0)-\(live.detailLoaded)-\(sceneReady)-\(capturePass)") {
            if image == nil {
                image = PictureStore.shared.remembered(live.id, shape)
            }
            // Draw only the scene that belongs to this listing time. A row
            // filled from the previous scene waits; the task id changes when
            // the fresh scene lands.
            guard sceneReady else { return }
            guard live.detailLoaded || live.spec != nil || live.classicSaverId != nil else { return }
            guard let drawn = await SceneStill.capture(channel: live) else { return }
            guard !Task.isCancelled else { return }
            // The listing may have moved on while this capture waited.
            let now = app.current(channel)
            guard ChannelDetails.mayFileLocalStill(
                detailLoaded: now.detailLoaded,
                knowsDetail: app.details.known[now.id] != nil,
                fresh: app.details.isFresh(now.id, lastEventAt: now.lastEventAt)),
                  now.lastEventAt == live.lastEventAt else { return }
            image = drawn
            if let data = drawn.jpegData(compressionQuality: 0.72) {
                await PictureStore.shared.keepLocal(drawn, data: data, channel: now,
                                                    shape: PictureStore.shape(of: now))
            }
        }
        .onChange(of: ScrollActivity.shared.isScrolling) { _, moving in
            if !moving, image == nil { capturePass += 1 }
        }
        .onAppear { app.wantDetail(channel) }
        .onDisappear { app.unwantDetail(channel.id) }
    }
}

/// A channel offered as the scene to mix in: its scene when known, a quiet
/// ground until then. Fetches the scene as it shows, like a gallery tile —
/// the listing is slim, so a picker that only offered channels whose scene
/// was already known would open empty.
struct MixSourcePreview: View {
    @Environment(AppState.self) private var app
    let channel: PublicChannel

    /// Who can be offered: a schema scene, or a listed channel whose scene
    /// is not known yet. A classic saver has nothing to preview: it is
    /// dropped as soon as its scene loads (a slim row cannot say before then).
    /// A private row on the wall was read whole with its key, so one with no
    /// scene known is a refused key's placeholder — its scene never loads, and
    /// it would sit in the picker as a dead tile.
    static func offered(_ channel: PublicChannel) -> Bool {
        channel.spec != nil || (!channel.detailLoaded && channel.access != "private")
    }

    var body: some View {
        Group {
            if let spec = channel.spec {
                ScenePreviewView(spec: spec, fallbackSeed: channel.id)
            } else {
                LinearGradient(colors: [Color.appSurfaceRaised, Color.appBackground],
                               startPoint: .top, endPoint: .bottom)
            }
        }
        .onAppear { app.wantDetail(channel) }
        .onDisappear { app.unwantDetail(channel.id) }
    }
}

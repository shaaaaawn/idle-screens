import Foundation

// MARK: - Gallery models (decoded leniently — all fields optional)

/// A public channel from `GET /api/channels?slim=1`, with its scene filled in
/// from the channel's own `/state` once a tile needs it (`ChannelDetails`).
///
/// The same decoder reads three shapes: a slim listing row (no scene), a
/// channel's `/state` (and the reduced copy of it kept on disk), and the full
/// listing row that builds before this one fetched. `detailLoaded` says which
/// half is known.
struct PublicChannel: Decodable, Identifiable, Equatable {
    let channelId: String?
    let label: String?
    let tags: [String]?
    let viewers: Int?
    let sleeping: Bool?
    /// Editorial category (`/api/categories` catalog) and position within it.
    let categoryId: String?
    let categorySort: Int?
    /// A curator's place for this channel within Featured, lowest first. Nil
    /// for a channel nobody has placed (`FeaturedOrder`).
    let featuredRank: Int?
    /// The scene's own name ("Warp Tunnel", "Constellation") — what a viewer
    /// sees on screen, and so what they search for. Distinct from `label`,
    /// which names the channel that happens to be showing it.
    let saverLabel: String?
    /// Epoch ms the channel was minted. The seeded demo channels carry 0,
    /// which is what keeps them out of a "Latest" shelf without naming them.
    let createdAt: Int?
    /// Epoch ms of the last steer — the home page's recency sort key. It is
    /// deliberately NOT `createdAt`: this one moves whenever anyone touches a
    /// channel, so ordering "Latest" by it would just re-list the busiest.
    let lastEventAt: Int?
    /// Who last steered the channel, through what, on which model. This is the
    /// wall's most interesting line — "steered 36m ago · curl" says the place
    /// is alive in a way a viewer count never does.
    let lastSteer: Steer?
    /// Claimed: it answers only to whoever holds its token. Open channels
    /// (lobby, default, studio) take anyone's agent.
    let isProtected: Bool?
    /// The channel this one was forked from. An empty string is meaningful:
    /// "a remix, source unknown" — the web distinguishes it from nil too.
    let remixOf: String?
    /// `"public"` or `"private"`. A private channel gates every read.
    let access: String?
    /// What is holding the channel now and what comes next, for the poster's
    /// last line. Absent on a channel with nothing booked.
    let timeCard: TimeCard?
    /// Server still, when the listing or `/state` names one (`thumbUrl`,
    /// `thumbnailUrl`, `thumb`, `ogUrl`, …). Nil: the app asks `/og.jpg` and
    /// `/thumb` as before, then draws a still on device.
    let thumbUrl: String?
    /// Upright still, when `thumb` is the server object and names one.
    let thumbPortraitUrl: String?
    /// Still version from `thumb.version`. Preferred cache key when present.
    let thumbVersion: String?
    /// `thumb.ready`: true only when both stills match the scene on now.
    /// Nil when the server did not send the object, so older listings keep
    /// the previous fetch path.
    let thumbReady: Bool?
    /// Dominant colours for a placeholder (`thumbColors` / `colors`), hex.
    let thumbColors: [String]?

    /// Cache stamp: the still's `version` when the server sent one, else
    /// the listing's `lastEventAt`.
    var pictureStamp: String {
        if let thumbVersion, !thumbVersion.isEmpty,
           !thumbVersion.contains("~"), !thumbVersion.contains("/") {
            return thumbVersion
        }
        return String(lastEventAt ?? 0)
    }
    /// Inline scene spec (`scene.spec`) — powers live native previews.
    let spec: SpecSubset?
    /// Saver id when the channel publishes a classic saver (`{"id":"warp"}`)
    /// rather than a schema scene — those carry no layers, so `spec` is nil
    /// and the poster comes from the native classic port instead.
    let classicSaverId: String?
    /// A classic saver's steered params (`environment`, `fishMix`, …), from
    /// the scene's control track — the bare `{"id":"metaquarium"}` document
    /// carries none, so without these every tank posters as the default reef.
    let classicParams: [String: String]
    /// The same spec as untouched JSON. `SpecSubset` is a lossy, decode-only
    /// view (custom decoders, no encoder), so re-publishing it would drop
    /// every field the renderer doesn't read. Mixing a scene onto another
    /// channel must send the ORIGINAL — keep it verbatim.
    let rawSpec: JSONValue?
    /// Whether the scene half (`spec`, `rawSpec`, `classicSaverId`,
    /// `classicParams`) is known. The slim listing carries none of it, so a
    /// row from it is false until its `/state` lands; nil `spec` then means
    /// "not fetched yet", not "nothing to draw".
    let detailLoaded: Bool

    var id: String { channelId ?? label ?? "unknown" }
    var displayLabel: String { label ?? channelId ?? "unknown" }

    /// The same row under a given id and label — for a row decoded from a
    /// channel's `/state`, which carries neither.
    func withIdentity(channelId: String, label: String) -> PublicChannel {
        PublicChannel(channelId: channelId, label: label, tags: tags, viewers: viewers,
                      sleeping: sleeping, spec: spec, rawSpec: rawSpec,
                      categoryId: categoryId, categorySort: categorySort,
                      classicSaverId: classicSaverId, classicParams: classicParams,
                      createdAt: createdAt, lastEventAt: lastEventAt, saverLabel: saverLabel,
                      lastSteer: lastSteer, isProtected: isProtected, remixOf: remixOf, access: access,
                      featuredRank: featuredRank, timeCard: timeCard,
                      thumbUrl: thumbUrl, thumbPortraitUrl: thumbPortraitUrl,
                      thumbVersion: thumbVersion, thumbReady: thumbReady,
                      thumbColors: thumbColors, detailLoaded: detailLoaded)
    }

    /// A row from the public listing, which never carries a private channel
    /// (private forces unlisted). The full row said so (`access: "public"`);
    /// the slim row leaves the key out, and nil reads as "unknown" where a
    /// held key makes it matter (`AppState.needsAppToSend`), so it is filled
    /// in here.
    var asListed: PublicChannel {
        guard access == nil else { return self }
        return PublicChannel(channelId: channelId, label: label, tags: tags, viewers: viewers,
                             sleeping: sleeping, spec: spec, rawSpec: rawSpec,
                             categoryId: categoryId, categorySort: categorySort,
                             classicSaverId: classicSaverId, classicParams: classicParams,
                             createdAt: createdAt, lastEventAt: lastEventAt, saverLabel: saverLabel,
                             lastSteer: lastSteer, isProtected: isProtected, remixOf: remixOf, access: "public",
                             featuredRank: featuredRank, timeCard: timeCard,
                             thumbUrl: thumbUrl, thumbPortraitUrl: thumbPortraitUrl,
                             thumbVersion: thumbVersion, thumbReady: thumbReady,
                             thumbColors: thumbColors, detailLoaded: detailLoaded)
    }

    /// This row with its scene half from `detail` (a channel's `/state`).
    /// Everything else — name, viewers, sleeping, the last steer — stays the
    /// listing's, which is the fresher of the two.
    func with(_ detail: ChannelDetail) -> PublicChannel {
        PublicChannel(channelId: channelId, label: label, tags: tags, viewers: viewers,
                      sleeping: sleeping, spec: detail.spec, rawSpec: detail.rawSpec,
                      categoryId: categoryId, categorySort: categorySort,
                      classicSaverId: detail.classicSaverId, classicParams: detail.classicParams,
                      createdAt: createdAt, lastEventAt: lastEventAt, saverLabel: saverLabel,
                      lastSteer: lastSteer, isProtected: isProtected, remixOf: remixOf, access: access,
                      featuredRank: featuredRank, timeCard: timeCard,
                      thumbUrl: thumbUrl, thumbPortraitUrl: thumbPortraitUrl,
                      thumbVersion: thumbVersion, thumbReady: thumbReady,
                      thumbColors: thumbColors,
                      detailLoaded: true)
    }

    private enum CodingKeys: String, CodingKey {
        case id, channelId, label, tags, viewers, sleeping, scene, resolvedSpec
        case categoryId, categorySort, featuredRank, createdAt, lastEvent, saver
        case protected, remixOf, access, timeCard
        case thumbUrl, thumbnailUrl, thumbnail, thumb, ogUrl, og, picture
        case thumbColors, colors
    }

    /// The attribution on a channel's most recent change.
    struct Steer: Decodable, Equatable, Sendable {
        let actor: String?
        let harness: String?
        let model: String?
        let summary: String?
    }

    private struct LastEvent: Decodable {
        let at: Int?
        let actor: String?
        let harness: String?
        let model: String?
        let summary: String?
    }

    /// Minimal probe for classic saver documents: `{"id": "warp"}`.
    private struct ClassicIdProbe: Decodable {
        let id: String?
    }

    private struct SceneWrap: Decodable {
        let spec: SpecSubset?
        let rawSpec: JSONValue?

        private enum Keys: String, CodingKey { case spec }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            spec = try? c.decodeIfPresent(SpecSubset.self, forKey: .spec)
            rawSpec = try? c.decodeIfPresent(JSONValue.self, forKey: .spec)
        }
    }

    init(channelId: String?, label: String?, tags: [String]?, viewers: Int?,
         sleeping: Bool? = nil, spec: SpecSubset? = nil, rawSpec: JSONValue? = nil,
         categoryId: String? = nil, categorySort: Int? = nil,
         classicSaverId: String? = nil, classicParams: [String: String] = [:],
         createdAt: Int? = nil, lastEventAt: Int? = nil,
         saverLabel: String? = nil,
         lastSteer: Steer? = nil, isProtected: Bool? = nil,
         remixOf: String? = nil, access: String? = nil,
         featuredRank: Int? = nil, timeCard: TimeCard? = nil,
         thumbUrl: String? = nil, thumbPortraitUrl: String? = nil,
         thumbVersion: String? = nil, thumbReady: Bool? = nil,
         thumbColors: [String]? = nil, detailLoaded: Bool? = nil) {
        self.channelId = channelId
        self.label = label
        self.tags = tags
        self.viewers = viewers
        self.sleeping = sleeping
        self.spec = spec
        self.rawSpec = rawSpec
        self.categoryId = categoryId
        self.categorySort = categorySort
        self.featuredRank = featuredRank
        self.timeCard = timeCard
        self.thumbUrl = thumbUrl
        self.thumbPortraitUrl = thumbPortraitUrl
        self.thumbVersion = thumbVersion
        self.thumbReady = thumbReady
        self.thumbColors = thumbColors
        self.classicSaverId = classicSaverId
        self.classicParams = classicParams
        self.createdAt = createdAt
        self.lastEventAt = lastEventAt
        self.saverLabel = saverLabel
        self.lastSteer = lastSteer
        self.isProtected = isProtected
        self.remixOf = remixOf
        self.access = access
        // Built by hand (tests, a refused private key): a row that names a
        // scene has one; one that names none is taken as not fetched.
        self.detailLoaded = detailLoaded ?? (spec != nil || rawSpec != nil || classicSaverId != nil)
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // The API serves the channel id as `id`; accept legacy `channelId` too.
        channelId = (try? c.decodeIfPresent(String.self, forKey: .id))
            ?? (try? c.decodeIfPresent(String.self, forKey: .channelId))
            ?? nil
        label = try? c.decodeIfPresent(String.self, forKey: .label)
        tags = try? c.decodeIfPresent([String].self, forKey: .tags)
        viewers = try? c.decodeIfPresent(Int.self, forKey: .viewers)
        sleeping = try? c.decodeIfPresent(Bool.self, forKey: .sleeping)
        categoryId = try? c.decodeIfPresent(String.self, forKey: .categoryId)
        categorySort = try? c.decodeIfPresent(Int.self, forKey: .categorySort)
        featuredRank = try? c.decodeIfPresent(Int.self, forKey: .featuredRank)
        saverLabel = try? c.decodeIfPresent(String.self, forKey: .saver)
        createdAt = try? c.decodeIfPresent(Int.self, forKey: .createdAt)
        let lastEvent = (try? c.decodeIfPresent(LastEvent.self, forKey: .lastEvent)) ?? nil
        lastEventAt = lastEvent?.at
        lastSteer = lastEvent.map {
            Steer(actor: $0.actor, harness: $0.harness, model: $0.model, summary: $0.summary)
        }
        isProtected = try? c.decodeIfPresent(Bool.self, forKey: .protected)
        remixOf = try? c.decodeIfPresent(String.self, forKey: .remixOf)
        access = try? c.decodeIfPresent(String.self, forKey: .access)
        timeCard = (try? c.decodeIfPresent(TimeCard.self, forKey: .timeCard)) ?? nil
        // `thumb` is an object on the still contract (`url`, `portraitUrl`,
        // `version`, `ready`). A bare string is the older field.
        if let object = try? c.decodeIfPresent(ThumbObject.self, forKey: .thumb) {
            thumbUrl = object.url
            thumbPortraitUrl = object.portraitUrl
            thumbVersion = object.version
            thumbReady = object.ready
        } else {
            thumbUrl = Self.firstString(c, keys: [.thumbUrl, .thumbnailUrl, .thumbnail, .thumb, .ogUrl, .og, .picture])
            thumbPortraitUrl = nil
            thumbVersion = nil
            thumbReady = nil
        }
        thumbColors = Self.firstColors(c, keys: [.thumbColors, .colors])
        // Prefer the RESOLVED spec (base + all steering deltas applied) —
        // it's what the fullscreen viewer shows. The base `scene.spec` can be
        // a placeholder that renders nothing like the live channel, which
        // made posters render black/wrong while fullscreen looked fine.
        let scene = (try? c.decodeIfPresent(SceneWrap.self, forKey: .scene)) ?? nil
        // Sequence channels serve an `idle-sequence` envelope (no top-level
        // layers) as their resolvedSpec; poster the first segment's scene so
        // the grid shows real art instead of falling back to thumbs.
        if let seq = try? c.decodeIfPresent(SequenceSubset.self, forKey: .resolvedSpec),
           SequenceSubset.isSequenceDocument(format: seq.format),
           let poster = seq.posterScene {
            spec = poster
        } else {
            spec = (try? c.decodeIfPresent(SpecSubset.self, forKey: .resolvedSpec))
                ?? scene?.spec
        }
        // A classic saver document is just `{"id": "warp"}` — no layers, so
        // the schema decode above yields nil. Keep the saver id so the grid
        // can poster it from the native port instead of a (often broken)
        // server thumb.
        if spec == nil,
           let probe = try? c.decodeIfPresent(ClassicIdProbe.self, forKey: .resolvedSpec) {
            classicSaverId = probe.id
        } else {
            classicSaverId = nil
        }
        // Only a classic saver needs its track read; a schema scene's steers
        // are already folded into `resolvedSpec`.
        classicParams = classicSaverId == nil ? [:]
            : Self.trackParams(from: (try? c.decodeIfPresent(JSONValue.self, forKey: .scene)) ?? nil)
        // Same precedence for the verbatim copy, so mixing publishes exactly
        // what the viewer is showing.
        rawSpec = (try? c.decodeIfPresent(JSONValue.self, forKey: .resolvedSpec))
            ?? scene?.rawSpec
        // A slim row has neither key; `/state` and the full row always carry
        // both (null on a channel with nothing published, which is known).
        detailLoaded = c.contains(.scene) || c.contains(.resolvedSpec)
    }

    /// The still object on `/state` and the slim listing.
    private struct ThumbObject: Decodable {
        let url: String?
        let portraitUrl: String?
        let version: String?
        let ready: Bool?
    }

    /// First non-empty string among `keys`. A thumbnail field the server
    /// has not shipped yet is simply absent.
    private static func firstString(_ c: KeyedDecodingContainer<CodingKeys>,
                                    keys: [CodingKeys]) -> String? {
        for key in keys {
            if let value = try? c.decodeIfPresent(String.self, forKey: key), !value.isEmpty {
                return value
            }
        }
        return nil
    }

    private static func firstColors(_ c: KeyedDecodingContainer<CodingKeys>,
                                    keys: [CodingKeys]) -> [String]? {
        for key in keys {
            if let value = try? c.decodeIfPresent([String].self, forKey: key), !value.isEmpty {
                return value
            }
        }
        return nil
    }
}

extension PublicChannel {
    /// Flatten a classic scene's track into last-write-wins string params.
    /// Only t=0 "set" deltas matter here — the native ports interpret the
    /// scene's standing state, not its glide timing.
    static func trackParams(from scene: JSONValue?) -> [String: String] {
        guard case .object(let obj)? = scene,
              case .object(let track)? = obj["track"],
              case .array(let deltas)? = track["deltas"] else { return [:] }
        var out: [String: String] = [:]
        for delta in deltas {
            guard case .object(let d) = delta,
                  case .string(let path)? = d["path"] else { continue }
            switch d["value"] {
            case .string(let v): out[path] = v
            case .int(let v): out[path] = String(v)
            case .double(let v): out[path] = v == v.rounded() ? String(Int(v)) : String(v)
            case .bool(let v): out[path] = String(v)
            default: break
            }
        }
        return out
    }
}

/// An editorial category from `GET /api/categories` — server-curated shelf
/// metadata (title, subtitle, order) plus the ids it contains.
struct ChannelCategory: Decodable, Identifiable, Equatable {
    let id: String
    let title: String?
    let subtitle: String?
    let sort: Int?
    /// Ids of the channels the catalog places on this shelf, in the order the
    /// editor set (`categorySort`; the server sorts them). The web home page
    /// groups on this rather than on each channel's `categoryId`, so the two
    /// surfaces agree even when one field lags the other.
    let channelIds: [String]
    /// The channel the editor put at the front of this shelf, if any.
    let heroChannelId: String?

    var displayTitle: String { title ?? id }

    /// The shelf's running order: the hero first, then the editor's order.
    /// A hero that is not on the shelf (unlisted since, or a typo in the
    /// admin console) is ignored rather than shown from nowhere.
    var curatedOrder: [String] {
        guard let hero = heroChannelId, channelIds.contains(hero) else { return channelIds }
        return [hero] + channelIds.filter { $0 != hero }
    }

    private enum CodingKeys: String, CodingKey { case id, title, subtitle, sort, channels, heroChannelId }
    private struct Member: Decodable { let id: String? }

    init(id: String, title: String?, subtitle: String?, sort: Int?, channelIds: [String] = [],
         heroChannelId: String? = nil) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.sort = sort
        self.channelIds = channelIds
        self.heroChannelId = heroChannelId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try? c.decodeIfPresent(String.self, forKey: .title)
        subtitle = try? c.decodeIfPresent(String.self, forKey: .subtitle)
        sort = try? c.decodeIfPresent(Int.self, forKey: .sort)
        channelIds = ((try? c.decodeIfPresent([Member].self, forKey: .channels)) ?? [])?
            .compactMap(\.id) ?? []
        heroChannelId = try? c.decodeIfPresent(String.self, forKey: .heroChannelId)
    }
}

/// Read-only channel state from `GET /c/:channelId/state`.
struct ChannelState: Equatable {
    /// false: nothing was ever written under this id. A Durable Object answers
    /// for any name, so without this a typo reads as a sleeping channel.
    var exists: Bool? = nil
    var sleeping: Bool?
    var viewers: Int?
    var protected: Bool?
    var presets: [String]?
    var epoch: Int?
    var scene: SceneSummary?

    struct SceneSummary: Equatable {
        var id: String?
        var label: String?
    }
}

extension ChannelState: Decodable {
    private enum CodingKeys: String, CodingKey {
        case exists, sleeping, viewers, protected, presets, epoch, scene, spec
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        exists = try c.decodeIfPresent(Bool.self, forKey: .exists)
        sleeping = try c.decodeIfPresent(Bool.self, forKey: .sleeping)
        viewers = try c.decodeIfPresent(Int.self, forKey: .viewers)
        protected = try c.decodeIfPresent(Bool.self, forKey: .protected)
        presets = try c.decodeIfPresent([String].self, forKey: .presets)
        epoch = try c.decodeIfPresent(Int.self, forKey: .epoch)
        scene = try c.decodeIfPresent(SceneSummary.self, forKey: .scene)
            ?? c.decodeIfPresent(SceneSummary.self, forKey: .spec)
    }
}

extension ChannelState.SceneSummary: Decodable {
    private enum CodingKeys: String, CodingKey { case id, label, spec }

    init(from decoder: Decoder) throws {
        // Tolerate `"scene": "warp"`, `"scene": {"id": ...}` AND the live
        // shape `"scene": {"spec": {"id": ..., "label": ...}}` — the deck
        // showed "—" for every playing channel until the nested form parsed.
        if let single = try? decoder.singleValueContainer(),
           let s = try? single.decode(String.self) {
            self.init(id: s, label: s)
            return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let nested = try? c.decodeIfPresent(ChannelState.SceneSummary.self, forKey: .spec),
           nested.id != nil || nested.label != nil {
            self = nested
            return
        }
        self.init(
            id: try c.decodeIfPresent(String.self, forKey: .id),
            label: try c.decodeIfPresent(String.self, forKey: .label)
        )
    }
}

// MARK: - MCP tool result models

/// A built-in saver from the `listSavers` MCP tool.
struct SaverInfo: Decodable, Identifiable, Equatable {
    let id: String
    let label: String?
    let description: String?

    var displayLabel: String { label ?? id }
}

/// Result of the `createChannel` MCP tool. The token is shown exactly once.
struct CreatedChannel: Decodable, Equatable {
    let channelId: String
    let token: String
}

// MARK: - JSON-RPC envelopes for POST /mcp

struct MCPRequest: Encodable {
    let jsonrpc = "2.0"
    let id: Int
    let method = "tools/call"
    let params: Params

    struct Params: Encodable {
        let name: String
        let arguments: [String: JSONValue]
    }
}

struct MCPResponse: Decodable {
    let result: Result?

    struct Result: Decodable {
        let content: [Content]
        let isError: Bool?
        /// Only `structuredContent.error` is read. Every success carries a
        /// `structuredContent` of the tool's own shape too, so this decodes
        /// leniently: an object it doesn't recognise is nil, never a failure
        /// of the whole response.
        let structuredContent: Structured?

        private enum CodingKeys: String, CodingKey { case content, isError, structuredContent }

        init(content: [Content], isError: Bool?, structuredContent: Structured? = nil) {
            self.content = content
            self.isError = isError
            self.structuredContent = structuredContent
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            content = try c.decode([Content].self, forKey: .content)
            isError = try? c.decodeIfPresent(Bool.self, forKey: .isError)
            structuredContent = (try? c.decodeIfPresent(Structured.self, forKey: .structuredContent)) ?? nil
        }
    }

    struct Structured: Decodable {
        let error: ErrorEnvelope?

        private enum CodingKeys: String, CodingKey { case error }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            error = (try? c.decodeIfPresent(ErrorEnvelope.self, forKey: .error)) ?? nil
        }
    }

    /// The server's one error shape: `{code, message, retryable, hint, docs}`,
    /// plus `requestState` on `confirmation_required`.
    struct ErrorEnvelope: Decodable {
        let code: String?
        let message: String?
        let hint: String?
        let retryable: Bool?
        let requestState: String?

        private enum CodingKeys: String, CodingKey { case code, message, hint, retryable, requestState }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            code = try? c.decodeIfPresent(String.self, forKey: .code)
            message = try? c.decodeIfPresent(String.self, forKey: .message)
            hint = try? c.decodeIfPresent(String.self, forKey: .hint)
            retryable = try? c.decodeIfPresent(Bool.self, forKey: .retryable)
            requestState = try? c.decodeIfPresent(String.self, forKey: .requestState)
        }
    }

    struct Content: Decodable {
        let type: String
        let text: String
    }
}

/// Minimal JSON value type for building MCP tool arguments.
enum JSONValue: Codable, Sendable, Equatable {
    case string(String)
    case int(Int)
    case double(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let i = try? c.decode(Int.self) { self = .int(i) }
        else if let d = try? c.decode(Double.self) { self = .double(d) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .int(let i): try c.encode(i)
        case .double(let d): try c.encode(d)
        case .bool(let b): try c.encode(b)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        case .null: try c.encodeNil()
        }
    }
}

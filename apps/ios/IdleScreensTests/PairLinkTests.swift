import CryptoKit
import XCTest
@testable import IdleScreens

/// A pairing link asks before it pairs, and again before a private channel's
/// key goes to the screen. A code entered in the app pairs straight away.
@MainActor
final class PairLinkTests: XCTestCase {
    private let baseURL = URL(string: "https://example.com")!
    private let suiteName = "IdleScreensTests.PairLink"
    private var defaults: UserDefaults!
    private let channelId = "pair-link-chan"
    private let viewer = "isk_view_00112233445566778899aabbccddeeff"
    private let owner = "isk_0123456789abcdef0123456789abcdef"
    private var deviceId = ""
    private var publicKey = ""
    /// A pairing also writes the shared defaults and the widgets' snapshot;
    /// put them back as found.
    private var screensBefore: Any?
    private var castBefore: Any?
    private var snapshotBefore: Data?

    override func setUp() {
        super.setUp()
        defaults = UserDefaults(suiteName: suiteName)
        defaults.removePersistentDomain(forName: suiteName)
        screensBefore = UserDefaults.standard.object(forKey: AppState.pairedScreensKey)
        castBefore = UserDefaults.standard.object(forKey: AppState.castScreensKey)
        snapshotBefore = KeychainHelper.loadLocal(key: RemoteSnapshot.keychainKey)
        UserDefaults.standard.removeObject(forKey: AppState.pairedScreensKey)
        deviceId = UUID().uuidString
        publicKey = Base64URL.encode(Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation)
    }

    override func tearDown() {
        KeychainHelper.delete(key: AppState.pairTokenKey(for: deviceId))
        KeychainHelper.delete(key: AppState.screenViewerKeyKey(deviceId: deviceId, channelId: channelId))
        KeychainHelper.delete(key: CredentialStore.tokenKey(for: channelId))
        UserDefaults.standard.set(screensBefore, forKey: AppState.pairedScreensKey)
        UserDefaults.standard.set(castBefore, forKey: AppState.castScreensKey)
        if let snapshotBefore {
            _ = KeychainHelper.saveLocal(key: RemoteSnapshot.keychainKey, data: snapshotBefore)
        } else {
            KeychainHelper.delete(key: RemoteSnapshot.keychainKey)
        }
        defaults.removePersistentDomain(forName: suiteName)
        super.tearDown()
    }

    // MARK: Helpers

    /// Answers the link's questions and keeps what was asked.
    @MainActor
    private final class Answers {
        var codes: [String] = []
        var shares: [String] = []
        var failures: [String] = []
        /// Pushes already sent when the second question came up.
        var pushesBeforeShare: @MainActor () -> Int = { 0 }
        var sentBeforeShare: Int?
        /// Runs while the first question is up.
        var whileAsking: @MainActor () async -> Void = {}

        func prompt(pair: Bool, share: Bool = false) -> PairLinkPrompt {
            PairLinkPrompt(
                pair: { code in
                    self.codes.append(code)
                    await self.whileAsking()
                    return pair
                },
                shareKey: { screen, channelName in
                    self.sentBeforeShare = self.pushesBeforeShare()
                    self.shares.append("\(channelName) > \(screen.deviceId)")
                    return share
                },
                failed: { self.failures.append($0) })
        }
    }

    /// An app holding a key for the private channel the screen is on.
    private func makeApp(role: ChannelRole = .viewer, access: String = "private",
                         claim: (String, Int)? = nil, nowOn: String? = nil, statusDown: Bool = false) -> (AppState, MockTransport) {
        let transport = MockTransport()
        let claimed = claim ?? (#"{"ok":true,"pairToken":"isp_x","deviceId":"\#(deviceId)","channelId":"\#(channelId)","publicKey":"\#(publicKey)"}"#, 200)
        let current = nowOn ?? channelId
        let minted = MockTransport.mcpEnvelope(resultText: #"{"id":"feedfacecafe","token":"\#(viewer)","role":"viewer"}"#)
        transport.handler = { request in
            let path = request.url?.path ?? ""
            if path == "/api/pair/claim" { return (Data(claimed.0.utf8), claimed.1) }
            if path == "/api/pair/push" { return (Data(#"{"ok":true,"delivered":1}"#.utf8), 200) }
            if path == "/api/pair/status", !statusDown {
                return (Data(#"{"deviceId":"x","channelId":"\#(current)","lastSeenAt":1}"#.utf8), 200)
            }
            if path == "/mcp" { return (minted, 200) }
            if path.hasSuffix("/verify") {
                return (Data(#"{"valid":true,"role":"viewer","access":"\#(access)"}"#.utf8), 200)
            }
            return (Data(), 404)
        }
        let store = CredentialStore(userDefaults: defaults)
        store.setToken(role == .owner ? owner : viewer, for: channelId)
        store.save([ChannelCredential(channelId: channelId, label: "Lanterns", createdAt: Date(), role: role)])
        let app = AppState(mcp: MCPClient(baseURL: baseURL, transport: transport),
                           gallery: GalleryClient(baseURL: baseURL, transport: transport),
                           pairClient: PairClient(baseURL: baseURL, transport: transport),
                           store: store)
        return (app, transport)
    }

    private func requests(_ transport: MockTransport, _ path: String) -> [URLRequest] {
        transport.requests.filter { $0.url?.path == path }
    }

    /// The pushes go out on their own task after the claim. Wait for it to
    /// end, then return every push it made.
    private func pushes(_ transport: MockTransport, _ app: AppState, count: Int) async throws -> [[String: Any]] {
        let ack = try XCTUnwrap(app.pairAck, "no ack was started")
        await ack.value
        let sent = requests(transport, "/api/pair/push")
        XCTAssertEqual(sent.count, count)
        return try sent.map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: $0.httpBody ?? Data()) as? [String: Any])
        }
    }

    // MARK: The first question

    func testCancelSendsNothing() async {
        let (app, transport) = makeApp()
        let answers = Answers()
        let paired = await app.openPairLink("k7m2pw", prompt: answers.prompt(pair: false))
        XCTAssertFalse(paired)
        XCTAssertEqual(answers.codes, ["K7M2PW"], "asked about the code as the screen shows it")
        XCTAssertTrue(transport.requests.isEmpty)
        XCTAssertTrue(app.pairedScreens.isEmpty)
        XCTAssertTrue(answers.failures.isEmpty, "a cancel is not a failure")
    }

    func testNothingIsSentWhileTheQuestionIsUp() async {
        let (app, transport) = makeApp()
        let answers = Answers()
        answers.whileAsking = {
            // The same link again asks nothing new.
            let again = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true))
            XCTAssertFalse(again)
            XCTAssertTrue(transport.requests.isEmpty)
        }
        _ = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: false))
        XCTAssertEqual(answers.codes, ["K7M2PW"])
        XCTAssertTrue(transport.requests.isEmpty)
    }

    func testConfirmPairsTheCodeThatWasAskedAbout() async throws {
        let (app, transport) = makeApp(access: "public")
        let answers = Answers()
        let paired = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true))
        XCTAssertTrue(paired)
        XCTAssertEqual(app.pairedScreens.map(\.deviceId), [deviceId])
        let claim = try XCTUnwrap(requests(transport, "/api/pair/claim").first?.httpBody)
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: claim), ["code": "K7M2PW"])
        let sent = try await pushes(transport, app, count: 1)
        XCTAssertNil(sent.first?["sealedKey"])
        XCTAssertTrue(answers.shares.isEmpty, "a public channel has no key to ask about")
    }

    func testAnExpiredCodeSaysSoAndPairsNothing() async {
        for status in [404, 410] {
            let (app, transport) = makeApp(claim: (#"{"error":"Pair code expired."}"#, status))
            let answers = Answers()
            let paired = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true))
            XCTAssertFalse(paired)
            XCTAssertEqual(answers.failures.count, 1)
            XCTAssertTrue(answers.failures.first?.contains("expired") == true)
            XCTAssertNil(app.pairClaimError, "already said; not left under the code field")
            XCTAssertTrue(app.pairedScreens.isEmpty)
            XCTAssertTrue(requests(transport, "/api/pair/push").isEmpty)
        }
    }

    func testALinkWithoutAWholeCodeAsksAndSendsNothing() async {
        let (app, transport) = makeApp()
        let answers = Answers()
        let paired = await app.openPairLink("K7M", prompt: answers.prompt(pair: true))
        XCTAssertFalse(paired)
        XCTAssertTrue(answers.codes.isEmpty)
        XCTAssertEqual(answers.failures, [AppState.notAPairCode])
        XCTAssertTrue(transport.requests.isEmpty)
    }

    // MARK: The second question

    func testAPrivateChannelsKeyGoesOnlyAfterAYes() async throws {
        let (app, transport) = makeApp()
        let answers = Answers()
        answers.pushesBeforeShare = { self.requests(transport, "/api/pair/push").count }
        _ = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true, share: true))
        let sent = try await pushes(transport, app, count: 2)
        XCTAssertEqual(answers.sentBeforeShare, 1, "the screen hears it is paired before the question")
        XCTAssertNil(sent.first?["sealedKey"], "that first word carries no key")
        XCTAssertNotNil(sent.last?["sealedKey"])
        XCTAssertEqual(answers.shares, ["Lanterns > \(deviceId)"], "names the channel and the screen")
    }

    func testDecliningTheKeyPairsWithoutItAndMintsNone() async throws {
        let (app, transport) = makeApp(role: .owner)
        let answers = Answers()
        let paired = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true, share: false))
        XCTAssertTrue(paired)
        let sent = try await pushes(transport, app, count: 1)
        XCTAssertNil(sent.first?["sealedKey"])
        XCTAssertEqual(answers.shares.count, 1)
        XCTAssertTrue(requests(transport, "/mcp").isEmpty, "no viewer key is made for a screen that was refused one")
    }

    func testAScreenThatMovedOnIsNotSwitchedBackByTheAnswer() async throws {
        let (app, transport) = makeApp(role: .owner, nowOn: "another-chan")
        let answers = Answers()
        _ = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true, share: true))
        let sent = try await pushes(transport, app, count: 1)
        XCTAssertNil(sent.first?["sealedKey"])
        XCTAssertEqual(answers.shares.count, 1)
        XCTAssertTrue(requests(transport, "/mcp").isEmpty)
    }

    func testNoKeyGoesWhenTheScreensChannelCannotBeChecked() async throws {
        let (app, transport) = makeApp(role: .owner, statusDown: true)
        let answers = Answers()
        _ = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true, share: true))
        let sent = try await pushes(transport, app, count: 1)
        XCTAssertNil(sent.first?["sealedKey"])
        XCTAssertTrue(requests(transport, "/mcp").isEmpty)
    }

    func testTheSameLinkAfterPairingAsksNothing() async throws {
        let (app, transport) = makeApp(access: "public")
        let answers = Answers()
        _ = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true))
        let again = await app.openPairLink("K7M2PW", prompt: answers.prompt(pair: true))
        XCTAssertFalse(again)
        XCTAssertEqual(answers.codes, ["K7M2PW"])
        XCTAssertTrue(answers.failures.isEmpty)
        XCTAssertEqual(requests(transport, "/api/pair/claim").count, 1)
        _ = try await pushes(transport, app, count: 1)
    }

    // MARK: Pairing started in the app

    func testACodeEnteredInTheAppPairsAndHandsOverTheKeyAsBefore() async throws {
        let (app, transport) = makeApp()
        let paired = await app.claimPairCode("K7M2PW")
        XCTAssertTrue(paired)
        let sent = try await pushes(transport, app, count: 1)
        XCTAssertNotNil(sent.first?["sealedKey"])
    }

    // MARK: The words

    func testTheQuestionsNameTheScreenAndWhatIsShared() {
        let screen = PairedScreen(deviceId: deviceId, channelId: channelId, pairedAt: Date(), lastSeenAt: nil)
        XCTAssertTrue(PairLinkPrompt.pairTitle(code: "K7M2PW").contains("K7M2PW"))
        let title = PairLinkPrompt.shareTitle(screen, channelName: "Lanterns")
        XCTAssertTrue(title.contains("Lanterns"))
        XCTAssertTrue(title.contains(AppState.screenKeyLabel(screen)))
        XCTAssertTrue(PairLinkPrompt.shareMessage(screen, channelName: "Lanterns").contains("viewer key"))
    }
}

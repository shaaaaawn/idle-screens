import XCTest
@testable import IdleScreens

final class StillTimeTests: XCTestCase {
    func testASceneWithoutLifeOrTimelineSamplesAtZero() throws {
        let spec = try decode(##"{"layers":[{"count":1,"sprite":{"kind":"circle","radius":[0.1,0.1],"color":"#ffffff"}}]}"##)
        XCTAssertEqual(StillTime.milliseconds(spec: spec, raw: nil), 0)
    }

    func testAStagedLayerSamplesOnceItHasEntered() throws {
        let spec = try decode(##"""
        {"layers":[{"count":3,"sprite":{"kind":"circle","radius":[0.1,0.1],"color":"#ffffff"},
          "life":{"enter":500,"fade":200,"stagger":100}}]}
        """##)
        // enter + fade + stagger * (count - 1) = 500 + 200 + 200
        XCTAssertEqual(StillTime.milliseconds(spec: spec, raw: nil), 900)
    }

    func testATimelineSamplesAtTwentySecondsOrHalfAShortLoop() throws {
        let spec = try decode(#"{"layers":[]}"#)
        let long = JSONValue.object(["timeline": .object(["duration": .int(60_000), "keys": .array([])])])
        XCTAssertEqual(StillTime.milliseconds(spec: spec, raw: long), 20_000)
        let short = JSONValue.object(["timeline": .object(["duration": .int(8_000), "keys": .array([])])])
        XCTAssertEqual(StillTime.milliseconds(spec: spec, raw: short), 4_000)
    }

    private func decode(_ json: String) throws -> SpecSubset {
        try JSONDecoder().decode(SpecSubset.self, from: Data(json.utf8))
    }
}

@MainActor
final class GalleryAutoplayPickTests: XCTestCase {
    func testTheNearestCardToTheCentreWins() {
        XCTAssertEqual(GalleryAutoplay.pick(among: ["a": 80, "b": 12, "c": 40]), "b")
    }

    func testATieBreaksByIdSoTheChoiceIsStable() {
        XCTAssertEqual(GalleryAutoplay.pick(among: ["b": 10, "a": 10]), "a")
    }

    func testNothingVisibleMeansNoLiveCard() {
        XCTAssertNil(GalleryAutoplay.pick(among: [:]))
    }
}

final class ThumbURLTests: XCTestCase {
    func testListingThumbnailFieldsAreRead() throws {
        let json = #"{"id":"loft","label":"Loft","thumbUrl":"/c/loft/thumb.jpg","thumbColors":["112233","445566"]}"#
        let row = try JSONDecoder().decode(PublicChannel.self, from: Data(json.utf8))
        XCTAssertEqual(row.thumbUrl, "/c/loft/thumb.jpg")
        XCTAssertEqual(row.thumbColors, ["112233", "445566"])
    }

    func testAlternateThumbnailKeysAreAccepted() throws {
        let json = #"{"id":"huh","thumbnailUrl":"https://idlescreens.com/c/huh/still.jpg"}"#
        let row = try JSONDecoder().decode(PublicChannel.self, from: Data(json.utf8))
        XCTAssertEqual(row.thumbUrl, "https://idlescreens.com/c/huh/still.jpg")
    }

    func testAMissingThumbnailFieldIsFine() throws {
        let row = try JSONDecoder().decode(PublicChannel.self, from: Data(#"{"id":"lobby"}"#.utf8))
        XCTAssertNil(row.thumbUrl)
        XCTAssertNil(row.thumbColors)
    }
}

@MainActor
final class PictureStoreDiskTests: XCTestCase {
    func testALocalStillSurvivesANewStoreOnTheSameDirectory() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let priv = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer {
            try? FileManager.default.removeItem(at: dir)
            try? FileManager.default.removeItem(at: priv)
        }
        let image = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { ctx in
            UIColor.orange.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
        }
        let data = try XCTUnwrap(image.jpegData(compressionQuality: 0.8))
        let channel = PublicChannel(channelId: "loft", label: "Loft", tags: nil, viewers: nil,
                                    lastEventAt: 42, access: "private")
        let store = PictureStore(directory: dir, privateDirectory: priv)
        await store.keepLocal(image, data: data, channel: channel, shape: .card)
        XCTAssertNotNil(store.remembered("loft", .card))

        let again = PictureStore(directory: dir, privateDirectory: priv)
        let loaded = await again.fromDisk("loft", .card, isPrivate: true)
        XCTAssertNotNil(loaded, "a private still is read back from the protected cache")
        again.forget("loft")
        let gone = await again.fromDisk("loft", .card, isPrivate: true)
        XCTAssertNil(gone, "losing the key deletes the private still")
    }

    func testALocalStillIsProvisionalSoTheServerIsAskedAgain() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let priv = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer {
            try? FileManager.default.removeItem(at: dir)
            try? FileManager.default.removeItem(at: priv)
        }
        let image = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { ctx in
            UIColor.orange.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
        }
        let data = try XCTUnwrap(image.jpegData(compressionQuality: 0.8))
        let channel = PublicChannel(channelId: "loft", label: "Loft", tags: nil, viewers: nil,
                                    lastEventAt: 42, access: "private")
        let store = PictureStore(directory: dir, privateDirectory: priv)
        await store.keepLocal(image, data: data, channel: channel, shape: .card)
        XCTAssertEqual(store.heldVersion("loft", .card), 42)
        XCTAssertFalse(store.heldIsCurrent("loft", .card))
        XCTAssertTrue(store.isLocal("loft", .card))
        XCTAssertFalse(store.needsLocalRedraw("loft", .card, wanted: 42),
                       "the same scene is not drawn again")
        XCTAssertTrue(store.needsLocalRedraw("loft", .card, wanted: 43),
                      "a newer scene is drawn again")
        XCTAssertFalse(PictureStore.isFresh(held: 42, isCurrent: false, age: 0, wanted: 43))
    }
}

final class ThumbOriginTests: XCTestCase {
    func testANamedThumbnailOnAnotherHostIsIgnored() {
        let gallery = GalleryClient(baseURL: URL(string: "https://idlescreens.com")!)
        XCTAssertNil(gallery.resolveThumb("https://evil.example/thumb.jpg"))
        XCTAssertNil(gallery.resolveThumb("http://idlescreens.com/c/loft/thumb.jpg"))
        XCTAssertEqual(gallery.resolveThumb("/c/loft/thumb.jpg")?.host, "idlescreens.com")
        XCTAssertTrue(GalleryClient.sameOrigin(URL(string: "https://idlescreens.com/c/a/og.jpg")!,
                                               as: URL(string: "https://idlescreens.com")!))
    }
}

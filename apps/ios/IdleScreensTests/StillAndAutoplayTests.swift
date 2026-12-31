import SwiftUI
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

    func testTheStillObjectNamesTheUrlVersionAndReadyFlag() throws {
        let json = ##"{"id":"loft","thumb":{"url":"/c/loft/still.jpg","portraitUrl":"/c/loft/still.jpg?aspect=portrait","version":"a1b2c3d4.1798755592826.1798755592901","ready":true}}"##
        let row = try JSONDecoder().decode(PublicChannel.self, from: Data(json.utf8))
        XCTAssertEqual(row.thumbUrl, "/c/loft/still.jpg")
        XCTAssertEqual(row.thumbPortraitUrl, "/c/loft/still.jpg?aspect=portrait")
        XCTAssertEqual(row.thumbVersion, "a1b2c3d4.1798755592826.1798755592901")
        XCTAssertEqual(row.thumbReady, true)
        XCTAssertEqual(row.pictureStamp, "a1b2c3d4.1798755592826.1798755592901")
    }

    func testAStillThatIsNotReadyIsNotFetched() throws {
        let json = ##"{"id":"loft","lastEvent":{"at":9},"thumb":{"url":"/c/loft/still.jpg","version":"a1b2c3d4.1.2","ready":false}}"##
        let row = try JSONDecoder().decode(PublicChannel.self, from: Data(json.utf8))
        let gallery = GalleryClient(baseURL: URL(string: "https://idlescreens.com")!)
        XCTAssertEqual(row.thumbReady, false)
        XCTAssertTrue(gallery.stillURLs(for: row, portrait: false).isEmpty)
        XCTAssertEqual(row.pictureStamp, "a1b2c3d4.1.2")
    }

    func testAChannelWithNoSceneAnswersNoStill() {
        XCTAssertTrue(ThumbImage<EmptyView>.isMissing(status: 404))
        XCTAssertFalse(ThumbImage<EmptyView>.isTransient(status: 404))
        XCTAssertTrue(ThumbImage<EmptyView>.isTransient(status: 202))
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
        XCTAssertEqual(store.heldVersion("loft", .card), "42")
        XCTAssertFalse(store.heldIsCurrent("loft", .card))
        XCTAssertTrue(store.isLocal("loft", .card))
        XCTAssertFalse(store.needsLocalRedraw("loft", .card, wanted: "42"),
                       "the same scene is not drawn again")
        XCTAssertTrue(store.needsLocalRedraw("loft", .card, wanted: "43"),
                      "a newer scene is drawn again")
        XCTAssertFalse(PictureStore.isFresh(held: "42", isCurrent: false, age: 0, wanted: "43"))
    }

    func testAPrivateServerStillIsReadEvenWhenThePublicCacheHasALocalDrawing() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let priv = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer {
            try? FileManager.default.removeItem(at: dir)
            try? FileManager.default.removeItem(at: priv)
        }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: priv, withIntermediateDirectories: true)
        let local = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { ctx in
            UIColor.orange.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
        }
        let server = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { ctx in
            UIColor.blue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
        }
        let key = PictureStore.key("loft", .card)
        try XCTUnwrap(local.jpegData(compressionQuality: 0.8))
            .write(to: dir.appendingPathComponent("\(key)~42~local.jpg"))
        try XCTUnwrap(server.jpegData(compressionQuality: 0.8))
            .write(to: priv.appendingPathComponent("\(key)~42.jpg"))

        let store = PictureStore(directory: dir, privateDirectory: priv)
        let loaded = await store.fromDisk("loft", .card, isPrivate: true)
        XCTAssertNotNil(loaded, "the private server still is the file for a private channel")
        XCTAssertFalse(store.isLocal("loft", .card), "a local drawing in the other cache does not rename this file")
        XCTAssertTrue(store.heldIsCurrent("loft", .card))
    }
}

final class LocalStillFilingTests: XCTestCase {
    func testAStaleSceneIsNotFiledUnderTheNewListingTime() {
        XCTAssertFalse(ChannelDetails.mayFileLocalStill(detailLoaded: true, knowsDetail: true, fresh: false),
                       "the listing moved on and the scene on the row is the previous one")
        XCTAssertTrue(ChannelDetails.mayFileLocalStill(detailLoaded: true, knowsDetail: true, fresh: true))
        XCTAssertTrue(ChannelDetails.mayFileLocalStill(detailLoaded: true, knowsDetail: false, fresh: false),
                      "a row read whole carries its own scene")
        XCTAssertFalse(ChannelDetails.mayFileLocalStill(detailLoaded: false, knowsDetail: false, fresh: false))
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

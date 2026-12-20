import XCTest
import Foundation
@testable import MusicLabCore

final class DiscoveryDTOTests: XCTestCase {

    func testDecodeDiscoverySettingsResponse() throws {
        let json = """
        {
          "configured": true,
          "syncEnabled": true,
          "navidrome": { "configured": true, "username": "listener", "url": "http://192.168.1.20:4533" },
          "listenbrainz": { "configured": true, "username": "lbuser" },
          "lastSyncAt": "2026-12-18T17:00:00.000Z",
          "lastSyncStatus": "partial",
          "lastSyncError": null,
          "scrobbleCount": 12,
          "scrobbleLedgerCount": 15,
          "rejectedScrobbleCount": 1,
          "skippedScrobbleCount": 2,
          "lastSyncedAt": "2026-12-18T17:00:00.000Z",
          "syncIntervalSeconds": 900,
          "storefront": "us"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(DiscoverySettingsResponse.self, from: json)
        XCTAssertTrue(settings.configured)
        XCTAssertTrue(settings.syncEnabled)
        XCTAssertEqual(settings.navidrome.username, "listener")
        XCTAssertEqual(settings.navidrome.url, "http://192.168.1.20:4533")
        XCTAssertNil(settings.listenbrainz.url)
        XCTAssertEqual(settings.listenbrainz.username, "lbuser")
        XCTAssertNil(settings.lastSyncError)
        XCTAssertEqual(settings.lastSyncStatus, "partial")
        XCTAssertEqual(settings.scrobbleCount, 12)
        XCTAssertEqual(settings.scrobbleLedgerCount, 15)
        XCTAssertEqual(settings.rejectedScrobbleCount, 1)
        XCTAssertEqual(settings.skippedScrobbleCount, 2)
        XCTAssertEqual(settings.syncIntervalSeconds, 900)
        XCTAssertEqual(settings.storefront, "us")
    }

    func testDecodeDiscoverySettingsResponseWithNullUsernames() throws {
        let json = """
        {
          "configured": false,
          "syncEnabled": false,
          "navidrome": { "configured": false, "username": null, "url": null },
          "listenbrainz": { "configured": false, "username": null },
          "lastSyncAt": null,
          "lastSyncStatus": null,
          "lastSyncError": null,
          "scrobbleCount": 0,
          "scrobbleLedgerCount": 0,
          "rejectedScrobbleCount": 0,
          "skippedScrobbleCount": 0,
          "lastSyncedAt": null,
          "syncIntervalSeconds": 900,
          "storefront": "us"
        }
        """.data(using: .utf8)!

        let settings = try JSONDecoder().decode(DiscoverySettingsResponse.self, from: json)
        XCTAssertFalse(settings.configured)
        XCTAssertNil(settings.navidrome.username)
        XCTAssertNil(settings.listenbrainz.username)
        XCTAssertNil(settings.lastSyncAt)
        XCTAssertNil(settings.lastSyncedAt)
    }

    func testEncodeDiscoverySettingsUpdateOmitsNilFields() throws {
        let update = DiscoverySettingsUpdate(
            navidromeUrl: "http://192.168.1.20:4533",
            navidromeUsername: "listener",
            navidromePassword: "secret",
            listenBrainzToken: nil,
            syncEnabled: nil
        )
        let data = try JSONEncoder().encode(update)
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(Set(obj.keys), ["navidromeUrl", "navidromeUsername", "navidromePassword"])
        XCTAssertEqual(obj["navidromeUrl"] as? String, "http://192.168.1.20:4533")
        XCTAssertEqual(obj["navidromeUsername"] as? String, "listener")
        XCTAssertEqual(obj["navidromePassword"] as? String, "secret")

        let toggleOnly = DiscoverySettingsUpdate(syncEnabled: false)
        let toggleData = try JSONEncoder().encode(toggleOnly)
        let toggleObj = try XCTUnwrap(JSONSerialization.jsonObject(with: toggleData) as? [String: Any])
        XCTAssertEqual(Set(toggleObj.keys), ["syncEnabled"])
        XCTAssertEqual(toggleObj["syncEnabled"] as? Bool, false)
    }

    func testDecodeDiscoverySyncResponse() throws {
        let json = """
        {
          "ok": true,
          "status": "ok",
          "fetched": 20,
          "newScrobbles": 18,
          "synced": 17,
          "rejected": 1,
          "skipped": 0,
          "cursorTime": 1700000100,
          "settings": {
            "configured": true,
            "syncEnabled": true,
            "navidrome": { "configured": true, "username": "listener", "url": null },
            "listenbrainz": { "configured": true, "username": "lbuser" },
            "lastSyncAt": "2026-12-18T17:00:00.000Z",
            "lastSyncStatus": "partial",
            "lastSyncError": null,
            "scrobbleCount": 17,
            "scrobbleLedgerCount": 18,
            "rejectedScrobbleCount": 1,
            "skippedScrobbleCount": 0,
            "lastSyncedAt": "2026-12-18T17:00:00.000Z",
            "syncIntervalSeconds": 900,
            "storefront": "us"
          }
        }
        """.data(using: .utf8)!

        let response = try JSONDecoder().decode(DiscoverySyncResponse.self, from: json)
        XCTAssertTrue(response.ok)
        XCTAssertEqual(response.status, "ok")
        XCTAssertEqual(response.fetched, 20)
        XCTAssertEqual(response.newScrobbles, 18)
        XCTAssertEqual(response.synced, 17)
        XCTAssertEqual(response.rejected, 1)
        XCTAssertEqual(response.cursorTime, 1700000100)
        XCTAssertEqual(response.settings.scrobbleCount, 17)
    }

    func testDecodeDiscoveryRecommendationsResponse() throws {
        let json = """
        {
          "generatedAt": "2026-12-18T17:00:00.000Z",
          "expiresAt": "2026-12-18T23:00:00.000Z",
          "seedCount": 20,
          "stale": false,
          "items": [
            {
              "id": "aaaaaaa1-1111-4111-8111-111111111111",
              "recordingMbid": "aaaaaaa1-1111-4111-8111-111111111111",
              "score": 140.5,
              "appleTrackId": "1001",
              "seedTitle": "KATAMARI",
              "seedArtist": "femtanyl",
              "item": {
                "id": "1001",
                "type": "song",
                "title": "Recommended Song",
                "artistName": "Recommended Artist",
                "albumName": "Recommended Album",
                "releaseDate": "2024-01-01",
                "artworkUrl": "https://art.example/600x600.jpg",
                "trackCount": 0,
                "appleMusicUrl": "https://music.apple.com/us/song/1001",
                "genre": "Pop",
                "tracks": [],
                "isSingle": false,
                "previewUrl": "https://preview.example/1001.m4a"
              }
            }
          ]
        }
        """.data(using: .utf8)!

        let response = try JSONDecoder().decode(DiscoveryRecommendationsResponse.self, from: json)
        XCTAssertFalse(response.stale)
        XCTAssertEqual(response.seedCount, 20)
        XCTAssertEqual(response.expiresAt, "2026-12-18T23:00:00.000Z")
        XCTAssertEqual(response.items.count, 1)

        let entry = response.items[0]
        XCTAssertEqual(entry.id, "aaaaaaa1-1111-4111-8111-111111111111")
        XCTAssertEqual(entry.recordingMbid, entry.id)
        XCTAssertEqual(entry.score, 140.5, accuracy: 0.001)
        XCTAssertEqual(entry.appleTrackId, "1001")
        XCTAssertEqual(entry.seedTitle, "KATAMARI")
        XCTAssertEqual(entry.seedArtist, "femtanyl")
        XCTAssertEqual(entry.item.type, .song)
        XCTAssertEqual(entry.item.title, "Recommended Song")
        XCTAssertEqual(entry.item.artistName, "Recommended Artist")
        XCTAssertEqual(entry.item.albumName, "Recommended Album")
        XCTAssertEqual(entry.item.previewUrl, "https://preview.example/1001.m4a")
        XCTAssertEqual(entry.item.artworkUrl, "https://art.example/600x600.jpg")
        XCTAssertEqual(entry.item.appleMusicUrl, "https://music.apple.com/us/song/1001")
    }

    func testDecodeDiscoveryRecommendationsDefaultsMissingOptionalFields() throws {
        let json = """
        {
          "generatedAt": "2026-12-18T17:00:00.000Z",
          "items": []
        }
        """.data(using: .utf8)!

        let response = try JSONDecoder().decode(DiscoveryRecommendationsResponse.self, from: json)
        XCTAssertFalse(response.stale)
        XCTAssertTrue(response.items.isEmpty)
        XCTAssertEqual(response.seedCount, 0)
        XCTAssertNil(response.expiresAt)
    }

    func testLibraryIndexMatcherNormalizesSuffixes() {
        let matcher = LibraryIndexMatcher(
            songKeys: ["femtanyl|katamari", "surf curse|freaks"],
            albumKeys: ["femtanyl|chaser"]
        )
        XCTAssertTrue(matcher.containsSong(artist: "femtanyl", title: "KATAMARI (Single)"))
        XCTAssertTrue(matcher.containsSong(artist: "Surf Curse", title: "Freaks [Remastered]"))
        XCTAssertTrue(matcher.containsAlbum(artist: "femtanyl", title: "CHASER - EP"))
        XCTAssertFalse(matcher.containsSong(artist: "femtanyl", title: "Other Song"))
    }

    func testDecodeDiscoveryStatsAndReleases() throws {
        let statsJson = """
        {
          "range": "30d",
          "totalListens": 420,
          "uniqueTracks": 120,
          "uniqueArtists": 35,
          "totalDurationMs": 72000000,
          "topArtists": [{ "artist": "femtanyl", "playCount": 42, "totalDurationMs": 6000000, "lastPlayedAt": "2026-12-18T00:00:00.000Z" }],
          "topTracks": [{ "title": "KATAMARI", "artist": "femtanyl", "album": "CHASER", "playCount": 18, "totalDurationMs": 2700000 }],
          "dailyActivity": [{ "date": "2026-12-17", "count": 15 }]
        }
        """.data(using: .utf8)!
        let stats = try JSONDecoder().decode(DiscoveryStatsResponse.self, from: statsJson)
        XCTAssertEqual(stats.totalListens, 420)
        XCTAssertEqual(stats.topArtists.first?.artist, "femtanyl")
        XCTAssertEqual(stats.topTracks.first?.title, "KATAMARI")
        XCTAssertEqual(stats.dailyActivity.first?.count, 15)
        // Older backends omit streak fields; they decode as zero.
        XCTAssertEqual(stats.currentStreak, 0)
        XCTAssertEqual(stats.longestStreak, 0)
        XCTAssertEqual(stats.activeDays, 0)

        let streakStatsJson = """
        {
          "range": "30d",
          "totalListens": 420,
          "uniqueTracks": 120,
          "uniqueArtists": 35,
          "totalDurationMs": 72000000,
          "currentStreak": 27,
          "longestStreak": 51,
          "activeDays": 78,
          "topArtists": [],
          "topTracks": [],
          "dailyActivity": []
        }
        """.data(using: .utf8)!
        let streakStats = try JSONDecoder().decode(DiscoveryStatsResponse.self, from: streakStatsJson)
        XCTAssertEqual(streakStats.currentStreak, 27)
        XCTAssertEqual(streakStats.longestStreak, 51)
        XCTAssertEqual(streakStats.activeDays, 78)

        let relJson = """
        {
          "generatedAt": "2026-12-18T00:00:00.000Z",
          "artistCount": 10,
          "windowDays": 90,
          "items": [
            {
              "id": "alb-1",
              "matchedArtist": "femtanyl",
              "releaseDate": "2026-12-01",
              "isSingle": true,
              "item": {
                "id": "alb-1",
                "type": "album",
                "title": "New Single",
                "artistName": "femtanyl",
                "trackCount": 1,
                "tracks": [],
                "appleMusicUrl": "https://music.apple.com/us/album/alb-1"
              }
            }
          ]
        }
        """.data(using: .utf8)!
        let releases = try JSONDecoder().decode(DiscoveryReleasesResponse.self, from: relJson)
        XCTAssertEqual(releases.items.count, 1)
        XCTAssertEqual(releases.items.first?.matchedArtist, "femtanyl")
        XCTAssertTrue(releases.items.first?.isSingle ?? false)
    }
}

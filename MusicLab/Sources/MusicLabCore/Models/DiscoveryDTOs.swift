import Foundation

// MARK: - Discovery settings (/discovery/settings, /discovery/status)

public struct DiscoveryCredentialStatus: Codable, Hashable, Sendable {
    public let configured: Bool
    public let username: String?
    /// Custom Navidrome server URL (Navidrome status only); `nil` means the
    /// server's configured default is used.
    public let url: String?

    public init(configured: Bool, username: String? = nil, url: String? = nil) {
        self.configured = configured
        self.username = username
        self.url = url
    }
}

public struct DiscoverySettingsResponse: Codable, Hashable, Sendable {
    public let configured: Bool
    public let syncEnabled: Bool
    public let navidrome: DiscoveryCredentialStatus
    public let listenbrainz: DiscoveryCredentialStatus
    public let lastSyncAt: String?
    public let lastSyncStatus: String?
    public let lastSyncError: String?
    public let scrobbleCount: Int
    public let scrobbleLedgerCount: Int
    public let rejectedScrobbleCount: Int
    public let skippedScrobbleCount: Int
    public let lastSyncedAt: String?
    public let syncIntervalSeconds: Int
    public let storefront: String

    public init(
        configured: Bool,
        syncEnabled: Bool,
        navidrome: DiscoveryCredentialStatus = DiscoveryCredentialStatus(configured: false),
        listenbrainz: DiscoveryCredentialStatus = DiscoveryCredentialStatus(configured: false),
        lastSyncAt: String? = nil,
        lastSyncStatus: String? = nil,
        lastSyncError: String? = nil,
        scrobbleCount: Int = 0,
        scrobbleLedgerCount: Int = 0,
        rejectedScrobbleCount: Int = 0,
        skippedScrobbleCount: Int = 0,
        lastSyncedAt: String? = nil,
        syncIntervalSeconds: Int = 900,
        storefront: String = "us"
    ) {
        self.configured = configured
        self.syncEnabled = syncEnabled
        self.navidrome = navidrome
        self.listenbrainz = listenbrainz
        self.lastSyncAt = lastSyncAt
        self.lastSyncStatus = lastSyncStatus
        self.lastSyncError = lastSyncError
        self.scrobbleCount = scrobbleCount
        self.scrobbleLedgerCount = scrobbleLedgerCount
        self.rejectedScrobbleCount = rejectedScrobbleCount
        self.skippedScrobbleCount = skippedScrobbleCount
        self.lastSyncedAt = lastSyncedAt
        self.syncIntervalSeconds = syncIntervalSeconds
        self.storefront = storefront
    }
}

/// Partial update body for `PUT /discovery/settings`. `nil` fields are omitted
/// from the encoded JSON so the server only validates/updates what changed.
public struct DiscoverySettingsUpdate: Codable, Sendable {
    public let navidromeUrl: String?
    public let navidromeUsername: String?
    public let navidromePassword: String?
    public let listenBrainzToken: String?
    public let syncEnabled: Bool?

    public init(
        navidromeUrl: String? = nil,
        navidromeUsername: String? = nil,
        navidromePassword: String? = nil,
        listenBrainzToken: String? = nil,
        syncEnabled: Bool? = nil
    ) {
        self.navidromeUrl = navidromeUrl
        self.navidromeUsername = navidromeUsername
        self.navidromePassword = navidromePassword
        self.listenBrainzToken = listenBrainzToken
        self.syncEnabled = syncEnabled
    }
}

// MARK: - Discovery sync (POST /discovery/sync)

public struct DiscoverySyncResponse: Codable, Sendable {
    public let ok: Bool
    public let status: String
    public let fetched: Int
    public let newScrobbles: Int
    public let synced: Int
    public let rejected: Int
    public let skipped: Int
    public let cursorTime: Int?
    public let settings: DiscoverySettingsResponse

    public init(
        ok: Bool = true,
        status: String,
        fetched: Int = 0,
        newScrobbles: Int = 0,
        synced: Int = 0,
        rejected: Int = 0,
        skipped: Int = 0,
        cursorTime: Int? = nil,
        settings: DiscoverySettingsResponse
    ) {
        self.ok = ok
        self.status = status
        self.fetched = fetched
        self.newScrobbles = newScrobbles
        self.synced = synced
        self.rejected = rejected
        self.skipped = skipped
        self.cursorTime = cursorTime
        self.settings = settings
    }
}

// MARK: - Discovery recommendations (GET /discovery/recommendations)

public struct DiscoveryRecommendationItem: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let recordingMbid: String
    public let score: Double
    public let appleTrackId: String
    public let seedTitle: String?
    public let seedArtist: String?
    public let item: CatalogItem

    public init(
        id: String,
        recordingMbid: String,
        score: Double,
        appleTrackId: String,
        seedTitle: String? = nil,
        seedArtist: String? = nil,
        item: CatalogItem
    ) {
        self.id = id
        self.recordingMbid = recordingMbid
        self.score = score
        self.appleTrackId = appleTrackId
        self.seedTitle = seedTitle
        self.seedArtist = seedArtist
        self.item = item
    }
}

public struct DiscoveryRecommendationsResponse: Codable, Sendable {
    public let generatedAt: String
    public let expiresAt: String?
    public let seedCount: Int
    public let items: [DiscoveryRecommendationItem]
    public let stale: Bool

    public init(
        generatedAt: String,
        expiresAt: String? = nil,
        seedCount: Int = 0,
        items: [DiscoveryRecommendationItem],
        stale: Bool = false
    ) {
        self.generatedAt = generatedAt
        self.expiresAt = expiresAt
        self.seedCount = seedCount
        self.items = items
        self.stale = stale
    }

    private enum CodingKeys: String, CodingKey {
        case generatedAt, expiresAt, seedCount, items, stale
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        generatedAt = try container.decode(String.self, forKey: .generatedAt)
        expiresAt = try container.decodeIfPresent(String.self, forKey: .expiresAt)
        items = try container.decode([DiscoveryRecommendationItem].self, forKey: .items)
        seedCount = try container.decodeIfPresent(Int.self, forKey: .seedCount) ?? items.count
        stale = try container.decodeIfPresent(Bool.self, forKey: .stale) ?? false
    }
}

// MARK: - Dismiss (POST /discovery/dismiss)

public struct DiscoveryDismissRequest: Encodable, Sendable {
    public let recordingMbid: String
    public let appleTrackId: String?

    public init(recordingMbid: String, appleTrackId: String? = nil) {
        self.recordingMbid = recordingMbid
        self.appleTrackId = appleTrackId
    }
}

public struct DiscoveryDismissResponse: Codable, Sendable {
    public let ok: Bool
    public let recordingMbid: String?
}

// MARK: - Library Index (GET /discovery/library-index)

public struct DiscoveryLibraryIndexResponse: Codable, Sendable {
    public let source: String
    public let fetchedAt: String
    public let songCount: Int
    public let albumCount: Int
    public let songKeys: [String]
    public let albumKeys: [String]

    public init(
        source: String,
        fetchedAt: String,
        songCount: Int,
        albumCount: Int,
        songKeys: [String],
        albumKeys: [String]
    ) {
        self.source = source
        self.fetchedAt = fetchedAt
        self.songCount = songCount
        self.albumCount = albumCount
        self.songKeys = songKeys
        self.albumKeys = albumKeys
    }
}

/// Fast client-side matcher for "Already in Library" badges across Search,
/// Artist, and Item Detail views. Uses the same normalization rules as the
/// backend's `normalizeLibraryText`.
public struct LibraryIndexMatcher: Sendable {
    public let songKeys: Set<String>
    public let albumKeys: Set<String>

    public init(songKeys: Set<String> = [], albumKeys: Set<String> = []) {
        self.songKeys = songKeys
        self.albumKeys = albumKeys
    }

    public init(response: DiscoveryLibraryIndexResponse) {
        self.songKeys = Set(response.songKeys)
        self.albumKeys = Set(response.albumKeys)
    }

    public var isEmpty: Bool {
        songKeys.isEmpty && albumKeys.isEmpty
    }

    public static func normalize(_ raw: String) -> String {
        var value = raw.lowercased()
        // Strip parenthetical and bracketed suffixes like "(feat. ...)", "[Deluxe]".
        value = value.replacingOccurrences(of: #"\s*[\(\[][^)\]]*[\)\]]\s*"#, with: " ", options: .regularExpression)
        value = value.replacingOccurrences(of: #"\s*-\s*(single|ep)\s*$"#, with: "", options: .regularExpression)
        value = value.replacingOccurrences(of: #"[^\p{L}\p{N}]+"#, with: " ", options: .regularExpression)
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func key(artist: String, title: String) -> String? {
        let a = normalize(artist)
        let t = normalize(title)
        guard !a.isEmpty, !t.isEmpty else { return nil }
        return "\(a)|\(t)"
    }

    public func containsSong(artist: String, title: String) -> Bool {
        guard let k = Self.key(artist: artist, title: title) else { return false }
        return songKeys.contains(k)
    }

    public func containsAlbum(artist: String, title: String) -> Bool {
        guard let k = Self.key(artist: artist, title: title) else { return false }
        return albumKeys.contains(k)
    }

    public func contains(item: CatalogItem) -> Bool {
        switch item.type {
        case .song:
            return containsSong(artist: item.artistName, title: item.title)
        case .album:
            return containsAlbum(artist: item.artistName, title: item.title)
                || ((item.isSingle ?? false) && containsSong(artist: item.artistName, title: item.title))
        case .playlist, .artist:
            return false
        }
    }
}

// MARK: - Listening Stats (GET /discovery/stats)

public enum DiscoveryStatsRange: String, CaseIterable, Identifiable, Sendable {
    case sevenDays = "7d"
    case thirtyDays = "30d"
    case ninetyDays = "90d"
    case allTime = "all"

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .sevenDays: return "7D"
        case .thirtyDays: return "30D"
        case .ninetyDays: return "90D"
        case .allTime: return "All"
        }
    }
}

public struct DiscoveryTopArtist: Codable, Identifiable, Hashable, Sendable {
    public var id: String { artist }
    public let artist: String
    public let playCount: Int
    public let totalDurationMs: Int
    public let lastPlayedAt: String?
}

public struct DiscoveryTopTrack: Codable, Identifiable, Hashable, Sendable {
    public var id: String { "\(artist)|\(title)" }
    public let title: String
    public let artist: String
    public let album: String?
    public let playCount: Int
    public let totalDurationMs: Int
}

public struct DiscoveryDailyActivity: Codable, Identifiable, Hashable, Sendable {
    public var id: String { date }
    public let date: String
    public let count: Int
}

public struct DiscoveryStatsResponse: Codable, Sendable {
    public let range: String
    public let totalListens: Int
    public let uniqueTracks: Int
    public let uniqueArtists: Int
    public let totalDurationMs: Int
    public let topArtists: [DiscoveryTopArtist]
    public let topTracks: [DiscoveryTopTrack]
    public let dailyActivity: [DiscoveryDailyActivity]
    /// Consecutive days with at least one listen, ending today (or yesterday
    /// while today's listening window is still open). All-time, not range-scoped.
    public let currentStreak: Int
    public let longestStreak: Int
    public let activeDays: Int

    private enum CodingKeys: String, CodingKey {
        case range, totalListens, uniqueTracks, uniqueArtists, totalDurationMs
        case topArtists, topTracks, dailyActivity
        case currentStreak, longestStreak, activeDays
    }

    public init(
        range: String,
        totalListens: Int,
        uniqueTracks: Int,
        uniqueArtists: Int,
        totalDurationMs: Int,
        topArtists: [DiscoveryTopArtist],
        topTracks: [DiscoveryTopTrack],
        dailyActivity: [DiscoveryDailyActivity],
        currentStreak: Int = 0,
        longestStreak: Int = 0,
        activeDays: Int = 0
    ) {
        self.range = range
        self.totalListens = totalListens
        self.uniqueTracks = uniqueTracks
        self.uniqueArtists = uniqueArtists
        self.totalDurationMs = totalDurationMs
        self.topArtists = topArtists
        self.topTracks = topTracks
        self.dailyActivity = dailyActivity
        self.currentStreak = currentStreak
        self.longestStreak = longestStreak
        self.activeDays = activeDays
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        range = try c.decode(String.self, forKey: .range)
        totalListens = try c.decode(Int.self, forKey: .totalListens)
        uniqueTracks = try c.decode(Int.self, forKey: .uniqueTracks)
        uniqueArtists = try c.decode(Int.self, forKey: .uniqueArtists)
        totalDurationMs = try c.decode(Int.self, forKey: .totalDurationMs)
        topArtists = try c.decode([DiscoveryTopArtist].self, forKey: .topArtists)
        topTracks = try c.decode([DiscoveryTopTrack].self, forKey: .topTracks)
        dailyActivity = try c.decode([DiscoveryDailyActivity].self, forKey: .dailyActivity)
        currentStreak = try c.decodeIfPresent(Int.self, forKey: .currentStreak) ?? 0
        longestStreak = try c.decodeIfPresent(Int.self, forKey: .longestStreak) ?? 0
        activeDays = try c.decodeIfPresent(Int.self, forKey: .activeDays) ?? 0
    }
}

// MARK: - New Release Radar (GET /discovery/releases)

public struct DiscoveryReleaseItem: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let matchedArtist: String
    public let releaseDate: String
    public let isSingle: Bool
    public let item: CatalogItem
}

public struct DiscoveryReleasesResponse: Codable, Sendable {
    public let generatedAt: String
    public let expiresAt: String?
    public let artistCount: Int
    public let windowDays: Int
    public let stale: Bool
    public let items: [DiscoveryReleaseItem]

    private enum CodingKeys: String, CodingKey {
        case generatedAt, expiresAt, artistCount, windowDays, stale, items
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        generatedAt = try container.decode(String.self, forKey: .generatedAt)
        expiresAt = try container.decodeIfPresent(String.self, forKey: .expiresAt)
        artistCount = try container.decodeIfPresent(Int.self, forKey: .artistCount) ?? 0
        windowDays = try container.decodeIfPresent(Int.self, forKey: .windowDays) ?? 90
        stale = try container.decodeIfPresent(Bool.self, forKey: .stale) ?? false
        items = try container.decode([DiscoveryReleaseItem].self, forKey: .items)
    }
}

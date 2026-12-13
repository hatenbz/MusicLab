import Foundation

public enum JobState: String, Codable, CaseIterable, Identifiable, Sendable {
    case queued = "queued"
    case resolving = "resolving"
    case downloading = "downloading"
    case processing = "processing"
    case waitingForNavidrome = "waiting_for_navidrome"
    case verifying = "verifying"
    case completed = "completed"
    case failed = "failed"
    case cancelled = "cancelled"
    
    public var id: String { rawValue }
    
    public var displayName: String {
        switch self {
        case .queued: return "Queued"
        case .resolving: return "Resolving URL"
        case .downloading: return "Downloading"
        case .processing: return "Processing Audio"
        case .waitingForNavidrome: return "Finalizing"
        case .verifying: return "Finalizing"
        case .completed: return "Complete"
        case .failed: return "Failed"
        case .cancelled: return "Cancelled"
        }
    }
    
    public var iconName: String {
        switch self {
        case .queued: return "clock"
        case .resolving: return "network"
        case .downloading: return "arrow.down.circle"
        case .processing: return "gearshape.2"
        case .waitingForNavidrome: return "arrow.triangle.2.circlepath"
        case .verifying: return "checkmark.shield"
        case .completed: return "checkmark.circle.fill"
        case .failed: return "exclamationmark.triangle.fill"
        case .cancelled: return "xmark.circle"
        }
    }
    
    public var isActive: Bool {
        switch self {
        case .queued, .resolving, .downloading, .processing, .waitingForNavidrome, .verifying:
            return true
        case .completed, .failed, .cancelled:
            return false
        }
    }
}

public enum JobStage: String, Codable, Sendable {
    case resolving = "resolving"
    case fetching = "fetching"
    case converting = "converting"
    case tagging = "tagging"
    case moving = "moving"
    case verifying = "verifying"
    case done = "done"
    case error = "error"
    
    public var displayName: String {
        switch self {
        case .resolving: return "Resolving metadata"
        case .fetching: return "Downloading audio"
        case .converting: return "Transcoding"
        case .tagging: return "Tagging & lyrics"
        case .moving: return "Placing in music folder"
        case .verifying: return "Finalizing"
        case .done: return "Finished"
        case .error: return "Error"
        }
    }
    
    public var stepIndex: Int {
        switch self {
        case .resolving: return 0
        case .fetching: return 1
        case .converting: return 2
        case .tagging: return 2
        case .moving: return 3
        case .verifying: return 4
        case .done: return 5
        case .error: return 0
        }
    }
}

public struct JobAddedTrack: Codable, Hashable, Sendable {
    public let title: String
    public let artist: String
    public let album: String
    public let path: String
    
    public init(title: String, artist: String, album: String, path: String) {
        self.title = title
        self.artist = artist
        self.album = album
        self.path = path
    }
}

public struct JobFailedTrack: Codable, Hashable, Sendable, Identifiable {
    public var id: String { "\(url)|\(title)|\(artist)" }
    public let title: String
    public let artist: String
    public let album: String
    public let url: String
    public let reason: String?

    public init(title: String, artist: String, album: String, url: String = "", reason: String? = nil) {
        self.title = title
        self.artist = artist
        self.album = album
        self.url = url
        self.reason = reason
    }
}

public struct JobNavidromeStatus: Codable, Hashable, Sendable {
    public let verified: Bool
    public let checkedAt: Date?
    public let matches: Int
    
    public init(verified: Bool, checkedAt: Date? = nil, matches: Int = 0) {
        self.verified = verified
        self.checkedAt = checkedAt
        self.matches = matches
    }
}

public struct JobErrorDetail: Codable, Hashable, Sendable {
    public let code: String
    public let message: String
    public let details: String?
    
    public init(code: String, message: String, details: String? = nil) {
        self.code = code
        self.message = message
        self.details = details
    }
}

public struct Job: Identifiable, Codable, Hashable, Sendable {
    public let id: String
    public let type: String
    public let url: String
    public let name: String
    public var artistName: String?
    public var artworkUrl: String?
    public var state: JobState
    public var stage: JobStage?
    public var progressHint: String?
    public var progressPercent: Double?
    public var progressCompleted: Int?
    public var progressTotal: Int?
    public var etaSeconds: Int?
    public var speedText: String?
    public let createdAt: Date
    public var updatedAt: Date
    public var startedAt: Date?
    public var finishedAt: Date?
    public var exitCode: Int?
    public var stdoutTail: String?
    public var stderrTail: String?
    public var addedTracks: [JobAddedTrack]
    public var failedTracks: [JobFailedTrack]
    public var navidrome: JobNavidromeStatus?
    public var error: JobErrorDetail?
    
    public init(
        id: String = UUID().uuidString,
        type: String,
        url: String,
        name: String,
        artistName: String? = nil,
        artworkUrl: String? = nil,
        state: JobState,
        stage: JobStage? = nil,
        progressHint: String? = nil,
        progressPercent: Double? = nil,
        progressCompleted: Int? = nil,
        progressTotal: Int? = nil,
        etaSeconds: Int? = nil,
        speedText: String? = nil,
        createdAt: Date = Date(),
        updatedAt: Date = Date(),
        startedAt: Date? = nil,
        finishedAt: Date? = nil,
        exitCode: Int? = nil,
        stdoutTail: String? = nil,
        stderrTail: String? = nil,
        addedTracks: [JobAddedTrack] = [],
        failedTracks: [JobFailedTrack] = [],
        navidrome: JobNavidromeStatus? = nil,
        error: JobErrorDetail? = nil
    ) {
        self.id = id
        self.type = type
        self.url = url
        self.name = name
        self.artistName = artistName
        self.artworkUrl = artworkUrl
        self.state = state
        self.stage = stage
        self.progressHint = progressHint
        self.progressPercent = progressPercent
        self.progressCompleted = progressCompleted
        self.progressTotal = progressTotal
        self.etaSeconds = etaSeconds
        self.speedText = speedText
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.exitCode = exitCode
        self.stdoutTail = stdoutTail
        self.stderrTail = stderrTail
        self.addedTracks = addedTracks
        self.failedTracks = failedTracks
        self.navidrome = navidrome
        self.error = error
    }
}

extension Job {
    /// Whether a live percentage bar should be shown.
    public var showsDownloadProgress: Bool {
        state == .downloading && progressPercent != nil
    }

    /// Human ETA, e.g. "2m 10s left".
    public var etaText: String? {
        guard let eta = etaSeconds, eta >= 0 else { return nil }
        if eta < 60 { return "\(eta)s left" }
        let m = eta / 60
        let rem = eta % 60
        if m < 60 { return rem == 0 ? "\(m)m left" : "\(m)m \(rem)s left" }
        return "\(m / 60)h \(m % 60)m left"
    }

    /// SF Symbol matching the catalog item type of this job.
    public var iconName: String {
        switch type.lowercased() {
        case "song": return "music.note"
        case "album": return "square.stack"
        case "playlist": return "music.note.list"
        case "artist": return "person.crop.circle"
        default: return "music.note"
        }
    }

    /// Splits `"Artist — Title"` job names cleanly when no separate metadata is stored.
    private var splitArtistAndTitle: (artist: String, title: String)? {
        let parts = name.components(separatedBy: " \u{2014} ")
        guard parts.count >= 2 else { return nil }
        let artist = parts[0].trimmingCharacters(in: .whitespacesAndNewlines)
        let title = parts.dropFirst().joined(separator: " \u{2014} ").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !artist.isEmpty, !title.isEmpty else { return nil }
        return (artist, title)
    }

    /// Best-available display title (omits redundant `"Artist — "` prefix when artist is shown separately).
    public var displayTitle: String {
        if let split = splitArtistAndTitle {
            return split.title
        }
        return name
    }

    /// Best-available artist/curator name from stored metadata, completed tracks, or `"Artist — Title"` name formatting.
    public var resolvedArtistName: String? {
        if let explicit = artistName?.trimmingCharacters(in: .whitespacesAndNewlines), !explicit.isEmpty {
            return explicit
        }

        let trackArtists = addedTracks
            .map { $0.artist.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        if !trackArtists.isEmpty {
            let unique = Set(trackArtists)
            if unique.count == 1 || type != "playlist" {
                return trackArtists[0]
            }
            return "Various Artists"
        }

        if let split = splitArtistAndTitle {
            return split.artist
        }

        return nil
    }

    /// Best-available album name inferred from completed tracks when stored.
    public var resolvedAlbumName: String? {
        let albums = addedTracks
            .map { $0.album.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return albums.first
    }
}

import Foundation

public struct BackendHealthServices: Codable, Sendable {
    public struct ServiceItem: Codable, Sendable {
        public let available: Bool?
        public let healthy: Bool?
        public let openSubsonic: Bool?
    }
    public let amdl: ServiceItem?
    public let wrapperLite: ServiceItem?
    public let navidrome: ServiceItem?
}

public struct BackendHealthResponse: Codable, Sendable {
    public let status: String
    public let version: String
    public let timestamp: String
    public let services: BackendHealthServices?
}

public struct JobsListResponse: Codable, Sendable {
    public let jobs: [BackendJobSummary]
}

public struct BackendJobSummary: Codable, Identifiable, Sendable {
    public let id: String
    public let type: String
    public let url: String
    public let name: String
    public let artistName: String?
    public let artworkUrl: String?
    public let state: String
    public let stage: String?
    public let progressHint: String?
    public let progressPercent: Double?
    public let progressCompleted: Int?
    public let progressTotal: Int?
    public let etaSeconds: Int?
    public let speedText: String?
    public let createdAt: String
    public let updatedAt: String
    public let startedAt: String?
    public let finishedAt: String?
    public let exitCode: Int?
    public let stdoutTail: String?
    public let stderrTail: String?
    public let addedTracksCount: Int?
    public let addedTracks: [BackendTrack]?
    public let failedTracksCount: Int?
    public let failedTracks: [BackendFailedTrack]?
    public let navidrome: BackendNavidromeStatus?
}

public struct BackendNavidromeStatus: Codable, Sendable {
    public let verified: Bool
    public let matches: Int
}

public struct BackendTrack: Codable, Sendable {
    public let title: String
    public let artist: String
    public let album: String
    public let path: String
}

public struct BackendFailedTrack: Codable, Sendable {
    public let title: String
    public let artist: String
    public let album: String
    public let url: String
    public let reason: String?
}

public struct BackendJobDetail: Codable, Identifiable, Sendable {
    public let id: String
    public let type: String
    public let url: String
    public let name: String
    public let artistName: String?
    public let artworkUrl: String?
    public let state: String
    public let stage: String?
    public let progressHint: String?
    public let progressPercent: Double?
    public let progressCompleted: Int?
    public let progressTotal: Int?
    public let etaSeconds: Int?
    public let speedText: String?
    public let createdAt: String
    public let updatedAt: String
    public let startedAt: String?
    public let finishedAt: String?
    public let exitCode: Int?
    public let stdoutTail: String?
    public let stderrTail: String?
    public let addedTracks: [BackendTrack]
    public let failedTracks: [BackendFailedTrack]?
    public let navidrome: BackendNavidromeStatus?
}

public struct JobSubmissionRequest: Codable, Sendable {
    public let url: String
    public let name: String?
    public let artistName: String?
    public let artworkUrl: String?
    public let destinationId: String?

    public init(
        url: String,
        name: String? = nil,
        artistName: String? = nil,
        artworkUrl: String? = nil,
        destinationId: String? = nil
    ) {
        self.url = url
        self.name = name
        self.artistName = artistName
        self.artworkUrl = artworkUrl
        self.destinationId = destinationId
    }
}

public struct JobCancelResponse: Codable, Sendable {
    public let id: String
    public let state: String
    public let cancelledAt: String?
}

// MARK: - Destinations (GET /destinations)

public struct BackendDestination: Codable, Sendable, Hashable, Identifiable {
    public let id: String
    public let isDefault: Bool

    public init(id: String, isDefault: Bool = false) {
        self.id = id
        self.isDefault = isDefault
    }
}

public struct DestinationsResponse: Codable, Sendable {
    public let destinations: [BackendDestination]
    public let defaultId: String?
    public let canSelectDestination: Bool?

    public init(
        destinations: [BackendDestination],
        defaultId: String? = nil,
        canSelectDestination: Bool? = nil
    ) {
        self.destinations = destinations
        self.defaultId = defaultId
        self.canSelectDestination = canSelectDestination
    }
}

// MARK: - Logs (GET /logs)

public struct BackendLogEntry: Codable, Sendable, Hashable {
    public let source: String
    public let stream: String?
    public let jobId: String?
    public let at: String?
    public let line: String

    public init(source: String, stream: String? = nil, jobId: String? = nil, at: String? = nil, line: String) {
        self.source = source
        self.stream = stream
        self.jobId = jobId
        self.at = at
        self.line = line
    }
}

public struct LogsPage: Codable, Sendable {
    public let limit: Int
    public let offset: Int
    public let total: Int
    public let hasMore: Bool
}

public struct LogsAvailable: Codable, Sendable {
    public let backend: Bool?
    public let job: Bool?
    public let wrapper: Bool?
}

public struct LogsResponse: Codable, Sendable {
    public let logs: [BackendLogEntry]
    public let page: LogsPage
    public let available: LogsAvailable
}

// MARK: - User Authentication (/auth)

public struct BackendUser: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let username: String
    public let displayName: String
    public let defaultDestinationId: String?
    public let role: String?
    public let avatarUpdatedAt: String?

    public init(
        id: String,
        username: String,
        displayName: String,
        defaultDestinationId: String? = nil,
        role: String? = nil,
        avatarUpdatedAt: String? = nil
    ) {
        self.id = id
        self.username = username
        self.displayName = displayName
        self.defaultDestinationId = defaultDestinationId
        self.role = role
        self.avatarUpdatedAt = avatarUpdatedAt
    }
}

public struct LoginRequest: Codable, Sendable {
    public let username: String
    public let password: String

    public init(username: String, password: String) {
        self.username = username
        self.password = password
    }
}

public struct LoginResponse: Codable, Sendable {
    public let token: String
    public let expiresAt: String?
    public let user: BackendUser
}

public struct AuthMeResponse: Codable, Sendable {
    public let authType: String?
    public let user: BackendUser?
}

public struct ChangePasswordRequest: Codable, Sendable {
    public let currentPassword: String
    public let newPassword: String

    public init(currentPassword: String, newPassword: String) {
        self.currentPassword = currentPassword
        self.newPassword = newPassword
    }
}

public struct OkResponse: Codable, Sendable {
    public let ok: Bool
}

public struct AvatarUploadRequest: Codable, Sendable {
    public let mimeType: String
    public let dataBase64: String

    public init(mimeType: String, dataBase64: String) {
        self.mimeType = mimeType
        self.dataBase64 = dataBase64
    }
}

public struct AvatarResponse: Codable, Sendable {
    public let user: BackendUser
}

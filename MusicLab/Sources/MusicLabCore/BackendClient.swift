import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum BackendClientError: Error, LocalizedError, Sendable {
    case invalidURL
    case unauthorized
    case httpError(statusCode: Int, message: String)
    case decodingError(String)
    case networkError(String)
    
    public var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "Invalid backend URL."
        case .unauthorized:
            return "Unauthorized: Bearer token is invalid or missing."
        case .httpError(let code, let msg):
            return "Backend error (\(code)): \(msg)"
        case .decodingError(let msg):
            return "Couldn't parse the response: \(msg)"
        case .networkError(let msg):
            return "Network error: \(msg)"
        }
    }
}

public actor BackendClient {
    private let session: URLSession
    
    public init(session: URLSession = .shared) {
        self.session = session
    }

    private func normalizedBase(_ raw: String) -> String {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while trimmed.hasSuffix("/") {
            trimmed.removeLast()
        }
        if !trimmed.isEmpty,
           !trimmed.lowercased().hasPrefix("http://"),
           !trimmed.lowercased().hasPrefix("https://") {
            trimmed = "http://\(trimmed)"
        }
        return trimmed
    }
    
    public func checkHealth(baseUrl: String) async throws -> BackendHealthResponse {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/health") else {
            throw BackendClientError.invalidURL
        }
        
        var request = URLRequest(url: url)
        request.timeoutInterval = 5.0
        
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        
        guard http.statusCode == 200 else {
            throw BackendClientError.httpError(statusCode: http.statusCode, message: "Health check returned \(http.statusCode)")
        }
        
        do {
            return try JSONDecoder().decode(BackendHealthResponse.self, from: data)
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }
    
    public func fetchJobs(baseUrl: String, token: String, status: String? = nil) async throws -> [BackendJobSummary] {
        let cleanBase = normalizedBase(baseUrl)
        var components = URLComponents(string: "\(cleanBase)/jobs")
        if let status = status {
            components?.queryItems = [URLQueryItem(name: "status", value: status)]
        }
        
        guard !cleanBase.isEmpty, let url = components?.url else {
            throw BackendClientError.invalidURL
        }
        
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 8.0
        
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        
        if http.statusCode == 401 {
            throw BackendClientError.unauthorized
        }
        
        guard http.statusCode == 200 else {
            let msg = extractServerErrorMessage(from: data) ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        
        do {
            let list = try JSONDecoder().decode(JobsListResponse.self, from: data)
            return list.jobs
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }
    
    public func fetchJob(baseUrl: String, token: String, jobId: String) async throws -> BackendJobDetail {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/jobs/\(jobId)") else {
            throw BackendClientError.invalidURL
        }
        
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 8.0
        
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        
        if http.statusCode == 401 {
            throw BackendClientError.unauthorized
        }
        
        guard http.statusCode == 200 else {
            let msg = extractServerErrorMessage(from: data) ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        
        do {
            return try JSONDecoder().decode(BackendJobDetail.self, from: data)
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }
    
    public func submitJob(
        baseUrl: String,
        token: String,
        appleMusicUrl: String,
        name: String? = nil,
        artistName: String? = nil,
        artworkUrl: String? = nil,
        destinationId: String? = nil
    ) async throws -> BackendJobDetail {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/jobs") else {
            throw BackendClientError.invalidURL
        }
        
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 10.0
        
        let body = JobSubmissionRequest(
            url: appleMusicUrl,
            name: name,
            artistName: artistName,
            artworkUrl: artworkUrl,
            destinationId: destinationId
        )
        request.httpBody = try JSONEncoder().encode(body)
        
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        
        if http.statusCode == 401 {
            throw BackendClientError.unauthorized
        }
        
        guard http.statusCode == 201 else {
            let msg = extractServerErrorMessage(from: data) ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        
        do {
            return try JSONDecoder().decode(BackendJobDetail.self, from: data)
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }
    
    public func cancelJob(baseUrl: String, token: String, jobId: String) async throws -> JobCancelResponse {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/jobs/\(jobId)/cancel") else {
            throw BackendClientError.invalidURL
        }
        
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 8.0
        
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        
        if http.statusCode == 401 {
            throw BackendClientError.unauthorized
        }
        
        guard http.statusCode == 200 else {
            let msg = extractServerErrorMessage(from: data) ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        
        do {
            return try JSONDecoder().decode(JobCancelResponse.self, from: data)
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }

    /// Removes completed and cancelled jobs from the server queue (`DELETE /jobs/done`).
    public func clearDoneJobs(baseUrl: String, token: String) async throws {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/jobs/done") else {
            throw BackendClientError.invalidURL
        }
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "DELETE", body: nil))
        try checkResponse(response, data: data)
    }

    /// Removes a single finished job from the server queue (`DELETE /jobs/:id`).
    public func deleteJob(baseUrl: String, token: String, jobId: String) async throws {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/jobs/\(jobId)") else {
            throw BackendClientError.invalidURL
        }
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "DELETE", body: nil))
        try checkResponse(response, data: data)
    }
    
    /// Fetches the server's configured import destinations (id + default).
    public func fetchDestinations(baseUrl: String, token: String) async throws -> DestinationsResponse {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/destinations") else {
            throw BackendClientError.invalidURL
        }
        
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        if http.statusCode == 401 { throw BackendClientError.unauthorized }
        guard http.statusCode == 200 else {
            let msg = extractServerErrorMessage(from: data) ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        do {
            return try JSONDecoder().decode(DestinationsResponse.self, from: data)
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }
    
    /// Fetches backend/job/wrapper logs. When `jobId` is supplied the server
    /// scopes the result to that job's captured amdl output.
    public func fetchLogs(
        baseUrl: String,
        token: String,
        jobId: String? = nil,
        source: String? = nil,
        limit: Int = 500
    ) async throws -> LogsResponse {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, var components = URLComponents(string: "\(cleanBase)/logs") else {
            throw BackendClientError.invalidURL
        }
        var items: [URLQueryItem] = []
        if let jobId { items.append(URLQueryItem(name: "jobId", value: jobId)) }
        if let source { items.append(URLQueryItem(name: "source", value: source)) }
        items.append(URLQueryItem(name: "limit", value: String(limit)))
        components.queryItems = items
        guard let url = components.url else {
            throw BackendClientError.invalidURL
        }
        
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        if http.statusCode == 401 { throw BackendClientError.unauthorized }
        guard http.statusCode == 200 else {
            let msg = extractServerErrorMessage(from: data) ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        do {
            return try JSONDecoder().decode(LogsResponse.self, from: data)
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }
    
    private func authorizedRequest(url: URL, token: String) -> URLRequest {
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 8.0
        return request
    }

    private func authorizedRequest(url: URL, token: String, method: String, body: Data?) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        request.timeoutInterval = 10.0
        return request
    }

    // MARK: - Monitor API

    /// Fetch current monitoring status.
    public func fetchMonitorStatus(baseUrl: String, token: String) async throws -> MonitorStatus {
        let url = try monitorURL(baseUrl, path: "status")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        return try decode(MonitorStatus.self, from: data)
    }

    /// Fetch monitoring settings.
    public func fetchMonitorSettings(baseUrl: String, token: String) async throws -> MonitorSettings {
        let url = try monitorURL(baseUrl, path: "settings")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        return try decode(MonitorSettings.self, from: data)
    }

    /// Update monitoring settings. Partial update — only include fields you want to change.
    public func updateMonitorSettings(baseUrl: String, token: String, update: MonitorSettingsUpdate) async throws -> MonitorSettings {
        let url = try monitorURL(baseUrl, path: "settings")
        let body = try JSONEncoder().encode(update)
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "PUT", body: body))
        try checkResponse(response, data: data)
        return try decode(MonitorSettings.self, from: data)
    }

    /// Fetch watched artist list.
    public func fetchMonitorArtists(baseUrl: String, token: String) async throws -> [MonitorArtist] {
        let url = try monitorURL(baseUrl, path: "artists")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        let resp = try decode(MonitorArtistsResponse.self, from: data)
        return resp.artists
    }

    /// Fetch live top-10 ranking from Maloja.
    public func fetchMonitorTop10(baseUrl: String, token: String) async throws -> [MonitorTop10Artist] {
        let url = try monitorURL(baseUrl, path: "artists/top10")
        var req = authorizedRequest(url: url, token: token)
        req.timeoutInterval = 15.0
        let (data, response) = try await session.data(for: req)
        try checkResponse(response, data: data)
        let resp = try decode(MonitorTop10Response.self, from: data)
        return resp.artists
    }

    /// Add a manual artist to the watchlist.
    public func addMonitorArtist(baseUrl: String, token: String, request: AddMonitorArtistRequest) async throws -> MonitorArtist {
        let url = try monitorURL(baseUrl, path: "artists")
        let body = try JSONEncoder().encode(request)
        var req = authorizedRequest(url: url, token: token, method: "POST", body: body)
        req.timeoutInterval = 15.0
        let (data, response) = try await session.data(for: req)
        try checkResponse(response, data: data)
        let resp = try decode(AddMonitorArtistResponse.self, from: data)
        return resp.artist
    }

    /// Remove a manual artist from the watchlist.
    public func removeMonitorArtist(baseUrl: String, token: String, artistId: String) async throws {
        let url = try monitorURL(baseUrl, path: "artists/\(artistId)")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "DELETE", body: nil))
        try checkResponse(response, data: data)
    }

    /// Fetch detected releases.
    public func fetchMonitorReleases(baseUrl: String, token: String, unseenOnly: Bool = false) async throws -> [MonitorRelease] {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, var components = URLComponents(string: "\(cleanBase)/monitor/releases") else {
            throw BackendClientError.invalidURL
        }
        if unseenOnly { components.queryItems = [URLQueryItem(name: "unseen", value: "true")] }
        guard let url = components.url else { throw BackendClientError.invalidURL }
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        let resp = try decode(MonitorReleasesResponse.self, from: data)
        return resp.releases
    }

    /// Mark a release as seen or dismissed.
    public func patchMonitorRelease(baseUrl: String, token: String, releaseId: String, seen: Bool? = nil, dismissed: Bool? = nil) async throws {
        let url = try monitorURL(baseUrl, path: "releases/\(releaseId)")
        var bodyDict: [String: Bool] = [:]
        if let seen = seen { bodyDict["seen"] = seen }
        if let dismissed = dismissed { bodyDict["dismissed"] = dismissed }
        let body = try JSONEncoder().encode(bodyDict)
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "PATCH", body: body))
        try checkResponse(response, data: data)
    }

    /// Trigger a manual monitoring check (non-blocking on the server).
    public func triggerMonitorCheck(baseUrl: String, token: String) async throws -> MonitorCheckResult {
        let url = try monitorURL(baseUrl, path: "check")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "POST", body: nil))
        try checkResponse(response, data: data)
        return try decode(MonitorCheckResult.self, from: data)
    }

    /// Poll the status of an in-progress or completed check.
    public func fetchMonitorCheckStatus(baseUrl: String, token: String, checkId: String) async throws -> MonitorCheckStatus {
        let url = try monitorURL(baseUrl, path: "check/\(checkId)/status")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        return try decode(MonitorCheckStatus.self, from: data)
    }

    // MARK: - Auth API

    public func login(baseUrl: String, username: String, password: String) async throws -> LoginResponse {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/auth/login") else {
            throw BackendClientError.invalidURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(LoginRequest(username: username, password: password))
        request.timeoutInterval = 10.0

        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        guard (200..<300).contains(http.statusCode) else {
            let msg = extractServerErrorMessage(from: data) ?? "HTTP \(http.statusCode)"
            if http.statusCode == 401 {
                throw BackendClientError.httpError(statusCode: 401, message: msg)
            }
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        return try decode(LoginResponse.self, from: data)
    }

    public func fetchCurrentUser(baseUrl: String, token: String) async throws -> AuthMeResponse {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/auth/me") else {
            throw BackendClientError.invalidURL
        }
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        return try decode(AuthMeResponse.self, from: data)
    }

    public func logout(baseUrl: String, token: String) async throws {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/auth/logout") else {
            throw BackendClientError.invalidURL
        }
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "POST", body: nil))
        try checkResponse(response, data: data)
    }

    public func changePassword(
        baseUrl: String,
        token: String,
        currentPassword: String,
        newPassword: String
    ) async throws {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/auth/change-password") else {
            throw BackendClientError.invalidURL
        }
        let body = try JSONEncoder().encode(ChangePasswordRequest(currentPassword: currentPassword, newPassword: newPassword))
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "POST", body: body))
        try checkResponse(response, data: data)
    }

    public func uploadAvatar(
        baseUrl: String,
        token: String,
        mimeType: String,
        imageData: Data
    ) async throws -> BackendUser {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/auth/avatar") else {
            throw BackendClientError.invalidURL
        }
        let body = try JSONEncoder().encode(
            AvatarUploadRequest(mimeType: mimeType, dataBase64: imageData.base64EncodedString())
        )
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "POST", body: body))
        try checkResponse(response, data: data)
        return try decode(AvatarResponse.self, from: data).user
    }

    public func deleteAvatar(baseUrl: String, token: String) async throws -> BackendUser {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/auth/avatar") else {
            throw BackendClientError.invalidURL
        }
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "DELETE", body: nil))
        try checkResponse(response, data: data)
        return try decode(AvatarResponse.self, from: data).user
    }

    public func fetchAvatar(
        baseUrl: String,
        token: String,
        userId: String? = nil
    ) async throws -> Data? {
        let cleanBase = normalizedBase(baseUrl)
        let path = userId.map { "/auth/avatar/\($0)" } ?? "/auth/avatar"
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)\(path)") else {
            throw BackendClientError.invalidURL
        }
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        if http.statusCode == 401 { throw BackendClientError.unauthorized }
        if http.statusCode == 404 { return nil }
        guard (200..<300).contains(http.statusCode) else {
            let msg = extractServerErrorMessage(from: data) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
        return data
    }

    // MARK: - Discovery API

    /// Fetch this user's redacted discovery configuration and sync status.
    public func fetchDiscoverySettings(baseUrl: String, token: String) async throws -> DiscoverySettingsResponse {
        let url = try discoveryURL(baseUrl, path: "settings")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        return try decode(DiscoverySettingsResponse.self, from: data)
    }

    /// Validate and store discovery credentials / toggle sync. Partial update:
    /// omit fields that did not change.
    public func updateDiscoverySettings(
        baseUrl: String,
        token: String,
        update: DiscoverySettingsUpdate
    ) async throws -> DiscoverySettingsResponse {
        let url = try discoveryURL(baseUrl, path: "settings")
        let body = try JSONEncoder().encode(update)
        var request = authorizedRequest(url: url, token: token, method: "PUT", body: body)
        request.timeoutInterval = 20.0
        let (data, response) = try await session.data(for: request)
        try checkResponse(response, data: data)
        return try decode(DiscoverySettingsResponse.self, from: data)
    }

    /// Disconnect discovery and wipe this user's stored credentials, sync
    /// ledger, and cached recommendations.
    public func deleteDiscoverySettings(baseUrl: String, token: String) async throws -> DiscoverySettingsResponse {
        let url = try discoveryURL(baseUrl, path: "settings")
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token, method: "DELETE", body: nil))
        try checkResponse(response, data: data)
        return try decode(DiscoverySettingsResponse.self, from: data)
    }

    /// Run an immediate serialized listening-history sync.
    public func syncDiscovery(baseUrl: String, token: String) async throws -> DiscoverySyncResponse {
        let url = try discoveryURL(baseUrl, path: "sync")
        var request = authorizedRequest(url: url, token: token, method: "POST", body: nil)
        // First backfill may take several minutes (Navidrome metadata + LB batches).
        request.timeoutInterval = 600.0
        let (data, response) = try await session.data(for: request)
        try checkResponse(response, data: data)
        return try decode(DiscoverySyncResponse.self, from: data)
    }

    /// Fetch cached Apple Music track recommendations for this user.
    public func fetchDiscoveryRecommendations(
        baseUrl: String,
        token: String,
        refresh: Bool = false
    ) async throws -> DiscoveryRecommendationsResponse {
        let url = try discoveryURL(
            baseUrl,
            path: "recommendations",
            queryItems: refresh ? [URLQueryItem(name: "refresh", value: "1")] : []
        )
        var request = authorizedRequest(url: url, token: token)
        // Generating recommendations can involve Labs lookups + Apple Music fetches.
        request.timeoutInterval = 120.0
        let (data, response) = try await session.data(for: request)
        try checkResponse(response, data: data)
        return try decode(DiscoveryRecommendationsResponse.self, from: data)
    }

    /// Permanently dismiss a recommendation so it doesn't return on future refreshes.
    public func dismissDiscoveryRecommendation(
        baseUrl: String,
        token: String,
        recordingMbid: String,
        appleTrackId: String? = nil
    ) async throws -> DiscoveryDismissResponse {
        let url = try discoveryURL(baseUrl, path: "dismiss")
        let body = try JSONEncoder().encode(
            DiscoveryDismissRequest(recordingMbid: recordingMbid, appleTrackId: appleTrackId)
        )
        let request = authorizedRequest(url: url, token: token, method: "POST", body: body)
        let (data, response) = try await session.data(for: request)
        try checkResponse(response, data: data)
        return try decode(DiscoveryDismissResponse.self, from: data)
    }

    /// Fetch normalized Navidrome song and album keys for "Already in Library" badges.
    public func fetchDiscoveryLibraryIndex(
        baseUrl: String,
        token: String,
        refresh: Bool = false
    ) async throws -> DiscoveryLibraryIndexResponse {
        let url = try discoveryURL(
            baseUrl,
            path: "library-index",
            queryItems: refresh ? [URLQueryItem(name: "refresh", value: "1")] : []
        )
        var request = authorizedRequest(url: url, token: token)
        request.timeoutInterval = 30.0
        let (data, response) = try await session.data(for: request)
        try checkResponse(response, data: data)
        return try decode(DiscoveryLibraryIndexResponse.self, from: data)
    }

    /// Fetch aggregated listening stats from the user's synced Navidrome history.
    public func fetchDiscoveryStats(
        baseUrl: String,
        token: String,
        range: DiscoveryStatsRange = .thirtyDays
    ) async throws -> DiscoveryStatsResponse {
        let url = try discoveryURL(
            baseUrl,
            path: "stats",
            queryItems: [URLQueryItem(name: "range", value: range.rawValue)]
        )
        let (data, response) = try await session.data(for: authorizedRequest(url: url, token: token))
        try checkResponse(response, data: data)
        return try decode(DiscoveryStatsResponse.self, from: data)
    }

    /// Fetch New Release Radar items for the user's top/recent artists.
    public func fetchDiscoveryReleases(
        baseUrl: String,
        token: String,
        refresh: Bool = false
    ) async throws -> DiscoveryReleasesResponse {
        let url = try discoveryURL(
            baseUrl,
            path: "releases",
            queryItems: refresh ? [URLQueryItem(name: "refresh", value: "1")] : []
        )
        var request = authorizedRequest(url: url, token: token)
        request.timeoutInterval = 60.0
        let (data, response) = try await session.data(for: request)
        try checkResponse(response, data: data)
        return try decode(DiscoveryReleasesResponse.self, from: data)
    }

    // MARK: - Private helpers

    private func discoveryURL(_ baseUrl: String, path: String, queryItems: [URLQueryItem] = []) throws -> URL {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, var components = URLComponents(string: "\(cleanBase)/discovery/\(path)") else {
            throw BackendClientError.invalidURL
        }
        if !queryItems.isEmpty {
            components.queryItems = queryItems
        }
        guard let url = components.url else {
            throw BackendClientError.invalidURL
        }
        return url
    }

    private func monitorURL(_ baseUrl: String, path: String) throws -> URL {
        let cleanBase = normalizedBase(baseUrl)
        guard !cleanBase.isEmpty, let url = URL(string: "\(cleanBase)/monitor/\(path)") else {
            throw BackendClientError.invalidURL
        }
        return url
    }

    private func extractServerErrorMessage(from data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let errorDict = obj["error"] as? [String: Any],
              let message = errorDict["message"] as? String,
              !message.isEmpty else {
            return nil
        }
        return message
    }

    private func checkResponse(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else {
            throw BackendClientError.networkError("Non-HTTP response")
        }
        if http.statusCode == 401 { throw BackendClientError.unauthorized }
        guard (200..<300).contains(http.statusCode) else {
            let msg = extractServerErrorMessage(from: data) ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw BackendClientError.httpError(statusCode: http.statusCode, message: msg)
        }
    }

    private func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            let decoder = JSONDecoder()
            return try decoder.decode(type, from: data)
        } catch {
            throw BackendClientError.decodingError(error.localizedDescription)
        }
    }
}

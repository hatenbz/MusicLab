import SwiftUI
import Combine
import MusicLabCore

@MainActor
extension AppState {
    /// True when the user has opted into Discovery (credentials configured and
    /// sync enabled). Controls whether the Discover tab appears in the tab bar.
    public var isDiscoveryTabVisible: Bool {
        guard let settings = discoverySettings else { return false }
        return settings.configured && settings.syncEnabled
    }

    /// Clears all in-memory discovery state (account switch / sign-out).
    func resetDiscoveryState() {
        discoverySettings = nil
        discoveryRecommendations = []
        discoveryGeneratedAt = nil
        discoveryIsStale = false
        isLoadingDiscoverySettings = false
        isSavingDiscoverySettings = false
        isLoadingDiscoveryRecommendations = false
        isSyncingDiscovery = false
        discoveryErrorMessage = nil
        discoverySettingsErrorMessage = nil
        libraryIndex = LibraryIndexMatcher()
        isLoadingLibraryIndex = false
        discoveryStats = nil
        discoveryStatsRange = .thirtyDays
        isLoadingDiscoveryStats = false
        discoveryStatsErrorMessage = nil
        discoveryReleases = []
        discoveryReleasesGeneratedAt = nil
        discoveryReleasesIsStale = false
        isLoadingDiscoveryReleases = false
        discoveryReleasesErrorMessage = nil
    }

    /// True when a request was interrupted because the view/task went away
    /// (switching tabs, closing a sheet) rather than a real network failure.
    func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let urlError = error as? URLError, urlError.code == .cancelled { return true }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return true }
        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError { return true }
        return false
    }

    /// Turns backend errors into a concise message suitable for inline UI.
    func userFacingErrorMessage(_ error: Error) -> String {
        if case BackendClientError.httpError(_, let message) = error {
            return message
        }
        return error.localizedDescription
    }

    /// Load this user's discovery configuration and sync status.
    public func loadDiscoverySettings() async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        guard !isLoadingDiscoverySettings else { return }
        isLoadingDiscoverySettings = true
        discoverySettingsErrorMessage = nil
        defer { isLoadingDiscoverySettings = false }
        do {
            let settings = try await backendClient.fetchDiscoverySettings(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken
            )
            discoverySettings = settings
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            guard !isCancellation(error) else { return }
            discoverySettingsErrorMessage = userFacingErrorMessage(error)
        }
    }

    /// Load recommendations for the Discover tab. Pass `forceRefresh` after an
    /// explicit sync; the server enforces its own refresh cooldown.
    public func refreshDiscoveryRecommendations(forceRefresh: Bool = false) async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        guard !isLoadingDiscoveryRecommendations else { return }
        isLoadingDiscoveryRecommendations = true
        discoveryErrorMessage = nil
        defer { isLoadingDiscoveryRecommendations = false }
        do {
            let response = try await backendClient.fetchDiscoveryRecommendations(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                refresh: forceRefresh
            )
            discoveryRecommendations = response.items
            discoveryGeneratedAt = parseISO8601Date(response.generatedAt)
            discoveryIsStale = response.stale
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            guard !isCancellation(error) else { return }
            discoveryErrorMessage = userFacingErrorMessage(error)
            if !discoveryRecommendations.isEmpty {
                discoveryIsStale = true
            }
        }
    }

    /// Pull-to-refresh: sync Navidrome listening history, then refresh the
    /// recommendation cache.
    public func syncDiscoveryAndReload() async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        guard !isSyncingDiscovery else { return }
        isSyncingDiscovery = true
        discoveryErrorMessage = nil
        defer { isSyncingDiscovery = false }
        do {
            let result = try await backendClient.syncDiscovery(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken
            )
            discoverySettings = result.settings
            if result.synced > 0 {
                let noun = result.synced == 1 ? "listen" : "listens"
                showToast("Synced \(result.synced) \(noun)")
            } else {
                showToast("Listening history is up to date", kind: .info)
            }
            await refreshDiscoveryRecommendations(forceRefresh: true)
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            guard !isCancellation(error) else { return }
            let message = userFacingErrorMessage(error)
            discoveryErrorMessage = message
            showToast("Discovery sync failed: \(message)", kind: .error)
        }
    }

    /// Save credential changes and/or the sync toggle. Secrets only travel to
    /// the server over the authenticated request and are never persisted here.
    @discardableResult
    public func updateDiscoverySettings(
        navidromeUrl: String? = nil,
        navidromeUsername: String? = nil,
        navidromePassword: String? = nil,
        listenBrainzToken: String? = nil,
        syncEnabled: Bool? = nil
    ) async throws -> DiscoverySettingsResponse {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else {
            throw BackendClientError.unauthorized
        }
        isSavingDiscoverySettings = true
        defer { isSavingDiscoverySettings = false }
        do {
            let update = DiscoverySettingsUpdate(
                navidromeUrl: navidromeUrl,
                navidromeUsername: navidromeUsername,
                navidromePassword: navidromePassword,
                listenBrainzToken: listenBrainzToken,
                syncEnabled: syncEnabled
            )
            let settings = try await backendClient.updateDiscoverySettings(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                update: update
            )
            discoverySettings = settings
            discoverySettingsErrorMessage = nil
            if navidromeUrl != nil || navidromeUsername != nil || listenBrainzToken != nil {
                // The server wipes sync history and cached recommendations when
                // credentials or the Navidrome server change; mirror that locally.
                discoveryRecommendations = []
                discoveryGeneratedAt = nil
                discoveryIsStale = false
                discoveryErrorMessage = nil
            }
            return settings
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
            throw BackendClientError.unauthorized
        }
    }

    /// Disconnect discovery and wipe stored credentials + history for this user.
    public func disconnectDiscovery() async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        guard !isSavingDiscoverySettings else { return }
        isSavingDiscoverySettings = true
        defer { isSavingDiscoverySettings = false }
        do {
            let settings = try await backendClient.deleteDiscoverySettings(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken
            )
            discoverySettings = settings
            discoveryRecommendations = []
            discoveryGeneratedAt = nil
            discoveryIsStale = false
            discoveryErrorMessage = nil
            discoverySettingsErrorMessage = nil
            libraryIndex = LibraryIndexMatcher()
            discoveryStats = nil
            discoveryReleases = []
            discoveryReleasesGeneratedAt = nil
            discoveryReleasesIsStale = false
            discoveryReleasesErrorMessage = nil
            showToast("Discovery disconnected")
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            guard !isCancellation(error) else { return }
            let message = userFacingErrorMessage(error)
            discoverySettingsErrorMessage = message
            showToast("Couldn't disconnect: \(message)", kind: .error)
        }
    }

    // MARK: - Dismiss

    /// Optimistically hide a recommendation and persist the dismissal server-side.
    public func dismissDiscoveryRecommendation(_ entry: DiscoveryRecommendationItem) async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        let previous = discoveryRecommendations
        discoveryRecommendations.removeAll { $0.id == entry.id }
        do {
            _ = try await backendClient.dismissDiscoveryRecommendation(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                recordingMbid: entry.recordingMbid,
                appleTrackId: entry.appleTrackId
            )
            showToast("Hidden '\(entry.item.title)'", kind: .info)
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            guard !isCancellation(error) else { return }
            discoveryRecommendations = previous
            showToast("Couldn't hide track: \(userFacingErrorMessage(error))", kind: .error)
        }
    }

    // MARK: - Library Index ("Already in Library" badges)

    public func loadLibraryIndex(forceRefresh: Bool = false) async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        guard !isLoadingLibraryIndex else { return }
        isLoadingLibraryIndex = true
        defer { isLoadingLibraryIndex = false }
        do {
            let response = try await backendClient.fetchDiscoveryLibraryIndex(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                refresh: forceRefresh
            )
            libraryIndex = LibraryIndexMatcher(response: response)
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            // Non-fatal: badges simply stay hidden if Navidrome isn't configured or unreachable.
        }
    }

    public func isItemInLibrary(_ item: CatalogItem) -> Bool {
        libraryIndex.contains(item: item)
    }

    public func isTrackInLibrary(artist: String, title: String) -> Bool {
        libraryIndex.containsSong(artist: artist, title: title)
    }

    // MARK: - Listening Stats

    public func loadDiscoveryStats(range: DiscoveryStatsRange? = nil) async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        let targetRange = range ?? discoveryStatsRange
        discoveryStatsRange = targetRange
        isLoadingDiscoveryStats = true
        discoveryStatsErrorMessage = nil
        defer { isLoadingDiscoveryStats = false }
        do {
            let stats = try await backendClient.fetchDiscoveryStats(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                range: targetRange
            )
            if discoveryStatsRange == targetRange {
                discoveryStats = stats
            }
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            guard !isCancellation(error) else { return }
            discoveryStatsErrorMessage = userFacingErrorMessage(error)
        }
    }

    // MARK: - New Release Radar

    public func loadDiscoveryReleases(forceRefresh: Bool = false) async {
        guard isAuthenticated, !serverConfig.bearerToken.isEmpty else { return }
        guard !isLoadingDiscoveryReleases else { return }
        isLoadingDiscoveryReleases = true
        discoveryReleasesErrorMessage = nil
        defer { isLoadingDiscoveryReleases = false }
        do {
            let response = try await backendClient.fetchDiscoveryReleases(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                refresh: forceRefresh
            )
            discoveryReleases = response.items
            discoveryReleasesGeneratedAt = parseISO8601Date(response.generatedAt)
            discoveryReleasesIsStale = response.stale
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            guard !isCancellation(error) else { return }
            discoveryReleasesErrorMessage = userFacingErrorMessage(error)
            if !discoveryReleases.isEmpty {
                discoveryReleasesIsStale = true
            }
        }
    }
}

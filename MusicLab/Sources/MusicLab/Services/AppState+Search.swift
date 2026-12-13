import SwiftUI
import Combine
import MusicLabCore
#if canImport(UserNotifications)
@preconcurrency import UserNotifications
#endif
#if os(iOS)
import UIKit
@preconcurrency import BackgroundTasks
#endif

@MainActor
extension AppState {
    public func handleIncomingURL(_ url: URL) {
        guard let deepLink = MusicLabDeepLink.parse(url) else {
            showToast("Unrecognized deep link", kind: .error)
            return
        }
        
        switch deepLink {
        case .importURL(let appleMusicUrl):
            guard isAuthenticated else {
                pendingImportURL = appleMusicUrl
                showToast("Sign in to download this link", kind: .info)
                return
            }
            Task { @MainActor in
                if !self.isServerOnline && !self.serverConfig.backendUrl.isEmpty && !self.serverConfig.bearerToken.isEmpty {
                    _ = await self.checkServerConnection()
                }
                if let parsed = try? AppleMusicURL.parse(appleMusicUrl), parsed.effectiveResourceType == .artist {
                    self.submitUrlImport(url: appleMusicUrl)
                } else {
                    self.selectedTab = .queue
                    self.submitUrlImport(url: appleMusicUrl)
                }
            }
        case .search(let term):
            // Queue the request even before login. `SearchView` consumes
            // it exactly once; after login completes we switch to Download.
            pendingSearchRequest = PendingSearchRequest(term: term)
            if isAuthenticated {
                selectedTab = .search
            }
        }
    }

    /// Navigate to the search tab or submit a queued import after sign-in/onboarding.
    public func executePendingSearchIfNeeded() {
        guard isAuthenticated else { return }
        if pendingSearchRequest != nil {
            selectedTab = .search
        }
        if let importUrl = pendingImportURL {
            pendingImportURL = nil
            if let parsed = try? AppleMusicURL.parse(importUrl), parsed.effectiveResourceType == .artist {
                submitUrlImport(url: importUrl)
            } else {
                selectedTab = .queue
                submitUrlImport(url: importUrl)
            }
        }
    }
    
    /// Immediate search (submit, filter change, explicit action).
    public func performSearch(query: String, filter: CatalogType? = nil) {
        startSearch(query: query, filter: filter, delaySeconds: 0)
    }

    /// Debounced search for keystroke-driven live results.
    public func performSearchDebounced(query: String, filter: CatalogType? = nil) {
        startSearch(query: query, filter: filter, delaySeconds: 0.3)
    }

    func startSearch(query: String, filter: CatalogType?, delaySeconds: Double) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)

        // Cancel any in-flight search; this one supersedes it.
        searchDebouncer.cancel()

        guard !trimmed.isEmpty else {
            searchResults = []
            searchErrorMessage = nil
            isSearching = false
            return
        }

        isSearching = true
        searchErrorMessage = nil

        searchDebouncer.schedule(delay: delaySeconds) { [self] in
            await self.runCatalogSearch(trimmed: trimmed, filter: filter)
        }
    }

    /// Runs the actual catalog search on the MainActor. `Task.isCancelled`
    /// reflects the debouncer's task, so a superseded search bails out before
    /// assigning results (preventing stale overwrites).
    func runCatalogSearch(trimmed: String, filter: CatalogType?) async {
        #if !os(Linux)
        // If filtering by playlist, request Apple Music library access and merge library playlists
        let isPlaylistFilter = (filter == .playlist)
        if isPlaylistFilter {
            let authStatus = await authService.requestAccess()
            if Task.isCancelled { return }
            if authStatus != .authorized {
                searchErrorMessage = "Apple Music access denied. Enable it in Settings > Privacy & Security > Apple Music."
            }
        }

        do {
            let types: [AppleMusicResourceType]
            if let filter = filter {
                switch filter {
                case .song: types = [.song]
                case .album: types = [.album]
                case .playlist: types = [.playlist]
                case .artist: types = [.artist]
                }
            } else {
                types = [.album, .song, .playlist, .artist]
            }

            let catalogResults = try await musicClient.search(query: trimmed, types: types)
            if Task.isCancelled { return } // a newer search superseded this one

            var merged = catalogResults

            // Merge library playlists if authorized and playlist filter is active
            if isPlaylistFilter, authService.isAuthorized {
                let libraryPlaylists = await authService.searchLibraryPlaylists(term: trimmed)
                if Task.isCancelled { return }
                merged.append(contentsOf: libraryPlaylists)
            }

            searchResults = merged
            isSearching = false
        } catch is CancellationError {
            return // superseded; the newer search owns isSearching
        } catch {
            if Task.isCancelled { return }
            searchResults = []
            searchErrorMessage = "Live catalog lookup unavailable: \(error.localizedDescription)"
            isSearching = false
        }
        #else
        searchResults = []
        searchErrorMessage = "Apple Music catalog search isn't available in this build."
        isSearching = false
        #endif
    }
    
}

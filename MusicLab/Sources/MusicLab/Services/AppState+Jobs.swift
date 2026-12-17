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
    #if os(iOS)
    public func scheduleBackgroundRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: Self.backgroundRefreshTaskIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 30)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            print("[AppState] Could not schedule background refresh: \(error.localizedDescription)")
        }
    }

    func startBackgroundPollLoop() {
        backgroundPollTask?.cancel()
        let holder = backgroundTaskHolder
        if !downloadActivity.isContinuedTaskActive {
            holder.begin(name: "MusicLabPollActiveDownloads") { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    // A continued processing task keeps the app alive past the
                    // regular background grace period, so keep polling.
                    if self.downloadActivity.isContinuedTaskActive { return }
                    self.backgroundPollTask?.cancel()
                    self.backgroundPollTask = nil
                }
            }
        }

        backgroundPollTask = Task { [weak self] in
            defer { holder.end() }
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard let self, !Task.isCancelled, self.isAppInBackground else { return }
                if self.isServerOnline {
                    await self.refreshJobsFromBackend()
                } else if self.hasConfiguredServer {
                    await self.silentReconnectCheck()
                }
                if self.activeJobsCount == 0 && !self.isSubmitting && self.trackedActiveJobIds.isEmpty {
                    return
                }
            }
        }
    }

    func endBackgroundPollTask() {
        backgroundPollTask?.cancel()
        backgroundPollTask = nil
        backgroundTaskHolder.end()
    }
    #endif

    public func handleScenePhaseChange(_ phase: ScenePhase) {
        switch phase {
        case .active:
            isAppInBackground = false
            #if os(iOS)
            endBackgroundPollTask()
            downloadActivity.resumeInForeground()
            #endif
            Task {
                await self.syncNotificationAuthorization(
                    requestIfNotDetermined: self.notifyOnCompletion && self.isAuthenticated
                )
                guard self.isAuthenticated else { return }
                if self.hasConfiguredServer && !self.isServerOnline && !self.isCheckingServer {
                    await self.silentReconnectCheck()
                } else if self.isServerOnline {
                    await self.refreshJobsFromBackend()
                }
            }
        case .background:
            isAppInBackground = true
            if isAuthenticated && (activeJobsCount > 0 || isSubmitting || !trackedActiveJobIds.isEmpty) {
                #if os(iOS)
                if notifyOnCompletion {
                    scheduleBackgroundRefresh()
                }
                if downloadActivity.isContinuedTaskActive {
                    downloadActivity.suspendForBackground()
                }
                startBackgroundPollLoop()
                #endif
            }
        case .inactive:
            break
        @unknown default:
            break
        }
    }

    public func performBackgroundRefreshCheck() async -> Bool {
        guard isAuthenticated, hasConfiguredServer else { return true }
        if !isServerOnline {
            await silentReconnectCheck()
        } else {
            await refreshJobsFromBackend()
        }
        #if os(iOS)
        if isAuthenticated && notifyOnCompletion && (activeJobsCount > 0 || !trackedActiveJobIds.isEmpty) {
            scheduleBackgroundRefresh()
        }
        #endif
        return isServerOnline
    }
    
    /// Fetches the server's destinations so Settings/imports can offer them.
    public func loadDestinations() async {
        guard isAuthenticated, isServerOnline, !serverConfig.bearerToken.isEmpty else { return }
        do {
            let response = try await backendClient.fetchDestinations(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken
            )
            self.serverCanSelectDestination = response.canSelectDestination
            self.destinations = response.destinations
            if !self.canSelectDestination {
                if selectedDestinationId != nil {
                    setDestination(nil)
                }
            } else if let current = selectedDestinationId,
               !response.destinations.contains(where: { $0.id == current }) {
                setDestination(nil)
            }
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            print("[AppState] Error fetching destinations: \(error.localizedDescription)")
        }
    }
    
    func startPolling() {
        Task { [weak self] in
            var offlineTick = 0
            while true {
                // Poll faster while downloads are active so progress/ETA feel live.
                let seconds = (self?.activeJobsCount ?? 0) > 0 ? 1 : 3
                try? await Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000)
                guard let self else { return }
                if self.isAppInBackground || !self.isAuthenticated { continue }
                if self.isServerOnline {
                    offlineTick = 0
                    await self.refreshJobsFromBackend()
                } else if !self.serverConfig.backendUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                          !self.isCheckingServer {
                    // Retry silently every ~6 seconds so returning from offline / Tailscale reconnects automatically.
                    offlineTick += 1
                    if offlineTick >= 2 {
                        offlineTick = 0
                        await self.silentReconnectCheck()
                    }
                }
            }
        }
    }

    func silentReconnectCheck() async {
        guard isAuthenticated, !serverConfig.backendUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        do {
            let health = try await backendClient.checkHealth(baseUrl: serverConfig.backendUrl)
            let me = try await backendClient.fetchCurrentUser(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken
            )
            if let verifiedUser = me.user {
                saveCurrentUser(verifiedUser)
            }
            self.isServerOnline = true
            self.serverConfig.isConnected = true
            self.serverConfig.lastChecked = Date()
            self.consecutivePollFailures = 0
            let amdlStatus = health.services?.amdl?.available == true ? "amdl ready" : "amdl unavailable"
            self.serverStatusMessage = "Online (v\(health.version), \(amdlStatus))"
            await self.loadDestinations()
            await self.refreshJobsFromBackend()
            await self.syncUserAvatarIfNeeded()
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            // Stay silent during background reconnect attempts.
        }
    }

    public var activeJobsCount: Int {
        jobs.filter { $0.state.isActive }.count
    }

    public func displayMetadata(for job: Job) -> JobDisplayMetadata {
        let cached = resolvedJobMetadata[job.id]
        let title = nonEmptyTrimmed(cached?.title) ?? job.displayTitle
        let artistName = nonEmptyTrimmed(job.artistName)
            ?? nonEmptyTrimmed(cached?.artistName)
            ?? job.resolvedArtistName
        let albumName = nonEmptyTrimmed(cached?.albumName) ?? job.resolvedAlbumName
        let artworkUrl = nonEmptyTrimmed(job.artworkUrl) ?? nonEmptyTrimmed(cached?.artworkUrl)
        return JobDisplayMetadata(
            title: title,
            artistName: artistName,
            albumName: albumName,
            artworkUrl: artworkUrl
        )
    }

    public func resolveMetadataIfNeeded(for job: Job) async {
        let cached = resolvedJobMetadata[job.id]
        let hasArtwork = (nonEmptyTrimmed(job.artworkUrl) ?? nonEmptyTrimmed(cached?.artworkUrl)) != nil
        let hasCanonicalArtist = (nonEmptyTrimmed(job.artistName) ?? nonEmptyTrimmed(cached?.artistName)) != nil
        guard !(hasArtwork && hasCanonicalArtist) else { return }
        guard !resolvingJobMetadataIds.contains(job.id),
              !failedJobMetadataIds.contains(job.id) else {
            return
        }

        resolvingJobMetadataIds.insert(job.id)
        defer { resolvingJobMetadataIds.remove(job.id) }

        #if !os(Linux)
        if let item = try? await musicClient.fetchCatalogMetadata(forAppleMusicUrl: job.url) {
            cacheRawMetadata(
                title: item.title,
                artistName: item.artistName,
                albumName: item.albumName,
                artworkUrl: item.artworkUrl,
                forJobId: job.id
            )
            return
        }
        #endif

        failedJobMetadataIds.insert(job.id)
    }

    /// Returns the most recent job matching an Apple Music URL (by parsed
    /// resource type + ID, or by exact trimmed URL), ignoring dismissed jobs.
    public func job(forAppleMusicUrl url: String) -> Job? {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let targetParsed = try? AppleMusicURL.parse(trimmed)

        return jobs.first { job in
            if let targetParsed, let jobParsed = try? AppleMusicURL.parse(job.url) {
                return targetParsed.effectiveResourceType == jobParsed.effectiveResourceType
                    && targetParsed.effectiveIdentifier == jobParsed.effectiveIdentifier
            }
            return job.url.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed
        }
    }
    
    var hasConfiguredServer: Bool {
        !serverConfig.backendUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !serverConfig.bearerToken.isEmpty
    }

    func nonEmptyTrimmed(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    func cacheRawMetadata(
        title: String?,
        artistName: String?,
        albumName: String? = nil,
        artworkUrl: String?,
        forJobId jobId: String
    ) {
        let existing = resolvedJobMetadata[jobId]
        guard let mergedTitle = nonEmptyTrimmed(title) ?? existing?.title else { return }
        resolvedJobMetadata[jobId] = JobDisplayMetadata(
            title: mergedTitle,
            artistName: nonEmptyTrimmed(artistName) ?? existing?.artistName,
            albumName: nonEmptyTrimmed(albumName) ?? existing?.albumName,
            artworkUrl: nonEmptyTrimmed(artworkUrl) ?? existing?.artworkUrl
        )
    }

    func submitSingleJob(
        appleMusicUrl: String,
        name: String,
        title: String? = nil,
        artistName: String? = nil,
        albumName: String? = nil,
        artworkUrl: String? = nil,
        toastMessage: String
    ) async {
        if !isServerOnline {
            _ = await checkServerConnection()
        }
        guard isServerOnline else {
            showToast("Server's offline — connect in Settings to import", kind: .info)
            return
        }
        await ensureNotificationAuthorizationIfNeeded()
        do {
            let created = try await backendClient.submitJob(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                appleMusicUrl: appleMusicUrl,
                name: name,
                artistName: nonEmptyTrimmed(artistName),
                artworkUrl: nonEmptyTrimmed(artworkUrl),
                destinationId: effectiveSubmissionDestinationId
            )
            cacheRawMetadata(
                title: title,
                artistName: artistName,
                albumName: albumName,
                artworkUrl: artworkUrl,
                forJobId: created.id
            )
            trackSubmittedJob(id: created.id)
            await refreshJobsFromBackend()
            showToast(toastMessage)
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            showToast("Couldn't submit: \(error.localizedDescription)", kind: .error)
        }
    }

    public func submitImport(item: CatalogItem) {
        guard !isSubmitting else { return }
        guard hasConfiguredServer else {
            showToast("Server's offline — connect in Settings to import", kind: .info)
            return
        }
        isSubmitting = true
        Task {
            defer { self.isSubmitting = false }
            await self.submitSingleJob(
                appleMusicUrl: item.appleMusicUrl,
                name: "\(item.artistName) — \(item.title)",
                title: item.title,
                artistName: item.artistName,
                albumName: item.albumName,
                artworkUrl: item.artworkUrl,
                toastMessage: "Submitted '\(item.title)' to the server"
            )
        }
    }

    public func trackDownloadUrl(for track: TrackItem, in parent: CatalogItem) -> String {
        if let url = track.appleMusicUrl, !url.isEmpty {
            return url
        }
        let storefront = (try? AppleMusicURL.parse(parent.appleMusicUrl))?.storefront ?? "us"
        if parent.type == .album {
            return "https://music.apple.com/\(storefront)/album/\(parent.id)?i=\(track.id)"
        }
        return "https://music.apple.com/\(storefront)/song/\(track.id)"
    }

    public func submitTrackImport(track: TrackItem, in parent: CatalogItem) {
        guard !submittingTrackIds.contains(track.id) else { return }
        guard hasConfiguredServer else {
            showToast("Server's offline — connect in Settings to import", kind: .info)
            return
        }
        let url = trackDownloadUrl(for: track, in: parent)
        let resolvedArtist = nonEmptyTrimmed(track.artistName) ?? nonEmptyTrimmed(parent.artistName) ?? ""
        let resolvedArtwork = parent.type == .album ? parent.artworkUrl : nil
        let resolvedAlbum = parent.type == .album ? parent.title : nil
        submittingTrackIds.insert(track.id)
        Task {
            defer { self.submittingTrackIds.remove(track.id) }
            await self.submitSingleJob(
                appleMusicUrl: url,
                name: "\(resolvedArtist) — \(track.title)",
                title: track.title,
                artistName: resolvedArtist,
                albumName: resolvedAlbum,
                artworkUrl: resolvedArtwork,
                toastMessage: "Submitted '\(track.title)' to the server"
            )
        }
    }
    
    /// Queues multiple albums/items in batch (e.g. for downloading all of an artist's discography).
    public func submitBatchImports(items: [CatalogItem]) {
        guard !items.isEmpty else { return }
        guard isServerOnline, !serverConfig.bearerToken.isEmpty else {
            showToast("Server's offline — connect in Settings to import", kind: .info)
            return
        }
        Task {
            await self.ensureNotificationAuthorizationIfNeeded()
            var queuedCount = 0
            for item in items {
                do {
                    let created = try await backendClient.submitJob(
                        baseUrl: serverConfig.backendUrl,
                        token: serverConfig.bearerToken,
                        appleMusicUrl: item.appleMusicUrl,
                        name: "\(item.artistName) — \(item.title)",
                        artistName: self.nonEmptyTrimmed(item.artistName),
                        artworkUrl: self.nonEmptyTrimmed(item.artworkUrl),
                        destinationId: effectiveSubmissionDestinationId
                    )
                    self.cacheRawMetadata(
                        title: item.title,
                        artistName: item.artistName,
                        albumName: item.albumName,
                        artworkUrl: item.artworkUrl,
                        forJobId: created.id
                    )
                    self.trackSubmittedJob(id: created.id)
                    queuedCount += 1
                } catch {
                    print("[AppState] Failed to queue '\(item.title)': \(error.localizedDescription)")
                }
            }
            await self.refreshJobsFromBackend()
            self.showToast("Queued \(queuedCount) albums")
        }
    }
    
    public func submitUrlImport(url: String) {
        guard !isSubmitting else { return }
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        
        do {
            let parsed = try AppleMusicURL.parse(trimmed)
            let typeName = parsed.effectiveResourceType.rawValue
            
            if parsed.effectiveResourceType == .artist {
                let rawName = parsed.slug?.replacingOccurrences(of: "-", with: " ").capitalized ?? "Artist \(parsed.effectiveIdentifier)"
                self.artistPromptItem = ArtistPromptData(id: parsed.effectiveIdentifier, name: rawName)
                return
            }
            
            let label = parsed.slug?.replacingOccurrences(of: "-", with: " ").capitalized ?? "Item \(parsed.effectiveIdentifier)"
            let itemName = "\(typeName.capitalized): \(label)"
            
            guard !serverConfig.backendUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !serverConfig.bearerToken.isEmpty else {
                showToast("Server's offline — connect in Settings to import this \(typeName)", kind: .info)
                return
            }
            
            isSubmitting = true
            Task {
                defer { self.isSubmitting = false }
                if !self.isServerOnline {
                    _ = await self.checkServerConnection()
                }
                guard self.isServerOnline else {
                    self.showToast("Server's offline — connect in Settings to import this \(typeName)", kind: .info)
                    return
                }
                await self.ensureNotificationAuthorizationIfNeeded()
                let resolvedCatalog = try? await self.musicClient.fetchCatalogMetadata(
                    forAppleMusicUrl: parsed.originalURL.absoluteString
                )
                let cleanArtist = self.nonEmptyTrimmed(resolvedCatalog?.artistName)
                let cleanTitle = self.nonEmptyTrimmed(resolvedCatalog?.title)
                let cleanArtwork = self.nonEmptyTrimmed(resolvedCatalog?.artworkUrl)
                let cleanAlbum = self.nonEmptyTrimmed(resolvedCatalog?.albumName)
                let submittedName: String
                if let cleanTitle {
                    submittedName = cleanArtist.map { "\($0) — \(cleanTitle)" } ?? cleanTitle
                } else {
                    submittedName = itemName
                }
                do {
                    let created = try await backendClient.submitJob(
                        baseUrl: serverConfig.backendUrl,
                        token: serverConfig.bearerToken,
                        appleMusicUrl: parsed.originalURL.absoluteString,
                        name: submittedName,
                        artistName: cleanArtist,
                        artworkUrl: cleanArtwork,
                        destinationId: effectiveSubmissionDestinationId
                    )
                    self.cacheRawMetadata(
                        title: cleanTitle,
                        artistName: cleanArtist,
                        albumName: cleanAlbum,
                        artworkUrl: cleanArtwork,
                        forJobId: created.id
                    )
                    self.trackSubmittedJob(id: created.id)
                    await self.refreshJobsFromBackend()
                    self.showToast("Submitted \(typeName) to the server")
                } catch {
                    self.showToast("Import failed: \(error.localizedDescription)", kind: .error)
                }
            }
        } catch let urlError as AppleMusicURLError {
            showToast("\(urlError.localizedDescription)", kind: .error)
        } catch {
            showToast("Invalid Apple Music URL: \(error.localizedDescription)", kind: .error)
        }
    }
    
    /// Handles incoming deep links (e.g. musiclab://import?url=...) from Shortcuts or the Share Sheet.

    public func cancelJob(id: String) {
        guard isServerOnline, !serverConfig.bearerToken.isEmpty else {
            showToast("Server's offline — can't cancel right now", kind: .info)
            return
        }
        Task {
            do {
                _ = try await backendClient.cancelJob(
                    baseUrl: serverConfig.backendUrl,
                    token: serverConfig.bearerToken,
                    jobId: id
                )
                await self.refreshJobsFromBackend()
                self.showToast("Job cancelled on the server")
            } catch {
                self.showToast("Couldn't cancel the job: \(error.localizedDescription)", kind: .error)
            }
        }
    }
    
    public func retryJob(id: String) {
        guard let job = jobs.first(where: { $0.id == id }) else { return }
        guard isServerOnline, !serverConfig.bearerToken.isEmpty else {
            showToast("Server's offline — can't retry right now", kind: .info)
            return
        }
        let meta = displayMetadata(for: job)
        Task {
            await self.ensureNotificationAuthorizationIfNeeded()
            do {
                let created = try await backendClient.submitJob(
                    baseUrl: serverConfig.backendUrl,
                    token: serverConfig.bearerToken,
                    appleMusicUrl: job.url,
                    name: job.name,
                    artistName: meta.artistName,
                    artworkUrl: meta.artworkUrl,
                    destinationId: effectiveSubmissionDestinationId
                )
                self.cacheRawMetadata(
                    title: meta.title,
                    artistName: meta.artistName,
                    albumName: meta.albumName,
                    artworkUrl: meta.artworkUrl,
                    forJobId: created.id
                )
                self.trackSubmittedJob(id: created.id)
                await self.refreshJobsFromBackend()
                self.showToast("Retry queued as a new job")
            } catch {
                self.showToast("Retry failed: \(error.localizedDescription)", kind: .error)
            }
        }
    }
    
    public func clearCompletedJobs() {
        let toDismiss = jobs.filter { $0.state == .completed || $0.state == .cancelled }
        for j in toDismiss {
            dismissedJobIds.insert(j.id)
        }
        saveDismissedJobIds()
        jobs.removeAll { $0.state == .completed || $0.state == .cancelled }
        showToast("Cleared finished jobs")

        if isServerOnline, !serverConfig.bearerToken.isEmpty {
            Task {
                try? await backendClient.clearDoneJobs(
                    baseUrl: serverConfig.backendUrl,
                    token: serverConfig.bearerToken
                )
            }
        }
    }

    public func dismissJob(id: String) {
        dismissedJobIds.insert(id)
        saveDismissedJobIds()
        jobs.removeAll { $0.id == id }

        if isServerOnline, !serverConfig.bearerToken.isEmpty {
            Task {
                try? await backendClient.deleteJob(
                    baseUrl: serverConfig.backendUrl,
                    token: serverConfig.bearerToken,
                    jobId: id
                )
            }
        }
    }
    
    @discardableResult

    public func testServerConnection() {
        Task { await self.checkServerConnection() }
    }
    
    /// Checks backend health, verifies the active session, and refreshes destinations/jobs.
    @discardableResult
    public func checkServerConnection() async -> Bool {
        isCheckingServer = true
        serverStatusMessage = "Checking \(serverConfig.backendUrl)..."
        
        defer {
            isCheckingServer = false
            persistConfig()
        }
        
        do {
            let health = try await backendClient.checkHealth(baseUrl: serverConfig.backendUrl)
            self.isServerOnline = true
            self.serverConfig.isConnected = true
            self.serverConfig.lastChecked = Date()
            let amdlStatus = health.services?.amdl?.available == true ? "amdl ready" : "amdl unavailable"
            self.serverStatusMessage = "Online (v\(health.version), \(amdlStatus))"

            if isAuthenticated {
                let me = try await backendClient.fetchCurrentUser(
                    baseUrl: serverConfig.backendUrl,
                    token: serverConfig.bearerToken
                )
                if let verifiedUser = me.user {
                    saveCurrentUser(verifiedUser)
                }
                await self.loadDestinations()
                await self.refreshJobsFromBackend()
                await self.syncUserAvatarIfNeeded()
            }
            return true
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
            return false
        } catch {
            self.isServerOnline = false
            self.serverConfig.isConnected = false
            self.serverStatusMessage = "Unreachable: \(error.localizedDescription)"
            return false
        }
    }
    
    /// Onboarding action: verify the entered configuration, and only advance
    /// past setup if the backend is actually reachable.
    public func testAndCompleteOnboarding() {
        Task {
            if await self.checkServerConnection() {
                self.completeOnboarding()
            }
        }
    }
    
    private static let isoFormatterWithFractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private static let isoFormatterStandard: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    func parseISO8601Date(_ string: String?) -> Date? {
        guard let string, !string.isEmpty else { return nil }
        return Self.isoFormatterWithFractional.date(from: string)
            ?? Self.isoFormatterStandard.date(from: string)
    }

    func sanitizeProgressHint(_ hint: String?) -> String? {
        guard var text = hint?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            return nil
        }
        let replacements = [
            ("; awaiting Navidrome index cycle", ""),
            (" and verified in Navidrome", ""),
            (". Verifying in Navidrome...", "")
        ]
        for (target, replacement) in replacements {
            text = text.replacingOccurrences(of: target, with: replacement, options: .caseInsensitive)
        }
        if text.localizedCaseInsensitiveContains("Waiting for Navidrome") {
            return "Finalizing download..."
        }
        return text
    }

    public func refreshJobsFromBackend() async {
        guard isAuthenticated, isServerOnline, !serverConfig.bearerToken.isEmpty else { return }
        if jobs.isEmpty { isLoadingJobs = true }
        defer { isLoadingJobs = false }
        do {
            let summaries = try await backendClient.fetchJobs(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken
            )
            
            // Map summaries to Job models
            let serverJobs = summaries.map { s in
                let cached = self.resolvedJobMetadata[s.id]
                return Job(
                    id: s.id,
                    type: s.type,
                    url: s.url,
                    name: s.name,
                    artistName: self.nonEmptyTrimmed(s.artistName) ?? self.nonEmptyTrimmed(cached?.artistName),
                    artworkUrl: self.nonEmptyTrimmed(s.artworkUrl) ?? self.nonEmptyTrimmed(cached?.artworkUrl),
                    state: JobState(rawValue: s.state) ?? .queued,
                    stage: s.stage.flatMap { JobStage(rawValue: $0) },
                    progressHint: sanitizeProgressHint(s.progressHint),
                    progressPercent: s.progressPercent,
                    progressCompleted: s.progressCompleted,
                    progressTotal: s.progressTotal,
                    etaSeconds: s.etaSeconds,
                    speedText: s.speedText,
                    createdAt: parseISO8601Date(s.createdAt) ?? Date(),
                    updatedAt: parseISO8601Date(s.updatedAt) ?? Date(),
                    startedAt: parseISO8601Date(s.startedAt),
                    finishedAt: parseISO8601Date(s.finishedAt),
                    exitCode: s.exitCode,
                    stdoutTail: s.stdoutTail,
                    stderrTail: s.stderrTail,
                    addedTracks: s.addedTracks?.map { JobAddedTrack(title: $0.title, artist: $0.artist, album: $0.album, path: $0.path) } ?? [],
                    failedTracks: s.failedTracks?.map { JobFailedTrack(title: $0.title, artist: $0.artist, album: $0.album, url: $0.url, reason: $0.reason) } ?? [],
                    navidrome: s.navidrome.map { JobNavidromeStatus(verified: $0.verified, matches: $0.matches) }
                )
            }
            self.jobs = serverJobs.filter { !self.dismissedJobIds.contains($0.id) }
            self.consecutivePollFailures = 0

            // Dispatch notifications whenever an observed/tracked download finishes
            // (succeeds or fails), and persist tracking across background/relaunches.
            var trackedChanged = false
            var notifiedChanged = false
            for job in serverJobs {
                if job.state.isActive {
                    if self.trackedActiveJobIds.insert(job.id).inserted {
                        trackedChanged = true
                    }
                } else {
                    let prevState = self.previousJobStates[job.id]
                    let wasActive = (prevState?.isActive == true) || self.trackedActiveJobIds.contains(job.id)
                    let shouldNotifyState = (job.state == .completed || job.state == .failed)

                    if self.notifyOnCompletion && wasActive && shouldNotifyState && !self.notifiedJobIds.contains(job.id) {
                        if self.notifiedJobIds.insert(job.id).inserted {
                            notifiedChanged = true
                        }
                        self.postCompletionNotification(for: job)
                    }

                    if self.trackedActiveJobIds.remove(job.id) != nil {
                        trackedChanged = true
                    }
                }
                self.previousJobStates[job.id] = job.state
            }
            if trackedChanged { self.saveTrackedActiveJobIds() }
            if notifiedChanged { self.saveNotifiedJobIds() }
            #if os(iOS)
            self.downloadActivity.update(
                jobs: self.jobs,
                metadata: self.resolvedJobMetadata,
                isSubmitting: self.isSubmitting,
                destinationId: self.effectiveSubmissionDestinationId
            )
            #endif
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            consecutivePollFailures += 1
            if consecutivePollFailures >= 2 {
                isServerOnline = false
                serverConfig.isConnected = false
                serverStatusMessage = "Unreachable: \(error.localizedDescription)"
            }
            print("[AppState] Error fetching jobs: \(error.localizedDescription)")
        }
    }
    
    func postCompletionNotification(for job: Job) {
        #if canImport(UserNotifications)
        let content = UNMutableNotificationContent()
        if job.state == .failed {
            content.title = "Download Failed"
            content.body = job.progressHint ?? "\(job.name) failed to download."
        } else {
            content.title = "Download Complete"
            if job.addedTracks.count > 0 {
                let countWord = job.addedTracks.count == 1 ? "track" : "tracks"
                content.body = "\(job.name) (\(job.addedTracks.count) \(countWord)) has finished downloading."
            } else {
                content.body = "\(job.name) has finished downloading."
            }
        }
        content.sound = .default
        content.userInfo = ["jobId": job.id]
        // Nil trigger delivers immediately (including foreground and background task endings).
        let request = UNNotificationRequest(identifier: "musiclab-job-\(job.id)", content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { error in
            if let error {
                print("[AppState] Error scheduling notification: \(error.localizedDescription)")
            }
        }
        #endif
    }
    
    /// Fetches a job's captured amdl output from `GET /logs?jobId=`.
    public func fetchJobLogs(jobId: String, limit: Int = 500) async -> [BackendLogEntry] {
        guard isAuthenticated, isServerOnline, !serverConfig.bearerToken.isEmpty else { return [] }
        do {
            let response = try await backendClient.fetchLogs(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                jobId: jobId,
                limit: limit
            )
            return response.logs
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
            return []
        } catch {
            print("[AppState] Error fetching logs: \(error.localizedDescription)")
            return []
        }
    }
    
}

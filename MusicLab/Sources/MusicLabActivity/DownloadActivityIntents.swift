#if os(iOS)
@preconcurrency import ActivityKit
import AppIntents
import Foundation
import MusicLabCore

public extension Notification.Name {
    /// Posted after a Live Activity action completes so the running app can
    /// refresh its queue immediately instead of waiting for the next poll.
    static let downloadActivityActionPerformed = Notification.Name("com.nbz.MusicLab.downloadActivityActionPerformed")
}

/// Reads the same backend config the app persists (settings in UserDefaults,
/// token in the keychain) so Live Activity intents can call the server even
/// when the system launches the app in the background just to run them.
private struct ActivityBackendSession {
    let baseUrl: String
    let token: String

    static func load() -> ActivityBackendSession? {
        guard let data = UserDefaults.standard.data(forKey: "MusicLab.ServerConfig"),
              let config = try? JSONDecoder().decode(ServerConfig.self, from: data) else {
            return nil
        }
        let baseUrl = config.backendUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !baseUrl.isEmpty,
              let token = KeychainService().load()?.trimmingCharacters(in: .whitespacesAndNewlines),
              !token.isEmpty else {
            return nil
        }
        return ActivityBackendSession(baseUrl: baseUrl, token: token)
    }
}

private func nonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
          !trimmed.isEmpty else { return nil }
    return trimmed
}

private enum ActivityStateMirror {
    static func phase(for state: JobState) -> DownloadActivityAttributes.Phase {
        switch state {
        case .downloading: return .downloading
        case .processing: return .processing
        case .queued, .resolving: return .waiting
        case .waitingForNavidrome, .verifying: return .verifying
        case .completed: return .completed
        case .failed, .cancelled: return .failed
        }
    }

    static func state(
        from summaries: [BackendJobSummary],
        destinationId: String?
    ) -> DownloadActivityAttributes.ContentState? {
        let active = summaries.filter {
            (JobState(rawValue: $0.state) ?? .queued).isActive
        }
        guard !active.isEmpty else { return nil }

        let primaryIndex = active.indices.first(where: {
            active[$0].state == JobState.downloading.rawValue && active[$0].progressPercent != nil
        }) ?? active.indices.first(where: {
            active[$0].state == JobState.downloading.rawValue
        }) ?? active.startIndex
        let primary = active[primaryIndex]
        let jobState = JobState(rawValue: primary.state) ?? .queued
        let phase = phase(for: jobState)
        let split = splitName(primary.name)
        let title = split.title
        let subtitle = nonEmpty(primary.artistName) ?? split.artist ?? ""

        var parts: [String] = []
        if active.count > 1 {
            parts.append("\(active.count) active")
        }
        if let completed = primary.progressCompleted,
           let total = primary.progressTotal, total > 0 {
            parts.append("\(min(completed, total))/\(total) tracks")
        } else if let percent = primary.progressPercent {
            parts.append("\(Int(percent.rounded()))%")
        } else if let hint = nonEmpty(primary.progressHint) {
            parts.append(hint)
        } else {
            parts.append(phase.label)
        }
        if let speed = nonEmpty(primary.speedText) {
            parts.append(speed)
        }
        if let eta = etaText(primary.etaSeconds) {
            parts.append(eta)
        }

        return DownloadActivityAttributes.ContentState(
            phase: phase,
            title: title,
            subtitle: subtitle,
            detail: parts.joined(separator: " · "),
            progress: primary.progressPercent.map { max(0, min(1, $0 / 100)) },
            activeCount: active.count,
            jobName: primary.name,
            jobId: primary.id,
            jobUrl: primary.url,
            artworkUrl: nonEmpty(primary.artworkUrl),
            destinationId: destinationId
        )
    }

    @MainActor
    static func updateAfterCancel(session: ActivityBackendSession) async {
        let activities = Activity<DownloadActivityAttributes>.activities.filter {
            $0.activityState == .active
        }
        guard !activities.isEmpty else { return }
        let existingDestination = activities.first?.content.state.destinationId
        do {
            let summaries = try await BackendClient().fetchJobs(
                baseUrl: session.baseUrl,
                token: session.token
            )
            if let next = state(from: summaries, destinationId: existingDestination) {
                for activity in activities {
                    await activity.update(ActivityContent(state: next, staleDate: nil))
                }
            } else {
                for activity in activities {
                    await activity.end(nil, dismissalPolicy: .immediate)
                }
            }
        } catch {
            print("[DownloadActivity] Could not refresh activity after cancel: \(error.localizedDescription)")
        }
    }

    @MainActor
    static func updateAfterRetry(
        created: BackendJobDetail,
        url: String,
        name: String,
        title: String,
        artistName: String,
        artworkUrl: String,
        destinationId: String
    ) async {
        let activities = Activity<DownloadActivityAttributes>.activities.filter {
            $0.activityState == .active
        }
        guard !activities.isEmpty else { return }
        let jobState = JobState(rawValue: created.state) ?? .queued
        let phase = phase(for: jobState)
        let split = splitName(created.name)
        let displayTitle = nonEmpty(title) ?? split.title
        let displaySubtitle = nonEmpty(artistName)
            ?? nonEmpty(created.artistName)
            ?? split.artist
            ?? ""
        let detail = jobState == .queued ? "Queued" : phase.label
        let next = DownloadActivityAttributes.ContentState(
            phase: phase,
            title: displayTitle,
            subtitle: displaySubtitle,
            detail: detail,
            progress: nil,
            activeCount: 1,
            jobName: nonEmpty(name) ?? created.name,
            jobId: created.id,
            jobUrl: nonEmpty(url) ?? created.url,
            artworkUrl: nonEmpty(artworkUrl) ?? nonEmpty(created.artworkUrl),
            destinationId: nonEmpty(destinationId)
        )
        for activity in activities {
            await activity.update(ActivityContent(state: next, staleDate: nil))
        }
    }

    private static func splitName(_ name: String) -> (artist: String?, title: String) {
        let parts = name.components(separatedBy: " \u{2014} ")
        guard parts.count >= 2 else { return (nil, name) }
        let artist = parts[0].trimmingCharacters(in: .whitespacesAndNewlines)
        let title = parts.dropFirst()
            .joined(separator: " \u{2014} ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !artist.isEmpty, !title.isEmpty else { return (nil, name) }
        return (artist, title)
    }

    private static func etaText(_ seconds: Int?) -> String? {
        guard let seconds, seconds >= 0 else { return nil }
        if seconds < 60 { return "\(seconds)s left" }
        let minutes = seconds / 60
        let remainder = seconds % 60
        if minutes < 60 {
            return remainder == 0
                ? "\(minutes)m left"
                : "\(minutes)m \(remainder)s left"
        }
        return "\(minutes / 60)h \(minutes % 60)m left"
    }
}

/// Cancels the active job shown in the Live Activity. Conforming to
/// `LiveActivityIntent` makes the system run `perform()` in the app process.
public struct CancelDownloadIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Cancel Download"
    public static var description: IntentDescription? {
        IntentDescription("Cancels the active download shown in the Live Activity.")
    }
    public static let isDiscoverable = false

    @Parameter(title: "Job ID")
    public var jobId: String

    public init() {}

    public init(jobId: String) {
        self.jobId = jobId
    }

    public func perform() async throws -> some IntentResult {
        if let session = ActivityBackendSession.load() {
            do {
                _ = try await BackendClient().cancelJob(
                    baseUrl: session.baseUrl,
                    token: session.token,
                    jobId: jobId
                )
                await ActivityStateMirror.updateAfterCancel(session: session)
            } catch {
                print("[DownloadActivity] Cancel intent failed: \(error.localizedDescription)")
            }
        }
        NotificationCenter.default.post(name: .downloadActivityActionPerformed, object: nil)
        return .result()
    }
}

/// Re-submits a failed job from the Live Activity's failed state.
public struct RetryDownloadIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Retry Download"
    public static var description: IntentDescription? {
        IntentDescription("Retries the failed download shown in the Live Activity.")
    }
    public static let isDiscoverable = false

    @Parameter(title: "Job ID")
    public var jobId: String
    @Parameter(title: "Apple Music URL")
    public var url: String
    @Parameter(title: "Job Name")
    public var jobName: String
    @Parameter(title: "Title")
    public var jobTitle: String
    @Parameter(title: "Artist")
    public var artistName: String
    @Parameter(title: "Artwork URL")
    public var artworkUrl: String
    @Parameter(title: "Destination ID")
    public var destinationId: String

    public init() {}

    public init(
        jobId: String,
        url: String,
        name: String,
        title: String,
        artistName: String,
        artworkUrl: String,
        destinationId: String
    ) {
        self.jobId = jobId
        self.url = url
        self.jobName = name
        self.jobTitle = title
        self.artistName = artistName
        self.artworkUrl = artworkUrl
        self.destinationId = destinationId
    }

    public func perform() async throws -> some IntentResult {
        let trimmedUrl = url.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedName = jobName.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedUrl.isEmpty, let session = ActivityBackendSession.load() {
            do {
                let resolvedName = trimmedName.isEmpty
                    ? jobTitle.trimmingCharacters(in: .whitespacesAndNewlines)
                    : trimmedName
                let created = try await BackendClient().submitJob(
                    baseUrl: session.baseUrl,
                    token: session.token,
                    appleMusicUrl: trimmedUrl,
                    name: resolvedName,
                    artistName: artistName.isEmpty ? nil : artistName,
                    artworkUrl: artworkUrl.isEmpty ? nil : artworkUrl,
                    destinationId: destinationId.isEmpty ? nil : destinationId
                )
                await ActivityStateMirror.updateAfterRetry(
                    created: created,
                    url: trimmedUrl,
                    name: resolvedName,
                    title: jobTitle,
                    artistName: artistName,
                    artworkUrl: artworkUrl,
                    destinationId: destinationId
                )
            } catch {
                print("[DownloadActivity] Retry intent failed: \(error.localizedDescription)")
            }
        }
        NotificationCenter.default.post(name: .downloadActivityActionPerformed, object: nil)
        return .result()
    }
}
#endif

#if os(iOS)
@preconcurrency import ActivityKit
import Foundation
import MusicLabActivity
import MusicLabCore
import UIKit

/// Owns the download Live Activity: starts it when jobs become active, keeps
/// the Dynamic Island in sync with the poll loop, and dismisses it when the
/// queue drains.
@MainActor
final class DownloadActivityController {
    private var activity: Activity<DownloadActivityAttributes>?
    private var shown: DownloadActivityAttributes.ContentState?
    private var desired: DownloadActivityAttributes.ContentState?
    private var flushTask: Task<Void, Never>?
    private var lastUpdate = Date.distantPast
    private var metadata: [String: JobDisplayMetadata] = [:]
    private let continuedTask = DownloadContinuedTaskController()
    private var isSuppressedForContinuedTask = false
    var onContinuedTaskExpired: (() -> Void)?
    var onContinuedTaskActivated: (() -> Void)?

    /// ActivityKit throttles frequent local updates; one per second is plenty
    /// for the app's poll cadence.
    private let minimumInterval: TimeInterval = 1

    init() {
        continuedTask.onBecameActive = { [weak self] in
            guard let self else { return }
            if UIApplication.shared.applicationState != .active {
                self.suspendForBackground()
            }
            self.onContinuedTaskActivated?()
        }
        continuedTask.onExpired = { [weak self] in
            self?.onContinuedTaskExpired?()
        }
    }

    var isContinuedTaskActive: Bool {
        continuedTask.isActive
    }

    func update(jobs: [Job], metadata: [String: JobDisplayMetadata], isSubmitting: Bool) {
        self.metadata = metadata
        let active = jobs.filter { $0.state.isActive }
        guard !active.isEmpty else {
            finish(jobs: jobs)
            return
        }
        let state = makeState(active: active, isSubmitting: isSubmitting)
        desired = state
        continuedTask.update(state: state)
        scheduleFlush()
    }

    /// Ends the custom Live Activity while the system continued-processing
    /// task's UI is showing, so the Dynamic Island doesn't display both.
    func suspendForBackground() {
        guard !isSuppressedForContinuedTask else { return }
        isSuppressedForContinuedTask = true
        flushTask?.cancel()
        flushTask = nil
        guard let current = activity else {
            shown = nil
            return
        }
        activity = nil
        shown = nil
        Task {
            await current.end(nil, dismissalPolicy: .immediate)
        }
    }

    /// Restores the custom Live Activity when returning to the foreground.
    func resumeInForeground() {
        guard isSuppressedForContinuedTask else { return }
        isSuppressedForContinuedTask = false
        lastUpdate = .distantPast
        scheduleFlush()
    }

    /// Ends any activity immediately, e.g. on sign out.
    func endAll() {
        flushTask?.cancel()
        flushTask = nil
        continuedTask.finish(state: nil, success: false)
        isSuppressedForContinuedTask = false
        guard let current = activity else {
            desired = nil
            shown = nil
            return
        }
        activity = nil
        desired = nil
        shown = nil
        Task {
            await current.end(nil, dismissalPolicy: .immediate)
        }
    }

    // MARK: - Lifecycle

    private func finish(jobs: [Job]) {
        flushTask?.cancel()
        flushTask = nil
        shown = nil
        desired = nil

        let finished = jobs
            .filter { $0.state == .completed || $0.state == .failed }
            .sorted { ($0.finishedAt ?? $0.updatedAt) > ($1.finishedAt ?? $1.updatedAt) }
            .first

        let finalState = finished.map { makeFinalState(for: $0) }
        continuedTask.finish(
            state: finalState,
            success: finalState?.phase != .failed
        )

        guard let current = activity else { return }
        activity = nil
        Task {
            if let finalState {
                await current.end(
                    ActivityContent(state: finalState, staleDate: nil),
                    dismissalPolicy: .after(Date().addingTimeInterval(4))
                )
            } else {
                await current.end(nil, dismissalPolicy: .immediate)
            }
        }
    }

    private func scheduleFlush() {
        guard !isSuppressedForContinuedTask else { return }
        guard flushTask == nil, let desired, desired != shown else { return }
        let wait = max(0, minimumInterval - Date.now.timeIntervalSince(lastUpdate))
        flushTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            await self?.flush()
        }
    }

    private func flush() async {
        flushTask = nil
        guard !isSuppressedForContinuedTask else { return }
        guard let desired, desired != shown else { return }

        if let activity {
            await activity.update(ActivityContent(state: desired, staleDate: nil))
            shown = desired
            lastUpdate = .now
        } else {
            // Clear a leftover activity from a crash or force quit.
            for old in Activity<DownloadActivityAttributes>.activities {
                await old.end(nil, dismissalPolicy: .immediate)
            }
            guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
            do {
                let newActivity = try Activity.request(
                    attributes: DownloadActivityAttributes(startedAt: Date()),
                    content: ActivityContent(state: desired, staleDate: nil)
                )
                activity = newActivity
                shown = desired
                lastUpdate = .now
            } catch {
                print("[DownloadActivity] Could not start Live Activity: \(error.localizedDescription)")
                return
            }
        }

        if self.desired != shown {
            scheduleFlush()
        }
    }

    // MARK: - State building

    private func makeState(
        active: [Job],
        isSubmitting: Bool
    ) -> DownloadActivityAttributes.ContentState {
        let primary = active.first(where: { $0.state == .downloading && $0.progressPercent != nil })
            ?? active.first(where: { $0.state == .downloading })
            ?? active[0]

        let phase = Self.phase(for: primary.state)
        let display = display(for: primary)
        let progress = primary.progressPercent.map { max(0, min(1, $0 / 100)) }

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
        } else if isSubmitting && primary.state == .queued {
            parts.append("Starting…")
        } else {
            parts.append(phase.label)
        }
        if let speed = nonEmpty(primary.speedText) {
            parts.append(speed)
        }
        if let eta = primary.etaText {
            parts.append(eta)
        }

        return DownloadActivityAttributes.ContentState(
            phase: phase,
            title: display.title,
            subtitle: display.subtitle ?? "",
            detail: parts.joined(separator: " · "),
            progress: progress,
            activeCount: active.count
        )
    }

    private func makeFinalState(for job: Job) -> DownloadActivityAttributes.ContentState {
        let display = display(for: job)
        let phase: DownloadActivityAttributes.Phase = job.state == .failed ? .failed : .completed
        let detail: String
        if job.state == .failed {
            detail = nonEmpty(job.error?.message)
                ?? nonEmpty(job.progressHint)
                ?? "Download failed"
        } else if job.addedTracks.count > 0 {
            let count = job.addedTracks.count
            detail = "\(count) \(count == 1 ? "track" : "tracks") added"
        } else {
            detail = "Download complete"
        }
        return DownloadActivityAttributes.ContentState(
            phase: phase,
            title: display.title,
            subtitle: display.subtitle ?? "",
            detail: detail,
            progress: phase == .completed ? 1 : nil,
            activeCount: 0
        )
    }

    private static func phase(for state: JobState) -> DownloadActivityAttributes.Phase {
        switch state {
        case .downloading:
            return .downloading
        case .processing:
            return .processing
        case .queued, .resolving:
            return .waiting
        case .waitingForNavidrome, .verifying:
            return .verifying
        case .completed:
            return .completed
        case .failed:
            return .failed
        case .cancelled:
            return .failed
        }
    }

    private func display(for job: Job) -> (title: String, subtitle: String?) {
        let cached = metadata[job.id]
        let title = nonEmpty(cached?.title)
            ?? nonEmpty(job.displayTitle)
            ?? job.name
        let subtitle = nonEmpty(job.artistName)
            ?? nonEmpty(cached?.artistName)
            ?? nonEmpty(job.resolvedArtistName)
        return (title, subtitle)
    }

    private func nonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else { return nil }
        return trimmed
    }
}
#endif

#if os(iOS)
@preconcurrency import BackgroundTasks
import Foundation
import MusicLabActivity
import UIKit

/// Keeps the app running while a download queue is active and the app is
/// backgrounded by using iOS 26's continued processing task. The system shows
/// its own Live Activity with the title, subtitle and progress reported here
/// while the app is backgrounded.
@MainActor
final class DownloadContinuedTaskController {
    /// Must match the wildcard entry in `BGTaskSchedulerPermittedIdentifiers`.
    private static let identifierPrefix = "com.nbz.MusicLab.download-queue"

    private var task: BGContinuedProcessingTask?
    private var taskIdentifier: String?
    private var pendingState: DownloadActivityAttributes.ContentState?
    private var hasSubmitted = false
    private var lastSubmitAttempt = Date.distantPast
    private var lastTitle: String?
    private var lastSubtitle: String?
    private var lastCompletedUnits: Int64?

    /// Called when the system expires or the user cancels the continued task.
    var onExpired: (() -> Void)?
    /// Called once the system actually starts the continued task.
    var onBecameActive: (() -> Void)?

    var isActive: Bool {
        task != nil
    }

    /// Feeds the current download state to the continued task, submitting a
    /// request if one is not already running or pending.
    func update(state: DownloadActivityAttributes.ContentState) {
        pendingState = state

        if let task {
            apply(state, to: task)
            return
        }

        guard !hasSubmitted else { return }
        guard UIApplication.shared.applicationState == .active else { return }
        guard Date().timeIntervalSince(lastSubmitAttempt) >= 5 else { return }
        submit(initialState: state)
    }

    /// Ends the continued task when the queue drains or on sign out.
    func finish(state: DownloadActivityAttributes.ContentState?, success: Bool) {
        pendingState = nil

        if task == nil, hasSubmitted, let identifier = taskIdentifier {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        }

        guard let current = task else {
            hasSubmitted = false
            taskIdentifier = nil
            resetAppliedCache()
            return
        }

        if let state {
            let title = displayTitle(state)
            let subtitle = displaySubtitle(state)
            current.updateTitle(title, subtitle: subtitle)
            current.progress.totalUnitCount = 100
            current.progress.completedUnitCount = state.phase == .completed ? 100 : completedUnits(for: state)
        } else {
            current.progress.totalUnitCount = 100
            current.progress.completedUnitCount = 100
        }

        task = nil
        taskIdentifier = nil
        hasSubmitted = false
        resetAppliedCache()
        current.setTaskCompleted(success: success)
    }

    // MARK: - Submission

    private func submit(initialState: DownloadActivityAttributes.ContentState) {
        hasSubmitted = true
        lastSubmitAttempt = Date()

        let suffix = UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(12)
        let identifier = "\(Self.identifierPrefix).\(suffix)"
        taskIdentifier = identifier

        let request = BGContinuedProcessingTaskRequest(
            identifier: identifier,
            title: displayTitle(initialState),
            subtitle: displaySubtitle(initialState)
        )
        request.strategy = .queue

        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { [weak self] task in
            guard let continuedTask = task as? BGContinuedProcessingTask else {
                task.setTaskCompleted(success: false)
                return
            }
            let box = ContinuedTaskBox(continuedTask)
            Task { @MainActor [weak self] in
                self?.handleLaunch(box.task, identifier: identifier)
            }
        }

        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            hasSubmitted = false
            taskIdentifier = nil
            print("[DownloadContinuedTask] Could not start background download task: \(error.localizedDescription)")
        }
    }

    private func handleLaunch(_ launchedTask: BGContinuedProcessingTask, identifier: String) {
        guard task == nil, let state = pendingState, identifier == taskIdentifier else {
            launchedTask.setTaskCompleted(success: false)
            if taskIdentifier == identifier {
                hasSubmitted = false
                taskIdentifier = nil
            }
            return
        }

        task = launchedTask
        launchedTask.progress.totalUnitCount = 100
        launchedTask.expirationHandler = { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleExpiration(identifier: identifier)
            }
        }
        resetAppliedCache()
        apply(state, to: launchedTask)
        onBecameActive?()
    }

    private func handleExpiration(identifier: String) {
        guard taskIdentifier == identifier, let current = task else { return }
        task = nil
        taskIdentifier = nil
        hasSubmitted = false
        pendingState = nil
        resetAppliedCache()
        current.setTaskCompleted(success: false)
        onExpired?()
    }

    // MARK: - State projection

    private func apply(_ state: DownloadActivityAttributes.ContentState, to task: BGContinuedProcessingTask) {
        let title = displayTitle(state)
        let subtitle = displaySubtitle(state)
        if lastTitle != title || lastSubtitle != subtitle {
            task.updateTitle(title, subtitle: subtitle)
            lastTitle = title
            lastSubtitle = subtitle
        }

        let completed = completedUnits(for: state)
        if lastCompletedUnits != completed {
            task.progress.completedUnitCount = completed
            lastCompletedUnits = completed
        }
    }

    private func resetAppliedCache() {
        lastTitle = nil
        lastSubtitle = nil
        lastCompletedUnits = nil
    }

    private func displayTitle(_ state: DownloadActivityAttributes.ContentState) -> String {
        let title = state.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !title.isEmpty { return title }
        return state.phase.label
    }

    private func displaySubtitle(_ state: DownloadActivityAttributes.ContentState) -> String {
        var parts: [String] = []
        let detail = state.detail.trimmingCharacters(in: .whitespacesAndNewlines)
        if !detail.isEmpty {
            parts.append(detail)
        }
        let artist = state.subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if !artist.isEmpty {
            parts.append(artist)
        }
        if parts.isEmpty {
            parts.append(state.phase.label)
        }
        return parts.joined(separator: " · ")
    }

    private func completedUnits(for state: DownloadActivityAttributes.ContentState) -> Int64 {
        guard let progress = state.progress else { return 0 }
        let clamped = max(0, min(1, progress))
        return Int64((clamped * 100).rounded())
    }
}

/// `BGContinuedProcessingTask` is a non-Sendable Objective-C object delivered
/// on an arbitrary queue; box it to hand it to the main actor safely.
private final class ContinuedTaskBox: @unchecked Sendable {
    let task: BGContinuedProcessingTask

    init(_ task: BGContinuedProcessingTask) {
        self.task = task
    }
}
#endif

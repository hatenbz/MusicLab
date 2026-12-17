import ActivityKit
import AppIntents
import MusicLabActivity
import SwiftUI
import WidgetKit

@main
struct MusicLabWidgetsBundle: WidgetBundle {
    var body: some Widget {
        DownloadLiveActivity()
    }
}

struct DownloadLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: DownloadActivityAttributes.self) { context in
            LockScreenCard(state: context.state)
                .padding(16)
                .activityBackgroundTint(Color.black.opacity(0.85))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    PhaseIcon(phase: context.state.phase)
                        .font(.title2)
                        .padding(.leading, 6)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if let progress = context.state.progress {
                        Text(percentText(progress))
                            .font(.headline.monospacedDigit())
                            .padding(.trailing, 6)
                    } else if context.state.activeCount > 1 {
                        Text("\(context.state.activeCount) jobs")
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .padding(.trailing, 6)
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.state.title)
                        .font(.headline)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack(alignment: .center, spacing: 8) {
                        VStack(alignment: .leading, spacing: 6) {
                            if let progress = context.state.progress {
                                ProgressView(value: progress)
                                    .tint(phaseTint(context.state.phase))
                            }
                            Text(context.state.detail)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        ActivityActionButton(state: context.state)
                    }
                    .padding(.horizontal, 6)
                }
            } compactLeading: {
                PhaseIcon(phase: context.state.phase)
            } compactTrailing: {
                if let progress = context.state.progress {
                    Text(percentText(progress))
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .frame(maxWidth: 56)
                } else {
                    Text(compactText(context.state))
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .frame(maxWidth: 56)
                }
            } minimal: {
                PhaseIcon(phase: context.state.phase)
            }
            .keylineTint(phaseTint(context.state.phase))
        }
    }
}

private func percentText(_ progress: Double) -> String {
    "\(Int((progress * 100).rounded()))%"
}

private func compactText(_ state: DownloadActivityAttributes.ContentState) -> String {
    switch state.phase {
    case .completed: return "Done"
    case .failed: return "Failed"
    default: return state.activeCount > 1 ? "\(state.activeCount)" : state.phase.label
    }
}

private func phaseTint(_ phase: DownloadActivityAttributes.Phase) -> Color {
    switch phase {
    case .downloading: return .red
    case .processing: return .orange
    case .waiting: return .gray
    case .verifying: return .cyan
    case .completed: return .green
    case .failed: return .red
    }
}

private struct PhaseIcon: View {
    let phase: DownloadActivityAttributes.Phase

    var body: some View {
        Image(systemName: phase.symbol)
            .foregroundStyle(phaseTint(phase))
    }
}

private struct LockScreenCard: View {
    let state: DownloadActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 12) {
            PhaseIcon(phase: state.phase)
                .font(.title2)
            VStack(alignment: .leading, spacing: 3) {
                Text(state.title)
                    .font(.headline)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                if !state.subtitle.isEmpty {
                    Text(state.subtitle)
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.7))
                        .lineLimit(1)
                }
                if let progress = state.progress {
                    ProgressView(value: progress)
                        .tint(phaseTint(state.phase))
                }
                Text(state.detail)
                    .font(.subheadline)
                    .foregroundStyle(.white.opacity(0.7))
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
            ActivityActionButton(state: state)
        }
    }
}

private struct ActivityActionButton: View {
    let state: DownloadActivityAttributes.ContentState

    var body: some View {
        if let jobId = state.jobId,
           !jobId.isEmpty,
           state.phase != .completed,
           state.phase != .failed {
            Button(intent: CancelDownloadIntent(jobId: jobId)) {
                buttonLabel("Cancel", systemImage: "xmark")
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel download")
        } else if state.phase == .failed,
                  let url = state.jobUrl,
                  !url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Button(intent: retryIntent) {
                buttonLabel("Retry", systemImage: "arrow.clockwise")
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Retry download")
        }
    }

    private var retryIntent: RetryDownloadIntent {
        RetryDownloadIntent(
            jobId: state.jobId ?? "",
            url: state.jobUrl ?? "",
            name: state.jobName ?? state.title,
            title: state.title,
            artistName: state.subtitle,
            artworkUrl: state.artworkUrl ?? "",
            destinationId: state.destinationId ?? ""
        )
    }

    private func buttonLabel(_ title: String, systemImage: String) -> some View {
        Label(title, systemImage: systemImage)
            .font(.caption.weight(.semibold))
            .foregroundStyle(.white)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(Capsule().fill(Color.white.opacity(0.18)))
            .contentShape(Capsule())
    }
}

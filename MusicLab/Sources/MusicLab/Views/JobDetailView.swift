import SwiftUI
import MusicLabCore

public struct JobDetailView: View {
    public let job: Job
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption
    @State private var isShowingLogs: Bool = false
    @State private var logEntries: [BackendLogEntry] = []
    @State private var isLoadingLogs: Bool = false
    @State private var logsError: String? = nil
    
    public init(job: Job) {
        self.job = job
    }

    /// The freshest copy of this job from the polled queue, so the detail view
    /// reflects live progress instead of the snapshot captured at navigation.
    private var currentJob: Job {
        appState.jobs.first(where: { $0.id == job.id }) ?? job
    }

    public var body: some View {
        let job = currentJob
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.lg) {
                // Header Card
                let meta = appState.displayMetadata(for: job)
                MusicCard {
                    HStack(alignment: .top, spacing: Spacing.md) {
                        CatalogArtworkView(
                            artworkUrl: meta.artworkUrl,
                            fallbackIcon: job.iconName,
                            size: 92,
                            cornerRadius: CornerRadius.md
                        )
                        .shadow(color: Color.black.opacity(0.14), radius: 8, y: 4)

                        VStack(alignment: .leading, spacing: Spacing.xs) {
                            HStack(alignment: .top, spacing: Spacing.xs) {
                                Text(meta.title)
                                    .font(.title3.weight(.bold))
                                    .foregroundStyle(Theme.textPrimary)
                                    .lineLimit(2)

                                Spacer(minLength: Spacing.xs)

                                StatusBadgeView(state: job.state)
                            }

                            if let artistName = meta.artistName {
                                Text(artistName)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(Theme.textSecondary)
                                    .lineLimit(2)
                            }

                            HStack(spacing: Spacing.xs) {
                                Text(job.type.capitalized)
                                if let albumName = meta.albumName,
                                   job.type == "song",
                                   albumName.caseInsensitiveCompare(meta.title) != .orderedSame {
                                    Text("•")
                                    Text(albumName)
                                        .lineLimit(1)
                                }
                            }
                            .font(.caption)
                            .foregroundStyle(Theme.textTertiary)
                        }
                    }
                    
                    if job.state.isActive && (job.progressPercent != nil || job.speedText != nil) {
                        DownloadProgressView(job: job)
                            .padding(.top, Spacing.xs)
                    } else if job.state != .failed, let hint = job.progressHint {
                        Text(hint)
                            .font(.subheadline)
                            .foregroundStyle(accentOption.color)
                            .padding(.top, 2)
                    }
                }
                .padding(.horizontal)

                if job.state == .failed {
                    ErrorBannerView(
                        title: "Download Failed",
                        message: job.error?.message ?? job.progressHint ?? "An unexpected error occurred during download.",
                        retryAction: {
                            appState.retryJob(id: job.id)
                        }
                    )
                    .padding(.horizontal)
                }
                
                // Pipeline Progress
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    Text("Pipeline Stage")
                        .font(.headline)
                        .foregroundStyle(Theme.textPrimary)
                        .padding(.horizontal)
                    
                    MusicCard {
                        StageLadderView(job: job)
                    }
                    .padding(.horizontal)
                    
                    // Detailed Timing & Progress
                    MusicCard {
                        VStack(alignment: .leading, spacing: Spacing.sm) {
                            LabeledContent("Created", value: job.createdAt.formatted(date: .abbreviated, time: .shortened))
                            if let started = job.startedAt {
                                LabeledContent("Started", value: started.formatted(date: .abbreviated, time: .shortened))
                            }
                            if let finished = job.finishedAt {
                                LabeledContent("Finished", value: finished.formatted(date: .abbreviated, time: .shortened))
                                if let started = job.startedAt {
                                    let duration = finished.timeIntervalSince(started)
                                    LabeledContent("Duration", value: String(format: "%.1fs", duration))
                                }
                            }
                            if let hint = job.progressHint {
                                LabeledContent("Progress", value: hint)
                            }
                            LabeledContent("Added Tracks", value: "\(job.addedTracks.count)")
                            if !job.failedTracks.isEmpty {
                                LabeledContent("Failed Tracks", value: "\(job.failedTracks.count)")
                            }
                            if let exitCode = job.exitCode {
                                LabeledContent("Exit Code", value: "\(exitCode)")
                            }
                            if let sourceUrl = URL(string: job.url) {
                                LabeledContent("Source") {
                                    Link("Open in Apple Music", destination: sourceUrl)
                                        .foregroundStyle(accentOption.color)
                                }
                            }
                        }
                        .font(.caption)
                    }
                    .padding(.horizontal)
                }
                
                // Failed Tracks
                if !job.failedTracks.isEmpty {
                    VStack(alignment: .leading, spacing: Spacing.sm) {
                        Text("Failed Tracks (\(job.failedTracks.count))")
                            .font(.headline)
                            .foregroundStyle(Theme.error)
                            .padding(.horizontal)

                        VStack(spacing: 0) {
                            ForEach(Array(job.failedTracks.enumerated()), id: \.offset) { index, track in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(track.title)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(Theme.textPrimary)

                                    Text("\(track.artist) • \(track.album)")
                                        .font(.caption)
                                        .foregroundStyle(Theme.textSecondary)
                                        .lineLimit(1)

                                    if let reason = track.reason, !reason.isEmpty {
                                        Text(reason)
                                            .font(.caption2)
                                            .foregroundStyle(Theme.error)
                                            .lineLimit(2)
                                    }
                                }
                                .padding(.horizontal)
                                .padding(.vertical, Spacing.sm)
                                .frame(maxWidth: .infinity, alignment: .leading)

                                if index < job.failedTracks.count - 1 {
                                    Divider()
                                }
                            }
                        }
                        .cardSurface(cornerRadius: CornerRadius.md)
                        .padding(.horizontal)
                    }
                }

                // Output Files (AddedTrack[])
                if !job.addedTracks.isEmpty {
                    VStack(alignment: .leading, spacing: Spacing.sm) {
                        Text("Output Files (\(job.addedTracks.count))")
                            .font(.headline)
                            .foregroundStyle(Theme.textPrimary)
                            .padding(.horizontal)
                        
                        VStack(spacing: 0) {
                            ForEach(job.addedTracks, id: \.path) { track in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(track.title)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(Theme.textPrimary)
                                    
                                    Text("\(track.artist) • \(track.album)")
                                        .font(.caption)
                                        .foregroundStyle(Theme.textSecondary)
                                        .lineLimit(1)

                                    Text(URL(fileURLWithPath: track.path).lastPathComponent)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(Theme.textTertiary)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal)
                                .padding(.vertical, Spacing.sm)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                
                                if track.path != job.addedTracks.last?.path {
                                    Divider()
                                }
                            }
                        }
                        .cardSurface(cornerRadius: CornerRadius.md)
                        .padding(.horizontal)
                    }
                }
                
                // Execution Logs (fetched from the backend; visible only in Dev Mode)
                if appState.devMode {
                    VStack(alignment: .leading, spacing: Spacing.sm) {
                        DisclosureGroup("Execution Logs", isExpanded: $isShowingLogs) {
                            VStack(alignment: .leading, spacing: Spacing.sm) {
                                if isLoadingLogs {
                                    HStack(spacing: Spacing.sm) {
                                        ProgressView().tint(accentOption.color)
                                        Text("Loading logs…")
                                            .font(.caption)
                                            .foregroundStyle(Theme.textSecondary)
                                    }
                                } else if let logsError {
                                    Text(logsError)
                                        .font(.caption)
                                        .foregroundStyle(Theme.error)
                                } else if !logEntries.isEmpty {
                                    HStack {
                                        Spacer()
                                        Button {
                                            Task { await loadLogs() }
                                        } label: {
                                            Label("Refresh", systemImage: "arrow.clockwise")
                                                .font(.caption.weight(.semibold))
                                        }
                                        .foregroundStyle(accentOption.color)
                                    }
                                    ForEach(Array(logEntries.enumerated()), id: \.offset) { _, entry in
                                        HStack(alignment: .top, spacing: Spacing.sm) {
                                            Text(entry.source.lowercased())
                                                .font(.system(size: 9, weight: .bold))
                                                .foregroundStyle(sourceColor(entry.source))
                                                .frame(width: 56, alignment: .leading)
                                            Text(entry.line)
                                                .font(.system(size: 11, design: .monospaced))
                                                .foregroundStyle(Theme.textPrimary)
                                                .textSelection(.enabled)
                                                .frame(maxWidth: .infinity, alignment: .leading)
                                        }
                                        .padding(.vertical, 1)
                                    }
                                } else {
                                    // Fallback: tails embedded in the job payload.
                                    if let stdout = job.stdoutTail, !stdout.isEmpty {
                                        Text("stdout:")
                                            .font(.caption.bold())
                                            .foregroundStyle(Theme.textSecondary)
                                        Text(stdout)
                                            .font(.system(size: 11, design: .monospaced))
                                            .padding(Spacing.sm)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .background(Color.black.opacity(0.8))
                                            .foregroundStyle(.green)
                                            .clipShape(RoundedRectangle(cornerRadius: CornerRadius.xs))
                                    }
                                    
                                    if let stderr = job.stderrTail, !stderr.isEmpty {
                                        Text("stderr:")
                                            .font(.caption.bold())
                                            .foregroundStyle(Theme.error)
                                        Text(stderr)
                                            .font(.system(size: 11, design: .monospaced))
                                            .padding(Spacing.sm)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .background(Color.black.opacity(0.8))
                                            .foregroundStyle(.red)
                                            .clipShape(RoundedRectangle(cornerRadius: CornerRadius.xs))
                                    }
                                    
                                    if (job.stdoutTail ?? "").isEmpty && (job.stderrTail ?? "").isEmpty {
                                        Text(logsError ?? "No output captured for this job yet.")
                                            .font(.caption)
                                            .foregroundStyle(Theme.textSecondary)
                                    }
                                }
                            }
                            .padding(.top, Spacing.xs)
                            .onChange(of: isShowingLogs) { _, expanded in
                                if expanded { Task { await loadLogs() } }
                            }
                        }
                        .font(.subheadline.weight(.semibold))
                        .padding()
                        .cardSurface(cornerRadius: CornerRadius.md)
                        .padding(.horizontal)
                    }
                }
                
                // Job Actions
                HStack(spacing: Spacing.md) {
                    if job.state.isActive {
                        Button {
                            appState.cancelJob(id: job.id)
                        } label: {
                            HStack {
                                Image(systemName: "xmark.circle")
                                Text("Cancel Job")
                            }
                        }
                        .buttonStyle(MusicButtonStyle(.destructive))
                    } else if job.state == .failed {
                        Button {
                            appState.retryJob(id: job.id)
                        } label: {
                            HStack {
                                Image(systemName: "arrow.clockwise")
                                Text("Retry Job")
                            }
                        }
                        .buttonStyle(MusicButtonStyle(.primary))
                    }
                }
                .padding(.horizontal)
            }
            .padding(.vertical)
        }
        .background(Theme.background)
        .navigationTitle("Job Details")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: job.id) {
            await appState.resolveMetadataIfNeeded(for: job)
        }
    }
    
    private func loadLogs() async {
        guard !isLoadingLogs else { return }
        isLoadingLogs = true
        logsError = nil
        let entries = await appState.fetchJobLogs(jobId: job.id)
        logEntries = entries
        isLoadingLogs = false
        if entries.isEmpty && !appState.isServerOnline {
            logsError = "Server offline — cannot load logs."
        }
    }
    
    private func sourceColor(_ source: String) -> Color {
        switch source {
        case "job": return Theme.info
        case "wrapper": return Theme.warning
        default: return Theme.textSecondary
        }
    }
}

import SwiftUI
import MusicLabCore

public struct ItemDetailView: View {
    public let item: CatalogItem
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var previewPlayer: AudioPreviewPlayer
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accentOption) private var accentOption
    @State private var detailedItem: CatalogItem? = nil
    @State private var isLoadingTracks: Bool = false
    @State private var tracksError: String? = nil
    
    public init(item: CatalogItem) {
        self.item = item
    }

    private var displayItem: CatalogItem {
        detailedItem ?? item
    }

    private var supportsTrackList: Bool {
        item.type == .album || item.type == .playlist
    }
    
    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.lg) {
                headerSection
                primaryActionSection
                tracksSection
                referenceFooter
            }
            .padding(.vertical)
        }
        .background(Theme.background)
        .navigationTitle(displayItem.title)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await loadTracksIfNeeded()
        }
    }

    @ViewBuilder
    private var headerSection: some View {
        HStack(alignment: .top, spacing: Spacing.lg) {
            if let artworkUrl = displayItem.artworkUrl, let url = URL(string: artworkUrl) {
                AsyncImage(url: url) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    RoundedRectangle(cornerRadius: CornerRadius.lg)
                        .fill(accentOption.gradient)
                        .overlay(Image(systemName: displayItem.type.iconName).font(.system(size: 44)).foregroundStyle(.white))
                }
                .frame(width: 130, height: 130)
                .clipShape(RoundedRectangle(cornerRadius: CornerRadius.lg))
                .shadow(color: Color.black.opacity(0.15), radius: 10, y: 5)
            } else {
                RoundedRectangle(cornerRadius: CornerRadius.lg)
                    .fill(accentOption.gradient)
                    .frame(width: 130, height: 130)
                    .overlay(
                        Image(systemName: displayItem.type.iconName)
                            .font(.system(size: 44))
                            .foregroundStyle(.white)
                    )
                    .shadow(color: Color.black.opacity(0.15), radius: 10, y: 5)
            }
            
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(displayItem.type.displayName)
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(accentOption.color)
                
                Text(displayItem.title)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                
                Text(displayItem.artistName)
                    .font(.headline)
                    .foregroundStyle(Theme.textSecondary)
                
                if let genre = displayItem.genre {
                    Text(genre)
                        .font(.caption)
                        .foregroundStyle(Theme.textTertiary)
                }
                
                if let releaseDate = displayItem.releaseDate {
                    Text("Released \(releaseDate)")
                        .font(.caption)
                        .foregroundStyle(Theme.textTertiary)
                }
            }
        }
        .padding(.horizontal)
    }

    @ViewBuilder
    private var primaryActionSection: some View {
        let existingJob = appState.job(forAppleMusicUrl: displayItem.appleMusicUrl)
        VStack(spacing: Spacing.sm) {
        if let existingJob, existingJob.state.isActive {
            MusicCard {
                HStack(spacing: Spacing.md) {
                    StatusBadgeView(state: existingJob.state)
                    Spacer()
                    Button("View in Queue") {
                        appState.selectedTab = .queue
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(accentOption.color)
                }

                if existingJob.progressPercent != nil || existingJob.speedText != nil {
                    DownloadProgressView(job: existingJob)
                } else if let hint = existingJob.progressHint {
                    Text(hint)
                        .font(.caption)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            .padding(.horizontal)
        } else {
            Button {
                appState.submitImport(item: displayItem)
            } label: {
                HStack {
                    Image(systemName: appState.isSubmitting ? "hourglass" : (existingJob?.state == .completed ? "arrow.clockwise.circle.fill" : "arrow.down.circle.fill"))
                    Text(appState.isSubmitting ? "Submitting..." : (existingJob?.state == .completed ? "Download Again" : (displayItem.type == .album ? "Download Album" : (displayItem.type == .playlist ? "Download Playlist" : "Download"))))
                }
            }
            .buttonStyle(MusicButtonStyle(.primary))
            .disabled(appState.isSubmitting)
            .padding(.horizontal)
        }

        if displayItem.type == .song, let previewUrl = displayItem.previewUrl {
            songPreviewButton(previewUrl: previewUrl)
        }
        }
    }

    @ViewBuilder
    private func songPreviewButton(previewUrl: String) -> some View {
        let isCurrent = previewPlayer.isCurrent(id: displayItem.id)
        let isPlaying = previewPlayer.isPlaying(id: displayItem.id)
        let isLoading = previewPlayer.isLoading(id: displayItem.id)

        VStack(spacing: Spacing.sm) {
            Button {
                previewPlayer.togglePlay(
                    id: displayItem.id,
                    title: displayItem.title,
                    artistName: displayItem.artistName,
                    artworkUrl: displayItem.artworkUrl,
                    previewUrlString: previewUrl
                )
            } label: {
                HStack(spacing: Spacing.sm) {
                    if isLoading {
                        ProgressView()
                            .controlSize(.small)
                            .tint(accentOption.color)
                    } else {
                        Image(systemName: isPlaying ? "pause.circle.fill" : "play.circle.fill")
                    }
                    Text(isPlaying ? "Pause Preview" : (isCurrent && previewPlayer.progress > 0 ? "Resume Preview" : "Preview (30s)"))
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(accentOption.color)
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(
                isPlaying
                    ? "Pause preview of \(displayItem.title)"
                    : "Play 30-second preview of \(displayItem.title)"
            )

            if isCurrent {
                PreviewScrubber(progress: previewPlayer.progress) { value in
                    previewPlayer.seek(toProgress: value)
                }
            }
        }
        .padding(.vertical, Spacing.md)
        .padding(.horizontal, Spacing.lg)
        .tintedGlass(
            accentOption.color.opacity(0.12),
            in: RoundedRectangle(cornerRadius: CornerRadius.md, style: .continuous)
        )
        .padding(.horizontal)
    }

    @ViewBuilder
    private var tracksSection: some View {
        if supportsTrackList {
            VStack(alignment: .leading, spacing: Spacing.sm) {
                let countLabel = displayItem.tracks.isEmpty ? (displayItem.trackCount > 0 ? " (\(displayItem.trackCount))" : "") : " (\(displayItem.tracks.count))"
                Text("Tracks\(countLabel)")
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                    .padding(.horizontal)

                if isLoadingTracks && displayItem.tracks.isEmpty {
                    VStack(spacing: Spacing.sm) {
                        ForEach(0..<min(max(displayItem.trackCount, 4), 8), id: \.self) { _ in
                            SkeletonMediaRow()
                                .padding(.horizontal)
                        }
                    }
                    .padding(.vertical, Spacing.sm)
                    .cardSurface(cornerRadius: CornerRadius.md)
                    .padding(.horizontal)
                } else if let tracksError, displayItem.tracks.isEmpty {
                    ErrorBannerView(
                        title: "Couldn't Load Tracks",
                        message: tracksError,
                        retryAction: {
                            Task { await loadTracksIfNeeded(force: true) }
                        }
                    )
                    .padding(.horizontal)
                } else if !displayItem.tracks.isEmpty {
                    LazyVStack(spacing: 0) {
                        ForEach(Array(displayItem.tracks.enumerated()), id: \.offset) { index, track in
                            trackRow(track, at: index)
                            if index < displayItem.tracks.count - 1 {
                                Divider()
                                    .padding(.leading, 56)
                            }
                        }
                    }
                    .cardSurface(cornerRadius: CornerRadius.md)
                    .padding(.horizontal)

                    if isLoadingTracks {
                        HStack(spacing: Spacing.sm) {
                            ProgressView()
                                .controlSize(.small)
                                .tint(accentOption.color)
                            Text("Loading more tracks… (\(displayItem.tracks.count) loaded)")
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                        }
                        .padding(.horizontal)
                        .padding(.top, Spacing.xs)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func trackRow(_ track: TrackItem, at index: Int) -> some View {
        let trackUrl = appState.trackDownloadUrl(for: track, in: displayItem)
        let trackJob = appState.job(forAppleMusicUrl: trackUrl)
        let isSubmittingTrack = appState.submittingTrackIds.contains(track.id)

        HStack(spacing: Spacing.md) {
            Text("\(track.trackNumber)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(Theme.textSecondary)
                .frame(width: 24, alignment: .trailing)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: Spacing.xs) {
                    Text(track.title)
                        .font(.body.weight(.medium))
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(1)

                    if track.isExplicit {
                        Text("E")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(Color.secondary)
                            .clipShape(RoundedRectangle(cornerRadius: 3))
                    }

                    if appState.isTrackInLibrary(
                        artist: track.artistName.isEmpty ? displayItem.artistName : track.artistName,
                        title: track.title
                    ) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(Theme.success)
                            .accessibilityLabel("In Library")
                    }
                }

                HStack(spacing: Spacing.xs) {
                    Text(track.artistName)
                        .lineLimit(1)
                    if track.durationSeconds > 0 {
                        Text("• \(track.formattedDuration)")
                            .monospacedDigit()
                    }
                }
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
            }

            Spacer()

            if let previewUrl = track.previewUrl {
                let previewId = displayItem.type == .playlist
                    ? "\(displayItem.id)-\(index)-\(track.id)"
                    : track.id
                PreviewPlayButton(
                    id: previewId,
                    title: track.title,
                    artistName: track.artistName.isEmpty ? displayItem.artistName : track.artistName,
                    artworkUrl: displayItem.artworkUrl,
                    previewUrl: previewUrl,
                    size: 28
                )
            }

            if isSubmittingTrack {
                ProgressView()
                    .controlSize(.small)
                    .tint(accentOption.color)
                    .accessibilityLabel("Submitting \(track.title)")
            } else if let trackJob, trackJob.state.isActive {
                Button {
                    appState.selectedTab = .queue
                } label: {
                    ProgressView()
                        .controlSize(.small)
                        .tint(accentOption.color)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Downloading \(track.title) — view in queue")
            } else if trackJob?.state == .completed {
                Button {
                    appState.selectedTab = .queue
                } label: {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.title3)
                        .foregroundStyle(Theme.success)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Downloaded \(track.title)")
            } else {
                Button {
                    appState.submitTrackImport(track: track, in: displayItem)
                } label: {
                    Image(systemName: "arrow.down.circle")
                        .font(.title3)
                        .foregroundStyle(accentOption.color)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Download \(track.title)")
            }
        }
        .padding(.horizontal)
        .padding(.vertical, Spacing.sm)
    }

    @ViewBuilder
    private var referenceFooter: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            HStack {
                Text("Apple Music Reference")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.textSecondary)
                Spacer()
                if let url = URL(string: displayItem.appleMusicUrl) {
                    Link("Open in Apple Music", destination: url)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(accentOption.color)
                }
            }
            
            Text(displayItem.appleMusicUrl)
                .font(.caption)
                .foregroundStyle(Theme.textTertiary)
                .lineLimit(1)
                .textSelection(.enabled)
        }
        .padding(.horizontal)
        .padding(.top, Spacing.sm)
    }

    private func loadTracksIfNeeded(force: Bool = false) async {
        guard supportsTrackList else { return }
        guard force || (detailedItem == nil && (displayItem.tracks.isEmpty || displayItem.tracks.count < displayItem.trackCount)) else { return }
        guard !isLoadingTracks else { return }

        isLoadingTracks = true
        tracksError = nil
        let storefront = (try? AppleMusicURL.parse(item.appleMusicUrl))?.storefront ?? "us"

        do {
            let fetched: CatalogItem?
            let updatePartial: @Sendable (CatalogItem) async -> Void = { partial in
                await MainActor.run {
                    self.detailedItem = partial
                }
            }
            if item.type == .album {
                fetched = try await appState.musicClient.fetchAlbumDetails(
                    albumId: item.id,
                    storefront: storefront,
                    onProgress: updatePartial
                )
            } else if item.id.hasPrefix("p.") {
                fetched = try await appState.authService.fetchLibraryPlaylistDetails(
                    playlistId: item.id,
                    fallbackItem: item,
                    onProgress: { partial in
                        self.detailedItem = partial
                    }
                )
            } else {
                fetched = try await appState.musicClient.fetchPlaylistDetails(
                    playlistId: item.id,
                    storefront: storefront,
                    onProgress: updatePartial
                )
            }
            if let fetched {
                detailedItem = fetched
            }
        } catch is CancellationError {
            // Navigation away cancelled pagination cleanly.
        } catch let urlError as URLError where urlError.code == .cancelled {
            // Cancelled URL request when leaving screen.
        } catch {
            tracksError = error.localizedDescription
        }
        isLoadingTracks = false
    }
}

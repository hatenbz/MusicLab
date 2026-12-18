import SwiftUI
import MusicLabCore

public struct ArtistDetailView: View {
    public let artistId: String
    public let artistName: String
    public let artworkUrl: String?
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var previewPlayer: AudioPreviewPlayer
    @Environment(\.accentOption) private var accentOption
    @State private var albums: [CatalogItem] = []
    @State private var resolvedArtworkUrl: String? = nil
    @State private var isLoading: Bool = false
    @State private var errorMessage: String? = nil
    @State private var showDownloadAllWarning: Bool = false
    @State private var isDownloadingAll: Bool = false

    public init(artistId: String, artistName: String, artworkUrl: String? = nil) {
        self.artistId = artistId
        self.artistName = artistName
        self.artworkUrl = artworkUrl
        _resolvedArtworkUrl = State(initialValue: artworkUrl)
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.lg) {
                // Artist header
                VStack(alignment: .leading, spacing: Spacing.md) {
                    HStack(alignment: .top, spacing: Spacing.lg) {
                        artistAvatar
                            .frame(width: 112, height: 112)
                            .clipShape(Circle())
                            .overlay(Circle().strokeBorder(Theme.cardBorder, lineWidth: 0.5))
                            .shadow(color: Color.black.opacity(0.15), radius: 10, y: 5)

                        VStack(alignment: .leading, spacing: Spacing.xs) {
                            Text("Artist")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(accentOption.color)

                            Text(artistName)
                                .font(.title2.weight(.bold))
                                .foregroundStyle(Theme.textPrimary)
                                .lineLimit(2)
                            
                            if !albums.isEmpty {
                                Text("\(albums.count) albums available")
                                    .font(.caption)
                                    .foregroundStyle(Theme.textSecondary)
                            }
                        }

                        Spacer()
                    }

                    // Download All Button
                    if !albums.isEmpty {
                        Button {
                            showDownloadAllWarning = true
                        } label: {
                            HStack(spacing: Spacing.xs) {
                                Image(systemName: "arrow.down.circle.fill")
                                Text("Download All (\(albums.count) Albums)")
                            }
                        }
                        .buttonStyle(MusicButtonStyle(.primary))
                        .disabled(isLoading || isDownloadingAll)
                    }
                }
                .padding(.horizontal)

                // Albums section
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    Text("Albums")
                        .font(.headline)
                        .foregroundStyle(Theme.textPrimary)
                        .padding(.horizontal)

                    if isLoading {
                        LoadingStateView(message: "Loading albums from Apple Music...")
                    } else if let errorMessage = errorMessage {
                        ErrorBannerView(title: "Error", message: errorMessage)
                    } else if albums.isEmpty {
                        EmptyStateView(
                            iconName: "music.note.list",
                            title: "No Albums Found",
                            message: "This artist has no albums in the Apple Music catalog."
                        )
                    } else {
                        VStack(spacing: 0) {
                            ForEach(albums) { album in
                                HStack(spacing: Spacing.md) {
                                    NavigationLink(destination: ItemDetailView(item: album)) {
                                        HStack(spacing: Spacing.md) {
                                            if let artworkUrl = album.artworkUrl, let url = URL(string: artworkUrl) {
                                                AsyncImage(url: url) { image in
                                                    image.resizable().scaledToFill()
                                                } placeholder: {
                                                    RoundedRectangle(cornerRadius: CornerRadius.sm)
                                                        .fill(accentOption.gradient)
                                                        .frame(width: 50, height: 50)
                                                }
                                                .frame(width: 50, height: 50)
                                                .clipShape(RoundedRectangle(cornerRadius: CornerRadius.sm))
                                            } else {
                                                RoundedRectangle(cornerRadius: CornerRadius.sm)
                                                    .fill(accentOption.gradient)
                                                    .frame(width: 50, height: 50)
                                            }

                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(album.title)
                                                    .font(.body.weight(.medium))
                                                    .foregroundStyle(Theme.textPrimary)
                                                    .lineLimit(1)

                                                HStack(spacing: Spacing.xs) {
                                                    Text("\(album.trackCount) tracks\(album.releaseDate.map { " • \($0.prefix(4))" } ?? "")")
                                                        .font(.caption)
                                                        .foregroundStyle(Theme.textSecondary)

                                                    if appState.isItemInLibrary(album) {
                                                        InLibraryBadge()
                                                    }
                                                }
                                            }

                                            Spacer()
                                        }
                                    }
                                    .buttonStyle(.plain)

                                    // Quick Download Button per Album
                                    let existingJob = appState.job(forAppleMusicUrl: album.appleMusicUrl)
                                    if let existingJob, existingJob.state.isActive {
                                        Button {
                                            appState.selectedTab = .queue
                                        } label: {
                                            ProgressView()
                                                .controlSize(.small)
                                                .tint(accentOption.color)
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityLabel("Downloading \(album.title) — view in queue")
                                        .padding(.trailing, Spacing.xs)
                                    } else if existingJob?.state == .completed {
                                        Button {
                                            appState.selectedTab = .queue
                                        } label: {
                                            Image(systemName: "checkmark.circle.fill")
                                                .font(.title3)
                                                .foregroundStyle(Theme.success)
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityLabel("Downloaded \(album.title)")
                                        .padding(.trailing, Spacing.xs)
                                    } else {
                                        Button {
                                            appState.submitImport(item: album)
                                        } label: {
                                            Image(systemName: "arrow.down.circle")
                                                .font(.title3)
                                                .foregroundStyle(accentOption.color)
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(appState.isSubmitting)
                                        .accessibilityLabel("Download \(album.title)")
                                        .padding(.trailing, Spacing.xs)
                                    }

                                    NavigationLink(destination: ItemDetailView(item: album)) {
                                        Image(systemName: "chevron.right")
                                            .font(.caption)
                                            .foregroundStyle(Theme.textTertiary)
                                    }
                                    .buttonStyle(.plain)
                                }
                                .padding(.horizontal, Spacing.sm)
                                .padding(.vertical, Spacing.xs)

                                if album.id != albums.last?.id {
                                    Divider()
                                        .padding(.leading, 64)
                                }
                            }
                        }
                        .cardSurface(cornerRadius: CornerRadius.md)
                        .padding(.horizontal)
                    }
                }
            }
            .padding(.vertical)
        }
        .background(Theme.background)
        .navigationTitle(artistName)
        .navigationBarTitleDisplayMode(.inline)
        .alert("Download All Albums?", isPresented: $showDownloadAllWarning) {
            Button("Download All (\(albums.count) Albums)", role: .none) {
                downloadAllAlbums()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This queues \(albums.count) albums by \(artistName). Depending on how much that is, it might take a while to download and convert.")
        }
        .onAppear {
            // Returning to the artist page is browsing away from any preview.
            previewPlayer.stop()
        }
        .task {
            await loadArtistAlbums()
        }
    }

    private func downloadAllAlbums() {
        guard !albums.isEmpty else { return }
        isDownloadingAll = true
        appState.submitBatchImports(items: albums)
        appState.selectedTab = .queue
        if appState.artistPromptItem != nil {
            appState.artistPromptItem = nil
        }
        isDownloadingAll = false
    }

    @ViewBuilder
    private var artistAvatar: some View {
        let placeholder = Circle()
            .fill(accentOption.gradient)
            .overlay(
                Image(systemName: "person.crop.circle")
                    .font(.system(size: 44))
                    .foregroundStyle(.white)
            )

        if let urlString = resolvedArtworkUrl, let url = URL(string: urlString) {
            AsyncImage(url: url) { image in
                image.resizable().scaledToFill()
            } placeholder: {
                placeholder
            }
        } else {
            placeholder
        }
    }

    private func loadArtistAlbums() async {
        isLoading = true
        errorMessage = nil
        async let albumsTask = appState.musicClient.fetchArtistAlbums(artistId: artistId)
        async let artistTask: [CatalogItem]? = resolvedArtworkUrl == nil
            ? (try? await appState.musicClient.fetchArtists(ids: [artistId]))
            : nil

        if let artists = await artistTask, let fetchedArt = artists.first?.artworkUrl {
            await MainActor.run {
                resolvedArtworkUrl = fetchedArt
            }
        }

        do {
            let results = try await albumsTask
            await MainActor.run {
                albums = results
                isLoading = false
            }
        } catch {
            await MainActor.run {
                errorMessage = error.localizedDescription
                isLoading = false
            }
        }
    }
}
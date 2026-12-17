import SwiftUI
import MusicLabCore

private enum SearchDestination: Hashable {
    case item(CatalogItem)
    case artist(id: String, name: String, artworkUrl: String?)
}

public struct SearchView: View {
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var previewPlayer: AudioPreviewPlayer
    @Environment(\.accentOption) private var accentOption
    /// Set while applying a deep-linked term so the field's own `onChange`
    /// doesn't schedule a duplicate (debounced) search.
    @State private var suppressQuerySearch = false
    @State private var path: [SearchDestination] = []

    public init() {}

    private func updatePreviewVisibility(for path: [SearchDestination]) {
        let pageId: String?
        switch path.last {
        case .item(let item):
            pageId = "\(item.type.rawValue):\(item.id)"
        case .artist(let id, _, _):
            pageId = "artist:\(id)"
        case nil:
            pageId = nil
        }
        previewPlayer.updateVisibleDetailPage(pageId)
    }

    private var displayedResults: [CatalogItem] {
        var results = appState.searchResults
        if let filter = appState.selectedCatalogFilter {
            results = results.filter { $0.type == filter }
        }
        return results
    }

    private var trimmedQuery: String {
        appState.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A pasted link (Apple Music share URL or any http(s) URL) is routed to
    /// import; anything else is treated as a catalog search query.
    private var isLink: Bool {
        let q = trimmedQuery.lowercased()
        return q.contains("music.apple.com") || q.hasPrefix("http://") || q.hasPrefix("https://")
    }

    private var canDownload: Bool {
        !appState.isSubmitting && isLink
    }

    private func handleSubmit() {
        guard !trimmedQuery.isEmpty else { return }
        if isLink {
            appState.submitUrlImport(url: trimmedQuery)
            appState.searchQuery = ""
        } else {
            appState.performSearch(query: trimmedQuery, filter: appState.selectedCatalogFilter)
        }
    }

    /// Applies a deep-linked search to the visible field and runs the existing
    /// catalog search exactly once. The request is cleared afterwards so
    /// re-appearing (tab switches, onboarding transition) can't replay it.
    private func consumePendingSearchIfNeeded() {
        guard let request = appState.pendingSearchRequest else { return }
        appState.pendingSearchRequest = nil
        appState.selectedTab = .search

        if appState.searchQuery != request.term {
            // Only suppress when the assignment will actually fire
            // `onChange(of: appState.searchQuery)`; otherwise the flag would leak.
            suppressQuerySearch = true
            appState.searchQuery = request.term
        }
        appState.performSearch(query: request.term, filter: appState.selectedCatalogFilter)
    }

    public var body: some View {
        NavigationStack(path: $path) {
            VStack(spacing: 0) {
                searchBar
                filterPicker
                contentArea
            }
            .navigationDestination(for: SearchDestination.self) { destination in
                switch destination {
                case .item(let item):
                    ItemDetailView(item: item)
                case .artist(let id, let name, let artworkUrl):
                    ArtistDetailView(artistId: id, artistName: name, artworkUrl: artworkUrl)
                }
            }
            .onChange(of: path) { _, newPath in
                updatePreviewVisibility(for: newPath)
            }
            .onChange(of: appState.searchQuery) { _, newValue in
                if suppressQuerySearch {
                    suppressQuerySearch = false
                    return
                }
                // Live search: debounced per keystroke; clearing the field
                // clears results immediately (startSearch's empty branch).
                // Pasted links are not searched — they wait for Download.
                guard !isLink else { return }
                appState.performSearchDebounced(query: newValue, filter: appState.selectedCatalogFilter)
            }
            .onChange(of: appState.pendingSearchRequest?.id) { _, _ in
                consumePendingSearchIfNeeded()
            }
            .onAppear {
                consumePendingSearchIfNeeded()
                updatePreviewVisibility(for: path)
            }
            .navigationTitle("Download")
            .toolbar {
                if let user = appState.currentUser {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            appState.selectedTab = .settings
                        } label: {
                            UserAvatarView(
                                displayName: user.displayName,
                                imageData: appState.userAvatarData,
                                size: 30
                            )
                        }
                        .accessibilityLabel("Signed in as \(user.displayName) — open Settings")
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var searchBar: some View {
        HStack(spacing: Spacing.sm) {
            Image(systemName: isLink ? "link" : "magnifyingglass")
                .font(.subheadline)
                .foregroundStyle(isLink ? accentOption.color : Theme.textTertiary)

            TextField("Search or paste an Apple Music link", text: $appState.searchQuery)
                .textInputAutocapitalization(.never)
                .disableAutocorrection(true)
                .font(.subheadline)
                .submitLabel(isLink ? .go : .search)
                .onSubmit(handleSubmit)

            if appState.isSubmitting {
                ProgressView()
                    .controlSize(.small)
            } else if isLink {
                Button(action: handleSubmit) {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.down.circle.fill")
                        Text("Download")
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, Spacing.md)
                    .padding(.vertical, 7)
                    .background(canDownload ? accentOption.color : Theme.textTertiary.opacity(0.45), in: Capsule())
                }
                .disabled(!canDownload)
            } else if !trimmedQuery.isEmpty {
                Button {
                    appState.searchQuery = ""
                    appState.performSearch(query: "", filter: appState.selectedCatalogFilter)
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Theme.textTertiary)
                }
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, Spacing.md)
        .padding(.vertical, Spacing.sm)
        .glassEffect(in: RoundedRectangle(cornerRadius: CornerRadius.pill, style: .continuous))
        .padding(.horizontal)
        .padding(.top, Spacing.sm)
        .padding(.bottom, Spacing.sm)
        .background(Theme.background)
    }

    @ViewBuilder
    private var filterPicker: some View {
        Picker("Filter", selection: $appState.selectedCatalogFilter) {
            Text("All").tag(CatalogType?.none)
            ForEach(CatalogType.allCases) { type in
                Text(type.displayName).tag(CatalogType?.some(type))
            }
        }
        .pickerStyle(.segmented)
        .padding(.horizontal)
        .padding(.bottom, Spacing.sm)
        .background(Theme.background)
        .onChange(of: appState.selectedCatalogFilter) { _, newValue in
            guard !isLink else { return }
            appState.performSearch(query: appState.searchQuery, filter: newValue)
        }
    }

    @ViewBuilder
    private var contentArea: some View {
        if appState.isSearching && displayedResults.isEmpty {
            List {
                ForEach(0..<6, id: \.self) { _ in
                    SkeletonMediaRow()
                }
            }
            .listStyle(.insetGrouped)
            .scrollDisabled(true)
        } else if let errorMsg = appState.searchErrorMessage, displayedResults.isEmpty {
            EmptyStateView(
                iconName: "exclamationmark.triangle",
                title: "Search Unavailable",
                message: errorMsg,
                actionTitle: "Retry",
                action: {
                    appState.performSearch(query: appState.searchQuery, filter: appState.selectedCatalogFilter)
                }
            )
        } else if trimmedQuery.isEmpty {
            ScrollView {
                EmptyStateView(
                    iconName: "magnifyingglass",
                    title: "Search or Paste a Link",
                    message: "Search songs, albums, and playlists, or paste an Apple Music link. Imports land on your server."
                )
                .padding(.top, Spacing.xxl)
            }
        } else if isLink {
            ScrollView {
                VStack(spacing: Spacing.md) {
                    if !appState.isServerOnline {
                        BackendUnavailableCard(
                            serverUrl: appState.serverConfig.backendUrl.isEmpty ? "your server" : appState.serverConfig.backendUrl,
                            onSettingsTapped: { appState.selectedTab = .settings }
                        )
                        .padding(.horizontal)
                        .padding(.top, Spacing.md)
                    }

                    EmptyStateView(
                        iconName: "arrow.down.circle",
                        title: "Ready to Download",
                        message: "Tap Download to import this link to your server.",
                        actionTitle: appState.isSubmitting ? "Submitting..." : "Download Link",
                        action: canDownload ? { handleSubmit() } : nil
                    )
                }
            }
        } else if displayedResults.isEmpty {
            EmptyStateView(
                iconName: "music.note.slash",
                title: "No Results",
                message: "Nothing matched '\(appState.searchQuery)'. Check the spelling or try another word."
            )
        } else {
            List {
                if appState.isSearching {
                    HStack(spacing: Spacing.sm) {
                        ProgressView()
                            .controlSize(.small)
                            .tint(accentOption.color)
                        Text("Updating results…")
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }

                if let errorMsg = appState.searchErrorMessage {
                    Section {
                        ErrorBannerView(title: "Notice", message: errorMsg)
                    }
                }
                
                ForEach(displayedResults) { item in
                    if item.type == .artist {
                        NavigationLink(value: SearchDestination.artist(id: item.id, name: item.title, artworkUrl: item.artworkUrl)) {
                            SearchResultRow(item: item)
                        }
                    } else {
                        NavigationLink(value: SearchDestination.item(item)) {
                            SearchResultRow(item: item)
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
        }
    }
}

private struct SearchResultRow: View {
    let item: CatalogItem
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption
    
    var body: some View {
        HStack(spacing: Spacing.md) {
            artworkThumbnail
            
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(1)
                
                if item.type == .artist {
                    if let genre = item.genre, !genre.isEmpty {
                        Text(genre)
                            .font(.subheadline)
                            .foregroundStyle(Theme.textSecondary)
                            .lineLimit(1)
                    }
                } else {
                    Text(item.artistName)
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                        .lineLimit(1)
                }
                
                HStack(spacing: Spacing.xs) {
                    Text(item.type.displayName)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(accentOption.color)
                    
                    if item.type != .artist, let date = item.releaseDate {
                        Text("• \(date)")
                            .font(.caption2)
                            .foregroundStyle(Theme.textTertiary)
                    }
                }
            }
            
            Spacer()
            
            if item.type != .artist {
                HStack(spacing: Spacing.sm) {
                    if item.type == .song, let previewUrl = item.previewUrl {
                        PreviewPlayButton(
                            id: item.id,
                            title: item.title,
                            artistName: item.artistName,
                            artworkUrl: item.artworkUrl,
                            previewUrl: previewUrl,
                            size: 30
                        )
                    }

                    let existingJob = appState.job(forAppleMusicUrl: item.appleMusicUrl)
                    if let existingJob, existingJob.state.isActive {
                        Button {
                            appState.selectedTab = .queue
                        } label: {
                            ProgressView()
                                .controlSize(.small)
                                .tint(accentOption.color)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Downloading \(item.title) — view in queue")
                    } else if let existingJob, existingJob.state == .completed {
                        Button {
                            appState.selectedTab = .queue
                        } label: {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.title2)
                                .foregroundStyle(Theme.success)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Downloaded \(item.title) — view in queue")
                    } else {
                        Button {
                            appState.submitImport(item: item)
                        } label: {
                            Image(systemName: "arrow.down.circle")
                                .font(.title2)
                                .foregroundStyle(accentOption.color)
                        }
                        .buttonStyle(.borderless)
                        .disabled(appState.isSubmitting)
                        .accessibilityLabel("Download \(item.title)")
                    }
                }
            }
        }
        .padding(.vertical, Spacing.xs)
    }

    @ViewBuilder
    private var artworkThumbnail: some View {
        let placeholder = Group {
            if item.type == .artist {
                Circle()
                    .fill(accentOption.gradient)
                    .overlay(Image(systemName: item.type.iconName).foregroundStyle(.white))
            } else {
                RoundedRectangle(cornerRadius: CornerRadius.sm)
                    .fill(accentOption.gradient)
                    .overlay(Image(systemName: item.type.iconName).foregroundStyle(.white))
            }
        }

        if let artworkUrl = item.artworkUrl, let url = URL(string: artworkUrl) {
            AsyncImage(url: url) { image in
                image.resizable().scaledToFill()
            } placeholder: {
                placeholder
            }
            .frame(width: 50, height: 50)
            .clipShape(item.type == .artist ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: CornerRadius.sm)))
        } else {
            placeholder
                .frame(width: 50, height: 50)
        }
    }
}

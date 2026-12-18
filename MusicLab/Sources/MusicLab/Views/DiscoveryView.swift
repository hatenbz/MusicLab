import SwiftUI
import MusicLabCore

private enum DiscoveryMode: String, CaseIterable, Identifiable {
    case forYou = "For You"
    case releases = "Releases"
    case stats = "Stats"

    var id: String { rawValue }
}

public struct DiscoveryView: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption
    @State private var isShowingSettings = false
    @State private var selectedMode: DiscoveryMode = .forYou
    @State private var isSelecting = false
    @State private var selectedIds: Set<String> = []

    public init() {}

    private var allSelected: Bool {
        let ids = appState.discoveryRecommendations.map(\.id)
        return !ids.isEmpty && selectedIds.count >= ids.count
    }

    public var body: some View {
        NavigationStack {
            content
                .navigationTitle("Discover")
                .toolbar {
                    if isSelecting && selectedMode == .forYou {
                        ToolbarItem(placement: .topBarLeading) {
                            Button(allSelected ? "Deselect All" : "Select All") {
                                if allSelected {
                                    selectedIds.removeAll()
                                } else {
                                    selectedIds = Set(appState.discoveryRecommendations.map(\.id))
                                }
                            }
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Done") {
                                isSelecting = false
                                selectedIds.removeAll()
                            }
                            .fontWeight(.semibold)
                        }
                    } else {
                        if selectedMode == .forYou && !appState.discoveryRecommendations.isEmpty {
                            ToolbarItem(placement: .topBarTrailing) {
                                Button("Select") {
                                    selectedIds.removeAll()
                                    isSelecting = true
                                }
                            }
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Button {
                                isShowingSettings = true
                            } label: {
                                Image(systemName: "slider.horizontal.3")
                            }
                            .accessibilityLabel("Discovery settings")
                        }
                    }
                }
                .safeAreaInset(edge: .bottom) {
                    if isSelecting && selectedMode == .forYou {
                        bulkDownloadBar
                    }
                }
                .navigationDestination(for: CatalogItem.self) { item in
                    ItemDetailView(item: item)
                }
                .sheet(isPresented: $isShowingSettings, onDismiss: {
                    Task { await loadIfNeeded() }
                }) {
                    DiscoverySettingsView()
                        .environmentObject(appState)
                        .environment(\.accentOption, accentOption)
                        .tint(accentOption.color)
                }
                .task {
                    await loadIfNeeded()
                }
                .onChange(of: selectedMode) { _, newMode in
                    if newMode != .forYou && isSelecting {
                        isSelecting = false
                        selectedIds.removeAll()
                    }
                }
                .onChange(of: appState.selectedTab) { _, tab in
                    guard tab == .discover else { return }
                    Task { await loadIfNeeded() }
                }
                .onChange(of: appState.discoverySettings?.configured) { _, _ in
                    Task { await loadRecommendationsIfNeeded() }
                }
                .onChange(of: appState.discoverySettings?.syncEnabled) { _, _ in
                    Task { await loadRecommendationsIfNeeded() }
                }
        }
    }

    private var bulkDownloadBar: some View {
        let count = selectedIds.count
        return HStack {
            Button {
                let items = appState.discoveryRecommendations
                    .filter { selectedIds.contains($0.id) }
                    .map(\.item)
                isSelecting = false
                selectedIds.removeAll()
                appState.submitBatchImports(items: items)
            } label: {
                HStack(spacing: Spacing.sm) {
                    Image(systemName: "arrow.down.circle.fill")
                    Text(count == 0 ? "Select Tracks to Download" : "Download \(count) \(count == 1 ? "Track" : "Tracks")")
                        .fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .foregroundStyle(.white)
                .background(
                    count == 0 ? Color.secondary.opacity(0.4) : accentOption.color,
                    in: RoundedRectangle(cornerRadius: CornerRadius.md)
                )
            }
            .disabled(count == 0 || appState.isSubmitting)
        }
        .padding(.horizontal, Spacing.md)
        .padding(.vertical, Spacing.sm)
        .background(.ultraThinMaterial)
    }

    private func loadIfNeeded() async {
        await appState.loadDiscoverySettings()
        await loadRecommendationsIfNeeded()
    }

    private func loadRecommendationsIfNeeded() async {
        guard let settings = appState.discoverySettings,
              settings.configured,
              settings.syncEnabled else { return }
        guard appState.discoveryRecommendations.isEmpty,
              !appState.isLoadingDiscoveryRecommendations else { return }
        await appState.refreshDiscoveryRecommendations()
    }

    @ViewBuilder
    private var content: some View {
        if let settings = appState.discoverySettings {
            if !settings.configured {
                setupState(
                    title: "Set Up Discovery",
                    message: "Connect Navidrome and ListenBrainz so MusicLab can build private recommendations from your listening history."
                )
            } else if !settings.syncEnabled {
                setupState(
                    title: "Discovery Sync Is Off",
                    message: "Turn on listening history sync in Discovery Settings to get recommendations from your library."
                )
            } else {
                VStack(spacing: 0) {
                    Picker("Discover Section", selection: $selectedMode) {
                        ForEach(DiscoveryMode.allCases) { mode in
                            Text(mode.rawValue).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, Spacing.md)
                    .padding(.vertical, Spacing.xs)

                    switch selectedMode {
                    case .forYou:
                        recommendationsContent
                    case .releases:
                        DiscoveryReleasesSection()
                    case .stats:
                        DiscoveryStatsSection()
                    }
                }
            }
        } else if appState.isLoadingDiscoverySettings || appState.discoverySettingsErrorMessage == nil {
            LoadingStateView(message: "Loading discovery…")
        } else {
            EmptyStateView(
                iconName: "exclamationmark.triangle",
                title: "Discovery Unavailable",
                message: appState.discoverySettingsErrorMessage ?? "Couldn't load discovery settings.",
                actionTitle: "Retry",
                action: { Task { await loadIfNeeded() } }
            )
        }
    }

    @ViewBuilder
    private func setupState(title: String, message: String) -> some View {
        ScrollView {
            EmptyStateView(
                iconName: "sparkles",
                title: title,
                message: message,
                actionTitle: "Discovery Settings",
                action: { isShowingSettings = true }
            )
            .padding(.top, Spacing.xl)
        }
        .refreshable {
            await Task { await appState.loadDiscoverySettings() }.value
        }
    }

    @ViewBuilder
    private var recommendationsContent: some View {
        if appState.isLoadingDiscoveryRecommendations && appState.discoveryRecommendations.isEmpty {
            List {
                ForEach(0..<6, id: \.self) { _ in
                    SkeletonMediaRow()
                }
            }
            .listStyle(.insetGrouped)
            .scrollDisabled(true)
        } else if appState.discoveryRecommendations.isEmpty {
            ScrollView {
                if let message = appState.discoveryErrorMessage {
                    EmptyStateView(
                        iconName: "exclamationmark.triangle",
                        title: "Couldn't Load Recommendations",
                        message: message,
                        actionTitle: "Retry",
                        action: { Task { await appState.refreshDiscoveryRecommendations() } }
                    )
                    .padding(.top, Spacing.xl)
                } else {
                    EmptyStateView(
                        iconName: "sparkles",
                        title: "No Recommendations Yet",
                        message: "Sync your listening history, then pull to refresh. Recommendations appear once there are enough recent listens.",
                        actionTitle: appState.isSyncingDiscovery ? "Syncing…" : "Sync Now",
                        action: appState.isSyncingDiscovery ? nil : {
                            Task { await appState.syncDiscoveryAndReload() }
                        }
                    )
                    .padding(.top, Spacing.xl)
                }
            }
            .refreshable {
                await Task { await appState.syncDiscoveryAndReload() }.value
            }
        } else {
            List {
                if appState.discoveryIsStale {
                    Section {
                        Label(
                            "Showing saved recommendations — refresh failed.",
                            systemImage: "clock.arrow.circlepath"
                        )
                        .font(.caption)
                        .foregroundStyle(Theme.warning)
                    }
                }

                if let message = appState.discoveryErrorMessage {
                    Section {
                        ErrorBannerView(
                            title: "Refresh Failed",
                            message: message,
                            retryAction: {
                                Task { await appState.refreshDiscoveryRecommendations(forceRefresh: true) }
                            }
                        )
                    }
                }

                Section {
                    ForEach(appState.discoveryRecommendations) { entry in
                        if isSelecting {
                            Button {
                                toggleSelection(entry.id)
                            } label: {
                                DiscoveryRecommendationRow(
                                    entry: entry,
                                    isSelecting: true,
                                    isSelected: selectedIds.contains(entry.id)
                                )
                            }
                            .buttonStyle(.plain)
                        } else {
                            NavigationLink(value: entry.item) {
                                DiscoveryRecommendationRow(
                                    entry: entry,
                                    isSelecting: false,
                                    isSelected: false
                                )
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                                Button(role: .destructive) {
                                    Task { await appState.dismissDiscoveryRecommendation(entry) }
                                } label: {
                                    Label("Not Interested", systemImage: "hand.thumbsdown")
                                }
                            }
                        }
                    }
                } header: {
                    Text("Made for You")
                } footer: {
                    Text(footerText)
                }
            }
            .listStyle(.insetGrouped)
            .refreshable {
                await Task { await appState.syncDiscoveryAndReload() }.value
            }
        }
    }

    private func toggleSelection(_ id: String) {
        if selectedIds.contains(id) {
            selectedIds.remove(id)
        } else {
            selectedIds.insert(id)
        }
    }

    private var footerText: String {
        var parts: [String] = []
        if let generatedAt = appState.discoveryGeneratedAt {
            parts.append("Updated \(generatedAt.formatted(date: .abbreviated, time: .shortened))")
        }
        parts.append("Swipe left on a track to hide it · Previews are never scrobbled.")
        return parts.joined(separator: " · ")
    }
}

private struct DiscoveryRecommendationRow: View {
    let entry: DiscoveryRecommendationItem
    let isSelecting: Bool
    let isSelected: Bool
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption

    private var item: CatalogItem { entry.item }

    var body: some View {
        HStack(spacing: Spacing.md) {
            if isSelecting {
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(isSelected ? accentOption.color : Theme.textTertiary)
            }

            artworkThumbnail

            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(1)

                Text(item.artistName)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(1)

                if let seedTitle = entry.seedTitle, !seedTitle.isEmpty {
                    Text("Similar to \(seedTitle)")
                        .font(.caption)
                        .foregroundStyle(Theme.textTertiary)
                        .lineLimit(1)
                } else if let album = item.albumName, !album.isEmpty {
                    Text(album)
                        .font(.caption)
                        .foregroundStyle(Theme.textTertiary)
                        .lineLimit(1)
                }
            }

            Spacer()

            if !isSelecting {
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
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var artworkThumbnail: some View {
        let placeholder = RoundedRectangle(cornerRadius: CornerRadius.sm)
            .fill(accentOption.gradient)
            .overlay(
                Image(systemName: item.type.iconName)
                    .foregroundStyle(.white)
            )

        if let artworkUrl = item.artworkUrl, let url = URL(string: artworkUrl) {
            AsyncImage(url: url) { image in
                image.resizable().scaledToFill()
            } placeholder: {
                placeholder
            }
            .frame(width: 48, height: 48)
            .clipShape(RoundedRectangle(cornerRadius: CornerRadius.sm))
        } else {
            placeholder
                .frame(width: 48, height: 48)
        }
    }
}

import SwiftUI
import MusicLabCore

// MARK: - New Release Radar

struct DiscoveryReleasesSection: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption

    var body: some View {
        Group {
            if appState.isLoadingDiscoveryReleases && appState.discoveryReleases.isEmpty {
                List {
                    ForEach(0..<6, id: \.self) { _ in
                        SkeletonMediaRow()
                    }
                }
                .listStyle(.insetGrouped)
                .scrollDisabled(true)
            } else if appState.discoveryReleases.isEmpty {
                ScrollView {
                    if let message = appState.discoveryReleasesErrorMessage {
                        EmptyStateView(
                            iconName: "exclamationmark.triangle",
                            title: "Couldn't Load Releases",
                            message: message,
                            actionTitle: "Retry",
                            action: { Task { await appState.loadDiscoveryReleases(forceRefresh: true) } }
                        )
                        .padding(.top, Spacing.xl)
                    } else {
                        EmptyStateView(
                            iconName: "calendar.badge.clock",
                            title: "No Recent Releases",
                            message: "No new albums or singles from your top artists in the last 90 days. Pull to refresh anytime.",
                            actionTitle: "Refresh",
                            action: { Task { await appState.loadDiscoveryReleases(forceRefresh: true) } }
                        )
                        .padding(.top, Spacing.xl)
                    }
                }
                .refreshable {
                    await Task { await appState.loadDiscoveryReleases(forceRefresh: true) }.value
                }
            } else {
                List {
                    if appState.discoveryReleasesIsStale {
                        Section {
                            Label(
                                "Showing saved releases — refresh failed.",
                                systemImage: "clock.arrow.circlepath"
                            )
                            .font(.caption)
                            .foregroundStyle(Theme.warning)
                        }
                    }

                    Section {
                        ForEach(appState.discoveryReleases) { release in
                            NavigationLink(value: release.item) {
                                DiscoveryReleaseRow(release: release)
                            }
                        }
                    } header: {
                        Text("New Release Radar")
                    } footer: {
                        Text(footerText)
                    }
                }
                .listStyle(.insetGrouped)
                .refreshable {
                    await Task { await appState.loadDiscoveryReleases(forceRefresh: true) }.value
                }
            }
        }
        .task {
            if appState.discoveryReleases.isEmpty && !appState.isLoadingDiscoveryReleases {
                await appState.loadDiscoveryReleases()
            }
        }
    }

    private var footerText: String {
        var parts: [String] = []
        if let generatedAt = appState.discoveryReleasesGeneratedAt {
            parts.append("Updated \(generatedAt.formatted(date: .abbreviated, time: .shortened))")
        }
        parts.append("Albums & singles from your top artists in the last 90 days.")
        return parts.joined(separator: " · ")
    }
}

private struct DiscoveryReleaseRow: View {
    let release: DiscoveryReleaseItem
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption

    private var item: CatalogItem { release.item }

    var body: some View {
        HStack(spacing: Spacing.md) {
            artworkThumbnail

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(item.title)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(1)

                    if appState.isItemInLibrary(item) {
                        InLibraryBadge()
                    }
                }

                Text(item.artistName)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(1)

                HStack(spacing: 6) {
                    Text(release.isSingle ? "Single" : "Album")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(accentOption.color)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(accentOption.color.opacity(0.12), in: Capsule())

                    Text(formattedDate(release.releaseDate))
                        .font(.caption)
                        .foregroundStyle(Theme.textTertiary)
                        .lineLimit(1)
                }
            }

            Spacer()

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
            } else if let existingJob, existingJob.state == .completed {
                Button {
                    appState.selectedTab = .queue
                } label: {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.title2)
                        .foregroundStyle(Theme.success)
                }
                .buttonStyle(.borderless)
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
        .padding(.vertical, Spacing.xs)
    }

    private func formattedDate(_ raw: String) -> String {
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.dateFormat = "yyyy-MM-dd"
        if let date = parser.date(from: raw) {
            return date.formatted(date: .abbreviated, time: .omitted)
        }
        return raw
    }

    @ViewBuilder
    private var artworkThumbnail: some View {
        let placeholder = RoundedRectangle(cornerRadius: CornerRadius.sm)
            .fill(accentOption.gradient)
            .overlay(
                Image(systemName: "square.stack")
                    .foregroundStyle(.white)
            )

        if let artworkUrl = item.artworkUrl, let url = URL(string: artworkUrl) {
            AsyncImage(url: url) { image in
                image.resizable().scaledToFill()
            } placeholder: {
                placeholder
            }
            .frame(width: 52, height: 52)
            .clipShape(RoundedRectangle(cornerRadius: CornerRadius.sm))
        } else {
            placeholder
                .frame(width: 52, height: 52)
        }
    }
}

// MARK: - Listening Stats

struct DiscoveryStatsSection: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption

    var body: some View {
        List {
            Section {
                Picker("Range", selection: Binding(
                    get: { appState.discoveryStatsRange },
                    set: { newRange in
                        Task { await appState.loadDiscoveryStats(range: newRange) }
                    }
                )) {
                    ForEach(DiscoveryStatsRange.allCases) { range in
                        Text(range.label).tag(range)
                    }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
            }

            if appState.isLoadingDiscoveryStats && appState.discoveryStats == nil {
                Section {
                    HStack {
                        Spacer()
                        ProgressView("Loading stats…")
                            .padding(.vertical, Spacing.lg)
                        Spacer()
                    }
                }
            } else if let error = appState.discoveryStatsErrorMessage, appState.discoveryStats == nil {
                Section {
                    ErrorBannerView(
                        title: "Couldn't Load Stats",
                        message: error,
                        retryAction: { Task { await appState.loadDiscoveryStats() } }
                    )
                }
            } else if let stats = appState.discoveryStats {
                if stats.totalListens == 0 {
                    Section {
                        EmptyStateView(
                            iconName: "chart.bar",
                            title: "No Listening Stats Yet",
                            message: "No synced listens in this time range. Sync your Navidrome history or pick a wider range."
                        )
                    }
                } else {
                    if stats.currentStreak > 0 || stats.longestStreak > 0 {
                        streakSection(stats)
                    }
                    summarySection(stats)
                    if !stats.dailyActivity.isEmpty {
                        activitySection(stats.dailyActivity)
                    }
                    if !stats.topArtists.isEmpty {
                        topArtistsSection(stats.topArtists)
                    }
                    if !stats.topTracks.isEmpty {
                        topTracksSection(stats.topTracks)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .refreshable {
            await Task { await appState.loadDiscoveryStats() }.value
        }
        .task {
            if appState.discoveryStats == nil && !appState.isLoadingDiscoveryStats {
                await appState.loadDiscoveryStats()
            }
        }
    }

    private func streakSection(_ stats: DiscoveryStatsResponse) -> some View {
        let isActive = stats.currentStreak > 0
        let flameColor: Color = isActive ? .orange : Theme.textTertiary
        return Section("Listening Streak") {
            HStack(spacing: Spacing.md) {
                ZStack {
                    Circle()
                        .fill(flameColor.opacity(0.15))
                        .frame(width: 54, height: 54)
                    Image(systemName: "flame.fill")
                        .font(.title2)
                        .foregroundStyle(flameColor)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(stats.currentStreak) \(stats.currentStreak == 1 ? "day" : "days")")
                        .font(.title2.weight(.bold).monospacedDigit())
                        .foregroundStyle(Theme.textPrimary)
                    Text(isActive ? "Current listening streak" : "Play something today to start a streak")
                        .font(.caption)
                        .foregroundStyle(Theme.textSecondary)
                }
                Spacer()
            }
            .padding(.vertical, Spacing.xs)

            HStack(spacing: Spacing.sm) {
                statTile(title: "Longest", value: "\(stats.longestStreak)d", icon: "trophy.fill")
                statTile(title: "Active Days", value: "\(stats.activeDays)", icon: "calendar")
            }
            .padding(.vertical, Spacing.xs)
        }
    }

    private func summarySection(_ stats: DiscoveryStatsResponse) -> some View {
        Section("Overview") {
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: Spacing.sm) {
                statTile(title: "Listens", value: "\(stats.totalListens)", icon: "play.fill")
                statTile(title: "Time", value: formattedDuration(stats.totalDurationMs), icon: "clock.fill")
                statTile(title: "Artists", value: "\(stats.uniqueArtists)", icon: "person.2.fill")
                statTile(title: "Tracks", value: "\(stats.uniqueTracks)", icon: "music.note")
            }
            .padding(.vertical, Spacing.xs)
        }
    }

    private func statTile(title: String, value: String, icon: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.caption)
                    .foregroundStyle(accentOption.color)
                Text(title)
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            Text(value)
                .font(.title3.weight(.bold).monospacedDigit())
                .foregroundStyle(Theme.textPrimary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Spacing.sm)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: CornerRadius.sm))
    }

    private func activitySection(_ days: [DiscoveryDailyActivity]) -> some View {
        let maxCount = max(1, days.map(\.count).max() ?? 1)
        return Section("Daily Activity") {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                HStack(alignment: .bottom, spacing: 4) {
                    ForEach(days) { day in
                        let ratio = CGFloat(day.count) / CGFloat(maxCount)
                        RoundedRectangle(cornerRadius: 3)
                            .fill(day.count > 0 ? accentOption.color : Color.secondary.opacity(0.2))
                            .frame(maxWidth: .infinity)
                            .frame(height: max(4, ratio * 64))
                    }
                }
                .frame(height: 68, alignment: .bottom)

                HStack {
                    Text(shortDate(days.first?.date ?? ""))
                    Spacer()
                    Text("Peak: \(maxCount)/day")
                    Spacer()
                    Text(shortDate(days.last?.date ?? ""))
                }
                .font(.caption2)
                .foregroundStyle(Theme.textTertiary)
            }
            .padding(.vertical, Spacing.xs)
        }
    }

    private func topArtistsSection(_ artists: [DiscoveryTopArtist]) -> some View {
        let maxPlays = max(1, artists.first?.playCount ?? 1)
        return Section("Top Artists") {
            ForEach(Array(artists.enumerated()), id: \.element.id) { index, artist in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("\(index + 1).")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(Theme.textTertiary)
                            .frame(width: 22, alignment: .leading)
                        Text(artist.artist)
                            .font(.body.weight(.medium))
                            .foregroundStyle(Theme.textPrimary)
                            .lineLimit(1)
                        Spacer()
                        Text("\(artist.playCount) \(artist.playCount == 1 ? "play" : "plays")")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(Theme.textSecondary)
                    }
                    GeometryReader { geo in
                        let fraction = CGFloat(artist.playCount) / CGFloat(maxPlays)
                        RoundedRectangle(cornerRadius: 2)
                            .fill(accentOption.color.opacity(0.25))
                            .frame(height: 4)
                            .overlay(alignment: .leading) {
                                RoundedRectangle(cornerRadius: 2)
                                    .fill(accentOption.color)
                                    .frame(width: max(4, geo.size.width * fraction), height: 4)
                            }
                    }
                    .frame(height: 4)
                }
                .padding(.vertical, 2)
            }
        }
    }

    private func topTracksSection(_ tracks: [DiscoveryTopTrack]) -> some View {
        Section("Top Tracks") {
            ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in
                HStack(spacing: Spacing.sm) {
                    Text("\(index + 1).")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(Theme.textTertiary)
                        .frame(width: 22, alignment: .leading)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(track.title)
                            .font(.body.weight(.medium))
                            .foregroundStyle(Theme.textPrimary)
                            .lineLimit(1)
                        Text(track.artist)
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                            .lineLimit(1)
                    }
                    Spacer()
                    Text("\(track.playCount)")
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(accentOption.color)
                }
            }
        }
    }

    private func formattedDuration(_ ms: Int) -> String {
        let totalMinutes = ms / 60_000
        let hours = totalMinutes / 60
        let minutes = totalMinutes % 60
        if hours >= 10 {
            return "\(hours)h"
        } else if hours > 0 {
            return "\(hours)h \(minutes)m"
        }
        return "\(minutes)m"
    }

    private func shortDate(_ raw: String) -> String {
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.dateFormat = "yyyy-MM-dd"
        if let date = parser.date(from: raw) {
            return date.formatted(.dateTime.month(.abbreviated).day())
        }
        return raw
    }
}

// MARK: - Shared "In Library" Badge

public struct InLibraryBadge: View {
    public init() {}

    public var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "checkmark.circle.fill")
                .font(.caption2)
            Text("In Library")
                .font(.caption2.weight(.semibold))
        }
        .foregroundStyle(Theme.success)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Theme.success.opacity(0.14), in: Capsule())
        .accessibilityLabel("Already in your Navidrome library")
    }
}

import SwiftUI

public struct ContentView: View {
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var previewPlayer: AudioPreviewPlayer
    @Environment(\.accentOption) private var accentOption
    
    public init() {}
    
    public var body: some View {
        ZStack(alignment: .bottom) {
            TabView(selection: $appState.selectedTab) {
                SearchView()
                    .tabItem {
                        Label(AppTab.search.title, systemImage: AppTab.search.iconName)
                    }
                    .tag(AppTab.search)
                
                QueueView()
                    .tabItem {
                        Label(AppTab.queue.title, systemImage: AppTab.queue.iconName)
                    }
                    .badge(appState.activeJobsCount > 0 ? appState.activeJobsCount : 0)
                    .tag(AppTab.queue)
                
                SettingsView()
                    .tabItem {
                        Label(AppTab.settings.title, systemImage: AppTab.settings.iconName)
                    }
                    .tag(AppTab.settings)
            }
            .tint(accentOption.color)
            
            // Floating overlays stacked cleanly above the tab bar
            VStack(spacing: Spacing.sm) {
                if let toast = appState.importFeedbackToast {
                    HStack(spacing: Spacing.sm) {
                        Image(systemName: toastIcon)
                            .foregroundStyle(toastColor)
                        
                        Text(toast)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                    }
                    .padding(.horizontal, Spacing.lg)
                    .padding(.vertical, Spacing.sm)
                    .cardSurface(cornerRadius: CornerRadius.pill)
                    .shadow(color: .black.opacity(0.12), radius: 10, y: 4)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .onTapGesture {
                        appState.importFeedbackToast = nil
                    }
                    .accessibilityAddTraits(.isStaticText)
                }

                if shouldShowMiniPreview, let track = previewPlayer.currentTrack {
                    MiniPreviewBar(track: track)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .padding(.bottom, 58)
            .animation(.spring(response: 0.32, dampingFraction: 0.85), value: previewPlayer.currentTrack)
            .animation(.spring(response: 0.32, dampingFraction: 0.85), value: shouldShowMiniPreview)
        }
        .sheet(item: $appState.artistPromptItem) { artist in
            NavigationStack {
                ArtistDetailView(artistId: artist.id, artistName: artist.name)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done") {
                                appState.artistPromptItem = nil
                            }
                        }
                    }
            }
            .environmentObject(previewPlayer)
            .environment(\.accentOption, accentOption)
            .tint(accentOption.color)
        }
        .onChange(of: previewPlayer.lastErrorMessage) { _, message in
            if let message {
                appState.showToast(message, kind: .error)
                previewPlayer.lastErrorMessage = nil
            }
        }
        .sensoryFeedback(trigger: appState.importFeedbackToast) { _, newValue in
            guard newValue != nil else { return nil }
            switch appState.importFeedbackKind {
            case .success: return .success
            case .error: return .error
            case .info: return .impact(weight: .light)
            }
        }
    }

    /// Hide the floating mini player on the Search tab's results list and on
    /// the previewed song's own detail page; the inline preview control there
    /// already shows playback. It appears once you leave those pages.
    private var shouldShowMiniPreview: Bool {
        guard let track = previewPlayer.currentTrack else { return false }
        guard appState.selectedTab == .search else { return true }
        if previewPlayer.isSearchRootVisible { return false }
        return previewPlayer.visibleSongPageId != track.id
    }

    private var toastIcon: String {
        switch appState.importFeedbackKind {
        case .success: return "checkmark.circle.fill"
        case .error: return "exclamationmark.triangle.fill"
        case .info: return "info.circle.fill"
        }
    }

    private var toastColor: Color {
        switch appState.importFeedbackKind {
        case .success: return Theme.success
        case .error: return Theme.error
        case .info: return Theme.info
        }
    }
}

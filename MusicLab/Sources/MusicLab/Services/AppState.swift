import SwiftUI
import Combine
import MusicLabCore
#if os(iOS)
import MusicLabActivity
#endif
#if canImport(UserNotifications)
@preconcurrency import UserNotifications
#endif
#if os(iOS)
import UIKit
@preconcurrency import BackgroundTasks
#endif

public struct ArtistPromptData: Identifiable, Sendable {
    public let id: String
    public let name: String
    
    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// A catalog search requested by a deep link. The unique `id` lets the UI
/// consume each request exactly once, even if it arrives before `SearchView`
/// is on screen.
public struct PendingSearchRequest: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let term: String

    public init(term: String) {
        self.id = UUID()
        self.term = term
    }
}

public struct JobDisplayMetadata: Sendable, Equatable {
    public let title: String
    public let artistName: String?
    public let albumName: String?
    public let artworkUrl: String?

    public init(
        title: String,
        artistName: String? = nil,
        albumName: String? = nil,
        artworkUrl: String? = nil
    ) {
        self.title = title
        self.artistName = artistName
        self.albumName = albumName
        self.artworkUrl = artworkUrl
    }
}

public enum AppTab: Int, CaseIterable, Identifiable {
    case search = 0
    case discover = 1
    case queue = 2
    case settings = 3
    
    public var id: Int { rawValue }
    
    public var title: String {
        switch self {
        case .search: return "Download"
        case .discover: return "Discover"
        case .queue: return "Queue"
        case .settings: return "Settings"
        }
    }
    
    public var iconName: String {
        switch self {
        case .search: return "arrow.down.circle"
        case .discover: return "sparkles"
        case .queue: return "list.bullet"
        case .settings: return "gearshape"
        }
    }
}

#if canImport(UserNotifications)
/// Presents completion/failure banners even when MusicLab is active in the
/// foreground and navigates to the Queue tab when a user taps a notification.
final class NotificationCenterDelegate: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    nonisolated(unsafe) weak var appState: AppState?

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let state = appState
        Task { @MainActor in
            state?.selectedTab = .queue
            await state?.refreshJobsFromBackend()
        }
        completionHandler()
    }
}
#endif

#if os(iOS)
/// Thread-safe holder around `UIApplication.beginBackgroundTask` so expiration
/// callbacks from iOS always end the task synchronously without actor hops.
final class BackgroundTaskHolder: @unchecked Sendable {
    let lock = NSLock()
    var taskId: UIBackgroundTaskIdentifier = .invalid

    @MainActor
    func begin(name: String, onExpire: @escaping @Sendable () -> Void) {
        end()
        let id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            onExpire()
            self?.end()
        }
        lock.lock()
        taskId = id
        lock.unlock()
    }

    func end() {
        lock.lock()
        let current = taskId
        taskId = .invalid
        lock.unlock()
        guard current != .invalid else { return }
        DispatchQueue.main.async {
            UIApplication.shared.endBackgroundTask(current)
        }
    }
}
#endif

@MainActor
public final class AppState: ObservableObject {
    public static let backgroundRefreshTaskIdentifier = "com.nbz.MusicLab.refresh"
    public private(set) weak static var activeInstance: AppState?

    @Published public var selectedTab: AppTab = .search
    @Published public var jobs: [Job] = []
    @Published public var isLoadingJobs: Bool = false
    @Published public var serverConfig: ServerConfig = .default
    @Published public var isServerOnline: Bool = false
    @Published public var isCheckingServer: Bool = false
    @Published public var serverStatusMessage: String = "Not connected"
    @Published public var isSubmitting: Bool = false
    @Published public var submittingTrackIds: Set<String> = []
    /// Import destinations advertised by the server (`GET /destinations`).
    @Published public var destinations: [BackendDestination] = []
    /// The destination id imports should use. `nil` => server default.
    @Published public var selectedDestinationId: String? = nil
    let keychain = KeychainService()
    var pollTimer: Timer?
    var dismissedJobIds: Set<String> = []
    var consecutivePollFailures: Int = 0
    var isAppInBackground: Bool = false
    var backgroundPollTask: Task<Void, Never>? = nil
    #if os(iOS)
    let backgroundTaskHolder = BackgroundTaskHolder()
    let downloadActivity = DownloadActivityController()
    #endif
    
    // Notifications & Developer Options
    @Published public var notifyOnCompletion: Bool = true
    @Published public var isNotificationSystemDenied: Bool = false
    @Published public var devMode: Bool = false
    @Published public var artistPromptItem: ArtistPromptData? = nil
    var notifiedJobIds: Set<String> = []
    var trackedActiveJobIds: Set<String> = []
    var previousJobStates: [String: JobState] = [:]
    @Published public internal(set) var resolvedJobMetadata: [String: JobDisplayMetadata] = [:]
    var resolvingJobMetadataIds: Set<String> = []
    var failedJobMetadataIds: Set<String> = []
    #if canImport(UserNotifications)
    let notificationDelegate = NotificationCenterDelegate()
    #endif
    
    // Search state
    @Published public var searchQuery: String = ""
    @Published public var selectedCatalogFilter: CatalogType? = nil
    @Published public var searchResults: [CatalogItem] = []
    @Published public var isSearching: Bool = false
    @Published public var searchErrorMessage: String? = nil
    let searchDebouncer = SearchDebouncer()
    /// Deep-linked search waiting to be consumed by `SearchView`.
    @Published public var pendingSearchRequest: PendingSearchRequest? = nil
    /// Deep-linked import URL received while signed out; submitted after login.
    var pendingImportURL: String? = nil

    // Discovery
    @Published public var discoverySettings: DiscoverySettingsResponse? = nil
    @Published public var discoveryRecommendations: [DiscoveryRecommendationItem] = []
    @Published public var discoveryGeneratedAt: Date? = nil
    @Published public var discoveryIsStale: Bool = false
    @Published public var isLoadingDiscoverySettings: Bool = false
    @Published public var isSavingDiscoverySettings: Bool = false
    @Published public var isLoadingDiscoveryRecommendations: Bool = false
    @Published public var isSyncingDiscovery: Bool = false
    @Published public var discoveryErrorMessage: String? = nil
    @Published public var discoverySettingsErrorMessage: String? = nil
    @Published public var libraryIndex: LibraryIndexMatcher = LibraryIndexMatcher()
    @Published public var isLoadingLibraryIndex: Bool = false
    @Published public var discoveryStats: DiscoveryStatsResponse? = nil
    @Published public var discoveryStatsRange: DiscoveryStatsRange = .thirtyDays
    @Published public var isLoadingDiscoveryStats: Bool = false
    @Published public var discoveryStatsErrorMessage: String? = nil
    @Published public var discoveryReleases: [DiscoveryReleaseItem] = []
    @Published public var discoveryReleasesGeneratedAt: Date? = nil
    @Published public var discoveryReleasesIsStale: Bool = false
    @Published public var isLoadingDiscoveryReleases: Bool = false
    @Published public var discoveryReleasesErrorMessage: String? = nil

    // Authentication
    @Published public var currentUser: BackendUser? = nil
    @Published public var userAvatarData: Data? = nil
    @Published public var isUpdatingAvatar: Bool = false
    @Published public var serverCanSelectDestination: Bool? = nil
    @Published public var authUsername: String = ""
    @Published public var isSigningIn: Bool = false
    @Published public var authErrorMessage: String? = nil

    public var isAuthenticated: Bool {
        currentUser != nil && !serverConfig.bearerToken.isEmpty
    }

    public var canSelectDestination: Bool {
        serverCanSelectDestination ?? (currentUser?.role == "admin")
    }

    var effectiveSubmissionDestinationId: String? {
        canSelectDestination ? selectedDestinationId : nil
    }
    
    public enum ToastKind: Sendable {
        case success, error, info
    }
    @Published public var importFeedbackToast: String? = nil
    @Published public var importFeedbackKind: ToastKind = .success
    
    // Onboarding
    @Published public var hasCompletedOnboarding: Bool = false
    
    /// User-selected accent theme (drives `Theme.accent` app-wide).
    @Published public var accentOption: AccentOption = .musicRed
    
    enum DefaultsKey {
        static let serverConfig = "MusicLab.ServerConfig"
        static let currentUser = "MusicLab.CurrentUser"
        static let lastUsername = "MusicLab.LastUsername"
        static let onboardingComplete = "MusicLab.OnboardingComplete"
        static let accent = "MusicLab.Accent"
        static let destination = "MusicLab.Destination"
        static let notifyOnCompletion = "MusicLab.NotificationsEnabled"
        static let notifiedJobIds = "MusicLab.NotifiedJobIds"
        static let trackedActiveJobIds = "MusicLab.TrackedActiveJobIds"
        static let devMode = "MusicLab.DevMode"
        static let dismissedJobIds = "MusicLab.DismissedJobIds"
        static let avatarVersion = "MusicLab.AvatarVersion"
    }
    
    public let authService = AppleMusicAuthService.shared
    public let previewPlayer = AudioPreviewPlayer()
    internal let musicClient = AppleMusicClient()
    let backendClient = BackendClient()
    
    public init() {
        Self.activeInstance = self
        #if os(iOS)
        downloadActivity.onContinuedTaskExpired = { [weak self] in
            self?.endBackgroundPollTask()
        }
        downloadActivity.onContinuedTaskActivated = { [weak self] in
            guard let self, self.isAppInBackground, self.backgroundPollTask == nil else { return }
            self.startBackgroundPollLoop()
        }
        NotificationCenter.default.addObserver(
            forName: .downloadActivityActionPerformed,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isAuthenticated else { return }
                if self.isServerOnline {
                    await self.refreshJobsFromBackend()
                } else if self.hasConfiguredServer {
                    await self.silentReconnectCheck()
                }
            }
        }
        #endif
        #if canImport(UserNotifications)
        notificationDelegate.appState = self
        UNUserNotificationCenter.current().delegate = notificationDelegate
        #endif
        // Load saved settings and active user profile first so per-user stores resolve cleanly.
        loadAccent()
        loadCurrentUser()
        loadCachedAvatarForCurrentUser()
        loadDestination()
        loadNotificationPreference()
        loadNotificationJobHistory()
        loadDevMode()
        loadDismissedJobIds()
        loadSavedConfig()
        if isAuthenticated {
            Task { await self.syncNotificationAuthorization(requestIfNotDetermined: self.notifyOnCompletion) }
        }
        if isAuthenticated && !serverConfig.backendUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            testServerConnection()
        }
        startPolling()
    }
}

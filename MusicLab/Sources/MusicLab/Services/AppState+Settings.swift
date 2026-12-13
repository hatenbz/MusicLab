import SwiftUI
import Combine
import MusicLabCore
#if canImport(UserNotifications)
@preconcurrency import UserNotifications
#endif
#if os(iOS)
import UIKit
@preconcurrency import BackgroundTasks
#endif

@MainActor
extension AppState {
    /// Applies the persisted accent so `Theme.accent` is correct before first render.
    func loadAccent() {
        ThemeManager.shared.loadAccent()
        accentOption = ThemeManager.shared.accentOption
    }
    
    /// Selects an accent, applies it app-wide, and persists the choice.
    public func setAccent(_ option: AccentOption) {
        ThemeManager.shared.setAccent(option)
        accentOption = ThemeManager.shared.accentOption
    }
    
    /// The human-readable label for the current destination choice.
    public var selectedDestinationLabel: String {
        guard let id = selectedDestinationId else {
            return destinations.first(where: { $0.isDefault })?.id ?? "Server Default"
        }
        return id
    }
    
    /// Scopes UserDefaults keys to the active user so multiple logins never mix state.
    func userScopedKey(_ base: String) -> String {
        guard let userId = currentUser?.id, !userId.isEmpty else { return base }
        return "\(base).\(userId)"
    }


    func loadDestination() {
        selectedDestinationId = UserDefaults.standard.string(forKey: userScopedKey(DefaultsKey.destination))
    }
    
    /// Persists the destination choice. Pass `nil` to use the server/user default.
    public func setDestination(_ id: String?) {
        selectedDestinationId = id
        let key = userScopedKey(DefaultsKey.destination)
        if let id {
            UserDefaults.standard.set(id, forKey: key)
        } else {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }
    
    /// Loads the persisted notification preference (enabled by default unless turned off).
    func loadNotificationPreference() {
        if UserDefaults.standard.object(forKey: DefaultsKey.notifyOnCompletion) == nil {
            notifyOnCompletion = true
            UserDefaults.standard.set(true, forKey: DefaultsKey.notifyOnCompletion)
        } else {
            notifyOnCompletion = UserDefaults.standard.bool(forKey: DefaultsKey.notifyOnCompletion)
        }
    }

    func loadNotificationJobHistory() {
        notifiedJobIds = Set(UserDefaults.standard.stringArray(forKey: userScopedKey(DefaultsKey.notifiedJobIds)) ?? [])
        trackedActiveJobIds = Set(UserDefaults.standard.stringArray(forKey: userScopedKey(DefaultsKey.trackedActiveJobIds)) ?? [])
    }

    func saveNotifiedJobIds() {
        let bounded = Array(notifiedJobIds.suffix(500))
        if bounded.count != notifiedJobIds.count {
            notifiedJobIds = Set(bounded)
        }
        UserDefaults.standard.set(bounded, forKey: userScopedKey(DefaultsKey.notifiedJobIds))
    }

    func saveTrackedActiveJobIds() {
        let bounded = Array(trackedActiveJobIds.suffix(500))
        if bounded.count != trackedActiveJobIds.count {
            trackedActiveJobIds = Set(bounded)
        }
        UserDefaults.standard.set(bounded, forKey: userScopedKey(DefaultsKey.trackedActiveJobIds))
    }

    func trackSubmittedJob(id: String) {
        guard !id.isEmpty else { return }
        if trackedActiveJobIds.insert(id).inserted {
            saveTrackedActiveJobIds()
        }
    }

    /// Loads the persisted Dev Mode preference.
    func loadDevMode() {
        devMode = UserDefaults.standard.bool(forKey: DefaultsKey.devMode)
    }

    /// Toggles Dev Mode (controls visibility of execution logs in job details).
    public func setDevMode(_ enabled: Bool) {
        devMode = enabled
        UserDefaults.standard.set(enabled, forKey: DefaultsKey.devMode)
    }

    func loadDismissedJobIds() {
        let saved = UserDefaults.standard.stringArray(forKey: userScopedKey(DefaultsKey.dismissedJobIds)) ?? []
        dismissedJobIds = Set(saved)
    }

    func saveDismissedJobIds() {
        // Keep bounded so UserDefaults never grows unboundedly over time.
        let bounded = Array(dismissedJobIds.suffix(500))
        if bounded.count != dismissedJobIds.count {
            dismissedJobIds = Set(bounded)
        }
        UserDefaults.standard.set(bounded, forKey: userScopedKey(DefaultsKey.dismissedJobIds))
    }

    /// Checks current iOS notification authorization status and optionally prompts once
    /// if the user hasn't chosen yet.
    public func syncNotificationAuthorization(requestIfNotDetermined: Bool) async {
        #if canImport(UserNotifications)
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined:
            self.isNotificationSystemDenied = false
            if requestIfNotDetermined {
                let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
                self.isNotificationSystemDenied = !granted
            }
        case .denied:
            self.isNotificationSystemDenied = true
        case .authorized, .provisional, .ephemeral:
            self.isNotificationSystemDenied = false
        @unknown default:
            self.isNotificationSystemDenied = false
        }
        #endif
    }

    func ensureNotificationAuthorizationIfNeeded() async {
        guard notifyOnCompletion else { return }
        await syncNotificationAuthorization(requestIfNotDetermined: true)
    }
    
    /// Toggles download completion notifications, requesting iOS permission if needed.
    public func setNotifyOnCompletion(_ enabled: Bool) {
        if enabled {
            #if canImport(UserNotifications)
            Task { @MainActor [weak self] in
                guard let self else { return }
                let center = UNUserNotificationCenter.current()
                let settings = await center.notificationSettings()
                switch settings.authorizationStatus {
                case .denied:
                    self.isNotificationSystemDenied = true
                    self.notifyOnCompletion = false
                    UserDefaults.standard.set(false, forKey: DefaultsKey.notifyOnCompletion)
                    self.showToast("Notifications are disabled in iOS Settings", kind: .info)
                case .notDetermined:
                    let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
                    self.isNotificationSystemDenied = !granted
                    self.notifyOnCompletion = granted
                    UserDefaults.standard.set(granted, forKey: DefaultsKey.notifyOnCompletion)
                    if !granted {
                        self.showToast("Notifications aren't permitted in iOS Settings", kind: .info)
                    }
                default:
                    self.isNotificationSystemDenied = false
                    self.notifyOnCompletion = true
                    UserDefaults.standard.set(true, forKey: DefaultsKey.notifyOnCompletion)
                }
            }
            #else
            notifyOnCompletion = true
            UserDefaults.standard.set(true, forKey: DefaultsKey.notifyOnCompletion)
            #endif
        } else {
            notifyOnCompletion = false
            UserDefaults.standard.set(false, forKey: DefaultsKey.notifyOnCompletion)
        }
    }

    #if os(iOS)

    public func showToast(_ message: String, kind: ToastKind = .success) {
        withAnimation {
            self.importFeedbackToast = message
            self.importFeedbackKind = kind
        }
        Task {
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            withAnimation {
                if self.importFeedbackToast == message {
                    self.importFeedbackToast = nil
                }
            }
        }
    }
    
    func loadSavedConfig() {
        if let data = UserDefaults.standard.data(forKey: DefaultsKey.serverConfig),
           let config = try? JSONDecoder().decode(ServerConfig.self, from: data) {
            var loaded = config
            if currentUser != nil, let token = keychain.load() {
                loaded.bearerToken = token
            } else {
                loaded.bearerToken = ""
            }
            self.serverConfig = loaded
        } else if currentUser != nil, let token = keychain.load() {
            self.serverConfig.bearerToken = token
        }
        hasCompletedOnboarding = isAuthenticated
    }
    
    /// Persists the current config: token to the keychain, the rest to
    /// UserDefaults (never the token). Safe to call repeatedly; no toast.
    func persistConfig() {
        if !serverConfig.bearerToken.isEmpty {
            keychain.save(serverConfig.bearerToken)
        }
        var toSave = serverConfig
        toSave.bearerToken = ""
        if let data = try? JSONEncoder().encode(toSave) {
            UserDefaults.standard.set(data, forKey: DefaultsKey.serverConfig)
        }
    }
    
    public func persistDraftConfig() {
        persistConfig()
    }

    public func saveConfig() {
        persistConfig()
        showToast("Settings saved")
    }
    
    /// Marks first-run setup complete and persists the entered config.
    public func completeOnboarding() {
        persistConfig()
        UserDefaults.standard.set(true, forKey: DefaultsKey.onboardingComplete)
        hasCompletedOnboarding = true
        Task { await self.syncNotificationAuthorization(requestIfNotDetermined: self.notifyOnCompletion) }
    }
    
    /// Defers setup: jumps to Settings so the user can configure manually.
    public func skipOnboarding() {
        UserDefaults.standard.set(true, forKey: DefaultsKey.onboardingComplete)
        hasCompletedOnboarding = true
        selectedTab = .settings
        Task { await self.syncNotificationAuthorization(requestIfNotDetermined: self.notifyOnCompletion) }
    }
    #endif
}

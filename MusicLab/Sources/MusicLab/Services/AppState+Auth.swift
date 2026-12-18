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
    func loadCurrentUser() {
        authUsername = UserDefaults.standard.string(forKey: DefaultsKey.lastUsername) ?? ""
        if let data = UserDefaults.standard.data(forKey: DefaultsKey.currentUser),
           let user = try? JSONDecoder().decode(BackendUser.self, from: data) {
            currentUser = user
            if authUsername.isEmpty {
                authUsername = user.username
            }
        } else {
            currentUser = nil
        }
    }

    func saveCurrentUser(_ user: BackendUser) {
        currentUser = user
        authUsername = user.username
        UserDefaults.standard.set(user.username, forKey: DefaultsKey.lastUsername)
        if let data = try? JSONEncoder().encode(user) {
            UserDefaults.standard.set(data, forKey: DefaultsKey.currentUser)
        }
    }

    func clearCurrentUser() {
        currentUser = nil
        userAvatarData = nil
        serverCanSelectDestination = nil
        UserDefaults.standard.removeObject(forKey: DefaultsKey.currentUser)
    }

    func avatarCacheURL(for userId: String) -> URL? {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return caches
            .appendingPathComponent("MusicLabAvatars", isDirectory: true)
            .appendingPathComponent("\(userId).dat")
    }

    func loadCachedAvatarForCurrentUser() {
        guard let user = currentUser else {
            userAvatarData = nil
            return
        }
        guard user.avatarUpdatedAt != nil,
              let fileUrl = avatarCacheURL(for: user.id),
              let data = try? Data(contentsOf: fileUrl),
              !data.isEmpty else {
            userAvatarData = nil
            return
        }
        userAvatarData = data
    }

    func saveAvatarCache(_ data: Data?, version: String?, for userId: String) {
        let versionKey = "\(DefaultsKey.avatarVersion).\(userId)"
        if let data, let version, let fileUrl = avatarCacheURL(for: userId) {
            try? FileManager.default.createDirectory(
                at: fileUrl.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            try? data.write(to: fileUrl, options: .atomic)
            UserDefaults.standard.set(version, forKey: versionKey)
            if currentUser?.id == userId {
                userAvatarData = data
            }
        } else {
            if let fileUrl = avatarCacheURL(for: userId) {
                try? FileManager.default.removeItem(at: fileUrl)
            }
            UserDefaults.standard.removeObject(forKey: versionKey)
            if currentUser?.id == userId {
                userAvatarData = nil
            }
        }
    }

    public func syncUserAvatarIfNeeded() async {
        guard isAuthenticated, let user = currentUser else {
            userAvatarData = nil
            return
        }
        guard let remoteVersion = user.avatarUpdatedAt else {
            saveAvatarCache(nil, version: nil, for: user.id)
            return
        }
        let versionKey = "\(DefaultsKey.avatarVersion).\(user.id)"
        let cachedVersion = UserDefaults.standard.string(forKey: versionKey)
        if cachedVersion == remoteVersion,
           let fileUrl = avatarCacheURL(for: user.id),
           let localData = try? Data(contentsOf: fileUrl),
           !localData.isEmpty {
            if userAvatarData != localData {
                userAvatarData = localData
            }
            return
        }
        guard isServerOnline else { return }
        do {
            if let fetched = try await backendClient.fetchAvatar(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                userId: user.id
            ) {
                saveAvatarCache(fetched, version: remoteVersion, for: user.id)
            } else {
                saveAvatarCache(nil, version: nil, for: user.id)
            }
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            print("[AppState] Error fetching avatar: \(error.localizedDescription)")
        }
    }

    #if os(iOS)
    func normalizeAvatarImage(_ rawData: Data) -> (data: Data, mimeType: String)? {
        guard let image = UIImage(data: rawData) else { return nil }
        let maxDim: CGFloat = 512
        let size = image.size
        let scale = min(1.0, maxDim / max(size.width, size.height, 1))
        let targetSize = CGSize(
            width: max(1, round(size.width * scale)),
            height: max(1, round(size.height * scale))
        )
        let renderer = UIGraphicsImageRenderer(size: targetSize)
        let rendered = renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }
        guard let jpeg = rendered.jpegData(compressionQuality: 0.82) else { return nil }
        return (jpeg, "image/jpeg")
    }
    #endif

    public func uploadAvatar(rawImageData: Data) async {
        guard isAuthenticated, isServerOnline else {
            showToast("Server's offline — connect to update your photo", kind: .info)
            return
        }
        #if os(iOS)
        guard let prepared = normalizeAvatarImage(rawImageData) else {
            showToast("Couldn't read that image", kind: .error)
            return
        }
        #else
        let prepared = (data: rawImageData, mimeType: "image/jpeg")
        #endif

        isUpdatingAvatar = true
        defer { isUpdatingAvatar = false }

        do {
            let updatedUser = try await backendClient.uploadAvatar(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken,
                mimeType: prepared.mimeType,
                imageData: prepared.data
            )
            saveCurrentUser(updatedUser)
            saveAvatarCache(prepared.data, version: updatedUser.avatarUpdatedAt, for: updatedUser.id)
            showToast("Profile picture updated")
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            showToast("Couldn't update photo: \(error.localizedDescription)", kind: .error)
        }
    }

    public func removeAvatar() async {
        guard isAuthenticated, isServerOnline else {
            showToast("Server's offline — connect to remove your photo", kind: .info)
            return
        }
        isUpdatingAvatar = true
        defer { isUpdatingAvatar = false }
        do {
            let updatedUser = try await backendClient.deleteAvatar(
                baseUrl: serverConfig.backendUrl,
                token: serverConfig.bearerToken
            )
            saveCurrentUser(updatedUser)
            saveAvatarCache(nil, version: nil, for: updatedUser.id)
            showToast("Profile picture removed")
        } catch BackendClientError.unauthorized {
            handleSessionExpired()
        } catch {
            showToast("Couldn't remove photo: \(error.localizedDescription)", kind: .error)
        }
    }

    /// Loads the persisted destination choice (`nil` = user/server default).

    public func signIn(backendUrl: String, username: String, password: String) async -> Bool {
        let trimmedUrl = backendUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedUser = username.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedUrl.isEmpty else {
            authErrorMessage = "Enter your server URL."
            return false
        }
        guard !trimmedUser.isEmpty, !password.isEmpty else {
            authErrorMessage = "Enter both your username and password."
            return false
        }

        isSigningIn = true
        authErrorMessage = nil
        serverConfig.backendUrl = trimmedUrl
        authUsername = trimmedUser.lowercased()
        UserDefaults.standard.set(authUsername, forKey: DefaultsKey.lastUsername)
        persistConfig()

        defer { isSigningIn = false }

        do {
            let health = try await backendClient.checkHealth(baseUrl: trimmedUrl)
            let amdlStatus = health.services?.amdl?.available == true ? "amdl ready" : "amdl unavailable"
            self.isServerOnline = true
            self.serverConfig.isConnected = true
            self.serverConfig.lastChecked = Date()
            self.serverStatusMessage = "Online (v\(health.version), \(amdlStatus))"

            let login = try await backendClient.login(
                baseUrl: trimmedUrl,
                username: trimmedUser,
                password: password
            )

            self.serverConfig.bearerToken = login.token
            self.keychain.save(login.token)
            self.saveCurrentUser(login.user)

            // Reset any in-memory state from a prior account and load this user's stores.
            self.jobs = []
            self.previousJobStates = [:]
            self.destinations = []
            self.submittingTrackIds = []
            self.isSubmitting = false
            self.consecutivePollFailures = 0
            self.resetDiscoveryState()

            self.loadDestination()
            self.loadNotificationJobHistory()
            self.loadDismissedJobIds()
            self.loadCachedAvatarForCurrentUser()

            UserDefaults.standard.set(true, forKey: DefaultsKey.onboardingComplete)
            self.hasCompletedOnboarding = true
            self.selectedTab = .search
            self.persistConfig()

            await self.loadDestinations()
            await self.refreshJobsFromBackend()
            await self.syncUserAvatarIfNeeded()
            await self.syncNotificationAuthorization(requestIfNotDetermined: self.notifyOnCompletion)
            self.executePendingSearchIfNeeded()
            return true
        } catch BackendClientError.httpError(_, let message) {
            self.authErrorMessage = message
            return false
        } catch {
            self.isServerOnline = false
            self.serverConfig.isConnected = false
            self.authErrorMessage = error.localizedDescription
            return false
        }
    }

    public func signOut(reasonMessage: String? = nil) {
        let tokenToRevoke = serverConfig.bearerToken
        let baseUrl = serverConfig.backendUrl

        #if os(iOS)
        endBackgroundPollTask()
        downloadActivity.endAll()
        #endif
        previewPlayer.stop()

        keychain.delete()
        serverConfig.bearerToken = ""
        clearCurrentUser()

        jobs = []
        previousJobStates = [:]
        resolvedJobMetadata = [:]
        resolvingJobMetadataIds = []
        failedJobMetadataIds = []
        destinations = []
        selectedDestinationId = nil
        dismissedJobIds = []
        notifiedJobIds = []
        trackedActiveJobIds = []
        submittingTrackIds = []
        isSubmitting = false
        resetDiscoveryState()
        authErrorMessage = reasonMessage
        persistConfig()

        if !tokenToRevoke.isEmpty && !baseUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Task {
                try? await backendClient.logout(baseUrl: baseUrl, token: tokenToRevoke)
            }
        }
    }

    func handleSessionExpired() {
        guard isAuthenticated else { return }
        signOut(reasonMessage: "Session expired. Please sign in again.")
    }

    public func changePassword(currentPassword: String, newPassword: String) async throws {
        guard isAuthenticated else {
            throw BackendClientError.unauthorized
        }
        try await backendClient.changePassword(
            baseUrl: serverConfig.backendUrl,
            token: serverConfig.bearerToken,
            currentPassword: currentPassword,
            newPassword: newPassword
        )
        showToast("Password updated")
    }

}

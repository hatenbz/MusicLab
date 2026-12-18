import SwiftUI
import MusicLabCore
#if os(iOS)
import PhotosUI
#if canImport(_PhotosUI_SwiftUI)
import _PhotosUI_SwiftUI
#endif
#endif

public struct SettingsView: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.accentOption) private var accentOption
    @Environment(\.openURL) private var openURL
    @State private var isShowingSignOutConfirm: Bool = false
    @State private var isShowingChangePassword: Bool = false
    @State private var isShowingDiscoverySettings: Bool = false
    #if os(iOS) && canImport(_PhotosUI_SwiftUI)
    @State private var isShowingPhotoPicker: Bool = false
    @State private var selectedPhotoItem: PhotosPickerItem? = nil
    #endif
    
    public init() {}

    private var defaultDestinationName: String? {
        appState.destinations.first(where: { $0.isDefault })?.id
            ?? appState.currentUser?.defaultDestinationId
    }

    private var discoveryStatusTitle: String {
        guard let settings = appState.discoverySettings else {
            return appState.isLoadingDiscoverySettings ? "Loading…" : "Not Connected"
        }
        if !settings.configured { return "Not Configured" }
        if !settings.syncEnabled { return "Sync Off" }
        let noun = settings.scrobbleCount == 1 ? "listen" : "listens"
        return "On — \(settings.scrobbleCount) \(noun) synced"
    }

    private var discoveryStatusSubtitle: String {
        guard let settings = appState.discoverySettings, settings.configured else {
            return "Add Navidrome and ListenBrainz credentials to enable recommendations."
        }
        if let error = settings.lastSyncError, !error.isEmpty {
            return "Last sync error: \(error)"
        }
        if let lastSyncAt = settings.lastSyncAt, let date = appState.parseISO8601Date(lastSyncAt) {
            return "Last synced \(date.formatted(date: .abbreviated, time: .shortened))"
        }
        return settings.syncEnabled ? "Waiting for first sync" : "Turn on sync in Discovery Settings."
    }
    
    public var body: some View {
        NavigationStack {
            Form {
                // Section: Account & Profile Picture
                if let user = appState.currentUser {
                    Section {
                        HStack(spacing: Spacing.md) {
                            avatarControl(for: user)

                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: Spacing.xs) {
                                    Text(user.displayName)
                                        .font(.headline)
                                        .foregroundStyle(Theme.textPrimary)
                                    if user.role == "admin" {
                                        Text("Admin")
                                            .font(.caption2.weight(.bold))
                                            .foregroundStyle(accentOption.color)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .tintedGlass(accentOption.color.opacity(0.16), in: Capsule())
                                    }
                                }
                                Text("@\(user.username)\(user.defaultDestinationId.map { " • Library: \($0)" } ?? "")")
                                    .font(.caption)
                                    .foregroundStyle(Theme.textSecondary)
                            }
                        }
                        .padding(.vertical, Spacing.xs)

                        #if os(iOS) && canImport(_PhotosUI_SwiftUI)
                        Button {
                            isShowingPhotoPicker = true
                        } label: {
                            Label(
                                appState.userAvatarData == nil ? "Add Profile Picture" : "Change Profile Picture",
                                systemImage: "photo.on.rectangle"
                            )
                        }
                        .disabled(appState.isUpdatingAvatar)

                        if appState.userAvatarData != nil {
                            Button(role: .destructive) {
                                Task { await appState.removeAvatar() }
                            } label: {
                                Label("Remove Profile Picture", systemImage: "trash")
                                    .foregroundStyle(accentOption.color)
                            }
                            .tint(accentOption.color)
                            .disabled(appState.isUpdatingAvatar)
                        }
                        #endif

                        Button {
                            isShowingChangePassword = true
                        } label: {
                            Label("Change Password", systemImage: "key")
                        }

                        Button(role: .destructive) {
                            isShowingSignOutConfirm = true
                        } label: {
                            Label("Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                                .foregroundStyle(accentOption.color)
                        }
                        .tint(accentOption.color)
                    } header: {
                        Text("Account")
                    } footer: {
                        Text("Queue, downloads, and finished jobs are scoped to @\(user.username).")
                    }
                }

                // Section: Backend Connection
                Section {
                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        Text("Backend URL (Tailscale or LAN)")
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                        
                        TextField("http://your-backend-host:3001", text: $appState.serverConfig.backendUrl)
                            .textInputAutocapitalization(.never)
                            .disableAutocorrection(true)
                            .keyboardType(.URL)
                            .submitLabel(.go)
                            .onSubmit {
                                appState.testServerConnection()
                            }
                            .onChange(of: appState.serverConfig.backendUrl) { _, _ in
                                appState.persistDraftConfig()
                            }
                    }
                    
                    // Connection Status & Test Button
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: Spacing.xs) {
                                Circle()
                                    .fill(appState.isCheckingServer ? Theme.info : (appState.isServerOnline ? Theme.success : Theme.warning))
                                    .frame(width: 8, height: 8)
                                Text(appState.isCheckingServer ? "Checking..." : (appState.isServerOnline ? "Connected" : "Offline"))
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Theme.textPrimary)
                            }
                            Text(appState.serverStatusMessage)
                                .font(.caption2)
                                .foregroundStyle(Theme.textSecondary)
                                .lineLimit(2)
                        }
                        
                        Spacer()
                        
                        Button {
                            appState.testServerConnection()
                        } label: {
                            if appState.isCheckingServer {
                                ProgressView()
                                    .tint(accentOption.color)
                            } else {
                                Text("Test Connection")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, Spacing.sm)
                                    .padding(.vertical, Spacing.xs)
                                    .tintedGlass(accentOption.color.opacity(0.85), in: Capsule())
                            }
                        }
                        .disabled(appState.isCheckingServer)
                    }
                    .padding(.vertical, 2)
                    
                } header: {
                    Text("Backend Server")
                } footer: {
                    Text("Connects over Tailscale or LAN to submit and monitor downloads. Changes save automatically.")
                }
                
                // Section: Download Destination
                Section {
                    if appState.canSelectDestination {
                        if appState.destinations.isEmpty {
                            Text(appState.isServerOnline
                                 ? "No destinations are configured on the server."
                                 : "Connect to the backend to load destinations.")
                                .font(.footnote)
                                .foregroundStyle(Theme.textSecondary)
                        } else {
                            Picker("Save downloads to", selection: Binding(
                                get: { appState.selectedDestinationId },
                                set: { appState.setDestination($0) }
                            )) {
                                let defaultLabel = defaultDestinationName.map { "Default (\($0))" } ?? "Server Default"
                                Text(defaultLabel).tag(String?.none)
                                ForEach(appState.destinations) { destination in
                                    Text(destination.isDefault ? "\(destination.id) (Default)" : destination.id)
                                        .tag(String?.some(destination.id))
                                }
                            }
                        }
                    } else {
                        LabeledContent("Save Downloads To") {
                            HStack(spacing: Spacing.xs) {
                                Image(systemName: "lock.fill")
                                    .font(.caption)
                                    .foregroundStyle(Theme.textTertiary)
                                Text(defaultDestinationName ?? "Your Library")
                                    .foregroundStyle(Theme.textSecondary)
                            }
                        }
                    }
                } header: {
                    Text("Download Destination")
                } footer: {
                    Text(
                        appState.canSelectDestination
                            ? "Admin: choose any library on the server to receive new downloads, or leave it on your default."
                            : "Your downloads always save directly to your personal library."
                    )
                }
                
                // Section: Discovery
                Section {
                    HStack(alignment: .top, spacing: Spacing.md) {
                        Image(systemName: "sparkles")
                            .foregroundStyle(accentOption.color)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(discoveryStatusTitle)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.textPrimary)
                            Text(discoveryStatusSubtitle)
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                        }
                        Spacer()
                    }
                    .padding(.vertical, 2)

                    Button {
                        isShowingDiscoverySettings = true
                    } label: {
                        Label("Discovery Settings", systemImage: "slider.horizontal.3")
                    }
                } header: {
                    Text("Discovery")
                } footer: {
                    Text("Builds private recommendations from your Navidrome listening history via ListenBrainz. Credentials are encrypted on your server and never stored on this phone.")
                }

                // Section: Appearance (accent picker)
                Section {
                    VStack(alignment: .leading, spacing: Spacing.sm) {
                        Text(appState.accentOption.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(accentOption.color)

                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: Spacing.md) {
                                ForEach(AccentOption.allCases) { option in
                                    Button {
                                        appState.setAccent(option)
                                    } label: {
                                        ZStack {
                                            Circle()
                                                .fill(option.gradient)
                                            if appState.accentOption == option {
                                                Image(systemName: "checkmark")
                                                    .font(.system(size: 14, weight: .bold))
                                                    .foregroundStyle(.white)
                                                    .shadow(color: .black.opacity(0.35), radius: 1, y: 1)
                                            }
                                        }
                                        .frame(width: 36, height: 36)
                                        .overlay(
                                            Circle().strokeBorder(
                                                appState.accentOption == option
                                                    ? Theme.textPrimary
                                                    : Color.clear,
                                                lineWidth: 2
                                            )
                                        )
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(option.label)
                                    .accessibilityValue(appState.accentOption == option ? "selected" : "")
                                }
                            }
                        }
                    }
                    .padding(.vertical, Spacing.xs)
                } header: {
                    Text("Appearance")
                } footer: {
                    Text("Sets the accent used for buttons, highlights, and gradients.")
                }

                // Section: Notifications
                Section {
                    Toggle("Completion Notifications", isOn: Binding(
                        get: { appState.notifyOnCompletion },
                        set: { appState.setNotifyOnCompletion($0) }
                    ))
                    #if os(iOS)
                    if appState.isNotificationSystemDenied {
                        HStack {
                            Label("Blocked in iOS Settings", systemImage: "bell.slash.fill")
                                .font(.caption)
                                .foregroundStyle(Theme.warning)
                            Spacer()
                            Button("Open Settings") {
                                if let url = URL(string: UIApplication.openSettingsURLString) {
                                    openURL(url)
                                }
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(accentOption.color)
                        }
                    }
                    #endif
                } header: {
                    Text("Notifications")
                } footer: {
                    Text("Sends an alert when a download completes or fails, including while the app is open.")
                }

                // Section: Developer
                Section {
                    Toggle("Dev Mode", isOn: Binding(
                        get: { appState.devMode },
                        set: { appState.setDevMode($0) }
                    ))
                } header: {
                    Text("Developer")
                } footer: {
                    Text("Shows execution logs on job details.")
                }

                // Section: App Metadata
                Section {
                    HStack(spacing: Spacing.md) {
                        AppLogoView(size: 54)
                        
                        VStack(alignment: .leading, spacing: 2) {
                            let appVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.2.0"
                            Text("MusicLab")
                                .font(.headline.weight(.bold))
                                .foregroundStyle(Theme.textPrimary)
                            Text("Version \(appVersion)")
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                        }
                    }
                    .padding(.vertical, Spacing.xs)
                } header: {
                    Text("About")
                } footer: {
                    Text("Made with ♥ from America by nbz")
                        .font(.caption2)
                        .foregroundStyle(Theme.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .center)
                }
            }
            .navigationTitle("Settings")
            .task {
                await appState.loadDiscoverySettings()
            }
            #if os(iOS) && canImport(_PhotosUI_SwiftUI)
            .photosPicker(
                isPresented: $isShowingPhotoPicker,
                selection: $selectedPhotoItem,
                matching: .images
            )
            .onChange(of: selectedPhotoItem) { _, newItem in
                guard let newItem else { return }
                Task {
                    if let data = try? await newItem.loadTransferable(type: Data.self) {
                        await appState.uploadAvatar(rawImageData: data)
                    } else {
                        appState.showToast("Couldn't load the selected photo", kind: .error)
                    }
                    selectedPhotoItem = nil
                }
            }
            #endif
            .alert("Sign Out?", isPresented: $isShowingSignOutConfirm) {
                Button("Sign Out", role: .destructive) {
                    appState.signOut()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("You'll need to sign in again to submit or view your downloads.")
            }
            .sheet(isPresented: $isShowingChangePassword) {
                ChangePasswordSheet()
                    .environmentObject(appState)
                    .environment(\.accentOption, accentOption)
                    .tint(accentOption.color)
            }
            .sheet(isPresented: $isShowingDiscoverySettings, onDismiss: {
                Task { await appState.loadDiscoverySettings() }
            }) {
                DiscoverySettingsView()
                    .environmentObject(appState)
                    .environment(\.accentOption, accentOption)
                    .tint(accentOption.color)
            }
        }
    }

    @ViewBuilder
    private func avatarControl(for user: BackendUser) -> some View {
        let baseAvatar = ZStack(alignment: .bottomTrailing) {
            UserAvatarView(
                displayName: user.displayName,
                imageData: appState.userAvatarData,
                size: 52
            )

            if appState.isUpdatingAvatar {
                Circle()
                    .fill(Color.black.opacity(0.45))
                    .frame(width: 52, height: 52)
                    .overlay(ProgressView().tint(.white))
            } else {
                Circle()
                    .fill(Theme.cardBackground)
                    .frame(width: 20, height: 20)
                    .overlay(
                        Image(systemName: "camera.fill")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(accentOption.color)
                    )
                    .overlay(Circle().strokeBorder(Theme.cardBorder, lineWidth: 0.5))
            }
        }

        #if os(iOS) && canImport(_PhotosUI_SwiftUI)
        Menu {
            Button {
                isShowingPhotoPicker = true
            } label: {
                Label("Choose Photo", systemImage: "photo.on.rectangle")
            }
            if appState.userAvatarData != nil {
                Button(role: .destructive) {
                    Task { await appState.removeAvatar() }
                } label: {
                    Label("Remove Photo", systemImage: "trash")
                        .foregroundStyle(accentOption.color)
                }
                .tint(accentOption.color)
            }
        } label: {
            baseAvatar
        }
        .accessibilityLabel("Profile picture options")
        #else
        baseAvatar
        #endif
    }
}

private struct ChangePasswordSheet: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var currentPassword: String = ""
    @State private var newPassword: String = ""
    @State private var confirmPassword: String = ""
    @State private var isSaving: Bool = false
    @State private var errorMessage: String? = nil

    private var canSubmit: Bool {
        !isSaving
            && !currentPassword.isEmpty
            && newPassword.count >= 4
            && newPassword == confirmPassword
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("Current Password", text: $currentPassword)
                        .textContentType(.password)
                    SecureField("New Password (4+ characters)", text: $newPassword)
                        .textContentType(.newPassword)
                    SecureField("Confirm New Password", text: $confirmPassword)
                        .textContentType(.newPassword)
                } footer: {
                    if !confirmPassword.isEmpty && newPassword != confirmPassword {
                        Text("New passwords do not match.")
                            .foregroundStyle(Theme.error)
                    } else if !newPassword.isEmpty && newPassword.count < 4 {
                        Text("Password must be at least 4 characters.")
                            .foregroundStyle(Theme.warning)
                    }
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(Theme.error)
                    }
                }
            }
            .navigationTitle("Change Password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Saving…" : "Save") {
                        submit()
                    }
                    .disabled(!canSubmit)
                }
            }
        }
    }

    private func submit() {
        guard canSubmit else { return }
        isSaving = true
        errorMessage = nil
        Task {
            do {
                try await appState.changePassword(
                    currentPassword: currentPassword,
                    newPassword: newPassword
                )
                dismiss()
            } catch BackendClientError.httpError(_, let message) {
                errorMessage = message
            } catch {
                errorMessage = error.localizedDescription
            }
            isSaving = false
        }
    }
}

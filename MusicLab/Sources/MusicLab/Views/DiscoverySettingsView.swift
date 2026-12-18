import SwiftUI
import MusicLabCore

public struct DiscoverySettingsView: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accentOption) private var accentOption

    // Secrets live only in local sheet state and are cleared on save/dismiss.
    @State private var navUrl: String = ""
    @State private var initialNavUrl: String = ""
    @State private var navUsername: String = ""
    @State private var navPassword: String = ""
    @State private var listenBrainzToken: String = ""
    @State private var syncEnabled: Bool = false
    @State private var didPopulateInitial: Bool = false
    @State private var errorMessage: String? = nil
    @State private var isShowingDisconnectConfirm: Bool = false

    public init() {}

    private var settings: DiscoverySettingsResponse? { appState.discoverySettings }
    private var isSaving: Bool { appState.isSavingDiscoverySettings }

    private var trimmedUsername: String {
        navUsername.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func normalizeUrl(_ raw: String) -> String {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while value.hasSuffix("/") {
            value.removeLast()
        }
        return value
    }

    private var trimmedNavUrl: String {
        normalizeUrl(navUrl)
    }

    private var hasNavUrlChange: Bool {
        trimmedNavUrl != normalizeUrl(initialNavUrl)
    }

    private var navUrlInvalid: Bool {
        guard !trimmedNavUrl.isEmpty else { return false }
        guard let url = URL(string: trimmedNavUrl),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil else {
            return true
        }
        return false
    }

    private var trimmedToken: String {
        listenBrainzToken.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var navidromeUpdate: (username: String, password: String)? {
        guard !navPassword.isEmpty, !trimmedUsername.isEmpty else { return nil }
        return (trimmedUsername, navPassword)
    }

    private var navidromeInvalid: Bool {
        !navPassword.isEmpty && trimmedUsername.isEmpty
    }

    private var hasTokenChange: Bool { !trimmedToken.isEmpty }
    private var hasToggleChange: Bool {
        syncEnabled != (settings?.syncEnabled ?? false)
    }
    private var hasChanges: Bool {
        navidromeUpdate != nil || hasNavUrlChange || hasTokenChange || hasToggleChange
    }

    private var willHaveNavidrome: Bool {
        (settings?.navidrome.configured ?? false) || navidromeUpdate != nil
    }
    private var willHaveListenBrainz: Bool {
        (settings?.listenbrainz.configured ?? false) || hasTokenChange
    }
    private var wouldBeConfigured: Bool {
        willHaveNavidrome && willHaveListenBrainz
    }

    private var canSave: Bool {
        !isSaving && !navidromeInvalid && !navUrlInvalid && hasChanges
    }

    private var hasStoredDiscoveryData: Bool {
        guard let settings else { return false }
        return settings.configured
            || settings.navidrome.configured
            || settings.listenbrainz.configured
            || (settings.navidrome.url?.isEmpty == false)
    }

    public var body: some View {
        NavigationStack {
            Form {
                statusSection
                navidromeSection
                listenBrainzSection
                syncSection
                if hasStoredDiscoveryData {
                    disconnectSection
                }
                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(Theme.error)
                    }
                }
            }
            .navigationTitle("Discovery")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Saving…" : "Save") {
                        save()
                    }
                    .disabled(!canSave)
                }
            }
            .task {
                await loadInitialIfNeeded()
            }
            .confirmationDialog(
                "Disconnect Discovery?",
                isPresented: $isShowingDisconnectConfirm,
                titleVisibility: .visible
            ) {
                Button("Disconnect", role: .destructive) {
                    disconnect()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This removes your stored credentials, sync history, and cached recommendations from the server.")
            }
        }
    }

    @ViewBuilder
    private var statusSection: some View {
        Section {
            if let settings {
                HStack(spacing: Spacing.md) {
                    Image(systemName: statusIcon(settings))
                        .foregroundStyle(statusColor(settings))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(statusTitle(settings))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.textPrimary)
                        Text(statusSubtitle(settings))
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }

                LabeledContent("Navidrome") {
                    Text(settings.navidrome.configured ? (settings.navidrome.username ?? "Connected") : "Not connected")
                        .foregroundStyle(Theme.textSecondary)
                }
                LabeledContent("ListenBrainz") {
                    Text(settings.listenbrainz.configured ? (settings.listenbrainz.username ?? "Connected") : "Not connected")
                        .foregroundStyle(Theme.textSecondary)
                }
                LabeledContent("Synced listens") {
                    Text("\(settings.scrobbleCount)")
                        .foregroundStyle(Theme.textSecondary)
                }
                if settings.rejectedScrobbleCount > 0 || settings.skippedScrobbleCount > 0 {
                    LabeledContent("Skipped / rejected") {
                        Text("\(settings.skippedScrobbleCount) / \(settings.rejectedScrobbleCount)")
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                if let lastSyncAt = appState.parseISO8601Date(settings.lastSyncAt) {
                    LabeledContent("Last sync") {
                        Text(lastSyncAt.formatted(date: .abbreviated, time: .shortened))
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                if let syncError = settings.lastSyncError, !syncError.isEmpty {
                    Text(syncError)
                        .font(.caption)
                        .foregroundStyle(Theme.error)
                }
            } else if appState.isLoadingDiscoverySettings {
                HStack(spacing: Spacing.sm) {
                    ProgressView()
                        .controlSize(.small)
                        .tint(accentOption.color)
                    Text("Loading discovery status…")
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                }
            } else {
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    if let loadError = appState.discoverySettingsErrorMessage {
                        Text(loadError)
                            .font(.footnote)
                            .foregroundStyle(Theme.error)
                    } else {
                        Text("Status is unavailable right now.")
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                    }
                    Button("Retry") {
                        Task {
                            didPopulateInitial = false
                            await loadInitialIfNeeded()
                        }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(accentOption.color)
                }
            }
        } header: {
            Text("Status")
        }
    }

    @ViewBuilder
    private var navidromeSection: some View {
        Section {
            TextField("Server URL", text: $navUrl)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .disableAutocorrection(true)
            TextField("Username", text: $navUsername)
                .textInputAutocapitalization(.never)
                .disableAutocorrection(true)
            SecureField("Password", text: $navPassword)
                .textContentType(.password)
                .textInputAutocapitalization(.never)
                .disableAutocorrection(true)
        } header: {
            Text("Navidrome")
        } footer: {
            if navidromeInvalid {
                Text("Enter the Navidrome username along with the password.")
                    .foregroundStyle(Theme.error)
            } else if navUrlInvalid {
                Text("Enter a full http:// or https:// server URL without a username or password.")
                    .foregroundStyle(Theme.error)
            } else if hasNavUrlChange {
                Text("The Navidrome URL will be checked with your credentials before saving. Leave it blank to use the server's default URL.")
            } else if navidromeUpdate != nil {
                Text("Both fields will be validated with Navidrome before saving. Your password is encrypted on the server and never stored on this phone.")
            } else {
                Text("If Navidrome runs on a different machine, enter its URL (for example http://192.168.1.20:4533). Leave it blank to use the server default. Credentials are encrypted on the server and never stored on this phone.")
            }
        }
    }

    @ViewBuilder
    private var listenBrainzSection: some View {
        Section {
            SecureField("User token", text: $listenBrainzToken)
                .textContentType(.password)
                .textInputAutocapitalization(.never)
                .disableAutocorrection(true)
            if let url = URL(string: "https://listenbrainz.org/settings/") {
                Link("Open ListenBrainz settings", destination: url)
                    .font(.footnote.weight(.semibold))
            }
        } header: {
            Text("ListenBrainz")
        } footer: {
            Text("Paste your ListenBrainz user token. MusicLab validates it and keeps it encrypted on your server. A ListenBrainz account is only used as storage for your Navidrome history.")
        }
    }

    @ViewBuilder
    private var syncSection: some View {
        Section {
            Toggle("Sync listening history", isOn: $syncEnabled)
                .disabled(!wouldBeConfigured)
            if let settings {
                LabeledContent("Check interval") {
                    Text(formattedInterval(settings.syncIntervalSeconds))
                        .foregroundStyle(Theme.textSecondary)
                }
                if settings.configured && settings.syncEnabled {
                    Button {
                        Task { await appState.syncDiscoveryAndReload() }
                    } label: {
                        HStack(spacing: Spacing.sm) {
                            if appState.isSyncingDiscovery {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(accentOption.color)
                                Text("Syncing…")
                            } else {
                                Label("Sync Now", systemImage: "arrow.triangle.2.circlepath")
                            }
                        }
                    }
                    .disabled(appState.isSyncingDiscovery || isSaving)
                }
            }
        } header: {
            Text("Sync")
        } footer: {
            Text(wouldBeConfigured
                 ? "MusicLab copies new Navidrome plays to ListenBrainz every \(formattedInterval(settings?.syncIntervalSeconds ?? 900)) so recommendations stay fresh. 30-second previews are never scrobbled."
                 : "Connect both Navidrome and ListenBrainz before turning on sync.")
        }
    }

    @ViewBuilder
    private var disconnectSection: some View {
        Section {
            Button(role: .destructive) {
                isShowingDisconnectConfirm = true
            } label: {
                Label("Disconnect Discovery", systemImage: "trash")
                    .foregroundStyle(accentOption.color)
            }
            .tint(accentOption.color)
            .disabled(isSaving)
        } footer: {
            Text("Removes your stored credentials, sync history, and cached recommendations from the server.")
        }
    }

    private func statusIcon(_ settings: DiscoverySettingsResponse) -> String {
        if !settings.configured { return "exclamationmark.circle" }
        if !settings.syncEnabled { return "pause.circle" }
        return "checkmark.circle.fill"
    }

    private func statusColor(_ settings: DiscoverySettingsResponse) -> Color {
        if !settings.configured { return Theme.warning }
        if !settings.syncEnabled { return Theme.textSecondary }
        return Theme.success
    }

    private func statusTitle(_ settings: DiscoverySettingsResponse) -> String {
        if !settings.configured { return "Not configured" }
        if !settings.syncEnabled { return "Sync off" }
        return "Discovery on"
    }

    private func statusSubtitle(_ settings: DiscoverySettingsResponse) -> String {
        if !settings.configured {
            return "Add both credentials below to enable recommendations."
        }
        if !settings.syncEnabled {
            return "Turn on sync to copy listening history."
        }
        if let error = settings.lastSyncError, !error.isEmpty {
            return "Last sync error — see below."
        }
        if let lastSyncAt = appState.parseISO8601Date(settings.lastSyncAt) {
            return "Last synced \(lastSyncAt.formatted(date: .abbreviated, time: .shortened))"
        }
        return "Waiting for the first sync."
    }

    private func formattedInterval(_ seconds: Int) -> String {
        if seconds <= 0 { return "15 minutes" }
        if seconds % 3600 == 0 { return "\(seconds / 3600) hour\(seconds == 3600 ? "" : "s")" }
        let minutes = max(1, seconds / 60)
        return "\(minutes) minute\(minutes == 1 ? "" : "s")"
    }

    private func loadInitialIfNeeded() async {
        if appState.discoverySettings == nil {
            await appState.loadDiscoverySettings()
        }
        guard !didPopulateInitial else { return }
        didPopulateInitial = true
        if let settings = appState.discoverySettings {
            navUrl = settings.navidrome.url ?? ""
            initialNavUrl = settings.navidrome.url ?? ""
            navUsername = settings.navidrome.username ?? ""
            syncEnabled = settings.syncEnabled
        }
    }

    private func save() {
        guard canSave else { return }
        errorMessage = nil
        let nav = navidromeUpdate
        let urlChange: String? = hasNavUrlChange ? trimmedNavUrl : nil
        let token = hasTokenChange ? trimmedToken : nil
        let toggle: Bool? = hasToggleChange ? syncEnabled : nil
        Task {
            do {
                _ = try await appState.updateDiscoverySettings(
                    navidromeUrl: urlChange,
                    navidromeUsername: nav?.username,
                    navidromePassword: nav?.password,
                    listenBrainzToken: token,
                    syncEnabled: toggle
                )
                navPassword = ""
                listenBrainzToken = ""
                if let updated = appState.discoverySettings {
                    navUrl = updated.navidrome.url ?? ""
                    initialNavUrl = updated.navidrome.url ?? ""
                    navUsername = updated.navidrome.username ?? ""
                    syncEnabled = updated.syncEnabled
                }
                dismiss()
            } catch {
                guard !appState.isCancellation(error) else { return }
                errorMessage = appState.userFacingErrorMessage(error)
            }
        }
    }

    private func disconnect() {
        errorMessage = nil
        Task {
            await appState.disconnectDiscovery()
            if let disconnectError = appState.discoverySettingsErrorMessage {
                errorMessage = disconnectError
                return
            }
            navUrl = ""
            initialNavUrl = ""
            navUsername = ""
            navPassword = ""
            listenBrainzToken = ""
            syncEnabled = false
            dismiss()
        }
    }
}

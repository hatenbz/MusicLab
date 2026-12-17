import SwiftUI
#if os(iOS)
import UIKit
@preconcurrency import BackgroundTasks

private final class BackgroundRefreshCompletion: @unchecked Sendable {
    private let lock = NSLock()
    private var completed = false
    private let task: BGAppRefreshTask

    init(_ task: BGAppRefreshTask) {
        self.task = task
    }

    func finish(success: Bool) {
        lock.lock()
        let shouldComplete = !completed
        completed = true
        lock.unlock()
        if shouldComplete {
            task.setTaskCompleted(success: success)
        }
    }
}

@MainActor
final class MusicLabAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        BGTaskScheduler.shared.register(
            forTaskWithIdentifier: AppState.backgroundRefreshTaskIdentifier,
            using: nil
        ) { task in
            guard let refreshTask = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            let completion = BackgroundRefreshCompletion(refreshTask)
            let work = Task { @MainActor in
                let state = AppState.activeInstance ?? AppState()
                let ok = await state.performBackgroundRefreshCheck()
                completion.finish(success: ok)
            }
            refreshTask.expirationHandler = {
                work.cancel()
                completion.finish(success: false)
            }
        }
        return true
    }
}
#endif

@main
struct MusicLabApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(MusicLabAppDelegate.self) private var appDelegate
    #endif
    @StateObject private var appState = AppState()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    
    var body: some Scene {
        WindowGroup {
            Group {
                if appState.isAuthenticated {
                    ContentView()
                } else {
                    LoginView()
                }
            }
            .environmentObject(appState)
            .environmentObject(appState.previewPlayer)
            .environment(\.accentOption, appState.accentOption)
            .tint(appState.accentOption.color)
            .onOpenURL { url in
                appState.handleIncomingURL(url)
            }
            .onAppear {
                ThemeManager.shared.refreshAppIcon(isDark: colorScheme == .dark)
            }
            .onChange(of: colorScheme) { _, newScheme in
                ThemeManager.shared.refreshAppIcon(isDark: newScheme == .dark)
            }
            .onChange(of: scenePhase) { _, newPhase in
                appState.handleScenePhaseChange(newPhase)
                if newPhase == .active {
                    ThemeManager.shared.refreshAppIcon(isDark: colorScheme == .dark)
                }
            }
            .onChange(of: appState.isAuthenticated) { _, authenticated in
                if authenticated {
                    appState.executePendingSearchIfNeeded()
                }
            }
        }
    }
}

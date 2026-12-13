import SwiftUI
import Combine
#if canImport(UIKit)
import UIKit
#endif

/// Standalone observable store for the app's accent theme.
@MainActor
public final class ThemeManager: ObservableObject {
    public static let shared = ThemeManager()

    private static let accentDefaultsKey = "musiclab.accentOption"

    @Published public var accentOption: AccentOption = .musicRed

    public init() {
        loadAccent()
    }

    /// Applies the persisted accent so `Theme.accent` is correct before first render.
    public func loadAccent() {
        if let raw = UserDefaults.standard.string(forKey: Self.accentDefaultsKey),
           let option = AccentOption(rawValue: raw) {
            accentOption = option
        } else {
            accentOption = .musicRed
        }
        Theme.currentAccent = accentOption
    }

    /// Selects an accent, applies it app-wide, and persists the choice.
    public func setAccent(_ option: AccentOption) {
        guard option != accentOption else { return }
        accentOption = option
        Theme.currentAccent = option
        UserDefaults.standard.set(option.rawValue, forKey: Self.accentDefaultsKey)
        applyAppIcon(for: option)
    }

    /// Swaps the home screen icon to match the selected accent.
    private func applyAppIcon(for option: AccentOption) {
        #if canImport(UIKit)
        guard UIApplication.shared.supportsAlternateIcons else { return }
        let desired = option.alternateIconName
        guard UIApplication.shared.alternateIconName != desired else { return }
        UIApplication.shared.setAlternateIconName(desired) { error in
            if let error {
                print("[ThemeManager] Failed to change app icon: \(error.localizedDescription)")
            }
        }
        #endif
    }
}

private extension AccentOption {
    /// `nil` means the primary icon (used for the default Music Red theme).
    var alternateIconName: String? {
        switch self {
        case .musicRed: return nil
        case .pride: return "AppIcon-Pride"
        case .blue: return "AppIcon-Blue"
        case .green: return "AppIcon-Green"
        case .purple: return "AppIcon-Purple"
        case .orange: return "AppIcon-Orange"
        case .indigo: return "AppIcon-Indigo"
        }
    }
}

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
    private var isDarkAppearance = true

    public init() {
        #if canImport(UIKit)
        isDarkAppearance = UITraitCollection.current.userInterfaceStyle == .dark
        #endif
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
        if option != accentOption {
            accentOption = option
            Theme.currentAccent = option
            UserDefaults.standard.set(option.rawValue, forKey: Self.accentDefaultsKey)
        }
        applyAppIcon(for: option)
    }

    /// Re-applies the icon when iOS switches between light and dark appearance.
    /// Light mode gets the white-background icon, dark mode the dark-background one.
    public func refreshAppIcon(isDark: Bool) {
        if isDarkAppearance != isDark {
            isDarkAppearance = isDark
        }
        applyAppIcon(for: accentOption)
    }

    /// Swaps the home screen icon to match the selected accent and appearance.
    private func applyAppIcon(for option: AccentOption) {
        #if canImport(UIKit)
        guard UIApplication.shared.supportsAlternateIcons else { return }
        let desired = option.alternateIconName(isDark: isDarkAppearance)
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
    func alternateIconName(isDark: Bool) -> String {
        let base: String
        switch self {
        case .musicRed: base = "AppIcon-MusicRed2"
        case .pride: base = "AppIcon-Pride2"
        case .blue: base = "AppIcon-Blue3"
        case .green: base = "AppIcon-Green2"
        case .purple: base = "AppIcon-Purple2"
        case .orange: base = "AppIcon-Orange2"
        case .indigo: base = "AppIcon-Indigo3"
        }
        return isDark ? base : "\(base)-Light"
    }
}

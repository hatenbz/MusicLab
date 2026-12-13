import SwiftUI
import Combine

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
    }
}

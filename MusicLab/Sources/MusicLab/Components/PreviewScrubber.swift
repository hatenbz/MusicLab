import SwiftUI

/// Draggable progress bar for 30-second previews. Supports tap-to-seek, drag,
/// and VoiceOver adjustable actions.
public struct PreviewScrubber: View {
    public let progress: Double
    public var barHeight: CGFloat = 4
    public var hitHeight: CGFloat = 24
    public let onSeek: (Double) -> Void

    @Environment(\.accentOption) private var accentOption
    @State private var dragProgress: Double? = nil

    public init(
        progress: Double,
        barHeight: CGFloat = 4,
        hitHeight: CGFloat = 24,
        onSeek: @escaping (Double) -> Void
    ) {
        self.progress = progress
        self.barHeight = barHeight
        self.hitHeight = hitHeight
        self.onSeek = onSeek
    }

    private var displayedProgress: Double {
        min(max(dragProgress ?? progress, 0), 1)
    }

    public var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            let clamped = displayedProgress
            let fillWidth = width * clamped
            let knobSize = barHeight * 2.4

            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.primary.opacity(0.12))
                    .frame(height: barHeight)

                if fillWidth > 0 {
                    Capsule()
                        .fill(accentOption.color)
                        .frame(width: fillWidth, height: barHeight)
                }

                if dragProgress != nil {
                    Circle()
                        .fill(accentOption.color)
                        .frame(width: knobSize, height: knobSize)
                        .offset(x: min(max(fillWidth - knobSize / 2, 0), max(width - knobSize, 0)))
                        .shadow(color: .black.opacity(0.18), radius: 3, y: 1)
                }
            }
            .frame(width: width, height: proxy.size.height, alignment: .leading)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        guard width > 0 else { return }
                        dragProgress = min(max(value.location.x / width, 0), 1)
                    }
                    .onEnded { value in
                        guard width > 0 else {
                            dragProgress = nil
                            return
                        }
                        let final = min(max(value.location.x / width, 0), 1)
                        onSeek(final)
                        dragProgress = nil
                    }
            )
        }
        .frame(height: hitHeight)
        .accessibilityElement()
        .accessibilityLabel("Seek preview")
        .accessibilityValue("\(Int((displayedProgress * 100).rounded()))%")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment:
                onSeek(min(displayedProgress + 0.05, 1))
            case .decrement:
                onSeek(max(displayedProgress - 0.05, 0))
            @unknown default:
                break
            }
        }
    }
}

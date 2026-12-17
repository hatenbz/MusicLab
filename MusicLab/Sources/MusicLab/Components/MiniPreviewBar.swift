import SwiftUI

/// Floating mini-bar shown above the tab bar while a 30-second song preview is loaded.
public struct MiniPreviewBar: View {
    public let track: AudioPreviewPlayer.PreviewTrack

    @EnvironmentObject private var previewPlayer: AudioPreviewPlayer
    @Environment(\.accentOption) private var accentOption

    public init(track: AudioPreviewPlayer.PreviewTrack) {
        self.track = track
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: Spacing.sm) {
                artworkThumbnail

                VStack(alignment: .leading, spacing: 2) {
                    Text(track.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(1)

                    HStack(spacing: Spacing.xs) {
                        Text(track.artistName)
                            .lineLimit(1)
                        Text("•")
                        Text("Preview \(timeLabel)")
                            .monospacedDigit()
                    }
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(1)
                }

                Spacer(minLength: Spacing.xs)

                Button {
                    previewPlayer.toggleCurrentPlayback()
                } label: {
                    Group {
                        if previewPlayer.isLoading {
                            ProgressView()
                                .controlSize(.small)
                                .tint(accentOption.color)
                        } else {
                            Image(systemName: previewPlayer.isPlaying ? "pause.fill" : "play.fill")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(accentOption.color)
                                .offset(x: previewPlayer.isPlaying ? 0 : 1)
                        }
                    }
                    .frame(width: 34, height: 34)
                    .background(accentOption.color.opacity(0.14), in: Circle())
                    .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(
                    previewPlayer.isPlaying
                        ? "Pause preview of \(track.title)"
                        : "Play preview of \(track.title)"
                )

                Button {
                    previewPlayer.stop()
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Theme.textSecondary)
                        .frame(width: 28, height: 28)
                        .background(Color.secondary.opacity(0.14), in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close preview player")
            }
            .padding(.horizontal, Spacing.md)
            .padding(.vertical, Spacing.sm)

            GeometryReader { proxy in
                ZStack(alignment: .leading) {
                    Rectangle()
                        .fill(Color.primary.opacity(0.12))
                    Rectangle()
                        .fill(accentOption.color)
                        .frame(width: proxy.size.width * min(max(previewPlayer.progress, 0), 1))
                        .animation(.linear(duration: 0.15), value: previewPlayer.progress)
                }
            }
            .frame(height: 3)
        }
        .clipShape(RoundedRectangle(cornerRadius: CornerRadius.lg, style: .continuous))
        .glassEffect(in: RoundedRectangle(cornerRadius: CornerRadius.lg, style: .continuous))
        .padding(.horizontal, Spacing.md)
    }

    @ViewBuilder
    private var artworkThumbnail: some View {
        if let artworkUrl = track.artworkUrl, let url = URL(string: artworkUrl) {
            AsyncImage(url: url) { phase in
                switch phase {
                case .success(let image):
                    image
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                default:
                    placeholderArtwork
                }
            }
            .frame(width: 38, height: 38)
            .clipShape(RoundedRectangle(cornerRadius: CornerRadius.xs, style: .continuous))
        } else {
            placeholderArtwork
        }
    }

    private var placeholderArtwork: some View {
        RoundedRectangle(cornerRadius: CornerRadius.xs, style: .continuous)
            .fill(Theme.tertiaryBackground)
            .frame(width: 38, height: 38)
            .overlay {
                Image(systemName: "music.note")
                    .font(.caption)
                    .foregroundStyle(Theme.textTertiary)
            }
    }

    private var timeLabel: String {
        let total = previewPlayer.duration > 0 ? previewPlayer.duration : 30
        let elapsed = min(max(previewPlayer.currentTime, 0), total)
        return "\(formatTime(elapsed)) / \(formatTime(total))"
    }

    private func formatTime(_ seconds: TimeInterval) -> String {
        let clamped = max(0, Int(seconds.rounded(.down)))
        let mins = clamped / 60
        let secs = clamped % 60
        return String(format: "%d:%02d", mins, secs)
    }
}

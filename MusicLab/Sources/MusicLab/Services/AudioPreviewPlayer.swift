import Foundation
import Combine
#if canImport(AVFoundation) && !os(Linux)
@preconcurrency import AVFoundation
#endif

/// Manages single-stream playback of Apple Music's public 30-second previews.
@MainActor
public final class AudioPreviewPlayer: ObservableObject {
    public struct PreviewTrack: Equatable, Sendable {
        public let id: String
        public let title: String
        public let artistName: String
        public let artworkUrl: String?
        public let url: URL

        public init(
            id: String,
            title: String,
            artistName: String,
            artworkUrl: String?,
            url: URL
        ) {
            self.id = id
            self.title = title
            self.artistName = artistName
            self.artworkUrl = artworkUrl
            self.url = url
        }
    }

    @Published public private(set) var currentTrack: PreviewTrack? = nil
    @Published public private(set) var isPlaying: Bool = false
    @Published public private(set) var isLoading: Bool = false
    @Published public private(set) var progress: Double = 0
    @Published public private(set) var currentTime: TimeInterval = 0
    @Published public private(set) var duration: TimeInterval = 30
    @Published public var lastErrorMessage: String? = nil
    /// Detail page currently on screen in the Search tab (song, album, playlist, artist).
    @Published public private(set) var visibleDetailPageId: String? = nil
    /// Detail page the active preview was started from; the mini player stays
    /// hidden until the user leaves this page.
    @Published public private(set) var previewOriginPageId: String? = nil

    public func updateVisibleDetailPage(_ pageId: String?) {
        if visibleDetailPageId != pageId {
            visibleDetailPageId = pageId
        }
    }

    #if canImport(AVFoundation) && !os(Linux)
    private var player: AVPlayer?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var failedObserver: NSObjectProtocol?
    private var statusObservation: NSKeyValueObservation?
    private var isSeeking: Bool = false
    private var seekGeneration: Int = 0
    #endif

    public init() {}

    public func isCurrent(id: String) -> Bool {
        currentTrack?.id == id
    }

    public func isPlaying(id: String) -> Bool {
        currentTrack?.id == id && isPlaying
    }

    public func isLoading(id: String) -> Bool {
        currentTrack?.id == id && isLoading
    }

    public func togglePlay(
        id: String,
        title: String,
        artistName: String,
        artworkUrl: String? = nil,
        previewUrlString: String?
    ) {
        if currentTrack?.id == id {
            toggleCurrentPlayback()
            return
        }

        guard let previewUrlString,
              let url = URL(string: previewUrlString) else {
            lastErrorMessage = "No preview available for this track."
            return
        }

        play(track: PreviewTrack(
            id: id,
            title: title,
            artistName: artistName,
            artworkUrl: artworkUrl,
            url: url
        ))
    }

    public func toggleCurrentPlayback() {
        #if canImport(AVFoundation) && !os(Linux)
        guard let player else { return }
        if isPlaying {
            player.pause()
            isPlaying = false
        } else {
            configureAudioSession(active: true)
            if progress >= 0.99 {
                seek(toTime: 0)
            }
            player.play()
            isPlaying = true
        }
        #endif
    }

    /// Jump to a normalized position (0...1) in the current preview.
    public func seek(toProgress newProgress: Double) {
        let clamped = min(max(newProgress, 0), 1)
        let total = duration > 0 ? duration : 30
        seek(toTime: clamped * total)
    }

    /// Jump to an absolute time in seconds within the current preview.
    public func seek(toTime time: TimeInterval) {
        let total = duration > 0 ? duration : 30
        let clamped = min(max(time, 0), total)
        currentTime = clamped
        progress = total > 0 ? min(max(clamped / total, 0), 1) : 0
        #if canImport(AVFoundation) && !os(Linux)
        guard let player else { return }
        seekGeneration += 1
        let generation = seekGeneration
        isSeeking = true
        let target = CMTime(seconds: clamped, preferredTimescale: 600)
        player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.seekGeneration == generation else { return }
                self.isSeeking = false
            }
        }
        #endif
    }

    public func stop() {
        #if canImport(AVFoundation) && !os(Linux)
        cleanupObservers()
        player?.pause()
        player = nil
        isSeeking = false
        seekGeneration += 1
        configureAudioSession(active: false)
        #endif
        currentTrack = nil
        previewOriginPageId = nil
        isPlaying = false
        isLoading = false
        progress = 0
        currentTime = 0
        duration = 30
    }

    private func play(track: PreviewTrack) {
        #if canImport(AVFoundation) && !os(Linux)
        cleanupObservers()
        player?.pause()
        player = nil

        lastErrorMessage = nil
        currentTrack = track
        previewOriginPageId = visibleDetailPageId
        isLoading = true
        isPlaying = true
        progress = 0
        currentTime = 0
        duration = 30
        isSeeking = false
        seekGeneration += 1

        configureAudioSession(active: true)

        let item = AVPlayerItem(url: track.url)
        let newPlayer = AVPlayer(playerItem: item)
        newPlayer.automaticallyWaitsToMinimizeStalling = true
        self.player = newPlayer

        let activeTrackId = track.id

        statusObservation = item.observe(\.status, options: [.initial, .new]) { [weak self] observedItem, _ in
            let rawStatus = observedItem.status.rawValue
            let loadedSeconds = CMTimeGetSeconds(observedItem.duration)
            let errorText = observedItem.error?.localizedDescription
            Task { @MainActor [weak self] in
                guard let self, self.currentTrack?.id == activeTrackId else { return }
                if rawStatus == AVPlayerItem.Status.readyToPlay.rawValue {
                    self.isLoading = false
                    if loadedSeconds.isFinite && loadedSeconds > 0 {
                        self.duration = loadedSeconds
                    }
                } else if rawStatus == AVPlayerItem.Status.failed.rawValue {
                    self.lastErrorMessage = errorText ?? "Couldn't play preview."
                    self.stop()
                }
            }
        }

        let interval = CMTime(seconds: 0.15, preferredTimescale: 600)
        timeObserver = newPlayer.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] cmTime in
            let elapsed = CMTimeGetSeconds(cmTime)
            Task { @MainActor [weak self] in
                guard let self, self.currentTrack?.id == activeTrackId else { return }
                guard !self.isSeeking else { return }
                guard elapsed.isFinite && elapsed >= 0 else { return }
                if elapsed > 0.02 {
                    self.isLoading = false
                }
                self.currentTime = elapsed
                let total = max(self.duration, 1)
                self.progress = min(max(elapsed / total, 0), 1)
            }
        }

        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.currentTrack?.id == activeTrackId else { return }
                self.stop()
            }
        }

        failedObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.currentTrack?.id == activeTrackId else { return }
                self.lastErrorMessage = "Preview playback failed."
                self.stop()
            }
        }

        newPlayer.play()
        #else
        lastErrorMessage = "Audio preview isn't supported in this build."
        #endif
    }

    #if canImport(AVFoundation) && !os(Linux)
    private func cleanupObservers() {
        statusObservation?.invalidate()
        statusObservation = nil
        if let timeObserver, let player {
            player.removeTimeObserver(timeObserver)
        }
        timeObserver = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        endObserver = nil
        if let failedObserver {
            NotificationCenter.default.removeObserver(failedObserver)
        }
        failedObserver = nil
    }

    private func configureAudioSession(active: Bool) {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        do {
            if active {
                try session.setCategory(.playback, mode: .default)
                try session.setActive(true)
            } else {
                try session.setActive(false, options: [.notifyOthersOnDeactivation])
            }
        } catch {
            // Non-fatal; playback may still succeed depending on system audio route.
        }
        #endif
    }
    #endif
}

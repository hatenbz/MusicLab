import ActivityKit
import Foundation

/// Shared between the app (which starts and updates the activity) and the
/// widget extension (which renders it in the Dynamic Island and Lock Screen).
public struct DownloadActivityAttributes: ActivityAttributes {
    public enum Phase: String, Codable, Hashable, Sendable {
        case downloading
        case processing
        case waiting
        case verifying
        case completed
        case failed

        public var label: String {
            switch self {
            case .downloading: return "Downloading"
            case .processing: return "Processing Audio"
            case .waiting: return "Queued"
            case .verifying: return "Finalizing"
            case .completed: return "Complete"
            case .failed: return "Failed"
            }
        }

        public var symbol: String {
            switch self {
            case .downloading: return "arrow.down.circle.fill"
            case .processing: return "gearshape.2.fill"
            case .waiting: return "clock.fill"
            case .verifying: return "checkmark.shield.fill"
            case .completed: return "checkmark.circle.fill"
            case .failed: return "exclamationmark.triangle.fill"
            }
        }
    }

    public struct ContentState: Codable, Hashable, Sendable {
        public var phase: Phase
        /// Title of the primary active job, or the just-finished job.
        public var title: String
        /// Artist or item subtitle when known.
        public var subtitle: String
        /// Progress/ETA/speed summary, e.g. "42% · 1.2 MB/s · 2m left".
        public var detail: String
        /// 0...1 when the primary job has a known percentage.
        public var progress: Double?
        /// Number of active jobs in the queue.
        public var activeCount: Int
        /// Server name of the job shown, used when retrying a failed job.
        public var jobName: String?
        /// Server ID of the job shown, used by the Cancel button.
        public var jobId: String?
        /// Original Apple Music URL, used by the Retry button.
        public var jobUrl: String?
        /// Artwork URL to carry over when retrying a failed job.
        public var artworkUrl: String?
        /// Destination override used when retrying a failed job.
        public var destinationId: String?

        public init(
            phase: Phase,
            title: String,
            subtitle: String = "",
            detail: String,
            progress: Double? = nil,
            activeCount: Int = 1,
            jobName: String? = nil,
            jobId: String? = nil,
            jobUrl: String? = nil,
            artworkUrl: String? = nil,
            destinationId: String? = nil
        ) {
            self.phase = phase
            self.title = title
            self.subtitle = subtitle
            self.detail = detail
            self.progress = progress
            self.activeCount = activeCount
            self.jobName = jobName
            self.jobId = jobId
            self.jobUrl = jobUrl
            self.artworkUrl = artworkUrl
            self.destinationId = destinationId
        }
    }

    public var startedAt: Date

    public init(startedAt: Date = Date()) {
        self.startedAt = startedAt
    }
}

/**
 * ListenBrainz Labs dataset hoster client:
 *   - similar-recordings/json (recording similarity)
 *   - apple-music-id-from-mbid/json (recording MBID -> Apple Music track id)
 *   - apple-music-id-from-metadata/json (artist/release/track -> Apple track id)
 */

import { config } from '../config.js';
import { fetchWithNetRetry, isUuid, parseRetryAfter } from './util.js';

export const DEFAULT_SIMILAR_ALGORITHM =
  'session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30_top_n_listeners_1000';

const LABS_TIMEOUT_MS = 25000;
const DEFAULT_RATE_LIMIT_SECONDS = 60;

export class LabsError extends Error {
  constructor(code, message, { status = null, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = 'LabsError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function labsBase() {
  return config.discovery.labsUrl.replace(/\/+$/, '');
}

async function labsGetJson(path, params, { fetchImpl = fetch } = {}) {
  const query = params instanceof URLSearchParams ? params.toString() : new URLSearchParams(params || {}).toString();
  const url = `${labsBase()}${path}${query ? `?${query}` : ''}`;

  let res;
  try {
    res = await fetchWithNetRetry(fetchImpl, url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(LABS_TIMEOUT_MS)
    });
  } catch {
    throw new LabsError('LABS_UNAVAILABLE', 'Could not reach ListenBrainz Labs.');
  }

  if (res.status === 429) {
    const retryAfterSeconds = parseRetryAfter(res) ?? DEFAULT_RATE_LIMIT_SECONDS;
    throw new LabsError('LABS_RATE_LIMITED', 'ListenBrainz Labs rate limit reached.', {
      status: 429,
      retryAfterSeconds
    });
  }
  if (res.status === 400) {
    throw new LabsError('LABS_BAD_REQUEST', 'ListenBrainz Labs rejected the request.', { status: 400 });
  }
  if (!res.ok) {
    throw new LabsError('LABS_UNAVAILABLE', `ListenBrainz Labs request failed (${res.status}).`, {
      status: res.status
    });
  }

  try {
    return await res.json();
  } catch {
    throw new LabsError('LABS_UNAVAILABLE', 'ListenBrainz Labs returned invalid JSON.');
  }
}

/**
 * Find recordings similar to the given recording MBIDs.
 * @returns {Promise<Array<{
 *   recordingMbid: string, recordingName: string, artistName: string,
 *   artistMbids: string[], releaseName: string, releaseMbid: string|null,
 *   caaId: number|null, caaReleaseMbid: string|null, score: number, referenceMbid: string|null
 * }>>}
 */
export async function similarRecordings(
  recordingMbids,
  { algorithm = config.discovery.similarAlgorithm || DEFAULT_SIMILAR_ALGORITHM, fetchImpl = fetch } = {}
) {
  const inputs = Array.isArray(recordingMbids) ? recordingMbids : [recordingMbids];
  const mbids = [...new Set(inputs.map((id) => String(id ?? '').trim()).filter(isUuid))];
  if (mbids.length === 0) return [];

  const params = new URLSearchParams();
  for (const id of mbids) params.append('recording_mbids', id);
  params.set('algorithm', algorithm);

  const data = await labsGetJson('/similar-recordings/json', params, { fetchImpl });
  if (!Array.isArray(data)) return [];

  return data
    .filter((item) => item && typeof item === 'object' && isUuid(item.recording_mbid))
    .map((item) => {
      const artistMbids = Array.isArray(item.artist_credit_mbids)
        ? item.artist_credit_mbids.map(String)
        : Array.isArray(item['[artist_credit_mbids]'])
          ? item['[artist_credit_mbids]'].map(String)
          : [];
      const score = Number(item.score);
      return {
        recordingMbid: String(item.recording_mbid),
        recordingName: typeof item.recording_name === 'string' ? item.recording_name : '',
        artistName: typeof item.artist_credit_name === 'string' ? item.artist_credit_name : '',
        artistMbids,
        releaseName: typeof item.release_name === 'string' ? item.release_name : '',
        releaseMbid: isUuid(item.release_mbid) ? String(item.release_mbid) : null,
        caaId: item.caa_id ?? null,
        caaReleaseMbid: isUuid(item.caa_release_mbid) ? String(item.caa_release_mbid) : null,
        score: Number.isFinite(score) ? score : 0,
        referenceMbid: isUuid(item.reference_mbid) ? String(item.reference_mbid) : null
      };
    });
}

function normalizeAppleLookup(data) {
  if (!Array.isArray(data)) return { trackIds: [] };
  const entry = data.find((item) => item && typeof item === 'object');
  if (!entry) return { trackIds: [] };
  const trackIds = Array.isArray(entry.apple_music_track_ids)
    ? entry.apple_music_track_ids.map((id) => String(id ?? '').trim()).filter(Boolean)
    : [];
  return {
    trackIds: [...new Set(trackIds)],
    artistName: typeof entry.artist_name === 'string' ? entry.artist_name : null,
    trackName: typeof entry.track_name === 'string' ? entry.track_name : null,
    releaseName: typeof entry.release_name === 'string' ? entry.release_name : null
  };
}

/** Resolve a recording MBID to Apple Music track ids via ListenBrainz Labs. */
export async function appleMusicIdFromMbid(recordingMbid, { fetchImpl = fetch } = {}) {
  if (!isUuid(recordingMbid)) return { trackIds: [] };
  const params = new URLSearchParams({ recording_mbid: String(recordingMbid).trim() });
  const data = await labsGetJson('/apple-music-id-from-mbid/json', params, { fetchImpl });
  return normalizeAppleLookup(data);
}

/** Resolve artist/track/release metadata to Apple Music track ids (MBID fallback). */
export async function appleMusicIdFromMetadata(
  { artistName, trackName, releaseName } = {},
  { fetchImpl = fetch } = {}
) {
  const artist = typeof artistName === 'string' ? artistName.trim() : '';
  const track = typeof trackName === 'string' ? trackName.trim() : '';
  const release = typeof releaseName === 'string' ? releaseName.trim() : '';
  if (!artist || !track || !release) return { trackIds: [] };

  const params = new URLSearchParams({
    artist_name: artist,
    track_name: track,
    release_name: release
  });
  const data = await labsGetJson('/apple-music-id-from-metadata/json', params, { fetchImpl });
  return normalizeAppleLookup(data);
}

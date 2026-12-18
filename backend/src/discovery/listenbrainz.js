/**
 * ListenBrainz API client for discovery:
 *   - GET /1/validate-token
 *   - POST /1/submit-listens (import batches, max 1000 listens)
 *   - GET /1/user/{username}/listens (recent listens for recommendations)
 */

import { config } from '../config.js';
import { chunkArray, fetchWithNetRetry, parseRetryAfter, safeMessageFromBody, sleep } from './util.js';

const MAX_LISTENS_PER_REQUEST = 1000;
const VALIDATE_TIMEOUT_MS = 8000;
const SUBMIT_TIMEOUT_MS = 20000;
const LISTENS_TIMEOUT_MS = 10000;
const LOOKUP_TIMEOUT_MS = 8000;
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;
const DEFAULT_RATE_LIMIT_SECONDS = 60;

export class ListenBrainzError extends Error {
  constructor(code, message, { status = null, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = 'ListenBrainzError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function apiBase() {
  return config.discovery.listenbrainzUrl.replace(/\/+$/, '');
}

function authHeaders(token) {
  return {
    Accept: 'application/json',
    Authorization: `Token ${token}`
  };
}

/** Validate a ListenBrainz user token. Returns { valid, userName }. */
export async function validateToken(token, { fetchImpl = fetch } = {}) {
  if (typeof token !== 'string' || !token.trim()) {
    return { valid: false, userName: null };
  }
  let res;
  try {
    res = await fetchWithNetRetry(fetchImpl, `${apiBase()}/1/validate-token`, {
      headers: authHeaders(token.trim()),
      signal: AbortSignal.timeout(VALIDATE_TIMEOUT_MS)
    });
  } catch {
    throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', 'Could not reach ListenBrainz.');
  }

  if (res.status === 429) {
    const retryAfterSeconds = parseRetryAfter(res) ?? DEFAULT_RATE_LIMIT_SECONDS;
    throw new ListenBrainzError('LISTENBRAINZ_RATE_LIMITED', 'ListenBrainz rate limit reached.', {
      status: 429,
      retryAfterSeconds
    });
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new ListenBrainzError('INVALID_LISTENBRAINZ_TOKEN', 'ListenBrainz rejected this token.', {
      status: res.status
    });
  }
  if (!res.ok) {
    throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', `ListenBrainz validation failed (${res.status}).`, {
      status: res.status
    });
  }

  let body;
  try {
    body = await res.json();
  } catch {
    throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', 'ListenBrainz returned invalid JSON.');
  }
  const valid = body?.valid === true;
  if (!valid) return { valid: false, userName: null };
  const userName = typeof body?.user_name === 'string' && body.user_name.trim() ? body.user_name.trim() : null;
  if (!userName) {
    throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', 'ListenBrainz returned an invalid validation response.');
  }
  return { valid: true, userName };
}

async function readErrorText(res) {
  try {
    const raw = await res.text();
    return safeMessageFromBody(raw, 'ListenBrainz rejected this listen.');
  } catch {
    return 'ListenBrainz rejected this listen.';
  }
}

async function submitChunk(token, chunk, fetchImpl, accepted, rejected) {
  let attempt = 0;
  for (;;) {
    let res;
    try {
      res = await fetchImpl(`${apiBase()}/1/submit-listens`, {
        method: 'POST',
        headers: {
          ...authHeaders(token),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ listen_type: 'import', payload: chunk }),
        signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS)
      });
    } catch {
      throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', 'Could not reach ListenBrainz.');
    }

    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfter(res);
      if (attempt >= MAX_RATE_LIMIT_RETRIES) {
        throw new ListenBrainzError('LISTENBRAINZ_RATE_LIMITED', 'ListenBrainz rate limit reached.', {
          status: 429,
          retryAfterSeconds: retryAfterSeconds ?? DEFAULT_RATE_LIMIT_SECONDS
        });
      }
      const waitSeconds = Math.min(Math.max(retryAfterSeconds ?? 1, 0), MAX_RATE_LIMIT_WAIT_SECONDS);
      attempt += 1;
      await sleep(waitSeconds * 1000);
      continue;
    }

    if (res.status === 401 || res.status === 403) {
      const bodyMessage = await readErrorText(res);
      if (/verified\s+email|verify\s+your\s+email/i.test(bodyMessage)) {
        throw new ListenBrainzError(
          'LISTENBRAINZ_EMAIL_UNVERIFIED',
          'Verify your MetaBrainz email address before syncing listens to ListenBrainz.',
          { status: res.status }
        );
      }
      throw new ListenBrainzError('INVALID_LISTENBRAINZ_TOKEN', 'ListenBrainz rejected this token.', {
        status: res.status
      });
    }

    if (res.status === 400) {
      if (chunk.length <= 1) {
        const message = await readErrorText(res);
        rejected.push({ listen: chunk[0], status: 400, message });
        return;
      }
      // A malformed listen poisons the whole batch — split to isolate it.
      const mid = Math.floor(chunk.length / 2);
      await submitChunk(token, chunk.slice(0, mid), fetchImpl, accepted, rejected);
      await submitChunk(token, chunk.slice(mid), fetchImpl, accepted, rejected);
      return;
    }

    if (!res.ok) {
      throw new ListenBrainzError(
        res.status >= 500 ? 'LISTENBRAINZ_UNAVAILABLE' : 'LISTENBRAINZ_BAD_REQUEST',
        `ListenBrainz submit failed (${res.status}).`,
        { status: res.status }
      );
    }

    accepted.push(...chunk);
    return;
  }
}

/**
 * Submit listens as an import batch, chunked to ListenBrainz's 1000-listen limit.
 * Splits a batch on 400 to isolate invalid listens; retries 429 with server hint.
 * @returns {Promise<{ accepted: object[], rejected: Array<{ listen: object, status: number, message: string }> }>}
 */
export async function submitListens(token, listens, { fetchImpl = fetch, maxBatchSize = MAX_LISTENS_PER_REQUEST } = {}) {
  if (typeof token !== 'string' || !token.trim()) {
    throw new ListenBrainzError('INVALID_LISTENBRAINZ_TOKEN', 'A ListenBrainz token is required.');
  }
  if (!Array.isArray(listens) || listens.length === 0) {
    return { accepted: [], rejected: [] };
  }

  const batchSize = Math.min(Math.max(1, Math.floor(maxBatchSize)), MAX_LISTENS_PER_REQUEST);
  const accepted = [];
  const rejected = [];
  const cleanToken = token.trim();
  for (const chunk of chunkArray(listens, batchSize)) {
    await submitChunk(cleanToken, chunk, fetchImpl, accepted, rejected);
  }
  return { accepted, rejected };
}

/**
 * Resolve track metadata to a MusicBrainz recording MBID via ListenBrainz's
 * metadata lookup. Returns null when ListenBrainz has no match or the lookup
 * fails (this is an enrichment fallback and must never fail recommendations).
 * @returns {Promise<{ recordingMbid: string, artistName: string|null, trackName: string|null, releaseName: string|null } | null>}
 */
export async function lookupRecordingMetadata(
  { artistName, trackName, releaseName } = {},
  { token = null, fetchImpl = fetch } = {}
) {
  const artist = typeof artistName === 'string' ? artistName.trim() : '';
  const track = typeof trackName === 'string' ? trackName.trim() : '';
  if (!artist || !track) return null;
  if (typeof token !== 'string' || !token.trim()) return null;

  const params = new URLSearchParams({ artist_name: artist, recording_name: track });
  const release = typeof releaseName === 'string' ? releaseName.trim() : '';
  if (release) params.set('release_name', release);

  let res;
  try {
    res = await fetchImpl(`${apiBase()}/1/metadata/lookup/?${params.toString()}`, {
      headers: { Accept: 'application/json', ...authHeaders(token.trim()) },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;

  let body;
  try {
    body = await res.json();
  } catch {
    return null;
  }
  const mbid = typeof body?.recording_mbid === 'string' ? body.recording_mbid.trim() : '';
  if (!mbid) return null;
  return {
    recordingMbid: mbid,
    artistName: typeof body.artist_credit_name === 'string' ? body.artist_credit_name : null,
    trackName: typeof body.recording_name === 'string' ? body.recording_name : null,
    releaseName: typeof body.release_name === 'string' ? body.release_name : null
  };
}

/**
 * Fetch the most recent listens for a ListenBrainz user.
 * Pass a token when available; the endpoint is otherwise public.
 */
export async function fetchUserListens(username, { token = null, count = 100, fetchImpl = fetch } = {}) {
  if (typeof username !== 'string' || !username.trim()) return [];
  const safeCount = Math.min(Math.max(1, Math.floor(Number(count) || 100)), 1000);
  const params = new URLSearchParams({ count: String(safeCount) });
  const headers = { Accept: 'application/json' };
  if (typeof token === 'string' && token.trim()) {
    headers.Authorization = `Token ${token.trim()}`;
  }

  let res;
  try {
    res = await fetchWithNetRetry(
      fetchImpl,
      `${apiBase()}/1/user/${encodeURIComponent(username.trim())}/listens?${params.toString()}`,
      { headers, signal: AbortSignal.timeout(LISTENS_TIMEOUT_MS) }
    );
  } catch {
    throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', 'Could not reach ListenBrainz.');
  }

  if (res.status === 404) {
    return [];
  }
  if (res.status === 429) {
    const retryAfterSeconds = parseRetryAfter(res) ?? DEFAULT_RATE_LIMIT_SECONDS;
    throw new ListenBrainzError('LISTENBRAINZ_RATE_LIMITED', 'ListenBrainz rate limit reached.', {
      status: 429,
      retryAfterSeconds
    });
  }
  if (res.status === 401 || res.status === 403) {
    throw new ListenBrainzError('INVALID_LISTENBRAINZ_TOKEN', 'ListenBrainz rejected this token.', {
      status: res.status
    });
  }
  if (!res.ok) {
    throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', `ListenBrainz listens failed (${res.status}).`, {
      status: res.status
    });
  }

  let body;
  try {
    body = await res.json();
  } catch {
    throw new ListenBrainzError('LISTENBRAINZ_UNAVAILABLE', 'ListenBrainz returned invalid JSON.');
  }
  const listens = body?.payload?.listens;
  return Array.isArray(listens) ? listens : [];
}

/**
 * Navidrome client for discovery:
 *   - Native API login (POST /auth/login) -> rotating JWT via X-ND-Authorization
 *   - Native API scrobbles (GET /api/scrobble) for listening history
 *   - Subsonic getSong.view for media metadata (including recording MBID)
 *
 * The Navidrome base URL is server-side configuration only; callers pass
 * per-user credentials but never a URL.
 */

import { createHash, randomBytes } from 'crypto';
import { config } from '../config.js';
import { isUuid, parseRetryAfter, stripBearer } from './util.js';

const TOKEN_TTL_MS = 48 * 60 * 60 * 1000;
const LOGIN_TIMEOUT_MS = 8000;
const REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_RATE_LIMIT_SECONDS = 60;

export class NavidromeError extends Error {
  constructor(code, message, { status = null, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = 'NavidromeError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const tokenCache = new Map(); // key -> { token, expiresAt }
const loginInFlight = new Map(); // key -> Promise<token>
const rateLimitUntil = new Map(); // key -> epoch ms

function resolveBaseUrl(baseUrl) {
  return String(baseUrl || config.discovery.navidromeUrl).trim().replace(/\/+$/, '');
}

function credentialKey({ username, password, baseUrl }) {
  return `${resolveBaseUrl(baseUrl)}|${username}|${createHash('sha256').update(String(password)).digest('hex')}`;
}

export function invalidateNavidromeToken(creds) {
  if (!creds?.username || !creds?.password) return;
  tokenCache.delete(credentialKey(creds));
}

/** Clear all in-memory caches (tests). */
export function resetNavidromeClientCache() {
  tokenCache.clear();
  loginInFlight.clear();
  rateLimitUntil.clear();
}

async function doLogin({ username, password, baseUrl, fetchImpl }) {
  const key = credentialKey({ username, password, baseUrl });
  const blockedUntil = rateLimitUntil.get(key) ?? 0;
  if (blockedUntil > Date.now()) {
    const retryAfterSeconds = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000));
    throw new NavidromeError('NAVIDROME_RATE_LIMITED', 'Navidrome login is rate limited.', {
      status: 429,
      retryAfterSeconds
    });
  }

  const inflight = loginInFlight.get(key);
  if (inflight) return inflight;

  const promise = (async () => {
    let res;
    try {
      res = await fetchImpl(`${resolveBaseUrl(baseUrl)}/auth/login`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS)
      });
    } catch {
      throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Could not reach Navidrome.');
    }

    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfter(res) ?? DEFAULT_RATE_LIMIT_SECONDS;
      rateLimitUntil.set(key, Date.now() + retryAfterSeconds * 1000);
      throw new NavidromeError('NAVIDROME_RATE_LIMITED', 'Navidrome login is rate limited.', {
        status: 429,
        retryAfterSeconds
      });
    }
    if (res.status === 401 || res.status === 403) {
      throw new NavidromeError('INVALID_NAVIDROME_CREDENTIALS', 'Navidrome rejected these credentials.', {
        status: res.status
      });
    }
    if (!res.ok) {
      throw new NavidromeError(
        'NAVIDROME_UNAVAILABLE',
        `Navidrome login failed with status ${res.status}.`,
        { status: res.status }
      );
    }

    let body;
    try {
      body = await res.json();
    } catch {
      throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Navidrome returned an invalid login response.', {
        status: res.status
      });
    }
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token) {
      throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Navidrome did not return an auth token.', {
        status: res.status
      });
    }

    tokenCache.set(key, { token, expiresAt: Date.now() + TOKEN_TTL_MS });
    rateLimitUntil.delete(key);
    return token;
  })();

  loginInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    loginInFlight.delete(key);
  }
}

async function getToken(creds, fetchImpl) {
  const key = credentialKey(creds);
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  return doLogin({ ...creds, fetchImpl });
}

/** Verify credentials by logging in (also warms the token cache). */
export async function verifyNavidromeCredentials({ username, password, baseUrl = null, fetchImpl = fetch }) {
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password.length) {
    throw new NavidromeError('INVALID_NAVIDROME_CREDENTIALS', 'Navidrome username and password are required.');
  }
  await doLogin({ username: username.trim(), password, baseUrl, fetchImpl });
  return true;
}

async function nativeFetch(creds, pathWithQuery, { fetchImpl, method = 'GET', body } = {}) {
  const attempt = async (token) =>
    fetchImpl(`${resolveBaseUrl(creds.baseUrl)}${pathWithQuery}`, {
      method,
      headers: {
        Accept: 'application/json',
        'X-ND-Authorization': `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

  let token = await getToken(creds, fetchImpl);
  let res;
  try {
    res = await attempt(token);
  } catch {
    throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Could not reach Navidrome.');
  }

  if (res.status === 401) {
    // Token rotated/expired: re-login once and retry the request.
    invalidateNavidromeToken(creds);
    token = await doLogin({ username: creds.username, password: creds.password, baseUrl: creds.baseUrl, fetchImpl });
    try {
      res = await attempt(token);
    } catch {
      throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Could not reach Navidrome.');
    }
    if (res.status === 401 || res.status === 403) {
      throw new NavidromeError('INVALID_NAVIDROME_CREDENTIALS', 'Navidrome rejected these credentials.', {
        status: res.status
      });
    }
  }

  if (res.status === 404) {
    throw new NavidromeError('NAVIDROME_UNSUPPORTED', 'This Navidrome server does not expose the scrobble API.', {
      status: 404
    });
  }
  if (res.status === 429) {
    const retryAfterSeconds = parseRetryAfter(res) ?? DEFAULT_RATE_LIMIT_SECONDS;
    throw new NavidromeError('NAVIDROME_RATE_LIMITED', 'Navidrome rate limit reached.', {
      status: 429,
      retryAfterSeconds
    });
  }
  if (res.status === 401 || res.status === 403) {
    throw new NavidromeError('INVALID_NAVIDROME_CREDENTIALS', 'Navidrome rejected these credentials.', {
      status: res.status
    });
  }
  if (!res.ok) {
    throw new NavidromeError('NAVIDROME_UNAVAILABLE', `Navidrome request failed with status ${res.status}.`, {
      status: res.status
    });
  }

  const rotated = stripBearer(res.headers.get('x-nd-authorization'));
  if (rotated) {
    tokenCache.set(credentialKey(creds), { token: rotated, expiresAt: Date.now() + TOKEN_TTL_MS });
  }

  try {
    const data = await res.json();
    return { data, headers: res.headers };
  } catch {
    throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Navidrome returned invalid JSON.', {
      status: res.status
    });
  }
}

/**
 * Fetch one page of Navidrome scrobbles, ordered by submission_time ASC.
 * `from` / `to` are unix seconds (inclusive); `start` / `end` are the REST
 * pagination slice.
 */
export async function fetchScrobblePage({
  username,
  password,
  baseUrl = null,
  from = null,
  to = null,
  start = null,
  end = null,
  includeTotal = false,
  fetchImpl = fetch
}) {
  const params = new URLSearchParams();
  if (from != null) params.set('from', String(Math.floor(Number(from))));
  if (to != null) params.set('to', String(Math.floor(Number(to))));
  params.set('_sort', 'submission_time');
  params.set('_order', 'ASC');
  if (start != null) params.set('_start', String(Math.max(0, Math.floor(Number(start)))));
  if (end != null) params.set('_end', String(Math.max(0, Math.floor(Number(end)))));

  const { data, headers } = await nativeFetch(
    { username, password, baseUrl },
    `/api/scrobble?${params.toString()}`,
    { fetchImpl }
  );
  if (!Array.isArray(data)) {
    throw new NavidromeError('NAVIDROME_UNSUPPORTED', 'Navidrome returned an unexpected scrobble response.');
  }

  const scrobbles = data
    .map((row) => ({
      id: row?.id != null ? String(row.id) : null,
      mediaFileId: typeof row?.mediaFileId === 'string' ? row.mediaFileId : String(row?.mediaFileId ?? ''),
      submissionTime: Number(row?.submissionTime)
    }))
    .filter((row) => row.mediaFileId && Number.isFinite(row.submissionTime) && row.submissionTime > 0);

  if (!includeTotal) return scrobbles;
  const rawTotal = headers?.get?.('x-total-count');
  const total = rawTotal != null && rawTotal !== '' && Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : null;
  return { scrobbles, total };
}

/**
 * Fetch one paginated slice of Navidrome's native `/api/song` or `/api/album`
 * endpoint for building the user's "Already in Library" index.
 */
export async function fetchLibraryPage({
  username,
  password,
  baseUrl = null,
  resource = 'song',
  start = 0,
  end = 500,
  fetchImpl = fetch
}) {
  const endpoint = resource === 'album' ? '/api/album' : '/api/song';
  const params = new URLSearchParams({
    _start: String(Math.max(0, Math.floor(Number(start)))),
    _end: String(Math.max(1, Math.floor(Number(end)))),
    _sort: resource === 'album' ? 'name' : 'title',
    _order: 'ASC'
  });
  const { data, headers } = await nativeFetch(
    { username, password, baseUrl },
    `${endpoint}?${params.toString()}`,
    { fetchImpl }
  );
  if (!Array.isArray(data)) {
    throw new NavidromeError('NAVIDROME_UNSUPPORTED', `Navidrome returned an unexpected ${resource} list.`);
  }
  const rawTotal = headers?.get?.('x-total-count');
  const total = rawTotal != null && rawTotal !== '' && Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : null;
  return { items: data, total };
}

/**
 * Fetch song metadata from Navidrome via Subsonic getSong.view.
 * Returns null when the song is missing; throws NavidromeError otherwise.
 */
export async function fetchSongMetadata({ username, password, baseUrl = null, mediaFileId, fetchImpl = fetch }) {
  if (!mediaFileId) return null;
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password.length) {
    throw new NavidromeError('INVALID_NAVIDROME_CREDENTIALS', 'Navidrome username and password are required.');
  }

  const salt = randomBytes(6).toString('hex');
  const token = createHash('md5').update(password + salt).digest('hex');
  const params = new URLSearchParams({
    u: username.trim(),
    t: token,
    s: salt,
    v: '1.16.1',
    c: 'musiclab',
    f: 'json',
    id: mediaFileId
  });

  let res;
  try {
    res = await fetchImpl(`${resolveBaseUrl(baseUrl)}/rest/getSong.view?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch {
    throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Could not reach Navidrome.');
  }

  if (res.status === 429) {
    const retryAfterSeconds = parseRetryAfter(res) ?? DEFAULT_RATE_LIMIT_SECONDS;
    throw new NavidromeError('NAVIDROME_RATE_LIMITED', 'Navidrome rate limit reached.', {
      status: 429,
      retryAfterSeconds
    });
  }
  if (res.status === 401 || res.status === 403) {
    throw new NavidromeError('INVALID_NAVIDROME_CREDENTIALS', 'Navidrome rejected these credentials.', {
      status: res.status
    });
  }
  if (!res.ok) {
    throw new NavidromeError('NAVIDROME_UNAVAILABLE', `Navidrome metadata lookup failed (${res.status}).`, {
      status: res.status
    });
  }

  let body;
  try {
    body = await res.json();
  } catch {
    throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Navidrome returned invalid JSON.');
  }
  const sub = body?.['subsonic-response'];
  if (!sub || typeof sub !== 'object') {
    throw new NavidromeError('NAVIDROME_UNAVAILABLE', 'Navidrome returned an unexpected metadata response.');
  }
  if (sub.status !== 'ok') {
    const code = Number(sub.error?.code);
    if (code === 40) {
      throw new NavidromeError('INVALID_NAVIDROME_CREDENTIALS', 'Navidrome rejected these credentials.');
    }
    if (code === 70) return null; // Requested data not found.
    throw new NavidromeError(
      'NAVIDROME_UNAVAILABLE',
      `Navidrome metadata lookup failed (Subsonic code ${Number.isFinite(code) ? code : 'unknown'}).`
    );
  }

  const song = sub.song;
  if (!song || !song.id) return null;
  const durationSec = Number(song.duration);
  const rawMbid = song.musicBrainzId ?? song.mbzRecordingId ?? null;
  return {
    mediaFileId: String(song.id),
    title: String(song.title ?? ''),
    artist: String(song.artist ?? song.albumArtist ?? ''),
    album: song.album ? String(song.album) : null,
    durationMs: Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : null,
    recordingMbid: typeof rawMbid === 'string' && isUuid(rawMbid.trim()) ? rawMbid.trim() : null
  };
}

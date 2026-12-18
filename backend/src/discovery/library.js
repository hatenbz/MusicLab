/**
 * Navidrome library index for "Already in Library" badges across Search,
 * Artist, and Item Detail views.
 *
 * Queries the user's configured Navidrome `/api/song` and `/api/album`
 * endpoints (falling back to synced scrobble metadata if Navidrome is
 * temporarily unreachable) and caches the normalized key sets in memory for
 * 10 minutes per user.
 */

import { getDiscoverySettingsRow, listUserSyncedMediaTracks } from '../db.js';
import { decryptSecret } from './secrets.js';
import { fetchLibraryPage } from './navidromeNative.js';

const CACHE_TTL_MS = 10 * 60 * 1000;
const PAGE_SIZE = 500;
const MAX_SONGS = 20000;
const MAX_ALBUMS = 5000;

const libraryCache = new Map(); // userId -> { payload, expiresAt }
const inFlight = new Map(); // userId -> Promise<payload>

/**
 * Normalize an artist, track, or album string so minor formatting differences
 * ("Song (Deluxe)" vs "Song", "- Single", "- EP", punctuation) still match
 * between Navidrome tags and Apple Music catalog metadata.
 */
export function normalizeLibraryText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\s*[\(\[][^)\]]*[\)\]]\s*/g, ' ')
    .replace(/\s*-\s*(single|ep)\s*$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function makeLibraryKey(artist, title) {
  const a = normalizeLibraryText(artist);
  const t = normalizeLibraryText(title);
  if (!a || !t) return null;
  return `${a}|${t}`;
}

export function invalidateUserLibraryIndex(userId) {
  if (userId) libraryCache.delete(userId);
}

export function resetLibraryIndexCache() {
  libraryCache.clear();
  inFlight.clear();
}

async function fetchAllResourcePages(creds, resource, maxItems, fetchImpl) {
  const collected = [];
  for (let start = 0; start < maxItems; start += PAGE_SIZE) {
    const end = Math.min(maxItems, start + PAGE_SIZE);
    const { items, total } = await fetchLibraryPage({
      ...creds,
      resource,
      start,
      end,
      fetchImpl
    });
    collected.push(...items);
    if (items.length < PAGE_SIZE) break;
    if (total != null && start + items.length >= total) break;
  }
  return collected;
}

async function buildLibraryIndex(userId, { fetchImpl = fetch } = {}) {
  const row = getDiscoverySettingsRow(userId);
  const songKeys = new Set();
  const albumKeys = new Set();
  let source = 'none';

  // Always seed from synced Navidrome tracks as a baseline.
  for (const track of listUserSyncedMediaTracks(userId)) {
    const key = makeLibraryKey(track.artist, track.title);
    if (key) songKeys.add(key);
  }
  if (songKeys.size > 0) source = 'synced';

  if (row?.navidromeUsername && row.navidromePasswordEnc) {
    let password = null;
    try {
      password = decryptSecret(row.navidromePasswordEnc);
    } catch {
      password = null;
    }

    if (password) {
      const creds = {
        username: row.navidromeUsername,
        password,
        baseUrl: row.navidromeUrl || null
      };
      try {
        const [songs, albums] = await Promise.all([
          fetchAllResourcePages(creds, 'song', MAX_SONGS, fetchImpl),
          fetchAllResourcePages(creds, 'album', MAX_ALBUMS, fetchImpl)
        ]);
        for (const s of songs) {
          const title = s?.title ?? '';
          const artists = [s?.artist, s?.albumArtist].filter(Boolean);
          for (const artist of artists) {
            const key = makeLibraryKey(artist, title);
            if (key) songKeys.add(key);
          }
        }
        for (const a of albums) {
          const name = a?.name ?? a?.title ?? '';
          const artists = [a?.albumArtist, a?.artist].filter(Boolean);
          for (const artist of artists) {
            const key = makeLibraryKey(artist, name);
            if (key) albumKeys.add(key);
          }
        }
        source = 'navidrome';
      } catch {
        // Fall back gracefully to synced tracks if Navidrome is unreachable.
      }
    }
  }

  return {
    source,
    fetchedAt: new Date().toISOString(),
    songCount: songKeys.size,
    albumCount: albumKeys.size,
    songKeys: [...songKeys],
    albumKeys: [...albumKeys]
  };
}

export async function getUserLibraryIndex(userId, { refresh = false, fetchImpl = fetch, nowMs = Date.now() } = {}) {
  if (!refresh) {
    const cached = libraryCache.get(userId);
    if (cached && cached.expiresAt > nowMs) {
      return cached.payload;
    }
  }

  const existing = inFlight.get(userId);
  if (existing) return existing;

  const promise = buildLibraryIndex(userId, { fetchImpl })
    .then((payload) => {
      libraryCache.set(userId, { payload, expiresAt: Date.now() + CACHE_TTL_MS });
      return payload;
    })
    .finally(() => {
      if (inFlight.get(userId) === promise) inFlight.delete(userId);
    });

  inFlight.set(userId, promise);
  return promise;
}

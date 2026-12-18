/**
 * New Release Radar — discovers recent albums and singles (last 90 days) from
 * artists in the user's Navidrome listening history via the Apple Music catalog.
 */

import { config } from '../config.js';
import {
  getDiscoverySettingsRow,
  listUserDiscoveryArtists,
  getDiscoveryReleases,
  saveDiscoveryReleases
} from '../db.js';
import { searchCatalog, fetchArtistDetails } from '../appleMusic.js';
import { normalizeLibraryText } from './library.js';
import { DiscoveryRecommendationError } from './recommendations.js';

const MAX_ARTISTS = 18;
const ARTIST_CONCURRENCY = 4;
const RELEASE_WINDOW_DAYS = 90;
const MAX_RELEASES = 40;

const inFlightReleases = new Map();

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let index = 0;
  async function next() {
    while (index < items.length) {
      const i = index++;
      results[i] = await worker(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, next);
  await Promise.all(workers);
  return results;
}

function parseReleaseDateMs(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Apple Music releaseDate is typically YYYY-MM-DD (occasionally YYYY-MM or YYYY).
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T00:00:00Z`
    : /^\d{4}-\d{2}$/.test(trimmed)
      ? `${trimmed}-01T00:00:00Z`
      : null;
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function pickMatchingArtist(artists, targetName) {
  if (!Array.isArray(artists) || artists.length === 0) return null;
  const normTarget = normalizeLibraryText(targetName);
  if (!normTarget) return null;
  // Prefer exact normalized match; avoid unrelated partial matches.
  for (const artist of artists) {
    if (normalizeLibraryText(artist?.title || artist?.artistName) === normTarget) {
      return artist;
    }
  }
  return null;
}

function parseCachedPayload(row) {
  if (!row?.payloadJson) return null;
  try {
    const parsed = JSON.parse(row.payloadJson);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function generateReleaseRadar(userId, { fetchImpl = fetch, nowMs = Date.now() } = {}) {
  const row = getDiscoverySettingsRow(userId);
  if (!row || !row.navidromeUsername || !row.navidromePasswordEnc) {
    throw new DiscoveryRecommendationError(
      'DISCOVERY_NOT_CONFIGURED',
      'Configure Navidrome in Discovery Settings first.',
      { status: 400 }
    );
  }

  const artists = listUserDiscoveryArtists(userId, { limit: MAX_ARTISTS });
  if (artists.length === 0) {
    return {
      generatedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + config.discovery.recommendationTtlMs).toISOString(),
      artistCount: 0,
      windowDays: RELEASE_WINDOW_DAYS,
      items: []
    };
  }

  const storefront = config.discovery.storefront || 'us';
  const cutoffMs = nowMs - RELEASE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  // Allow upcoming/timezone-shifted releases up to 7 days in the future.
  const maxFutureMs = nowMs + 7 * 24 * 60 * 60 * 1000;

  const perArtist = await mapWithConcurrency(artists, ARTIST_CONCURRENCY, async ({ artist }) => {
    try {
      const search = await searchCatalog(
        { term: artist, types: 'artists', storefront, limit: 5 },
        { fetchImpl }
      );
      const matched = pickMatchingArtist(search?.artists, artist);
      if (!matched?.id) return [];

      const details = await fetchArtistDetails(storefront, matched.id, { fetchImpl });
      const albums = Array.isArray(details?.albums) ? details.albums : [];
      const recent = [];
      for (const album of albums) {
        const relMs = parseReleaseDateMs(album?.releaseDate);
        if (relMs == null || relMs < cutoffMs || relMs > maxFutureMs) continue;
        recent.push({
          album,
          releaseMs: relMs,
          matchedArtist: artist
        });
      }
      return recent;
    } catch {
      return [];
    }
  });

  const byId = new Map();
  for (const list of perArtist) {
    for (const entry of list || []) {
      const id = String(entry.album?.id || '');
      if (!id || byId.has(id)) continue;
      byId.set(id, entry);
    }
  }

  const items = [...byId.values()]
    .sort((a, b) => b.releaseMs - a.releaseMs || a.album.title.localeCompare(b.album.title))
    .slice(0, MAX_RELEASES)
    .map(({ album, matchedArtist }) => ({
      id: String(album.id),
      matchedArtist,
      releaseDate: album.releaseDate,
      isSingle: Boolean(album.isSingle),
      item: album
    }));

  const generatedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + config.discovery.recommendationTtlMs).toISOString();
  const payload = {
    generatedAt,
    expiresAt,
    artistCount: artists.length,
    windowDays: RELEASE_WINDOW_DAYS,
    items
  };
  saveDiscoveryReleases(userId, {
    payloadJson: JSON.stringify(payload),
    generatedAt,
    expiresAt
  });
  return payload;
}

export async function getReleaseRadarForUser(
  userId,
  { refresh = false, fetchImpl = fetch, nowMs = Date.now() } = {}
) {
  const cachedRow = getDiscoveryReleases(userId);
  const cached = parseCachedPayload(cachedRow);

  if (!refresh && cached) {
    const expiresMs = Date.parse(cached.expiresAt);
    if (Number.isFinite(expiresMs) && expiresMs > nowMs) {
      return { ...cached, stale: false };
    }
  }

  if (refresh && cached && cachedRow) {
    const generatedMs = Date.parse(cached.generatedAt ?? cachedRow.generatedAt);
    if (
      Number.isFinite(generatedMs) &&
      nowMs - generatedMs >= 0 &&
      nowMs - generatedMs < config.discovery.refreshCooldownMs
    ) {
      const expiresMs = Date.parse(cached.expiresAt);
      return { ...cached, stale: Number.isFinite(expiresMs) && expiresMs <= nowMs };
    }
  }

  const existing = inFlightReleases.get(userId);
  const run = existing || generateReleaseRadar(userId, { fetchImpl, nowMs }).finally(() => {
    if (inFlightReleases.get(userId) === run) inFlightReleases.delete(userId);
  });
  if (!existing) inFlightReleases.set(userId, run);

  try {
    const fresh = await run;
    return { ...fresh, stale: false };
  } catch (err) {
    if (cached) return { ...cached, stale: true };
    throw err;
  }
}

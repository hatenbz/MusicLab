/**
 * Discovery recommendations pipeline.
 *
 *   1. Seeds: recent ListenBrainz listens -> recording MBIDs
 *      (mbid_mapping -> additional_info.recording_mbid -> Navidrome media cache).
 *   2. Similarity: ListenBrainz Labs similar-recordings (aggregated, seed-excluded).
 *   3. Resolution: Labs Apple Music MBID lookup, falling back to metadata lookup,
 *      with persistent positive/negative per-recording caching.
 *   4. Hydration: Apple Music catalog songs (preview URLs + CatalogItem shape).
 *   5. Cache: per-user payload with TTL; expired cache is served stale on errors.
 */

import { config } from '../config.js';
import { fetchCatalogSongs, searchCatalog } from '../appleMusic.js';
import {
  getDiscoverySettingsRow,
  listDiscoveryMediaCacheWithMbid,
  listUserSyncedMediaTracks,
  listDiscoveryDismissed,
  dismissDiscoveryRecommendation,
  getDiscoveryAppleCache,
  upsertDiscoveryAppleCache,
  getDiscoveryRecommendations,
  saveDiscoveryRecommendations
} from '../db.js';
import { decryptSecret } from './secrets.js';
import { fetchUserListens, lookupRecordingMetadata } from './listenbrainz.js';
import {
  LabsError,
  similarRecordings,
  appleMusicIdFromMbid,
  appleMusicIdFromMetadata
} from './labs.js';
import { isUuid } from './util.js';

export const MAX_SEEDS = 20;
export const MAX_CANDIDATES = 30;
const RECENT_LISTEN_COUNT = 200;
const SIMILAR_LOOKUP_CONCURRENCY = 5;
const APPLE_LOOKUP_CONCURRENCY = 4;
const SEED_LOOKUP_CONCURRENCY = 4;
const MAX_SEED_LOOKUPS = 40;

export class DiscoveryRecommendationError extends Error {
  constructor(code, message, { status = 400 } = {}) {
    super(message);
    this.name = 'DiscoveryRecommendationError';
    this.code = code;
    this.status = status;
  }
}

function normalizeKeyPart(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildMediaMbidMap(mediaCacheRows) {
  const mediaMap = new Map();
  for (const row of Array.isArray(mediaCacheRows) ? mediaCacheRows : []) {
    if (!row || !isUuid(row.recordingMbid)) continue;
    const artist = normalizeKeyPart(row.artist);
    const title = normalizeKeyPart(row.title);
    if (!artist || !title) continue;
    const key = `${artist}\u0000${title}`;
    if (!mediaMap.has(key)) mediaMap.set(key, String(row.recordingMbid).trim().toLowerCase());
  }
  return mediaMap;
}

function mbidFromListenMapping(listen, tm) {
  const ai = tm.additional_info && typeof tm.additional_info === 'object'
    ? tm.additional_info
    : {};
  const mappingCandidates = [tm.mbid_mapping, listen?.mbid_mapping];
  for (const mapping of mappingCandidates) {
    if (mapping && typeof mapping === 'object' && isUuid(mapping.recording_mbid)) {
      return String(mapping.recording_mbid).trim();
    }
  }
  if (isUuid(ai.recording_mbid)) return String(ai.recording_mbid).trim();
  return null;
}

function mbidForListen(listen, mediaMap) {
  const tm = listen?.track_metadata;
  if (!tm || typeof tm !== 'object') return null;
  let mbid = mbidFromListenMapping(listen, tm);
  if (!mbid) {
    const artist = normalizeKeyPart(tm.artist_name);
    const title = normalizeKeyPart(tm.track_name);
    if (artist && title) {
      const matched = mediaMap.get(`${artist}\u0000${title}`);
      if (matched) mbid = matched;
    }
  }
  return mbid && isUuid(mbid) ? mbid : null;
}

/**
 * Extract unique recording MBIDs from recent listens, in order, with fallback
 * to the Navidrome media cache when a listen lacks an MBID.
 * @returns {Array<{ mbid: string, artist: string, title: string }>}
 */
export function extractSeedCandidates(listens, mediaCacheRows = []) {
  const mediaMap = buildMediaMbidMap(mediaCacheRows);
  const seen = new Set();
  const candidates = [];
  for (const listen of Array.isArray(listens) ? listens : []) {
    const tm = listen?.track_metadata;
    if (!tm || typeof tm !== 'object') continue;
    const mbid = mbidForListen(listen, mediaMap);
    if (!mbid) continue;
    const lower = mbid.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    candidates.push({
      mbid: lower,
      artist: typeof tm.artist_name === 'string' ? tm.artist_name : '',
      title: typeof tm.track_name === 'string' ? tm.track_name : ''
    });
  }
  return candidates;
}

/**
 * Like extractSeedCandidates, but uses ListenBrainz metadata lookup to resolve
 * MBIDs for listens that have no mapping (e.g. libraries without MusicBrainz
 * tags). Lookups are deduped, bounded, and run with small concurrency.
 * @returns {Promise<Array<{ mbid: string, artist: string, title: string }>>}
 */
export async function resolveSeedCandidates(
  listens,
  mediaCacheRows = [],
  { token = null, fetchImpl = fetch } = {}
) {
  const list = Array.isArray(listens) ? listens : [];
  const mediaMap = buildMediaMbidMap(mediaCacheRows);
  const lookups = [];
  const lookupIndex = new Map();
  const entries = [];

  for (const listen of list) {
    const tm = listen?.track_metadata;
    if (!tm || typeof tm !== 'object') {
      entries.push(null);
      continue;
    }
    const artist = typeof tm.artist_name === 'string' ? tm.artist_name : '';
    const title = typeof tm.track_name === 'string' ? tm.track_name : '';
    const mbid = mbidForListen(listen, mediaMap);
    if (mbid) {
      entries.push({ mbid, artist, title });
      continue;
    }
    const release = typeof tm.release_name === 'string' ? tm.release_name : '';
    if (!token || !normalizeKeyPart(artist) || !normalizeKeyPart(title)) {
      entries.push(null);
      continue;
    }
    const key = `${normalizeKeyPart(artist)}\u0000${normalizeKeyPart(title)}`;
    let index = lookupIndex.get(key);
    if (index === undefined && lookups.length < MAX_SEED_LOOKUPS) {
      index = lookups.length;
      lookupIndex.set(key, index);
      lookups.push({ artist, title, release });
    }
    entries.push(index === undefined ? null : { lookupIndex: index, artist, title });
  }

  // Only skip metadata lookups if listens already contain enough distinct
  // artists; otherwise unmapped recent artists would be starved out by
  // multiple tracks from a single mapped album.
  const preArtists = new Set();
  for (const entry of entries) {
    if (!entry?.mbid) continue;
    const artistKey = normalizeKeyPart(entry.artist);
    if (artistKey) preArtists.add(artistKey);
  }
  const hasEnoughSeeds = preArtists.size >= MAX_SEEDS;

  const resolved = new Array(lookups.length).fill(null);
  if (!hasEnoughSeeds) {
    let nextIndex = 0;
    const worker = async () => {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= lookups.length) return;
        const lookup = lookups[index];
        const result = await lookupRecordingMetadata(
          { artistName: lookup.artist, trackName: lookup.title, releaseName: lookup.release },
          { token, fetchImpl }
        );
        resolved[index] =
          result && isUuid(result.recordingMbid) ? result.recordingMbid.trim().toLowerCase() : null;
      }
    };
    const workers = Math.min(SEED_LOOKUP_CONCURRENCY, lookups.length);
    if (workers > 0) {
      await Promise.all(Array.from({ length: workers }, () => worker()));
    }
  }

  const seen = new Set();
  const candidates = [];
  for (const entry of entries) {
    if (!entry) continue;
    const mbid = entry.mbid ?? resolved[entry.lookupIndex];
    if (!mbid || !isUuid(mbid)) continue;
    const lower = mbid.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    candidates.push({ mbid: lower, artist: entry.artist, title: entry.title });
  }
  return candidates;
}

/** Pick up to `max` seeds, preferring one per artist first for diversity. */
export function selectDiverseSeeds(candidates, max = MAX_SEEDS) {
  const chosen = [];
  const chosenSet = new Set();
  const seenArtists = new Set();

  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (chosen.length >= max) break;
    const artistKey = normalizeKeyPart(candidate.artist);
    if (!artistKey || seenArtists.has(artistKey)) continue;
    seenArtists.add(artistKey);
    chosen.push(candidate);
    chosenSet.add(candidate.mbid);
  }
  if (chosen.length < max) {
    for (const candidate of Array.isArray(candidates) ? candidates : []) {
      if (chosen.length >= max) break;
      if (chosenSet.has(candidate.mbid)) continue;
      chosen.push(candidate);
      chosenSet.add(candidate.mbid);
    }
  }
  return chosen;
}

function trackIdentityKey(artist, title) {
  const a = normalizeMatchText(artist);
  const t = normalizeMatchText(title);
  return a && t ? `${a}\u0000${t}` : null;
}

/**
 * Aggregate Labs similar-recording hits, excluding already-heard MBIDs and
 * library tracks. When multiple seeds produce hits, candidates are interleaved
 * round-robin across seeds (preserving `seedOrder` recency) so one mainstream
 * track with huge raw co-occurrence counts cannot monopolize all results.
 */
export function aggregateSimilarRecordings(
  similar,
  {
    excludeMbids = new Set(),
    excludeTrackKeys = new Set(),
    seedOrder = [],
    maxCandidates = MAX_CANDIDATES
  } = {}
) {
  const excluded = new Set();
  for (const mbid of excludeMbids || []) {
    if (typeof mbid === 'string' && mbid.trim()) excluded.add(mbid.trim().toLowerCase());
  }
  const excludedTracks = excludeTrackKeys instanceof Set ? excludeTrackKeys : new Set();

  const map = new Map();
  for (const item of Array.isArray(similar) ? similar : []) {
    const mbid = typeof item?.recordingMbid === 'string' ? item.recordingMbid.trim().toLowerCase() : '';
    if (!mbid || excluded.has(mbid)) continue;
    const itemTrackKey = trackIdentityKey(item?.artistName, item?.recordingName);
    if (itemTrackKey && excludedTracks.has(itemTrackKey)) continue;
    let entry = map.get(mbid);
    if (!entry) {
      entry = {
        recordingMbid: mbid,
        recordingName: '',
        artistName: '',
        releaseName: '',
        score: 0,
        hits: 0,
        referenceMbid: null,
        _bestRefScore: -Infinity
      };
      map.set(mbid, entry);
    }
    const rawScore = Number(item.score);
    const score = Number.isFinite(rawScore) ? rawScore : 0;
    entry.score += score;
    entry.hits += 1;
    const refMbid =
      typeof item?.referenceMbid === 'string' && item.referenceMbid.trim()
        ? item.referenceMbid.trim().toLowerCase()
        : null;
    if (refMbid && score > entry._bestRefScore) {
      entry._bestRefScore = score;
      entry.referenceMbid = refMbid;
    }
    if (!entry.recordingName && typeof item.recordingName === 'string') {
      entry.recordingName = item.recordingName;
    }
    if (!entry.artistName && typeof item.artistName === 'string') {
      entry.artistName = item.artistName;
    }
    if (!entry.releaseName && typeof item.releaseName === 'string') {
      entry.releaseName = item.releaseName;
    }
  }

  const byScore = (a, b) =>
    b.hits - a.hits ||
    b.score - a.score ||
    a.recordingMbid.localeCompare(b.recordingMbid);

  const entries = [...map.values()].map(({ _bestRefScore, ...rest }) => rest);

  // If no seedOrder was provided, sort by score/hits directly (unit tests & single-seed).
  const orderedSeedKeys = Array.isArray(seedOrder)
    ? seedOrder.map((id) => String(id ?? '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (orderedSeedKeys.length <= 1) {
    return entries
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.hits - a.hits ||
          a.recordingMbid.localeCompare(b.recordingMbid)
      )
      .slice(0, maxCandidates);
  }

  // Group candidates by their primary seed so every matching seed gets fair
  // representation in round-robin order (most recent seeds first).
  const buckets = new Map();
  for (const seedMbid of orderedSeedKeys) buckets.set(seedMbid, []);
  const unattributed = [];
  for (const entry of entries) {
    const bucket = entry.referenceMbid ? buckets.get(entry.referenceMbid) : null;
    if (bucket) bucket.push(entry);
    else unattributed.push(entry);
  }

  const activeBuckets = [];
  for (const seedMbid of orderedSeedKeys) {
    const bucket = buckets.get(seedMbid);
    if (bucket && bucket.length > 0) {
      bucket.sort(byScore);
      activeBuckets.push(bucket);
    }
  }
  if (unattributed.length > 0) {
    unattributed.sort(byScore);
    activeBuckets.push(unattributed);
  }

  const balanced = [];
  let round = 0;
  while (balanced.length < maxCandidates) {
    let addedInRound = false;
    for (const bucket of activeBuckets) {
      if (round < bucket.length) {
        balanced.push(bucket[round]);
        addedInRound = true;
        if (balanced.length >= maxCandidates) break;
      }
    }
    if (!addedInRound) break;
    round += 1;
  }
  return balanced;
}

function loadDiscoveryCredentials(userId) {
  const row = getDiscoverySettingsRow(userId);
  const hasNav = !!(row?.navidromeUsername && row?.navidromePasswordEnc);
  const hasLb = !!(row?.listenbrainzTokenEnc && row?.listenbrainzUsername);
  if (!row || !hasNav || !hasLb) {
    throw new DiscoveryRecommendationError(
      'DISCOVERY_NOT_CONFIGURED',
      'Add Navidrome and ListenBrainz credentials before loading recommendations.',
      { status: 400 }
    );
  }
  if (!row.syncEnabled) {
    throw new DiscoveryRecommendationError(
      'DISCOVERY_NOT_ENABLED',
      'Turn on discovery sync before loading recommendations.',
      { status: 409 }
    );
  }
  let lbToken;
  try {
    lbToken = decryptSecret(row.listenbrainzTokenEnc);
  } catch {
    throw new DiscoveryRecommendationError(
      'DISCOVERY_NOT_CONFIGURED',
      'Stored discovery credentials could not be decrypted. Re-enter them in settings.',
      { status: 400 }
    );
  }
  return { row, lbToken, lbUsername: row.listenbrainzUsername };
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  let firstError = null;
  const worker = async () => {
    while (!firstError) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index], index);
      } catch (err) {
        if (!firstError) firstError = err;
      }
    }
  };
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (firstError) throw firstError;
  return results;
}

function normalizeMatchText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchesByWordBoundary(a, b) {
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length < 3) return false;
  return (
    longer.startsWith(`${shorter} `) ||
    longer.endsWith(` ${shorter}`) ||
    longer.includes(` ${shorter} `)
  );
}

function pickBestCatalogMatch(songs, candidate) {
  const wantTitle = normalizeMatchText(candidate.recordingName);
  const wantArtist = normalizeMatchText(candidate.artistName);
  if (!Array.isArray(songs) || !wantTitle || !wantArtist) return null;
  let best = null;
  let bestRank = -1;
  for (const song of songs) {
    if (!song?.id) continue;
    const title = normalizeMatchText(song.title);
    if (!title) continue;
    let titleRank = -1;
    if (title === wantTitle) titleRank = 3;
    else if (matchesByWordBoundary(title, wantTitle)) titleRank = 2;
    else continue;
    const artist = normalizeMatchText(song.artistName);
    let artistRank;
    if (artist === wantArtist) artistRank = 2;
    else if (matchesByWordBoundary(artist, wantArtist)) artistRank = 1;
    else continue;
    const rank = titleRank * 10 + artistRank;
    if (rank > bestRank) {
      bestRank = rank;
      best = song;
    }
  }
  return best;
}

async function resolveAppleTrackId(candidate, { fetchImpl, nowMs }) {
  const cacheKey = candidate.recordingMbid.toLowerCase();
  const cached = getDiscoveryAppleCache(cacheKey);
  if (cached && Date.parse(cached.expiresAt) > nowMs) {
    return cached.status === 'found' ? cached.appleTrackId : null;
  }

  let trackIds = [];
  let searchErrored = false;
  try {
    const mbidLookup = await appleMusicIdFromMbid(cacheKey, { fetchImpl });
    trackIds = mbidLookup.trackIds;
    if (
      trackIds.length === 0 &&
      candidate.artistName &&
      candidate.recordingName &&
      candidate.releaseName
    ) {
      const metadataLookup = await appleMusicIdFromMetadata(
        {
          artistName: candidate.artistName,
          trackName: candidate.recordingName,
          releaseName: candidate.releaseName
        },
        { fetchImpl }
      );
      trackIds = metadataLookup.trackIds;
    }
  } catch (err) {
    // Invalid lookup inputs shouldn't poison the whole refresh.
    if (err instanceof LabsError && err.code === 'LABS_BAD_REQUEST') {
      trackIds = [];
    } else {
      throw err;
    }
  }

  // Labs' metadata index misses many tracks; fall back to an Apple Music
  // catalog search that requires a normalized title + artist match.
  if (trackIds.length === 0 && candidate.artistName && candidate.recordingName) {
    try {
      const results = await searchCatalog(
        {
          term: `${candidate.artistName} ${candidate.recordingName}`,
          types: 'songs',
          storefront: config.discovery.storefront,
          limit: 10
        },
        { fetchImpl }
      );
      const match = pickBestCatalogMatch(results?.songs, candidate);
      if (match) trackIds = [String(match.id)];
    } catch {
      searchErrored = true;
    }
  }

  const appleTrackId =
    trackIds.length > 0 && String(trackIds[0]).trim() ? String(trackIds[0]).trim() : null;
  const found = !!appleTrackId;
  if (found || !searchErrored) {
    const ttlMs = found
      ? config.discovery.appleCacheTtlMs
      : config.discovery.appleNegativeCacheTtlMs;
    upsertDiscoveryAppleCache({
      recordingMbid: cacheKey,
      appleTrackId,
      status: found ? 'found' : 'not_found',
      fetchedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString()
    });
  }
  return appleTrackId;
}

/**
 * Generate fresh recommendations for a user and persist the payload.
 * @returns {Promise<{ generatedAt: string, expiresAt: string, seedCount: number, items: object[] }>}
 */
export async function generateDiscoveryRecommendations(
  userId,
  { fetchImpl = fetch, nowMs = Date.now() } = {}
) {
  const { lbToken, lbUsername } = loadDiscoveryCredentials(userId);

  const listens = await fetchUserListens(lbUsername, {
    token: lbToken,
    count: RECENT_LISTEN_COUNT,
    fetchImpl
  });
  const candidates = await resolveSeedCandidates(listens, listDiscoveryMediaCacheWithMbid(), {
    token: lbToken,
    fetchImpl
  });
  const seeds = selectDiverseSeeds(candidates, MAX_SEEDS);
  if (seeds.length === 0) {
    throw new DiscoveryRecommendationError(
      'NO_LISTENING_HISTORY',
      'No listening history is available yet. Sync your history first.',
      { status: 404 }
    );
  }

  // Query Labs per seed so a single mainstream track cannot consume the entire
  // 100-row response cap and crowd out the user's other seeds.
  const perSeedSimilar = await mapWithConcurrency(
    seeds,
    SIMILAR_LOOKUP_CONCURRENCY,
    (seed) =>
      similarRecordings([seed.mbid], {
        algorithm: config.discovery.similarAlgorithm,
        fetchImpl
      })
  );
  const similar = perSeedSimilar.flat();
  const recentMbids = new Set(candidates.map((candidate) => candidate.mbid));
  const dismissedAppleIds = new Set();
  for (const dismissed of listDiscoveryDismissed(userId)) {
    if (dismissed.recordingMbid) recentMbids.add(dismissed.recordingMbid.toLowerCase());
    if (dismissed.appleTrackId) dismissedAppleIds.add(String(dismissed.appleTrackId));
  }
  const knownTrackKeys = new Set();
  for (const listen of listens) {
    const key = trackIdentityKey(listen?.track_metadata?.artist_name, listen?.track_metadata?.track_name);
    if (key) knownTrackKeys.add(key);
  }
  for (const track of listUserSyncedMediaTracks(userId)) {
    if (track.recordingMbid) recentMbids.add(track.recordingMbid.toLowerCase());
    const key = trackIdentityKey(track.artist, track.title);
    if (key) knownTrackKeys.add(key);
  }

  const seedByMbid = new Map(seeds.map((seed) => [seed.mbid.toLowerCase(), seed]));
  const aggregated = aggregateSimilarRecordings(similar, {
    excludeMbids: recentMbids,
    excludeTrackKeys: knownTrackKeys,
    seedOrder: seeds.map((seed) => seed.mbid),
    maxCandidates: MAX_CANDIDATES
  });

  const resolved = await mapWithConcurrency(aggregated, APPLE_LOOKUP_CONCURRENCY, async (candidate) => {
    const appleTrackId = await resolveAppleTrackId(candidate, { fetchImpl, nowMs });
    return { ...candidate, appleTrackId };
  });

  const resolvedWithApple = resolved.filter((entry) => !!entry.appleTrackId);
  const appleIds = [...new Set(resolvedWithApple.map((entry) => entry.appleTrackId))];

  let catalogById = new Map();
  if (appleIds.length > 0) {
    let catalogSongs;
    try {
      catalogSongs = await fetchCatalogSongs(appleIds, config.discovery.storefront, { fetchImpl });
    } catch {
      throw new DiscoveryRecommendationError(
        'APPLE_MUSIC_UNAVAILABLE',
        'Apple Music catalog lookup failed.',
        { status: 502 }
      );
    }
    catalogById = new Map(catalogSongs.map((song) => [String(song.id), song]));
  }

  const items = [];
  const seenAppleIds = new Set();
  for (const entry of resolvedWithApple) {
    if (seenAppleIds.has(entry.appleTrackId)) continue;
    if (dismissedAppleIds.has(String(entry.appleTrackId))) continue;
    const item = catalogById.get(entry.appleTrackId);
    if (!item) continue;
    const hydratedKey = trackIdentityKey(item.artistName, item.title);
    if (hydratedKey && knownTrackKeys.has(hydratedKey)) continue;
    seenAppleIds.add(entry.appleTrackId);
    const seed = entry.referenceMbid ? seedByMbid.get(entry.referenceMbid) : null;
    items.push({
      id: entry.recordingMbid,
      recordingMbid: entry.recordingMbid,
      score: entry.score,
      appleTrackId: entry.appleTrackId,
      seedTitle: seed?.title || null,
      seedArtist: seed?.artist || null,
      item
    });
  }

  if (items.length === 0) {
    throw new DiscoveryRecommendationError(
      'NO_RECOMMENDATIONS',
      'No recommendations matched your listening history yet. Try syncing again later.',
      { status: 404 }
    );
  }

  const generatedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + config.discovery.recommendationTtlMs).toISOString();
  const payload = { generatedAt, expiresAt, seedCount: seeds.length, items };
  saveDiscoveryRecommendations(userId, {
    payloadJson: JSON.stringify(payload),
    generatedAt,
    expiresAt
  });
  return payload;
}

function parseCachedPayload(row) {
  if (!row?.payloadJson) return null;
  try {
    const parsed = JSON.parse(row.payloadJson);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return null;
    if (parsed.items.length === 0) return null; // never reuse an empty cache
    return parsed;
  } catch {
    return null;
  }
}

const inFlightGenerations = new Map();

function generateDiscoveryRecommendationsDeduped(userId, { fetchImpl, nowMs }) {
  const existing = inFlightGenerations.get(userId);
  if (existing) return existing;
  const promise = generateDiscoveryRecommendations(userId, { fetchImpl, nowMs }).finally(() => {
    if (inFlightGenerations.get(userId) === promise) {
      inFlightGenerations.delete(userId);
    }
  });
  inFlightGenerations.set(userId, promise);
  return promise;
}

/**
 * Return cached recommendations, regenerating when missing/expired or when
 * `refresh` is requested (subject to a cooldown). Serves stale cache on errors.
 */
export async function getDiscoveryRecommendationsForUser(
  userId,
  { refresh = false, fetchImpl = fetch, nowMs = Date.now() } = {}
) {
  loadDiscoveryCredentials(userId); // config/enabled gate even when cached

  const cachedRow = getDiscoveryRecommendations(userId);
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

  try {
    const fresh = await generateDiscoveryRecommendationsDeduped(userId, { fetchImpl, nowMs });
    return { ...fresh, stale: false };
  } catch (err) {
    if (
      err instanceof DiscoveryRecommendationError &&
      (err.code === 'DISCOVERY_NOT_CONFIGURED' || err.code === 'DISCOVERY_NOT_ENABLED')
    ) {
      throw err;
    }
    if (cached) return { ...cached, stale: true };
    throw err;
  }
}

/**
 * Permanently dismiss a recommendation for a user and remove it from the cached
 * payload so it does not reappear on reload.
 */
export function dismissRecommendationForUser(userId, { recordingMbid, appleTrackId = null }) {
  const normalizedMbid = typeof recordingMbid === 'string' ? recordingMbid.trim().toLowerCase() : '';
  const normalizedApple =
    appleTrackId != null && String(appleTrackId).trim() ? String(appleTrackId).trim() : null;
  if (!normalizedMbid) {
    throw new DiscoveryRecommendationError('INVALID_INPUT', 'recordingMbid is required.', {
      status: 400
    });
  }

  dismissDiscoveryRecommendation(userId, {
    recordingMbid: normalizedMbid,
    appleTrackId: normalizedApple
  });

  const cachedRow = getDiscoveryRecommendations(userId);
  const cached = parseCachedPayload(cachedRow);
  if (cached && cachedRow) {
    const filtered = cached.items.filter((entry) => {
      const entryMbid = String(entry?.recordingMbid ?? entry?.id ?? '').toLowerCase();
      const entryApple = entry?.appleTrackId != null ? String(entry.appleTrackId) : null;
      if (entryMbid === normalizedMbid) return false;
      if (normalizedApple && entryApple && entryApple === normalizedApple) return false;
      return true;
    });
    if (filtered.length !== cached.items.length) {
      const nextPayload = { ...cached, items: filtered };
      saveDiscoveryRecommendations(userId, {
        payloadJson: JSON.stringify(nextPayload),
        generatedAt: cachedRow.generatedAt,
        expiresAt: cachedRow.expiresAt
      });
    }
  }
  return { ok: true, recordingMbid: normalizedMbid };
}

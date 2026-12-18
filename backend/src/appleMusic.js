/**
 * appleMusic.js — minimal Apple Music catalog client for playlist expansion.
 *
 * MusicLab imports playlists by downloading each song into its *own* album
 * folder (as if the song had been imported on its own) and then re-creating
 * the playlist as an ordered .m3u8. To do that it must first learn the
 * playlist's ordered track list, which amdl does not expose without also
 * downloading the playlist into a flat folder.
 *
 * We therefore read the ordered track list from Apple's public catalog API
 * using the same anonymous web token as the catalog search proxy
 * (see ampToken.js). Only catalog playlists (ids beginning with "pl.") are
 * resolvable this way; personal library playlists (MusicKit "p." ids) require
 * a Music-User-Token and are left to the caller's fallback path.
 */

import { getAnonymousAmpToken } from './ampToken.js';
import { parseAppleMusicUrl } from './urlParser.js';

const AMP_BASE = 'https://amp-api.music.apple.com';
const TRACKS_PAGE_SIZE = 100;
const MAX_PAGES = 500;

function ampHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Origin: 'https://music.apple.com'
  };
}

export function formatArtworkUrl(artwork, size = 600) {
  const raw = artwork?.url;
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return raw
    .replace('{w}', String(size))
    .replace('{h}', String(size))
    .replace('{f}', 'jpg');
}

function normalizeTrackItem(item, storefront, parentType, parentId, fallbackArtist, index) {
  const attrs = item?.attributes || {};
  const id = String(item?.id || '');
  const fallbackUrl = parentType === 'album' && parentId
    ? `https://music.apple.com/${storefront}/album/${parentId}?i=${id}`
    : songUrl(storefront, id);
  return {
    id,
    trackNumber: parentType === 'playlist' ? index : (attrs.trackNumber ?? index),
    title: attrs.name || '',
    artistName: attrs.artistName || fallbackArtist || '',
    albumName: attrs.albumName || '',
    durationInMillis: attrs.durationInMillis || 0,
    isExplicit: attrs.contentRating === 'explicit',
    appleMusicUrl: attrs.url || fallbackUrl,
    previewUrl: attrs.previews?.[0]?.url || null,
  };
}

function normalizeCatalogResource(item, type, storefront, tracks = null) {
  if (!item?.attributes) return null;
  const attrs = item.attributes;
  let artistName = attrs.artistName || '';
  if (type === 'playlist') {
    artistName = attrs.curatorName || attrs.artistName || 'Apple Music';
  } else if (type === 'artist') {
    artistName = attrs.artistName || attrs.name || '';
  }

  const inlineTracks = Array.isArray(tracks)
    ? tracks
    : (item.relationships?.tracks?.data || [])
        .filter((t) => t?.attributes)
        .map((t, idx) => normalizeTrackItem(t, storefront, type, item.id, artistName, idx + 1));

  return {
    id: item.id,
    type,
    title: attrs.name || '',
    artistName,
    albumName: attrs.albumName || '',
    releaseDate: attrs.releaseDate || '',
    artworkUrl: formatArtworkUrl(attrs.artwork, 600),
    trackCount: Math.max(attrs.trackCount || 0, inlineTracks.length),
    appleMusicUrl: attrs.url || `https://music.apple.com/${storefront}/${type}/${item.id}`,
    genre: attrs.genreNames?.[0] || '',
    isSingle: Boolean(attrs.isSingle),
    previewUrl: attrs.previews?.[0]?.url || null,
    tracks: inlineTracks,
  };
}

async function ampJson(url, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const token = options.token || await getAnonymousAmpToken();
  const res = await fetchImpl(url, {
    headers: ampHeaders(token),
    signal: options.signal ?? AbortSignal.timeout(10000)
  });
  if (!res.ok) {
    const err = new Error(`Apple Music API error: ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Fetch a catalog playlist's ordered track list (including the playlist name).
 *
 * @param {string} storefront e.g. "us"
 * @param {string} playlistId e.g. "pl.u-76oNlDNIve4AoR2"
 * @param {{ token?: string, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ name: string, tracks: Array<{ id: string, name: string, artistName: string, albumName: string }> }>}
 */
export async function fetchPlaylistTracks(storefront, playlistId, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const token = options.token || await getAnonymousAmpToken();
  const headers = ampHeaders(token);

  const sf = encodeURIComponent(storefront);
  const id = encodeURIComponent(playlistId);

  // Playlist name (used for the .m3u8 filename and #PLAYLIST tag).
  const metaRes = await fetchImpl(`${AMP_BASE}/v1/catalog/${sf}/playlists/${id}`, { headers });
  if (!metaRes.ok) {
    throw new Error(`Apple Music playlist lookup failed (${metaRes.status})`);
  }
  const meta = await metaRes.json();
  const name = meta.data?.[0]?.attributes?.name || '';

  // Ordered tracks, paginated. The response's `next` is a path relative to
  // the amp-api host (e.g. "/v1/catalog/us/playlists/.../tracks?offset=100").
  const tracks = [];
  let next = `${AMP_BASE}/v1/catalog/${sf}/playlists/${id}/tracks?limit=${TRACKS_PAGE_SIZE}`;

  for (let page = 0; next && page < MAX_PAGES; page++) {
    const res = await fetchImpl(next, { headers });
    if (!res.ok) {
      throw new Error(`Apple Music playlist tracks failed (${res.status})`);
    }
    const body = await res.json();
    for (const item of body.data || []) {
      tracks.push({
        id: item.id,
        name: item.attributes?.name || '',
        artistName: item.attributes?.artistName || '',
        albumName: item.attributes?.albumName || ''
      });
    }
    next = body.next ? new URL(body.next, AMP_BASE).toString() : null;
  }

  return { name, tracks };
}

/** Catalog song page URL that amdl accepts for a single-track download. */
export function songUrl(storefront, songId) {
  return `https://music.apple.com/${storefront}/song/${songId}`;
}

const CATALOG_PLURAL_TYPES = {
  song: 'songs',
  album: 'albums',
  playlist: 'playlists',
  artist: 'artists',
};

/**
 * Fetch lightweight catalog metadata (title, artist/curator name, 600x600 artwork URL)
 * for a parsed Apple Music catalog item.
 *
 * @param {{ storefront: string, type: string, id: string }} parsed
 * @param {{ token?: string, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ title: string | null, artistName: string | null, artworkUrl: string | null } | null>}
 */
export async function fetchCatalogMetadata(parsed, options = {}) {
  const apiType = CATALOG_PLURAL_TYPES[parsed?.type];
  if (!apiType || !parsed?.storefront || !parsed?.id) return null;
  if (parsed.type === 'playlist' && String(parsed.id).startsWith('p.')) return null;

  const fetchImpl = options.fetchImpl || fetch;
  const token = options.token || await getAnonymousAmpToken();
  const sf = encodeURIComponent(parsed.storefront);
  const id = encodeURIComponent(parsed.id);

  const res = await fetchImpl(`${AMP_BASE}/v1/catalog/${sf}/${apiType}/${id}?l=en-US`, {
    headers: ampHeaders(token),
    signal: AbortSignal.timeout(6000)
  });
  if (!res.ok) return null;

  const body = await res.json();
  const attrs = body?.data?.[0]?.attributes;
  if (!attrs) return null;

  const title = typeof attrs.name === 'string' && attrs.name.trim() ? attrs.name.trim() : null;
  let artistName = null;
  if (parsed.type === 'playlist') {
    artistName = attrs.curatorName || attrs.artistName || null;
  } else if (parsed.type === 'artist') {
    artistName = attrs.artistName || attrs.name || null;
  } else {
    artistName = attrs.artistName || null;
  }
  artistName = typeof artistName === 'string' && artistName.trim() ? artistName.trim() : null;

  const artworkUrl = formatArtworkUrl(attrs.artwork, 600) || null;

  return { title, artistName, artworkUrl };
}

/**
 * Fetch catalog song items (with preview URLs) by Apple Music track ids.
 * Normalizes each resource to the same shape as other catalog items.
 *
 * @param {string[]} ids Apple Music song ids
 * @param {string} [storefront]
 * @param {{ token?: string, fetchImpl?: typeof fetch }} [options]
 */
export async function fetchCatalogSongs(ids, storefront = 'us', options = {}) {
  const uniqueIds = [...new Set(
    (Array.isArray(ids) ? ids : [])
      .map((id) => String(id ?? '').trim())
      .filter(Boolean)
  )];
  if (uniqueIds.length === 0) return [];

  const sf = encodeURIComponent(storefront || 'us');
  const results = [];
  for (let i = 0; i < uniqueIds.length; i += 150) {
    const batch = uniqueIds.slice(i, i + 150);
    const url = `${AMP_BASE}/v1/catalog/${sf}/songs?ids=${batch
      .map((id) => encodeURIComponent(id))
      .join(',')}&l=en-US`;
    const body = await ampJson(url, options);
    for (const item of body?.data || []) {
      const normalized = normalizeCatalogResource(item, 'song', storefront || 'us');
      if (normalized) results.push(normalized);
    }
  }
  return results;
}

/** Shared paginated track fetcher for both catalog albums and catalog playlists. */
async function paginateTrackRelationship(
  storefront,
  parentType,
  parentId,
  fallbackArtist,
  initialTracks,
  initialNextPath,
  options = {}
) {
  const tracks = [...initialTracks];
  let nextPath = initialNextPath;
  const seen = new Set();

  for (let page = 0; nextPath && page < MAX_PAGES; page++) {
    if (seen.has(nextPath)) break;
    seen.add(nextPath);

    const url = new URL(nextPath, AMP_BASE);
    if (!url.searchParams.has('limit')) url.searchParams.set('limit', String(TRACKS_PAGE_SIZE));
    if (!url.searchParams.has('l')) url.searchParams.set('l', 'en-US');

    const body = await ampJson(url.toString(), options);
    const items = (body?.data || []).filter((t) => t?.attributes);
    if (items.length === 0) break;

    for (const t of items) {
      tracks.push(normalizeTrackItem(t, storefront, parentType, parentId, fallbackArtist, tracks.length + 1));
    }
    nextPath = body?.next || null;
  }

  return tracks;
}

/** Search Apple Music catalog for albums, songs, playlists, and artists (including 30s preview URLs). */
export async function searchCatalog(
  { term, types = 'albums,songs,playlists,artists', storefront = 'us', limit = 20 },
  options = {}
) {
  const ampUrl = new URL(`${AMP_BASE}/v1/catalog/${encodeURIComponent(storefront)}/search`);
  ampUrl.searchParams.set('term', String(term || '').trim());
  ampUrl.searchParams.set('types', types);
  ampUrl.searchParams.set('limit', String(limit));
  ampUrl.searchParams.set('l', 'en-US');

  const data = await ampJson(ampUrl.toString(), options);
  const mapList = (arr, itemType) =>
    (arr || []).map((item) => normalizeCatalogResource(item, itemType, storefront)).filter(Boolean);

  return {
    albums: mapList(data.results?.albums?.data, 'album'),
    songs: mapList(data.results?.songs?.data, 'song'),
    playlists: mapList(data.results?.playlists?.data, 'playlist'),
    artists: mapList(data.results?.artists?.data, 'artist'),
  };
}

/** Fetch full catalog album metadata + paginated tracks (with preview URLs). */
export async function fetchAlbumDetails(storefront, albumId, options = {}) {
  const sf = encodeURIComponent(storefront);
  const id = encodeURIComponent(albumId);
  const body = await ampJson(`${AMP_BASE}/v1/catalog/${sf}/albums/${id}?include=tracks&l=en-US`, options);
  const resource = body?.data?.[0];
  const base = normalizeCatalogResource(resource, 'album', storefront);
  if (!base) return null;

  const tracks = await paginateTrackRelationship(
    storefront,
    'album',
    albumId,
    base.artistName,
    base.tracks,
    resource.relationships?.tracks?.next || null,
    options
  );
  return { ...base, trackCount: Math.max(base.trackCount, tracks.length), tracks };
}

/** Fetch full catalog playlist metadata + paginated tracks beyond 100 songs (with preview URLs). */
export async function fetchPlaylistDetails(storefront, playlistId, options = {}) {
  if (String(playlistId).startsWith('p.')) return null;
  const sf = encodeURIComponent(storefront);
  const id = encodeURIComponent(playlistId);
  const body = await ampJson(`${AMP_BASE}/v1/catalog/${sf}/playlists/${id}?include=tracks&l=en-US`, options);
  const resource = body?.data?.[0];
  const base = normalizeCatalogResource(resource, 'playlist', storefront);
  if (!base) return null;

  const initialNext = resource.relationships?.tracks
    ? (resource.relationships.tracks.next || null)
    : `/v1/catalog/${sf}/playlists/${id}/tracks?limit=${TRACKS_PAGE_SIZE}&l=en-US`;

  const tracks = await paginateTrackRelationship(
    storefront,
    'playlist',
    playlistId,
    base.artistName,
    base.tracks,
    initialNext,
    options
  );
  return { ...base, trackCount: Math.max(base.trackCount, tracks.length), tracks };
}

/** Fetch artist profile + discography albums. */
export async function fetchArtistDetails(storefront, artistId, options = {}) {
  const sf = encodeURIComponent(storefront);
  const id = encodeURIComponent(artistId);
  const [artistRes, albumsRes] = await Promise.allSettled([
    ampJson(`${AMP_BASE}/v1/catalog/${sf}/artists/${id}?l=en-US`, options),
    ampJson(`${AMP_BASE}/v1/catalog/${sf}/artists/${id}/albums?limit=100&l=en-US`, options),
  ]);

  const artistResource = artistRes.status === 'fulfilled' ? artistRes.value?.data?.[0] : null;
  const artist = normalizeCatalogResource(artistResource, 'artist', storefront);
  const albumList = albumsRes.status === 'fulfilled' ? (albumsRes.value?.data || []) : [];
  const albums = albumList
    .map((item) => normalizeCatalogResource(item, 'album', storefront))
    .filter(Boolean);

  if (!artist && albums.length === 0) return null;
  return { artist, albums };
}

/** Resolve any public Apple Music link into a rich item (plus albums for artists). */
export async function resolveCatalogUrl(rawUrl, options = {}) {
  const parsed = parseAppleMusicUrl(rawUrl);
  if (!parsed.valid) {
    const err = new Error(parsed.error || 'Invalid Apple Music URL.');
    err.code = 'INVALID_URL';
    throw err;
  }

  const sf = parsed.storefront;
  if (parsed.type === 'album') {
    const item = await fetchAlbumDetails(sf, parsed.id, options);
    return item ? { item } : null;
  }
  if (parsed.type === 'playlist') {
    const item = await fetchPlaylistDetails(sf, parsed.id, options);
    return item ? { item } : null;
  }
  if (parsed.type === 'song') {
    const body = await ampJson(
      `${AMP_BASE}/v1/catalog/${encodeURIComponent(sf)}/songs/${encodeURIComponent(parsed.id)}?l=en-US`,
      options
    );
    const item = normalizeCatalogResource(body?.data?.[0], 'song', sf);
    return item ? { item } : null;
  }
  if (parsed.type === 'artist') {
    const details = await fetchArtistDetails(sf, parsed.id, options);
    if (!details) return null;
    return {
      item: details.artist || {
        id: parsed.id,
        type: 'artist',
        title: `Artist ${parsed.id}`,
        artistName: `Artist ${parsed.id}`,
        artworkUrl: '',
        appleMusicUrl: parsed.cleanUrl,
        genre: '',
        trackCount: 0,
        tracks: [],
      },
      albums: details.albums,
    };
  }
  return null;
}

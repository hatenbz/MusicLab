import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv } from './testEnv.js';

createTestEnv('musiclab-discovery-recs-');
process.env.DISCOVERY_NAVIDROME_URL = 'http://navidrome.test';
process.env.LISTENBRAINZ_API_URL = 'https://lb.test';
process.env.LISTENBRAINZ_LABS_URL = 'https://labs.test';
process.env.DISCOVERY_STOREFRONT = 'us';

const realFetch = globalThis.fetch.bind(globalThis);
const AMP_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl';

const navCalls = [];
const lbCalls = [];
const labsCalls = [];
const ampCalls = [];
const searchCalls = [];
let handlers = null;

const jsonRes = (body, { status = 200, headers = {} } = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });

function defaultHandlers() {
  return {
    listens: () => [],
    metadataLookup: () => jsonRes({}),
    similar: () => jsonRes([]),
    appleMbid: (mbid) =>
      jsonRes([{ recording_mbid: mbid, artist_name: null, track_name: null, release_name: null, apple_music_track_ids: [] }]),
    appleMeta: ({ artist, track, release }) =>
      jsonRes([{ recording_mbid: null, artist_name: artist, track_name: track, release_name: release, apple_music_track_ids: [] }]),
    amp: (ids) =>
      jsonRes({
        data: ids.map((id) => ({
          id,
          type: 'songs',
          attributes: {
            name: `Song ${id}`,
            artistName: `Artist ${id}`,
            albumName: `Album ${id}`,
            releaseDate: '2024-01-01',
            artwork: { url: 'https://art.example/{w}x{h}.{f}' },
            trackCount: 1,
            url: `https://music.apple.com/us/song/${id}`,
            genreNames: ['Pop'],
            previews: [{ url: `https://preview.example/${id}.m4a` }]
          }
        }))
      }),
    ampSearch: () => jsonRes({ results: { songs: { data: [] } } })
  };
}

function resetHandlers() {
  navCalls.length = 0;
  lbCalls.length = 0;
  labsCalls.length = 0;
  ampCalls.length = 0;
  searchCalls.length = 0;
  handlers = defaultHandlers();
}

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);

  if (u.startsWith('http://navidrome.test/')) {
    const parsed = new URL(u);
    navCalls.push({ path: parsed.pathname, params: parsed.searchParams, init });
    if (parsed.pathname === '/auth/login') return jsonRes({ token: 'nd-jwt' });
    return jsonRes({ error: 'unexpected navidrome endpoint' }, { status: 500 });
  }

  if (u.startsWith('https://lb.test/')) {
    const parsed = new URL(u);
    lbCalls.push({ path: parsed.pathname, params: parsed.searchParams, init });
    if (parsed.pathname === '/1/validate-token') {
      const auth = init.headers?.Authorization ?? '';
      const token = auth.replace(/^Token\s+/i, '');
      return jsonRes({ valid: true, user_name: token.replace(/^lb-token-/, 'listener-') });
    }
    if (/^\/1\/user\/[^/]+\/listens$/.test(parsed.pathname)) {
      return jsonRes({ payload: { listens: handlers.listens(parsed, init) } });
    }
    if (parsed.pathname === '/1/metadata/lookup/') {
      return handlers.metadataLookup(
        {
          artist: parsed.searchParams.get('artist_name'),
          track: parsed.searchParams.get('recording_name'),
          release: parsed.searchParams.get('release_name')
        },
        parsed,
        init
      );
    }
    return jsonRes({ error: 'unexpected lb endpoint' }, { status: 500 });
  }

  if (u.startsWith('https://labs.test/')) {
    const parsed = new URL(u);
    labsCalls.push({ path: parsed.pathname, params: parsed.searchParams, init });
    if (parsed.pathname === '/similar-recordings/json') {
      return handlers.similar(parsed, init);
    }
    if (parsed.pathname === '/apple-music-id-from-mbid/json') {
      return handlers.appleMbid(parsed.searchParams.get('recording_mbid'), parsed, init);
    }
    if (parsed.pathname === '/apple-music-id-from-metadata/json') {
      return handlers.appleMeta(
        {
          artist: parsed.searchParams.get('artist_name'),
          track: parsed.searchParams.get('track_name'),
          release: parsed.searchParams.get('release_name')
        },
        parsed,
        init
      );
    }
    return jsonRes({ error: 'unexpected labs endpoint' }, { status: 500 });
  }

  if (u === 'https://music.apple.com/us/browse') {
    return new Response('<html><script src="/assets/index~test.js"></script></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' }
    });
  }
  if (u === 'https://music.apple.com/assets/index~test.js') {
    return new Response(`const devToken = "${AMP_TOKEN}";`, {
      status: 200,
      headers: { 'content-type': 'application/javascript' }
    });
  }

  if (u.startsWith('https://amp-api.music.apple.com/')) {
    const parsed = new URL(u);
    if (parsed.pathname.endsWith('/search')) {
      searchCalls.push({ url: parsed, init });
      return handlers.ampSearch(parsed, init);
    }
    ampCalls.push({ url: parsed, init });
    const ids = (parsed.searchParams.get('ids') ?? '').split(',').filter(Boolean);
    return handlers.amp(ids, parsed, init);
  }

  return realFetch(url, init);
};

const { createApp } = await import('../src/server.js');
const db = await import('../src/db.js');
const { hashPassword } = await import('../src/passwords.js');
const {
  selectDiverseSeeds,
  extractSeedCandidates,
  resolveSeedCandidates,
  aggregateSimilarRecordings
} = await import('../src/discovery/recommendations.js');

const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const NAMES = ['newcomer', 'disabled', 'empty', 'rec', 'search', 'noresults'];
const tokens = {};

for (const name of NAMES) {
  db.upsertUser({
    id: name,
    username: name,
    displayName: name,
    passwordHash: hashPassword(`pw-${name}`)
  });
}
for (const name of NAMES) {
  const res = await realFetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: name, password: `pw-${name}` })
  });
  assert.equal(res.status, 200);
  tokens[name] = (await res.json()).token;
}

async function api(path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await realFetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

async function configureUser(name, { syncEnabled = true } = {}) {
  const { res, data } = await api('/discovery/settings', {
    token: tokens[name],
    method: 'PUT',
    body: {
      navidromeUsername: `${name}-nd`,
      navidromePassword: `${name}-pass`,
      listenBrainzToken: `lb-token-${name}`,
      ...(syncEnabled ? { syncEnabled: true } : {})
    }
  });
  assert.equal(res.status, 200, JSON.stringify(data));
}

const SEED_A = 'a23ccdb8-765f-4b7d-b47a-63191b2f856f';
const SEED_B = '30d08f4c-d825-4ae1-b79c-44242cddd7c0';
const SEED_CACHE = '11111111-1111-4111-8111-111111111111';
const CAND_A = 'aaaaaaa1-1111-4111-8111-111111111111';
const CAND_B = 'bbbbbbb2-2222-4222-8222-222222222222';
const CAND_C = 'ccccccc3-3333-4333-8333-333333333333';
const CAND_D = 'ddddddd4-4444-4444-8444-444444444444';
const CAND_E = 'eeeeeee5-5555-4555-8555-555555555555';
const DEFAULT_ALGORITHM =
  'session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30_top_n_listeners_1000';

const similarItem = (mbid, name, artist, release, score, reference) => ({
  recording_mbid: mbid,
  recording_name: name,
  artist_credit_name: artist,
  artist_credit_mbids: ['11111111-1111-4111-8111-111111111111'],
  release_name: release,
  release_mbid: '22222222-2222-4222-8222-222222222222',
  caa_id: null,
  caa_release_mbid: null,
  score,
  reference_mbid: reference
});

test('seed helpers extract MBIDs with cache fallback, diversify artists, and aggregate scores', () => {
  const mediaRows = [
    { title: 'Cache Song', artist: 'Cache Artist', recordingMbid: SEED_CACHE }
  ];
  const listens = [
    { track_metadata: { artist_name: 'A', track_name: 'One', mbid_mapping: { recording_mbid: SEED_A } } },
    { track_metadata: { artist_name: 'B', track_name: 'Two', additional_info: { recording_mbid: SEED_B } } },
    { track_metadata: { artist_name: 'Cache Artist', track_name: 'Cache Song', additional_info: {} } },
    { track_metadata: { artist_name: 'A', track_name: 'One', mbid_mapping: { recording_mbid: SEED_A.toUpperCase() } } },
    { track_metadata: { artist_name: 'Unknown', track_name: 'None' } }
  ];
  const candidates = extractSeedCandidates(listens, mediaRows);
  assert.deepEqual(
    candidates.map((c) => c.mbid),
    [SEED_A, SEED_B, SEED_CACHE]
  );

  const many = Array.from({ length: 25 }, (_, i) => ({
    mbid: `mbid-${i}`,
    artist: i < 5 ? 'Repeat Artist' : `Artist ${i}`,
    title: `Track ${i}`
  }));
  const seeds = selectDiverseSeeds(many, 20);
  assert.equal(seeds.length, 20);
  assert.equal(seeds[0].mbid, 'mbid-0');
  assert.equal(new Set(seeds.map((s) => s.artist.toLowerCase())).size, 20);
  assert.equal(seeds.some((s) => s.mbid === 'mbid-1'), false);

  const aggregated = aggregateSimilarRecordings(
    [
      { recordingMbid: CAND_A, recordingName: 'A', artistName: 'AA', releaseName: 'RA', score: 10 },
      { recordingMbid: CAND_A, recordingName: 'A', artistName: 'AA', releaseName: 'RA', score: 15 },
      { recordingMbid: SEED_A, recordingName: 'Seed', artistName: 'S', releaseName: 'RS', score: 99 },
      { recordingMbid: CAND_B, recordingName: 'B', artistName: 'BB', releaseName: 'RB', score: 20 }
    ],
    { excludeMbids: new Set([SEED_A]), maxCandidates: 10 }
  );
  assert.deepEqual(aggregated.map((entry) => entry.recordingMbid), [CAND_A, CAND_B]);
  assert.equal(aggregated[0].score, 25);
  assert.equal(aggregated[0].hits, 2);
});

test('resolveSeedCandidates resolves missing MBIDs via ListenBrainz metadata lookup', async () => {
  const lookupCalls = [];
  const lookupFetch = async (url, init = {}) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.origin + parsed.pathname, 'https://lb.test/1/metadata/lookup/');
    lookupCalls.push({
      artist: parsed.searchParams.get('artist_name'),
      track: parsed.searchParams.get('recording_name'),
      release: parsed.searchParams.get('release_name'),
      auth: init.headers?.Authorization
    });
    if (parsed.searchParams.get('recording_name') === 'Mapped Song') {
      return jsonRes({ recording_mbid: SEED_B.toUpperCase(), recording_name: 'Mapped Song' });
    }
    return jsonRes({});
  };

  const listens = [
    {
      track_metadata: {
        artist_name: 'Mapped Artist',
        track_name: 'Mapped Song',
        release_name: 'Mapped Album',
        mbid_mapping: { recording_mbid: SEED_A }
      }
    },
    {
      track_metadata: {
        artist_name: 'Untagged Artist',
        track_name: 'Mapped Song',
        release_name: 'Untagged Album'
      }
    },
    {
      track_metadata: { artist_name: 'Untagged Artist', track_name: 'Mapped Song' }
    },
    {
      track_metadata: { artist_name: 'Unknown Artist', track_name: 'Missing Song' }
    }
  ];

  const candidates = await resolveSeedCandidates(listens, [], { token: 'lookup-token', fetchImpl: lookupFetch });
  assert.deepEqual(candidates.map((c) => c.mbid), [SEED_A, SEED_B]);
  assert.equal(lookupCalls.length, 2, 'duplicate metadata lookups are deduped');
  assert.equal(lookupCalls[0].auth, 'Token lookup-token');
  assert.deepEqual(lookupCalls[0], {
    artist: 'Untagged Artist',
    track: 'Mapped Song',
    release: 'Untagged Album',
    auth: 'Token lookup-token'
  });

  // Without a token no lookups are attempted.
  const noToken = await resolveSeedCandidates(listens, [], { token: null, fetchImpl: lookupFetch });
  assert.deepEqual(noToken.map((c) => c.mbid), [SEED_A]);
});

test('recommendations require configured and enabled discovery settings', async () => {
  resetHandlers();

  const unconfigured = await api('/discovery/recommendations', { token: tokens.newcomer });
  assert.equal(unconfigured.res.status, 400);
  assert.equal(unconfigured.data.error.code, 'DISCOVERY_NOT_CONFIGURED');

  await configureUser('newcomer', { syncEnabled: false });
  const disabled = await api('/discovery/recommendations', { token: tokens.newcomer });
  assert.equal(disabled.res.status, 409);
  assert.equal(disabled.data.error.code, 'DISCOVERY_NOT_ENABLED');
});

test('NO_LISTENING_HISTORY is returned when no seeds exist and no cache is present', async () => {
  resetHandlers();
  await configureUser('empty');
  resetHandlers();

  const { res, data } = await api('/discovery/recommendations', { token: tokens.empty });
  assert.equal(res.status, 404);
  assert.equal(data.error.code, 'NO_LISTENING_HISTORY');

  const listensCall = lbCalls.find((c) => /\/listens$/.test(c.path));
  assert.equal(listensCall.params.get('count'), '200');
  assert.equal(listensCall.init.headers.Authorization, 'Token lb-token-empty');
  assert.equal(labsCalls.length, 0);
});

test('pipeline generates, caches, reuses apple cache, and serves stale cache on failures', async () => {
  resetHandlers();
  await configureUser('rec');
  resetHandlers();

  db.upsertDiscoveryMediaCache({
    mediaFileId: 'mf-cache',
    title: 'Cache Song',
    artist: 'Cache Artist',
    album: 'Cache Album',
    recordingMbid: SEED_CACHE,
    durationMs: 1000
  });

  handlers.listens = () => [
    {
      listened_at: 1700000100,
      track_metadata: {
        artist_name: 'Artist A',
        track_name: 'Song A',
        mbid_mapping: { recording_mbid: SEED_A }
      }
    },
    {
      listened_at: 1700000050,
      track_metadata: {
        artist_name: 'Artist B',
        track_name: 'Song B',
        additional_info: { recording_mbid: SEED_B }
      }
    },
    {
      listened_at: 1700000000,
      track_metadata: { artist_name: 'Cache Artist', track_name: 'Cache Song' }
    },
    {
      listened_at: 1699999900,
      track_metadata: {
        artist_name: 'Artist A',
        track_name: 'Song A',
        mbid_mapping: { recording_mbid: SEED_A }
      }
    }
  ];

  const allSimilar = [
    similarItem(SEED_A, 'Seed Again', 'Seed Artist', 'Seed Album', 100, SEED_B),
    similarItem(CAND_A, 'Candidate A', 'Artist A2', 'Album A', 90, SEED_A),
    similarItem(CAND_A, 'Candidate A', 'Artist A2', 'Album A', 50, SEED_B),
    similarItem(CAND_B, 'Candidate B', 'Artist B2', 'Album B', 80, SEED_A),
    similarItem(CAND_C, 'Candidate C', 'Artist C2', 'Album C', 70, SEED_CACHE),
    similarItem(CAND_D, 'Candidate D', 'Artist D2', 'Album D', 60, SEED_A),
    similarItem(CAND_E, 'Candidate E', 'Artist E2', 'Album E', 50, SEED_B)
  ];
  handlers.similar = (parsed) => {
    assert.equal(parsed.searchParams.get('algorithm'), DEFAULT_ALGORITHM);
    const requested = new Set(parsed.searchParams.getAll('recording_mbids'));
    return jsonRes(allSimilar.filter((item) => requested.has(item.reference_mbid)));
  };
  const appleTracks = {
    [CAND_A]: ['1001'],
    [CAND_B]: ['1002'],
    [CAND_C]: ['1003'],
    [CAND_D]: [],
    [CAND_E]: []
  };
  handlers.appleMbid = (mbid) =>
    jsonRes([
      {
        recording_mbid: mbid,
        artist_name: null,
        track_name: null,
        release_name: null,
        apple_music_track_ids: appleTracks[mbid] ?? []
      }
    ]);
  const metadataCalls = [];
  handlers.appleMeta = ({ artist, track, release }) => {
    metadataCalls.push({ artist, track, release });
    const ids = track === 'Candidate D' ? ['1004'] : [];
    return jsonRes([
      {
        recording_mbid: null,
        artist_name: artist,
        track_name: track,
        release_name: release,
        apple_music_track_ids: ids
      }
    ]);
  };

  const { res, data } = await api('/discovery/recommendations', { token: tokens.rec });
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.stale, false);
  assert.equal(data.seedCount, 3);
  assert.equal(data.items.length, 4);
  assert.deepEqual(
    data.items.map((entry) => [entry.id, entry.appleTrackId, entry.score]),
    [
      [CAND_A, '1001', 140],
      [CAND_C, '1003', 70],
      [CAND_B, '1002', 80],
      [CAND_D, '1004', 60]
    ]
  );
  assert.equal(data.items.some((entry) => entry.id === SEED_A), false);

  const firstItem = data.items[0].item;
  assert.equal(firstItem.id, '1001');
  assert.equal(firstItem.type, 'song');
  assert.equal(firstItem.title, 'Song 1001');
  assert.equal(firstItem.artistName, 'Artist 1001');
  assert.equal(firstItem.previewUrl, 'https://preview.example/1001.m4a');
  assert.equal(firstItem.artworkUrl, 'https://art.example/600x600.jpg');
  assert.equal(firstItem.appleMusicUrl, 'https://music.apple.com/us/song/1001');

  const generatedMs = Date.parse(data.generatedAt);
  assert.ok(Number.isFinite(generatedMs));
  assert.equal(Date.parse(data.expiresAt) - generatedMs, 6 * 60 * 60 * 1000);

  const similarCalls = labsCalls.filter((c) => c.path === '/similar-recordings/json');
  assert.deepEqual(
    similarCalls.flatMap((c) => c.params.getAll('recording_mbids')),
    [SEED_A, SEED_B, SEED_CACHE]
  );
  assert.deepEqual(
    metadataCalls.slice().sort((a, b) => a.track.localeCompare(b.track)),
    [
      { artist: 'Artist D2', track: 'Candidate D', release: 'Album D' },
      { artist: 'Artist E2', track: 'Candidate E', release: 'Album E' }
    ]
  );
  assert.equal(labsCalls.filter((c) => c.path.startsWith('/apple-music-id-from-mbid')).length, 5);
  assert.equal(labsCalls.filter((c) => c.path.startsWith('/apple-music-id-from-metadata')).length, 2);
  assert.equal(searchCalls.length, 1, 'unmatched candidate falls back to Apple catalog search');
  assert.equal(searchCalls[0].url.pathname, '/v1/catalog/us/search');
  assert.equal(searchCalls[0].url.searchParams.get('types'), 'songs');
  assert.equal(searchCalls[0].url.searchParams.get('term'), 'Artist E2 Candidate E');
  assert.equal(ampCalls.length, 1);
  assert.equal(ampCalls[0].init.headers.Authorization, `Bearer ${AMP_TOKEN}`);
  assert.deepEqual(ampCalls[0].url.searchParams.get('ids').split(',').sort(), [
    '1001',
    '1002',
    '1003',
    '1004'
  ]);

  const serialized = JSON.stringify(data);
  assert.doesNotMatch(serialized, /lb-token-rec|rec-pass|nd-jwt|v1:|eyJhbGci/);

  assert.equal(db.getDiscoveryAppleCache(CAND_A).status, 'found');
  assert.equal(db.getDiscoveryAppleCache(CAND_A).appleTrackId, '1001');
  assert.equal(db.getDiscoveryAppleCache(CAND_E).status, 'not_found');
  assert.equal(db.getDiscoveryAppleCache(CAND_E).appleTrackId, null);
  assert.ok(db.getDiscoveryRecommendations('rec'));

  // Cached response: no upstream calls.
  const labsBefore = labsCalls.length;
  const lbBefore = lbCalls.length;
  const ampBefore = ampCalls.length;
  const cached = await api('/discovery/recommendations', { token: tokens.rec });
  assert.equal(cached.res.status, 200);
  assert.equal(cached.data.stale, false);
  assert.equal(cached.data.generatedAt, data.generatedAt);
  assert.equal(cached.data.items.length, 4);
  assert.equal(labsCalls.length, labsBefore);
  assert.equal(lbCalls.length, lbBefore);
  assert.equal(ampCalls.length, ampBefore);

  // refresh=1 within cooldown returns cached without regenerating.
  const cooled = await api('/discovery/recommendations?refresh=1', { token: tokens.rec });
  assert.equal(cooled.res.status, 200);
  assert.equal(cooled.data.generatedAt, data.generatedAt);
  assert.equal(labsCalls.length, labsBefore);
  assert.equal(lbCalls.length, lbBefore);
  assert.equal(ampCalls.length, ampBefore);

  // Removing the recommendation cache keeps per-recording Apple cache hot.
  db.deleteDiscoveryRecommendations('rec');
  const refreshed = await api('/discovery/recommendations', { token: tokens.rec });
  assert.equal(refreshed.res.status, 200, JSON.stringify(refreshed.data));
  assert.equal(refreshed.data.items.length, 4);
  assert.deepEqual(
    refreshed.data.items.map((entry) => entry.id),
    [CAND_A, CAND_C, CAND_B, CAND_D]
  );
  const newLabs = labsCalls.slice(labsBefore);
  assert.equal(newLabs.length, 3, 'only per-seed similar-recordings should run');
  assert.ok(newLabs.every((c) => c.path === '/similar-recordings/json'));
  assert.equal(ampCalls.length, ampBefore + 1);

  // Expired cache is served stale when generation fails.
  const stalePayload = {
    generatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    expiresAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    seedCount: 1,
    items: [
      {
        id: 'stale-entry',
        recordingMbid: 'stale-entry',
        score: 1,
        appleTrackId: '999',
        item: {
          id: '999',
          type: 'song',
          title: 'Stale Song',
          artistName: 'Stale Artist',
          albumName: '',
          releaseDate: '',
          artworkUrl: '',
          trackCount: 1,
          appleMusicUrl: 'https://music.apple.com/us/song/999',
          genre: '',
          isSingle: false,
          previewUrl: null,
          tracks: []
        }
      }
    ]
  };
  db.saveDiscoveryRecommendations('rec', {
    payloadJson: JSON.stringify(stalePayload),
    generatedAt: stalePayload.generatedAt,
    expiresAt: stalePayload.expiresAt
  });
  handlers.similar = () => jsonRes({ error: 'upstream down' }, { status: 503 });

  const stale = await api('/discovery/recommendations', { token: tokens.rec });
  assert.equal(stale.res.status, 200);
  assert.equal(stale.data.stale, true);
  assert.equal(stale.data.items[0].id, 'stale-entry');

  // Without cached data, the Labs failure surfaces as a 502.
  db.deleteDiscoveryRecommendations('rec');
  const failed = await api('/discovery/recommendations', { token: tokens.rec });
  assert.equal(failed.res.status, 502);
  assert.equal(failed.data.error.code, 'LABS_UNAVAILABLE');
});

test('Apple catalog search fallback resolves candidates missing from Labs', async () => {
  resetHandlers();
  await configureUser('search');
  resetHandlers();

  const searchCandA = '5a5a5a51-1111-4111-8111-111111111111';
  const searchCandB = '5b5b5b52-2222-4222-8222-222222222222';
  handlers.listens = () => [
    {
      listened_at: 1700000100,
      track_metadata: {
        artist_name: 'Artist A',
        track_name: 'Song A',
        mbid_mapping: { recording_mbid: SEED_A }
      }
    }
  ];
  handlers.similar = () =>
    jsonRes([
      similarItem(searchCandA, 'Candidate Search', 'Search Artist', 'Some Album', 90, SEED_A),
      similarItem(searchCandB, 'Candidate Two', 'Other Artist', 'Other Album', 80, SEED_A)
    ]);
  handlers.ampSearch = (parsed) => {
    const term = parsed.searchParams.get('term');
    if (term === 'Search Artist Candidate Search') {
      return jsonRes({
        results: {
          songs: {
            data: [
              {
                id: 'unsure-match',
                type: 'songs',
                attributes: { name: 'Unrelated Track', artistName: 'Search Artist' }
              },
              {
                id: '2001',
                type: 'songs',
                attributes: {
                  name: 'Candidate Search',
                  artistName: 'Search Artist',
                  albumName: 'Some Album',
                  url: 'https://music.apple.com/us/song/2001',
                  previews: [{ url: 'https://preview.example/2001.m4a' }]
                }
              }
            ]
          }
        }
      });
    }
    return jsonRes({
      results: {
        songs: {
          data: [
            {
              id: 'wrong-artist',
              type: 'songs',
              attributes: { name: 'Candidate Two', artistName: 'Someone Else' }
            }
          ]
        }
      }
    });
  };

  const { res, data } = await api('/discovery/recommendations', { token: tokens.search });
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].recordingMbid, searchCandA);
  assert.equal(data.items[0].item.id, '2001');
  assert.equal(data.items[0].item.previewUrl, 'https://preview.example/2001.m4a');
  assert.equal(searchCalls.length, 2);
  assert.equal(db.getDiscoveryAppleCache(searchCandA).status, 'found');
  assert.equal(db.getDiscoveryAppleCache(searchCandA).appleTrackId, '2001');
  assert.equal(db.getDiscoveryAppleCache(searchCandB).status, 'not_found');
});

test('empty recommendation results are not cached and can be retried', async () => {
  resetHandlers();
  await configureUser('noresults');
  resetHandlers();

  const noResultCand = '6a6a6a61-1111-4111-8111-111111111111';
  handlers.listens = () => [
    {
      listened_at: 1700000100,
      track_metadata: {
        artist_name: 'Artist A',
        track_name: 'Song A',
        mbid_mapping: { recording_mbid: SEED_A }
      }
    }
  ];
  handlers.similar = () =>
    jsonRes([similarItem(noResultCand, 'Unresolvable', 'Nobody', 'Nowhere', 90, SEED_A)]);

  const first = await api('/discovery/recommendations', { token: tokens.noresults });
  assert.equal(first.res.status, 404);
  assert.equal(first.data.error.code, 'NO_RECOMMENDATIONS');
  assert.equal(db.getDiscoveryRecommendations('noresults'), null);

  // A previously stored empty payload is ignored rather than served.
  db.saveDiscoveryRecommendations('noresults', {
    payloadJson: JSON.stringify({
      generatedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
      seedCount: 1,
      items: []
    }),
    generatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
  });
  const similarBefore = labsCalls.filter((c) => c.path === '/similar-recordings/json').length;
  const second = await api('/discovery/recommendations', { token: tokens.noresults });
  assert.equal(second.res.status, 404);
  assert.equal(second.data.error.code, 'NO_RECOMMENDATIONS');
  assert.equal(
    labsCalls.filter((c) => c.path === '/similar-recordings/json').length,
    similarBefore + 1,
    'empty cache did not short-circuit regeneration'
  );
});

test('concurrent recommendation requests for the same user deduplicate upstream generation', async () => {
  resetHandlers();
  await configureUser('search');
  resetHandlers();

  const dedupeCand = '7a7a7a71-1111-4111-8111-111111111111';
  handlers.listens = () => [
    {
      listened_at: 1700000100,
      track_metadata: {
        artist_name: 'Artist A',
        track_name: 'Song A',
        mbid_mapping: { recording_mbid: SEED_A }
      }
    }
  ];
  handlers.similar = async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return jsonRes([similarItem(dedupeCand, 'Go', 'The Band', 'Album', 90, SEED_A)]);
  };
  handlers.ampSearch = () =>
    jsonRes({
      results: {
        songs: {
          data: [
            // Short substring "go" must NOT falsely match "Going Home"
            { id: '9999', type: 'songs', attributes: { name: 'Going Home', artistName: 'The Band' } },
            {
              id: '3001',
              type: 'songs',
              attributes: {
                name: 'Go',
                artistName: 'The Band',
                url: 'https://music.apple.com/us/song/3001',
                previews: [{ url: 'https://preview.example/3001.m4a' }]
              }
            }
          ]
        }
      }
    });

  const [a, b] = await Promise.all([
    api('/discovery/recommendations', { token: tokens.search }),
    api('/discovery/recommendations', { token: tokens.search })
  ]);
  assert.equal(a.res.status, 200, JSON.stringify(a.data));
  assert.equal(b.res.status, 200, JSON.stringify(b.data));
  assert.equal(a.data.items.length, 1);
  assert.equal(a.data.items[0].item.id, '3001', 'exact match beats short-substring false positive');
  assert.equal(
    labsCalls.filter((c) => c.path === '/similar-recordings/json').length,
    1,
    'concurrent requests share a single generation pass'
  );
});

test('recommendations exclude tracks already in user Navidrome history and include seed attribution', async () => {
  resetHandlers();
  await configureUser('search');
  resetHandlers();

  const ownedCand = '8a8a8a81-1111-4111-8111-111111111111';
  const freshCand = '8b8b8b82-2222-4222-8222-222222222222';
  // Record an older synced track from the user's Navidrome library.
  db.upsertDiscoveryMediaCache({
    mediaFileId: 'mf-owned-1',
    title: 'Already Owned Track',
    artist: 'Owned Artist',
    album: 'Owned Album',
    recordingMbid: null,
    durationMs: 180000
  });
  db.recordDiscoverySyncBatch('search', {
    scrobbles: [
      {
        scrobbleKey: 'mf-owned-1:1690000000',
        mediaFileId: 'mf-owned-1',
        submissionTime: 1690000000,
        recordingMbid: null,
        listenedAt: 1690000000,
        status: 'synced'
      }
    ],
    cursorTime: 1690000000,
    status: 'ok'
  });

  handlers.listens = () => [
    {
      listened_at: 1700000100,
      track_metadata: {
        artist_name: 'Seed Artist',
        track_name: 'Seed Track',
        mbid_mapping: { recording_mbid: SEED_A }
      }
    }
  ];
  handlers.similar = () =>
    jsonRes([
      similarItem(ownedCand, 'Already Owned Track', 'Owned Artist', 'Owned Album', 99, SEED_A),
      similarItem(freshCand, 'Brand New Song', 'New Artist', 'New Album', 85, SEED_A)
    ]);
  handlers.appleMbid = (mbid) => {
    if (mbid === freshCand) return jsonRes([{ apple_music_track_ids: ['4001'] }]);
    return jsonRes([]);
  };

  const { res, data } = await api('/discovery/recommendations', { token: tokens.search });
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.items.length, 1, 'already-owned library track is excluded');
  assert.equal(data.items[0].recordingMbid, freshCand);
  assert.equal(data.items[0].seedTitle, 'Seed Track');
  assert.equal(data.items[0].seedArtist, 'Seed Artist');
});

test('aggregateSimilarRecordings interleaves candidates across seeds so one mainstream seed cannot monopolize slots', () => {
  const result = aggregateSimilarRecordings(
    [
      { recordingMbid: 'niche-1', artistName: 'Niche', recordingName: 'N1', score: 40, referenceMbid: SEED_A },
      { recordingMbid: 'niche-2', artistName: 'Niche', recordingName: 'N2', score: 30, referenceMbid: SEED_A },
      { recordingMbid: 'pop-1', artistName: 'Pop', recordingName: 'P1', score: 300, referenceMbid: SEED_B },
      { recordingMbid: 'pop-2', artistName: 'Pop', recordingName: 'P2', score: 290, referenceMbid: SEED_B },
      { recordingMbid: 'pop-3', artistName: 'Pop', recordingName: 'P3', score: 280, referenceMbid: SEED_B }
    ],
    { seedOrder: [SEED_A, SEED_B], maxCandidates: 4 }
  );
  assert.deepEqual(
    result.map((r) => r.recordingMbid),
    ['niche-1', 'pop-1', 'niche-2', 'pop-2']
  );
});

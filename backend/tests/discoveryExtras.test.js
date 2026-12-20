import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv } from './testEnv.js';

createTestEnv('musiclab-discovery-extras-');
process.env.DISCOVERY_NAVIDROME_URL = 'http://navidrome.test';
process.env.LISTENBRAINZ_API_URL = 'https://lb.test';
process.env.LISTENBRAINZ_LABS_URL = 'https://labs.test';
process.env.DISCOVERY_STOREFRONT = 'us';

const realFetch = globalThis.fetch.bind(globalThis);
const AMP_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl';

const jsonRes = (body, { status = 200, headers = {} } = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });

let handlers = {};
function resetHandlers() {
  handlers = {
    songs: () => jsonRes([], { headers: { 'x-total-count': '0' } }),
    albums: () => jsonRes([], { headers: { 'x-total-count': '0' } }),
    ampSearch: () => jsonRes({ results: {} }),
    ampArtist: () => jsonRes({ data: [] }),
    ampArtistAlbums: () => jsonRes({ data: [] })
  };
}

globalThis.fetch = async (url, init = {}) => {
  const s = String(url);
  if (s.startsWith('http://127.0.0.1:') || s.startsWith('http://localhost:')) {
    return realFetch(url, init);
  }
  const parsed = new URL(s);
  if (s.startsWith('http://navidrome.test/auth/login')) {
    return jsonRes({ token: 'nd-jwt-extras', username: 'alice' });
  }
  if (s.startsWith('http://navidrome.test/api/song')) {
    return handlers.songs(parsed);
  }
  if (s.startsWith('http://navidrome.test/api/album')) {
    return handlers.albums(parsed);
  }
  if (s.startsWith('https://lb.test/1/validate-token')) {
    return jsonRes({ valid: true, user_name: 'lb-alice' });
  }
  if (s === 'https://music.apple.com/us/browse') {
    return new Response('<script type="module" src="/assets/index~test.js"></script>', {
      status: 200,
      headers: { 'content-type': 'text/html' }
    });
  }
  if (s === 'https://music.apple.com/assets/index~test.js') {
    return new Response(`const devToken = "${AMP_TOKEN}";`, {
      status: 200,
      headers: { 'content-type': 'application/javascript' }
    });
  }
  if (s.startsWith('https://amp-api.music.apple.com/v1/catalog/us/search')) {
    return handlers.ampSearch(parsed);
  }
  if (/^https:\/\/amp-api\.music\.apple\.com\/v1\/catalog\/us\/artists\/[^/]+\/albums/.test(s)) {
    return handlers.ampArtistAlbums(parsed);
  }
  if (/^https:\/\/amp-api\.music\.apple\.com\/v1\/catalog\/us\/artists\/[^/]+/.test(s)) {
    return handlers.ampArtist(parsed);
  }
  throw new Error(`Unexpected fetch URL: ${s}`);
};

const { createApp } = await import('../src/server.js');
const db = await import('../src/db.js');
const { hashPassword } = await import('../src/passwords.js');
const { resetNavidromeClientCache } = await import('../src/discovery/navidromeNative.js');
const { resetLibraryIndexCache, normalizeLibraryText, makeLibraryKey } = await import('../src/discovery/library.js');

const app = createApp();
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const alice = { id: 'alice', username: 'alice' };
db.upsertUser({
  id: 'alice',
  username: 'alice',
  displayName: 'Alice',
  passwordHash: hashPassword('password-alice-123')
});
const loginRes = await realFetch(`${baseUrl}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'alice', password: 'password-alice-123' })
});
const aliceToken = (await loginRes.json()).token;

after(() => {
  globalThis.fetch = realFetch;
  server.close();
});

async function api(path, { method = 'GET', body } = {}) {
  const res = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${aliceToken}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { res, data: await res.json().catch(() => null) };
}

async function configureAlice() {
  resetHandlers();
  resetNavidromeClientCache();
  resetLibraryIndexCache();
  const { res } = await api('/discovery/settings', {
    method: 'PUT',
    body: {
      navidromeUsername: 'alice',
      navidromePassword: 'secret',
      listenBrainzToken: 'lb-tok',
      syncEnabled: true
    }
  });
  assert.equal(res.status, 200);
}

test('normalizeLibraryText and makeLibraryKey strip deluxe/single suffixes cleanly', () => {
  assert.equal(normalizeLibraryText('KATAMARI (Single)'), 'katamari');
  assert.equal(normalizeLibraryText('After Hours - Deluxe'), 'after hours - deluxe'.replace(/[^\p{L}\p{N}]+/gu, ' ').trim());
  assert.equal(normalizeLibraryText('Freaks - Single'), 'freaks');
  assert.equal(makeLibraryKey('femtanyl', 'KATAMARI [Remix]'), 'femtanyl|katamari');
});

test('POST /discovery/dismiss removes item from cached recommendations and persists dismissal', async () => {
  await configureAlice();
  const now = new Date().toISOString();
  const later = new Date(Date.now() + 3600_000).toISOString();
  db.saveDiscoveryRecommendations(alice.id, {
    generatedAt: now,
    expiresAt: later,
    payloadJson: JSON.stringify({
      generatedAt: now,
      expiresAt: later,
      seedCount: 2,
      items: [
        { id: 'mbid-1', recordingMbid: 'mbid-1', score: 10, appleTrackId: '101', item: { id: '101', type: 'song', title: 'Keep', artistName: 'A' } },
        { id: 'mbid-2', recordingMbid: 'mbid-2', score: 9, appleTrackId: '102', item: { id: '102', type: 'song', title: 'Hide', artistName: 'B' } }
      ]
    })
  });

  const dismiss = await api('/discovery/dismiss', {
    method: 'POST',
    body: { recordingMbid: 'mbid-2', appleTrackId: '102' }
  });
  assert.equal(dismiss.res.status, 200);
  assert.equal(dismiss.data.ok, true);

  const recs = await api('/discovery/recommendations');
  assert.equal(recs.res.status, 200);
  assert.deepEqual(recs.data.items.map((i) => i.id), ['mbid-1']);
  assert.equal(db.listDiscoveryDismissed(alice.id).length, 1);

  const cleared = await api('/discovery/dismiss', { method: 'DELETE' });
  assert.equal(cleared.res.status, 200);
  assert.equal(cleared.data.cleared, 1);
});

test('GET /discovery/library-index builds normalized song and album key sets from Navidrome', async () => {
  await configureAlice();
  handlers.songs = () =>
    jsonRes(
      [
        { title: 'KATAMARI', artist: 'femtanyl', albumArtist: 'femtanyl' },
        { title: 'Freaks (Remix)', artist: 'Surf Curse' }
      ],
      { headers: { 'x-total-count': '2' } }
    );
  handlers.albums = () =>
    jsonRes([{ name: 'CHASER - EP', artist: 'femtanyl', albumArtist: 'femtanyl' }], {
      headers: { 'x-total-count': '1' }
    });

  const { res, data } = await api('/discovery/library-index?refresh=1');
  assert.equal(res.status, 200);
  assert.equal(data.source, 'navidrome');
  assert.ok(data.songKeys.includes('femtanyl|katamari'));
  assert.ok(data.songKeys.includes('surf curse|freaks'));
  assert.ok(data.albumKeys.includes('femtanyl|chaser'));
});

test('GET /discovery/stats aggregates listens, duration, top artists, top tracks, and daily activity', async () => {
  await configureAlice();
  const nowSec = Math.floor(Date.now() / 1000);
  db.upsertDiscoveryMediaCache({
    mediaFileId: 'mf-stat-1',
    title: 'KATAMARI',
    artist: 'femtanyl',
    album: 'CHASER',
    recordingMbid: null,
    durationMs: 150000
  });
  db.upsertDiscoveryMediaCache({
    mediaFileId: 'mf-stat-2',
    title: 'selah',
    artist: 'bunii',
    album: 'selah',
    recordingMbid: null,
    durationMs: 120000
  });
  db.recordDiscoverySyncBatch(alice.id, {
    scrobbles: [
      { scrobbleKey: 'mf-stat-1:1', mediaFileId: 'mf-stat-1', submissionTime: nowSec - 300, status: 'synced' },
      { scrobbleKey: 'mf-stat-1:2', mediaFileId: 'mf-stat-1', submissionTime: nowSec - 200, status: 'synced' },
      { scrobbleKey: 'mf-stat-2:1', mediaFileId: 'mf-stat-2', submissionTime: nowSec - 100, status: 'synced' }
    ],
    cursorTime: nowSec - 100,
    status: 'ok'
  });

  const { res, data } = await api('/discovery/stats?range=7d');
  assert.equal(res.status, 200);
  assert.equal(data.range, '7d');
  assert.equal(data.totalListens, 3);
  assert.equal(data.uniqueTracks, 2);
  assert.equal(data.uniqueArtists, 2);
  assert.equal(data.totalDurationMs, 420000);
  assert.equal(data.topArtists[0].artist, 'femtanyl');
  assert.equal(data.topArtists[0].playCount, 2);
  assert.equal(data.topTracks[0].title, 'KATAMARI');
  assert.equal(data.dailyActivity.length, 7);
  assert.equal(typeof data.currentStreak, 'number');
  assert.equal(typeof data.longestStreak, 'number');
  assert.equal(typeof data.activeDays, 'number');
});

test('listening streak counts consecutive local calendar days across gaps', () => {
  const bob = { id: 'bob-streak', username: 'bob-streak' };
  db.upsertUser({
    id: bob.id,
    username: bob.username,
    displayName: 'Bob',
    passwordHash: hashPassword('password-bob-123')
  });

  const localNoonSeconds = (daysAgo) => {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - daysAgo);
    return Math.floor(d.getTime() / 1000);
  };

  // Current streak: today, yesterday, 2 days ago (3 days).
  // Gap at 3 days ago. Longest run: 4-8 days ago (5 days). Gap at 9. Lone day at 12.
  const offsets = [0, 1, 2, 4, 5, 6, 7, 8, 12];
  db.recordDiscoverySyncBatch(bob.id, {
    scrobbles: offsets.map((off) => ({
      scrobbleKey: `streak-${off}`,
      mediaFileId: `mf-streak-${off}`,
      submissionTime: localNoonSeconds(off),
      status: 'synced'
    })),
    cursorTime: localNoonSeconds(0),
    status: 'ok'
  });

  const stats = db.getDiscoveryListeningStats(bob.id, { sinceSeconds: 0, limit: 10, days: 7 });
  assert.equal(stats.currentStreak, 3);
  assert.equal(stats.longestStreak, 5);
  assert.equal(stats.activeDays, 9);

  // Streak stays alive if the last listen was yesterday, and resets after a missed day.
  assert.deepEqual(
    db.computeListeningStreak([], new Date(2026, 0, 2, 12)),
    { currentStreak: 0, longestStreak: 0, activeDays: 0 }
  );
  assert.equal(
    db.computeListeningStreak(['2026-01-01', '2026-01-02'], new Date(2026, 0, 2, 12)).currentStreak,
    2
  );
  assert.equal(
    db.computeListeningStreak(['2026-01-01', '2026-01-02'], new Date(2026, 0, 3, 12)).currentStreak,
    2
  );
  assert.equal(
    db.computeListeningStreak(['2026-01-01', '2026-01-02'], new Date(2026, 0, 4, 12)).currentStreak,
    0
  );
});

test('GET /discovery/releases surfaces recent albums/singles from user top artists', async () => {
  await configureAlice();
  const nowSec = Math.floor(Date.now() / 1000);
  db.upsertDiscoveryMediaCache({
    mediaFileId: 'mf-rel-1',
    title: 'KATAMARI',
    artist: 'femtanyl',
    album: 'CHASER',
    recordingMbid: null,
    durationMs: 150000
  });
  db.recordDiscoverySyncBatch(alice.id, {
    scrobbles: [
      { scrobbleKey: 'mf-rel-1:1', mediaFileId: 'mf-rel-1', submissionTime: nowSec - 50, status: 'synced' }
    ],
    cursorTime: nowSec - 50,
    status: 'ok'
  });

  const recentDate = new Date(Date.now() - 10 * 86400_000).toISOString().slice(0, 10);
  const oldDate = '2020-01-01';

  handlers.ampSearch = () =>
    jsonRes({
      results: {
        artists: {
          data: [{ id: 'art-1', type: 'artists', attributes: { name: 'femtanyl' } }]
        }
      }
    });
  handlers.ampArtist = () =>
    jsonRes({ data: [{ id: 'art-1', type: 'artists', attributes: { name: 'femtanyl' } }] });
  handlers.ampArtistAlbums = () =>
    jsonRes({
      data: [
        {
          id: 'alb-new',
          type: 'albums',
          attributes: {
            name: 'Brand New Single',
            artistName: 'femtanyl',
            releaseDate: recentDate,
            isSingle: true,
            trackCount: 1,
            url: 'https://music.apple.com/us/album/alb-new'
          }
        },
        {
          id: 'alb-old',
          type: 'albums',
          attributes: {
            name: 'Ancient Album',
            artistName: 'femtanyl',
            releaseDate: oldDate,
            isSingle: false,
            trackCount: 10,
            url: 'https://music.apple.com/us/album/alb-old'
          }
        }
      ]
    });

  const { res, data } = await api('/discovery/releases?refresh=1');
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].id, 'alb-new');
  assert.equal(data.items[0].isSingle, true);
  assert.equal(data.items[0].matchedArtist, 'femtanyl');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv } from './testEnv.js';

createTestEnv('musiclab-discovery-clients-');
process.env.DISCOVERY_NAVIDROME_URL = 'http://navidrome.test';
process.env.LISTENBRAINZ_API_URL = 'https://lb.test';
process.env.LISTENBRAINZ_LABS_URL = 'https://labs.test';

const {
  NavidromeError,
  verifyNavidromeCredentials,
  fetchScrobblePage,
  fetchSongMetadata,
  resetNavidromeClientCache
} = await import('../src/discovery/navidromeNative.js');
const {
  ListenBrainzError,
  validateToken,
  submitListens,
  fetchUserListens,
  lookupRecordingMetadata
} = await import('../src/discovery/listenbrainz.js');
const {
  LabsError,
  similarRecordings,
  appleMusicIdFromMbid,
  appleMusicIdFromMetadata
} = await import('../src/discovery/labs.js');
const { fetchCatalogSongs } = await import('../src/appleMusic.js');

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });
}

test('Navidrome native client logs in, paginates scrobbles, and rotates tokens', async () => {
  resetNavidromeClientCache();
  const calls = [];
  let loginCount = 0;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u === 'http://navidrome.test/auth/login') {
      loginCount += 1;
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(init.body), { username: 'alice', password: 'pw' });
      return jsonResponse({ token: `jwt-${loginCount}` });
    }
    if (u.startsWith('http://navidrome.test/api/scrobble?')) {
      if (init.headers['X-ND-Authorization'] === 'Bearer jwt-1') {
        return jsonResponse(
          [
            { id: 1, mediaFileId: 'mf-1', submissionTime: 1000 },
            { id: 2, mediaFileId: 'mf-2', submissionTime: 2000 }
          ],
          { headers: { 'x-nd-authorization': 'Bearer jwt-2' } }
        );
      }
      if (init.headers['X-ND-Authorization'] === 'Bearer jwt-2') {
        return jsonResponse([{ id: 3, mediaFileId: 'mf-3', submissionTime: 3000 }]);
      }
    }
    return jsonResponse({ error: 'unexpected' }, { status: 500 });
  };

  const rows = await fetchScrobblePage({
    username: 'alice',
    password: 'pw',
    from: 500,
    to: 2500,
    start: 0,
    end: 100,
    fetchImpl: mockFetch
  });
  assert.deepEqual(rows, [
    { id: '1', mediaFileId: 'mf-1', submissionTime: 1000 },
    { id: '2', mediaFileId: 'mf-2', submissionTime: 2000 }
  ]);
  const firstScrobble = calls.find((c) => c.url.includes('/api/scrobble'));
  const params = new URL(firstScrobble.url).searchParams;
  assert.equal(params.get('from'), '500');
  assert.equal(params.get('to'), '2500');
  assert.equal(params.get('_sort'), 'submission_time');
  assert.equal(params.get('_order'), 'ASC');
  assert.equal(params.get('_start'), '0');
  assert.equal(params.get('_end'), '100');
  assert.equal(firstScrobble.init.headers['X-ND-Authorization'], 'Bearer jwt-1');

  const secondRows = await fetchScrobblePage({
    username: 'alice',
    password: 'pw',
    start: 100,
    end: 200,
    fetchImpl: mockFetch
  });
  assert.deepEqual(secondRows, [{ id: '3', mediaFileId: 'mf-3', submissionTime: 3000 }]);
  assert.equal(loginCount, 1, 'rotated token is reused without logging in again');
  const lastScrobble = calls.filter((c) => c.url.includes('/api/scrobble')).at(-1);
  assert.equal(lastScrobble.init.headers['X-ND-Authorization'], 'Bearer jwt-2');
});

test('Navidrome native client re-authenticates once on 401 and maps errors', async () => {
  resetNavidromeClientCache();
  const calls = [];
  let loginCount = 0;
  let scrobbleCount = 0;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u === 'http://navidrome.test/auth/login') {
      loginCount += 1;
      return jsonResponse({ token: `jwt-${loginCount}` });
    }
    if (u.startsWith('http://navidrome.test/api/scrobble')) {
      scrobbleCount += 1;
      if (scrobbleCount === 1) return jsonResponse({ error: 'Not authenticated' }, { status: 401 });
      return jsonResponse([{ id: 1, mediaFileId: 'mf-1', submissionTime: 123 }]);
    }
    return jsonResponse({}, { status: 500 });
  };

  const rows = await fetchScrobblePage({
    username: 'alice',
    password: 'pw',
    fetchImpl: mockFetch
  });
  assert.equal(rows.length, 1);
  assert.equal(loginCount, 2);

  // 404 on the scrobble endpoint = old Navidrome without the native API.
  resetNavidromeClientCache();
  const unsupportedFetch = async (url) => {
    const u = String(url);
    if (u === 'http://navidrome.test/auth/login') return jsonResponse({ token: 'jwt' });
    return jsonResponse({ error: 'Not found' }, { status: 404 });
  };
  await assert.rejects(
    () => fetchScrobblePage({ username: 'alice', password: 'pw', fetchImpl: unsupportedFetch }),
    (err) => err instanceof NavidromeError && err.code === 'NAVIDROME_UNSUPPORTED'
  );

  // Rate limiting honors Retry-After and backs off subsequent login attempts.
  resetNavidromeClientCache();
  let rateCalls = 0;
  const limitedFetch = async () => {
    rateCalls += 1;
    return jsonResponse({ error: 'Too many requests' }, { status: 429, headers: { 'retry-after': '60' } });
  };
  await assert.rejects(
    () => verifyNavidromeCredentials({ username: 'alice', password: 'pw', fetchImpl: limitedFetch }),
    (err) => err instanceof NavidromeError && err.code === 'NAVIDROME_RATE_LIMITED' && err.retryAfterSeconds === 60
  );
  assert.equal(rateCalls, 1);
  await assert.rejects(
    () => verifyNavidromeCredentials({ username: 'alice', password: 'pw', fetchImpl: limitedFetch }),
    (err) => err instanceof NavidromeError && err.code === 'NAVIDROME_RATE_LIMITED'
  );
  assert.equal(rateCalls, 1, 'second attempt is blocked without hitting Navidrome again');
});

test('Navidrome Subsonic getSong maps metadata and recording MBID', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return jsonResponse({
      'subsonic-response': {
        status: 'ok',
        song: {
          id: 'mf-1',
          title: 'Some Resolve',
          artist: 'Röyksopp',
          album: 'Profound Mysteries II',
          duration: 210,
          musicBrainzId: '30d08f4c-d825-4ae1-b79c-44242cddd7c0'
        }
      }
    });
  };

  const song = await fetchSongMetadata({
    username: 'alice',
    password: 'pw',
    mediaFileId: 'mf-1',
    fetchImpl: mockFetch
  });
  assert.deepEqual(song, {
    mediaFileId: 'mf-1',
    title: 'Some Resolve',
    artist: 'Röyksopp',
    album: 'Profound Mysteries II',
    durationMs: 210000,
    recordingMbid: '30d08f4c-d825-4ae1-b79c-44242cddd7c0'
  });
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'http://navidrome.test/rest/getSong.view');
  assert.equal(url.searchParams.get('id'), 'mf-1');
  assert.equal(url.searchParams.get('u'), 'alice');
  assert.equal(url.searchParams.get('v'), '1.16.1');
  assert.equal(url.searchParams.get('f'), 'json');
  assert.ok(url.searchParams.get('t'));
  assert.ok(url.searchParams.get('s'));

  const missingFetch = async () =>
    jsonResponse({ 'subsonic-response': { status: 'failed', error: { code: 70, message: 'not found' } } });
  const missing = await fetchSongMetadata({
    username: 'alice',
    password: 'pw',
    mediaFileId: 'gone',
    fetchImpl: missingFetch
  });
  assert.equal(missing, null);
});

test('ListenBrainz client validates tokens, fetches listens, and splits batches on 400', async () => {
  let validateAuth = '';
  const validateMock = async (url, init = {}) => {
    validateAuth = init.headers.Authorization;
    assert.equal(String(url), 'https://lb.test/1/validate-token');
    if (validateAuth === 'Token good-token') {
      return jsonResponse({ valid: true, user_name: 'lb_user' });
    }
    return jsonResponse({ valid: false });
  };
  assert.deepEqual(await validateToken('good-token', { fetchImpl: validateMock }), {
    valid: true,
    userName: 'lb_user'
  });
  assert.equal(validateAuth, 'Token good-token');
  assert.deepEqual(await validateToken('bad-token', { fetchImpl: validateMock }), {
    valid: false,
    userName: null
  });

  const listenCalls = [];
  const splitMock = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    listenCalls.push({ url: String(url), init, body });
    assert.equal(String(url), 'https://lb.test/1/submit-listens');
    assert.equal(init.headers.Authorization, 'Token good-token');
    assert.equal(body.listen_type, 'import');
    if (body.payload.length === 2) {
      return jsonResponse({ error: 'One listen is invalid' }, { status: 400 });
    }
    if (body.payload[0].listened_at === 2) {
      return jsonResponse({ error: 'Bad timestamp' }, { status: 400 });
    }
    return jsonResponse({ status: 'ok' });
  };
  const listens = [
    { listened_at: 1, track_metadata: { artist_name: 'A', track_name: 'One' } },
    { listened_at: 2, track_metadata: { artist_name: 'B', track_name: 'Two' } }
  ];
  const result = await submitListens('good-token', listens, { fetchImpl: splitMock });
  assert.equal(result.accepted.length, 1);
  assert.equal(result.accepted[0].listened_at, 1);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.rejected[0].listen.listened_at, 2);
  assert.equal(result.rejected[0].message, 'Bad timestamp');
  assert.equal(listenCalls.length, 3);

  // 1000-listen maximum per batch.
  resetNavidromeClientCache();
  const chunkPayloads = [];
  const chunkMock = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    chunkPayloads.push(body.payload.length);
    return jsonResponse({ status: 'ok' });
  };
  const many = Array.from({ length: 1001 }, (_, i) => ({ listened_at: i + 1 }));
  const chunkResult = await submitListens('good-token', many, { fetchImpl: chunkMock });
  assert.equal(chunkResult.accepted.length, 1001);
  assert.deepEqual(chunkPayloads, [1000, 1]);

  // 429 is retried using Retry-After.
  let rateAttempts = 0;
  const rateMock = async () => {
    rateAttempts += 1;
    if (rateAttempts === 1) {
      return jsonResponse({ error: 'rate limited' }, { status: 429, headers: { 'retry-after': '0' } });
    }
    return jsonResponse({ status: 'ok' });
  };
  const retried = await submitListens('good-token', [listens[0]], { fetchImpl: rateMock });
  assert.equal(retried.accepted.length, 1);
  assert.equal(rateAttempts, 2);

  // 401 maps to invalid token.
  const unauthorizedMock = async () => jsonResponse({ error: 'Invalid token' }, { status: 401 });
  await assert.rejects(
    () => submitListens('bad-token', [listens[0]], { fetchImpl: unauthorizedMock }),
    (err) => err instanceof ListenBrainzError && err.code === 'INVALID_LISTENBRAINZ_TOKEN'
  );

  // Unverified MetaBrainz email gets its own actionable error.
  const unverifiedMock = async () =>
    jsonResponse(
      {
        code: 401,
        error:
          'The listens were rejected because your MetaBrainz account does not have a verified email address. Please check your inbox for a verification email.'
      },
      { status: 401 }
    );
  await assert.rejects(
    () => submitListens('unverified-token', [listens[0]], { fetchImpl: unverifiedMock }),
    (err) =>
      err instanceof ListenBrainzError &&
      err.code === 'LISTENBRAINZ_EMAIL_UNVERIFIED' &&
      /verify your metabrainz email/i.test(err.message)
  );

  let listensAuth = '';
  const listensMock = async (url, init = {}) => {
    listensAuth = init.headers.Authorization;
    const parsed = new URL(String(url));
    assert.equal(parsed.origin + parsed.pathname, 'https://lb.test/1/user/lb_user/listens');
    assert.equal(parsed.searchParams.get('count'), '100');
    return jsonResponse({
      payload: {
        listens: [{ listened_at: 10, track_metadata: { artist_name: 'A', track_name: 'One' } }]
      }
    });
  };
  const recent = await fetchUserListens('lb_user', { token: 'good-token', fetchImpl: listensMock });
  assert.equal(recent.length, 1);
  assert.equal(listensAuth, 'Token good-token');
  const notFoundMock = async () => jsonResponse({ error: 'not found' }, { status: 404 });
  assert.deepEqual(await fetchUserListens('ghost', { fetchImpl: notFoundMock }), []);

  // Metadata lookup resolves recording MBIDs and degrades to null on misses.
  let lookupRequest = null;
  const lookupMock = async (url, init = {}) => {
    lookupRequest = { url: new URL(String(url)), init };
    return jsonResponse({
      artist_credit_name: 'Mapped Artist',
      recording_mbid: '988f348d-bb54-4e09-b851-e1c5500f021c',
      recording_name: 'Mapped Song',
      release_name: 'Mapped Album'
    });
  };
  const mapped = await lookupRecordingMetadata(
    { artistName: 'Artist', trackName: 'Track', releaseName: 'Album' },
    { token: 'lookup-token', fetchImpl: lookupMock }
  );
  assert.equal(lookupRequest.url.origin + lookupRequest.url.pathname, 'https://lb.test/1/metadata/lookup/');
  assert.equal(lookupRequest.url.searchParams.get('artist_name'), 'Artist');
  assert.equal(lookupRequest.url.searchParams.get('recording_name'), 'Track');
  assert.equal(lookupRequest.url.searchParams.get('release_name'), 'Album');
  assert.equal(lookupRequest.init.headers.Authorization, 'Token lookup-token');
  assert.equal(mapped.recordingMbid, '988f348d-bb54-4e09-b851-e1c5500f021c');

  const missMock = async () => jsonResponse({});
  assert.equal(
    await lookupRecordingMetadata(
      { artistName: 'Artist', trackName: 'Track' },
      { token: 'lookup-token', fetchImpl: missMock }
    ),
    null
  );
  const downMock = async () => {
    throw new Error('network down');
  };
  assert.equal(
    await lookupRecordingMetadata(
      { artistName: 'Artist', trackName: 'Track' },
      { token: 'lookup-token', fetchImpl: downMock }
    ),
    null
  );
  assert.equal(
    await lookupRecordingMetadata(
      { artistName: 'Artist', trackName: 'Track' },
      { token: null, fetchImpl: lookupMock }
    ),
    null
  );
});

test('ListenBrainz Labs client resolves similar recordings and Apple track ids', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    const u = new URL(String(url));
    calls.push(u);
    if (u.pathname === '/similar-recordings/json') {
      return jsonResponse([
        {
          recording_mbid: '7101eeb1-5210-4a97-b4d6-81aa2ff92835',
          recording_name: 'Starships',
          artist_credit_name: 'Nicki Minaj',
          artist_credit_mbids: ['abc'],
          release_name: 'Pink Friday: Roman Reloaded',
          release_mbid: 'a7bd5221-0ca4-4241-9010-17c16f4ee652',
          caa_id: 39905565241,
          caa_release_mbid: 'b07a48eb-ffcf-4495-a754-1d46ffa2ae0e',
          score: 97,
          reference_mbid: 'a23ccdb8-765f-4b7d-b47a-63191b2f856f'
        }
      ]);
    }
    if (u.pathname === '/apple-music-id-from-mbid/json') {
      return jsonResponse([
        {
          recording_mbid: u.searchParams.get('recording_mbid'),
          artist_name: 'Artist',
          release_name: 'Album',
          track_name: 'Track',
          apple_music_track_ids: ['1443138657', '1443191581', 1443138657]
        }
      ]);
    }
    if (u.pathname === '/apple-music-id-from-metadata/json') {
      return jsonResponse([
        {
          recording_mbid: null,
          artist_name: u.searchParams.get('artist_name'),
          release_name: u.searchParams.get('release_name'),
          track_name: u.searchParams.get('track_name'),
          apple_music_track_ids: ['1739659142']
        }
      ]);
    }
    return jsonResponse({ error: 'not found' }, { status: 404 });
  };

  const mbidA = 'a23ccdb8-765f-4b7d-b47a-63191b2f856f';
  const mbidB = '30d08f4c-d825-4ae1-b79c-44242cddd7c0';
  const similar = await similarRecordings([mbidA, mbidB, mbidA], {
    algorithm: 'test-algorithm',
    fetchImpl: mockFetch
  });
  assert.equal(similar.length, 1);
  assert.deepEqual(similar[0], {
    recordingMbid: '7101eeb1-5210-4a97-b4d6-81aa2ff92835',
    recordingName: 'Starships',
    artistName: 'Nicki Minaj',
    artistMbids: ['abc'],
    releaseName: 'Pink Friday: Roman Reloaded',
    releaseMbid: 'a7bd5221-0ca4-4241-9010-17c16f4ee652',
    caaId: 39905565241,
    caaReleaseMbid: 'b07a48eb-ffcf-4495-a754-1d46ffa2ae0e',
    score: 97,
    referenceMbid: mbidA
  });
  const simUrl = calls.find((u) => u.pathname === '/similar-recordings/json');
  assert.deepEqual(simUrl.searchParams.getAll('recording_mbids'), [mbidA, mbidB]);
  assert.equal(simUrl.searchParams.get('algorithm'), 'test-algorithm');

  const appleByMbid = await appleMusicIdFromMbid(mbidA, { fetchImpl: mockFetch });
  assert.deepEqual(appleByMbid, {
    trackIds: ['1443138657', '1443191581'],
    artistName: 'Artist',
    trackName: 'Track',
    releaseName: 'Album'
  });

  const appleByMetadata = await appleMusicIdFromMetadata(
    { artistName: 'Billie Eilish', trackName: 'BIRDS OF A FEATHER', releaseName: 'HIT ME HARD AND SOFT' },
    { fetchImpl: mockFetch }
  );
  assert.deepEqual(appleByMetadata, {
    trackIds: ['1739659142'],
    artistName: 'Billie Eilish',
    trackName: 'BIRDS OF A FEATHER',
    releaseName: 'HIT ME HARD AND SOFT'
  });

  // Invalid UUID / incomplete metadata never reach the network.
  const before = calls.length;
  assert.deepEqual(await appleMusicIdFromMbid('not-a-uuid', { fetchImpl: mockFetch }), { trackIds: [] });
  assert.deepEqual(
    await appleMusicIdFromMetadata({ artistName: 'X', trackName: 'Y' }, { fetchImpl: mockFetch }),
    { trackIds: [] }
  );
  assert.equal(calls.length, before);

  // 400 maps to a LabsError.
  const badMock = async () => new Response('<html>bad</html>', { status: 400 });
  await assert.rejects(
    () => similarRecordings([mbidA], { fetchImpl: badMock }),
    (err) => err instanceof LabsError && err.code === 'LABS_BAD_REQUEST'
  );
});

test('Apple Music fetchCatalogSongs batches ids and normalizes to CatalogItem shape', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ url: u, init });
    assert.equal(init.headers.Authorization, 'Bearer amp-token');
    assert.equal(u.origin + u.pathname, 'https://amp-api.music.apple.com/v1/catalog/us/songs');
    const ids = u.searchParams.get('ids').split(',');
    return jsonResponse({
      data: ids.map((id) => ({
        id,
        type: 'songs',
        attributes: {
          name: `Song ${id}`,
          artistName: 'Artist',
          albumName: 'Album',
          releaseDate: '2020-01-01',
          artwork: { url: 'https://art.example/{w}x{h}.{f}' },
          trackCount: 1,
          url: `https://music.apple.com/us/song/${id}`,
          genreNames: ['Pop'],
          previews: [{ url: `https://preview.example/${id}.m4a` }]
        }
      }))
    });
  };

  const songs = await fetchCatalogSongs(['111', '222', '111'], 'us', {
    token: 'amp-token',
    fetchImpl: mockFetch
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.searchParams.get('ids'), '111,222');
  assert.equal(songs.length, 2);
  assert.equal(songs[0].id, '111');
  assert.equal(songs[0].type, 'song');
  assert.equal(songs[0].title, 'Song 111');
  assert.equal(songs[0].artistName, 'Artist');
  assert.equal(songs[0].albumName, 'Album');
  assert.equal(songs[0].artworkUrl, 'https://art.example/600x600.jpg');
  assert.equal(songs[0].previewUrl, 'https://preview.example/111.m4a');
  assert.equal(songs[0].appleMusicUrl, 'https://music.apple.com/us/song/111');
  assert.equal(songs[0].trackCount, 1);
  assert.ok(Array.isArray(songs[0].tracks));
  assert.deepEqual(await fetchCatalogSongs([]), []);
});

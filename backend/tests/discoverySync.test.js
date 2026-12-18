import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv } from './testEnv.js';

const env = createTestEnv('musiclab-discovery-sync-');
process.env.DISCOVERY_NAVIDROME_URL = 'http://navidrome.test';
process.env.LISTENBRAINZ_API_URL = 'https://lb.test';
process.env.LISTENBRAINZ_LABS_URL = 'https://labs.test';

const realFetch = globalThis.fetch.bind(globalThis);
const navCalls = [];
const lbCalls = [];
let handlers = null;

function jsonRes(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });
}

function resetHandlers() {
  navCalls.length = 0;
  lbCalls.length = 0;
  handlers = {
    login: (body) => jsonRes({ token: `jwt-${body.username}` }),
    scrobble: () => jsonRes([], { headers: { 'x-total-count': '0' } }),
    song: (id) =>
      jsonRes({
        'subsonic-response': {
          status: 'ok',
          song: { id, title: `Title ${id}`, artist: 'Artist', album: 'Album', duration: 100 }
        }
      }),
    validate: (token) => jsonRes({ valid: true, user_name: token.replace(/^lb-token-/, 'listener-') }),
    submit: () => jsonRes({ status: 'ok' })
  };
}

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('http://navidrome.test/')) {
    const parsed = new URL(u);
    const path = parsed.pathname;
    let body = null;
    if (init.body) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call = { path, params: parsed.searchParams, init, body };
    navCalls.push(call);
    if (path === '/auth/login') return handlers.login(body, call);
    if (path === '/api/scrobble') return handlers.scrobble(parsed.searchParams, call);
    if (path === '/rest/getSong.view') {
      return handlers.song(parsed.searchParams.get('id'), call);
    }
    return jsonRes({ error: 'unexpected endpoint' }, { status: 500 });
  }
  if (u.startsWith('https://lb.test/')) {
    const parsed = new URL(u);
    const call = { path: parsed.pathname, params: parsed.searchParams, init };
    lbCalls.push(call);
    if (parsed.pathname === '/1/validate-token') {
      const auth = init.headers?.Authorization ?? init.headers?.authorization ?? '';
      return handlers.validate(auth.replace(/^Token\s+/i, ''), call);
    }
    if (parsed.pathname === '/1/submit-listens') {
      const body = JSON.parse(init.body || '{}');
      return handlers.submit(body, init, call);
    }
    return jsonRes({ error: 'unexpected endpoint' }, { status: 500 });
  }
  return realFetch(url, init);
};

const { createApp } = await import('../src/server.js');
const db = await import('../src/db.js');
const { hashPassword } = await import('../src/passwords.js');
const { resetNavidromeClientCache } = await import('../src/discovery/navidromeNative.js');
const {
  startDiscoverySyncScheduler,
  stopDiscoverySyncScheduler
} = await import('../src/discovery/sync.js');

const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => {
  stopDiscoverySyncScheduler();
  server.close();
});

const NAMES = ['alice', 'bob', 'carol', 'dave', 'erin', 'grace'];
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
      navidromePassword: `${name}-nd-pass`,
      listenBrainzToken: `lb-token-${name}`,
      ...(syncEnabled ? { syncEnabled: true } : {})
    }
  });
  assert.equal(res.status, 200, JSON.stringify(data));
  return data;
}

function clearCalls() {
  navCalls.length = 0;
  lbCalls.length = 0;
}

const songResponse = ({ id, title, artist = 'Artist', album = null, duration, mbid = null }) =>
  jsonRes({
    'subsonic-response': {
      status: 'ok',
      song: {
        id,
        title,
        artist,
        ...(album ? { album } : {}),
        duration,
        ...(mbid ? { musicBrainzId: mbid } : {})
      }
    }
  });

const missingSongResponse = () =>
  jsonRes({ 'subsonic-response': { status: 'failed', error: { code: 70, message: 'Missing' } } });

test('POST /sync requires configured and enabled discovery settings', async () => {
  resetHandlers();
  resetNavidromeClientCache();

  const unconfigured = await api('/discovery/sync', { token: tokens.bob, method: 'POST' });
  assert.equal(unconfigured.res.status, 400);
  assert.equal(unconfigured.data.error.code, 'DISCOVERY_NOT_CONFIGURED');

  await configureUser('bob', { syncEnabled: false });
  clearCalls();

  const disabled = await api('/discovery/sync', { token: tokens.bob, method: 'POST' });
  assert.equal(disabled.res.status, 409);
  assert.equal(disabled.data.error.code, 'DISCOVERY_NOT_ENABLED');
  assert.equal(navCalls.filter((c) => c.path === '/api/scrobble').length, 0);
  assert.equal(lbCalls.filter((c) => c.path === '/1/submit-listens').length, 0);

  const settings = await api('/discovery/settings', { token: tokens.bob });
  assert.equal(settings.data.lastSyncStatus, null);
  assert.equal(settings.data.lastSyncAt, null);
});

test('first sync backfills the 90-day window, resolves metadata, and submits import listens', async () => {
  resetHandlers();
  resetNavidromeClientCache();
  await configureUser('alice');
  clearCalls();

  const mbid = '30d08f4c-d825-4ae1-b79c-44242cddd7c0';
  const songs = {
    'mf-1': { id: 'mf-1', title: 'Track One', artist: 'Artist One', album: 'Album One', duration: 201, mbid },
    'mf-2': { id: 'mf-2', title: 'Track Two', artist: 'Artist Two', duration: 180 }
  };
  handlers.song = (id) => {
    const song = songs[id];
    return song ? songResponse(song) : missingSongResponse();
  };
  handlers.scrobble = () =>
    jsonRes(
      [
        { id: 1, mediaFileId: 'mf-1', submissionTime: 1700000100 },
        { id: 2, mediaFileId: 'mf-2', submissionTime: 1700000200 },
        { id: 3, mediaFileId: 'mf-1', submissionTime: 1700000300 }
      ],
      { headers: { 'x-total-count': '3' } }
    );

  const beforeSec = Math.floor(Date.now() / 1000);
  const { res, data } = await api('/discovery/sync', { token: tokens.alice, method: 'POST' });
  const afterSec = Math.floor(Date.now() / 1000);
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.ok, true);
  assert.equal(data.status, 'ok');
  assert.equal(data.fetched, 3);
  assert.equal(data.newScrobbles, 3);
  assert.equal(data.synced, 3);
  assert.equal(data.rejected, 0);
  assert.equal(data.skipped, 0);
  assert.equal(data.cursorTime, 1700000300);

  const scrobbleCalls = navCalls.filter((c) => c.path === '/api/scrobble');
  assert.equal(scrobbleCalls.length, 1);
  const params = scrobbleCalls[0].params;
  assert.equal(params.get('_sort'), 'submission_time');
  assert.equal(params.get('_order'), 'ASC');
  assert.equal(params.get('_start'), '0');
  assert.equal(params.get('_end'), '500');
  const from = Number(params.get('from'));
  const to = Number(params.get('to'));
  assert.ok(from >= beforeSec - 90 * 86400 - 1 && from <= afterSec - 90 * 86400 + 1, `from=${from}`);
  assert.ok(to >= beforeSec && to <= afterSec + 1, `to=${to}`);
  assert.equal(scrobbleCalls[0].init.method, 'GET');
  assert.match(scrobbleCalls[0].init.headers['X-ND-Authorization'], /^Bearer jwt-alice-nd$/);

  // Metadata fetched once per unique media file.
  const songCalls = navCalls.filter((c) => c.path === '/rest/getSong.view');
  assert.deepEqual(songCalls.map((c) => c.params.get('id')).sort(), ['mf-1', 'mf-2']);

  const submitCalls = lbCalls.filter((c) => c.path === '/1/submit-listens');
  assert.equal(submitCalls.length, 1);
  const submitBody = JSON.parse(submitCalls[0].init.body);
  assert.equal(submitBody.listen_type, 'import');
  assert.equal(submitCalls[0].init.headers.Authorization, 'Token lb-token-alice');
  assert.equal(submitBody.payload.length, 3);

  const byTime = new Map(submitBody.payload.map((l) => [l.listened_at, l]));
  const first = byTime.get(1700000100);
  assert.equal(first.track_metadata.artist_name, 'Artist One');
  assert.equal(first.track_metadata.track_name, 'Track One');
  assert.equal(first.track_metadata.release_name, 'Album One');
  assert.equal(first.track_metadata.additional_info.recording_mbid, mbid);
  assert.equal(first.track_metadata.additional_info.duration_ms, 201000);
  assert.equal(first.track_metadata.additional_info.submission_client, 'MusicLab');

  const second = byTime.get(1700000200);
  assert.equal(second.track_metadata.artist_name, 'Artist Two');
  assert.equal(second.track_metadata.track_name, 'Track Two');
  assert.equal(second.track_metadata.release_name, undefined);
  assert.equal(second.track_metadata.additional_info.recording_mbid, undefined);
  assert.equal(second.track_metadata.additional_info.duration_ms, 180000);
  assert.equal(byTime.get(1700000300).track_metadata.track_name, 'Track One');

  assert.equal(data.settings.configured, true);
  assert.equal(data.settings.syncEnabled, true);
  assert.equal(data.settings.scrobbleCount, 3);
  assert.equal(data.settings.lastSyncStatus, 'ok');
  assert.equal(data.settings.lastSyncError, null);
  assert.ok(data.settings.lastSyncAt);
  const serialized = JSON.stringify(data);
  assert.doesNotMatch(serialized, /alice-nd-pass|lb-token-alice|v1:/);

  const row = db.getDiscoverySettingsRow('alice');
  assert.equal(row.cursorTime, 1700000300);
  assert.equal(row.lastSyncStatus, 'ok');
});

test('incremental sync looks back 24h, dedupes the ledger, and reuses metadata cache', async () => {
  resetHandlers();
  resetNavidromeClientCache();
  clearCalls();

  handlers.song = () => {
    assert.fail('metadata should be served from cache');
  };
  handlers.scrobble = () =>
    jsonRes(
      [
        { id: 3, mediaFileId: 'mf-1', submissionTime: 1700000300 },
        { id: 4, mediaFileId: 'mf-2', submissionTime: 1700005000 }
      ],
      { headers: { 'x-total-count': '2' } }
    );

  const { res, data } = await api('/discovery/sync', { token: tokens.alice, method: 'POST' });
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.status, 'ok');
  assert.equal(data.fetched, 2);
  assert.equal(data.newScrobbles, 1);
  assert.equal(data.synced, 1);
  assert.equal(data.cursorTime, 1700005000);

  const scrobbleCall = navCalls.find((c) => c.path === '/api/scrobble');
  assert.equal(Number(scrobbleCall.params.get('from')), 1700000300 - 86400);
  assert.equal(navCalls.filter((c) => c.path === '/rest/getSong.view').length, 0);

  const submitCalls = lbCalls.filter((c) => c.path === '/1/submit-listens');
  assert.equal(submitCalls.length, 1);
  const payload = JSON.parse(submitCalls[0].init.body).payload;
  assert.equal(payload.length, 1);
  assert.equal(payload[0].listened_at, 1700005000);
  assert.equal(payload[0].track_metadata.track_name, 'Track Two');
  assert.equal(payload[0].track_metadata.artist_name, 'Artist Two');
  assert.equal(payload[0].track_metadata.additional_info.duration_ms, 180000);

  assert.equal(data.settings.scrobbleCount, 4);
  assert.equal(data.settings.scrobbleLedgerCount, 4);
  assert.equal(data.settings.lastSyncStatus, 'ok');
  assert.equal(db.getDiscoverySettingsRow('alice').cursorTime, 1700005000);
});

test('rejected tracks and skipped metadata are recorded while the rest sync', async () => {
  resetHandlers();
  resetNavidromeClientCache();
  await configureUser('dave');
  clearCalls();

  handlers.song = (id) => {
    if (id === 'mf-ok') return songResponse({ id, title: 'Good Track', artist: 'Good Artist', duration: 100 });
    if (id === 'mf-bad') return songResponse({ id, title: 'Rejected Track', artist: 'Bad Artist', duration: 120 });
    return missingSongResponse();
  };
  handlers.submit = (body) => {
    if (body.payload.some((l) => l.track_metadata.track_name === 'Rejected Track')) {
      return jsonRes({ error: 'Invalid listen' }, { status: 400 });
    }
    return jsonRes({ status: 'ok' });
  };
  handlers.scrobble = () =>
    jsonRes(
      [
        { id: 1, mediaFileId: 'mf-ok', submissionTime: 1700001000 },
        { id: 2, mediaFileId: 'mf-bad', submissionTime: 1700002000 },
        { id: 3, mediaFileId: 'mf-missing', submissionTime: 1700003000 }
      ],
      { headers: { 'x-total-count': '3' } }
    );

  const { res, data } = await api('/discovery/sync', { token: tokens.dave, method: 'POST' });
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.status, 'partial');
  assert.equal(data.fetched, 3);
  assert.equal(data.newScrobbles, 3);
  assert.equal(data.synced, 1);
  assert.equal(data.rejected, 1);
  assert.equal(data.skipped, 1);
  assert.equal(data.cursorTime, 1700003000);

  const submitCalls = lbCalls.filter((c) => c.path === '/1/submit-listens');
  assert.deepEqual(
    submitCalls.map((c) => JSON.parse(c.init.body).payload.length),
    [2, 1, 1]
  );

  assert.equal(data.settings.scrobbleCount, 1);
  assert.equal(data.settings.scrobbleLedgerCount, 3);
  assert.equal(data.settings.rejectedScrobbleCount, 1);
  assert.equal(data.settings.skippedScrobbleCount, 1);
  assert.equal(data.settings.lastSyncStatus, 'partial');
  assert.equal(data.settings.lastSyncError, null);

  // The skipped row is recorded, so the 24h lookback won't retry it.
  assert.equal(db.hasDiscoveryScrobble('dave', 'mf-missing:1700003000'), true);
  assert.equal(db.hasDiscoveryScrobble('dave', 'mf-bad:1700002000'), true);
  assert.equal(db.hasDiscoveryScrobble('dave', 'mf-ok:1700001000'), true);
});

test('sync failures are recorded with redacted errors, keep the cursor, and recover on retry', async () => {
  resetHandlers();
  resetNavidromeClientCache();
  await configureUser('erin');
  clearCalls();

  handlers.scrobble = () =>
    jsonRes({ error: 'Too many requests' }, { status: 429, headers: { 'retry-after': '30' } });

  const failed = await api('/discovery/sync', { token: tokens.erin, method: 'POST' });
  assert.equal(failed.res.status, 429);
  assert.equal(failed.res.headers.get('retry-after'), '30');
  assert.equal(failed.data.error.code, 'NAVIDROME_RATE_LIMITED');
  assert.doesNotMatch(JSON.stringify(failed.data), /erin-nd-pass|lb-token-erin/);

  let settings = await api('/discovery/settings', { token: tokens.erin });
  assert.equal(settings.data.lastSyncStatus, 'error');
  assert.match(settings.data.lastSyncError, /rate limit/i);
  assert.doesNotMatch(JSON.stringify(settings.data), /erin-nd-pass|lb-token-erin|jwt-/);
  assert.equal(settings.data.scrobbleCount, 0);
  assert.equal(settings.data.scrobbleLedgerCount, 0);
  assert.equal(db.getDiscoverySettingsRow('erin').cursorTime, null);

  // ListenBrainz auth failure on submit.
  resetNavidromeClientCache();
  clearCalls();
  handlers.scrobble = () =>
    jsonRes([{ id: 1, mediaFileId: 'mf-e', submissionTime: 1700001000 }], {
      headers: { 'x-total-count': '1' }
    });
  handlers.song = (id) => songResponse({ id, title: 'Recover Track', artist: 'Erin Artist', duration: 60 });
  handlers.submit = () => jsonRes({ error: 'Invalid token' }, { status: 401 });

  const tokenFailed = await api('/discovery/sync', { token: tokens.erin, method: 'POST' });
  assert.equal(tokenFailed.res.status, 400);
  assert.equal(tokenFailed.data.error.code, 'INVALID_LISTENBRAINZ_TOKEN');
  settings = await api('/discovery/settings', { token: tokens.erin });
  assert.equal(settings.data.lastSyncStatus, 'error');
  assert.match(settings.data.lastSyncError, /rejected this token/i);
  assert.equal(db.getDiscoverySettingsRow('erin').cursorTime, null);
  assert.equal(settings.data.scrobbleLedgerCount, 0);

  // Successful retry clears the error.
  resetNavidromeClientCache();
  clearCalls();
  handlers.submit = () => jsonRes({ status: 'ok' });
  const recovered = await api('/discovery/sync', { token: tokens.erin, method: 'POST' });
  assert.equal(recovered.res.status, 200, JSON.stringify(recovered.data));
  assert.equal(recovered.data.status, 'ok');
  assert.equal(recovered.data.synced, 1);
  assert.equal(recovered.data.settings.lastSyncStatus, 'ok');
  assert.equal(recovered.data.settings.lastSyncError, null);
  assert.equal(recovered.data.settings.scrobbleCount, 1);
  assert.equal(db.getDiscoverySettingsRow('erin').cursorTime, 1700001000);
});

test('sync paginates Navidrome scrobbles using X-Total-Count', async () => {
  resetHandlers();
  resetNavidromeClientCache();
  await configureUser('carol');
  clearCalls();

  const rows = Array.from({ length: 501 }, (_, i) => ({
    id: i + 1,
    mediaFileId: 'mf-page',
    submissionTime: 1700000000 + i
  }));
  handlers.scrobble = (params) => {
    const start = Number(params.get('_start') || 0);
    const end = Number(params.get('_end') || 0);
    return jsonRes(rows.slice(start, end), {
      headers: { 'x-total-count': String(rows.length) }
    });
  };
  handlers.song = (id) =>
    songResponse({ id, title: 'Page Track', artist: 'Page Artist', duration: 123 });

  const { res, data } = await api('/discovery/sync', { token: tokens.carol, method: 'POST' });
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.status, 'ok');
  assert.equal(data.fetched, 501);
  assert.equal(data.synced, 501);
  assert.equal(data.cursorTime, 1700000500);

  const scrobbleCalls = navCalls.filter((c) => c.path === '/api/scrobble');
  assert.equal(scrobbleCalls.length, 2);
  assert.equal(scrobbleCalls[0].params.get('_start'), '0');
  assert.equal(scrobbleCalls[0].params.get('_end'), '500');
  assert.equal(scrobbleCalls[1].params.get('_start'), '500');
  assert.equal(scrobbleCalls[1].params.get('_end'), '1000');

  assert.equal(navCalls.filter((c) => c.path === '/rest/getSong.view').length, 1);
  const submitLengths = lbCalls
    .filter((c) => c.path === '/1/submit-listens')
    .map((c) => JSON.parse(c.init.body).payload.length);
  assert.deepEqual(submitLengths, [500, 1]);
  assert.equal(data.settings.scrobbleCount, 501);
});

test('concurrent sync requests for the same user are serialized and do not double-submit', async () => {
  resetHandlers();
  resetNavidromeClientCache();
  await configureUser('grace');
  clearCalls();

  let inFlight = 0;
  let maxInFlight = 0;
  handlers.scrobble = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 60));
    inFlight -= 1;
    return jsonRes([{ id: 1, mediaFileId: 'mf-grace', submissionTime: 1700007000 }], {
      headers: { 'x-total-count': '1' }
    });
  };
  handlers.song = (id) =>
    songResponse({ id, title: 'Grace Track', artist: 'Grace Artist', duration: 90 });

  const [first, second] = await Promise.all([
    api('/discovery/sync', { token: tokens.grace, method: 'POST' }),
    api('/discovery/sync', { token: tokens.grace, method: 'POST' })
  ]);
  assert.equal(first.res.status, 200, JSON.stringify(first.data));
  assert.equal(second.res.status, 200, JSON.stringify(second.data));
  assert.equal(maxInFlight, 1);

  const newCounts = [first.data.newScrobbles, second.data.newScrobbles].sort((a, b) => a - b);
  assert.deepEqual(newCounts, [0, 1]);
  assert.equal(first.data.settings.scrobbleCount, 1);
  assert.equal(
    lbCalls.filter((c) => c.path === '/1/submit-listens').reduce(
      (n, c) => n + JSON.parse(c.init.body).payload.length,
      0
    ),
    1
  );
});

test('scheduler enumerates only enabled+configured users and its timer is unrefed', () => {
  const enabled = db.listUsersWithDiscoverySyncEnabled();
  assert.ok(enabled.includes('alice'));
  assert.ok(enabled.includes('grace'));
  assert.equal(enabled.includes('bob'), false, 'sync-disabled user must not be scheduled');

  const timer = startDiscoverySyncScheduler();
  assert.ok(timer);
  assert.equal(typeof timer.hasRef === 'function' ? timer.hasRef() : false, false);
  assert.equal(startDiscoverySyncScheduler(), timer);
  stopDiscoverySyncScheduler();
  const again = startDiscoverySyncScheduler();
  assert.notEqual(again, timer);
  stopDiscoverySyncScheduler();
});

test('disconnecting mid-sync aborts cleanly without creating zombie settings or scrobbles', async () => {
  resetHandlers();
  resetNavidromeClientCache();
  await configureUser('grace');
  clearCalls();

  handlers.scrobble = async () => {
    // User disconnects while the Navidrome scrobble page is in flight.
    db.deleteDiscoverySettings('grace');
    return jsonRes([{ id: 1, mediaFileId: 'mf-zombie', submissionTime: 1700008000 }], {
      headers: { 'x-total-count': '1' }
    });
  };
  handlers.song = (id) =>
    songResponse({ id, title: 'Zombie Track', artist: 'Zombie Artist', duration: 100 });

  const { res, data } = await api('/discovery/sync', { token: tokens.grace, method: 'POST' });
  assert.equal(res.status, 409, JSON.stringify(data));
  assert.equal(data.error.code, 'DISCOVERY_NOT_ENABLED');
  assert.equal(db.getDiscoverySettingsRow('grace'), null, 'deleted settings row must stay deleted');
  assert.equal(db.getDiscoveryScrobbleStats('grace').total, 0, 'no zombie scrobbles written');
});

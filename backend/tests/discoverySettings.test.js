import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createTestEnv } from './testEnv.js';

// Isolate DB, token, and discovery key before importing config/server.
const env = createTestEnv('musiclab-discovery-settings-');
process.env.DISCOVERY_NAVIDROME_URL = 'http://navidrome.test';
process.env.LISTENBRAINZ_API_URL = 'https://lb.test';
process.env.LISTENBRAINZ_LABS_URL = 'https://labs.test';

const realFetch = globalThis.fetch.bind(globalThis);
const stubCalls = { navidrome: [], listenbrainz: [] };

let navLoginHandler = async () =>
  new Response(JSON.stringify({ token: 'nd-jwt-default' }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });

let lbValidateHandler = async () => ({ valid: false, userName: null });

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('http://navidrome.test/') || u.startsWith('http://custom-nd.test/')) {
    stubCalls.navidrome.push({ url: u, init, headers: init.headers || {}, body: init.body });
    return navLoginHandler(u, init);
  }
  if (u.startsWith('https://lb.test/')) {
    stubCalls.listenbrainz.push({ url: u, init, headers: init.headers || {} });
    const headers = init.headers || {};
    const auth = headers.Authorization ?? headers.authorization ?? '';
    if (u.endsWith('/1/validate-token')) {
      const token = auth.replace(/^Token\s+/i, '');
      const result = await lbValidateHandler(token);
      const body = result.valid
        ? { valid: true, user_name: result.userName }
        : { valid: false };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ error: 'unexpected endpoint' }), { status: 404 });
  }
  return realFetch(url, init);
};

const { createApp } = await import('../src/server.js');
const db = await import('../src/db.js');
const { hashPassword } = await import('../src/passwords.js');
const { encryptSecret, decryptSecret, getDiscoveryKey } = await import('../src/discovery/secrets.js');

const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

db.upsertUser({
  id: 'alice',
  username: 'alice',
  displayName: 'Alice',
  passwordHash: hashPassword('pw-alice')
});
db.upsertUser({
  id: 'bob',
  username: 'bob',
  displayName: 'Bob',
  passwordHash: hashPassword('pw-bob')
});

async function login(username, password) {
  const res = await realFetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(res.status, 200);
  return (await res.json()).token;
}

const aliceToken = await login('alice', 'pw-alice');
const bobToken = await login('bob', 'pw-bob');

async function apiRequest(path, { token, method = 'GET', body } = {}) {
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

function resetStubs() {
  stubCalls.navidrome.length = 0;
  stubCalls.listenbrainz.length = 0;
  navLoginHandler = async (url, init) => {
    if (String(url).endsWith('/auth/login')) {
      const body = JSON.parse(init.body || '{}');
      if (body.username === 'nd-alice' && body.password === 'nd-secret') {
        return new Response(JSON.stringify({ token: 'nd-jwt-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ error: 'Invalid username or password' }), {
        status: 401,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ error: 'unexpected endpoint' }), { status: 404 });
  };
  lbValidateHandler = async (token) => {
    if (token === 'lb-valid-alice') return { valid: true, userName: 'lb_alice' };
    if (token === 'lb-valid-bob') return { valid: true, userName: 'lb_bob' };
    return { valid: false, userName: null };
  };
}

test('discovery master key file is auto-generated with 0600 and AES-GCM round-trips', () => {
  const keyFile = process.env.DISCOVERY_KEY_FILE;
  assert.equal(existsSync(keyFile), true);
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  assert.equal(getDiscoveryKey().length, 32);

  const first = encryptSecret('super-secret-value');
  const second = encryptSecret('super-secret-value');
  assert.match(first, /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]*$/);
  assert.notEqual(first, second, 'AES-GCM uses a fresh IV each time');
  assert.equal(decryptSecret(first), 'super-secret-value');
  assert.equal(decryptSecret(second), 'super-secret-value');

  const parts = first.split(':');
  const tamperedTag = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
  assert.throws(
    () => decryptSecret(`v1:${parts[1]}:${tamperedTag}:${parts[3]}`),
    /decrypt/i
  );
  assert.throws(() => decryptSecret('not-a-valid-ciphertext'), /Malformed/i);
});

test('malformed DISCOVERY_SECRET_KEY fails fast at startup', () => {
  let failed = false;
  let stderr = '';
  try {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "const { createApp } = await import('./src/server.js'); createApp();"
      ],
      {
        cwd: new URL('..', import.meta.url),
        env: {
          ...process.env,
          DB_PATH: env.dbPath,
          TOKEN_FILE: env.tokenFile,
          DISCOVERY_KEY_FILE: process.env.DISCOVERY_KEY_FILE,
          DISCOVERY_SECRET_KEY: 'not-a-valid-master-key',
          DESTINATIONS: '',
          DEFAULT_DESTINATION: ''
        },
        stdio: 'pipe',
        encoding: 'utf8'
      }
    );
  } catch (err) {
    failed = true;
    stderr = `${err.stderr || ''}${err.message || ''}`;
  }
  assert.equal(failed, true);
  assert.match(stderr, /DISCOVERY_SECRET_KEY is malformed/);
});

test('discovery endpoints require a user session and reject the admin static token', async () => {
  const unauth = await apiRequest('/discovery/settings');
  assert.equal(unauth.res.status, 401);

  const adminGet = await apiRequest('/discovery/settings', { token: env.token });
  assert.equal(adminGet.res.status, 403);
  assert.equal(adminGet.data.error.code, 'FORBIDDEN');

  const adminPut = await apiRequest('/discovery/settings', {
    token: env.token,
    method: 'PUT',
    body: { syncEnabled: false }
  });
  assert.equal(adminPut.res.status, 403);
});

test('GET settings starts unconfigured and returns redacted status', async () => {
  db.deleteDiscoverySettings('alice');
  const { res, data } = await apiRequest('/discovery/settings', { token: aliceToken });
  assert.equal(res.status, 200);
  assert.equal(data.configured, false);
  assert.equal(data.syncEnabled, false);
  assert.deepEqual(data.navidrome, { configured: false, username: null, url: null });
  assert.deepEqual(data.listenbrainz, { configured: false, username: null });
  assert.equal(data.scrobbleCount, 0);
  assert.equal(data.lastSyncAt, null);
  assert.equal(data.syncIntervalSeconds, 900);
  assert.equal(data.storefront, 'us');
});

test('PUT settings validates Navidrome credentials before storing them encrypted', async () => {
  db.deleteDiscoverySettings('alice');
  resetStubs();
  const loginCallsBeforeInvalid = stubCalls.navidrome.length;

  const bad = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUsername: 'nd-alice', navidromePassword: 'wrong-password' }
  });
  assert.equal(bad.res.status, 400);
  assert.equal(bad.data.error.code, 'INVALID_NAVIDROME_CREDENTIALS');
  assert.equal(stubCalls.navidrome.length, loginCallsBeforeInvalid + 1);

  const stillUnconfigured = await apiRequest('/discovery/settings', { token: aliceToken });
  assert.equal(stillUnconfigured.data.navidrome.configured, false);

  const ok = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUsername: 'nd-alice', navidromePassword: 'nd-secret' }
  });
  assert.equal(ok.res.status, 200);
  assert.equal(ok.data.navidrome.configured, true);
  assert.equal(ok.data.navidrome.username, 'nd-alice');
  assert.equal(ok.data.configured, false);
  assert.doesNotMatch(JSON.stringify(ok.data), /nd-secret|nd-jwt-1/);

  const loginCall = stubCalls.navidrome.find(
    (c) => c.url.endsWith('/auth/login') && JSON.parse(c.body || '{}').password === 'nd-secret'
  );
  assert.ok(loginCall);
  assert.equal(loginCall.url, 'http://navidrome.test/auth/login');
  assert.equal(loginCall.init.method, 'POST');
  assert.deepEqual(JSON.parse(loginCall.body), { username: 'nd-alice', password: 'nd-secret' });

  const row = db.getDiscoverySettingsRow('alice');
  assert.match(row.navidromePasswordEnc, /^v1:/);
  assert.equal(decryptSecret(row.navidromePasswordEnc), 'nd-secret');
  assert.doesNotMatch(JSON.stringify(row), /nd-secret/);
});

test('PUT settings validates ListenBrainz token, enables sync only when configured, and scopes users', async () => {
  db.deleteDiscoverySettings('alice');
  db.deleteDiscoverySettings('bob');
  resetStubs();

  const parts = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUsername: 'nd-alice', navidromePassword: 'nd-secret' }
  });
  assert.equal(parts.res.status, 200);

  const badToken = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { listenBrainzToken: 'lb-invalid' }
  });
  assert.equal(badToken.res.status, 400);
  assert.equal(badToken.data.error.code, 'INVALID_LISTENBRAINZ_TOKEN');

  const goodToken = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { listenBrainzToken: 'lb-valid-alice' }
  });
  assert.equal(goodToken.res.status, 200);
  assert.equal(goodToken.data.listenbrainz.configured, true);
  assert.equal(goodToken.data.listenbrainz.username, 'lb_alice');
  assert.equal(goodToken.data.configured, true);
  assert.doesNotMatch(JSON.stringify(goodToken.data), /lb-valid-alice/);

  const lbValidateCall = stubCalls.listenbrainz.find(
    (c) => c.url.endsWith('/1/validate-token') && c.headers.Authorization === 'Token lb-valid-alice'
  );
  assert.ok(lbValidateCall);
  assert.equal(lbValidateCall.url, 'https://lb.test/1/validate-token');
  assert.equal(lbValidateCall.headers.Authorization, 'Token lb-valid-alice');

  const row = db.getDiscoverySettingsRow('alice');
  assert.match(row.listenbrainzTokenEnc, /^v1:/);
  assert.equal(decryptSecret(row.listenbrainzTokenEnc), 'lb-valid-alice');

  const bobEnable = await apiRequest('/discovery/settings', {
    token: bobToken,
    method: 'PUT',
    body: { syncEnabled: true }
  });
  assert.equal(bobEnable.res.status, 400);
  assert.equal(bobEnable.data.error.code, 'DISCOVERY_NOT_CONFIGURED');

  const aliceEnable = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { syncEnabled: true }
  });
  assert.equal(aliceEnable.res.status, 200);
  assert.equal(aliceEnable.data.syncEnabled, true);

  const aliceDisable = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { syncEnabled: false }
  });
  assert.equal(aliceDisable.res.status, 200);
  assert.equal(aliceDisable.data.syncEnabled, false);

  const bobSettings = await apiRequest('/discovery/settings', { token: bobToken });
  assert.equal(bobSettings.data.configured, false);
  assert.equal(bobSettings.data.syncEnabled, false);
});

test('enabling sync while adding credentials requires both halves before saving anything', async () => {
  db.deleteDiscoverySettings('bob');
  resetStubs();
  const callsBefore = stubCalls.navidrome.length;

  const partial = await apiRequest('/discovery/settings', {
    token: bobToken,
    method: 'PUT',
    body: {
      navidromeUsername: 'bob-nd',
      navidromePassword: 'bob-pass',
      syncEnabled: true
    }
  });
  assert.equal(partial.res.status, 400);
  assert.equal(partial.data.error.code, 'DISCOVERY_NOT_CONFIGURED');
  assert.equal(stubCalls.navidrome.length, callsBefore, 'no validation call before precheck fails');
  assert.equal(db.getDiscoverySettingsRow('bob'), null);

  navLoginHandler = async (url, init) => {
    if (String(url).endsWith('/auth/login')) {
      const body = JSON.parse(init.body || '{}');
      if (body.username === 'bob-nd' && body.password === 'bob-pass') {
        return new Response(JSON.stringify({ token: 'nd-jwt-bob' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };

  const complete = await apiRequest('/discovery/settings', {
    token: bobToken,
    method: 'PUT',
    body: {
      navidromeUsername: 'bob-nd',
      navidromePassword: 'bob-pass',
      listenBrainzToken: 'lb-valid-bob',
      syncEnabled: true
    }
  });
  assert.equal(complete.res.status, 200);
  assert.equal(complete.data.configured, true);
  assert.equal(complete.data.syncEnabled, true);
  assert.equal(complete.data.navidrome.username, 'bob-nd');
  assert.equal(complete.data.listenbrainz.username, 'lb_bob');
});

test('PUT settings stores and validates a per-user Navidrome URL', async () => {
  db.deleteDiscoverySettings('alice');
  resetStubs();

  const initial = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: {
      navidromeUsername: 'nd-alice',
      navidromePassword: 'nd-secret',
      listenBrainzToken: 'lb-valid-alice',
      navidromeUrl: 'http://custom-nd.test/'
    }
  });
  assert.equal(initial.res.status, 200);
  assert.equal(initial.data.navidrome.url, 'http://custom-nd.test');
  const customLogin = stubCalls.navidrome.find((c) => c.url.endsWith('/auth/login'));
  assert.equal(customLogin.url, 'http://custom-nd.test/auth/login');

  const row = db.getDiscoverySettingsRow('alice');
  assert.equal(row.navidromeUrl, 'http://custom-nd.test');

  const invalid = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUrl: 'ftp://custom-nd.test' }
  });
  assert.equal(invalid.res.status, 400);
  assert.equal(invalid.data.error.code, 'INVALID_REQUEST');
  assert.equal(db.getDiscoverySettingsRow('alice').navidromeUrl, 'http://custom-nd.test');

  const tooLongOrBad = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUrl: 'not a url' }
  });
  assert.equal(tooLongOrBad.res.status, 400);

  // URL-only change validates stored credentials against the new URL, resets
  // sync history/cache, and clears the shared metadata cache.
  db.upsertDiscoveryMediaCache({
    mediaFileId: 'cached-song',
    title: 'Cached',
    artist: 'Artist',
    recordingMbid: '11111111-1111-4111-8111-111111111111'
  });
  db.recordDiscoverySyncBatch('alice', {
    scrobbles: [
      {
        scrobbleKey: 'k-1',
        mediaFileId: 'media-1',
        submissionTime: 1700000000,
        status: 'synced'
      }
    ],
    cursorTime: 1700000000,
    status: 'ok'
  });
  db.saveDiscoveryRecommendations('alice', {
    payloadJson: '{"items":[]}',
    generatedAt: '2026-12-18T00:00:00.000Z',
    expiresAt: '2026-12-18T06:00:00.000Z'
  });
  stubCalls.navidrome.length = 0;

  const changed = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUrl: 'http://navidrome.test' }
  });
  assert.equal(changed.res.status, 200);
  assert.equal(changed.data.navidrome.url, 'http://navidrome.test');
  assert.equal(stubCalls.navidrome.length, 1, 'stored credentials validated against the new URL');
  assert.equal(stubCalls.navidrome[0].url, 'http://navidrome.test/auth/login');
  assert.equal(db.getDiscoverySettingsRow('alice').cursorTime, null);
  assert.equal(db.getDiscoverySettingsRow('alice').lastSyncAt, null);
  assert.equal(db.getDiscoveryScrobbleStats('alice').total, 0);
  assert.equal(db.getDiscoveryRecommendations('alice'), null);
  assert.equal(db.getDiscoveryMediaCache('cached-song'), null);

  // Sending the same URL (even with a trailing slash) is an idempotent no-op.
  stubCalls.navidrome.length = 0;
  const sameUrl = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUrl: 'http://navidrome.test/' }
  });
  assert.equal(sameUrl.res.status, 200);
  assert.equal(sameUrl.data.navidrome.url, 'http://navidrome.test');
  assert.equal(stubCalls.navidrome.length, 0, 'unchanged URL does not re-validate');

  // An empty URL clears the custom URL (falls back to server default).
  stubCalls.navidrome.length = 0;
  const cleared = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUrl: '' }
  });
  assert.equal(cleared.res.status, 200);
  assert.equal(cleared.data.navidrome.url, null);
  assert.equal(db.getDiscoverySettingsRow('alice').navidromeUrl, null);
  assert.equal(stubCalls.navidrome[0].url, 'http://navidrome.test/auth/login');
});

test('changing credentials resets sync cursor, scrobble ledger, and cached recommendations', async () => {
  db.deleteDiscoverySettings('alice');
  resetStubs();
  const setup = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: {
      navidromeUsername: 'nd-alice',
      navidromePassword: 'nd-secret',
      listenBrainzToken: 'lb-valid-alice',
      syncEnabled: true
    }
  });
  assert.equal(setup.res.status, 200);

  const seedState = () => {
    db.recordDiscoverySyncBatch('alice', {
      scrobbles: [
        {
          scrobbleKey: 'mf-1:1700000000',
          mediaFileId: 'mf-1',
          submissionTime: 1700000000,
          recordingMbid: '30d08f4c-d825-4ae1-b79c-44242cddd7c0',
          listenedAt: 1700000000,
          status: 'synced'
        }
      ],
      cursorTime: 1700000000,
      status: 'ok'
    });
    db.saveDiscoveryRecommendations('alice', {
      payloadJson: '{"items":[]}',
      generatedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T06:00:00.000Z'
    });
  };
  seedState();

  const beforeChange = await apiRequest('/discovery/settings', { token: aliceToken });
  assert.equal(beforeChange.data.scrobbleCount, 1);
  assert.ok(beforeChange.data.lastSyncAt);
  assert.ok(db.getDiscoveryRecommendations('alice'));

  const lbChange = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { listenBrainzToken: 'lb-valid-alice' }
  });
  assert.equal(lbChange.res.status, 200);
  const afterLbChange = await apiRequest('/discovery/settings', { token: aliceToken });
  assert.equal(afterLbChange.data.scrobbleCount, 0);
  assert.equal(afterLbChange.data.lastSyncAt, null);
  assert.equal(db.getDiscoverySettingsRow('alice').cursorTime, null);
  assert.equal(db.getDiscoveryRecommendations('alice'), null);

  seedState();
  const navChange = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: { navidromeUsername: 'nd-alice', navidromePassword: 'nd-secret' }
  });
  assert.equal(navChange.res.status, 200);
  const afterNavChange = await apiRequest('/discovery/settings', { token: aliceToken });
  assert.equal(afterNavChange.data.scrobbleCount, 0);
  assert.equal(afterNavChange.data.lastSyncAt, null);
  assert.equal(db.getDiscoveryRecommendations('alice'), null);
});

test('DELETE settings disconnects a user without affecting other users', async () => {
  db.deleteDiscoverySettings('alice');
  resetStubs();
  const aliceSetup = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'PUT',
    body: {
      navidromeUsername: 'nd-alice',
      navidromePassword: 'nd-secret',
      listenBrainzToken: 'lb-valid-alice',
      syncEnabled: true
    }
  });
  assert.equal(aliceSetup.res.status, 200);

  const bobBefore = await apiRequest('/discovery/settings', { token: bobToken });
  assert.equal(bobBefore.data.configured, true);

  const deleted = await apiRequest('/discovery/settings', {
    token: aliceToken,
    method: 'DELETE'
  });
  assert.equal(deleted.res.status, 200);
  assert.equal(deleted.data.configured, false);
  assert.equal(deleted.data.syncEnabled, false);
  assert.equal(deleted.data.navidrome.configured, false);
  assert.equal(deleted.data.listenbrainz.configured, false);
  assert.equal(deleted.data.scrobbleCount, 0);
  assert.equal(db.getDiscoverySettingsRow('alice'), null);
  assert.equal(db.getDiscoveryRecommendations('alice'), null);

  const bobAfter = await apiRequest('/discovery/settings', { token: bobToken });
  assert.equal(bobAfter.data.configured, true);
});

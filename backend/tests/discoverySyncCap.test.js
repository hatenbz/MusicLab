import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv } from './testEnv.js';

createTestEnv('musiclab-discovery-sync-cap-');
process.env.DISCOVERY_NAVIDROME_URL = 'http://navidrome.test';
process.env.LISTENBRAINZ_API_URL = 'https://lb.test';
process.env.LISTENBRAINZ_LABS_URL = 'https://labs.test';
process.env.DISCOVERY_BACKFILL_MAX = '3';
process.env.DISCOVERY_BACKFILL_DAYS = '10';

const realFetch = globalThis.fetch.bind(globalThis);
const navCalls = [];
const lbSubmits = [];

const jsonRes = (body, { status = 200, headers = {} } = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });

const baseSec = Math.floor(Date.now() / 1000) - 5000;
const allRows = Array.from({ length: 5 }, (_, i) => ({
  id: i + 1,
  mediaFileId: `mf-${i + 1}`,
  submissionTime: baseSec + i
}));

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('http://navidrome.test/')) {
    const parsed = new URL(u);
    navCalls.push({ path: parsed.pathname, params: parsed.searchParams, init });
    if (parsed.pathname === '/auth/login') {
      return jsonRes({ token: 'jwt' });
    }
    if (parsed.pathname === '/api/scrobble') {
      const start = Number(parsed.searchParams.get('_start') || 0);
      const end = Number(parsed.searchParams.get('_end') || 0);
      return jsonRes(allRows.slice(start, end), {
        headers: { 'x-total-count': String(allRows.length) }
      });
    }
    if (parsed.pathname === '/rest/getSong.view') {
      const id = parsed.searchParams.get('id');
      return jsonRes({
        'subsonic-response': {
          status: 'ok',
          song: { id, title: `Title ${id}`, artist: 'Artist', duration: 100 }
        }
      });
    }
    return jsonRes({}, { status: 500 });
  }
  if (u.startsWith('https://lb.test/')) {
    const parsed = new URL(u);
    if (parsed.pathname === '/1/validate-token') {
      return jsonRes({ valid: true, user_name: 'listener' });
    }
    if (parsed.pathname === '/1/submit-listens') {
      lbSubmits.push(JSON.parse(init.body || '{}'));
      return jsonRes({ status: 'ok' });
    }
    return jsonRes({}, { status: 500 });
  }
  return realFetch(url, init);
};

const { createApp } = await import('../src/server.js');
const db = await import('../src/db.js');
const { hashPassword } = await import('../src/passwords.js');

const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

db.upsertUser({
  id: 'cap',
  username: 'cap',
  displayName: 'Cap',
  passwordHash: hashPassword('pw-cap')
});
const loginRes = await realFetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'cap', password: 'pw-cap' })
});
const token = (await loginRes.json()).token;

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await realFetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { res, data: await res.json().catch(() => null) };
}

test('first sync respects DISCOVERY_BACKFILL_MAX and DISCOVERY_BACKFILL_DAYS, then resumes', async () => {
  const settings = await api('/discovery/settings', {
    method: 'PUT',
    body: {
      navidromeUsername: 'cap-nd',
      navidromePassword: 'cap-pass',
      listenBrainzToken: 'lb-token-cap',
      syncEnabled: true
    }
  });
  assert.equal(settings.res.status, 200, JSON.stringify(settings.data));

  const beforeSec = Math.floor(Date.now() / 1000);
  const first = await api('/discovery/sync', { method: 'POST' });
  const afterSec = Math.floor(Date.now() / 1000);
  assert.equal(first.res.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.fetched, 3);
  assert.equal(first.data.synced, 3);
  assert.equal(first.data.cursorTime, baseSec + 2);

  const firstScrobble = navCalls.find((c) => c.path === '/api/scrobble');
  assert.equal(firstScrobble.params.get('_end'), '3');
  const from = Number(firstScrobble.params.get('from'));
  assert.ok(from >= beforeSec - 10 * 86400 - 1 && from <= afterSec - 10 * 86400 + 1, `from=${from}`);

  // Next run resumes from cursor - 24h and picks up the two remaining rows,
  // deduping the three already-synced ones.
  const second = await api('/discovery/sync', { method: 'POST' });
  assert.equal(second.res.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.fetched, 5);
  assert.equal(second.data.newScrobbles, 2);
  assert.equal(second.data.synced, 2);
  assert.equal(second.data.cursorTime, baseSec + 4);
  assert.equal(second.data.settings.scrobbleCount, 5);

  const scrobbleCalls = navCalls.filter((c) => c.path === '/api/scrobble');
  assert.equal(Number(scrobbleCalls[1].params.get('from')), baseSec + 2 - 86400);
  assert.equal(lbSubmits.reduce((n, b) => n + b.payload.length, 0), 5);
  assert.equal(db.getDiscoverySettingsRow('cap').cursorTime, baseSec + 4);
});

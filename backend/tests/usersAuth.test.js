import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv } from './testEnv.js';

// Isolate DB + temp token before importing config/server.
createTestEnv('musiclab-auth-test-');
process.env.DESTINATIONS = JSON.stringify({
  bryon: '/tmp/bryon',
  elijah: '/tmp/elijah',
  hunter: '/tmp/hunter'
});
process.env.DEFAULT_DESTINATION = 'bryon';

const { createApp } = await import('../src/server.js');
const { upsertUser, insertJob } = await import('../src/db.js');
const { hashPassword } = await import('../src/passwords.js');

upsertUser({
  id: 'bryon',
  username: 'bryon',
  displayName: 'Bryon',
  passwordHash: hashPassword('test-pass-bryon'),
  defaultDestinationId: 'bryon',
  role: 'admin'
});
upsertUser({
  id: 'elijah',
  username: 'elijah',
  displayName: 'Elijah',
  passwordHash: hashPassword('test-pass-elijah'),
  defaultDestinationId: 'elijah',
  role: 'user'
});
upsertUser({
  id: 'hunter',
  username: 'hunter',
  displayName: 'Hunter',
  passwordHash: hashPassword('test-pass-hunter'),
  defaultDestinationId: 'hunter',
  role: 'user'
});

const app = createApp();

function listen() {
  const server = app.listen(0);
  return { server, port: server.address().port };
}

test('user login, bad credentials, session isolation, and scoped queue cleanup', async () => {
  const { server, port } = listen();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Reject wrong password
    const badRes = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bryon', password: 'wrong' })
    });
    assert.equal(badRes.status, 401);

    // Log in as bryon (case-insensitive username) and elijah
    const bryonRes = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Bryon', password: 'test-pass-bryon' })
    });
    assert.equal(bryonRes.status, 200);
    const bryonAuth = await bryonRes.json();
    assert.equal(bryonAuth.user.id, 'bryon');
    assert.ok(bryonAuth.token.startsWith('ml_sess_'));

    const elijahRes = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'elijah', password: 'test-pass-elijah' })
    });
    assert.equal(elijahRes.status, 200);
    const elijahAuth = await elijahRes.json();
    assert.equal(elijahAuth.user.id, 'elijah');

    // Insert one completed job for each user
    const now = new Date().toISOString();
    insertJob({
      id: 'job-bryon-1',
      type: 'song',
      url: 'https://music.apple.com/us/album/a/1?i=10',
      name: 'Bryon Song',
      state: 'completed',
      stage: 'done',
      progress_hint: '1 track downloaded',
      destination_id: 'bryon',
      destination_path: '/tmp/bryon',
      owner_user_id: 'bryon',
      created_at: now,
      updated_at: now
    });
    insertJob({
      id: 'job-elijah-1',
      type: 'song',
      url: 'https://music.apple.com/us/album/b/2?i=20',
      name: 'Elijah Song',
      state: 'completed',
      stage: 'done',
      progress_hint: '1 track downloaded',
      destination_id: 'elijah',
      destination_path: '/tmp/elijah',
      owner_user_id: 'elijah',
      created_at: now,
      updated_at: now
    });

    // Each user only sees their own jobs
    const bryonJobsRes = await fetch(`${base}/jobs`, {
      headers: { Authorization: `Bearer ${bryonAuth.token}` }
    });
    const bryonJobs = (await bryonJobsRes.json()).jobs;
    assert.deepEqual(bryonJobs.map((j) => j.id), ['job-bryon-1']);

    const elijahJobsRes = await fetch(`${base}/jobs`, {
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    const elijahJobs = (await elijahJobsRes.json()).jobs;
    assert.deepEqual(elijahJobs.map((j) => j.id), ['job-elijah-1']);

    // Cross-user job & log inspection is blocked with 404
    const crossJobRes = await fetch(`${base}/jobs/job-bryon-1`, {
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(crossJobRes.status, 404);

    const crossLogRes = await fetch(`${base}/logs?jobId=job-bryon-1`, {
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(crossLogRes.status, 404);

    // /destinations reflects each user's permissions and default library
    const elijahDestRes = await fetch(`${base}/destinations`, {
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    const elijahDest = await elijahDestRes.json();
    assert.equal(elijahDest.defaultId, 'elijah');
    assert.equal(elijahDest.canSelectDestination, false);
    assert.deepEqual(elijahDest.destinations.map((d) => d.id), ['elijah']);

    const bryonDestRes = await fetch(`${base}/destinations`, {
      headers: { Authorization: `Bearer ${bryonAuth.token}` }
    });
    const bryonDest = await bryonDestRes.json();
    assert.equal(bryonDest.defaultId, 'bryon');
    assert.equal(bryonDest.canSelectDestination, true);
    assert.deepEqual(bryonDest.destinations.map((d) => d.id), ['bryon', 'elijah', 'hunter']);

    // Non-admin user cannot submit to someone else's library
    const forbiddenJobRes = await fetch(`${base}/jobs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${elijahAuth.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        url: 'https://music.apple.com/us/album/x/111?i=222',
        destinationId: 'bryon'
      })
    });
    assert.equal(forbiddenJobRes.status, 403);
    assert.equal((await forbiddenJobRes.json()).error.code, 'DESTINATION_FORBIDDEN');

    // Profile picture upload, fetch, and removal
    const sampleImg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
    const uploadRes = await fetch(`${base}/auth/avatar`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${elijahAuth.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        mimeType: 'image/jpeg',
        dataBase64: sampleImg.toString('base64')
      })
    });
    assert.equal(uploadRes.status, 200);
    const uploadBody = await uploadRes.json();
    assert.ok(uploadBody.user.avatarUpdatedAt);

    const fetchAvatarRes = await fetch(`${base}/auth/avatar`, {
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(fetchAvatarRes.status, 200);
    assert.equal(fetchAvatarRes.headers.get('content-type'), 'image/jpeg');
    const downloadedBytes = Buffer.from(await fetchAvatarRes.arrayBuffer());
    assert.deepEqual(downloadedBytes, sampleImg);

    const delAvatarRes = await fetch(`${base}/auth/avatar`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(delAvatarRes.status, 200);
    assert.equal((await delAvatarRes.json()).user.avatarUpdatedAt, null);

    const missingAvatarRes = await fetch(`${base}/auth/avatar`, {
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(missingAvatarRes.status, 404);

    // Clear Done for elijah does NOT delete bryon's job
    const clearRes = await fetch(`${base}/jobs/done`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(clearRes.status, 200);
    assert.equal((await clearRes.json()).deleted, 1);

    const bryonAfterClear = (await (await fetch(`${base}/jobs`, {
      headers: { Authorization: `Bearer ${bryonAuth.token}` }
    })).json()).jobs;
    assert.deepEqual(bryonAfterClear.map((j) => j.id), ['job-bryon-1']);

    // Submitting a job with artistName and artworkUrl persists and returns both in /jobs
    const metaSubmitRes = await fetch(`${base}/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bryonAuth.token}`
      },
      body: JSON.stringify({
        url: 'https://music.apple.com/us/album/gnx/1781290351',
        name: 'Kendrick Lamar — GNX',
        artistName: 'Kendrick Lamar',
        artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/gnx/600x600bb.jpg'
      })
    });
    assert.equal(metaSubmitRes.status, 201);
    const metaCreated = await metaSubmitRes.json();
    assert.equal(metaCreated.artistName, 'Kendrick Lamar');
    assert.equal(metaCreated.artworkUrl, 'https://is1-ssl.mzstatic.com/image/thumb/gnx/600x600bb.jpg');

    const bryonListAfterMeta = (await (await fetch(`${base}/jobs`, {
      headers: { Authorization: `Bearer ${bryonAuth.token}` }
    })).json()).jobs;
    const foundMetaJob = bryonListAfterMeta.find((j) => j.id === metaCreated.id);
    assert.equal(foundMetaJob?.artistName, 'Kendrick Lamar');
    assert.equal(foundMetaJob?.artworkUrl, 'https://is1-ssl.mzstatic.com/image/thumb/gnx/600x600bb.jpg');

    // Logout invalidates token
    const logoutRes = await fetch(`${base}/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(logoutRes.status, 200);
    const expiredRes = await fetch(`${base}/jobs`, {
      headers: { Authorization: `Bearer ${elijahAuth.token}` }
    });
    assert.equal(expiredRes.status, 401);
  } finally {
    server.close();
  }
});

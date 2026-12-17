import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createTestEnv } from './testEnv.js';

createTestEnv('ml-conc-');
process.env.MAX_CONCURRENT_JOBS = '2';

const { enqueueJob, cancelJob } = await import('../src/jobRunner.js');
const { insertJob, getJob } = await import('../src/db.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function createTestJob(id, ownerUserId = null) {
  const now = new Date().toISOString();
  insertJob({
    id,
    type: 'album',
    url: `https://music.apple.com/us/album/cancel-${id}/1`,
    name: id,
    artist_name: null,
    artwork_url: null,
    progress_hint: 'Job enqueued',
    destination_id: null,
    destination_path: null,
    owner_user_id: ownerUserId,
    state: 'queued',
    stage: 'resolving',
    created_at: now,
    updated_at: now
  });
}

test('runs up to MAX_CONCURRENT_JOBS across different accounts and 1 per account', async () => {
  const bin = resolve('tests/fake-amdl.js');

  // u1 queues two jobs; u2 queues one job; u3 queues one job.
  // With MAX_CONCURRENT_JOBS=2 and 1 job per account:
  // u1-a and u2-a should start, while u1-b (same account as u1-a) and u3-a (global cap) stay queued.
  createTestJob('u1-a', 'user-1');
  createTestJob('u1-b', 'user-1');
  createTestJob('u2-a', 'user-2');
  createTestJob('u3-a', 'user-3');

  enqueueJob('u1-a', bin, process.cwd());
  enqueueJob('u1-b', bin, process.cwd());
  enqueueJob('u2-a', bin, process.cwd());
  enqueueJob('u3-a', bin, process.cwd());

  await wait(500);
  assert.equal(getJob('u1-a').state, 'resolving');
  assert.equal(getJob('u1-b').state, 'queued');
  assert.equal(getJob('u2-a').state, 'resolving');
  assert.equal(getJob('u3-a').state, 'queued');

  // Cancelling u2-a frees a global slot, so u1-b (still blocked by u1-a) stays queued and u3-a starts.
  cancelJob('u2-a');
  await wait(500);
  assert.equal(getJob('u1-b').state, 'queued');
  assert.equal(getJob('u3-a').state, 'resolving');

  // Cancelling u1-a frees user-1's account slot and a global slot, so u1-b starts.
  cancelJob('u1-a');
  await wait(500);
  assert.equal(getJob('u1-b').state, 'resolving');

  cancelJob('u1-b');
  cancelJob('u3-a');
  await wait(500);
});

test('overlapping jobs for the same URL do not run at the same time', async () => {
  const bin = resolve('tests/fake-amdl.js');
  const now = new Date().toISOString();
  const sharedUrl = 'https://music.apple.com/us/album/cancel-shared/1';

  for (const [id, owner] of [['same-a', 'user-a'], ['same-b', 'user-b']]) {
    insertJob({
      id,
      type: 'album',
      url: sharedUrl,
      name: id,
      artist_name: null,
      artwork_url: null,
      progress_hint: 'Job enqueued',
      destination_id: null,
      destination_path: null,
      owner_user_id: owner,
      state: 'queued',
      stage: 'resolving',
      created_at: now,
      updated_at: now
    });
    enqueueJob(id, bin, process.cwd());
  }

  await wait(400);
  assert.equal(getJob('same-a').state, 'resolving');
  assert.equal(getJob('same-b').state, 'queued');

  cancelJob('same-a');
  await wait(400);
  assert.equal(getJob('same-b').state, 'resolving');

  cancelJob('same-b');
  await wait(400);
});

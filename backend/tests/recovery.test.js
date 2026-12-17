import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'ml-recover-')), 'jobs.db');
process.env.MAX_CONCURRENT_JOBS = '2';

const { recoverActiveJobs } = await import('../src/jobRunner.js');
const { insertJob, updateJob, getJob } = await import('../src/db.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function createJob(id, state) {
  const now = new Date().toISOString();
  insertJob({
    id,
    type: 'album',
    url: `https://music.apple.com/us/album/recover-${id}/1`,
    name: id,
    artist_name: null,
    artwork_url: null,
    progress_hint: 'Job enqueued',
    destination_id: null,
    destination_path: null,
    owner_user_id: null,
    state,
    stage: state,
    created_at: now,
    updated_at: now
  });
}

test('recoverActiveJobs requeues waiting and in-progress jobs and runs them', async () => {
  const bin = resolve('tests/fake-amdl.js');

  createJob('recover-queued', 'queued');
  createJob('recover-downloading', 'downloading');
  createJob('recover-done', 'completed');
  createJob('recover-failed', 'failed');

  const requeued = recoverActiveJobs(bin, process.cwd());
  assert.deepEqual(requeued.sort(), ['recover-downloading', 'recover-queued']);

  // Immediately after recovery they are back in the queue, not failed.
  const queued = getJob('recover-queued');
  assert.equal(queued.state, 'queued');
  assert.match(queued.progressHint, /Requeued after server restart/);
  assert.equal(queued.progressPercent, 0);

  await wait(600);
  assert.equal(getJob('recover-queued').state, 'completed');
  assert.equal(getJob('recover-downloading').state, 'completed');

  // Finished jobs are left untouched.
  assert.equal(getJob('recover-done').state, 'completed');
  assert.equal(getJob('recover-failed').state, 'failed');
});

test('recoverActiveJobs ignores finished and cancelled jobs', async () => {
  createJob('recover-cancelled', 'cancelled');
  updateJob('recover-cancelled', { state: 'cancelled' });
  assert.deepEqual(recoverActiveJobs(resolve('tests/fake-amdl.js'), process.cwd()), []);
  assert.equal(getJob('recover-cancelled').state, 'cancelled');
});

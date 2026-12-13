import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'ml-failed-tracks-')), 'jobs.db');

const { findFailedPlaylistTracks } = await import('../src/jobRunner.js');
const { insertJob, insertFailedTracks, getJob, listJobs } = await import('../src/db.js');

test('findFailedPlaylistTracks identifies missing tracks and extracts queue failure reasons', () => {
  const expected = [
    { title: 'Song One', artist: 'Artist A', album: 'Album 1', url: 'https://music.apple.com/us/song/1' },
    { title: 'Song Two', artist: 'Artist B', album: 'Album 2', url: 'https://music.apple.com/us/song/2' },
    { title: 'Song Three', artist: 'Artist C', album: 'Album 3', url: 'https://music.apple.com/us/song/3' },
  ];
  const added = [
    { title: 'Song One', artist: 'Artist A', album: 'Album 1', path: '/music/1.flac' },
    { title: 'Song Three', artist: 'Artist C', album: 'Album 3', path: '/music/3.flac' },
  ];
  const stdout = [
    'Queue 1 of 3: https://music.apple.com/us/song/1',
    'Decrypted',
    'Queue 2 of 3: https://music.apple.com/us/song/2',
    'Error: track unavailable in storefront',
    'Queue 3 of 3: https://music.apple.com/us/song/3',
    'Decrypted',
  ].join('\n');

  const failed = findFailedPlaylistTracks(expected, added, stdout);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].title, 'Song Two');
  assert.equal(failed[0].artist, 'Artist B');
  assert.match(failed[0].reason, /unavailable in storefront/i);
});

test('insertFailedTracks persists and replaces failed tracks on jobs', () => {
  const now = new Date().toISOString();
  insertJob({
    id: 'pl-1',
    type: 'playlist',
    url: 'https://music.apple.com/us/playlist/pl.1',
    name: 'My Playlist',
    state: 'completed',
    stage: 'done',
    created_at: now,
    updated_at: now,
  });

  insertFailedTracks('pl-1', [
    { title: 'Missing Song', artist: 'Artist X', album: 'Album X', url: 'https://music.apple.com/us/song/9', reason: 'HTTP 403' }
  ]);

  const detail = getJob('pl-1');
  assert.equal(detail.failedTracks.length, 1);
  assert.equal(detail.failedTracks[0].title, 'Missing Song');
  assert.equal(detail.failedTracks[0].reason, 'HTTP 403');

  const summaries = listJobs('all', 10);
  const summary = summaries.find((j) => j.id === 'pl-1');
  assert.equal(summary.failedTracksCount, 1);
  assert.equal(summary.failedTracks[0].title, 'Missing Song');

  // Retrying clears old failed tracks
  insertFailedTracks('pl-1', []);
  assert.equal(getJob('pl-1').failedTracks.length, 0);
});

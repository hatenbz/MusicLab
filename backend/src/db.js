/**
 * db.js — SQLite database initialisation and query helpers.
 *
 * Uses built-in node:sqlite (DatabaseSync) which is natively supported
 * on Node 22+ and Node 26 without external native compilation dependencies.
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { config } from './config.js';

// Ensure data/ directory exists.
mkdirSync(dirname(config.dbPath), { recursive: true });

const db = new DatabaseSync(config.dbPath);

// Enable WAL for better concurrent read performance.
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// ── Schema ──────────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id                  TEXT PRIMARY KEY,
    type                TEXT NOT NULL,
    url                 TEXT NOT NULL,
    name                TEXT NOT NULL,
    state               TEXT NOT NULL,
    stage               TEXT,
    progress_hint       TEXT,
    progress_percent    REAL,
    progress_completed  INTEGER DEFAULT 0,
    progress_total      INTEGER,
    eta_seconds         INTEGER,
    speed_text          TEXT,
    exit_code           INTEGER,
    stdout_tail         TEXT,
    stderr_tail         TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL,
    started_at          TEXT,
    finished_at         TEXT,
    navidrome_verified  INTEGER DEFAULT 0,
    navidrome_checked_at TEXT,
    navidrome_matches   INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS job_tracks (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id   TEXT NOT NULL,
    title    TEXT NOT NULL,
    artist   TEXT NOT NULL,
    album    TEXT NOT NULL,
    path     TEXT NOT NULL,
    FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS job_failed_tracks (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id   TEXT NOT NULL,
    title    TEXT NOT NULL,
    artist   TEXT NOT NULL,
    album    TEXT NOT NULL,
    url      TEXT NOT NULL,
    reason   TEXT,
    FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_job_failed_tracks_job ON job_failed_tracks(job_id);
`);

// ── Migrations ───────────────────────────────────────────────────────────────

function columnExists(table, column) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  return rows.some((row) => row.name === column);
}

// Per-import destination (server-side id → path map); safe to re-run.
if (!columnExists('jobs', 'destination_id')) {
  db.exec('ALTER TABLE jobs ADD COLUMN destination_id TEXT');
}
if (!columnExists('jobs', 'destination_path')) {
  db.exec('ALTER TABLE jobs ADD COLUMN destination_path TEXT');
}

// Live download progress (percent, songs done/total, ETA, throughput).
if (!columnExists('jobs', 'progress_percent')) {
  db.exec('ALTER TABLE jobs ADD COLUMN progress_percent REAL');
}
if (!columnExists('jobs', 'progress_completed')) {
  db.exec('ALTER TABLE jobs ADD COLUMN progress_completed INTEGER DEFAULT 0');
}
if (!columnExists('jobs', 'progress_total')) {
  db.exec('ALTER TABLE jobs ADD COLUMN progress_total INTEGER');
}
if (!columnExists('jobs', 'eta_seconds')) {
  db.exec('ALTER TABLE jobs ADD COLUMN eta_seconds INTEGER');
}
if (!columnExists('jobs', 'speed_text')) {
  db.exec('ALTER TABLE jobs ADD COLUMN speed_text TEXT');
}
if (!columnExists('jobs', 'owner_user_id')) {
  db.exec('ALTER TABLE jobs ADD COLUMN owner_user_id TEXT');
}
if (!columnExists('jobs', 'artist_name')) {
  db.exec('ALTER TABLE jobs ADD COLUMN artist_name TEXT');
}
if (!columnExists('jobs', 'artwork_url')) {
  db.exec('ALTER TABLE jobs ADD COLUMN artwork_url TEXT');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_owner ON jobs(owner_user_id, created_at DESC);');

// ── Auth tables (users & sessions) ───────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id                     TEXT PRIMARY KEY,
    username               TEXT NOT NULL UNIQUE,
    display_name           TEXT NOT NULL,
    password_hash          TEXT NOT NULL,
    default_destination_id TEXT,
    role                   TEXT NOT NULL DEFAULT 'user',
    avatar_data            BLOB,
    avatar_mime            TEXT,
    avatar_updated_at      TEXT,
    created_at             TEXT NOT NULL,
    updated_at             TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    expires_at   TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

if (!columnExists('users', 'avatar_data')) {
  db.exec('ALTER TABLE users ADD COLUMN avatar_data BLOB');
}
if (!columnExists('users', 'avatar_mime')) {
  db.exec('ALTER TABLE users ADD COLUMN avatar_mime TEXT');
}
if (!columnExists('users', 'avatar_updated_at')) {
  db.exec('ALTER TABLE users ADD COLUMN avatar_updated_at TEXT');
}

// ── Monitor tables ────────────────────────────────────────────────────────────

function tableExists(tableName) {
  const row = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name=?`
  ).get(tableName);
  return !!row;
}

// ── Discovery tables ─────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS user_discovery_settings (
    user_id                 TEXT PRIMARY KEY,
    navidrome_url           TEXT,
    navidrome_username      TEXT,
    navidrome_password_enc  TEXT,
    listenbrainz_token_enc  TEXT,
    listenbrainz_username   TEXT,
    sync_enabled            INTEGER NOT NULL DEFAULT 0,
    cursor_time             INTEGER,
    last_sync_at            TEXT,
    last_sync_status        TEXT,
    last_sync_error         TEXT,
    created_at              TEXT NOT NULL,
    updated_at              TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS discovery_scrobbles (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          TEXT NOT NULL,
    scrobble_key     TEXT NOT NULL,
    media_file_id    TEXT NOT NULL,
    submission_time  INTEGER NOT NULL,
    recording_mbid   TEXT,
    listened_at      INTEGER,
    status           TEXT NOT NULL DEFAULT 'synced',
    synced_at        TEXT NOT NULL,
    UNIQUE(user_id, scrobble_key),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_discovery_scrobbles_user_time
    ON discovery_scrobbles(user_id, submission_time);

  CREATE TABLE IF NOT EXISTS discovery_media_cache (
    media_file_id   TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    artist          TEXT NOT NULL,
    album           TEXT,
    recording_mbid  TEXT,
    duration_ms     INTEGER,
    fetched_at      TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS discovery_apple_cache (
    recording_mbid  TEXT PRIMARY KEY,
    apple_track_id  TEXT,
    status          TEXT NOT NULL,
    fetched_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS discovery_recommendations (
    user_id         TEXT PRIMARY KEY,
    payload_json    TEXT NOT NULL,
    generated_at    TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS discovery_dismissed (
    user_id         TEXT NOT NULL,
    recording_mbid  TEXT NOT NULL,
    apple_track_id  TEXT,
    dismissed_at    TEXT NOT NULL,
    PRIMARY KEY (user_id, recording_mbid),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS discovery_releases (
    user_id         TEXT PRIMARY KEY,
    payload_json    TEXT NOT NULL,
    generated_at    TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

if (!columnExists('user_discovery_settings', 'navidrome_url')) {
  db.exec('ALTER TABLE user_discovery_settings ADD COLUMN navidrome_url TEXT');
}

function hydrateDiscoveryMediaRow(row) {
  if (!row) return null;
  return {
    mediaFileId: row.media_file_id,
    title: row.title,
    artist: row.artist,
    album: row.album ?? null,
    recordingMbid: row.recording_mbid ?? null,
    durationMs: row.duration_ms ?? null,
    fetchedAt: row.fetched_at,
  };
}

function hydrateDiscoveryAppleRow(row) {
  if (!row) return null;
  return {
    recordingMbid: row.recording_mbid,
    appleTrackId: row.apple_track_id ?? null,
    status: row.status,
    fetchedAt: row.fetched_at,
    expiresAt: row.expires_at,
  };
}

// ── Prepared statements ──────────────────────────────────────────────────────

const stmts = {
  insertJob: db.prepare(`
    INSERT INTO jobs (id, type, url, name, artist_name, artwork_url, state, stage, progress_hint,
                      destination_id, destination_path, owner_user_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),

  updateJob: db.prepare(`
    UPDATE jobs SET
      name              = ?,
      artist_name       = ?,
      artwork_url       = ?,
      state             = ?,
      stage             = ?,
      progress_hint     = ?,
      progress_percent  = ?,
      progress_completed = ?,
      progress_total    = ?,
      eta_seconds       = ?,
      speed_text        = ?,
      exit_code         = ?,
      stdout_tail       = ?,
      stderr_tail       = ?,
      started_at        = ?,
      finished_at       = ?,
      navidrome_verified  = ?,
      navidrome_checked_at = ?,
      navidrome_matches   = ?,
      updated_at        = ?
    WHERE id = ?
  `),

  getJob: db.prepare(`SELECT * FROM jobs WHERE id = ?`),

  getJobByUrl: db.prepare(`
    SELECT * FROM jobs
    WHERE url = ?
      AND (? IS NULL OR owner_user_id = ?)
      AND state IN ('queued', 'resolving', 'downloading', 'processing',
                    'waiting_for_navidrome', 'verifying')
    LIMIT 1
  `),

  listJobsAll: db.prepare(`
    SELECT j.*, COUNT(t.id) AS added_tracks_count
    FROM jobs j
    LEFT JOIN job_tracks t ON t.job_id = j.id
    WHERE (? IS NULL OR j.owner_user_id = ?)
    GROUP BY j.id
    ORDER BY j.created_at DESC
    LIMIT ?
  `),

  listJobsActive: db.prepare(`
    SELECT j.*, COUNT(t.id) AS added_tracks_count
    FROM jobs j
    LEFT JOIN job_tracks t ON t.job_id = j.id
    WHERE (? IS NULL OR j.owner_user_id = ?)
      AND j.state IN ('queued','resolving','downloading','processing','waiting_for_navidrome','verifying')
    GROUP BY j.id
    ORDER BY j.created_at DESC
    LIMIT ?
  `),

  listJobsCompleted: db.prepare(`
    SELECT j.*, COUNT(t.id) AS added_tracks_count
    FROM jobs j
    LEFT JOIN job_tracks t ON t.job_id = j.id
    WHERE (? IS NULL OR j.owner_user_id = ?)
      AND j.state = 'completed'
    GROUP BY j.id
    ORDER BY j.created_at DESC
    LIMIT ?
  `),

  listJobsFailed: db.prepare(`
    SELECT j.*, COUNT(t.id) AS added_tracks_count
    FROM jobs j
    LEFT JOIN job_tracks t ON t.job_id = j.id
    WHERE (? IS NULL OR j.owner_user_id = ?)
      AND j.state IN ('failed','cancelled')
    GROUP BY j.id
    ORDER BY j.created_at DESC
    LIMIT ?
  `),

  insertTrack: db.prepare(`
    INSERT INTO job_tracks (job_id, title, artist, album, path)
    VALUES (?, ?, ?, ?, ?)
  `),

  getTracksForJob: db.prepare(`
    SELECT title, artist, album, path FROM job_tracks WHERE job_id = ?
  `),

  deleteFailedTracksForJob: db.prepare(`
    DELETE FROM job_failed_tracks WHERE job_id = ?
  `),

  insertFailedTrack: db.prepare(`
    INSERT INTO job_failed_tracks (job_id, title, artist, album, url, reason)
    VALUES (?, ?, ?, ?, ?, ?)
  `),

  getFailedTracksForJob: db.prepare(`
    SELECT title, artist, album, url, reason FROM job_failed_tracks WHERE job_id = ? ORDER BY id ASC
  `),

  getActiveJobs: db.prepare(`
    SELECT * FROM jobs
    WHERE state IN ('queued','resolving','downloading','processing',
                    'waiting_for_navidrome','verifying')
  `),

  listJobLogRows: db.prepare(`
    SELECT id, owner_user_id, stdout_tail, stderr_tail, created_at, updated_at, started_at, finished_at
    FROM jobs
    WHERE (? IS NULL OR owner_user_id = ?)
    ORDER BY updated_at DESC
    LIMIT ?
  `),

  getJobLogRow: db.prepare(`
    SELECT id, owner_user_id, stdout_tail, stderr_tail, created_at, updated_at, started_at, finished_at
    FROM jobs
    WHERE id = ?
  `),

  deleteFinishedJobs: db.prepare(`
    DELETE FROM jobs
    WHERE (? IS NULL OR owner_user_id = ?)
      AND state IN ('completed', 'cancelled')
  `),

  deleteJobById: db.prepare(`
    DELETE FROM jobs
    WHERE id = ?
      AND (? IS NULL OR owner_user_id = ?)
      AND state IN ('completed', 'failed', 'cancelled')
  `),
};

// ── Public API ───────────────────────────────────────────────────────────────

/** Insert a new job row. */
export function insertJob(job) {
  stmts.insertJob.run(
    job.id,
    job.type,
    job.url,
    job.name,
    job.artist_name ?? null,
    job.artwork_url ?? null,
    job.state,
    job.stage,
    job.progress_hint ?? null,
    job.destination_id ?? null,
    job.destination_path ?? null,
    job.owner_user_id ?? null,
    job.created_at,
    job.updated_at
  );
}

/** Update mutable job fields. */
export function updateJob(id, fields) {
  const existing = stmts.getJob.get(id);
  if (!existing) throw new Error(`Job ${id} not found`);

  stmts.updateJob.run(
    fields.name               ?? existing.name,
    fields.artist_name        ?? existing.artist_name,
    fields.artwork_url        ?? existing.artwork_url,
    fields.state              ?? existing.state,
    fields.stage              ?? existing.stage,
    fields.progress_hint      ?? existing.progress_hint,
    fields.progress_percent   ?? existing.progress_percent,
    fields.progress_completed ?? existing.progress_completed,
    fields.progress_total     ?? existing.progress_total,
    fields.eta_seconds        ?? existing.eta_seconds,
    fields.speed_text         ?? existing.speed_text,
    fields.exit_code          ?? existing.exit_code,
    fields.stdout_tail        ?? existing.stdout_tail,
    fields.stderr_tail        ?? existing.stderr_tail,
    fields.started_at         ?? existing.started_at,
    fields.finished_at        ?? existing.finished_at,
    fields.navidrome_verified ?? existing.navidrome_verified,
    fields.navidrome_checked_at ?? existing.navidrome_checked_at,
    fields.navidrome_matches  ?? existing.navidrome_matches,
    new Date().toISOString(),
    id
  );
}

/** Get a single job by ID, including its tracks. Returns null if not found or not owned. */
export function getJob(id, ownerUserId = null) {
  const row = stmts.getJob.get(id);
  if (!row) return null;
  if (ownerUserId != null && row.owner_user_id !== ownerUserId) return null;
  return hydrateJob(row);
}

/** Get an active job by Apple Music URL (scoped by owner when set). */
export function getActiveJobByUrl(url, ownerUserId = null) {
  const row = stmts.getJobByUrl.get(url, ownerUserId, ownerUserId);
  return row ? hydrateJob(row) : null;
}

/**
 * List jobs with optional status filter and optional owner scoping.
 * @param {'active'|'completed'|'failed'|'all'} filter
 * @param {number} limit
 * @param {string|null} ownerUserId
 */
export function listJobs(filter = 'all', limit = 50, ownerUserId = null) {
  let rows;
  if (filter === 'active') {
    rows = stmts.listJobsActive.all(ownerUserId, ownerUserId, limit);
  } else if (filter === 'completed') {
    rows = stmts.listJobsCompleted.all(ownerUserId, ownerUserId, limit);
  } else if (filter === 'failed') {
    rows = stmts.listJobsFailed.all(ownerUserId, ownerUserId, limit);
  } else {
    rows = stmts.listJobsAll.all(ownerUserId, ownerUserId, limit);
  }
  return rows.map(hydrateJobSummary);
}

/** Insert tracks for a completed job. */
export function insertTracks(jobId, tracks) {
  db.exec('BEGIN TRANSACTION;');
  try {
    for (const t of tracks) {
      stmts.insertTrack.run(jobId, t.title, t.artist, t.album, t.path);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/** Replace failed tracks recorded for a job. */
export function insertFailedTracks(jobId, tracks) {
  db.exec('BEGIN TRANSACTION;');
  try {
    stmts.deleteFailedTracksForJob.run(jobId);
    for (const t of tracks) {
      stmts.insertFailedTrack.run(
        jobId,
        t.title || 'Unknown Title',
        t.artist || 'Unknown Artist',
        t.album || 'Unknown Album',
        t.url || '',
        t.reason ?? null
      );
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/**
 * Delete completed and cancelled jobs (and their tracks). Active and failed jobs are untouched.
 * When `ownerUserId` is supplied, only deletes that user's finished jobs.
 * @returns {number} number of jobs removed
 */
export function deleteFinishedJobs(ownerUserId = null) {
  const result = stmts.deleteFinishedJobs.run(ownerUserId, ownerUserId);
  return Number(result.changes ?? 0);
}

/**
 * Delete a single finished/failed/cancelled job by ID (scoped by owner when set).
 * @returns {number} number of jobs removed (0 or 1)
 */
export function deleteJobById(id, ownerUserId = null) {
  const result = stmts.deleteJobById.run(id, ownerUserId, ownerUserId);
  return Number(result.changes ?? 0);
}

/** Get all in-progress jobs (used at startup for restart recovery). */
export function getActiveJobs() {
  return stmts.getActiveJobs.all();
}

/** Latest N jobs with their captured amdl output (for GET /logs). */
export function listJobLogRows(limit = 500, ownerUserId = null) {
  return stmts.listJobLogRows.all(ownerUserId, ownerUserId, limit);
}

/** Single job's captured amdl output, or null if not found or owned by someone else. */
export function getJobLogRow(id, ownerUserId = null) {
  const row = stmts.getJobLogRow.get(id);
  if (!row) return null;
  if (ownerUserId != null && row.owner_user_id !== ownerUserId) return null;
  return row;
}

// ── User & Session DB API ────────────────────────────────────────────────────

function hydratePublicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    defaultDestinationId: row.default_destination_id ?? null,
    role: row.role || 'user',
    avatarUpdatedAt: row.avatar_updated_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertUser({ id, username, displayName, passwordHash, defaultDestinationId = null, role = 'user' }) {
  const normUsername = String(username).trim().toLowerCase();
  const userId = String(id || normUsername).trim().toLowerCase();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO users (id, username, display_name, password_hash, default_destination_id, role, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      username               = excluded.username,
      display_name           = excluded.display_name,
      password_hash          = excluded.password_hash,
      default_destination_id = excluded.default_destination_id,
      role                   = excluded.role,
      updated_at             = excluded.updated_at
  `).run(userId, normUsername, displayName || normUsername, passwordHash, defaultDestinationId, role, now, now);
  return getUserById(userId);
}

export function getUserRowByUsername(username) {
  const norm = String(username || '').trim().toLowerCase();
  if (!norm) return null;
  return db.prepare('SELECT * FROM users WHERE lower(username) = ? LIMIT 1').get(norm) ?? null;
}

export function getUserRowById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(id) ?? null;
}

export function getUserById(id) {
  return hydratePublicUser(getUserRowById(id));
}

export function listUsers() {
  return db.prepare('SELECT * FROM users ORDER BY username ASC').all().map(hydratePublicUser);
}

export function updateUserPassword(id, passwordHash) {
  const now = new Date().toISOString();
  const result = db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, now, id);
  return Number(result.changes ?? 0) > 0;
}

export function updateUserAvatar(id, avatarBuffer, mimeType) {
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE users SET avatar_data = ?, avatar_mime = ?, avatar_updated_at = ?, updated_at = ? WHERE id = ?'
  ).run(avatarBuffer, mimeType, now, now, id);
  return getUserById(id);
}

export function clearUserAvatar(id) {
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE users SET avatar_data = NULL, avatar_mime = NULL, avatar_updated_at = NULL, updated_at = ? WHERE id = ?'
  ).run(now, id);
  return getUserById(id);
}

export function getUserAvatar(id) {
  const row = db.prepare(
    'SELECT avatar_data, avatar_mime, avatar_updated_at FROM users WHERE id = ? LIMIT 1'
  ).get(id);
  if (!row || !row.avatar_data) return null;
  return {
    data: Buffer.from(row.avatar_data),
    mimeType: row.avatar_mime || 'image/jpeg',
    updatedAt: row.avatar_updated_at ?? null,
  };
}

export function deleteUserById(id) {
  const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return Number(result.changes ?? 0) > 0;
}

export function backfillUnownedJobsByDestination(userId, destinationId) {
  if (!userId || !destinationId) return 0;
  const result = db.prepare(
    'UPDATE jobs SET owner_user_id = ? WHERE owner_user_id IS NULL AND destination_id = ?'
  ).run(userId, destinationId);
  return Number(result.changes ?? 0);
}

export function createSession({ tokenHash, userId, expiresAt }) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, last_used_at, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(tokenHash, userId, now, now, expiresAt);
}

export function getSessionWithUser(tokenHash) {
  if (!tokenHash) return null;
  const now = new Date().toISOString();
  const row = db.prepare(`
    SELECT s.token_hash, s.expires_at,
           u.id AS u_id, u.username AS u_username, u.display_name AS u_display_name,
           u.default_destination_id AS u_default_destination_id, u.role AS u_role,
           u.avatar_updated_at AS u_avatar_updated_at,
           u.created_at AS u_created_at, u.updated_at AS u_updated_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
    LIMIT 1
  `).get(tokenHash, now);
  if (!row) return null;

  db.prepare('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?').run(now, tokenHash);
  return {
    expiresAt: row.expires_at,
    user: {
      id: row.u_id,
      username: row.u_username,
      displayName: row.u_display_name,
      defaultDestinationId: row.u_default_destination_id ?? null,
      role: row.u_role || 'user',
      avatarUpdatedAt: row.u_avatar_updated_at ?? null,
      createdAt: row.u_created_at,
      updatedAt: row.u_updated_at,
    },
  };
}

// ── Discovery DB API ─────────────────────────────────────────────────────────

const discoveryStmts = {
  insertSettings: db.prepare(`
    INSERT OR IGNORE INTO user_discovery_settings (user_id, created_at, updated_at)
    VALUES (?, ?, ?)
  `),
  getSettings: db.prepare('SELECT * FROM user_discovery_settings WHERE user_id = ? LIMIT 1'),
  upsertMedia: db.prepare(`
    INSERT INTO discovery_media_cache
      (media_file_id, title, artist, album, recording_mbid, duration_ms, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(media_file_id) DO UPDATE SET
      title = excluded.title,
      artist = excluded.artist,
      album = excluded.album,
      recording_mbid = excluded.recording_mbid,
      duration_ms = excluded.duration_ms,
      fetched_at = excluded.fetched_at
  `),
  getMedia: db.prepare('SELECT * FROM discovery_media_cache WHERE media_file_id = ? LIMIT 1'),
  upsertApple: db.prepare(`
    INSERT INTO discovery_apple_cache
      (recording_mbid, apple_track_id, status, fetched_at, expires_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(recording_mbid) DO UPDATE SET
      apple_track_id = excluded.apple_track_id,
      status = excluded.status,
      fetched_at = excluded.fetched_at,
      expires_at = excluded.expires_at
  `),
  getApple: db.prepare('SELECT * FROM discovery_apple_cache WHERE recording_mbid = ? LIMIT 1'),
  getRecommendations: db.prepare('SELECT * FROM discovery_recommendations WHERE user_id = ? LIMIT 1'),
  upsertRecommendations: db.prepare(`
    INSERT INTO discovery_recommendations (user_id, payload_json, generated_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      payload_json = excluded.payload_json,
      generated_at = excluded.generated_at,
      expires_at = excluded.expires_at
  `),
  insertScrobble: db.prepare(`
    INSERT OR IGNORE INTO discovery_scrobbles
      (user_id, scrobble_key, media_file_id, submission_time, recording_mbid, listened_at, status, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `),
};

function discoveryWithTransaction(fn) {
  db.exec('BEGIN TRANSACTION;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

function ensureDiscoverySettingsRow(userId) {
  const now = new Date().toISOString();
  discoveryStmts.insertSettings.run(userId, now, now);
}

export function getDiscoverySettingsRow(userId) {
  if (!userId) return null;
  const row = discoveryStmts.getSettings.get(userId);
  if (!row) return null;
  return {
    userId: row.user_id,
    navidromeUrl: row.navidrome_url ?? null,
    navidromeUsername: row.navidrome_username ?? null,
    navidromePasswordEnc: row.navidrome_password_enc ?? null,
    listenbrainzTokenEnc: row.listenbrainz_token_enc ?? null,
    listenbrainzUsername: row.listenbrainz_username ?? null,
    syncEnabled: !!row.sync_enabled,
    cursorTime: row.cursor_time ?? null,
    lastSyncAt: row.last_sync_at ?? null,
    lastSyncStatus: row.last_sync_status ?? null,
    lastSyncError: row.last_sync_error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Store encrypted Navidrome credentials (and optional URL) and reset sync history. */
export function saveDiscoveryNavidromeCredentials(userId, { username, passwordEnc, url = null }) {
  const now = new Date().toISOString();
  return discoveryWithTransaction(() => {
    ensureDiscoverySettingsRow(userId);
    db.prepare(`
      UPDATE user_discovery_settings SET
        navidrome_url = ?,
        navidrome_username = ?,
        navidrome_password_enc = ?,
        cursor_time = NULL,
        last_sync_at = NULL,
        last_sync_status = NULL,
        last_sync_error = NULL,
        updated_at = ?
      WHERE user_id = ?
    `).run(url, username, passwordEnc, now, userId);
    db.prepare('DELETE FROM discovery_scrobbles WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM discovery_recommendations WHERE user_id = ?').run(userId);
    return getDiscoverySettingsRow(userId);
  });
}

/** Store a per-user Navidrome URL and reset sync history for the user. */
export function saveDiscoveryNavidromeUrl(userId, { url }) {
  const now = new Date().toISOString();
  return discoveryWithTransaction(() => {
    ensureDiscoverySettingsRow(userId);
    db.prepare(`
      UPDATE user_discovery_settings SET
        navidrome_url = ?,
        cursor_time = NULL,
        last_sync_at = NULL,
        last_sync_status = NULL,
        last_sync_error = NULL,
        updated_at = ?
      WHERE user_id = ?
    `).run(url, now, userId);
    db.prepare('DELETE FROM discovery_scrobbles WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM discovery_recommendations WHERE user_id = ?').run(userId);
    return getDiscoverySettingsRow(userId);
  });
}

/** Drop the shared Navidrome metadata cache (e.g. after a server URL change). */
export function clearDiscoveryMediaCache() {
  db.prepare('DELETE FROM discovery_media_cache').run();
}

/** Store encrypted ListenBrainz token and reset sync history for the user. */
export function saveDiscoveryListenBrainzToken(userId, { tokenEnc, username }) {
  const now = new Date().toISOString();
  return discoveryWithTransaction(() => {
    ensureDiscoverySettingsRow(userId);
    db.prepare(`
      UPDATE user_discovery_settings SET
        listenbrainz_token_enc = ?,
        listenbrainz_username = ?,
        cursor_time = NULL,
        last_sync_at = NULL,
        last_sync_status = NULL,
        last_sync_error = NULL,
        updated_at = ?
      WHERE user_id = ?
    `).run(tokenEnc, username ?? null, now, userId);
    db.prepare('DELETE FROM discovery_scrobbles WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM discovery_recommendations WHERE user_id = ?').run(userId);
    return getDiscoverySettingsRow(userId);
  });
}

export function setDiscoverySyncEnabled(userId, enabled) {
  const now = new Date().toISOString();
  ensureDiscoverySettingsRow(userId);
  db.prepare(`
    UPDATE user_discovery_settings SET sync_enabled = ?, updated_at = ? WHERE user_id = ?
  `).run(enabled ? 1 : 0, now, userId);
  return getDiscoverySettingsRow(userId);
}

export function updateDiscoverySyncResult(
  userId,
  { status, error = null, cursorTime, lastSyncAt = new Date().toISOString() }
) {
  ensureDiscoverySettingsRow(userId);
  const existing = getDiscoverySettingsRow(userId);
  const nextCursor = cursorTime !== undefined ? cursorTime : existing?.cursorTime ?? null;
  db.prepare(`
    UPDATE user_discovery_settings SET
      cursor_time = ?,
      last_sync_at = ?,
      last_sync_status = ?,
      last_sync_error = ?,
      updated_at = ?
    WHERE user_id = ?
  `).run(nextCursor, lastSyncAt, status, error, lastSyncAt, userId);
  return getDiscoverySettingsRow(userId);
}

/** Record synced/rejected scrobble ledger rows and advance the cursor atomically. */
export function recordDiscoverySyncBatch(
  userId,
  { scrobbles = [], cursorTime, status = 'ok', error = null, syncedAt = new Date().toISOString() }
) {
  return discoveryWithTransaction(() => {
    ensureDiscoverySettingsRow(userId);
    for (const s of scrobbles) {
      discoveryStmts.insertScrobble.run(
        userId,
        s.scrobbleKey,
        s.mediaFileId,
        s.submissionTime,
        s.recordingMbid ?? null,
        s.listenedAt ?? null,
        s.status ?? 'synced',
        syncedAt
      );
    }
    const existing = getDiscoverySettingsRow(userId);
    const nextCursor = cursorTime !== undefined ? cursorTime : existing?.cursorTime ?? null;
    db.prepare(`
      UPDATE user_discovery_settings SET
        cursor_time = ?,
        last_sync_at = ?,
        last_sync_status = ?,
        last_sync_error = ?,
        updated_at = ?
      WHERE user_id = ?
    `).run(nextCursor, syncedAt, status, error, syncedAt, userId);
    return getDiscoverySettingsRow(userId);
  });
}

export function getExistingDiscoveryScrobbleKeys(userId, scrobbleKeys) {
  const out = new Set();
  const keys = [...new Set((scrobbleKeys || []).filter((k) => typeof k === 'string' && k))];
  for (let i = 0; i < keys.length; i += 400) {
    const batch = keys.slice(i, i + 400);
    const placeholders = batch.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT scrobble_key FROM discovery_scrobbles
       WHERE user_id = ? AND scrobble_key IN (${placeholders})`
    ).all(userId, ...batch);
    for (const row of rows) out.add(row.scrobble_key);
  }
  return out;
}

export function hasDiscoveryScrobble(userId, scrobbleKey) {
  if (!userId || !scrobbleKey) return false;
  const row = db.prepare(
    'SELECT 1 AS found FROM discovery_scrobbles WHERE user_id = ? AND scrobble_key = ? LIMIT 1'
  ).get(userId, scrobbleKey);
  return !!row;
}

export function getDiscoveryScrobbleStats(userId) {
  if (!userId) {
    return { total: 0, synced: 0, rejected: 0, skipped: 0, lastSubmissionTime: null, lastSyncedAt: null };
  }
  const row = db.prepare(`
    SELECT
      COUNT(*) AS total,
      COUNT(CASE WHEN status = 'synced' THEN 1 END) AS synced,
      COUNT(CASE WHEN status = 'rejected' THEN 1 END) AS rejected,
      COUNT(CASE WHEN status = 'skipped' THEN 1 END) AS skipped,
      MAX(CASE WHEN status = 'synced' THEN submission_time END) AS last_synced_submission_time,
      MAX(synced_at) AS last_synced_at
    FROM discovery_scrobbles WHERE user_id = ?
  `).get(userId);
  return {
    total: Number(row?.total ?? 0),
    synced: Number(row?.synced ?? 0),
    rejected: Number(row?.rejected ?? 0),
    skipped: Number(row?.skipped ?? 0),
    lastSubmissionTime: row?.last_synced_submission_time ?? null,
    lastSyncedAt: row?.last_synced_at ?? null,
  };
}

export function getDiscoveryMediaCache(mediaFileId) {
  if (!mediaFileId) return null;
  return hydrateDiscoveryMediaRow(discoveryStmts.getMedia.get(mediaFileId));
}

export function listDiscoveryMediaCacheWithMbid() {
  const rows = db.prepare(
    'SELECT * FROM discovery_media_cache WHERE recording_mbid IS NOT NULL ORDER BY fetched_at DESC'
  ).all();
  return rows.map(hydrateDiscoveryMediaRow).filter((row) => row && row.recordingMbid);
}

/** Distinct tracks already played/synced by this user from their Navidrome library. */
export function listUserSyncedMediaTracks(userId) {
  if (!userId) return [];
  const rows = db.prepare(`
    SELECT DISTINCT m.artist, m.title, m.recording_mbid
    FROM discovery_scrobbles s
    JOIN discovery_media_cache m ON m.media_file_id = s.media_file_id
    WHERE s.user_id = ?
  `).all(userId);
  return rows.map((row) => ({
    artist: row.artist,
    title: row.title,
    recordingMbid: row.recording_mbid ?? null
  }));
}

export function getDiscoveryMediaCacheMany(mediaFileIds) {
  const ids = [...new Set((mediaFileIds || []).filter((id) => typeof id === 'string' && id))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 400) {
    const batch = ids.slice(i, i + 400);
    const placeholders = batch.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT * FROM discovery_media_cache WHERE media_file_id IN (${placeholders})`
    ).all(...batch);
    for (const row of rows) {
      const hydrated = hydrateDiscoveryMediaRow(row);
      if (hydrated) out.set(hydrated.mediaFileId, hydrated);
    }
  }
  return out;
}

export function upsertDiscoveryMediaCache({
  mediaFileId,
  title,
  artist,
  album = null,
  recordingMbid = null,
  durationMs = null,
  fetchedAt = new Date().toISOString(),
}) {
  discoveryStmts.upsertMedia.run(
    mediaFileId,
    title || 'Unknown Title',
    artist || 'Unknown Artist',
    album,
    recordingMbid,
    durationMs,
    fetchedAt
  );
  return getDiscoveryMediaCache(mediaFileId);
}

export function getDiscoveryAppleCache(recordingMbid) {
  if (!recordingMbid) return null;
  return hydrateDiscoveryAppleRow(discoveryStmts.getApple.get(recordingMbid));
}

export function upsertDiscoveryAppleCache({
  recordingMbid,
  appleTrackId = null,
  status,
  fetchedAt = new Date().toISOString(),
  expiresAt,
}) {
  discoveryStmts.upsertApple.run(recordingMbid, appleTrackId, status, fetchedAt, expiresAt);
  return getDiscoveryAppleCache(recordingMbid);
}

export function getDiscoveryRecommendations(userId) {
  if (!userId) return null;
  const row = discoveryStmts.getRecommendations.get(userId);
  if (!row) return null;
  return {
    userId: row.user_id,
    payloadJson: row.payload_json,
    generatedAt: row.generated_at,
    expiresAt: row.expires_at,
  };
}

export function saveDiscoveryRecommendations(userId, { payloadJson, generatedAt, expiresAt }) {
  discoveryStmts.upsertRecommendations.run(userId, payloadJson, generatedAt, expiresAt);
  return getDiscoveryRecommendations(userId);
}

export function deleteDiscoveryRecommendations(userId) {
  const result = db.prepare('DELETE FROM discovery_recommendations WHERE user_id = ?').run(userId);
  return Number(result.changes ?? 0) > 0;
}

export function dismissDiscoveryRecommendation(userId, { recordingMbid, appleTrackId = null }) {
  if (!userId || !recordingMbid) return false;
  const normalizedMbid = String(recordingMbid).trim().toLowerCase();
  if (!normalizedMbid) return false;
  const normalizedApple = appleTrackId != null && String(appleTrackId).trim()
    ? String(appleTrackId).trim()
    : null;
  db.prepare(`
    INSERT INTO discovery_dismissed (user_id, recording_mbid, apple_track_id, dismissed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, recording_mbid) DO UPDATE SET
      apple_track_id = COALESCE(excluded.apple_track_id, discovery_dismissed.apple_track_id),
      dismissed_at = excluded.dismissed_at
  `).run(userId, normalizedMbid, normalizedApple, new Date().toISOString());
  return true;
}

export function listDiscoveryDismissed(userId) {
  if (!userId) return [];
  return db.prepare(`
    SELECT recording_mbid, apple_track_id, dismissed_at
    FROM discovery_dismissed
    WHERE user_id = ?
    ORDER BY dismissed_at DESC
  `).all(userId).map((row) => ({
    recordingMbid: row.recording_mbid,
    appleTrackId: row.apple_track_id ?? null,
    dismissedAt: row.dismissed_at
  }));
}

export function clearDiscoveryDismissed(userId) {
  if (!userId) return 0;
  const result = db.prepare('DELETE FROM discovery_dismissed WHERE user_id = ?').run(userId);
  return Number(result.changes ?? 0);
}

export function getDiscoveryReleases(userId) {
  if (!userId) return null;
  const row = db.prepare('SELECT * FROM discovery_releases WHERE user_id = ?').get(userId);
  if (!row) return null;
  return {
    userId: row.user_id,
    payloadJson: row.payload_json,
    generatedAt: row.generated_at,
    expiresAt: row.expires_at,
  };
}

export function saveDiscoveryReleases(userId, { payloadJson, generatedAt, expiresAt }) {
  db.prepare(`
    INSERT INTO discovery_releases (user_id, payload_json, generated_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      payload_json = excluded.payload_json,
      generated_at = excluded.generated_at,
      expires_at = excluded.expires_at
  `).run(userId, payloadJson, generatedAt, expiresAt);
  return getDiscoveryReleases(userId);
}

export function deleteDiscoveryReleases(userId) {
  if (!userId) return false;
  const result = db.prepare('DELETE FROM discovery_releases WHERE user_id = ?').run(userId);
  return Number(result.changes ?? 0) > 0;
}

const DAY_MS = 86_400_000;

/** Local calendar day key (YYYY-MM-DD) for a Date. */
function localDayKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Whole-day number for a YYYY-MM-DD key, independent of timezone. */
function dayKeyToNumber(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** Current and longest consecutive-day listening streaks from sorted (asc) day keys. */
export function computeListeningStreak(dayKeys, today = new Date()) {
  const unique = [...new Set((dayKeys || []).filter(Boolean))].sort();
  if (unique.length === 0) return { currentStreak: 0, longestStreak: 0, activeDays: 0 };

  let longestStreak = 1;
  let run = 1;
  for (let i = 1; i < unique.length; i += 1) {
    if (dayKeyToNumber(unique[i]) - dayKeyToNumber(unique[i - 1]) === 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
  }

  const todayNum = dayKeyToNumber(localDayKey(today));
  const lastNum = dayKeyToNumber(unique[unique.length - 1]);
  let currentStreak = 0;
  // A streak stays alive if the last active day is today or yesterday.
  if (lastNum === todayNum || lastNum === todayNum - 1) {
    currentStreak = 1;
    for (let i = unique.length - 1; i > 0; i -= 1) {
      if (dayKeyToNumber(unique[i]) - dayKeyToNumber(unique[i - 1]) === 1) {
        currentStreak += 1;
      } else {
        break;
      }
    }
  }

  return { currentStreak, longestStreak, activeDays: unique.length };
}

/** Aggregated listening statistics from the user's synced Navidrome scrobbles. */
export function getDiscoveryListeningStats(userId, { sinceSeconds = 0, limit = 10, days = 14 } = {}) {
  if (!userId) {
    return {
      totalListens: 0,
      uniqueTracks: 0,
      uniqueArtists: 0,
      totalDurationMs: 0,
      topArtists: [],
      topTracks: [],
      dailyActivity: [],
      currentStreak: 0,
      longestStreak: 0,
      activeDays: 0
    };
  }
  const since = Number.isFinite(Number(sinceSeconds)) ? Math.max(0, Math.floor(Number(sinceSeconds))) : 0;

  const summary = db.prepare(`
    SELECT
      COUNT(*) AS total_listens,
      COUNT(DISTINCT s.media_file_id) AS unique_tracks,
      COUNT(DISTINCT LOWER(TRIM(m.artist))) AS unique_artists,
      COALESCE(SUM(COALESCE(m.duration_ms, 0)), 0) AS total_duration_ms
    FROM discovery_scrobbles s
    JOIN discovery_media_cache m ON m.media_file_id = s.media_file_id
    WHERE s.user_id = ? AND s.submission_time >= ?
  `).get(userId, since);

  const topArtists = db.prepare(`
    SELECT
      m.artist AS artist,
      COUNT(*) AS play_count,
      COALESCE(SUM(COALESCE(m.duration_ms, 0)), 0) AS total_duration_ms,
      MAX(s.submission_time) AS last_played_at
    FROM discovery_scrobbles s
    JOIN discovery_media_cache m ON m.media_file_id = s.media_file_id
    WHERE s.user_id = ? AND s.submission_time >= ? AND TRIM(m.artist) != ''
    GROUP BY LOWER(TRIM(m.artist))
    ORDER BY play_count DESC, last_played_at DESC
    LIMIT ?
  `).all(userId, since, limit).map((row) => ({
    artist: row.artist,
    playCount: Number(row.play_count ?? 0),
    totalDurationMs: Number(row.total_duration_ms ?? 0),
    lastPlayedAt: row.last_played_at ? new Date(Number(row.last_played_at) * 1000).toISOString() : null
  }));

  const topTracks = db.prepare(`
    SELECT
      m.title AS title,
      m.artist AS artist,
      m.album AS album,
      COUNT(*) AS play_count,
      COALESCE(SUM(COALESCE(m.duration_ms, 0)), 0) AS total_duration_ms
    FROM discovery_scrobbles s
    JOIN discovery_media_cache m ON m.media_file_id = s.media_file_id
    WHERE s.user_id = ? AND s.submission_time >= ? AND TRIM(m.title) != ''
    GROUP BY LOWER(TRIM(m.artist)), LOWER(TRIM(m.title))
    ORDER BY play_count DESC, MAX(s.submission_time) DESC
    LIMIT ?
  `).all(userId, since, limit).map((row) => ({
    title: row.title,
    artist: row.artist,
    album: row.album ?? null,
    playCount: Number(row.play_count ?? 0),
    totalDurationMs: Number(row.total_duration_ms ?? 0)
  }));

  const activityDays = Math.max(1, Math.min(90, Number(days) || 14));
  const nowSec = Math.floor(Date.now() / 1000);
  const activitySince = Math.max(since, nowSec - activityDays * 86400);
  const dailyRows = db.prepare(`
    SELECT
      strftime('%Y-%m-%d', s.submission_time, 'unixepoch') AS day,
      COUNT(*) AS play_count
    FROM discovery_scrobbles s
    WHERE s.user_id = ? AND s.submission_time >= ?
    GROUP BY day
    ORDER BY day ASC
  `).all(userId, activitySince);

  const dailyByKey = new Map(dailyRows.map((row) => [row.day, Number(row.play_count ?? 0)]));
  const dailyActivity = [];
  for (let i = activityDays - 1; i >= 0; i -= 1) {
    const d = new Date((nowSec - i * 86400) * 1000);
    const key = d.toISOString().slice(0, 10);
    dailyActivity.push({ date: key, count: dailyByKey.get(key) ?? 0 });
  }

  // Listening streak is all-time (independent of the selected range): group
  // scrobbles into local calendar days and count consecutive-day runs.
  const dayRows = db.prepare(`
    SELECT DISTINCT strftime('%Y-%m-%d', submission_time, 'unixepoch', 'localtime') AS day
    FROM discovery_scrobbles
    WHERE user_id = ?
    ORDER BY day ASC
  `).all(userId);
  const streak = computeListeningStreak(dayRows.map((row) => row.day));

  return {
    totalListens: Number(summary?.total_listens ?? 0),
    uniqueTracks: Number(summary?.unique_tracks ?? 0),
    uniqueArtists: Number(summary?.unique_artists ?? 0),
    totalDurationMs: Number(summary?.total_duration_ms ?? 0),
    topArtists,
    topTracks,
    dailyActivity,
    currentStreak: streak.currentStreak,
    longestStreak: streak.longestStreak,
    activeDays: streak.activeDays
  };
}

/** Distinct top/recent artists for New Release Radar. */
export function listUserDiscoveryArtists(userId, { limit = 25 } = {}) {
  if (!userId) return [];
  return db.prepare(`
    SELECT
      m.artist AS artist,
      COUNT(*) AS play_count,
      MAX(s.submission_time) AS last_played_at
    FROM discovery_scrobbles s
    JOIN discovery_media_cache m ON m.media_file_id = s.media_file_id
    WHERE s.user_id = ? AND TRIM(m.artist) != ''
    GROUP BY LOWER(TRIM(m.artist))
    ORDER BY play_count DESC, last_played_at DESC
    LIMIT ?
  `).all(userId, limit).map((row) => ({
    artist: row.artist,
    playCount: Number(row.play_count ?? 0),
    lastPlayedAt: Number(row.last_played_at ?? 0)
  }));
}

/** Remove all discovery credentials and user-scoped data (disconnect). */
export function deleteDiscoverySettings(userId) {
  if (!userId) return false;
  return discoveryWithTransaction(() => {
    db.prepare('DELETE FROM discovery_scrobbles WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM discovery_recommendations WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM discovery_dismissed WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM discovery_releases WHERE user_id = ?').run(userId);
    const result = db.prepare('DELETE FROM user_discovery_settings WHERE user_id = ?').run(userId);
    return Number(result.changes ?? 0) > 0;
  });
}

export function listUsersWithDiscoverySyncEnabled() {
  return db.prepare(`
    SELECT user_id FROM user_discovery_settings
    WHERE sync_enabled = 1
      AND navidrome_username IS NOT NULL
      AND navidrome_password_enc IS NOT NULL
      AND listenbrainz_token_enc IS NOT NULL
    ORDER BY user_id ASC
  `).all().map((row) => row.user_id);
}

export function deleteSession(tokenHash) {
  if (!tokenHash) return 0;
  const result = db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  return Number(result.changes ?? 0);
}

export function deleteOtherSessionsForUser(userId, keepTokenHash) {
  const result = db.prepare(
    'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?'
  ).run(userId, keepTokenHash || '');
  return Number(result.changes ?? 0);
}

// ── Hydration helpers ────────────────────────────────────────────────────────

/** Convert snake_case DB row → camelCase API shape (full detail). */
function hydrateJob(row) {
  const tracks = stmts.getTracksForJob.all(row.id);
  const failedTracks = stmts.getFailedTracksForJob.all(row.id);
  return {
    id:           row.id,
    type:         row.type,
    url:          row.url,
    name:         row.name,
    artistName:   row.artist_name ?? null,
    artworkUrl:   row.artwork_url ?? null,
    state:        row.state,
    stage:        row.stage,
    progressHint: row.progress_hint,
    progressPercent:   row.progress_percent ?? null,
    progressCompleted: row.progress_completed ?? 0,
    progressTotal:     row.progress_total ?? null,
    etaSeconds:        row.eta_seconds ?? null,
    speedText:         row.speed_text ?? null,
    exitCode:     row.exit_code,
    stdoutTail:   row.stdout_tail,
    stderrTail:   row.stderr_tail,
    destinationId:   row.destination_id,
    destinationPath: row.destination_path,
    ownerUserId:     row.owner_user_id ?? null,
    createdAt:    row.created_at,
    updatedAt:    row.updated_at,
    startedAt:    row.started_at,
    finishedAt:   row.finished_at,
    addedTracks:  tracks,
    failedTracks,
    navidrome: {
      verified:  !!row.navidrome_verified,
      checkedAt: row.navidrome_checked_at,
      matches:   row.navidrome_matches,
    },
  };
}

/** Convert snake_case DB row → camelCase API shape (list summary). */
function hydrateJobSummary(row) {
  const tracks = stmts.getTracksForJob.all(row.id);
  const failedTracks = stmts.getFailedTracksForJob.all(row.id);
  return {
    id:               row.id,
    type:             row.type,
    url:              row.url,
    name:             row.name,
    artistName:       row.artist_name ?? null,
    artworkUrl:       row.artwork_url ?? null,
    state:            row.state,
    stage:            row.stage,
    progressHint:     row.progress_hint,
    progressPercent:   row.progress_percent ?? null,
    progressCompleted: row.progress_completed ?? 0,
    progressTotal:     row.progress_total ?? null,
    etaSeconds:        row.eta_seconds ?? null,
    speedText:         row.speed_text ?? null,
    exitCode:         row.exit_code,
    stdoutTail:       row.stdout_tail,
    stderrTail:       row.stderr_tail,
    destinationId:    row.destination_id,
    destinationPath:  row.destination_path,
    ownerUserId:      row.owner_user_id ?? null,
    createdAt:        row.created_at,
    updatedAt:        row.updated_at,
    startedAt:        row.started_at,
    finishedAt:       row.finished_at,
    addedTracksCount: row.added_tracks_count ?? tracks.length,
    addedTracks:      tracks,
    failedTracksCount: failedTracks.length,
    failedTracks,
    navidrome: {
      verified:  !!row.navidrome_verified,
      checkedAt: row.navidrome_checked_at,
      matches:   row.navidrome_matches,
    },
  };
}

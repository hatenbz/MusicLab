/**
 * Discovery sync engine.
 *
 * Copies a MusicLab user's Navidrome listening history to their ListenBrainz
 * account as `import` listens. Design constraints:
 *   - Per-user, serialized (one sync at a time per user).
 *   - Only runs when the user explicitly enabled sync and stored both sets of
 *     credentials.
 *   - First run backfills `backfillDays` (default 90) capped at `backfillMax`
 *     (default 5000); later runs resume from `cursor_time - 24h`.
 *   - Scrobbles are deduped per user via a persistent ledger so the 24h
 *     overlap window never double-submits a listen.
 *   - Never logs or returns credentials or tokens; persisted errors are
 *     redacted and truncated.
 */

import { config } from '../config.js';
import {
  getDiscoverySettingsRow,
  getExistingDiscoveryScrobbleKeys,
  getDiscoveryMediaCacheMany,
  upsertDiscoveryMediaCache,
  recordDiscoverySyncBatch,
  updateDiscoverySyncResult,
  listUsersWithDiscoverySyncEnabled
} from '../db.js';
import { redact } from '../logs.js';
import { decryptSecret } from './secrets.js';
import { fetchScrobblePage, fetchSongMetadata } from './navidromeNative.js';
import { submitListens } from './listenbrainz.js';
import { isUuid } from './util.js';

export const LISTEN_MINIMUM_TS = 1033410600; // 2002-10-01, ListenBrainz's floor.
const ALLOWED_FUTURE_SKEW_SECONDS = 3600;
const PAGE_SIZE = 500;
const LOOKBACK_SECONDS = 24 * 60 * 60;
const METADATA_CONCURRENCY = 4;
const MAX_DURATION_MS = 24 * 24 * 60 * 60 * 1000;
const MAX_TEXT_LENGTH = 500;

export class DiscoverySyncError extends Error {
  constructor(code, message, { status = 400 } = {}) {
    super(message);
    this.name = 'DiscoverySyncError';
    this.code = code;
    this.status = status;
  }
}

// ── Per-user serialization ───────────────────────────────────────────────────

const userChains = new Map();

function withUserLock(userId, fn) {
  const prev = userChains.get(userId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tracked = run.finally(() => {
    if (userChains.get(userId) === tracked) userChains.delete(userId);
  });
  userChains.set(userId, tracked);
  return tracked;
}

// ── Listen building ──────────────────────────────────────────────────────────

function clipText(value) {
  const text = String(value ?? '').replace(/\u0000/g, '').trim();
  return text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
}

/** Build a ListenBrainz import listen from Navidrome metadata. */
export function buildDiscoveryListen({ submissionTime, metadata }) {
  const listenedAt = Math.floor(Number(submissionTime));
  const artistName = clipText(metadata?.artist);
  const trackName = clipText(metadata?.title);
  if (!Number.isFinite(listenedAt) || listenedAt < LISTEN_MINIMUM_TS) return null;
  if (!artistName || !trackName) return null;

  const additionalInfo = { submission_client: 'MusicLab' };
  if (isUuid(metadata?.recordingMbid)) {
    additionalInfo.recording_mbid = String(metadata.recordingMbid).trim();
  }
  const rawDuration = Number(metadata?.durationMs);
  if (Number.isFinite(rawDuration) && rawDuration > 0) {
    const durationMs = Math.min(Math.round(rawDuration), MAX_DURATION_MS);
    if (durationMs > 0) additionalInfo.duration_ms = durationMs;
  }

  const trackMetadata = {
    artist_name: artistName,
    track_name: trackName,
    additional_info: additionalInfo
  };
  const releaseName = clipText(metadata?.album);
  if (releaseName) trackMetadata.release_name = releaseName;

  return { listened_at: listenedAt, track_metadata: trackMetadata };
}

export function makeScrobbleKey(row) {
  return `${row.mediaFileId}:${Math.floor(Number(row.submissionTime))}`;
}

function sanitizeSyncError(err) {
  const raw =
    err && typeof err.message === 'string' && err.message.trim()
      ? err.message
      : 'Discovery sync failed.';
  const clean = redact(raw).replace(/\s+/g, ' ').trim().slice(0, 300);
  return clean || 'Discovery sync failed.';
}

// ── Metadata resolution ──────────────────────────────────────────────────────

async function resolveMissingMetadata(ids, creds, fetchImpl) {
  const queue = [...ids];
  const out = new Map();
  let firstError = null;

  const worker = async () => {
    while (!firstError) {
      const mediaFileId = queue.shift();
      if (mediaFileId === undefined) return;
      try {
        const song = await fetchSongMetadata({
          username: creds.username,
          password: creds.password,
          baseUrl: creds.baseUrl,
          mediaFileId,
          fetchImpl
        });
        if (!song) {
          out.set(mediaFileId, null);
          continue;
        }
        if (!clipText(song.title) || !clipText(song.artist)) {
          out.set(mediaFileId, null);
          continue;
        }
        const saved = upsertDiscoveryMediaCache({
          mediaFileId,
          title: clipText(song.title),
          artist: clipText(song.artist),
          album: clipText(song.album) || null,
          recordingMbid: isUuid(song.recordingMbid) ? song.recordingMbid.trim() : null,
          durationMs: Number.isFinite(song.durationMs) && song.durationMs > 0 ? song.durationMs : null
        });
        out.set(mediaFileId, saved);
      } catch (err) {
        if (!firstError) firstError = err;
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(METADATA_CONCURRENCY, queue.length) },
    () => worker()
  );
  await Promise.all(workers);
  if (firstError) throw firstError;
  return out;
}

// ── Page processing ──────────────────────────────────────────────────────────

function skippedLedgerRow(row, listenedAt = null) {
  return {
    scrobbleKey: row.scrobbleKey,
    mediaFileId: row.mediaFileId,
    submissionTime: row.submissionTime,
    recordingMbid: null,
    listenedAt,
    status: 'skipped'
  };
}

async function processScrobblePage({ userId, creds, token, rows, nowSec, fetchImpl }) {
  const keys = rows.map((row) => makeScrobbleKey(row));
  const existing = getExistingDiscoveryScrobbleKeys(userId, keys);
  const seen = new Set();
  const freshRows = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const key = keys[i];
    if (existing.has(key) || seen.has(key)) continue;
    seen.add(key);
    freshRows.push({ ...row, scrobbleKey: key });
  }

  const ledger = [];
  let synced = 0;
  let rejected = 0;
  let skipped = 0;
  let newScrobbles = 0;
  let newSynced = 0;

  if (freshRows.length > 0) {
    const valid = [];
    for (const row of freshRows) {
      const ts = Number(row.submissionTime);
      if (
        !Number.isFinite(ts) ||
        ts < LISTEN_MINIMUM_TS ||
        ts > nowSec + ALLOWED_FUTURE_SKEW_SECONDS
      ) {
        ledger.push(skippedLedgerRow(row, Number.isFinite(ts) ? Math.floor(ts) : null));
        skipped += 1;
        continue;
      }
      valid.push(row);
    }
    newScrobbles = freshRows.length;

    if (valid.length > 0) {
      const cached = getDiscoveryMediaCacheMany(valid.map((row) => row.mediaFileId));
      const missingIds = [
        ...new Set(valid.map((row) => row.mediaFileId).filter((id) => !cached.has(id)))
      ];
      const fetched = missingIds.length
        ? await resolveMissingMetadata(missingIds, creds, fetchImpl)
        : new Map();

      const listenToRow = new Map();
      const listens = [];
      for (const row of valid) {
        const metadata = cached.get(row.mediaFileId) ?? fetched.get(row.mediaFileId) ?? null;
        const listen = metadata
          ? buildDiscoveryListen({ submissionTime: row.submissionTime, metadata })
          : null;
        if (!listen) {
          ledger.push(skippedLedgerRow(row, Math.floor(Number(row.submissionTime))));
          skipped += 1;
          continue;
        }
        listenToRow.set(listen, row);
        listens.push(listen);
      }

      if (listens.length > 0) {
        const result = await submitListens(token, listens, { fetchImpl });
        for (const listen of result.accepted) {
          const row = listenToRow.get(listen);
          if (!row) continue;
          ledger.push({
            scrobbleKey: row.scrobbleKey,
            mediaFileId: row.mediaFileId,
            submissionTime: row.submissionTime,
            recordingMbid:
              listen.track_metadata?.additional_info?.recording_mbid ?? null,
            listenedAt: listen.listened_at,
            status: 'synced'
          });
          synced += 1;
          newSynced += 1;
        }
        for (const entry of result.rejected) {
          const row = listenToRow.get(entry.listen);
          if (!row) continue;
          ledger.push({
            scrobbleKey: row.scrobbleKey,
            mediaFileId: row.mediaFileId,
            submissionTime: row.submissionTime,
            recordingMbid: null,
            listenedAt: Number.isFinite(entry.listen?.listened_at)
              ? entry.listen.listened_at
              : Math.floor(Number(row.submissionTime)),
            status: 'rejected'
          });
          rejected += 1;
        }
        // Defensive: every listen should be accounted for by accepted/rejected.
        const accounted = new Set([
          ...result.accepted,
          ...result.rejected.map((entry) => entry.listen)
        ]);
        for (const listen of listens) {
          if (accounted.has(listen)) continue;
          const row = listenToRow.get(listen);
          if (!row) continue;
          ledger.push(skippedLedgerRow(row, listen.listened_at));
          skipped += 1;
        }
      }
    }
  }

  return { ledger, synced, rejected, skipped, newScrobbles, newSynced };
}

// ── Sync run ─────────────────────────────────────────────────────────────────

async function runSync(userId, trigger, { fetchImpl = fetch } = {}) {
  const row = getDiscoverySettingsRow(userId);
  const hasNav = !!(row?.navidromeUsername && row?.navidromePasswordEnc);
  const hasLb = !!(row?.listenbrainzTokenEnc && row?.listenbrainzUsername);
  if (!row || !hasNav || !hasLb) {
    throw new DiscoverySyncError(
      'DISCOVERY_NOT_CONFIGURED',
      'Add Navidrome and ListenBrainz credentials before syncing.',
      { status: 400 }
    );
  }
  if (!row.syncEnabled) {
    throw new DiscoverySyncError(
      'DISCOVERY_NOT_ENABLED',
      'Discovery sync is turned off for this account.',
      { status: 409 }
    );
  }

  let navPassword;
  let lbToken;
  try {
    navPassword = decryptSecret(row.navidromePasswordEnc);
    lbToken = decryptSecret(row.listenbrainzTokenEnc);
  } catch {
    throw new DiscoverySyncError(
      'DISCOVERY_NOT_CONFIGURED',
      'Stored discovery credentials could not be decrypted. Re-enter them in settings.',
      { status: 400 }
    );
  }

  const snapshot = {
    navidromeUrl: row.navidromeUrl ?? null,
    navidromeUsername: row.navidromeUsername,
    navidromePasswordEnc: row.navidromePasswordEnc,
    listenbrainzTokenEnc: row.listenbrainzTokenEnc
  };
  const isSettingsStillCurrent = () => {
    const current = getDiscoverySettingsRow(userId);
    if (!current || !current.syncEnabled) return false;
    return (
      (current.navidromeUrl ?? null) === snapshot.navidromeUrl &&
      current.navidromeUsername === snapshot.navidromeUsername &&
      current.navidromePasswordEnc === snapshot.navidromePasswordEnc &&
      current.listenbrainzTokenEnc === snapshot.listenbrainzTokenEnc
    );
  };

  const creds = {
    username: row.navidromeUsername,
    password: navPassword,
    baseUrl: row.navidromeUrl || config.discovery.navidromeUrl
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const to = nowSec;
  const initialCursor =
    row.cursorTime != null && Number.isFinite(Number(row.cursorTime))
      ? Number(row.cursorTime)
      : null;
  let from;
  if (initialCursor == null) {
    from = nowSec - config.discovery.backfillDays * 86_400;
    from = Math.max(from, LISTEN_MINIMUM_TS);
  } else {
    from = Math.max(0, initialCursor - LOOKBACK_SECONDS);
    if (from > to) from = to;
  }

  const isFirstRun = initialCursor == null;
  const backfillMax = config.discovery.backfillMax;
  let cursor = initialCursor;
  let start = 0;
  let fetched = 0;
  let newScrobbles = 0;
  let synced = 0;
  let rejected = 0;
  let skipped = 0;

  try {
    for (;;) {
      // First run caps raw backfill rows; later runs cap newly-discovered
      // scrobbles so the 24h overlap window can't stall pagination.
      if (isFirstRun && fetched >= backfillMax) break;
      if (!isFirstRun && newScrobbles >= backfillMax) break;

      const requestedLimit = isFirstRun
        ? Math.min(PAGE_SIZE, backfillMax - fetched)
        : PAGE_SIZE;
      const pageEnd = start + requestedLimit;
      const page = await fetchScrobblePage({
        username: creds.username,
        password: creds.password,
        baseUrl: creds.baseUrl,
        from,
        to,
        start,
        end: pageEnd,
        includeTotal: true,
        fetchImpl
      });
      const fetchedRows = page.scrobbles;
      if (fetchedRows.length === 0) break;
      const rows = fetchedRows.slice(0, requestedLimit);
      fetched += rows.length;

      const pageResult = await processScrobblePage({
        userId,
        creds,
        token: lbToken,
        rows,
        nowSec,
        fetchImpl
      });

      let pageMaxTime = cursor;
      for (const rowTime of rows) {
        const ts = Math.floor(Number(rowTime.submissionTime));
        if (!Number.isFinite(ts)) continue;
        if (pageMaxTime == null || ts > pageMaxTime) pageMaxTime = ts;
      }
      cursor = pageMaxTime;

      if (!isSettingsStillCurrent()) {
        throw new DiscoverySyncError(
          'DISCOVERY_NOT_ENABLED',
          'Discovery settings changed or were disconnected during sync.',
          { status: 409 }
        );
      }

      recordDiscoverySyncBatch(userId, {
        scrobbles: pageResult.ledger,
        cursorTime: cursor,
        status: 'ok',
        error: null
      });

      newScrobbles += pageResult.newScrobbles;
      synced += pageResult.newSynced;
      rejected += pageResult.rejected;
      skipped += pageResult.skipped;

      if (rows.length < fetchedRows.length) break; // Hit the first-run cap.
      if (fetchedRows.length < requestedLimit) break; // End of data.
      if (page.total != null && start + fetchedRows.length >= page.total) break;
      start += fetchedRows.length;
    }

    if (!isSettingsStillCurrent()) {
      throw new DiscoverySyncError(
        'DISCOVERY_NOT_ENABLED',
        'Discovery settings changed or were disconnected during sync.',
        { status: 409 }
      );
    }

    // First run with no history: park the cursor at "now" so the next run
    // only looks back 24h from here.
    if (cursor == null) cursor = to;

    const status = rejected > 0 || skipped > 0 ? 'partial' : 'ok';
    updateDiscoverySyncResult(userId, { status, error: null, cursorTime: cursor });

    return {
      status,
      trigger,
      fetched,
      newScrobbles,
      synced,
      rejected,
      skipped,
      cursorTime: cursor
    };
  } catch (err) {
    if (isSettingsStillCurrent()) {
      updateDiscoverySyncResult(userId, {
        status: 'error',
        error: sanitizeSyncError(err)
      });
    }
    throw err;
  }
}

/**
 * Run a serialized sync for a user. Throws DiscoverySyncError for
 * configuration/state errors, or upstream Navidrome/ListenBrainz errors.
 */
export async function syncUserDiscovery(userId, { trigger = 'manual', fetchImpl = fetch } = {}) {
  if (!userId) {
    throw new DiscoverySyncError('DISCOVERY_NOT_CONFIGURED', 'A user is required.', { status: 400 });
  }
  return withUserLock(userId, () => runSync(userId, trigger, { fetchImpl }));
}

// ── Scheduler ────────────────────────────────────────────────────────────────

let schedulerTimer = null;
let startupTimer = null;

/**
 * Trigger a non-blocking sync for one user if the background scheduler is
 * active (i.e. running in the standalone server, not unit tests).
 */
export function triggerDiscoverySyncInBackground(userId) {
  if (!schedulerTimer || !userId) return;
  syncUserDiscovery(userId, { trigger: 'scheduled' }).catch((err) => {
    if (err?.code !== 'DISCOVERY_NOT_ENABLED') {
      console.warn(
        `[discovery] background sync failed for user ${userId}: ${sanitizeSyncError(err)}`
      );
    }
  });
}

/** Run one scheduler pass across all users with discovery sync enabled. */
export async function runScheduledDiscoverySync({ fetchImpl = fetch } = {}) {
  const userIds = listUsersWithDiscoverySyncEnabled();
  let ok = 0;
  let failed = 0;
  for (const userId of userIds) {
    try {
      await syncUserDiscovery(userId, { trigger: 'scheduled', fetchImpl });
      ok += 1;
    } catch (err) {
      failed += 1;
      // Configuration errors (e.g. disabled mid-flight) are expected; only log
      // other failures with a redacted message (never credentials/tokens).
      if (err?.code !== 'DISCOVERY_NOT_ENABLED') {
        console.warn(
          `[discovery] scheduled sync failed for user ${userId}: ${sanitizeSyncError(err)}`
        );
      }
    }
  }
  return { users: userIds.length, ok, failed };
}

/** Start the periodic discovery sync loop (call from the standalone server only). */
export function startDiscoverySyncScheduler() {
  if (schedulerTimer) return schedulerTimer;
  const intervalMs = config.discovery.syncIntervalMs;
  schedulerTimer = setInterval(() => {
    runScheduledDiscoverySync().catch((err) => {
      console.warn(`[discovery] scheduler tick failed: ${sanitizeSyncError(err)}`);
    });
  }, intervalMs);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();

  // Kick off an initial sync shortly after startup for any enabled user that
  // hasn't synced yet so they don't sit on "Waiting for first sync" for 15m.
  startupTimer = setTimeout(() => {
    startupTimer = null;
    for (const userId of listUsersWithDiscoverySyncEnabled()) {
      const row = getDiscoverySettingsRow(userId);
      if (row && !row.lastSyncAt) {
        triggerDiscoverySyncInBackground(userId);
      }
    }
  }, 5000);
  if (typeof startupTimer.unref === 'function') startupTimer.unref();

  return schedulerTimer;
}

export function stopDiscoverySyncScheduler() {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (!schedulerTimer) return;
  clearInterval(schedulerTimer);
  schedulerTimer = null;
}

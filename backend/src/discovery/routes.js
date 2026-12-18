/**
 * Discovery routes (/discovery).
 *
 * All routes require a real MusicLab user session and scope data by
 * req.auth.userId. Credentials and tokens are encrypted at rest and never
 * returned to clients.
 */

import { Router } from 'express';
import { config } from '../config.js';
import { redact } from '../logs.js';
import {
  getDiscoverySettingsRow,
  saveDiscoveryNavidromeCredentials,
  saveDiscoveryNavidromeUrl,
  clearDiscoveryMediaCache,
  saveDiscoveryListenBrainzToken,
  setDiscoverySyncEnabled,
  getDiscoveryScrobbleStats,
  getDiscoveryListeningStats,
  clearDiscoveryDismissed,
  deleteDiscoverySettings
} from '../db.js';
import { encryptSecret, decryptSecret } from './secrets.js';
import { normalizeNavidromeUrl } from './util.js';
import {
  NavidromeError,
  verifyNavidromeCredentials
} from './navidromeNative.js';
import {
  ListenBrainzError,
  validateToken
} from './listenbrainz.js';
import {
  DiscoverySyncError,
  syncUserDiscovery,
  triggerDiscoverySyncInBackground
} from './sync.js';
import { LabsError } from './labs.js';
import {
  DiscoveryRecommendationError,
  getDiscoveryRecommendationsForUser,
  dismissRecommendationForUser
} from './recommendations.js';
import { getUserLibraryIndex, invalidateUserLibraryIndex } from './library.js';
import { getReleaseRadarForUser } from './releases.js';

export const discoveryRouter = Router();

function sendError(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

function canDecrypt(value) {
  if (!value) return false;
  try {
    decryptSecret(value);
    return true;
  } catch {
    return false;
  }
}

function buildSettingsResponse(userId) {
  const row = getDiscoverySettingsRow(userId);
  const stats = getDiscoveryScrobbleStats(userId);
  const navConfigured = !!(row?.navidromeUsername && canDecrypt(row.navidromePasswordEnc));
  const lbConfigured = !!(row?.listenbrainzUsername && canDecrypt(row.listenbrainzTokenEnc));
  return {
    configured: navConfigured && lbConfigured,
    syncEnabled: !!row?.syncEnabled,
    navidrome: {
      configured: navConfigured,
      username: navConfigured ? row.navidromeUsername : null,
      url: row?.navidromeUrl ?? null
    },
    listenbrainz: {
      configured: lbConfigured,
      username: lbConfigured ? row.listenbrainzUsername : null
    },
    lastSyncAt: row?.lastSyncAt ?? null,
    lastSyncStatus: row?.lastSyncStatus ?? null,
    lastSyncError: row?.lastSyncError ?? null,
    scrobbleCount: stats.synced,
    scrobbleLedgerCount: stats.total,
    rejectedScrobbleCount: stats.rejected,
    skippedScrobbleCount: stats.skipped,
    lastSyncedAt: stats.lastSyncedAt,
    syncIntervalSeconds: Math.round(config.discovery.syncIntervalMs / 1000),
    storefront: config.discovery.storefront
  };
}

function handleUpstreamError(res, err) {
  if (err instanceof DiscoverySyncError || err instanceof DiscoveryRecommendationError) {
    sendError(res, err.status || 400, err.code, err.message);
    return true;
  }
  if (err instanceof LabsError) {
    if (err.code === 'LABS_RATE_LIMITED') {
      if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
      sendError(res, 429, err.code, err.message);
      return true;
    }
    sendError(res, 502, err.code, err.message);
    return true;
  }
  if (err instanceof NavidromeError) {
    if (err.code === 'INVALID_NAVIDROME_CREDENTIALS') {
      sendError(res, 400, err.code, err.message);
      return true;
    }
    if (err.code === 'NAVIDROME_RATE_LIMITED') {
      if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
      sendError(res, 429, err.code, err.message);
      return true;
    }
    if (err.code === 'NAVIDROME_UNSUPPORTED') {
      sendError(res, 501, err.code, err.message);
      return true;
    }
    sendError(res, 502, err.code, err.message);
    return true;
  }
  if (err instanceof ListenBrainzError) {
    if (err.code === 'INVALID_LISTENBRAINZ_TOKEN' || err.code === 'LISTENBRAINZ_EMAIL_UNVERIFIED') {
      sendError(res, 400, err.code, err.message);
      return true;
    }
    if (err.code === 'LISTENBRAINZ_RATE_LIMITED') {
      if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
      sendError(res, 429, err.code, err.message);
      return true;
    }
    sendError(res, 502, err.code, err.message);
    return true;
  }
  return false;
}

const wrap = (handler) => async (req, res, next) => {
  try {
    await handler(req, res, next);
  } catch (err) {
    if (handleUpstreamError(res, err)) return;
    next(err);
  }
};

// Admin static tokens have no userId: discovery is per-user only.
discoveryRouter.use((req, res, next) => {
  if (req.auth?.type !== 'user' || !req.auth?.userId) {
    return sendError(res, 403, 'FORBIDDEN', 'Discovery requires a signed-in user account.');
  }
  return next();
});

// GET /discovery/settings — redacted status + credential summary for this user.
discoveryRouter.get('/settings', (req, res) => {
  return res.json(buildSettingsResponse(req.auth.userId));
});

// PUT /discovery/settings — validate & store credentials / toggle sync.
discoveryRouter.put(
  '/settings',
  wrap(async (req, res) => {
    const userId = req.auth.userId;
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendError(res, 400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
    }

    const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
    const hasNavUsername = has('navidromeUsername');
    const hasNavPassword = has('navidromePassword');
    if (hasNavUsername !== hasNavPassword) {
      return sendError(
        res,
        400,
        'INVALID_REQUEST',
        'Provide both navidromeUsername and navidromePassword to update Navidrome credentials.'
      );
    }

    let navUpdate = false;
    let navUsername = null;
    let navPassword = null;
    if (hasNavUsername && hasNavPassword) {
      if (
        typeof body.navidromeUsername !== 'string' ||
        !body.navidromeUsername.trim() ||
        typeof body.navidromePassword !== 'string' ||
        !body.navidromePassword.length
      ) {
        return sendError(res, 400, 'INVALID_REQUEST', 'Navidrome username and password must be non-empty strings.');
      }
      navUpdate = true;
      navUsername = body.navidromeUsername.trim();
      navPassword = body.navidromePassword;
    }

    const existing = getDiscoverySettingsRow(userId);
    const existingNavUrl = existing?.navidromeUrl ?? null;
    let navUrlUpdate = false;
    let navUrl = null;
    if (has('navidromeUrl')) {
      if (body.navidromeUrl !== null && typeof body.navidromeUrl !== 'string') {
        return sendError(res, 400, 'INVALID_REQUEST', 'navidromeUrl must be a string or null.');
      }
      const rawUrl = typeof body.navidromeUrl === 'string' ? body.navidromeUrl.trim() : '';
      if (rawUrl) {
        try {
          navUrl = normalizeNavidromeUrl(rawUrl);
        } catch (err) {
          return sendError(res, 400, 'INVALID_REQUEST', err.message);
        }
      } else {
        // Empty string / null clears the custom URL and falls back to the
        // server-configured Navidrome URL.
        navUrl = null;
      }
      navUrlUpdate = navUrl !== existingNavUrl;
    }

    const hasLbToken = has('listenBrainzToken');
    let lbToken = null;
    if (hasLbToken) {
      if (typeof body.listenBrainzToken !== 'string' || !body.listenBrainzToken.trim()) {
        return sendError(res, 400, 'INVALID_REQUEST', 'listenBrainzToken must be a non-empty string.');
      }
      lbToken = body.listenBrainzToken.trim();
    }

    const hasSyncEnabled = has('syncEnabled');
    if (hasSyncEnabled && typeof body.syncEnabled !== 'boolean') {
      return sendError(res, 400, 'INVALID_REQUEST', 'syncEnabled must be a boolean.');
    }

    const hasNavUrl = has('navidromeUrl');
    if (!navUpdate && !hasNavUrl && !hasLbToken && !hasSyncEnabled) {
      return sendError(res, 400, 'INVALID_REQUEST', 'No discovery settings were provided.');
    }

    const willHaveNav = navUpdate || !!(existing?.navidromeUsername && canDecrypt(existing.navidromePasswordEnc));
    const willHaveLb = hasLbToken || !!(existing?.listenbrainzUsername && canDecrypt(existing.listenbrainzTokenEnc));
    if (hasSyncEnabled && body.syncEnabled === true && (!willHaveNav || !willHaveLb)) {
      return sendError(
        res,
        400,
        'DISCOVERY_NOT_CONFIGURED',
        'Add both Navidrome and ListenBrainz credentials before enabling sync.'
      );
    }

    // Validate all supplied credentials with their services before saving anything.
    if (navUpdate) {
      await verifyNavidromeCredentials({
        username: navUsername,
        password: navPassword,
        baseUrl: navUrlUpdate ? navUrl : existingNavUrl
      });
    } else if (navUrlUpdate && existing?.navidromeUsername && existing?.navidromePasswordEnc) {
      // URL-only change: make sure the stored credentials work against the new
      // server before switching.
      let storedPassword = null;
      try {
        storedPassword = decryptSecret(existing.navidromePasswordEnc);
      } catch {
        return sendError(
          res,
          400,
          'DISCOVERY_NOT_CONFIGURED',
          'Stored Navidrome credentials could not be decrypted. Re-enter them along with the new URL.'
        );
      }
      await verifyNavidromeCredentials({
        username: existing.navidromeUsername,
        password: storedPassword,
        baseUrl: navUrl
      });
    }
    let lbUserName = null;
    if (hasLbToken) {
      const validation = await validateToken(lbToken);
      if (!validation.valid || !validation.userName) {
        throw new ListenBrainzError('INVALID_LISTENBRAINZ_TOKEN', 'ListenBrainz rejected this token.');
      }
      lbUserName = validation.userName;
    }

    if (navUpdate) {
      saveDiscoveryNavidromeCredentials(userId, {
        username: navUsername,
        passwordEnc: encryptSecret(navPassword),
        url: navUrlUpdate ? navUrl : existingNavUrl
      });
      if (navUrlUpdate) clearDiscoveryMediaCache();
      invalidateUserLibraryIndex(userId);
    } else if (navUrlUpdate) {
      saveDiscoveryNavidromeUrl(userId, { url: navUrl });
      clearDiscoveryMediaCache();
      invalidateUserLibraryIndex(userId);
    }
    if (hasLbToken) {
      saveDiscoveryListenBrainzToken(userId, {
        tokenEnc: encryptSecret(lbToken),
        username: lbUserName
      });
    }
    if (hasSyncEnabled) {
      setDiscoverySyncEnabled(userId, body.syncEnabled);
    }

    const response = buildSettingsResponse(userId);
    if (response.configured && response.syncEnabled && !response.lastSyncAt) {
      triggerDiscoverySyncInBackground(userId);
    }
    return res.json(response);
  })
);

// DELETE /discovery/settings — disconnect and wipe user-scoped discovery data.
discoveryRouter.delete('/settings', (req, res) => {
  deleteDiscoverySettings(req.auth.userId);
  invalidateUserLibraryIndex(req.auth.userId);
  return res.json(buildSettingsResponse(req.auth.userId));
});

// GET /discovery/status — explicit alias for sync/configuration status.
discoveryRouter.get('/status', (req, res) => {
  return res.json(buildSettingsResponse(req.auth.userId));
});

// POST /discovery/sync — run an immediate serialized sync for this user.
discoveryRouter.post(
  '/sync',
  wrap(async (req, res) => {
    const userId = req.auth.userId;
    const result = await syncUserDiscovery(userId, { trigger: 'manual' });
    return res.json({
      ok: true,
      status: result.status,
      fetched: result.fetched,
      newScrobbles: result.newScrobbles,
      synced: result.synced,
      rejected: result.rejected,
      skipped: result.skipped,
      cursorTime: result.cursorTime,
      settings: buildSettingsResponse(userId)
    });
  })
);

// GET /discovery/recommendations — cached Apple Music track recommendations.
discoveryRouter.get(
  '/recommendations',
  wrap(async (req, res) => {
    const raw = req.query?.refresh;
    const refreshValue = Array.isArray(raw) ? raw[0] : raw;
    const refresh = String(refreshValue ?? '').toLowerCase();
    const data = await getDiscoveryRecommendationsForUser(req.auth.userId, {
      refresh: refresh === '1' || refresh === 'true'
    });
    return res.json(data);
  })
);

// POST /discovery/dismiss — hide a recommendation so it does not return.
discoveryRouter.post(
  '/dismiss',
  wrap(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = dismissRecommendationForUser(req.auth.userId, {
      recordingMbid: body.recordingMbid,
      appleTrackId: body.appleTrackId ?? null
    });
    return res.json(result);
  })
);

// DELETE /discovery/dismiss — reset all dismissed recommendations for this user.
discoveryRouter.delete('/dismiss', (req, res) => {
  const cleared = clearDiscoveryDismissed(req.auth.userId);
  return res.json({ ok: true, cleared });
});

// GET /discovery/library-index — normalized Navidrome song/album keys for "In Library" badges.
discoveryRouter.get(
  '/library-index',
  wrap(async (req, res) => {
    const raw = req.query?.refresh;
    const refreshValue = Array.isArray(raw) ? raw[0] : raw;
    const refresh = String(refreshValue ?? '').toLowerCase();
    const data = await getUserLibraryIndex(req.auth.userId, {
      refresh: refresh === '1' || refresh === 'true'
    });
    return res.json(data);
  })
);

// GET /discovery/stats — listening statistics from synced Navidrome history.
const STATS_RANGES = {
  '7d': { days: 7, activityDays: 7 },
  '30d': { days: 30, activityDays: 14 },
  '90d': { days: 90, activityDays: 14 },
  all: { days: null, activityDays: 14 }
};

discoveryRouter.get('/stats', (req, res) => {
  const rawRange = Array.isArray(req.query?.range) ? req.query.range[0] : req.query?.range;
  const range = Object.prototype.hasOwnProperty.call(STATS_RANGES, rawRange) ? rawRange : '30d';
  const spec = STATS_RANGES[range];
  const sinceSeconds = spec.days ? Math.floor(Date.now() / 1000) - spec.days * 86400 : 0;
  const stats = getDiscoveryListeningStats(req.auth.userId, {
    sinceSeconds,
    limit: 10,
    days: spec.activityDays
  });
  return res.json({ range, ...stats });
});

// GET /discovery/releases — New Release Radar for the user's top/recent artists.
discoveryRouter.get(
  '/releases',
  wrap(async (req, res) => {
    const raw = req.query?.refresh;
    const refreshValue = Array.isArray(raw) ? raw[0] : raw;
    const refresh = String(refreshValue ?? '').toLowerCase();
    const data = await getReleaseRadarForUser(req.auth.userId, {
      refresh: refresh === '1' || refresh === 'true'
    });
    return res.json(data);
  })
);

// JSON error fallback for unexpected discovery failures (never leaks secrets).
// eslint-disable-next-line no-unused-vars
discoveryRouter.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const code = typeof err?.code === 'string' && err.code.length <= 64 ? err.code : 'SERVER_ERROR';
  const rawMessage =
    typeof err?.message === 'string' && err.message.length > 0
      ? redact(err.message).replace(/\s+/g, ' ').trim()
      : '';
  const message =
    rawMessage.length > 0 && rawMessage.length <= 300
      ? rawMessage
      : 'Unexpected discovery error.';
  return sendError(res, 500, code, message);
});

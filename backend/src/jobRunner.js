/**
 * jobRunner.js — amdl subprocess lifecycle, process group cancellation, and job queue.
 */

import { spawn } from 'child_process';
import { existsSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { config } from './config.js';
import { getJob, updateJob, insertTracks, insertFailedTracks, getActiveJobs } from './db.js';
import { buildDestinationCwd } from './amdlConfig.js';
import { parseAppleMusicUrl } from './urlParser.js';
import { fetchPlaylistTracks, songUrl } from './appleMusic.js';
import { playlistFilePath, buildPlaylistM3U8 } from './playlistFile.js';
import { createProgressTracker } from './amdlProgress.js';

/** Format a seconds count as "45s", "2m 10s" or "1h 2m". */
export function formatEta(seconds) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return null;
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** Human progress line for the queue UI / logs. */
function progressHintFor(snapshot) {
  if (snapshot.total && snapshot.total > 0) {
    const current = Math.min(snapshot.total, snapshot.completed + (snapshot.downloading ? 1 : 0));
    let hint = `Downloading track ${Math.max(1, current)} of ${snapshot.total}`;
    if (snapshot.speedText) hint += ` • ${snapshot.speedText}`;
    const eta = formatEta(snapshot.etaSeconds);
    if (eta) hint += ` • ~${eta} left`;
    return hint;
  }
  if (snapshot.speedText) return `Downloading • ${snapshot.speedText}`;
  return 'Downloading tracks from Apple Music';
}

/** Parent directory for per-destination amdl config dirs. */
function destinationWorkRoot() {
  return join(dirname(config.dbPath), 'destinations');
}

/**
 * Choose the amdl working directory for a job. Jobs with a destination run from
 * a generated dir whose config points at that library; others use the repo dir.
 * NOTE: the DB hydrator exposes camelCase fields (`destinationPath`), so read
 * that — not the snake_case DB column. Exported for regression testing.
 */
export function spawnCwdForJob(job, amdlCwd, workRoot = destinationWorkRoot()) {
  if (!job || !job.destinationPath) return amdlCwd;
  return buildDestinationCwd(amdlCwd, job.destinationPath, workRoot);
}

/**
 * Expand a catalog playlist job into the ordered list of per-song download
 * URLs. amdl's `ripSong` (unlike `ripPlaylist`) writes each track into its own
 * artist/album folder with the song's real album metadata, which is exactly the
 * layout MusicLab wants. `ripPlaylist` would instead flatten every track into a
 * single "<PlaylistName>" album.
 *
 * Returns null when the job is not an expandable catalog playlist (caller then
 * falls back to legacy amdl playlist mode). Exported for regression testing.
 *
 * @returns {Promise<{ name: string, songUrls: string[] } | null>}
 */
export async function resolvePlaylistSongs(job, options = {}) {
  if (!job || job.type !== 'playlist') return null;

  const parsed = parseAppleMusicUrl(job.url);
  if (!parsed.valid || parsed.type !== 'playlist') return null;

  const { name, tracks } = await fetchPlaylistTracks(parsed.storefront, parsed.id, options);
  if (!tracks.length) return null;

  return {
    name,
    songUrls: tracks.map((t) => songUrl(parsed.storefront, t.id)),
    tracks: tracks.map((t) => ({
      id: t.id,
      title: t.name || 'Unknown Title',
      artist: t.artistName || 'Unknown Artist',
      album: t.albumName || 'Unknown Album',
      url: songUrl(parsed.storefront, t.id)
    }))
  };
}

function normalizeTrackPart(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function extractQueueReasons(stdoutBuffer = '') {
  const reasons = new Map();
  let currentQueueIdx = null;
  for (const rawLine of String(stdoutBuffer).split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const queueMatch = line.match(/Queue\s+(\d+)\s+of\s+\d+/i);
    if (queueMatch) {
      currentQueueIdx = parseInt(queueMatch[1], 10) - 1;
      continue;
    }
    if (currentQueueIdx != null && !reasons.has(currentQueueIdx)) {
      if (/\b(error|failed|fail|unavailable|skip(?:ped)?|unable|cannot)\b/i.test(line)) {
        reasons.set(currentQueueIdx, line.slice(0, 200));
      }
    }
  }
  return reasons;
}

/**
 * Compare expected playlist tracks against tracks emitted by `amdl --json`
 * and return the tracks that were not added. Exported for unit testing.
 */
export function findFailedPlaylistTracks(expectedTracks, addedTracks, stdoutBuffer = '') {
  if (!Array.isArray(expectedTracks) || expectedTracks.length === 0) return [];

  const exactCounts = new Map();
  const titleCounts = new Map();
  for (const added of addedTracks || []) {
    const tKey = normalizeTrackPart(added.title);
    const taKey = `${tKey}::${normalizeTrackPart(added.artist)}`;
    exactCounts.set(taKey, (exactCounts.get(taKey) ?? 0) + 1);
    titleCounts.set(tKey, (titleCounts.get(tKey) ?? 0) + 1);
  }

  const queueReasons = extractQueueReasons(stdoutBuffer);
  const failed = [];

  expectedTracks.forEach((track, idx) => {
    const tKey = normalizeTrackPart(track.title);
    const taKey = `${tKey}::${normalizeTrackPart(track.artist)}`;

    const exactRemaining = exactCounts.get(taKey) ?? 0;
    if (exactRemaining > 0) {
      exactCounts.set(taKey, exactRemaining - 1);
      titleCounts.set(tKey, Math.max(0, (titleCounts.get(tKey) ?? 1) - 1));
      return;
    }

    const titleRemaining = titleCounts.get(tKey) ?? 0;
    if (titleRemaining > 0) {
      titleCounts.set(tKey, titleRemaining - 1);
      return;
    }

    failed.push({
      title: track.title || 'Unknown Title',
      artist: track.artist || 'Unknown Artist',
      album: track.album || 'Unknown Album',
      url: track.url || '',
      reason: queueReasons.get(idx) ?? null
    });
  });

  return failed;
}

// Map of jobId -> childProcess
const activeProcesses = new Map();

// Work queue
const jobQueue = [];
let runningJobs = 0;
const activeAccounts = new Set();
// Destinations/URLs currently being written by a running job. Overlapping
// jobs that could write the same files are kept queued instead of racing.
const activeFileLocks = new Set();

function getAccountKey(jobId) {
  return getJob(jobId)?.ownerUserId ?? '__anonymous__';
}

function getFileLockKey(jobId) {
  const job = getJob(jobId);
  if (!job) return null;
  if (job.destinationPath) return `dest:${job.destinationPath}`;
  return `url:${job.url}`;
}

export function enqueueJob(jobId, amdlBin = config.amdl.bin, amdlCwd = config.amdl.cwd) {
  jobQueue.push({ jobId, amdlBin, amdlCwd });
  // Defer so a POST /jobs response can report the job as "queued" before the
  // runner flips it to "resolving".
  setImmediate(processNextJob);
}

export function cancelJob(jobId) {
  const child = activeProcesses.get(jobId);
  if (child) {
    try {
      // Terminate process group cleanly
      process.kill(-child.pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
      }, 5000);
    } catch (e) {
      console.warn(`[jobRunner] Error sending SIGTERM to job ${jobId}:`, e.message);
    }
  }

  // Remove from queue if not started yet
  const idx = jobQueue.findIndex(item => item.jobId === jobId);
  if (idx !== -1) {
    jobQueue.splice(idx, 1);
  }

  updateJob(jobId, {
    state: 'cancelled',
    stage: 'cancelled',
    progress_hint: 'Job cancelled by user',
    finished_at: new Date().toISOString()
  });
}

function processNextJob() {
  while (runningJobs < config.maxConcurrentJobs && jobQueue.length > 0) {
    const nextIdx = jobQueue.findIndex(({ jobId }) => {
      if (activeAccounts.has(getAccountKey(jobId))) return false;
      const lockKey = getFileLockKey(jobId);
      if (lockKey && activeFileLocks.has(lockKey)) return false;
      return true;
    });
    if (nextIdx === -1) break;

    const [{ jobId, amdlBin, amdlCwd }] = jobQueue.splice(nextIdx, 1);
    const accountKey = getAccountKey(jobId);
    const fileLockKey = getFileLockKey(jobId);
    activeAccounts.add(accountKey);
    if (fileLockKey) activeFileLocks.add(fileLockKey);
    runningJobs += 1;

    runJob(jobId, amdlBin, amdlCwd)
      .catch((err) => console.error(`[jobRunner] Error running job ${jobId}:`, err))
      .finally(() => {
        activeAccounts.delete(accountKey);
        if (fileLockKey) activeFileLocks.delete(fileLockKey);
        runningJobs -= 1;
        processNextJob();
      });
  }
}

async function runJob(jobId, amdlBin, amdlCwd) {
  const job = getJob(jobId);
  if (!job || job.state === 'cancelled') return;

  const startedAt = new Date().toISOString();
  insertFailedTracks(jobId, []);
  updateJob(jobId, {
    state: 'resolving',
    stage: 'resolving',
    progress_hint: 'Resolving metadata with amdl',
    started_at: startedAt
  });

  // Check if amdlBin exists; if not, check resolved path or fail
  let binPath = amdlBin;
  if (!existsSync(binPath) && existsSync(`${amdlCwd}/${binPath}`)) {
    binPath = `${amdlCwd}/${binPath}`;
  }

  if (!existsSync(binPath)) {
    updateJob(jobId, {
      state: 'failed',
      stage: 'failed',
      progress_hint: `Downloader executable not found: ${binPath}`,
      exit_code: 1,
      stderr_tail: `Binary not found at ${binPath}`,
      finished_at: new Date().toISOString()
    });
    return;
  }

  // Steer amdl's save folder for this import. amdl reads config.yaml from its
  // cwd and has no --dest flag, so a job with a destination runs from a
  // generated dir whose config points at the destination library.
  let spawnCwd;
  try {
    spawnCwd = spawnCwdForJob(job, amdlCwd);
  } catch (err) {
    updateJob(jobId, {
      state: 'failed',
      stage: 'failed',
      progress_hint: `Destination config error: ${err.message}`,
      exit_code: 1,
      stderr_tail: err.message,
      finished_at: new Date().toISOString()
    });
    return;
  }

  // Playlist jobs are expanded to per-song downloads so each track lands in its
  // own artist/album folder with normal tags. If the track list cannot be read
  // (e.g. a personal library playlist), fall back to amdl's playlist mode.
  const amdlArgs = ['--json'];
  let playlistName = null;
  let expectedTotal = null;
  let expectedTracks = [];
  if (job.type === 'artist') {
    // amdl prompts on stdin to pick albums for artist URLs. Non-interactive
    // jobs must opt into every album explicitly or they hang forever.
    amdlArgs.push('--all-album');
  }
  if (job.type === 'playlist') {
    updateJob(jobId, {
      state: 'resolving',
      stage: 'resolving',
      progress_hint: 'Resolving playlist track list from Apple Music'
    });
    try {
      const resolved = await resolvePlaylistSongs(job);
      if (resolved) {
        amdlArgs.push(...resolved.songUrls);
        playlistName = resolved.name;
        expectedTotal = resolved.songUrls.length;
        expectedTracks = resolved.tracks || [];
        updateJob(jobId, {
          progress_hint: `Downloading ${resolved.songUrls.length} playlist track(s) individually`,
          progress_total: expectedTotal,
          progress_completed: 0,
          progress_percent: 0
        });
      } else {
        console.warn(`[jobRunner] Could not expand playlist for job ${jobId}; using amdl playlist mode`);
        amdlArgs.push(job.url);
      }
    } catch (err) {
      console.warn(`[jobRunner] Playlist expansion failed for job ${jobId}: ${err.message}; using amdl playlist mode`);
      amdlArgs.push(job.url);
    }
  } else {
    amdlArgs.push(job.url);
  }

  // The resolve above is async; a cancel may have landed while it ran.
  const afterResolve = getJob(jobId);
  if (!afterResolve || afterResolve.state === 'cancelled') return;

  return new Promise((resolve) => {
    let stdoutBuffer = '';
    let stderrBuffer = '';

    const tracker = createProgressTracker({ expectedTotal });
    let pending = ''; // incomplete stdout line carried across chunks
    let lastProgressWrite = 0;
    let lastCompleted = 0;

    function persistProgress() {
      const snap = tracker.snapshot();
      const nowMs = Date.now();
      // Throttle DB writes to ~1/s, but always flush when a song completes.
      if (nowMs - lastProgressWrite < 900 && snap.completed === lastCompleted) {
        return;
      }
      lastProgressWrite = nowMs;
      lastCompleted = snap.completed;
      updateJob(jobId, {
        state: 'downloading',
        stage: 'downloading',
        progress_hint: progressHintFor(snap),
        progress_percent: snap.percent,
        progress_completed: snap.completed,
        progress_total: snap.total,
        eta_seconds: snap.etaSeconds,
        speed_text: snap.speedText
      });
    }

    // Spawn amdl detached to create its own process group
    const child = spawn(binPath, amdlArgs, {
      cwd: spawnCwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: process.env.PATH }
    });

    activeProcesses.set(jobId, child);

    child.stdout.on('data', (chunk) => {
      const str = chunk.toString();
      stdoutBuffer += str;

      // amdl overwrites its progress line with '\r'; buffer the trailing
      // (incomplete) segment so tokens split across chunks still parse.
      const combined = pending + str;
      const parts = combined.split(/[\r\n]/);
      pending = parts.pop();
      const complete = parts.join('\n');

      if (tracker.feed(complete)) {
        persistProgress();
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuffer += chunk.toString();
    });

    child.on('error', (err) => {
      activeProcesses.delete(jobId);
      updateJob(jobId, {
        state: 'failed',
        stage: 'failed',
        progress_hint: `Failed to execute amdl: ${err.message}`,
        exit_code: 1,
        stderr_tail: err.message,
        finished_at: new Date().toISOString()
      });
      resolve();
    });

    child.on('close', async (code) => {
      activeProcesses.delete(jobId);
      const finishedAt = new Date().toISOString();

      // Tail logs (last 50 lines)
      const stdoutLines = stdoutBuffer.trim().split('\n');
      const stderrLines = stderrBuffer.trim().split('\n');
      const stdoutTail = stdoutLines.slice(-50).join('\n');
      const stderrTail = stderrLines.slice(-50).join('\n');

      // Parse AddedTrack[] from stdout (even on partial failure if --json emitted)
      let addedTracks = [];
      try {
        for (let i = stdoutLines.length - 1; i >= 0; i--) {
          const line = stdoutLines[i].trim();
          if (line.startsWith('[') && line.endsWith(']')) {
            const rawTracks = JSON.parse(line);
            addedTracks = rawTracks.map(t => ({
              title: t.song || t.title || 'Unknown Title',
              artist: t.artist || 'Unknown Artist',
              album: t.album || 'Unknown Album',
              path: t.path || ''
            }));
            break;
          }
        }
      } catch (err) {
        console.warn(`[jobRunner] Could not parse json from stdout: ${err.message}`);
      }

      const failedTracks = expectedTracks.length > 0
        ? findFailedPlaylistTracks(expectedTracks, addedTracks, stdoutBuffer)
        : [];
      if (failedTracks.length > 0) {
        insertFailedTracks(jobId, failedTracks);
      }

      if (addedTracks.length > 0) {
        insertTracks(jobId, addedTracks);

        // Generate the ordered .m3u8 playlist file INSIDE the destination
        // library. Navidrome only imports M3U files found under a library path,
        // so writing to the global music folder (the old behaviour) made the
        // playlist invisible.
        if (job.type === 'playlist') {
          try {
            const libraryDir = job.destinationPath || config.navidrome.musicFolder;
            const playlistPath = playlistFilePath(
              libraryDir,
              playlistName || job.name || `Playlist_${jobId.slice(0, 8)}`,
              jobId.slice(0, 8)
            );
            mkdirSync(dirname(playlistPath), { recursive: true });
            writeFileSync(
              playlistPath,
              buildPlaylistM3U8(playlistName || job.name, addedTracks),
              'utf8'
            );
            console.log(`[jobRunner] Created playlist file at ${playlistPath} with ${addedTracks.length} tracks`);
          } catch (pErr) {
            console.warn(`[jobRunner] Failed to write playlist file: ${pErr.message}`);
          }
        }
      }

      if (code !== 0) {
        const current = getJob(jobId);
        if (current?.state === 'cancelled') {
          return resolve();
        }

        const failSummary = failedTracks.length > 0
          ? `amdl exited with code ${code} (${failedTracks.length} track(s) failed)`
          : `amdl process failed with exit code ${code}`;

        updateJob(jobId, {
          state: 'failed',
          stage: 'failed',
          progress_hint: failSummary,
          exit_code: code,
          stdout_tail: stdoutTail,
          stderr_tail: stderrTail,
          finished_at: finishedAt
        });
        return resolve();
      }

      if (expectedTracks.length > 0 && addedTracks.length === 0 && failedTracks.length > 0) {
        updateJob(jobId, {
          state: 'failed',
          stage: 'failed',
          progress_hint: `All ${failedTracks.length} playlist track(s) failed`,
          exit_code: 0,
          stdout_tail: stdoutTail,
          stderr_tail: stderrTail,
          finished_at: finishedAt
        });
        return resolve();
      }

      const completionHint = failedTracks.length > 0
        ? `${addedTracks.length} track(s) downloaded (${failedTracks.length} failed)`
        : `${addedTracks.length} track(s) downloaded`;

      updateJob(jobId, {
        state: 'completed',
        stage: 'done',
        progress_hint: completionHint,
        progress_percent: 100,
        progress_completed: addedTracks.length || null,
        progress_total: expectedTotal || addedTracks.length || null,
        eta_seconds: 0,
        exit_code: 0,
        stdout_tail: stdoutTail,
        stderr_tail: stderrTail,
        finished_at: finishedAt
      });

      resolve();
    });
  });
}

/**
 * Handle recovery on server restart: any job that was still waiting or in
 * progress when the server stopped (queued, resolving, downloading, etc.) is
 * reset to `queued` and put back on the runner instead of being failed.
 * Returns the ids that were requeued.
 */
export function recoverActiveJobs(amdlBin = config.amdl.bin, amdlCwd = config.amdl.cwd) {
  const activeJobs = getActiveJobs();
  const requeued = [];
  for (const job of activeJobs) {
    updateJob(job.id, {
      state: 'queued',
      stage: 'queued',
      progress_hint: 'Requeued after server restart',
      progress_percent: 0,
      progress_completed: 0,
      eta_seconds: 0,
      speed_text: ''
    });
    enqueueJob(job.id, amdlBin, amdlCwd);
    requeued.push(job.id);
  }
  if (requeued.length > 0) {
    console.log(`[jobRunner] Requeued ${requeued.length} job(s) after server restart`);
  }
  return requeued;
}

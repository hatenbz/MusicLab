/**
 * Shared test environment helper: isolates each test file's database and
 * creates a fresh random admin token in a temp dir instead of reading the
 * real backend/data/token.secret (and never touches the real jobs.db).
 *
 * Must be called before importing config.js / db.js / server.js.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function createTestEnv(prefix = 'musiclab-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const token = randomBytes(24).toString('hex');
  const tokenFile = join(dir, 'token.secret');
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });

  process.env.DB_PATH = join(dir, 'jobs.db');
  process.env.TOKEN_FILE = tokenFile;
  process.env.DISCOVERY_KEY_FILE = join(dir, 'discovery.key');
  delete process.env.DISCOVERY_SECRET_KEY;

  return { dir, dbPath: process.env.DB_PATH, tokenFile, token };
}

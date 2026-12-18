/**
 * Encryption-at-rest for per-user discovery credentials.
 *
 * Uses AES-256-GCM with a server-side master key from DISCOVERY_SECRET_KEY or
 * DISCOVERY_KEY_FILE (auto-generated with mode 0600). Ciphertext format:
 *   v1:<iv base64>:<auth tag base64>:<ciphertext base64>
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'fs';
import { dirname } from 'path';
import { config } from '../config.js';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const AAD = Buffer.from(VERSION, 'utf8');

let cachedKey = null;

function secretError(message) {
  const err = new Error(message);
  err.code = 'DISCOVERY_SECRET_ERROR';
  return err;
}

/** Parse a 32-byte key encoded as 64 hex chars or base64/base64url. */
function parseKeyString(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    const buf = Buffer.from(normalized, 'base64');
    if (buf.length === KEY_BYTES) return buf;
  }
  return null;
}

function readOrCreateKeyFile(path) {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    const generated = randomBytes(KEY_BYTES).toString('hex');
    writeFileSync(path, `${generated}\n`, { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // Best effort — the file was created with 0600 above.
    }
    return generated;
  }
  return readFileSync(path, 'utf8').trim();
}

/**
 * Load (and validate) the discovery master key. Throws on malformed explicit
 * keys or malformed key files — fail fast rather than silently regenerating.
 */
export function initializeDiscoveryKey() {
  if (cachedKey) return cachedKey;

  const envKey = config.discovery.secretKey;
  if (typeof envKey === 'string' && envKey.trim()) {
    const parsed = parseKeyString(envKey);
    if (!parsed) {
      throw secretError(
        'DISCOVERY_SECRET_KEY is malformed: expected 32 bytes encoded as 64 hex characters or base64.'
      );
    }
    cachedKey = parsed;
    return cachedKey;
  }

  const keyPath = config.discovery.keyFile;
  const raw = readOrCreateKeyFile(keyPath);
  const parsed = parseKeyString(raw);
  if (!parsed) {
    throw secretError(`Discovery key file ${keyPath} is malformed: expected 64 hex characters or base64.`);
  }
  cachedKey = parsed;
  return cachedKey;
}

export function getDiscoveryKey() {
  return initializeDiscoveryKey();
}

/** Clear the in-memory master key cache (tests). */
export function resetDiscoveryKeyCache() {
  cachedKey = null;
}

/** Encrypt a secret string. Returns a self-describing `v1:` ciphertext string. */
export function encryptSecret(plaintext) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw secretError('Cannot encrypt an empty secret.');
  }
  const key = getDiscoveryKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

/** Decrypt a stored secret. Throws `DISCOVERY_SECRET_ERROR` on malformed/tampered data. */
export function decryptSecret(value) {
  if (typeof value !== 'string') {
    throw secretError('Malformed encrypted secret.');
  }
  const parts = value.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw secretError('Malformed encrypted secret.');
  }
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('invalid lengths');
    }
    const key = getDiscoveryKey();
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw secretError('Could not decrypt stored secret.');
  }
}

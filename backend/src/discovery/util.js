/**
 * Shared helpers for discovery clients.
 */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

export function stripBearer(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^bearer\s+/i.test(trimmed) ? trimmed.replace(/^bearer\s+/i, '').trim() : trimmed;
}

/** Read Retry-After / X-RateLimit-Reset-In as seconds (or null). */
export function parseRetryAfter(res) {
  const headers = res?.headers;
  if (!headers || typeof headers.get !== 'function') return null;
  const raw = headers.get('retry-after') ?? headers.get('x-ratelimit-reset-in');
  if (raw == null || raw === '') return null;
  const seconds = Number.parseInt(String(raw), 10);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(String(raw));
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return null;
}

export function sleep(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function chunkArray(items, size) {
  const out = [];
  const n = Math.max(1, Math.floor(size));
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

/**
 * Validate and normalize a user-supplied Navidrome base URL.
 * Throws an Error with a user-safe message when invalid.
 */
export function normalizeNavidromeUrl(raw) {
  const value = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!value) throw new Error('Navidrome URL is required.');
  if (value.length > 500) throw new Error('Navidrome URL is too long.');
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Navidrome URL is not a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Navidrome URL must use http or https.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Navidrome URL must not contain embedded credentials.');
  }
  return value;
}

const TRANSIENT_NET_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT'
]);

/**
 * Perform an idempotent fetch, retrying once after a brief pause on transient
 * socket/TLS reset errors (e.g. ECONNRESET).
 */
export async function fetchWithNetRetry(fetchImpl, url, options, { retries = 1, delayMs = 300 } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fetchImpl(url, options);
    } catch (err) {
      const code = err?.cause?.code ?? err?.code ?? '';
      if (attempt < retries && TRANSIENT_NET_CODES.has(code)) {
        attempt += 1;
        await sleep(delayMs * attempt);
        continue;
      }
      throw err;
    }
  }
}

export function safeMessageFromBody(raw, fallback = 'Request rejected.') {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const msg = parsed.error ?? parsed.message;
      if (typeof msg === 'string' && msg.trim()) return msg.slice(0, 300);
      if (msg && typeof msg === 'object') {
        const inner = msg.error ?? msg.message ?? msg.code;
        if (typeof inner === 'string' && inner.trim()) return inner.slice(0, 300);
      }
    }
  } catch {
    // Not JSON; fall through to plain text.
  }
  return text.slice(0, 300);
}

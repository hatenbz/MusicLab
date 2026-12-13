/**
 * navidrome.js — Navidrome OpenSubsonic verification and checking.
 */

import { createHash, randomBytes } from 'crypto';
import { config } from './config.js';

function getSubsonicAuthParams(user, pass) {
  if (config.navidrome.token && config.navidrome.salt && config.navidrome.user) {
    return {
      u: config.navidrome.user,
      t: config.navidrome.token,
      s: config.navidrome.salt,
      v: '1.16.1',
      c: 'musiclab',
      f: 'json'
    };
  }
  if (!user || !pass) return null;
  const salt = randomBytes(6).toString('hex');
  const token = createHash('md5').update(pass + salt).digest('hex');
  return { u: user, t: token, s: salt, v: '1.16.1', c: 'musiclab', f: 'json' };
}

export async function checkNavidromeHealth() {
  try {
    const auth = getSubsonicAuthParams(config.navidrome.user, config.navidrome.pass);
    const url = new URL(`${config.navidrome.url}/rest/ping.view`);
    if (auth) {
      Object.entries(auth).forEach(([k, v]) => url.searchParams.set(k, v));
    }
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return false;
    const json = await res.json();
    return json['subsonic-response']?.status === 'ok';
  } catch {
    return false;
  }
}

/**
 * Searches Navidrome using OpenSubsonic search3.view
 */
export async function searchNavidromeSong(title) {
  const auth = getSubsonicAuthParams(config.navidrome.user, config.navidrome.pass);
  if (!auth) return false;

  const url = new URL(`${config.navidrome.url}/rest/search3.view`);
  Object.entries(auth).forEach(([k, v]) => url.searchParams.set(k, v));
  url.searchParams.set('query', title);

  try {
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return false;
    const data = await res.json();
    const songList = data['subsonic-response']?.searchResult3?.song || [];
    return songList.some(s => s.title?.toLowerCase() === title.toLowerCase());
  } catch {
    return false;
  }
}
